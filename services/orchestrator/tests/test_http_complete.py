"""HTTP chat completion parsing tests."""

from __future__ import annotations

import io
import json
import urllib.error
import urllib.request
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from src.llm.http_complete import http_chat_complete


@pytest.mark.parametrize('field', ['reasoning_content', 'reasoning'])
def test_provider_reasoning_reduces_remaining_output_budget(field):
    from src.llm.model_request_policy import resolve_output_budget

    kwargs = dict(provider_id='custom', base_url='https://fixture.invalid', api_model='fixture',
                  max_tokens=8000, context_window=10000)
    plain = [{'role': 'assistant', 'content': 'checking'}]
    with_reasoning = [{**plain[0], field: 'thinking ' * 2000}]
    assert resolve_output_budget(**kwargs, messages=with_reasoning).max_tokens < resolve_output_budget(**kwargs, messages=plain).max_tokens


@pytest.mark.parametrize("reasoning, effort, timeout, expected", [
    ("", "", 120, 120), ("enabled", "", 120, 180), ("", "high", 120, 180),
    ("enabled", "", 25, 25), ("", "max", 240, 240),
])
def test_sync_stream_uses_effective_timeout_without_a_second_cap(reasoning, effort, timeout, expected):
    wire = b'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n'
    with patch("urllib.request.urlopen", return_value=io.BytesIO(wire)) as network:
        assert http_chat_complete(
            provider_id="custom", base_url="https://fixture.invalid/v1", api_model="test", api_key="",
            messages=[], reasoning=reasoning, reasoning_effort=effort, timeout_sec=timeout,
            reasoning_capabilities={"toggle_supported": True, "efforts_supported": ["high", "max"]},
        ) == "ok"
    assert network.call_args.kwargs["timeout"] == expected


@pytest.mark.parametrize("formatter", ["_openai_body", "_anthropic_body"])
@pytest.mark.parametrize("source_kind", ["message", "prompt_layer", "compaction"])
def test_input_provenance_is_never_part_of_provider_wire(formatter, source_kind):
    from copy import deepcopy
    from src.llm import http_complete

    messages = [{"role": role, "content": "visible content"} for role in ("system", "user", "assistant")]
    expected = getattr(http_complete, formatter)("model", messages, 100)
    for message in messages:
        message["yunbao_input_sources"] = [{"kind": source_kind, "id": "internal-source-only", "characters": 15}]
        if source_kind == "prompt_layer":
            message["yunbao_input_sources"][0]["components"] = {"items": [
                {"kind": "rule_file", "id": "INTERNAL_RULE.md", "characters": 3, "truncated": True},
            ], "omitted": 0}
    before = deepcopy(messages)
    actual = getattr(http_complete, formatter)("model", messages, 100)
    assert actual == expected
    assert "internal-source-only" not in json.dumps(actual)
    assert messages == before


@pytest.mark.parametrize("wire, reason", [
    (b'data: {"error":{"message":"provider failure"}}\n\ndata: [DONE]\n', "provider_error"),
    (b'data: {"choices":[{"delta":{"content":"partial"}}]}\n', "incomplete_stream"),
    (b'data: {broken}\n', "malformed_stream"),
    (b'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\ndata: [DONE]\n', "length"),
])
def test_failed_stream_is_not_empty_success_or_a_chargeable_retry(wire, reason):
    deltas = []
    with patch("urllib.request.urlopen", return_value=io.BytesIO(wire)) as network:
        with pytest.raises(RuntimeError, match=reason):
            http_chat_complete(provider_id="custom", base_url="http://fixture.invalid",
                               api_model="test", api_key="", messages=[],
                               on_text_delta=deltas.append)
    assert network.call_count == 1
    if reason == "incomplete_stream":
        assert deltas == ["partial"], "Already delivered text must remain available"


def test_stream_read_failure_after_delta_does_not_restart_response():
    class Interrupted(io.BytesIO):
        def __iter__(self):
            yield b'data: {"choices":[{"delta":{"content":"partial"}}]}\n'
            raise TimeoutError("socket idle")

    with patch("urllib.request.urlopen", return_value=Interrupted()) as network:
        with pytest.raises(RuntimeError, match="incomplete_stream"):
            http_chat_complete(provider_id="custom", base_url="http://fixture.invalid",
                               api_model="test", api_key="", messages=[])
    assert network.call_count == 1


@pytest.mark.parametrize("names, declared, expected", [
    (["clutch-tools__read_file", "clutch-tools__read_file"], ["clutch-tools__read_file"], "clutch-tools__read_file"),
    (["clutch-tools__read_", "file"], ["clutch-tools__read_file"], "clutch-tools__read_file"),
    (["echo", "echo"], ["echo", "echoecho"], "echoecho"),
    (["unknown", "unknown"], ["clutch-tools__read_file"], "unknownunknown"),
])
def test_stream_tool_names_preserve_fragments_but_not_repeated_registered_full_names(names, declared, expected):
    chunks = [
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call-1", "function": {
            "name": names[0], "arguments": '{"path":"same',
        }}]}}]},
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {
            "name": names[1], "arguments": 'same"}',
        }}]}, "finish_reason": "tool_calls"}]},
    ]
    wire = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n"
    with patch("urllib.request.urlopen", return_value=io.BytesIO(wire.encode())) as network:
        result = http_chat_complete(
            provider_id="custom", base_url="https://fixture.invalid/v1", api_model="fixture", api_key="",
            messages=[{"role": "user", "content": "read"}],
            tools=[{"type": "function", "function": {"name": name, "parameters": {"type": "object"}}} for name in declared],
        )
    assert network.call_count == 1
    assert len(result["tool_calls"]) == 1
    call = result["tool_calls"][0]
    assert call["id"] == "call-1"
    assert call["function"]["name"] == expected
    assert json.loads(call["function"]["arguments"]) == {"path": "samesame"}


