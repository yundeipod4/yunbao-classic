"""Workflow chat messages must persist before a human-gate resume starts."""

from __future__ import annotations

import asyncio
import json
from copy import deepcopy
from unittest.mock import AsyncMock, MagicMock

import pytest

from src.main import _handle_workflow_chat_message, _run_sessions, _run_states
from src.main import _llm_chat_reply as real_llm_chat_reply
from src.state import initial_state


class _RecordingSocket:
    def __init__(self) -> None:
        self.payloads: list[dict] = []

    async def send_text(self, text: str) -> None:
        self.payloads.append(json.loads(text))


@pytest.mark.asyncio
async def test_human_gate_retry_persists_user_message_before_resume(monkeypatch) -> None:
    from src.compiler import begin_workflow, initial_compiler_state
    from src.workflow_validator import load_and_validate_workflow

    run_id = "run-workflow-user-retry"
    compiler_state = initial_compiler_state(run_id)
    compiler_state["check_result"] = "failed"
    session, paused = await asyncio.to_thread(
        begin_workflow, load_and_validate_workflow("video-production"), run_id,
        initial_state=compiler_state,
    )
    assert paused["status"] == "awaiting_human"
    _run_sessions[run_id] = session
    state = initial_state(run_id)
    state.update(
        {
            "workflow_id": "video-production",
            "status": "awaiting_human",
            "active_node_id": "n3",
        }
    )
    _run_states[run_id] = state

    def fake_decision(
        decision_run_id: str,
        decision: str,
        instructions: str,
    ):
        current = _run_states[decision_run_id]
        assert current["messages"][-1]["agent"] == "User"
        assert current["messages"][-1]["text"] == "请按新约束重试"
        assert decision == "retry"
        assert instructions == "请按新约束重试"
        patch = {
            "messages": list(current["messages"]),
            "status": "running",
        }
        next_state = {**current, **patch}
        _run_states[decision_run_id] = next_state
        return next_state, patch, None, "retry"

    monkeypatch.setattr("src.main._apply_human_decision", fake_decision)
    socket = _RecordingSocket()

    result = await _handle_workflow_chat_message(
        socket,
        run_id,
        state,
        "请按新约束重试",
        client_message_id="user-client-retry",
    )

    assert [message["agent"] for message in result["messages"][-1:]] == ["User"]
    assert result["messages"][-1]["id"] == "user-client-retry"
    assert [payload["event"] for payload in socket.payloads[:3]] == [
        "state_patch",
        "message",
        "log",
    ]
    assert all(
        payload.get("event") != "message"
        or payload.get("data", {}).get("message", {}).get("agent") != "Supervisor"
        for payload in socket.payloads
    )
    _run_states.pop(run_id, None)


@pytest.fixture
def refine_material_run(monkeypatch):
    run_id = "refine-material"
    state = initial_state(run_id)
    state.update(workflow_id="sop", workflow_start_message_id="start-user",
                 status="refining", active_node_id="n2", refining_node_id="n2",
                 refine_agent_id="builder", messages=[{
                     "id": "start-user", "agent": "User", "text": "原始任务",
                 }])
    session = MagicMock()
    session.workflow = {"nodes": [
        {"id": "n1", "type": "agent_task", "data": {"agent": "builder", "label": "初稿"}},
        {"id": "n2", "type": "agent_task", "data": {"agent": "builder", "label": "终稿"}},
    ], "edges": [{"source": "n1", "target": "n2"}]}
    session.compiled.get_state.return_value = MagicMock(values={
        "node_outputs": {"n1": "初稿结果", "n2": "终稿结果"},
        "workflow_start_message_id": "start-user",
    })
    _run_sessions[run_id] = session
    _run_states[run_id] = state
    monkeypatch.setattr("src.agent_storage.get_agent_by_id", lambda _id: {
        "id": "builder", "name": "Builder", "type": "claude-cli",
    })
    monkeypatch.setattr("src.engine_router.find_agent", lambda name: {
        "id": "builder", "name": "Builder",
    } if name == "Builder" else None)
    finalize = AsyncMock(side_effect=lambda _ws, _run, current, **_kw: current)
    monkeypatch.setattr("src.main._finalize_flow_refine_reply", finalize)
    llm = AsyncMock(return_value=("Builder", "Mock", "更新结果", [], None, None, [], None, None, False))
    monkeypatch.setattr("src.main._llm_chat_reply", llm)
    return run_id, state, llm


