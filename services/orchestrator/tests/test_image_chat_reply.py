"""Plain chat with image-generation models (Agnes Image)."""

from __future__ import annotations

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from src.llm.router import BUILTIN_MODELS
from src.main import ChatReplyRuntimeError, _llm_chat_reply, app, initial_state

client = TestClient(app)


class _FakeImageRouter:
    _models = BUILTIN_MODELS

    def get_active_model(self):
        return BUILTIN_MODELS["agnes-image-2.1-flash"]

    @property
    def active_model_id(self) -> str:
        return "agnes-image-2.1-flash"

    def resolve_for_model(self, model_id: str | None = None):
        return BUILTIN_MODELS["agnes-image-2.1-flash"], "sk-test"

    def require_api_key(self, _provider_id: str, api_key: str | None) -> str:
        return api_key or ""


@pytest.mark.asyncio
async def test_llm_chat_reply_image_model_rejects_vision_input(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeImageRouter())

    data_url = "data:image/png;base64,abc"
    with pytest.raises(ChatReplyRuntimeError) as caught:
        await _llm_chat_reply(
            initial_state("run_img_vision"),
            f"[image: {data_url}]\n这个图片说了什么",
        )
    assert "不能读取" in str(caught.value) or "cannot read uploaded" in str(caught.value)


@pytest.mark.asyncio
async def test_llm_chat_reply_uses_image_adapter(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeImageRouter())

    with patch(
        "src.image_router.generate_image_for_model",
        return_value={"url": "https://example.com/white-dog.png"},
    ) as mocked:
        (
            _label,
            engine,
            reply_text,
            _logs,
            _session_id,
            _pause,
            _files,
            _raw,
            _events,
            _shell_recovered,
        ) = await _llm_chat_reply(initial_state("run_img"), "生成一张白色的狗的照片")

    mocked.assert_called_once()
    assert engine == "Agnes Image 2.1 Flash"
    assert "https://example.com/white-dog.png" in reply_text


@pytest.mark.asyncio
async def test_llm_chat_reply_image_failure_is_not_an_assistant_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeImageRouter())

    with patch(
        "src.image_router.generate_image_for_model",
        side_effect=RuntimeError("image provider unavailable"),
    ):
        with pytest.raises(ChatReplyRuntimeError, match="image provider unavailable"):
            await _llm_chat_reply(initial_state("run_img_failed"), "生成一张图")


@pytest.mark.parametrize("fail", [False, True])
def test_image_measurement_survives_runner_seal_storage_and_diagnostics(monkeypatch, fail):
    import io
    import json
    from src.run_state_store import load_run_state
    from src.task_notes_sources import capture_note_diagnostics

    monkeypatch.setattr("src.engine_router.tool_available_for_routing", lambda _tool_id: False)
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeImageRouter())
    payload = {"data": [] if fail else [{"b64_json": "AA=="}],
               "usage": {"input_tokens": 12, "output_tokens": 30,
                         "input_tokens_details": {"text_tokens": 10, "image_tokens": 2}}}
    monkeypatch.setattr("urllib.request.urlopen", lambda *args, **kwargs: io.BytesIO(json.dumps(payload).encode()))
    run_id = f"run-image-measure-{fail}"
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        ws.send_json({"text": "生成一张图片"})
        while True:
            event = ws.receive_json()
            if event.get("event") == "state_patch" and event["data"]["patch"].get("status") in {"idle", "failed"}:
                break
    restored = load_run_state(run_id)
    measured = [message["modelRequests"] for message in restored["messages"] if message.get("modelRequests")]
    assert len(measured) == 1
    request = measured[0]["requests"][0]
    assert request["status"] == ("failed" if fail else "completed")
    assert request["attempts"][0]["usage"]["inputTextTokens"] == 10
    diagnostics = capture_note_diagnostics(restored)
    assert [source.data["modelRequests"] for source in diagnostics.sources
            if source.key.kind == "message" and source.data.get("modelRequests")] == measured


def test_ws_plain_chat_image_model(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("src.engine_router.tool_available_for_routing", lambda _tool_id: False)
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeImageRouter())

    with patch(
        "src.image_router.generate_image_for_model",
        return_value={"url": "https://example.com/white-dog.png"},
    ):
        with client.websocket_connect("/ws/runs/run_image_chat") as ws:
            ws.receive_json()
            ws.send_json({"text": "生成一张白色的狗的照片"})
            events = []
            saw_idle = False
            saw_assistant_notification = False
            while True:
                event = ws.receive_json()
                events.append(event)
                if (
                    event.get("event") == "state_patch"
                    and event.get("data", {}).get("patch", {}).get("status") == "idle"
                ):
                    saw_idle = True
                if (
                    event.get("event") == "message"
                    and event.get("data", {}).get("message", {}).get("agent")
                    == "云宝助手"
                ):
                    saw_assistant_notification = True
                if saw_idle and saw_assistant_notification:
                    break

    reply = next(
        event["data"]["message"]
        for event in events
        if event.get("event") == "message"
        and event["data"]["message"]["agent"] == "云宝助手"
    )
    assert "https://example.com/white-dog.png" in reply["text"]
    assert reply.get("runtimeEngine") == "Agnes Image 2.1 Flash"
    assert not any(
        event.get("event") == "log" and "[CHAT] Starting MCP ReAct" in event["data"].get("message", "")
        for event in events
    )


@pytest.mark.asyncio
async def test_llm_chat_reply_codex_ignores_footer_image_model(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.engine_router import EngineResult

    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeImageRouter())
    monkeypatch.setattr(
        "src.agent_storage.get_agent_by_id",
        lambda _agent_id: {
            "id": "agent-codex",
            "name": "Codex",
            "agentType": "codex-cli",
        },
    )

    def fake_route_engine(**_kwargs):
        return EngineResult(
            engine="Codex CLI (Hybrid)",
            output="你上句说的是「你好」",
            logs=[],
        )

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)

    with patch("src.image_router.generate_image_for_model") as mocked_image:
        (
            label,
            engine,
            reply_text,
            _logs,
            _session_id,
            _pause,
            _files,
            _raw,
            _events,
            _shell_recovered,
        ) = await _llm_chat_reply(
            initial_state("run_codex_no_image"),
            "我上句说了什么",
            agent_id="agent-codex",
            session_model_id="agnes-image-2.1-flash",
        )

    mocked_image.assert_not_called()
    assert label == "Codex"
    assert "Codex" in engine
    assert "你好" in reply_text
