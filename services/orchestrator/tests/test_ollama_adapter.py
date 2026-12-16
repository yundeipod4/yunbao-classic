"""Tests for the local Ollama adapter."""

from __future__ import annotations

import json
from io import BytesIO
import pytest

from src.adapters.ollama_adapter import (
    chat_ollama,
    get_ollama_models,
    model_supports_tool_calling,
    ollama_model_supports_tools,
    pick_best_ollama_model,
)
from src.llm.router import ModelSpec
from src.llm.context_usage import capture_model_requests, record_context_usage, take_context_tokens


@pytest.mark.parametrize("model", ["qwen3.6:35b", "qwen2.5vl:7b"])
def test_chat_ollama_measures_actual_wire_input_without_leaking_sources(monkeypatch, model):
    import copy

    wire = []
    response = {"message": {"content": "ok"}, "done": True,
                "prompt_eval_count": 42, "eval_count": 5}

    def urlopen(req, timeout=None):
        wire.append(json.loads(req.data))
        return MockHTTPResponse(json.dumps(response).encode())

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    history = [{"role": role, "content": text, "yunbao_input_sources": [
        {"kind": "message", "id": f"m-{index}", "characters": len(text)},
    ]} for index, (role, text) in enumerate([
        ("system", "private instructions"), ("user", "hello"),
        ("assistant", "previous reply"), ("user", "continue"),
    ])]
    original = copy.deepcopy(history)
    with capture_model_requests(purpose="chat") as measured:
        assert chat_ollama("continue", model=model, history=history) == (model, "ok")
    assert len(measured["requests"]) == 1
    request = measured["requests"][0]
    assert request["provider"] == "ollama"
    assert request["model"] == model
    assert request["status"] == "completed"
    assert request["purpose"] == "chat"
    assert len(request["attempts"]) == 1
    attempt = request["attempts"][0]
    assert attempt["transport"] == "json"
    assert attempt["status"] == "completed"
    assert attempt["elapsedMs"] >= 0
    assert attempt["usage"] == {"format": "ollama", "inputTokens": 42, "outputTokens": 5}
    assert take_context_tokens() == 42
    assert len(wire) == 1
    assert all(set(message) == {"role", "content"} for message in wire[0]["messages"])
    composition = request["inputComposition"]
    assert sum(part["characters"] for part in composition["parts"]) == sum(
        len(message["content"]) for message in wire[0]["messages"]
    )
    # VL transcript transformation keeps only unchanged system provenance.
    sources = composition["sources"]
    assert len(sources["items"]) == (1 if "vl" in model else 4)
    assert sources["unattributedMessages"] == (1 if "vl" in model else 0)
    assert history == original
    assert "private instructions" not in json.dumps(measured)


@pytest.mark.parametrize("failure", ["http", "timeout", "invalid_json"])
def test_chat_ollama_failed_transport_is_not_success_and_clears_old_usage(monkeypatch, failure):
    import urllib.error

    def urlopen(req, timeout=None):
        if failure == "http":
            raise urllib.error.HTTPError(req.full_url, 503, "busy", {}, BytesIO(b"busy"))
        if failure == "timeout":
            raise TimeoutError("timed out")
        return MockHTTPResponse(b"not-json")

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    record_context_usage({"usage": {"prompt_tokens": 999}})
    with capture_model_requests(purpose="chat") as measured:
        with pytest.raises(RuntimeError):
            chat_ollama("hello", model="qwen3.6:35b")
    assert len(measured["requests"]) == 1
    request = measured["requests"][0]
    assert request["status"] == "failed"
    assert len(request["attempts"]) == 1
    attempt = request["attempts"][0]
    assert attempt["status"] == "failed"
    assert attempt["usage"] is None
    assert attempt.get("httpStatus") == (503 if failure == "http" else None)
    assert take_context_tokens() is None