def test_stream_interleaved_tool_names_and_arguments_keep_call_identity():
    chunks = [
        {"choices": [{"delta": {"tool_calls": [
            {"index": 0, "id": "first", "function": {"name": "read_file", "arguments": '{"path":"a'}},
            {"index": 1, "id": "second", "function": {"name": "read_file", "arguments": '{"path":"b'}},
        ]}}]},
        {"choices": [{"delta": {"tool_calls": [
            {"index": 1, "function": {"name": "read_file", "arguments": '.md"}'}},
            {"index": 0, "function": {"name": "read_file", "arguments": '.txt"}'}},
        ]}, "finish_reason": "tool_calls"}]},
    ]
    wire = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n"
    with patch("urllib.request.urlopen", return_value=io.BytesIO(wire.encode())):
        result = http_chat_complete(provider_id="custom", base_url="https://fixture.invalid/v1",
                                    api_model="fixture", api_key="", messages=[], tools=[{
                                        "type": "function", "function": {"name": "read_file", "parameters": {"type": "object"}},
                                    }])
    assert [(call["id"], call["function"]["name"], json.loads(call["function"]["arguments"]))
            for call in result["tool_calls"]] == [
                ("first", "read_file", {"path": "a.txt"}),
                ("second", "read_file", {"path": "b.md"}),
            ]


@pytest.mark.parametrize("finish", ["length", "content_filter"])
def test_truncated_or_filtered_nonstream_result_cannot_dispatch_tools(finish):
    from src.llm.http_complete import _openai_result

    data = {"choices": [{"finish_reason": finish, "message": {
        "content": "partial", "tool_calls": [{"function": {
            "name": "write_file", "arguments": '{"path":'
        }}],
    }}]}
    with pytest.raises(RuntimeError, match=finish):
        _openai_result(data, [{}])


@pytest.mark.parametrize("transport", ["openai", "anthropic"])
def test_output_limit_retains_only_text_and_typed_cause(transport):
    from src.llm.http_complete import _anthropic_result, _openai_result

    if transport == "openai":
        complete = _openai_result
        data = {"choices": [{"finish_reason": "length", "message": {
            "content": "已取得部分结果", "tool_calls": [{"function": {
                "name": "write_file", "arguments": '{"path":',
            }}],
        }}]}
    else:
        complete = _anthropic_result
        data = {"stop_reason": "max_tokens", "content": [
            {"type": "text", "text": "已取得部分结果"},
            {"type": "tool_use", "name": "write_file", "input": {}},
        ]}
    with pytest.raises(RuntimeError) as raised:
        complete(data, [{}])
    assert getattr(raised.value, "code", None) == "output_limit"
    assert raised.value.partial_text == "已取得部分结果"
    assert raised.value.has_tool_calls is True
    assert not hasattr(raised.value, "tool_calls")


@pytest.mark.parametrize("finish, label, absent", [
    ("length", "输出上限", "过滤"),
    ("content_filter", "内容过滤", "输出上限"),
])
def test_summary_finish_failure_has_precise_cause_without_claiming_tool_dispatch(finish, label, absent):
    from src.llm.http_complete import _openai_result

    with pytest.raises(RuntimeError) as raised:
        _openai_result({"choices": [{"finish_reason": finish, "message": {"content": "partial"}}]}, None)
    assert label in str(raised.value)
    assert absent not in str(raised.value)
    assert "工具" not in str(raised.value)


@pytest.mark.parametrize("wire, reason", [
    (b'data: {"type":"error","error":{"message":"private"}}\n', "provider_error"),
    (b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"partial"}}\n', "incomplete_stream"),
    (b'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n', "max_tokens"),
])
def test_native_anthropic_stream_failure_does_not_retry(wire, reason, monkeypatch):
    monkeypatch.setattr("src.llm.model_request_policy.resolve_anthropic_transport",
                        lambda **kw: (kw["base_url"], kw["api_model"], kw["api_key"]))
    with patch("urllib.request.urlopen", return_value=io.BytesIO(wire)) as network:
        with pytest.raises(RuntimeError, match=reason):
            http_chat_complete(provider_id="anthropic", base_url="https://api.anthropic.com/v1",
                               api_model="test", api_key="", messages=[])
    assert network.call_count == 1


def test_request_history_preserves_each_transport_attempt_without_secret_payload(monkeypatch):
    from src.llm import context_usage as usage

    capture = getattr(usage, "capture_model_requests", None)
    assert callable(capture), "The original HTTP owner must expose measured request metadata"
    response = MagicMock()
    response.__enter__.return_value = response
    response.__iter__.side_effect = lambda: iter([response.read.return_value])
    response.read.return_value = json.dumps({
        "choices": [{"finish_reason": "stop", "message": {"content": "answer"}}],
        "usage": {"prompt_tokens": 100, "completion_tokens": 20,
                  "prompt_tokens_details": {"cached_tokens": 60},
                  "completion_tokens_details": {"reasoning_tokens": 10}},
    }).encode()
    failures = [
        urllib.error.HTTPError("http://local.test", code, "failure", {}, io.BytesIO(b"private"))
        for code in (502, 503)
    ]
    monkeypatch.setattr("time.sleep", lambda _: None)
    with capture(purpose="chat") as measured:
        with patch("urllib.request.urlopen", side_effect=[*failures, response]):
            assert http_chat_complete(
                provider_id="custom", base_url="http://local.test", api_model="model",
                api_key="secret-key", messages=[{"role": "user", "content": "private-prompt"}],
            ) == "answer"
    assert measured["omitted"] == 0
    assert len(measured["requests"]) == 1
    request = measured["requests"][0]
    assert request["purpose"] == "chat"
    assert request["model"] == "model"
    assert request["status"] == "completed"
    assert request["inputComposition"]["parts"] == [{
        "kind": "user", "items": 1, "characters": 14, "estimatedTokens": 3,
    }]
    attempts = request["attempts"]
    assert [a["number"] for a in attempts] == [1, 2, 3]
    assert [a["transport"] for a in attempts] == ["stream", "json", "json"]
    assert [a["status"] for a in attempts] == ["failed", "failed", "completed"]
    assert [a.get("httpStatus") for a in attempts[:2]] == [502, 503]
    assert [a["errorType"] for a in attempts[:2]] == ["HTTPError", "HTTPError"]
    assert [a["failurePhase"] for a in attempts[:2]] == ["response_headers", "response_headers"]
    assert [a["retryReason"] for a in attempts[:2]] == ["stream_http_fallback", "retryable_http_status"]
    assert "failurePhase" not in attempts[2]
    assert all(a["elapsedMs"] >= 0 for a in attempts)
    assert attempts[0]["usage"] is None
    assert attempts[2]["usage"] == {
        "format": "openai", "inputTokens": 100, "outputTokens": 20,
        "cacheReadTokens": 60, "reasoningTokens": 10,
    }
    serialized = json.dumps(measured)
    assert "secret-key" not in serialized
    assert "private" not in serialized
    assert "answer" not in serialized


