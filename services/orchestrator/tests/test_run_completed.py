"""run_completed WebSocket event tests — M1-05."""

import asyncio
import threading

import pytest

from fastapi.testclient import TestClient

from src.main import app

client = TestClient(app)


@pytest.fixture(autouse=True)
def authorized_execution_root(tmp_path, monkeypatch):
    from src.workspace import set_workspace

    set_workspace(str(tmp_path))
    monkeypatch.setattr("src.evaluator.evaluate_node_data", lambda _data: ("passed", []))


def test_run_completed_after_passed_run_on_ws_connect() -> None:
    start = client.post("/api/runs/start", json={"workflow_id": "video-production"})
    assert start.status_code == 200
    run_id = start.json()["run_id"]
    assert start.json()["status"] == "passed"

    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        initial = ws.receive_json()
        assert initial["event"] == "state_patch"
        assert initial["data"]["patch"]["status"] == "passed"

        completed = ws.receive_json()
        assert completed["event"] == "run_completed"
        assert completed["data"]["run_id"] == run_id
        assert completed["data"]["status"] == "passed"
        assert completed["data"]["state"]["active_node_id"] == "end"
        assert completed["data"]["timestamp"]


def test_workflow_http_stop_reconnects_as_pause_not_completion() -> None:
    start = client.post("/api/runs/start", json={"workflow_id": "video-production"})
    run_id = start.json()["run_id"]
    client.post(f"/api/runs/{run_id}/stop")

    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        initial = ws.receive_json()
        assert initial["data"]["patch"]["status"] == "refining"
        # A response to the next command bounds the check for a spurious tail.
        ws.send_json({"text": "/continue", "client_message_id": "after-stop",
                      "task_note_materials": [{"kind": "invalid"}]})
        response = ws.receive_json()
        assert response["event"] == "error"
        assert response["data"]["code"] == "INVALID_MATERIAL"
        assert response["data"]["request_id"] == "after-stop"


def test_plain_chat_stop_via_ws_action_sets_idle() -> None:
    with client.websocket_connect("/ws/runs/run_plain_chat_ws_stop") as ws:
        ws.receive_json()
        ws.send_json({"action": "stop_run"})
        saw_idle = False
        for _ in range(4):
            event = ws.receive_json()
            if event["event"] != "state_patch":
                continue
            status = event["data"].get("patch", {}).get("status")
            if status == "idle":
                saw_idle = True
                break
        assert saw_idle


@pytest.mark.parametrize("explicit_target", [False, True])
def test_continue_after_stop_sends_queued_correction_before_generic_prompt(monkeypatch, task_note_material, explicit_target):
    from src import main
    from src.chat_queue import get_backend_chat_queue
    from src.chat_runner import ChatExecutionResult
    from src.state import initial_state

    run_id = f"continue-queued-correction-{explicit_target}"
    seen = []
    started = threading.Event()

    async def execute(request, state, events):
        seen.append(request)
        started.set()
        return ChatExecutionResult(reply_text="received", agent_label="Test")

    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    monkeypatch.setattr(main, "_chat_runner", None)
    state = initial_state(run_id)
    state.update(status="idle", awaiting_continue=True)
    main._run_states[run_id] = state
    get_backend_chat_queue().enqueue(
        run_id, text="先理解我的目标", client_message_id="correction",
        agent_id="queued-agent", model_id="queued-model",
        task_note_materials=[task_note_material],
        skill_invocations=("accepted/evidence",),
    )
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        ws.send_json({"action": "continue_run", "agent_id": "other-agent", "model_id": "other-model",
                      **({"queued_message_id": "correction"} if explicit_target else {})})
        assert started.wait(2), "Continue must reach the existing Runner"
        while True:
            event = ws.receive_json()
            assert event["event"] != "error", event
            message = event.get("data", {}).get("message", {})
            if event["event"] == "message" and message.get("agent") == "Test":
                break
        assert [request.text for request in seen] == ["先理解我的目标"]
        assert seen[0].client_message_id == "correction"
        assert seen[0].agent_id == "queued-agent"
        assert seen[0].model_id == "queued-model"
        assert seen[0].skill_invocations == ("accepted/evidence",)
        assert seen[0].task_note_materials == [task_note_material]
        assert get_backend_chat_queue().snapshot(run_id) == []


def test_continue_without_queue_keeps_the_selected_model(monkeypatch):
    from src import main
    from src.chat_runner import ChatExecutionResult
    from src.state import initial_state

    from src.llm.router import LLMProviderRouter, ModelSpec
    spec = ModelSpec("chosen-model", "Chosen", "custom", "chosen", "https://fixture.invalid")
    monkeypatch.setattr("src.models_config.get_router", lambda: LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id))
    run_id = "continue-selected-model"
    seen = []
    started = threading.Event()

    async def execute(request, state, events):
        seen.append(request)
        started.set()
        return ChatExecutionResult(reply_text="received", agent_label="Test")

    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    monkeypatch.setattr(main, "_chat_runner", None)
    main._run_states[run_id] = {**initial_state(run_id), "awaiting_continue": True}
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        ws.send_json({"action": "continue_run", "agent_id": "chosen-agent", "model_id": "chosen-model"})
        assert started.wait(2), "Continue must reach the selected execution config"
        while True:
            event = ws.receive_json()
            assert event["event"] != "error", event
            if event.get("data", {}).get("message", {}).get("agent") == "Test":
                break
        assert len(seen) == 1
        assert seen[0].model_id == "chosen-model"
        assert seen[0].agent_id == "chosen-agent"