@pytest.mark.asyncio
@pytest.mark.parametrize("text", ["@终稿 只核对证据", "只核对证据"])
async def test_refine_material_reaches_original_consumer_and_replay_is_idempotent(
    refine_material_run, task_note_material, text,
):
    from src.main import _get_or_create_run
    from src.run_state_store import load_run_state
    from src.task_notes import TaskNoteError

    run_id, state, llm = refine_material_run
    socket = _RecordingSocket()
    result = await _handle_workflow_chat_message(
        socket, run_id, state, text, "builder", client_message_id="refine-user",
        task_note_materials=[task_note_material],
    )
    persisted = _get_or_create_run(run_id)
    user = persisted["messages"][-1]
    assert user["id"] == "refine-user"
    assert user["text"] == text
    assert user["task_note_materials"] == [task_note_material]
    assert user["metadata"]["workflowRefine"] == {
        "startMessageId": "start-user", "nodeId": "n2", "agentId": "builder",
    }
    assert load_run_state(run_id)["messages"][-1] == user
    assert result["current_instruction"] == state["current_instruction"]
    assert llm.await_args.args[1] == "只核对证据"
    assert llm.await_args.kwargs["task_note_materials"] == [task_note_material]
    assert "终稿结果" in llm.await_args.kwargs["system_prompt_suffix"]
    assert "初稿结果" not in llm.await_args.kwargs["system_prompt_suffix"]
    assert socket.payloads[0]["data"]["patch"]["messages"][-1] == user

    await _handle_workflow_chat_message(
        socket, run_id, result, text, "builder", client_message_id="refine-user",
        task_note_materials=[task_note_material],
    )
    assert llm.await_count == 1
    assert len(_get_or_create_run(run_id)["messages"]) == 2
    with pytest.raises(TaskNoteError, match="同一消息"):
        await _handle_workflow_chat_message(
            socket, run_id, result, text + "另一个目的", "builder",
            client_message_id="refine-user", task_note_materials=[task_note_material],
        )
    assert llm.await_count == 1
    with pytest.raises(TaskNoteError, match="同一消息"):
        await _handle_workflow_chat_message(
            socket, run_id, result, text, "builder", client_message_id="refine-user",
        )
    assert llm.await_count == 1


@pytest.mark.asyncio
async def test_step_mention_without_materials_targets_the_named_node(refine_material_run):
    run_id, state, llm = refine_material_run
    state["refining_node_id"] = "n1"
    socket = _RecordingSocket()
    result = await _handle_workflow_chat_message(
        socket, run_id, state, "@终稿 只修改终稿", "builder",
        client_message_id="refine-without-materials",
    )
    assert result["refining_node_id"] == "n2"
    assert llm.await_args.args[1] == "只修改终稿"
    assert "终稿结果" in llm.await_args.kwargs["system_prompt_suffix"]
    assert "初稿结果" not in llm.await_args.kwargs["system_prompt_suffix"]


@pytest.mark.asyncio
async def test_shared_agent_mention_without_materials_is_not_a_step_target(refine_material_run):
    from src.task_notes import TaskNoteError

    run_id, state, llm = refine_material_run
    before = deepcopy(state)
    socket = _RecordingSocket()
    with pytest.raises(TaskNoteError, match="唯一精修目标"):
        await _handle_workflow_chat_message(
            socket, run_id, state, "@Builder 修改", "builder",
            client_message_id="ambiguous-without-materials",
        )
    assert _run_states[run_id] == before
    assert not socket.payloads
    llm.assert_not_awaited()


