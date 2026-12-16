"""A response belongs to the displayed interaction, not the latest run gate."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from src import main
from src.mcp_pending import McpPendingApproval, get_pending, store_pending
from src.state import initial_state


def pending_gate(run_id="exact-gate", *, model_id=None, source="plain_chat"):
    pending = McpPendingApproval(
        agent_id="clutch-agent", reply_label="Fixture", chat_messages=[],
        servers=[{"id": "fixture"}], tool_call_id="tool-B", func_name="write_file",
        func_args={"path": "fixture.txt"}, step_idx=2, step_id="step-B",
        model_id=model_id, source=source,
    )
    store_pending(run_id, pending)
    state = initial_state(run_id)
    state.update(status="awaiting_human", approval_required={
        "tool_call_id": pending.tool_call_id, "step_id": pending.step_id,
        "func_name": pending.func_name,
    })
    main._run_states[run_id] = state
    return state, pending


@pytest.mark.parametrize("target", [{}, {"tool_call_id": "tool-A", "step_id": "step-A"},
                                     {"tool_call_id": "tool-B", "step_id": "step-A"}])
def test_http_stale_or_anonymous_response_keeps_current_gate(monkeypatch, target):
    state, pending = pending_gate()
    resolve = AsyncMock()
    monkeypatch.setattr(main, "_get_chat_runner", lambda: SimpleNamespace(resolve_approval=resolve))
    response = TestClient(main.app).post("/api/runs/exact-gate/human-decision", json={
        "decision": "approve_once", **target,
    })
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "stale_human_interaction"
    assert get_pending("exact-gate") is pending
    assert main._run_states["exact-gate"] == state
    resolve.assert_not_called()


def test_http_exact_response_uses_plain_chat_runner_and_original_model(monkeypatch):
    state, _ = pending_gate(model_id="accepted-model")
    from src.llm.router import LLMProviderRouter, ModelSpec
    models = LLMProviderRouter()
    models.register_model(ModelSpec("accepted-model", "Test", "ollama", "fixture", "http://localhost"))
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    async def accepted(*args, **kwargs):
        kwargs["consume_pending"]()
        return {**state, "status": "idle", "approval_required": None}
    resolve = AsyncMock(side_effect=accepted)
    monkeypatch.setattr(main, "_get_chat_runner", lambda: SimpleNamespace(resolve_approval=resolve))
    response = TestClient(main.app).post("/api/runs/exact-gate/human-decision", json={
        "decision": "approve_once", "tool_call_id": "tool-B", "step_id": "step-B",
    })
    assert response.status_code == 200
    assert response.json()["status"] == "idle"
    assert resolve.call_args.kwargs["pending"]["model_id"] == "accepted-model"
    assert get_pending("exact-gate") is None


@pytest.mark.parametrize("source", ["plain_chat", "flow_refine"])
def test_missing_accepted_model_does_not_consume_pending(monkeypatch, source):
    from src.llm.router import LLMProviderRouter

    state, pending = pending_gate(model_id="removed-model", source=source)
    monkeypatch.setattr("src.models_config.get_router", lambda: LLMProviderRouter(_models={}))
    response = TestClient(main.app).post("/api/runs/exact-gate/human-decision", json={
        "decision": "approve_once", "tool_call_id": "tool-B", "step_id": "step-B",
    })
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "approval_model_unavailable"
    assert get_pending("exact-gate") is pending
    assert main._run_states["exact-gate"] == state


def test_workflow_same_node_new_checkpoint_rejects_old_response():
    state = initial_state("workflow-gate", "workflow")
    state.update(status="awaiting_human", active_node_id="review", human_checkpoint_id="checkpoint-B")
    main._run_states["workflow-gate"] = state
    response = TestClient(main.app).post("/api/runs/workflow-gate/human-decision", json={
        "decision": "reject", "tool_call_id": "workflow-gate:checkpoint-A",
    })
    assert response.status_code == 409
    assert main._run_states["workflow-gate"] == state


@pytest.mark.parametrize("source", ["plain_chat", "flow_refine"])
def test_approval_for_replaced_service_keeps_pending_and_instructions(monkeypatch, source):
    from dataclasses import replace
    from src.llm.router import LLMProviderRouter, ModelSpec, capture_execution_model

    accepted = ModelSpec("chosen", "Chosen", "custom", "fixture", "https://one.invalid/v1")
    models = LLMProviderRouter()
    models.register_model(replace(accepted, base_url="https://two.invalid/v1"), api_key="new-key")
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    state, pending = pending_gate(model_id=accepted.id, source=source)
    pending.model_snapshot = capture_execution_model(accepted)
    response = TestClient(main.app).post("/api/runs/exact-gate/human-decision", json={
        "decision": "approve_once", "tool_call_id": "tool-B", "step_id": "step-B",
    })
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "approval_model_unavailable"
    assert get_pending("exact-gate") is pending
    assert main._run_states["exact-gate"] == state
    models.register_model(accepted, api_key="rotated-on-original-service")
    main._require_pending_approval_model(pending, "approve_once")


@pytest.mark.parametrize("source", ["plain_chat", "flow_refine"])
def test_cleared_credential_preserves_gate_until_rotation(monkeypatch, source):
    from src.llm.router import LLMProviderRouter, ModelSpec, capture_execution_model

    spec = ModelSpec("chosen", "Chosen", "custom", "test", "https://fixture.invalid")
    router = LLMProviderRouter(_models={spec.id: spec})
    monkeypatch.delenv("CLUTCH_CUSTOM_API_KEY", raising=False)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    state, pending = pending_gate(model_id=spec.id, source=source)
    pending.model_snapshot = capture_execution_model(spec)
    response = TestClient(main.app).post("/api/runs/exact-gate/human-decision", json={
        "decision": "approve_once", "tool_call_id": "tool-B", "step_id": "step-B",
        "instructions": "保留意见",
    })
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "approval_model_unavailable"
    assert get_pending("exact-gate") is pending
    assert main._run_states["exact-gate"] == state
    main._require_pending_approval_model(pending, "reject")
    router.register_model(spec, api_key="fixture-rotated")
    main._require_pending_approval_model(pending, "approve_once")
    if source == "plain_chat":
        async def resolve(*args, **kwargs):
            kwargs["consume_pending"]()
            return {**state, "status": "idle", "approval_required": None}

        accepted = AsyncMock(side_effect=resolve)
        monkeypatch.setattr(main, "_get_chat_runner", lambda: SimpleNamespace(resolve_approval=accepted))
        client = TestClient(main.app)
        decision = {"decision": "approve_once", "tool_call_id": "tool-B", "step_id": "step-B",
                    "instructions": "保留意见"}
        assert client.post("/api/runs/exact-gate/human-decision", json=decision).status_code == 200
        assert get_pending("exact-gate") is None
        assert client.post("/api/runs/exact-gate/human-decision", json=decision).status_code == 409
        accepted.assert_awaited_once()


@pytest.mark.parametrize("source", ["plain_chat", "flow_refine"])
def test_ws_original_model_failure_delivers_recoverable_feedback(monkeypatch, source):
    from threading import Event
    from src.llm.router import LLMProviderRouter, ModelSpec

    run_id = "socket-gate"
    _, pending = pending_gate(run_id, model_id="missing-key", source=source)
    spec = ModelSpec("missing-key", "Local", "custom", "fixture", "https://example.invalid")
    models = LLMProviderRouter(_models={spec.id: spec})
    monkeypatch.delenv("CLUTCH_CUSTOM_API_KEY", raising=False)
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    sent = Event()
    stale = Event()
    original_send = main._send_error_event

    async def observe(ws, run, *, code, message):
        await original_send(ws, run, code=code, message=message)
        if code == "approval_model_unavailable":
            sent.set()
        elif code == "stale_human_interaction":
            stale.set()

    monkeypatch.setattr(main, "_send_error_event", observe)
    with TestClient(main.app).websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        ws.send_json({
            "action": "human_decision", "decision": "approve_once",
            "tool_call_id": pending.tool_call_id, "step_id": pending.step_id,
        })
        assert sent.wait(2), "live socket never received credential failure"
        assert get_pending(run_id) is pending
        assert main._run_states[run_id]["status"] == "awaiting_human"
        ws.send_json({"action": "human_decision", "decision": "reject", "tool_call_id": "stale"})
        assert stale.wait(2), "socket failed to process the next interaction"


def test_http_cannot_consume_approval_when_durable_removal_fails(monkeypatch):
    from pathlib import Path
    from src.mcp_pending import _pending_path

    run_id = "approval-store-failure"
    _, pending = pending_gate(run_id)
    path = _pending_path(run_id)
    unlink = Path.unlink

    def read_only(entry, *args, **kwargs):
        if entry == path:
            raise PermissionError("fixture: disk read-only")
        return unlink(entry, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", read_only)
    response = TestClient(main.app).post(f"/api/runs/{run_id}/human-decision", json={
        "decision": "approve_once", "tool_call_id": pending.tool_call_id, "step_id": pending.step_id,
    })
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "approval_storage_unavailable"
    assert get_pending(run_id) is pending
    assert main._run_states[run_id]["status"] == "awaiting_human"