@pytest.mark.parametrize("phase", ["stream_read", "json_read", "parse"])
def test_sync_response_failure_records_actual_phase_without_retry(phase, monkeypatch):
    from src.llm import context_usage as cu, http_complete as hc

    class Interrupted(io.BytesIO):
        def read(self, *args):
            raise TimeoutError("PRIVATE_TOKEN")

        def __iter__(self):
            yield b'data: {"choices":[{"delta":{"content":"partial"}}]}\n'
            raise TimeoutError("PRIVATE_TOKEN")

    response = io.BytesIO(b'data: {broken}\n') if phase == "parse" else Interrupted()
    with cu.capture_model_requests(purpose="chat") as captured:
        with patch("urllib.request.urlopen", return_value=response) as network:
            with pytest.raises(hc.LLMResponseError):
                if phase == "json_read":
                    with cu.measure_model_request("fixture", "model"):
                        hc._post_json("https://fixture.invalid", {}, {})
                else:
                    hc.http_chat_complete(provider_id="custom", base_url="https://fixture.invalid",
                                          api_model="test", api_key="", messages=[])
    attempts = captured["requests"][0]["attempts"]
    assert len(attempts) == network.call_count == 1
    assert attempts[0]["failurePhase"] == phase
    assert attempts[0]["errorType"] == "LLMResponseError"
    assert "retryReason" not in attempts[0]
    assert "PRIVATE_TOKEN" not in str(captured)


@pytest.mark.parametrize("stop_at", ["fallback", "backoff"])
@pytest.mark.parametrize("provider", ["custom", "anthropic"])
def test_cancelled_sync_owner_does_not_send_another_attempt(stop_at, provider, monkeypatch):
    import asyncio
    from src.foreground_shell import bind_foreground_context, release_foreground_context
    from src.llm import context_usage as cu, http_complete as hc

    cancelled = False
    calls = []

    def check_cancelled():
        if cancelled:
            raise asyncio.CancelledError()

    def network(request, **kwargs):
        nonlocal cancelled
        calls.append(request)
        if len(calls) == 1:
            cancelled = stop_at == "fallback"
            raise TimeoutError("PRIVATE_TOKEN")
        if len(calls) == 2:
            raise TimeoutError("PRIVATE_TOKEN")
        return io.BytesIO(b'{"choices":[{"finish_reason":"stop","message":{"content":"late"}}]}')

    def backoff(_seconds):
        nonlocal cancelled
        cancelled = True

    monkeypatch.setattr("urllib.request.urlopen", network)
    monkeypatch.setattr("time.sleep", backoff)
    token = bind_foreground_context({"check_cancelled": check_cancelled})
    try:
        with cu.capture_model_requests(purpose="chat") as captured:
            with pytest.raises(asyncio.CancelledError):
                hc.http_chat_complete(provider_id=provider, base_url="https://fixture.invalid",
                                      api_model="test", api_key="", messages=[])
        assert len(calls) == (1 if stop_at == "fallback" else 2)
        assert captured["requests"][0]["status"] == "cancelled"
        assert "PRIVATE_TOKEN" not in str(captured)
    finally:
        release_foreground_context(token)


def test_request_history_missing_usage_is_not_a_zero_bill():
    from src.llm import context_usage as usage

    capture = getattr(usage, "capture_model_requests", None)
    assert callable(capture), "Missing request measurement boundary"
    response = MagicMock()
    response.__enter__.return_value = response
    response.__iter__.side_effect = lambda: iter([response.read.return_value])
    response.read.return_value = b'{"choices":[{"finish_reason":"stop","message":{"content":"answer"}}]}'
    with capture(purpose="chat") as measured:
        with patch("urllib.request.urlopen", return_value=response):
            http_chat_complete(provider_id="custom", base_url="http://local.test",
                               api_model="model", api_key="key", messages=[])
    assert measured["requests"][0]["attempts"][0]["usage"] is None


def test_closed_capture_marks_inflight_request_unknown_and_rejects_late_worker():
    import contextvars
    import threading
    from concurrent.futures import ThreadPoolExecutor
    from src.llm.context_usage import capture_model_requests

    entered, release = threading.Event(), threading.Event()
    response = MagicMock()
    response.__enter__.return_value = response
    response.__iter__.side_effect = lambda: iter([response.read.return_value])
    response.read.return_value = b'{"choices":[{"finish_reason":"stop","message":{"content":"answer"}}]}'

    def send(*args, **kwargs):
        entered.set()
        assert release.wait(2)
        return response

    with ThreadPoolExecutor(max_workers=1) as executor, patch("urllib.request.urlopen", send):
        try:
            with capture_model_requests(purpose="chat") as measured:
                future = executor.submit(contextvars.copy_context().run, lambda: http_chat_complete(
                    provider_id="custom", base_url="http://local.test", api_model="model",
                    api_key="key", messages=[],
                ))
                assert entered.wait(2)
            assert measured["incomplete"] == 1
            assert measured["requests"] == []
            snapshot = json.dumps(measured)
        finally:
            release.set()
        assert future.result(timeout=2) == "answer"
        assert json.dumps(measured) == snapshot


