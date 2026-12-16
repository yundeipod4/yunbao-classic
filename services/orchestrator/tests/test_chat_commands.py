"""Manual chat commands shared by task and Notes companion runs."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from src.main import _commit_run_state, app
from src.state import initial_state
from src.workspace import add_workspace


def _message(index: int) -> dict[str, str]:
    return {
        "id": f"message-{index}",
        "agent": "User" if index % 2 == 0 else "Clutch Agent",
        "text": f"message {index}",
        "time": "2026-08-16 00:00:00",
    }


def test_manual_compact_uses_same_runtime_for_task_and_note_companion(
    tmp_path: Path,
    monkeypatch,
) -> None:
    workspace = tmp_path / "project"
    workspace.mkdir()
    add_workspace(str(workspace))

    async def fake_digest(*_args, **_kwargs) -> str:
        return "保留结构化进度和未完成事项。"

    monkeypatch.setattr("src.compaction._generate_llm_digest", fake_digest)
    client = TestClient(app)

    for run_id, scope in (
        ("task-run", "task"),
        ("note-run", "note_companion"),
    ):
        state = initial_state(run_id)
        state["messages"] = [_message(index) for index in range(8)]
        state["conversation_scope"] = scope
        _commit_run_state(run_id, state)

        response = client.post(f"/api/runs/{run_id}/compact")

        assert response.status_code == 200
        body = response.json()
        assert body["compacted"] is True
        assert body["message_count"] == 9
        from src.run_state_store import load_run_state
        from src.chat_history import model_request_messages
        restored = load_run_state(run_id)
        assert {f"message-{i}" for i in range(8)} <= {m["id"] for m in restored["messages"]}
        assert len(model_request_messages(restored["messages"])) == 6
        assert body["conversation_scope"] == scope


def test_manual_compact_reports_short_conversation_without_mutation() -> None:
    state = initial_state("short-run")
    state["messages"] = [_message(index) for index in range(4)]
    _commit_run_state("short-run", state)

    response = TestClient(app).post("/api/runs/short-run/compact")

    assert response.status_code == 200
    assert response.json()["compacted"] is False
    assert response.json()["message_count"] == 4


def test_manual_summary_failure_returns_error_without_committing_boundary(monkeypatch):
    from types import SimpleNamespace
    from src.run_state_store import load_run_state

    state = initial_state("manual-summary-failure")
    state["messages"] = [_message(index) for index in range(8)]
    _commit_run_state(state["run_id"], state)
    before = load_run_state(state["run_id"])

    def summarize(*args, **kwargs):
        raise RuntimeError("synthetic summary unavailable")

    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    response = TestClient(app).post(f"/api/runs/{state['run_id']}/compact")
    assert response.status_code == 502
    assert response.json()["detail"]["code"] == "context_compaction_failed"
    assert load_run_state(state["run_id"]) == before