@pytest.mark.asyncio
async def test_refine_builtin_uses_the_workflow_execution_model(refine_material_run, monkeypatch):
    run_id, state, llm = refine_material_run
    session = _run_sessions[run_id]
    session.compiled.get_state.return_value.values["execution_context"] = {"model_id": "gpt-4o"}
    monkeypatch.setattr("src.agent_storage.get_agent_by_id", lambda _id: {
        "id": "builder", "name": "Builder", "agentType": "clutch", "builtin": True,
    })
    await _handle_workflow_chat_message(
        _RecordingSocket(), run_id, state, "@终稿 只修改终稿", "builder",
        client_message_id="refine-model",
    )
    assert llm.await_args.kwargs["session_model_id"] == "gpt-4o"


@pytest.mark.asyncio
@pytest.mark.parametrize(("status", "text"), [
    ("running", "@终稿 修改"), ("awaiting_human", "批准"),
    ("passed", "普通反馈"), ("refining", "/continue"),
    ("refining", "@终稿"), ("refining", "@不存在 修改"),
    ("passed", "@Builder 修改"),  # Same Agent on two nodes: require explicit node.
])
async def test_refine_material_rejection_has_no_user_or_execution_side_effect(
    refine_material_run, task_note_material, status, text,
):
    from src.task_notes import TaskNoteError

    run_id, state, llm = refine_material_run
    state["status"] = status
    before = deepcopy(state)
    socket = _RecordingSocket()
    with pytest.raises(TaskNoteError):
        await _handle_workflow_chat_message(
            socket, run_id, state, text, "builder", client_message_id="invalid-user",
            task_note_materials=[task_note_material],
        )
    assert _run_states[run_id] == before
    assert not socket.payloads
    llm.assert_not_awaited()


def test_workflow_material_ws_errors_are_correlated_and_acceptance_is_a_real_user(
    refine_material_run, task_note_material,
):
    from fastapi.testclient import TestClient
    from src.main import app

    run_id, _state, llm = refine_material_run
    with TestClient(app).websocket_connect(f"/ws/runs/{run_id}") as socket:
        assert socket.receive_json()["event"] == "state_patch"
        payload = {"text": "/continue", "client_message_id": "user-fixed", "agent_id": "builder",
                   "task_note_materials": [task_note_material]}
        socket.send_json(payload)
        error = socket.receive_json()
        assert error["event"] == "error"
        assert error["data"]["request_id"] == "user-fixed"
        assert error["data"]["code"] == "MATERIAL_TARGET_UNSUPPORTED"
        assert len(_run_states[run_id]["messages"]) == 1
        payload["text"] = "@终稿 只核对"
        socket.send_json(payload)
        patch = socket.receive_json()
        assert patch["event"] == "state_patch"
        user = patch["data"]["patch"]["messages"][-1]
        assert user["id"] == "user-fixed"
        assert user["task_note_materials"] == [task_note_material]
        assert user["metadata"]["workflowRefine"]["nodeId"] == "n2"
        assert socket.receive_json()["event"] == "message"
        socket.send_json(payload)
        assert socket.receive_json()["event"] == "state_patch"
        assert llm.await_count == 1


@pytest.mark.asyncio
async def test_refine_material_keeps_legacy_exact_agent_name_references(
    refine_material_run, task_note_material, monkeypatch,
):
    run_id, state, llm = refine_material_run
    for node in _run_sessions[run_id].workflow["nodes"]:
        node["data"]["agent"] = "Builder"
    record = {"id": "builder", "name": "Builder", "type": "claude-cli"}
    monkeypatch.setattr("src.agent_storage.get_agent_by_id", lambda ref: record if ref == "builder" else None)
    monkeypatch.setattr("src.engine_router.find_agent", lambda ref: record if ref in {"Builder", "builder"} else None)
    result = await _handle_workflow_chat_message(
        _RecordingSocket(), run_id, state, "@终稿 核对", "builder",
        client_message_id="named-agent-user", task_note_materials=[task_note_material],
    )
    assert result["messages"][-1]["metadata"]["workflowRefine"]["agentId"] == "builder"
    assert llm.await_args.kwargs["agent_id"] == "builder"
    assert "终稿结果" in llm.await_args.kwargs["system_prompt_suffix"]