def test_request_capture_resume_stays_bounded_and_reports_omissions():
    from src.llm.context_usage import capture_model_requests

    response = MagicMock()
    response.__enter__.return_value = response
    response.__iter__.side_effect = lambda: iter([response.read.return_value])
    response.read.return_value = b'{"choices":[{"finish_reason":"stop","message":{"content":"answer"}}]}'
    with patch("urllib.request.urlopen", return_value=response):
        with capture_model_requests(purpose="chat") as first:
            for _ in range(128):
                http_chat_complete(provider_id="custom", base_url="http://local.test",
                                   api_model="model", api_key="key", messages=[])
        with capture_model_requests(purpose="chat", previous=first) as resumed:
            http_chat_complete(provider_id="custom", base_url="http://local.test",
                               api_model="model", api_key="key", messages=[])
    assert len(resumed["requests"]) == 128
    assert resumed["omitted"] == 1
    assert first["omitted"] == 0, "Resume must not mutate the previous saved batch"


def test_measurement_does_not_retry_a_malformed_provider_reply():
    from src.llm.context_usage import capture_model_requests

    response = MagicMock()
    response.__enter__.return_value = response
    response.__iter__.return_value = iter([b'[]\n'])
    response.read.return_value = b'[]'
    with capture_model_requests(purpose="chat") as measured:
        with patch("urllib.request.urlopen", return_value=response) as network:
            with pytest.raises(RuntimeError, match="malformed_response"):
                http_chat_complete(provider_id="custom", base_url="http://local.test",
                                   api_model="model", api_key="key", messages=[])
            assert network.call_count == 1, "Observability must not add chargeable retries"
    assert measured["requests"][0]["status"] == "failed"


def test_failed_http_request_cannot_leave_previous_usage(monkeypatch):
    from src.llm.context_usage import record_context_usage, take_context_tokens

    record_context_usage({"usage": {"prompt_tokens": 999}})
    error = urllib.error.HTTPError("http://local.test", 403, "Forbidden", {}, io.BytesIO(b"no"))

    def fail(*args, **kwargs):
        raise error

    monkeypatch.setattr("urllib.request.urlopen", fail)
    with pytest.raises(RuntimeError, match="403"):
        http_chat_complete(provider_id="custom", base_url="http://local.test", api_model="test",
                           api_key="test", messages=[{"role": "user", "content": "hi"}])
    assert take_context_tokens() is None


def test_openai_multimodal_user_message_passthrough() -> None:
    captured: dict[str, Any] = {}

    def fake_urlopen(req: urllib.request.Request, timeout: float = 0) -> MagicMock:
        _ = timeout
        captured["body"] = json.loads(req.data.decode())
        mock_resp = MagicMock()
        mock_resp.read.return_value = json.dumps(
            {"choices": [{"finish_reason": "stop", "message": {"content": "a cat"}}]}
        ).encode()
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__iter__.side_effect = lambda: iter([mock_resp.read.return_value])
        return mock_resp

    messages = [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "what is this?"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,abc"}},
            ],
        }
    ]

    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
        text = http_chat_complete(
            provider_id="ollama",
            base_url="http://localhost:11434",
            api_model="qwen2.5vl:7b",
            api_key="",
            messages=messages,
        )
    assert text == "a cat"
    assert captured["body"]["messages"][0]["content"][1]["type"] == "image_url"


def test_ollama_base_url_normalized_to_v1_prefix() -> None:
    captured: dict[str, Any] = {}

    def fake_urlopen(req: urllib.request.Request, timeout: float = 0) -> MagicMock:
        _ = timeout
        captured["url"] = req.full_url
        mock_resp = MagicMock()
        mock_resp.read.return_value = json.dumps(
            {"choices": [{"finish_reason": "stop", "message": {"content": "ok"}}]}
        ).encode()
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__iter__.side_effect = lambda: iter([mock_resp.read.return_value])
        return mock_resp

    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
        text = http_chat_complete(
            provider_id="ollama",
            base_url="http://localhost:11434",
            api_model="qwen2.5vl:7b",
            api_key="",
            messages=[{"role": "user", "content": "hi"}],
        )
    assert text == "ok"
    assert captured["url"] == "http://localhost:11434/v1/chat/completions"


def test_openai_compatible_response_parsing() -> None:
    payload = {"choices": [{"finish_reason": "stop", "message": {"content": "Hello from model"}}]}
    mock_resp = MagicMock()
    mock_resp.read.return_value = json.dumps(payload).encode()
    mock_resp.__enter__.return_value = mock_resp
    mock_resp.__iter__.side_effect = lambda: iter([mock_resp.read.return_value])

    with patch("urllib.request.urlopen", return_value=mock_resp):
        text = http_chat_complete(
            provider_id="deepseek",
            base_url="https://api.deepseek.com",
            api_model="deepseek-chat",
            api_key="sk-test",
            messages=[{"role": "user", "content": "hi"}],
        )
    assert text == "Hello from model"