def test_chat_ollama_late_result_cannot_reopen_closed_capture(monkeypatch):
    capture = capture_model_requests(purpose="chat")
    measured = capture.__enter__()

    def urlopen(req, timeout=None):
        capture.__exit__(None, None, None)
        return MockHTTPResponse(b'{"message":{"content":"late"},"done":true,"prompt_eval_count":1}')

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    chat_ollama("hello", model="qwen3.6:35b")
    assert measured == {"requests": [], "omitted": 0, "incomplete": 1}
    take_context_tokens()


def test_chat_ollama_cancellation_is_not_wrapped_as_communication_failure(monkeypatch):
    import asyncio

    def urlopen(req, timeout=None):
        raise asyncio.CancelledError()

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    with capture_model_requests(purpose="chat") as measured:
        with pytest.raises(asyncio.CancelledError):
            chat_ollama("hello", model="qwen3.6:35b")
    request = measured["requests"][0]
    assert request["status"] == "cancelled"
    assert request["attempts"][0]["status"] == "cancelled"
    assert request["attempts"][0]["usage"] is None


def test_chat_ollama_trimmed_and_multimodal_input_is_not_falsely_attributed(monkeypatch):
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **k: MockHTTPResponse(
        b'{"message":{"content":"ok"}}',
    ))
    source = [{"kind": "message", "id": "original", "characters": 999}]
    history = [
        {"role": "system", "content": "  trimmed  ", "yunbao_input_sources": source},
        {"role": "user", "content": [{"type": "text", "text": "hello"},
         {"type": "image_url", "image_url": {"url": "private-image"}}], "yunbao_input_sources": source},
    ]
    with capture_model_requests(purpose="chat") as measured:
        chat_ollama("", model="qwen3.6:35b", history=history)
    request = measured["requests"][0]
    assert request["inputComposition"]["sources"] == {
        "items": [], "omitted": 0, "unattributedMessages": 2,
    }
    assert request["attempts"][0]["usage"] is None
    assert "private-image" not in json.dumps(measured)


class MockHTTPResponse:
    def __init__(self, data: bytes, code: int = 200):
        self.data = data
        self.code = code

    def read(self) -> bytes:
        return self.data

    def decode(self, *args, **kwargs) -> str:
        return self.data.decode(*args, **kwargs)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        pass


def test_pick_best_ollama_model() -> None:
    # Prioritizes qwen3.6
    models = ["qwen2.5vl:7b", "qwen3.6:35b", "llama3:latest"]
    assert pick_best_ollama_model(models) == "qwen3.6:35b"

    # Prioritizes qwen2.5-coder
    models = ["qwen2.5vl:7b", "qwen2.5-coder:7b", "llama3:latest"]
    assert pick_best_ollama_model(models) == "qwen2.5-coder:7b"

    # Prioritizes llama3 if qwen3.6 and qwen2.5-coder are absent
    models = ["qwen2.5vl:7b", "llama3:latest", "other:latest"]
    assert pick_best_ollama_model(models) == "llama3:latest"

    # Falls back to first if nothing matches priority list
    models = ["some-model:latest", "another-model:latest"]
    assert pick_best_ollama_model(models) == "some-model:latest"

    # Raises RuntimeError on empty models
    with pytest.raises(RuntimeError, match="No models found in Ollama"):
        pick_best_ollama_model([])


def test_get_ollama_models(monkeypatch) -> None:
    called_url = None

    def mock_urlopen(req, timeout=None):
        nonlocal called_url
        if isinstance(req, str):
            called_url = req
        else:
            called_url = req.get_full_url()
        mock_data = {
            "models": [
                {"name": "qwen3.6:35b"},
                {"name": "qwen2.5vl:7b"},
            ]
        }
        return MockHTTPResponse(json.dumps(mock_data).encode("utf-8"))

    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen)

    models = get_ollama_models()
    assert models == ["qwen3.6:35b", "qwen2.5vl:7b"]
    assert called_url == "http://localhost:11434/api/tags"