@pytest.mark.parametrize("status", ["awaiting_human", "running"])
def test_continue_cannot_bypass_waiting_or_active_turn(monkeypatch, status):
    from src import main
    from src.chat_runner import ChatExecutionResult
    from src.state import initial_state

    run_id = f"continue-blocked-{status}"

    async def execute(request, state, events):
        return ChatExecutionResult(reply_text="must not run", agent_label="Test")

    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    state = initial_state(run_id)
    state.update(status=status, awaiting_continue=True)
    main._run_states[run_id] = state
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        if status == "awaiting_human":
            assert ws.receive_json()["event"] == "human_required"
        ws.send_json({"action": "continue_run"})
        event = ws.receive_json()
        assert event["event"] == "error"
        assert event["data"]["code"] == "continue_unavailable"
        assert main._run_states[run_id]["messages"] == []


@pytest.mark.parametrize("queued", [False, True])
def test_frozen_session_rejects_plain_input_and_continue_on_the_same_socket(monkeypatch, queued):
    from src import main
    from src.chat_queue import get_backend_chat_queue
    from src.chat_runner import ChatExecutionResult
    from src.run_history import update_run_record, upsert_session
    from src.state import initial_state

    run_id = f"frozen-continue-{queued}"
    seen = []

    async def execute(request, _state, _events):
        seen.append(request)
        return ChatExecutionResult(reply_text="must not run", agent_label="Test")

    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    monkeypatch.setattr(main, "_chat_runner", None)
    main._run_states[run_id] = {**initial_state(run_id), "awaiting_continue": True}
    upsert_session({"run_id": run_id, "title": "Freeze boundary test"})
    if queued:
        get_backend_chat_queue().enqueue(run_id, text="retained", client_message_id="queued")
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        # Freeze after connecting: the existing socket must read the durable gate.
        assert update_run_record(run_id, {"frozen": True})["frozen"] is True
        assert main._session_is_frozen(run_id) is True
        for payload in [
            {"text": "new input", "client_message_id": "new"},
            {"action": "continue_run", "client_message_id": "continue",
             **({"queued_message_id": "queued"} if queued else {})},
        ]:
            ws.send_json(payload)
            event = ws.receive_json()
            assert event["event"] == "error", event
            assert event["data"]["code"] == "session_frozen"
            assert event["data"]["request_id"] == payload["client_message_id"]
        assert seen == []
        assert main._run_states[run_id]["messages"] == []
        assert [item.client_message_id for item in get_backend_chat_queue().snapshot(run_id)] == (
            ["queued"] if queued else []
        )


@pytest.mark.parametrize("kind", ["question", "plan", "tool"])
@pytest.mark.parametrize("stop_channel", ["ws", "http"])
def test_stop_is_received_while_approved_plain_chat_is_still_running(monkeypatch, kind, stop_channel):
    """Exercise the actual WS receive loop + Runner, not just Runner.stop()."""
    from src import main
    from src.mcp_pending import McpPendingApproval, store_pending
    from src.state import initial_state

    run_id = f"stop_after_{kind}"
    started = threading.Event()
    cancelled = threading.Event()
    calls = []

    async def blocked_provider(*_args, **kwargs):
        calls.append(kwargs.get("mcp_approved_tool"))
        await kwargs["emit_lifecycle"]("reasoning", "已返回的真实思考")
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    monkeypatch.setattr(main, "_llm_chat_reply", blocked_provider)
    names = {
        "question": "clutch-tools__ask_user_question",
        "plan": "clutch-tools__propose_plan",
        "tool": "clutch-tools__read_file",
    }
    args = {
        "question": {"question": "是否继续？", "options": [{"id": "yes", "label": "继续"}]},
        "plan": {"title": "修复", "steps": ["补回归"]},
        "tool": {"path": "README.md"},
    }
    store_pending(run_id, McpPendingApproval(
        agent_id="clutch-agent", reply_label="云宝助手", kind=kind,
        chat_messages=[{"role": "user", "content": "继续"}],
        servers=[{"id": "clutch-tools", "virtual": True}],
        tool_call_id=f"{kind}-1", func_name=names[kind], func_args=args[kind], step_idx=0,
    ))
    state = initial_state(run_id)
    state.update(status="awaiting_human")
    main._run_states[run_id] = state

    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        ws.send_json({"action": "human_decision", "decision": "approve", "instructions": "yes", "tool_call_id": f"{kind}-1"})
        try:
            assert started.wait(2), "approval must reach the existing Runner"
            # A duplicate decision cannot enter workflow handling or enqueue a
            # second approved turn while the first is still running.
            ws.send_json({"action": "human_decision", "decision": "approve", "instructions": "yes", "tool_call_id": f"{kind}-1"})
            if stop_channel == "ws":
                ws.send_json({"action": "stop_run"})
            else:
                import httpx

                async def stop_over_http():
                    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
                        response = await http.post(f"/api/runs/{run_id}/stop")
                        assert response.status_code == 200

                ws.portal.call(stop_over_http)
            assert cancelled.wait(1), "Stop must not wait behind the resumed provider"
            while True:
                event = ws.receive_json()
                patch = event.get("data", {}).get("patch", {})
                if patch.get("status") == "idle":
                    assert patch["awaiting_continue"] is True
                    assert patch["assistant_stream"]["blocks"] == []
                    assert "已返回的真实思考" in str(patch["messages"])
                    break
            assert len(calls) == 1
        finally:
            # Release only this isolated test run even when the receive-loop
            # assertion is RED; TestClient must never hang on the fake provider.
            ws.portal.call(main._get_chat_runner().stop, run_id)