@pytest.mark.parametrize("usage,expected", [
    (None, None),
    ({"prompt_tokens": 0}, 0),
    ({"prompt_tokens": 100, "prompt_tokens_details": {"cached_tokens": 60},
      "completion_tokens": 20}, 100),
])
def test_openai_sse_forwards_real_text_deltas_in_provider_order(usage, expected) -> None:
    """The UI stream must be driven by provider SSE chunks, never a timer."""

    class StreamingResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def __iter__(self):
            yield b'data: {"choices":[{"delta":{"content":"Hello"}}]}\n'
            yield b'data: {"choices":[{"delta":{"content":" from"}}]}\n'
            yield b'data: {"choices":[{"delta":{"content":" model"},"finish_reason":"stop"}]}\n'
            if usage is not None:
                # Cumulative usage is replaced, never appended as token deltas.
                yield f'data: {json.dumps({"choices": [], "usage": usage})}\n'.encode()
                yield f'data: {json.dumps({"choices": [], "usage": usage})}\n'.encode()
            yield b'data: [DONE]\n'

    deltas: list[str] = []
    with patch("urllib.request.urlopen", return_value=StreamingResponse()):
        text = http_chat_complete(
            provider_id="deepseek",
            base_url="https://api.deepseek.com",
            api_model="deepseek-chat",
            api_key="sk-test",
            messages=[{"role": "user", "content": "hi"}],
            on_text_delta=deltas.append,
        )

    assert deltas == ["Hello", " from", " model"]
    assert text == "Hello from model"
    from src.llm.context_usage import take_context_tokens

    assert take_context_tokens() == expected


def test_openai_sse_routes_reasoning_deltas_before_answer_deltas() -> None:
    class StreamingResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def __iter__(self):
            yield 'data: {"choices":[{"delta":{"reasoning_content":"先想"}}]}\n'.encode()
            yield 'data: {"choices":[{"delta":{"reasoning_content":"清楚"}}]}\n'.encode()
            yield 'data: {"choices":[{"delta":{"content":"答案"},"finish_reason":"stop"}]}\n'.encode()
            yield b'data: [DONE]\n'

    reasoning: list[str] = []
    answer: list[str] = []
    with patch("urllib.request.urlopen", return_value=StreamingResponse()):
        text = http_chat_complete(
            provider_id="deepseek",
            base_url="https://api.deepseek.com",
            api_model="deepseek-reasoner",
            api_key="sk-test",
            messages=[{"role": "user", "content": "think"}],
            on_text_delta=answer.append,
            on_reasoning_delta=reasoning.append,
        )

    assert reasoning == ["先想", "清楚"]
    assert answer == ["答案"]
    assert text == "答案"


def test_anthropic_response_parsing() -> None:
    payload = {"stop_reason": "end_turn", "content": [{"type": "text", "text": "Bonjour"}]}
    mock_resp = MagicMock()
    mock_resp.read.return_value = json.dumps(payload).encode()
    mock_resp.__enter__.return_value = mock_resp
    mock_resp.__iter__.side_effect = lambda: iter([mock_resp.read.return_value])

    with patch("urllib.request.urlopen", return_value=mock_resp):
        text = http_chat_complete(
            provider_id="anthropic",
            base_url="https://api.anthropic.com/v1",
            api_model="claude-3-7-sonnet-latest",
            api_key="sk-ant",
            messages=[{"role": "user", "content": "salut"}],
        )
    assert text == "Bonjour"


def test_anthropic_sse_forwards_real_text_deltas_in_provider_order() -> None:
    """Native Anthropic must feed the same canonical live stream as other providers."""

    captured: dict[str, Any] = {}

    class StreamingResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def __iter__(self):
            yield b'event: message_start\n'
            yield b'data: {"type":"message_start","message":{"usage":{"input_tokens":3}}}\n'
            yield b'event: content_block_start\n'
            yield b'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n'
            yield b'event: content_block_delta\n'
            yield b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Bon"}}\n'
            yield b'event: content_block_delta\n'
            yield b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"jour"}}\n'
            yield b'event: content_block_stop\n'
            yield b'data: {"type":"content_block_stop","index":0}\n'
            yield b'event: message_delta\n'
            yield b'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n'
            yield b'event: message_stop\n'
            yield b'data: {"type":"message_stop"}\n'

    def fake_urlopen(req: urllib.request.Request, timeout: float = 0) -> StreamingResponse:
        _ = timeout
        captured["body"] = json.loads(req.data.decode())
        return StreamingResponse()

    deltas: list[str] = []
    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
        text = http_chat_complete(
            provider_id="anthropic",
            base_url="https://api.anthropic.com/v1",
            api_model="claude-3-7-sonnet-latest",
            api_key="sk-ant",
            messages=[{"role": "user", "content": "salut"}],
            on_text_delta=deltas.append,
        )

    assert captured["body"]["stream"] is True
    assert deltas == ["Bon", "jour"]
    assert text == "Bonjour"
    from src.llm.context_usage import take_context_tokens

    assert take_context_tokens() == 3, "Output usage must not replace or increase input usage"


def test_anthropic_sse_routes_thinking_deltas_before_answer_deltas() -> None:
    class StreamingResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def __iter__(self):
            yield b'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n'
            yield 'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"先分析"}}\n'.encode()
            yield b'data: {"type":"content_block_stop","index":0}\n'
            yield b'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n'
            yield 'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"结论"}}\n'.encode()
            yield b'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n'
            yield b'data: {"type":"message_stop"}\n'

    reasoning: list[str] = []
    answer: list[str] = []
    with patch("urllib.request.urlopen", return_value=StreamingResponse()):
        text = http_chat_complete(
            provider_id="anthropic",
            base_url="https://api.anthropic.com/v1",
            api_model="claude-3-7-sonnet-latest",
            api_key="sk-ant",
            messages=[{"role": "user", "content": "think"}],
            on_text_delta=answer.append,
            on_reasoning_delta=reasoning.append,
        )

    assert reasoning == ["先分析"]
    assert answer == ["结论"]
    assert text == "结论"


