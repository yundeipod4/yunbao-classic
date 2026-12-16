"""One accepted execution must retain capabilities and identity, not secrets."""
from dataclasses import replace
import json

import pytest

from src.llm.router import LLMProviderRouter, ModelSpec
from src.mcp_react import run_mcp_react_loop


def model():
    return ModelSpec("chosen", "Original", "custom", "original", "https://old.invalid/v1",
                     max_output_tokens=8192, context_window=32768, capabilities=("text", "tools"))


@pytest.mark.parametrize("change", ["same_service", "new_service", "remove"])
def test_loop_freezes_model_across_tool_wait_and_rotates_key(monkeypatch, change):
    spec = model()
    calls = []
    def chat(**kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            return {"role": "assistant", "content": "Read", "tool_calls": [{
                "id": "read", "type": "function", "function": {"name": "clutch-tools__list_files", "arguments": "{}"},
            }]}
        return "Answer"
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id,
                               _api_keys={"custom": "first-key"}, _chat=chat)
    def tool(**kwargs):
        router.set_api_key("custom", "rotated-key")
        if change == "remove":
            del router._models[spec.id]
        else:
            router.register_model(replace(spec, name="Changed", api_model="changed",
                                          base_url="https://new.invalid/v1" if change == "new_service" else spec.base_url,
                                          max_output_tokens=4096, capabilities=("text", "no_tools")))
        return "Read result"
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.list_builtin_tools", lambda: [{"name": "list_files", "inputSchema": {"type": "object"}}])
    monkeypatch.setattr("src.mcp_react._execute_tool_call", tool)
    request = {"messages": [], "servers": [{"id": "clutch-tools", "virtual": True}], "model_id": spec.id}
    if change == "new_service":
        from src.llm.router import MissingModelCredentialError
        with pytest.raises(MissingModelCredentialError):
            run_mcp_react_loop(**request)
        assert [call["api_key"] for call in calls] == ["first-key"]
        return
    outcome = run_mcp_react_loop(**request)
    assert [c["api_model"] for c in calls] == ["original", "original"]
    assert [c["base_url"] for c in calls] == [spec.base_url, spec.base_url]
    assert [c["max_tokens"] for c in calls] == [8192, 8192]
    assert [c["api_key"] for c in calls] == ["first-key", "rotated-key"]
    assert all(c["tools"] for c in calls)
    assert outcome.engine_label.startswith("Original")
    if change == "same_service":
        router.chat([], model_id=spec.id)
        assert calls[-1]["api_model"] == "changed"


def test_execution_scope_isolated_from_catalog_and_explicit_other_model():
    from src.llm.router import capture_execution_model, model_execution_scope
    from src.agent_type import resolve_model_for_agent

    original = model()
    other = replace(original, id="other", api_model="other")
    router = LLMProviderRouter(_models={original.id: original, other.id: other}, _active_model_id=original.id)
    snapshot = capture_execution_model(original)
    assert "api_key" not in snapshot
    snapshot = json.loads(json.dumps(snapshot))
    with model_execution_scope(original.id, snapshot):
        del router._models[original.id]
        assert resolve_model_for_agent(router, None, session_model_id=original.id)[0] == original
        assert resolve_model_for_agent(router, {"modelId": other.id})[0] == other
        assert router.resolve_for_model(original.id)[0] == original
    with pytest.raises(KeyError):
        router.resolve_for_model(original.id)


def test_pending_snapshot_cold_restore_and_real_react_resume(monkeypatch):
    from src.llm.router import capture_execution_model
    from src.mcp_pending import McpPendingApproval, store_pending, get_pending, _pending
    from src.main import _require_pending_approval_model

    spec = model()
    calls = []
    def chat(**kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": "ask", "type": "function", "function": {
                    "name": "clutch-tools__ask_user_question", "arguments": '{"question":"Which?"}'},
            }]}
        return "Resumed"
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id,
                               _api_keys={"custom": "initial"}, _chat=chat)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *a, **kw: "Answered")
    common = {"model_id": spec.id, "servers": [{"id": "clutch-tools", "virtual": True}], "permission_mode": "full"}
    pause = run_mcp_react_loop(messages=[{"role": "user", "content": "Ask"}], **common).approval_required
    assert pause["model_snapshot"] == capture_execution_model(spec)
    persisted = McpPendingApproval(agent_id="clutch-agent", reply_label=spec.name,
        chat_messages=pause["chat_messages"], servers=[], tool_call_id=pause["tool_call_id"],
        func_name=pause["func_name"], func_args=pause["func_args"], step_idx=pause["step_idx"],
        model_id=spec.id, model_snapshot=pause["model_snapshot"])
    store_pending("snapshot-approval", persisted)
    _pending.clear()
    restored = get_pending("snapshot-approval")
    del router._models[spec.id]
    router.set_api_key("custom", "rotated")
    _require_pending_approval_model(restored, "approve")
    pause["model_snapshot"] = restored.model_snapshot
    resumed = run_mcp_react_loop(messages=restored.chat_messages, approved_tool=pause,
                                 resume_state={"chat_messages": restored.chat_messages}, **common)
    assert resumed.output == "Resumed"
    assert calls[-1]["api_model"] == spec.api_model
    assert calls[-1]["api_key"] == "rotated"