def test_ollama_model_supports_tools(monkeypatch) -> None:
    mock_data = {
        "models": [
            {"name": "qwen3.6:35b", "capabilities": ["vision", "completion", "tools"]},
            {"name": "qwen2.5vl:7b", "capabilities": ["vision", "completion"]},
        ]
    }

    def mock_urlopen(req, timeout=None):
        return MockHTTPResponse(json.dumps(mock_data).encode("utf-8"))

    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen)

    assert ollama_model_supports_tools("qwen3.6:35b") is True
    assert ollama_model_supports_tools("qwen2.5vl:7b") is False
    assert model_supports_tool_calling(
        ModelSpec(
            id="qwen2.5vl-7b",
            name="Qwen 2.5 VL 7B (Ollama)",
            provider_id="ollama",
            api_model="qwen2.5vl:7b",
            base_url="http://localhost:11434/v1",
        )
    ) is False


def test_ollama_model_supports_vision(monkeypatch) -> None:
    mock_data = {
        "models": [
            {"name": "qwen3.6:35b", "capabilities": ["vision", "completion", "tools"]},
            {"name": "qwen2.5vl:7b", "capabilities": ["vision", "completion"]},
        ]
    }

    def mock_urlopen(req, timeout=None):
        return MockHTTPResponse(json.dumps(mock_data).encode("utf-8"))

    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen)

    from src.adapters.ollama_adapter import model_supports_vision, ollama_model_supports_vision

    assert ollama_model_supports_vision("qwen2.5vl:7b") is True
    assert model_supports_vision(
        ModelSpec(
            id="qwen2.5vl-7b",
            name="Qwen 2.5 VL 7B (Ollama)",
            provider_id="ollama",
            api_model="qwen2.5vl:7b",
            base_url="http://localhost:11434/v1",
        )
    ) is True


def test_chat_ollama(monkeypatch) -> None:
    tags_called = False
    chat_called = False
    chat_payload = None

    def mock_urlopen(req, timeout=None):
        nonlocal tags_called, chat_called, chat_payload
        url = req if isinstance(req, str) else req.get_full_url()
        if "api/tags" in url:
            tags_called = True
            mock_data = {"models": [{"name": "qwen3.6:35b"}]}
            return MockHTTPResponse(json.dumps(mock_data).encode("utf-8"))
        elif "chat/completions" in url or "api/chat" in url:
            chat_called = True
            chat_payload = json.loads(req.data.decode("utf-8"))
            mock_data = {
                "message": {
                    "role": "assistant",
                    "content": "Hello! I am qwen3.6.",
                }
            }
            return MockHTTPResponse(json.dumps(mock_data).encode("utf-8"))
        raise ValueError(f"Unexpected url call: {url}")

    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen)

    logs = []
    model, output = chat_ollama(
        prompt="Who are you?",
        system_prompt="You are helpful.",
        on_log=logs.append,
    )

    assert model == "qwen3.6:35b"
    assert output == "Hello! I am qwen3.6."
    assert tags_called is True
    assert chat_called is True
    assert chat_payload is not None
    assert chat_payload["model"] == "qwen3.6:35b"
    assert chat_payload["messages"] == [
        {"role": "system", "content": "You are helpful."},
        {"role": "user", "content": "Who are you?"},
    ]
    assert any("Discovering local Ollama models..." in log for log in logs)
    assert any("Selected best Ollama model: qwen3.6:35b" in log for log in logs)