def test_gateway_anthropic_with_tools_uses_openai_transport() -> None:
    """Agnes-style gateways need OpenAI tool schema on /chat/completions."""
    captured: dict[str, Any] = {}

    def fake_urlopen(req: urllib.request.Request, timeout: float = 0) -> MagicMock:
        _ = timeout
        captured["url"] = req.full_url
        captured["body"] = json.loads(req.data.decode())
        mock_resp = MagicMock()
        mock_resp.read.return_value = json.dumps(
            {"choices": [{"finish_reason": "stop", "message": {"content": "ok"}}]}
        ).encode()
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__iter__.side_effect = lambda: iter([mock_resp.read.return_value])
        return mock_resp

    tools = [
        {
            "type": "function",
            "function": {
                "name": "srv__read_file",
                "description": "Read a file",
                "parameters": {"type": "object", "properties": {}},
            },
        }
    ]

    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
        text = http_chat_complete(
            provider_id="anthropic",
            base_url="https://apihub.agnes-ai.com/v1",
            api_model="agnes-2.0-flash",
            api_key="sk-agnes",
            messages=[{"role": "user", "content": "hi"}],
            tools=tools,
        )
    assert text == "ok"
    assert captured["url"].endswith("/chat/completions")
    assert captured["body"]["tools"][0]["type"] == "function"


def test_openai_tool_roundtrip_normalizes_assistant_and_tool_messages() -> None:
    captured: dict[str, Any] = {}

    def fake_urlopen(req: urllib.request.Request, timeout: float = 0) -> MagicMock:
        _ = timeout
        captured["body"] = json.loads(req.data.decode())
        mock_resp = MagicMock()
        mock_resp.read.return_value = json.dumps(
            {"choices": [{"finish_reason": "stop", "message": {"content": "deleted"}}]}
        ).encode()
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__iter__.side_effect = lambda: iter([mock_resp.read.return_value])
        return mock_resp

    messages = [
        {"role": "user", "content": "delete test.txt"},
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "call_1",
                    "function": {
                        "name": "local-fs__move_file",
                        "arguments": {"source": "/test.txt", "destination": "/tmp/x"},
                    },
                }
            ],
        },
        {"role": "tool", "tool_call_id": "call_1", "content": "ok"},
    ]

    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
        text = http_chat_complete(
            provider_id="anthropic",
            base_url="https://apihub.agnes-ai.com/v1",
            api_model="agnes-2.0-flash",
            api_key="sk-agnes",
            messages=messages,
            tools=[{"type": "function", "function": {"name": "x", "parameters": {}}}],
        )
    assert text == "deleted"
    sent = captured["body"]["messages"]
    assert sent[1]["content"] == ""
    assert sent[1]["tool_calls"][0]["type"] == "function"
    assert sent[1]["tool_calls"][0]["function"]["arguments"] == json.dumps(
        {"source": "/test.txt", "destination": "/tmp/x"}
    )
    assert sent[2]["role"] == "tool"
    assert sent[2]["content"] == "ok"


def test_required_tool_choice_reaches_openai_request_body() -> None:
    captured: dict[str, Any] = {}

    def fake_urlopen(req: urllib.request.Request, timeout: float = 0) -> MagicMock:
        _ = timeout
        captured["body"] = json.loads(req.data.decode())
        mock_resp = MagicMock()
        mock_resp.read.return_value = json.dumps(
            {"choices": [{"finish_reason": "stop", "message": {"content": "ok"}}]}
        ).encode()
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__iter__.side_effect = lambda: iter([mock_resp.read.return_value])
        return mock_resp

    tools = [{"type": "function", "function": {"name": "read_file", "parameters": {}}}]
    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
        http_chat_complete(
            provider_id="deepseek",
            base_url="https://api.deepseek.com",
            api_model="deepseek-chat",
            api_key="sk-test",
            messages=[{"role": "user", "content": "read README"}],
            tools=tools,
            tool_choice="required",
        )

    assert captured["body"]["tool_choice"] == "required"


def test_reasoning_toggle_injects_thinking_param() -> None:
    """#36：模型级 reasoning=enabled/disabled → 请求体带 GLM thinking:{type}。"""
    payload = {"choices": [{"finish_reason": "stop", "message": {"content": "ok"}}]}
    captured: list[dict] = []

    def fake_urlopen(req, timeout=None):
        captured.append(json.loads(req.data.decode()))
        mock_resp = MagicMock()
        mock_resp.read.return_value = json.dumps(payload).encode()
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__iter__.side_effect = lambda: iter([mock_resp.read.return_value])
        return mock_resp

    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
        http_chat_complete(
            provider_id="custom",
            base_url="https://gw.example.com/v1",
            api_model="glm-5.2",
            api_key="sk-test",
            messages=[{"role": "user", "content": "hi"}],
            reasoning="disabled",
        )
    assert any(b.get("thinking") == {"type": "disabled"} for b in captured)
    # An unknown gateway does not inherit a same-name model's budget, nor an
    # invented client cap. Explicit thinking controls still reach the wire.
    assert all("max_tokens" not in b for b in captured)


def test_glm53_sends_only_supported_effort_and_never_thinking_toggle() -> None:
    from src.llm import http_complete as hc

    captured: list[dict[str, Any]] = []

    def fake_stream(url, headers, body, *, timeout_sec=None, **_kwargs):
        captured.append(dict(body))
        return {"choices": [{"finish_reason": "stop", "message": {"content": "ok"}}]}

    with patch.object(hc, "_post_openai_stream", side_effect=fake_stream):
        hc.http_chat_complete(
            provider_id="custom",
            base_url="https://gw.example.com/v1",
            api_model="glm-5.3",
            api_key="sk-test",
            messages=[{"role": "user", "content": "hi"}],
            reasoning="",
            reasoning_effort="low",
        )
        with pytest.raises(ValueError, match="不支持"):
            hc.http_chat_complete(
                provider_id="custom", base_url="https://gw.example.com/v1",
                api_model="glm-5.3", api_key="sk-test", messages=[], reasoning_effort="medium",
            )

    assert captured[0]["reasoning_effort"] == "low"
    assert "thinking" not in captured[0]
    assert len(captured) == 1


