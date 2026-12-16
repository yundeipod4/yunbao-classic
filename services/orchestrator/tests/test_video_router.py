"""Video model router tests."""

from __future__ import annotations

from pathlib import Path

import pytest

from src.llm.router import BUILTIN_MODELS, ModelSpec
from src.video_router import (
    format_video_reply,
    is_video_model,
    resolve_video_backend,
)


def test_is_video_model_uses_model_kind() -> None:
    assert is_video_model(BUILTIN_MODELS["agnes-video-v2.0"])
    assert not is_video_model(BUILTIN_MODELS["agnes-image-2.1-flash"])
    assert not is_video_model(BUILTIN_MODELS["agnes-2.0-flash"])


@pytest.mark.parametrize("fail", [False, True])
def test_video_capture_survives_runner_seal_and_disk_diagnostics(monkeypatch, fail):
    import io
    import json
    from fastapi.testclient import TestClient
    from src.main import app
    from src.run_state_store import load_run_state
    from src.task_notes_sources import capture_note_diagnostics

    from src.llm.router import LLMProviderRouter

    spec = BUILTIN_MODELS["agnes-video-v2.0"]
    router = LLMProviderRouter(
        _models={spec.id: spec}, _active_model_id=spec.id,
        _api_keys={spec.provider_id: "test-key"},
    )

    def request(req, **kwargs):
        payload = {"video_id": "vid"} if req.method == "POST" else {
            "status": "failed" if fail else "completed", "video_url": "https://fixture.invalid/out.mp4",
        }
        return io.BytesIO(json.dumps(payload).encode())

    monkeypatch.setattr("src.engine_router.tool_available_for_routing", lambda _: False)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("urllib.request.urlopen", request)
    monkeypatch.setattr("src.adapters.agnes_video_adapter.prepare_video_prompt", lambda prompt, **_: prompt)
    monkeypatch.setattr("src.video_router.persist_generated_video", lambda result: result)
    run_id = f"run-video-measure-{fail}"
    with TestClient(app).websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        ws.send_json({"text": "Generate a video"})
        while True:
            event = ws.receive_json()
            if event.get("event") == "state_patch" and event["data"]["patch"].get("status") in {"idle", "failed"}:
                break
    restored = load_run_state(run_id)
    measured = [message["modelRequests"] for message in restored["messages"] if message.get("modelRequests")]
    assert len(measured) == 1
    record = measured[0]["requests"][0]
    assert record["status"] == ("failed" if fail else "completed")
    assert len(record["attempts"]) == 2
    assert all(attempt["usage"] is None for attempt in record["attempts"])
    diagnostics = capture_note_diagnostics(restored)
    assert [source.data["modelRequests"] for source in diagnostics.sources
            if source.key.kind == "message" and source.data.get("modelRequests")] == measured


def test_resolve_video_backend_explicit() -> None:
    spec = ModelSpec(
        id="custom-vid",
        name="Custom Video",
        provider_id="custom",
        api_model="agnes-video-v2.0",
        base_url="https://apihub.agnes-ai.com",
        model_kind="video",
        video_backend="agnes",
    )
    assert resolve_video_backend(spec) == "agnes"


def test_resolve_video_backend_infers_agnes() -> None:
    assert resolve_video_backend(BUILTIN_MODELS["agnes-video-v2.0"]) == "agnes"


def test_format_video_reply() -> None:
    text = format_video_reply({"video_url": "https://cdn.example.com/a.mp4"})
    assert "[video: https://cdn.example.com/a.mp4]" in text


def test_format_video_reply_uses_workspace_media_when_persisted(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    video_bytes = b"\x00\x00\x00\x18ftypmp42"
    rel = ".clutch/generated/videos/vid_test.mp4"

    class FakeResp:
        def read(self, _n: int) -> bytes:
            return video_bytes

        def __enter__(self) -> "FakeResp":
            return self

        def __exit__(self, *_args: object) -> bool:
            return False

    monkeypatch.setattr(
        "src.video_router.urllib.request.urlopen",
        lambda *_a, **_k: FakeResp(),
    )
    monkeypatch.setattr(
        "src.workspace.get_workspace",
        lambda: {"workspace_path": str(tmp_path)},
    )
    monkeypatch.setattr("src.workspace.require_workspace", lambda: tmp_path)

    def fake_resolve_allowed_path(path: str) -> Path:
        target = tmp_path / path
        target.parent.mkdir(parents=True, exist_ok=True)
        return target

    monkeypatch.setattr("src.workspace.resolve_allowed_path", fake_resolve_allowed_path)

    text = format_video_reply(
        {"video_url": "https://cdn.example.com/a.mp4", "video_id": "vid_test"},
    )
    assert "[video: /api/workspace/media?path=" in text
    assert rel.replace("/", "%2F") in text or ".clutch" in text
    assert (tmp_path / rel).is_file()