@pytest.mark.asyncio
async def test_http_stop_cancels_refinement_and_preserves_partial_evidence(
    refine_material_run, task_note_material, monkeypatch,
):
    from src.main import _create_chat_runner, stop_run

    run_id, state, _ = refine_material_run
    monkeypatch.setattr("src.main._chat_runner", _create_chat_runner())
    monkeypatch.setattr("src.main._llm_chat_reply", real_llm_chat_reply)
    monkeypatch.setattr("src.main._interrupt_plain_chat_shell", lambda _run: None)
    started, cancelled = asyncio.Event(), asyncio.Event()
    callbacks = {}

    async def slow_reply(*args, **kwargs):
        callbacks.update(kwargs)
        await kwargs["emit_lifecycle"]("assistant_delta", "保留已执行的部分")
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    monkeypatch.setattr("src.main._llm_chat_reply_impl", slow_reply)
    socket = _RecordingSocket()
    task = asyncio.create_task(_handle_workflow_chat_message(
        socket, run_id, state, "@终稿 核对", "builder",
        client_message_id="slow-user", task_note_materials=[task_note_material],
    ))
    try:
        await asyncio.wait_for(started.wait(), 1)
        response = await asyncio.wait_for(stop_run(run_id), 1)
        assert cancelled.is_set(), "HTTP Stop returned without cancelling the refine producer"
        await asyncio.wait_for(task, 1)
        assert response["status"] == "refining"
        stopped = deepcopy(_run_states[run_id])
        assert stopped["messages"][1]["task_note_materials"] == [task_note_material]
        assert not stopped["awaiting_continue"], "Workflow pause must not enable plain-chat queue recovery"
        assert "保留已执行的部分" in json.dumps(stopped["messages"], ensure_ascii=False)
        assert stopped["refining_node_id"] == "n2"
        assert any(message.get("metadata", {}).get("lifecycle") == "cancelled"
                   or "cancelled" in json.dumps(message) for message in stopped["messages"])
        await callbacks["emit_lifecycle"]("assistant_delta", "迟到结果不得复活")
        assert _run_states[run_id] == stopped
        with pytest.raises(asyncio.CancelledError):
            callbacks["check_cancelled"]()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_concurrent_refine_is_rejected_before_creating_another_user(
    refine_material_run, task_note_material, monkeypatch,
):
    from src.main import _create_chat_runner, stop_run
    from src.workflow_runtime import WorkflowBusyError

    run_id, state, _ = refine_material_run
    monkeypatch.setattr("src.main._chat_runner", _create_chat_runner())
    monkeypatch.setattr("src.main._interrupt_plain_chat_shell", lambda _run: None)
    started = asyncio.Event()

    async def slow_reply(*_args, **_kwargs):
        started.set()
        await asyncio.Event().wait()

    monkeypatch.setattr("src.main._llm_chat_reply", slow_reply)
    socket = _RecordingSocket()
    task = asyncio.create_task(_handle_workflow_chat_message(
        socket, run_id, state, "@终稿 核对", "builder",
        client_message_id="first-user", task_note_materials=[task_note_material],
    ))
    try:
        await asyncio.wait_for(started.wait(), 1)
        with pytest.raises(WorkflowBusyError):
            await _handle_workflow_chat_message(
                socket, run_id, _run_states[run_id], "@初稿 另一次", "builder",
                client_message_id="second-user", task_note_materials=[task_note_material],
            )
        assert [m["id"] for m in _run_states[run_id]["messages"]] == ["start-user", "first-user"]
        await stop_run(run_id)
        await asyncio.wait_for(task, 1)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize("resume_approval", [False, True])