def test_precharge_403_is_mapped_and_never_retried_non_stream() -> None:
    from src.llm import http_complete as hc

    detail = json.dumps(
        {
            "error": {
                "message": "预扣费额度失败, 用户剩余额度不足",
                "code": "insufficient_user_quota",
            }
        },
        ensure_ascii=False,
    ).encode()
    stream_error = urllib.error.HTTPError(
        "https://gw.example.com/v1/chat/completions",
        403,
        "Forbidden",
        {},
        io.BytesIO(detail),
    )

    with patch.object(hc, "_post_openai_stream", side_effect=stream_error), patch.object(
        hc, "_post_json"
    ) as post_json:
        with pytest.raises(RuntimeError) as caught:
            hc.http_chat_complete(
                provider_id="custom",
                base_url="https://gw.example.com/v1",
                api_model="glm-5.3",
                api_key="sk-test",
                messages=[{"role": "user", "content": "hi"}],
            )

    post_json.assert_not_called()
    assert "预扣额度超过当前 API 钱包" in str(caught.value)
    assert "API key was rejected" not in str(caught.value)


def test_bad_request_does_not_silently_remove_selected_thinking() -> None:
    from src.llm import http_complete as hc

    calls: list[dict] = []

    def fake_stream(url, headers, body, **kwargs):
        raise urllib.error.URLError("stream connection failed")

    def fake_post_json(url, headers, body, *, timeout_sec=None):
        calls.append(dict(body))
        if len(calls) == 1:
            raise RuntimeError("LLM API error 400: unknown parameter thinking")
        return {"choices": [{"finish_reason": "stop", "message": {"content": "degraded ok"}}]}

    with patch.object(hc, "_post_openai_stream", side_effect=fake_stream), patch.object(
        hc, "_post_json", side_effect=fake_post_json
    ):
        with pytest.raises(RuntimeError, match="unknown parameter thinking"):
            hc.http_chat_complete(
                provider_id="custom",
                base_url="https://gw.example.com/v1",
                api_model="glm-5.2",
                api_key="sk-test",
                messages=[{"role": "user", "content": "hi"}],
                reasoning="enabled",
            )
    assert len(calls) == 1
    assert "thinking" in calls[0]


def test_kimi_k3_reasoning_matches_documented_efforts() -> None:
    from src.llm.model_request_policy import (
        model_reasoning_contract,
        reasoning_request_fields,
    )

    contract = model_reasoning_contract("kimi-k3")
    assert contract.toggle_supported is False
    assert contract.efforts_supported == ("low", "high", "max")
    assert contract.default_effort == "max"
    for effort in ("", "low", "high", "max"):
        assert reasoning_request_fields(
            api_model="kimi-k3", reasoning="", reasoning_effort=effort,
        ) == ({"reasoning_effort": effort} if effort else {})
    for effort in ("medium", "xhigh"):
        with pytest.raises(ValueError, match="kimi-k3"):
            reasoning_request_fields(
                api_model="kimi-k3", reasoning="", reasoning_effort=effort,
            )


@pytest.mark.parametrize("api_model", ["deepseek-v4-pro", "deepseek-v4-pro-0813", "deepseek-v4-flash"])
def test_deepseek_v4_reasoning_contract(api_model: str) -> None:
    from src.llm.model_request_policy import model_reasoning_contract

    contract = model_reasoning_contract(api_model)
    assert contract.toggle_supported is True
    assert contract.efforts_supported == ("low", "high", "max")
    assert contract.default_effort == "high"


@pytest.mark.parametrize("effort, expected", [
    ("", None), ("low", "low"), ("high", "high"), ("max", "max"),
    ("medium", "high"), ("xhigh", "high"),
])
def test_deepseek_v4_request_uses_canonical_effort(effort: str, expected: str | None) -> None:
    from src.llm.http_complete import _openai_body

    body = _openai_body("deepseek-v4-pro-0813", [], 4096, reasoning_effort=effort)
    assert body.get("reasoning_effort") == expected
    assert "thinking" not in body  # Default does not force a gateway mode.
    assert body["max_tokens"] == 4096
    disabled = _openai_body("deepseek-v4-pro-0813", [], 4096, "disabled", effort)
    assert disabled["thinking"] == {"type": "disabled"}
    assert "reasoning_effort" not in disabled  # low/high/max would enable thinking.


def test_unknown_profiles_require_a_declaration_instead_of_generic_efforts() -> None:
    from src.llm.model_request_policy import model_reasoning_contract, reasoning_request_fields

    for model in ("deepseek-v3.2", "deepseek-chat", "other-deepseek-v4-proxy", "gpt-custom"):
        assert model_reasoning_contract(model).default_effort == ""
        with pytest.raises(ValueError, match="不支持"):
            reasoning_request_fields(api_model=model, reasoning="", reasoning_effort="xhigh")
        assert reasoning_request_fields(api_model=model, reasoning="", reasoning_effort="xhigh",
            declared={"toggle_supported": False, "efforts_supported": ["xhigh"]}) == {"reasoning_effort": "xhigh"}
    with pytest.raises(ValueError, match="deepseek-v4-pro"):
        reasoning_request_fields(api_model="deepseek-v4-pro", reasoning="", reasoning_effort="unknown")


@pytest.mark.parametrize("api_model", ["kimi-k3", "deepseek-v4-pro-0813"])
def test_stream_400_does_not_retry_without_selected_effort(api_model: str) -> None:
    import io
    import urllib.error
    from src.llm import http_complete as hc

    error = urllib.error.HTTPError(
        "https://fixture.invalid", 400, "bad request", {},
        io.BytesIO(b'unsupported reasoning_effort'),
    )
    with patch.object(hc, "_post_openai_stream", side_effect=error), patch.object(hc, "_post_json") as post:
        with pytest.raises(RuntimeError, match="400"):
            hc.http_chat_complete(
                provider_id="custom", base_url="https://fixture.invalid",
                api_model=api_model, api_key="", messages=[], reasoning_effort="max",
            )
    post.assert_not_called()


