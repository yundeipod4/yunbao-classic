"""WebSocket dispatch_preview must not be routed as plain chat text."""

from fastapi.testclient import TestClient

from src.main import app

client = TestClient(app)


def test_ws_dispatch_preview_not_plain_chat() -> None:
    with client.websocket_connect("/ws/runs/run_d34_ws_route") as ws:
        ws.receive_json()
        ws.send_json({"action": "dispatch_preview", "text": "hello without agent"})
        resp = ws.receive_json()
    assert resp["event"] == "dispatch_preview"
    assert resp["data"]["ok"] is False


def test_ws_full_cli_capacity_returns_dispatch_error_without_losing_state(monkeypatch, tmp_path):
    from copy import deepcopy
    from src.main import _get_or_create_run, _commit_run_state

    run_id = "dispatch-capacity-test"
    monkeypatch.setattr("src.terminal_dispatch_runtime.resolve_run_execution_workspace", lambda *_a: str(tmp_path))
    state = _get_or_create_run(run_id)
    state["pty_lanes"] = [
        {"lane_id": f"lane_{i}", "agent_type": "claude-cli", "status": "running", "collapsed": i > 0}
        for i in range(4)
    ]
    state["dispatch_log"] = [{"id": "prior"}]
    _commit_run_state(run_id, state)
    before = deepcopy(state)
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        ws.send_json({"action": "dispatch_confirm", "text": "@Codex CLI 继续"})
        response = ws.receive_json()
        assert response["event"] == "dispatch_error"
        assert "运行额度已满" in response["data"]["error"]
        ws.send_json({"action": "dispatch_preview", "text": "not a dispatch"})
        assert ws.receive_json()["event"] == "dispatch_preview"
    after = _get_or_create_run(run_id)
    for key in ["pty_lanes", "dispatch_log", "pending_pty_inject", "messages"]:
        assert after.get(key) == before.get(key)


def test_ws_material_reaches_runner_and_engine_without_mutating_text(task_note_material, monkeypatch):
    from src.engine_router import EngineResult
    captured = []

    def route(**kwargs):
        captured.append(kwargs)
        return EngineResult(engine="Fake", output="done", logs=[])

    monkeypatch.setattr("src.engine_router.route_engine", route)
    with client.websocket_connect("/ws/runs/material-ws") as ws:
        ws.receive_json()
        ws.send_json({"text": "只补验证", "client_message_id": "chosen", "task_note_materials": [task_note_material]})
        for _ in range(30):
            event = ws.receive_json()
            if event["event"] == "message" and event["data"].get("message", {}).get("text") == "done":
                break
        else:
            raise AssertionError("No final reply")
    from src.main import _get_or_create_run
    message = next(item for item in _get_or_create_run("material-ws")["messages"] if item["id"] == "chosen")
    assert message["text"] == "只补验证"
    assert message["task_note_materials"] == [task_note_material]
    assert captured[0]["history"][-1]["content"].count("selection-one") == 1


def test_ws_invalid_material_does_not_create_user_or_start_engine(monkeypatch):
    from src.main import _get_or_create_run
    def route(**kwargs):
        raise AssertionError("Invalid material must not start a model")
    monkeypatch.setattr("src.engine_router.route_engine", route)
    with client.websocket_connect("/ws/runs/invalid-material-ws") as ws:
        ws.receive_json()
        ws.send_json({"text": "hello", "task_note_materials": [{"kind": "unknown"}]})
        event = ws.receive_json()
        assert event["event"] == "error"
        assert event["data"]["code"] == "INVALID_MATERIAL"
    assert not _get_or_create_run("invalid-material-ws")["messages"]


def test_workflow_material_gap_is_rejected_explicitly_not_silently_dropped(task_note_material):
    from src.main import _get_or_create_run
    from src.run_state_store import save_run_state
    state = _get_or_create_run("material-workflow")
    state["workflow_id"] = "not-a-plain-conversation"
    save_run_state(state)
    with client.websocket_connect("/ws/runs/material-workflow") as ws:
        ws.receive_json()
        ws.send_json({"text": "hello", "client_message_id": "unsupported-user", "task_note_materials": [task_note_material]})
        response = ws.receive_json()
        assert response["event"] == "error"
        assert response["data"]["code"] == "MATERIAL_TARGET_UNSUPPORTED"
        assert response["data"]["request_id"] == "unsupported-user"
    assert not _get_or_create_run("material-workflow")["messages"]