@pytest.mark.asyncio
async def test_queue_keeps_accepted_model_after_reload_retry_and_catalog_deletion(monkeypatch):
    from test_chat_runner import _runner, _Transport
    from src.chat_runner import ChatTurnRequest, ChatExecutionResult
    from src.llm.router import capture_execution_model
    from src.main import _capture_chat_execution_model
    from src.chat_queue import BackendChatQueue

    spec = model()
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    seen = []
    async def execute(request, state, events):
        selected, _ = router.resolve_for_model(request.model_id)
        seen.append(selected)
        return ChatExecutionResult(reply_text="done", agent_label=selected.name)
    runner, states, _ = _runner(execute)
    runner._deps = replace(runner._deps, capture_model=_capture_chat_execution_model)
    request = runner.accept_model(ChatTurnRequest(run_id="run", text="queued", client_message_id="q", model_id=spec.id))
    assert request.model_snapshot == capture_execution_model(spec)
    runner._enqueue_request(request)
    states["run"] = json.loads(json.dumps(states["run"]))
    runner._queue = BackendChatQueue(load_state=lambda rid: states[rid], store_state=lambda rid, s: states.__setitem__(rid, s))
    del router._models[spec.id]
    await runner.run_turn(ChatTurnRequest(run_id="run", text="retry", client_message_id="q"), _Transport())
    assert seen == [spec]
    assert runner._queue.snapshot("run") == []


@pytest.mark.asyncio
@pytest.mark.parametrize("decision", ["approve", "revise"])
async def test_runner_approval_and_active_steer_share_snapshot(decision):
    from test_chat_runner import _runner, _Transport
    from src.chat_runner import ChatTurnRequest, ChatExecutionResult
    from src.llm.router import capture_execution_model

    spec = model()
    snapshot = capture_execution_model(spec)
    router = LLMProviderRouter(_models={}, _active_model_id="changed")
    seen = []
    async def execute(request, state, events):
        seen.append(router.get_active_model())
        offered = runner.accept_model(ChatTurnRequest(run_id="run", text="supplement", client_message_id="s"), for_active_turn=True)
        assert offered.model_snapshot == snapshot
        return ChatExecutionResult(reply_text="resumed", agent_label=spec.name)
    runner, states, _ = _runner(execute)
    pending = {"kind": "plan", "model_id": spec.id, "model_snapshot": snapshot,
               "tool_call_id": "plan", "func_name": "clutch-tools__propose_plan", "func_args": {},
               "chat_messages": [], "servers": []}
    await runner.resolve_approval("run", _Transport(), decision=decision, instructions="revise", pending=pending)
    assert seen == [spec]


@pytest.mark.parametrize("explicit", [False, True])
def test_sop_node_model_snapshot_retains_default_or_explicit_identity(monkeypatch, explicit):
    from src.compiler import initial_compiler_state
    from src.compiler.compiler import _handle_agent_task
    from src.agent_executor import AgentTaskResult
    from src.llm.router import capture_execution_model, model_execution_scope
    from src.agent_type import resolve_model_for_agent

    original = model()
    other = replace(original, id="node-model", api_model="node-wire")
    router = LLMProviderRouter(_models={original.id: original, other.id: other}, _active_model_id=other.id)
    agent = {"id": "node-agent", "modelId": other.id} if explicit else {"id": "clutch-agent", "builtin": True}
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.engine_router.find_agent", lambda _: agent)
    def execute(data, **kwargs):
        chosen = other if explicit else original
        assert resolve_model_for_agent(router, agent)[0] == chosen
        router.register_model(replace(chosen, api_model="changed"))
        assert router.resolve_for_model(chosen.id)[0] == chosen
        assert kwargs["execution_context"]["permission_mode"] == "ask"
        return AgentTaskResult(agent="node", output="ok", logs=[], message=None)
    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", execute)
    state = initial_compiler_state("snapshot-sop")
    state["execution_context"] = {"model_id": original.id, "model_snapshot": capture_execution_model(original), "permission_mode": "ask"}
    node = {"id": "node", "type": "agent_task", "data": {"agent": agent["id"], "instruction": "Read"}}
    with model_execution_scope(original.id, state["execution_context"]["model_snapshot"]):
        _handle_agent_task(state, node, {"nodes": [node], "edges": []})


def test_scoped_runtime_connection_and_default_identity_survive_catalog_removal():
    from src.llm.router import capture_execution_model, model_execution_scope
    from src.llm.model_request_policy import resolve_runtime_connection
    from src.agent_type import resolve_model_for_agent

    original = model()
    router = LLMProviderRouter(_models={}, _active_model_id="new-default", _api_keys={"custom": "rotated"})
    with model_execution_scope(original.id, capture_execution_model(original)):
        assert resolve_model_for_agent(router, None) == (original, original.id)
        assert resolve_runtime_connection(router, original.id).model == original