def test_custom_model_entry_reasoning_fields() -> None:
    """#36：custom entry 的 reasoning/max_output_tokens 进 ModelSpec。"""
    from src.custom_models import _spec_from_entry

    spec = _spec_from_entry(
        {
            "id": "glm52",
            "name": "GLM 5.2",
            "api_model": "glm-5.2",
            "base_url": "https://gw.example.com/v1",
            "provider_id": "custom",
            "model_kind": "chat",
            "reasoning": "enabled",
            "max_output_tokens": 65536,
        }
    )
    assert spec.reasoning == "enabled"
    assert spec.max_output_tokens == 65536


@pytest.mark.parametrize("stream", [True, False])
def test_anthropic_tool_round_replays_ordered_decision_without_leaking_to_openai(stream, monkeypatch):
    from src.llm.http_complete import _format_openai_messages
    from src.mcp_react import _request_tool_messages

    blocks = [
        {"type": "thinking", "thinking": "private", "signature": "signed"},
        {"type": "text", "text": "Looking"},
        {"type": "redacted_thinking", "data": "opaque"},
        {"type": "tool_use", "id": "check", "name": "inspect", "input": {"path": "."}},
    ]
    if stream:
        events = [
            {"type": "content_block_start", "index": 0,
             "content_block": {"type": "thinking", "thinking": "pri", "signature": ""}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "vate"}},
            *[{"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": part}}
              for part in ("sig", "ned")],
            *[{"type": "content_block_start", "index": index, "content_block": block}
              for index, block in enumerate(blocks[1:], 1)],
            {"type": "message_delta", "delta": {"stop_reason": "tool_use"}},
            {"type": "message_stop"},
        ]
        wire = "".join(f"data: {json.dumps(e)}\n" for e in events).encode()
    else:
        wire = json.dumps({"stop_reason": "tool_use", "content": blocks}).encode()
    final = b'{"stop_reason":"end_turn","content":[{"type":"text","text":"done"}]}'
    monkeypatch.setattr("src.llm.model_request_policy.resolve_anthropic_transport",
                        lambda **kw: (kw["base_url"], kw["api_model"], kw["api_key"]))
    tools = [{"type": "function", "function": {"name": "inspect"}}]
    config = dict(provider_id="anthropic", base_url="https://api.anthropic.com/v1",
                  api_model="fixture", api_key="fixture", tools=tools)
    history = [{"role": "user", "content": "check"}]
    with patch("urllib.request.urlopen", side_effect=[io.BytesIO(wire), io.BytesIO(final)]) as send:
        decision = http_chat_complete(messages=history, **config)
        assert decision["content"] == "Looking"
        history.extend([decision, {"role": "tool", "tool_call_id": "check", "content": "ok"}])
        assert http_chat_complete(messages=_request_tool_messages(history, tools), **config) == "done"
    replay = json.loads(send.call_args.args[0].data)["messages"]
    assert replay[-2] == {"role": "assistant", "content": blocks}
    assert replay[-1]["content"] == [{"type": "tool_result", "tool_use_id": "check", "content": "ok"}]
    openai = _format_openai_messages(history)
    assert openai[-2] == {key: decision[key] for key in ("role", "content", "tool_calls")}


def test_anthropic_converts_composer_and_remote_images_without_mutating_history():
    from src.chat_content import user_message_content_for_llm
    from src.llm.http_complete import _anthropic_body, _format_openai_messages

    content = user_message_content_for_llm("read [image: data:image/png;base64,YQ==]", vision_enabled=True)
    remote = "https://fixture.invalid/img.png"
    content.append({"type": "image_url", "image_url": {"url": remote}})
    messages = [{"role": "user", "content": content}]
    assert _anthropic_body("fixture", messages, 100)["messages"][0]["content"] == [
        {"type": "text", "text": "read"},
        {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "YQ=="}},
        {"type": "image", "source": {"type": "url", "url": remote}},
    ]
    assert [part["type"] for part in _format_openai_messages(messages)[0]["content"]] == [
        "text", "image_url", "image_url",
    ]


@pytest.mark.parametrize("url", ["data:image/bmp;base64,YQ==", "data:image/png,YQ==",
                                 "data:image/png;base64,**", "file:///tmp/fixture"])
def test_anthropic_rejects_invalid_image_before_sending(url):
    from src.llm.http_complete import _anthropic_body, LLMResponseError

    with pytest.raises(LLMResponseError, match="invalid_image") as error:
        _anthropic_body("fixture", [{"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": url}},
        ]}], 100)
    assert url not in str(error.value)


def test_anthropic_tool_replay_reasoning_reduces_remaining_context_budget():
    from src.llm.http_complete import _anthropic_result
    from src.llm.model_request_policy import resolve_output_budget

    call = {"type": "tool_use", "name": "inspect", "id": "one", "input": {}}

    def remaining(reasoning, transport):
        decision = _anthropic_result({"stop_reason": "tool_use", "content": [*reasoning, call]}, [{}])
        return resolve_output_budget(provider_id="anthropic", base_url="https://fixture.invalid",
                                     api_model="fixture", transport=transport, messages=[decision],
                                     context_window=10000, max_tokens=8000).max_tokens

    thinking = [{"type": "thinking", "thinking": "pending " * 2000, "signature": "abc"}]
    assert remaining(thinking, "anthropic_messages") < remaining([], "anthropic_messages")
    assert remaining(thinking, "chat_completions") == remaining([], "chat_completions")