def test_refine_socket_survives_http_stop_and_accepts_next_command(
    refine_material_run, task_note_material, monkeypatch, resume_approval,
):
    import threading
    from fastapi.testclient import TestClient
    from src.main import _create_chat_runner, app

    run_id, state, _ = refine_material_run
    if resume_approval:
        from src.mcp_pending import McpPendingApproval, store_pending

        state["status"] = "awaiting_human"
        state["messages"].append({
            "id": "approval", "agent": "Builder", "text": "",
            "planCard": {"title": "核对", "steps": ["核对证据"], "status": "pending"},
        })
        store_pending(run_id, McpPendingApproval(
            agent_id="builder", reply_label="Builder",
            chat_messages=[{"role": "user", "content": "核对"}],
            servers=[{"id": "fixture-only"}], tool_call_id="plan-call",
            func_name="propose_plan", func_args={"title": "核对", "steps": ["核对证据"]},
            step_idx=0, kind="plan", source="flow_refine",
        ))
    monkeypatch.setattr("src.main._chat_runner", _create_chat_runner())
    monkeypatch.setattr("src.main._llm_chat_reply", real_llm_chat_reply)
    monkeypatch.setattr("src.main._interrupt_plain_chat_shell", lambda _run: None)
    started, cancelled = threading.Event(), threading.Event()

    async def slow_reply(*_args, **_kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    monkeypatch.setattr("src.main._llm_chat_reply_impl", slow_reply)
    with TestClient(app) as client, client.websocket_connect(f"/ws/runs/{run_id}") as socket:
        socket.receive_json()
        socket.send_json(
            {"action": "human_decision", "decision": "approve_once", "tool_call_id": "plan-call"}
            if resume_approval else
            {"text": "@终稿 核对", "agent_id": "builder",
             "client_message_id": "ws-refine", "task_note_materials": [task_note_material]}
        )
        assert started.wait(1)
        response = client.post(f"/api/runs/{run_id}/stop")
        assert response.status_code == 200
        assert cancelled.wait(1)
        assert response.json()["status"] == "refining"
        socket.send_json({"text": "/continue", "client_message_id": "invalid-after-stop",
                          "task_note_materials": [task_note_material]})
        for _ in range(12):
            packet = socket.receive_json()
            if packet["event"] == "error":
                assert packet["data"]["request_id"] == "invalid-after-stop"
                break
        else:
            pytest.fail("The socket did not handle the next command after Stop")


@pytest.mark.asyncio
async def test_cancelled_continuation_keeps_original_graph_lock_until_worker_exits(
    refine_material_run, task_note_material, monkeypatch,
):
    import threading
    from src.main import _commit_flow_refine_and_continue, _create_chat_runner, _workflow_command_locks, stop_run
    from src.workflow_runtime import WorkflowBusyError

    run_id, state, _ = refine_material_run
    runner = _create_chat_runner()
    monkeypatch.setattr("src.main._chat_runner", runner)
    monkeypatch.setattr("src.main._interrupt_plain_chat_shell", lambda _run: None)
    started, release, finished = threading.Event(), threading.Event(), threading.Event()

    def slow_graph(*_args, **_kwargs):
        started.set()
        try:
            assert release.wait(3)
            return {"status": "passed"}  # Late success cannot change stopped state.
        finally:
            finished.set()

    monkeypatch.setattr("src.flow_refine.continue_workflow_after_refine", slow_graph)
    socket = _RecordingSocket()
    from src.main import _WebSocketChatTransport
    task = asyncio.create_task(runner.run_refinement(
        run_id, lambda: _commit_flow_refine_and_continue(socket, run_id, state),
        _WebSocketChatTransport(socket, run_id),
    ))
    try:
        assert await asyncio.to_thread(started.wait, 1)
        await stop_run(run_id)
        await asyncio.wait_for(task, 1)
        stopped = deepcopy(_run_states[run_id])
        assert _workflow_command_locks[run_id].locked()
        with pytest.raises(WorkflowBusyError):
            await _handle_workflow_chat_message(
                socket, run_id, stopped, "@终稿 修改", "builder",
                client_message_id="too-soon", task_note_materials=[task_note_material],
            )
        release.set()
        assert await asyncio.to_thread(finished.wait, 1)
        # Wait for the original worker's finally, not a presentation timer.
        for _ in range(100):
            if not _workflow_command_locks[run_id].locked():
                break
            await asyncio.sleep(0.001)
        assert not _workflow_command_locks[run_id].locked()
        assert _run_states[run_id] == stopped
    finally:
        release.set()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("text", ["/skill:review 修改", "@终稿 /skill:review 修改"])
async def test_skill_refinement_replays_original_receipt_after_registry_removal(
    refine_material_run, monkeypatch, tmp_path, text,
):
    from src.task_notes import TaskNoteError
    run_id, state, llm = refine_material_run
    selection = [" review ", "exact/review"]
    monkeypatch.setattr("src.agent_skills.resolve_skill_file", lambda _key: ("exact/review", tmp_path / "SKILL.md"))
    result = await _handle_workflow_chat_message(
        _RecordingSocket(), run_id, state, text,
        client_message_id="skill-refine", skill_invocations=selection,
    )
    user = next(item for item in result["messages"] if item["id"] == "skill-refine")
    assert user["skill_invocations"] == ["exact/review"]
    assert user["metadata"]["workflowRefine"] == {
        "startMessageId": "start-user", "nodeId": "n2", "agentId": "builder",
        "skillInvocations": selection,
    }
    monkeypatch.setattr("src.agent_skills.resolve_skill_file", lambda _key: pytest.fail("Accepted input must not re-read registry"))
    replay = await _handle_workflow_chat_message(
        _RecordingSocket(), run_id, result, text,
        client_message_id="skill-refine", skill_invocations=selection,
    )
    assert llm.await_count == 1
    assert len([item for item in replay["messages"] if item["id"] == "skill-refine"]) == 1
    with pytest.raises(TaskNoteError, match="不一致"):
        await _handle_workflow_chat_message(
            _RecordingSocket(), run_id, result, text,
            client_message_id="skill-refine", skill_invocations=["other/review"],
        )


@pytest.mark.asyncio
@pytest.mark.parametrize('bad', [{}, 0, False, ''])
async def test_refine_rejects_malformed_skill_selection(refine_material_run, bad):
    from src.task_notes import TaskNoteError
    run_id, state, llm = refine_material_run
    with pytest.raises(TaskNoteError, match='Skill 调用必须是准确 key 列表'):
        await _handle_workflow_chat_message(_RecordingSocket(), run_id, state, '修改', 'builder',
            client_message_id='bad-skill', skill_invocations=bad)
    llm.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize('status', ['running', 'awaiting_human'])
async def test_workflow_skill_feedback_retains_existing_dispatch_and_replay(refine_material_run, monkeypatch, tmp_path, status):
    run_id, state, llm = refine_material_run
    state['status'] = status
    monkeypatch.setattr('src.agent_skills.resolve_skill_file', lambda _key: ('exact/review', tmp_path / 'SKILL.md'))
    monkeypatch.setattr('src.main._require_workflow_human_checkpoint', lambda _run: None)
    decisions = []
    def retry(rid, decision, text):
        decisions.append((rid, decision, text))
        return _run_states[rid], {}, None, 'retry'
    monkeypatch.setattr('src.main._apply_human_decision', retry)
    result = await _handle_workflow_chat_message(_RecordingSocket(), run_id, state, '/skill:review 核验',
        client_message_id='feedback-skills', skill_invocations=['review'])
    user = next(item for item in result['messages'] if item['id'] == 'feedback-skills')
    assert user['skill_invocations'] == ['exact/review']
    monkeypatch.setattr('src.agent_skills.resolve_skill_file', lambda _key: pytest.fail('receipt already exists'))
    await _handle_workflow_chat_message(_RecordingSocket(), run_id, result, '/skill:review 核验',
        client_message_id='feedback-skills', skill_invocations=['review'])
    assert len(decisions) == (1 if status == 'awaiting_human' else 0)
    llm.assert_not_awaited()