@pytest.mark.asyncio
@pytest.mark.parametrize("remove", [False, True])
async def test_flow_refine_explicit_node_model_is_pinned_before_prompt_and_react(monkeypatch, remove):
    from types import SimpleNamespace
    from src.main import _llm_chat_reply, _run_sessions
    from src.llm.router import capture_execution_model
    from src.agent_type import resolve_model_for_agent
    from src.state import initial_state

    default = model()
    explicit = replace(default, id="node", api_model="explicit")
    router = LLMProviderRouter(_models={default.id: default, explicit.id: explicit}, _active_model_id=default.id)
    agent = {"id": "node-agent", "modelId": explicit.id}
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.agent_storage.get_agent_by_id", lambda _: agent)
    _run_sessions["refine-model"] = SimpleNamespace(config={}, compiled=SimpleNamespace(
        get_state=lambda _: SimpleNamespace(values={"execution_context": {
            "model_id": default.id, "model_snapshot": capture_execution_model(default),
        }})))
    async def reply(*args, **kwargs):
        assert kwargs["session_model_id"] == explicit.id
        before = resolve_model_for_agent(router, agent, session_model_id=kwargs["session_model_id"])[0]
        if remove:
            del router._models[explicit.id]
        else:
            router.register_model(replace(explicit, api_model="changed", capabilities=("no_tools",)))
        after = router.resolve_for_model(kwargs["session_model_id"])[0]
        assert before == after == explicit
        return "ok"
    monkeypatch.setattr("src.main._llm_chat_reply_impl", reply)
    assert await _llm_chat_reply(initial_state("refine-model"), "refine", "node-agent",
                                  run_id="refine-model", chat_source="flow_refine") == "ok"


@pytest.mark.asyncio
async def test_refine_acceptance_precedes_notification_and_image_preflight(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from src import main
    from src.state import initial_state
    from src.llm.router import capture_execution_model

    default = model()
    router = LLMProviderRouter(_models={default.id: default}, _active_model_id=default.id)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.agent_storage.get_agent_by_id", lambda _: {"id": "clutch-agent", "builtin": True})
    session = SimpleNamespace(workflow={"nodes": []}, config={}, compiled=SimpleNamespace(
        get_state=lambda _: SimpleNamespace(values={"execution_context": {
            "model_id": default.id, "model_snapshot": capture_execution_model(default),
        }})))
    monkeypatch.setattr("src.flow_refine.ensure_workflow_session_for_refine", lambda *a, **kw: session)
    monkeypatch.setattr(main, "_prepare_workflow_refine_state", lambda rid, state, **kw: state)
    async def notify(*a, **kw):
        router._models.clear()
    monkeypatch.setattr(main, "_notify_run_state", notify)
    checked = []
    monkeypatch.setattr("src.image_router.is_image_model", lambda spec: checked.append(spec) or False)
    async def reply(*a, **kw):
        assert kw["model_snapshot"] == capture_execution_model(default)
        return (default.name, "llm", "done", [], None, None, [], None, None, False)
    monkeypatch.setattr(main, "_llm_chat_reply", reply)
    async def finalize(ws, rid, state, **kw):
        return state
    monkeypatch.setattr(main, "_finalize_flow_refine_reply", finalize)
    state = initial_state("refine-acceptance")
    state.update(status="refining", refining_node_id="node", refine_agent_id="clutch-agent")
    await main._handle_flow_refine_message(SimpleNamespace(send_text=AsyncMock()), state["run_id"], state,
                                           "refine", "clutch-agent", client_message_id="refine-input")
    assert checked == [default]


def test_approval_reloaded_after_service_edit_is_retained(monkeypatch, tmp_path):
    from fastapi import HTTPException
    from src.llm.router import capture_execution_model
    from src.main import _require_pending_approval_model
    from src.mcp_pending import McpPendingApproval, _pending, get_pending, store_pending

    monkeypatch.setattr("src.mcp_pending.sessions_data_dir", lambda: tmp_path)
    spec = model()
    router = LLMProviderRouter(_models={spec.id: spec}, _api_keys={"custom": "old"})
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    run_id = "scope-approval"
    pending = McpPendingApproval(agent_id="clutch-agent", reply_label=spec.name,
        chat_messages=[], servers=[], tool_call_id="ask", func_name="ask_user_question",
        func_args={}, step_idx=0, model_id=spec.id, model_snapshot=capture_execution_model(spec))
    store_pending(run_id, pending)
    _pending.pop(run_id)
    restored = get_pending(run_id)
    try:
        router.register_model(replace(spec, base_url="https://new.invalid/v1"), api_key="new")
        with pytest.raises(HTTPException) as err:
            _require_pending_approval_model(restored, "approve")
        assert err.value.status_code == 409 and get_pending(run_id) is restored
        router.register_model(spec, api_key="rotated-original")
        _require_pending_approval_model(restored, "approve")
    finally:
        _pending.pop(run_id, None)
