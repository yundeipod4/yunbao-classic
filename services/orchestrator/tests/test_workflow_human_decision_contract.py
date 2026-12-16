"""Workflow human-gate decisions must not inherit MCP approval scopes."""

from __future__ import annotations

from copy import deepcopy

import pytest
from fastapi.testclient import TestClient

from src.main import (
    _apply_human_decision,
    _commit_run_state,
    _normalize_workflow_human_decision,
    _run_sessions,
    _run_states,
    app,
)
from src.run_state_store import load_run_state
from src.state import initial_state


@pytest.mark.parametrize(
    ("decision", "expected"),
    [
        ("approve", "approve"),
        ("approve_once", "approve"),
        ("approve_session", "approve"),
        ("reject", "reject"),
        ("retry", "retry"),
    ],
)
def test_workflow_human_decision_normalizes_mcp_approval_aliases(
    decision: str,
    expected: str,
) -> None:
    assert _normalize_workflow_human_decision(decision) == expected


def test_workflow_approval_resolves_without_fabricating_supervisor_message() -> None:
    from src.compiler import begin_workflow

    run_id = "run-workflow-approval-owner"
    workflow = {
        "id": "approval-owner", "name": "Approval owner", "version": 1,
        "nodes": [
            {"id": "gate", "type": "human_gate", "data": {}},
            {"id": "end", "type": "end", "data": {}},
        ],
        "edges": [
            {"id": "e1", "source": "start", "target": "gate"},
            {"id": "e2", "source": "gate", "target": "end"},
        ],
    }
    session, paused = begin_workflow(workflow, run_id)
    assert paused["status"] == "awaiting_human"
    _run_sessions[run_id] = session
    state = initial_state(run_id)
    state.update(
        {
            "workflow_id": workflow["id"],
            "status": "awaiting_human",
            "active_node_id": "gate",
            "messages": [{"id": "user-1", "agent": "User", "text": "开始"}],
        }
    )
    _run_states[run_id] = state

    next_state, patch, emitted_message, _ = _apply_human_decision(run_id, "approve")

    assert next_state["status"] == "passed"
    assert next_state["messages"] == state["messages"]
    assert patch["messages"] == state["messages"]
    assert emitted_message is None
    _run_states.pop(run_id, None)


@pytest.mark.parametrize("decision", ["approve_once", "retry"])
@pytest.mark.parametrize("model_available", [True, False])
def test_workflow_model_receipt_survives_compile_resume_and_unavailable_preflight(monkeypatch, decision, model_available):
    from types import SimpleNamespace
    from src.agent_executor import AgentTaskResult
    from src.compiler import begin_workflow

    run_id = f"workflow-model-{decision}-{model_available}"
    pending = {"kind": "plan", "func_name": "propose_plan", "func_args": {"steps": ["Inspect"]},
               "tool_call_id": "call_auto_0", "step_id": "original-step", "model_id": "original-model",
               "chat_messages": [], "node_id": "work"}
    calls = []

    def execute(_data, **kwargs):
        calls.append(kwargs)
        return AgentTaskResult("Worker", "", [], None, approval_required=pending) if len(calls) == 1 else AgentTaskResult("Worker", "verified", [], None)

    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", execute)
    from src.llm.router import LLMProviderRouter, ModelSpec
    spec = ModelSpec("original-model", "Original", "custom", "fixture", "https://fixture.invalid")
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id, _api_keys={"custom": "fixture"})
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    workflow = {"id": "model-test", "name": "Model test", "version": 1,
                "nodes": [{"id": "work", "type": "agent_task", "data": {"agent": "clutch-agent", "instruction": "Inspect"}},
                          {"id": "end", "type": "end", "data": {}}],
                "edges": [{"id": "e1", "source": "start", "target": "work"}, {"id": "e2", "source": "work", "target": "end"}]}
    session, paused = begin_workflow(workflow, run_id)
    _run_sessions[run_id] = session
    if not model_available:
        router._models.clear()
    assert paused["approval_required"]["model_id"] == "original-model"
    state = initial_state(run_id, workflow["id"])
    state.update(status="awaiting_human", active_node_id="work", approval_required=pending)
    _commit_run_state(run_id, state)
    before = deepcopy(load_run_state(run_id))
    response = TestClient(app).post(f"/api/runs/{run_id}/human-decision", json={
        "decision": decision, "instructions": "Check the source", "tool_call_id": "call_auto_0", "step_id": "original-step",
    })
    if not model_available:
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "approval_model_unavailable"
        assert load_run_state(run_id) == before
        assert session.compiled.get_state(session.config).values["approval_required"] == pending
        assert len(calls) == 1
    else:
        assert response.status_code == 200, response.text
        assert calls[1]["approval_resume"]["model_id"] == "original-model"
        assert bool(calls[1]["approval_resume"]["approved_tool"]) == (decision == "approve_once")
        assert response.json()["status"] == "passed"


