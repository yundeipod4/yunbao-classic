"""File rewind is a run-scoped route, not an active-workspace side effect."""

from __future__ import annotations

from fastapi.testclient import TestClient


def test_rewind_route_restores_run_workspace_without_fabricating_chat(tmp_path) -> None:
    from src.file_rewind import snapshot_before_write
    from src.main import _run_states, app
    from src.state import initial_state
    from src.workspace import (
        bind_effective_workspace_root,
        release_effective_workspace_root,
    )

    workspace = tmp_path / "workspace"
    workspace.mkdir()
    target = workspace / "answer.txt"
    target.write_text("before\n", encoding="utf-8")
    run_id = "run-rewind-route"
    state = initial_state(run_id)
    state["workspace_path"] = str(workspace)  # type: ignore[typeddict-unknown-key]
    _run_states[run_id] = state

    token = bind_effective_workspace_root(workspace)
    try:
        snapshot_before_write(run_id, "answer.txt")
    finally:
        release_effective_workspace_root(token)
    target.write_text("after\n", encoding="utf-8")

    response = TestClient(app).post(f"/api/runs/{run_id}/rewind", json={"count": 1})

    assert response.status_code == 200
    assert target.read_text(encoding="utf-8") == "before\n"
    body = response.json()
    assert body["restored"] == [{"path": "answer.txt", "restored": True}]
    assert "answer.txt" in body["detail"]
    assert "message" not in body
    assert "state" not in body
    assert _run_states[run_id]["messages"] == []