def test_chat_ollama_history_includes_current_prompt(monkeypatch) -> None:
    chat_payload = None

    def mock_urlopen(req, timeout=None):
        nonlocal chat_payload
        url = req if isinstance(req, str) else req.get_full_url()
        if "chat/completions" in url or "api/chat" in url:
            chat_payload = json.loads(req.data.decode("utf-8"))
            mock_data = {
                "message": {"role": "assistant", "content": "ok"}
            }
            return MockHTTPResponse(json.dumps(mock_data).encode("utf-8"))
        raise ValueError(f"Unexpected url call: {url}")

    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen)

    _model, _output = chat_ollama(
        prompt="第二句",
        model="qwen3.6:35b",
        history=[
            {"role": "user", "content": "你好"},
            {"role": "assistant", "content": "你好！"},
        ],
    )
    assert chat_payload is not None
    assert chat_payload["messages"][-1] == {"role": "user", "content": "第二句"}
    assert chat_payload["messages"][0] == {"role": "user", "content": "你好"}


def test_chat_ollama_vl_inlines_transcript_for_multi_turn(monkeypatch) -> None:
    chat_payload = None

    def mock_urlopen(req, timeout=None):
        nonlocal chat_payload
        url = req if isinstance(req, str) else req.get_full_url()
        if "api/chat" in url:
            chat_payload = json.loads(req.data.decode("utf-8"))
            body = {"message": {"role": "assistant", "content": "你上句说的是你是谁"}}
            return MockHTTPResponse(json.dumps(body).encode("utf-8"))
        raise ValueError(f"Unexpected url call: {url}")

    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen)

    _model, output = chat_ollama(
        prompt="我上句说的什么",
        model="qwen2.5vl:7b",
        history=[
            {"role": "user", "content": "你是谁"},
            {"role": "assistant", "content": "我是通义千问。"},
            {"role": "user", "content": "我上句说的什么"},
        ],
    )
    assert chat_payload is not None
    assert chat_payload["stream"] is False
    assert len(chat_payload["messages"]) == 1
    last = chat_payload["messages"][0]["content"]
    assert "[Conversation so far]" in last
    assert "User: 你是谁" in last
    assert "Assistant: 我是通义千问。" in last
    assert "[Current question]" in last
    assert "我上句说的什么" in last
    assert "你是谁" in output


def test_glm_family_vision_detection() -> None:
    """#68（docs.bigmodel.cn 查证）：GLM-5 系纯文本；GLM-4.xV 变体才有视觉。"""
    from src.adapters.ollama_adapter import model_supports_vision

    def spec(api_model: str) -> ModelSpec:
        return ModelSpec(
            id=api_model, name=api_model, provider_id="custom",
            api_model=api_model, base_url="https://open.bigmodel.cn/api/paas/v4",
        )

    assert model_supports_vision(spec("glm-5.2")) is False
    assert model_supports_vision(spec("glm-5")) is False
    assert model_supports_vision(spec("glm-4.6v")) is True
    assert model_supports_vision(spec("glm-4.6v-flash")) is True
    assert model_supports_vision(spec("glm-4v-plus")) is True
    # 非 GLM 家族维持乐观策略不误伤
    assert model_supports_vision(spec("gpt-4o")) is True


def test_kimi_k3_vision_supported() -> None:
    """2026-07-21 用户实锤（Moonshot 官方文档）：Kimi K2.6+/K3 原生支持视觉理解——
    kimi/moonshot 移出纯文本表，图片通道不再被锁死（此前按 GLM 纯文本一刀切）。"""
    from src.adapters.ollama_adapter import model_supports_vision

    def spec(api_model: str, provider: str = "custom") -> ModelSpec:
        return ModelSpec(
            id=api_model, name=api_model, provider_id=provider,
            api_model=api_model, base_url="https://api.moonshot.cn/v1",
        )

    assert model_supports_vision(spec("kimi-k3")) is True
    assert model_supports_vision(spec("kimi-k2.7-code")) is True
    assert model_supports_vision(spec("moonshot-v1-128k")) is None
    # deepseek 纯文本主模型仍拦截
    assert model_supports_vision(spec("deepseek-chat", "deepseek")) is False
    assert model_supports_vision(spec("deepseek-vl2", "deepseek")) is True  # 视觉变体放行