def _persist_cold_gate(run_id: str) -> dict:
    state = initial_state(run_id, "video-production")
    state.update({
        "status": "awaiting_human", "active_node_id": "n3",
        "active_agent": "Supervisor", "current_instruction": "核验原任务",
        "messages": [{"id": "start", "agent": "User", "text": "核验原任务"}],
    })
    _commit_run_state(run_id, state)
    _run_states.pop(run_id)
    _run_sessions.pop(run_id, None)
    return deepcopy(load_run_state(run_id))


@pytest.mark.parametrize("decision", ["approve", "approve_once", "approve_session", "retry"])
def test_cold_gate_http_does_not_invent_execution_or_acceptance(decision) -> None:
    run_id = f"cold-gate-{decision}"
    before = _persist_cold_gate(run_id)
    response = TestClient(app).post(
        f"/api/runs/{run_id}/human-decision",
        json={"decision": decision, "instructions": "只补验证", "tool_call_id": "workflow-gate:n3"},
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "WORKFLOW_RECOVERY_UNAVAILABLE"
    assert load_run_state(run_id) == before


def test_cold_gate_reassign_uses_the_same_recovery_boundary() -> None:
    run_id = "cold-gate-reassign"
    before = _persist_cold_gate(run_id)
    response = TestClient(app).post(
        f"/api/runs/{run_id}/reassign", json={"instructions": "只补验证"},
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "WORKFLOW_RECOVERY_UNAVAILABLE"
    assert load_run_state(run_id) == before


def test_cold_gate_reject_can_terminate_without_replaying_tools() -> None:
    run_id = "cold-gate-reject"
    before = _persist_cold_gate(run_id)
    response = TestClient(app).post(
        f"/api/runs/{run_id}/human-decision", json={"decision": "reject", "tool_call_id": "workflow-gate:n3"},
    )
    assert response.status_code == 200
    assert response.json()["status"] == "failed"
    after = load_run_state(run_id)
    assert after["messages"] == before["messages"]
    assert after["active_node_id"] == "n3"


def test_duplicate_decision_does_not_wait_and_approve_a_later_gate():
    import threading
    from concurrent.futures import ThreadPoolExecutor
    from src.main import _workflow_command_locks
    from src.workflow_runtime import WorkflowBusyError

    run_id = "duplicate-decision"
    lock = threading.Lock()
    _workflow_command_locks[run_id] = lock
    lock.acquire()
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(_apply_human_decision, run_id, "approve")
        try:
            with pytest.raises(WorkflowBusyError):
                future.result(timeout=0.3)
        finally:
            lock.release()


@pytest.mark.parametrize("endpoint", ["human-decision", "reassign"])
def test_warm_retry_keeps_start_material_and_persists_actual_instruction(
    endpoint, task_note_material, monkeypatch,
) -> None:
    from src.agent_executor import AgentTaskResult
    from src.compiler import begin_workflow, initial_compiler_state
    from src.workflow_validator import load_and_validate_workflow

    run_id = f"warm-retry-{endpoint}"
    workflow = load_and_validate_workflow("video-production")
    workflow["nodes"][0]["data"]["instruction"] = ""
    calls = []

    def execute(_data, **kwargs):
        assert kwargs["task_note_materials"] == [task_note_material]
        if calls:
            assert kwargs["instruction"] == "只补验证"
            assert load_run_state(run_id)["current_instruction"] == "只补验证"
        calls.append(kwargs["instruction"])
        return AgentTaskResult("Builder", "verified result", [], {
            "id": f"result-{len(calls)}", "agent": "Builder", "text": "verified result",
        })

    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", execute)
    results = iter(["failed", "passed"])
    monkeypatch.setattr("src.evaluator.evaluate_node_data", lambda _data: (next(results), []))
    compiler_state = initial_compiler_state(
        run_id, instruction="原始用途", task_note_materials=[task_note_material],
    )
    compiler_state["workflow_start_message_id"] = "original-user"
    compiler_state["check_result"] = "failed"
    session, paused = begin_workflow(workflow, run_id, initial_state=compiler_state)
    assert paused["status"] == "awaiting_human"
    _run_sessions[run_id] = session
    state = initial_state(run_id, workflow["id"])
    state.update({
        "status": "awaiting_human", "active_node_id": "n3",
        "current_instruction": "原始用途", "workflow_start_message_id": "original-user",
        "messages": [{"id": "original-user", "agent": "User", "text": "原始用途", "task_note_materials": [task_note_material]},
                     *paused["task_messages"]],
    })
    _commit_run_state(run_id, state)

    response = TestClient(app).post(
        f"/api/runs/{run_id}/{endpoint}",
        json={"decision": "retry", "instructions": "只补验证",
              "tool_call_id": "workflow-gate:" + session.compiled.get_state(session.config).config["configurable"]["checkpoint_id"]},
    )
    assert response.status_code == 200
    assert response.json()["status"] == "passed"
    stored = load_run_state(run_id)
    assert stored["current_instruction"] == "只补验证"
    assert stored["workflow_start_message_id"] == "original-user"
    assert calls == ["原始用途", "只补验证"]
    assert [message["id"] for message in stored["messages"]] == ["original-user", "result-1", "result-2"]
    assert session.compiled.get_state(session.config).values["task_note_materials"] == [task_note_material]


@pytest.mark.parametrize("payload", [
    {"action": "human_decision", "decision": "approve"},
    {"text": "只补验证", "client_message_id": "retry-feedback"},
])
def test_cold_gate_ws_keeps_card_and_connection_after_recovery_error(payload) -> None:
    run_id = "cold-gate-ws"
    before = _persist_cold_gate(run_id)
    with TestClient(app).websocket_connect(f"/ws/runs/{run_id}") as ws:
        assert ws.receive_json()["event"] == "state_patch"
        assert ws.receive_json()["event"] == "validation_result"
        assert ws.receive_json()["event"] == "human_required"
        ws.send_json({**payload, "tool_call_id": "workflow-gate:n3"})
        event = ws.receive_json()
        assert event["event"] == "error"
        assert event["data"]["code"] == "WORKFLOW_RECOVERY_UNAVAILABLE"
        assert load_run_state(run_id) == before
        # A second command still reaches the original socket; no reconnect needed.
        ws.send_json({"action": "unsupported_test_action"})
        assert ws.receive_json()["data"]["code"] == "unsupported_action"


@pytest.mark.parametrize(("payload", "expected"), [
    ({"action": "human_decision", "decision": "approve"}, "passed"),
    ({"action": "human_decision", "decision": "reject"}, "failed"),
    ({"text": "按审核意见继续", "client_message_id": "review-feedback"}, "passed"),
])
def test_connected_chat_uses_workflow_started_later_over_http(payload, expected, tmp_path):
    """The App opens its socket before Use in Chat starts a workflow over HTTP."""
    import json

    import anyio

    run_id = "workflow-start-after-connect"
    workflow = {
        "id": "socket-http-gate", "name": "HTTP start, socket approval", "version": 1,
        "nodes": [
            {"id": "gate", "type": "human_gate", "data": {"label": "Review"}},
            {"id": "end", "type": "end", "data": {"label": "Finish"}},
        ],
        "edges": [
            {"id": "start", "source": "start", "target": "gate"},
            {"id": "finish", "source": "gate", "target": "end"},
        ],
    }
    client = TestClient(app)
    assert client.post("/api/workspace", json={"path": str(tmp_path)}).is_success
    assert client.post("/api/workflows/user", json={"workflow": workflow}).is_success
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        first = ws.receive_json()
        assert first["event"] == "state_patch"
        assert not first["data"]["patch"]["workflow_id"]
        started = client.post(f"/api/runs/{run_id}/start", json={
            "workflow_id": workflow["id"], "instruction": "原始任务",
        })
        assert started.status_code == 200
        assert started.json()["status"] == "awaiting_human"
        checkpoint = _run_states[run_id]["human_checkpoint_id"]
        assert checkpoint
        ws.send_json({**payload, "tool_call_id": f"workflow-gate:{checkpoint}"})

        async def receive_with_deadline():
            # TestClient's synchronous receive has no timeout. Bound a missing
            # command outcome so a broken branch fails instead of hanging CI.
            with anyio.fail_after(3):
                return await ws._send_rx.receive()

        for _ in range(40):
            event = json.loads(ws.portal.call(receive_with_deadline)["text"])
            assert event["event"] != "error", event
            if event["event"] == "state_patch" and event["data"]["patch"].get("status") == expected:
                break
        else:
            pytest.fail("The original socket did not publish the workflow decision outcome")
        stored = load_run_state(run_id)
        assert stored["workflow_id"] == workflow["id"]
        assert stored["status"] == expected
        if "text" in payload:
            assert stored["current_instruction"] == payload["text"]
            assert stored["messages"][-1]["id"] == "review-feedback"


def test_stale_workflow_approval_emits_no_blank_message() -> None:
    run_id = "run-workflow-stale-approval"
    state = initial_state(run_id)
    state.update(
        {
            "workflow_id": "video-production",
            "status": "passed",
            "messages": [{"id": "user-1", "agent": "User", "text": "开始"}],
        }
    )
    _run_states[run_id] = state

    next_state, patch, emitted_message, log_line = _apply_human_decision(
        run_id,
        "approve",
    )

    assert next_state["messages"] == state["messages"]
    assert patch == {}
    assert emitted_message is None
    assert log_line == ""
    _run_states.pop(run_id, None)
