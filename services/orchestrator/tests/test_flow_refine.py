"""Tests for flow pause → refine → resume."""

from __future__ import annotations

import json
from pathlib import Path

from unittest.mock import AsyncMock, MagicMock

import pytest

from src.chat_message_blocks import interaction_receipt_payload
from src.flow_refine import (
    build_refine_system_appendix,
    continue_workflow_after_refine,
    infer_refining_node_id,
    is_continue_command,
    is_workflow_refine_eligible,
    parse_agent_mention,
    rebuild_node_outputs_from_messages,
    refine_reply_ready_to_commit,
    refine_triggered_by_message,
    resolve_image_refine_prompt,
    workflow_node_id_for_agent,
)
from src.runtime_config import hybrid_eligible


@pytest.mark.parametrize("reference", ["expert", "Research Expert"])
def test_task_record_materials_do_not_promote_expert_into_workflow_execution(monkeypatch, reference):
    from src.flow_refine import workflow_refine_target
    from src.task_notes import TaskNoteError

    role = {"id": "expert", "name": "Research Expert", "profileKind": "expert"}
    monkeypatch.setattr("src.agent_storage.get_agent_by_id", lambda _: role)
    workflow = {"nodes": [{"id": "step", "type": "agent_task", "data": {"agent": reference}}], "edges": []}
    with pytest.raises(TaskNoteError, match="专家"):
        workflow_refine_target(workflow, {"refining_node_id": "step"}, "Review evidence", None,
                               with_materials=True)


def test_parse_agent_mention() -> None:
    agent, body = parse_agent_mention("@Scriptwriter make it darker")
    assert agent == "Scriptwriter"
    assert body == "make it darker"


def test_parse_agent_mention_supports_spaces_in_label() -> None:
    workflow = {
        "nodes": [
            {
                "id": "n5",
                "type": "agent_task",
                "data": {"label": "5-Visual Rendering Engine", "agent": "agent-img"},
            },
        ],
        "edges": [{"source": "start", "target": "n5"}],
    }
    agent, body = parse_agent_mention(
        "@5-Visual Rendering Engine 重新生成图片",
        workflow=workflow,
    )
    assert agent == "5-Visual Rendering Engine"
    assert body == "重新生成图片"


def test_resolve_image_refine_prompt_uses_upstream_json() -> None:
    workflow = {
        "nodes": [
            {"id": "n4", "type": "agent_task", "data": {"label": "Prompt", "agent": "a4"}},
            {"id": "n5", "type": "agent_task", "data": {"label": "Image", "agent": "a5"}},
        ],
        "edges": [
            {"source": "start", "target": "n4"},
            {"source": "n4", "target": "n5"},
        ],
    }
    compiled = MagicMock()
    compiled.get_state.return_value = MagicMock(
        values={
            "node_outputs": {
                "n4": '{"final_image_prompt":"green dragon in mist"}',
                "n5": "![Generated image](http://example.com/x.png)",
            }
        }
    )
    session = MagicMock()
    session.compiled = compiled
    session.workflow = workflow
    prompt = resolve_image_refine_prompt(
        session=session,
        refining_node_id="n5",
        user_body="重新生成图片",
        messages=[],
    )
    assert "green dragon in mist" in prompt
    assert "重新生成图片" in prompt


def test_resolve_image_refine_prompt_falls_back_to_full_upstream_json() -> None:
    workflow = {
        "nodes": [
            {"id": "n4", "type": "agent_task", "data": {"label": "Prompt", "agent": "a4"}},
            {"id": "n5", "type": "agent_task", "data": {"label": "Image", "agent": "a5"}},
        ],
        "edges": [
            {"source": "start", "target": "n4"},
            {"source": "n4", "target": "n5"},
        ],
    }
    compiled = MagicMock()
    compiled.get_state.return_value = MagicMock(
        values={
            "node_outputs": {
                "n4": '{"ui_spec":"dark observability dashboard with service map"}',
                "n5": "![Generated image](http://example.com/x.png)",
            }
        }
    )
    session = MagicMock()
    session.compiled = compiled
    session.workflow = workflow
    prompt = resolve_image_refine_prompt(
        session=session,
        refining_node_id="n5",
        user_body="重新生成图片",
        messages=[],
    )
    assert "dark observability dashboard" in prompt
    assert "重新生成图片" in prompt


def test_is_continue_command() -> None:
    assert is_continue_command("/continue")
    assert is_continue_command("继续执行")
    assert not is_continue_command("@Agent hi")


def test_refine_reply_ready_to_commit() -> None:
    assert refine_reply_ready_to_commit("Revised UX spec")
    assert not refine_reply_ready_to_commit("")
    assert not refine_reply_ready_to_commit("   ")
    assert not refine_reply_ready_to_commit("Error: model unavailable")


def test_infer_refining_node_id_prefers_output_node() -> None:
    node_id = infer_refining_node_id(
        clutch_active_node_id="n2",
        compiler_values={"node_outputs": {"n1": "done"}, "active_node_id": "n2"},
    )
    assert node_id == "n2"


def test_hybrid_eligible_flow_refine_without_global_hybrid(monkeypatch) -> None:
    monkeypatch.delenv("CLUTCH_RUNTIME_MODE", raising=False)
    assert hybrid_eligible(source="flow_refine", agent_type="claude-cli")
    assert not hybrid_eligible(source="flow", agent_type="claude-cli")


def test_refine_resume_has_no_user_visible_legacy_execution_label() -> None:
    source = (Path(__file__).parents[1] / "src" / "main.py").read_text(
        encoding="utf-8"
    )
    assert "legacy step execution" not in source
    assert "Legacy 模式" not in source


def test_continue_workflow_after_refine_invokes_graph() -> None:
    graph_result = {
        "run_id": "run_refine",
        "active_node_id": "n3",
        "active_agent": "Artist",
        "status": "running",
        "node_outputs": {"n2": "revised"},
        "task_logs": [],
        "task_messages": [],
        "check_result": "",
        "human_decision": "",
        "current_instruction": "",
    }
    compiled = MagicMock()
    compiled.get_state.return_value = MagicMock(values={"node_outputs": {"n1": "a"}, "status": "running"})
    compiled.invoke.return_value = graph_result
    session = MagicMock()
    session.compiled = compiled
    session.config = {"configurable": {"thread_id": "run_refine"}}
    session.workflow = {"nodes": [], "edges": []}

    result = continue_workflow_after_refine(
        session,
        node_id="n2",
        node_output='{"script":"revised"}',
    )
    compiled.update_state.assert_called_once()
    compiled.invoke.assert_called_once_with(None, session.config)
    assert result["node_outputs"]["n2"] == "revised"


def test_build_refine_system_appendix_includes_output() -> None:
    text = build_refine_system_appendix(
        node_id="n2",
        node_label="Scriptwriter",
        node_output='{"hook":"old"}',
    )
    assert "Scriptwriter" in text
    assert '{"hook":"old"}' in text


def test_rebuild_node_outputs_requires_explicit_provenance_not_agent_labels() -> None:
    workflow = {
        "nodes": [
            {"id": "n1", "type": "agent_task", "data": {"label": "Writer", "agent": "a1"}},
            {"id": "n2", "type": "agent_task", "data": {"label": "Artist", "agent": "a2"}},
        ],
        "edges": [
            {"source": "start", "target": "n1"},
            {"source": "n1", "target": "n2"},
        ],
    }
    messages = [
        {"agent": "User", "text": "hi"},
        {"agent": "Writer", "text": '{"script":"one"}'},
        {"agent": "Artist", "text": '{"prompt":"two"}'},
    ]
    assert rebuild_node_outputs_from_messages(workflow, messages) == {}
    for message, node_id in zip(messages[1:], ["n1", "n2"]):
        message["metadata"] = {"workflow": {
            "startMessageId": "start-1", "nodeId": node_id, "completed": True,
        }}
    outputs = rebuild_node_outputs_from_messages(workflow, messages, start_message_id="start-1")
    assert outputs["n1"] == '{"script":"one"}'
    assert outputs["n2"] == '{"prompt":"two"}'
    # A later failed attempt is not the earlier successful output or another run.
    messages.append({"agent": "Artist", "text": "failed", "metadata": {"workflow": {
        "startMessageId": "start-1", "nodeId": "n2", "completed": False,
    }}})
    assert rebuild_node_outputs_from_messages(workflow, messages, start_message_id="start-1") == {"n1": '{"script":"one"}'}


def test_refine_eligible_after_passed() -> None:
    state = {"workflow_id": "wf-1", "status": "passed"}
    assert is_workflow_refine_eligible(state)
    assert refine_triggered_by_message("@Artist darker", status="passed")
    assert not refine_triggered_by_message("hello", status="passed")
    workflow = {
        "nodes": [
            {
                "id": "n5",
                "type": "agent_task",
                "data": {"label": "5-Visual Rendering Engine", "agent": "agent-img"},
            },
        ],
        "edges": [{"source": "start", "target": "n5"}],
    }
    assert refine_triggered_by_message(
        "@5-Visual Rendering Engine regen",
        status="passed",
        workflow=workflow,
    )


def test_workflow_node_id_for_agent() -> None:
    workflow = {
        "nodes": [
            {"id": "n1", "type": "agent_task", "data": {"label": "Writer", "agent": "agent-1"}},
        ],
        "edges": [{"source": "start", "target": "n1"}],
    }
    assert workflow_node_id_for_agent(workflow, "agent-1") == "n1"


def test_refine_fields_survive_original_state_merge_and_disk_restore() -> None:
    from src.run_state_runtime import commit_run_state, merge_run_patch
    from src.run_state_store import load_run_state
    from src.state import initial_state

    run_id = "refine-field-recovery"
    patch = {
        "refining_node_id": "node-2", "refine_agent_id": "agent-2",
        "refine_draft_output": "  precise output\n",
    }
    commit_run_state(run_id, merge_run_patch(initial_state(run_id), patch))
    restored = load_run_state(run_id)
    assert {key: restored.get(key) for key in patch} == patch


@pytest.mark.parametrize("outputs", [{}, {"node-2": ""}])
def test_refine_context_never_borrows_the_last_unrelated_answer(outputs) -> None:
    from src.compiler import WorkflowSession
    from src.flow_refine import node_output_for_refine

    compiled = MagicMock()
    compiled.get_state.return_value.values = {"node_outputs": outputs}
    session = WorkflowSession(compiled, {}, {"nodes": [], "edges": []})
    assert node_output_for_refine(
        session=session, node_id="node-2",
        messages=[{"agent": "Another Agent", "text": "unrelated answer"}],
    ) == ""


@pytest.mark.asyncio
@pytest.mark.parametrize("retained_output", ["  exact node output\n", ""])
async def test_continue_uses_original_node_output_not_last_assistant(
    retained_output, monkeypatch,
) -> None:
    from src.compiler import WorkflowSession, initial_compiler_state
    from src.main import _commit_flow_refine_and_continue, _commit_run_state, _run_sessions
    from src.state import initial_state

    run_id = "continue-output-owner"
    workflow = {"id": "output-owner", "name": "Output owner"}
    compiled = MagicMock()
    compiled.get_state.return_value.values = {"node_outputs": {"node-2": retained_output}}
    session = WorkflowSession(compiled, {}, workflow)
    _run_sessions[run_id] = session
    state = initial_state(run_id, workflow["id"])
    state.update({
        "status": "refining", "refining_node_id": "node-2",
        "messages": [{"id": "unrelated", "agent": "Builder", "text": "unrelated answer"}],
    })
    _commit_run_state(run_id, state)
    consumed = []

    def resume(_session, *, node_id, node_output, task_messages):
        consumed.append(node_output)
        assert node_output == retained_output
        return {**initial_compiler_state(run_id), "active_node_id": "end", "status": "passed"}

    monkeypatch.setattr("src.flow_refine.continue_workflow_after_refine", resume)
    monkeypatch.setattr("src.main.resolve_workflow", lambda _id: (workflow, "test"))
    websocket = MagicMock(send_text=AsyncMock())
    result = await _commit_flow_refine_and_continue(websocket, run_id, state)
    assert consumed == ([retained_output] if retained_output else [])
    assert result["messages"] == state["messages"]
    assert result["status"] == ("passed" if retained_output else "refining")


@pytest.mark.asyncio
async def test_flow_refine_runtime_failure_emits_notice_without_fake_reply() -> None:
    from src.chat_runner import RunnerLifecycleEvents
    from src.main import (
        ChatReplyRuntimeError,
        _apply_flow_refine_runtime_failure,
    )
    from src.state import initial_state

    run_id = "run-flow-refine-failed"
    state = initial_state(run_id)
    user_message = {
        "id": "user-refine",
        "agent": "User",
        "text": "请继续精修",
    }
    state.update(
        {
            "messages": [user_message],
            "status": "refining",
            "refining_node_id": "node-2",
        }
    )

    async def ignore_patch(_patch: dict[str, object]) -> None:
        return None

    lifecycle = RunnerLifecycleEvents.from_state(ignore_patch, state)
    websocket = MagicMock()
    websocket.send_text = AsyncMock()

    result = await _apply_flow_refine_runtime_failure(
        websocket,
        run_id,
        state,
        lifecycle=lifecycle,
        agent_label="Builder",
        refining_node_id="node-2",
        error=ChatReplyRuntimeError("模型服务暂时不可用"),
    )

    payloads = [json.loads(call.args[0]) for call in websocket.send_text.await_args_list]
    assert result["messages"][0] == user_message
    assert len(result["messages"]) == 2
    failure = result["messages"][1]
    assert failure["text"] == ""
    assert [block["kind"] for block in failure["contentBlocks"]] == ["error"]
    assert failure["contentBlocks"][0]["payload"] == {
        "code": "flow_refine_failed", "message": "模型服务暂时不可用",
    }
    assert result["status"] == "refining"
    assert result["assistant_stream"] == {
        "turn_id": lifecycle.turn_id,
        "last_seq": 0,
        "blocks": [],
    }
    assert any(
        payload.get("event") == "error"
        and payload.get("data", {}).get("code") == "flow_refine_failed"
        for payload in payloads
    )
    message_events = [payload for payload in payloads if payload.get("event") == "message"]
    assert len(message_events) == 1
    assert message_events[0]["data"]["message"]["id"] == failure["id"]
    assert [payload["event"] for payload in payloads[-3:]] == [
        "state_patch",
        "message",
        "error",
    ]


@pytest.mark.asyncio
async def test_flow_refine_pause_commits_state_before_notifications() -> None:
    from src.main import _pause_flow_refine_approval
    from src.state import initial_state

    run_id = "run-flow-refine-pause-order"
    state = initial_state(run_id)
    state.update({"status": "refining", "refining_node_id": "node-2"})
    websocket = MagicMock()
    websocket.send_text = AsyncMock()

    result = await _pause_flow_refine_approval(
        websocket,
        run_id,
        state,
        resolved_id="agent-2",
        model_name="Builder",
        active_agent="Builder",
        refining_node_id="node-2",
        mcp_pause={
            "kind": "plan",
            "chat_messages": [{"role": "user", "content": "repair"}],
            "servers": [{"id": "filesystem"}],
            "tool_call_id": "call-plan",
            "func_name": "propose_plan",
            "func_args": {"title": "Repair UI", "steps": ["inspect", "repair"]},
            "step_idx": 0,
            "step_id": "step-plan",
            "answer_prefix": "001 首段\n\n",
            "output_limit_recoveries": 1,
        },
        route_logs=[],
        streamed_logs=False,
    )

    payloads = [json.loads(call.args[0]) for call in websocket.send_text.await_args_list]
    assert result["status"] == "awaiting_human"
    assert payloads[0]["event"] == "state_patch"
    assert [payload["event"] for payload in payloads].count("message") == 1
    from src.mcp_pending import get_pending

    pending = get_pending(run_id)
    assert pending.answer_prefix == "001 首段\n\n"
    assert pending.output_limit_recoveries == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("ready", [False, True])
async def test_flow_refine_final_commits_snapshot_before_message_notification(
    monkeypatch: pytest.MonkeyPatch, ready: bool,
) -> None:
    from src.chat_runner import RunnerLifecycleEvents
    from src.main import _finalize_flow_refine_reply
    from src.state import initial_state

    run_id = "run-flow-refine-final-order"
    state = initial_state(run_id)
    state.update(
        {
            "status": "refining",
            "refining_node_id": "node-2",
            "workflow_start_message_id": "user-refine",
            "messages": [{"id": "user-refine", "agent": "User", "text": "继续"}],
        }
    )

    async def ignore_patch(_patch: dict[str, object]) -> None:
        return None

    lifecycle = RunnerLifecycleEvents.from_state(ignore_patch, state)
    await lifecycle.assistant_delta("完成")
    await lifecycle.seal_assistant_block("answer")
    monkeypatch.setattr("src.flow_refine.refine_reply_ready_to_commit", lambda _text: ready)
    monkeypatch.setattr("src.main._prepare_workflow_refine_state", lambda _run, state, **_kw: state)
    monkeypatch.setattr("src.main._commit_flow_refine_and_continue", AsyncMock(side_effect=lambda _ws, _run, state: state))
    websocket = MagicMock()
    websocket.send_text = AsyncMock()

    result = await _finalize_flow_refine_reply(
        websocket,
        run_id,
        state,
        lifecycle=lifecycle,
        model_name="Builder",
        runtime_engine="Mock",
        reply_text="完成",
        route_logs=[],
        cli_session_id=None,
        resolved_id="agent-2",
        user_text="继续",
        files_changed=[],
        raw_output=None,
        output_events=None,
        shell_recovered=False,
        streamed_logs=False,
        refining_node_id="node-2",
    )

    payloads = [json.loads(call.args[0]) for call in websocket.send_text.await_args_list]
    assert result["refine_draft_output"] == "完成"
    assert result["messages"][-1]["metadata"]["workflow"] == {
        "startMessageId": "user-refine", "nodeId": "node-2", "completed": True,
    }
    assert result["assistant_stream"] == {
        "turn_id": lifecycle.turn_id,
        "last_seq": 0,
        "blocks": [],
    }
    assert [payload["event"] for payload in payloads[-2:]] == [
        "state_patch",
        "message",
    ]


@pytest.mark.asyncio
async def test_flow_refine_preserves_client_message_id_and_commits_before_notification(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.main import _handle_flow_refine_message
    from src.state import initial_state

    run_id = "run-flow-refine-user-order"
    state = initial_state(run_id)
    state.update(
        {
            "workflow_id": "",
            "status": "refining",
            "refining_node_id": "node-2",
            "refine_agent_id": "agent-2",
        }
    )
    captured: dict[str, object] = {}

    async def fake_llm(_state, _text, **kwargs):
        await kwargs["emit_log"]("[refine] streamed")
        return (
            "Builder",
            "Mock",
            "完成",
            [],
            None,
            None,
            [],
            None,
            None,
            False,
        )

    async def fake_finalize(_websocket, _run_id, final_state, **_kwargs):
        captured["state"] = final_state
        return final_state

    monkeypatch.setattr("src.main._llm_chat_reply", fake_llm)
    monkeypatch.setattr("src.main._finalize_flow_refine_reply", fake_finalize)
    websocket = MagicMock()
    websocket.send_text = AsyncMock()

    result = await _handle_flow_refine_message(
        websocket,
        run_id,
        state,
        "@Builder 调整布局",
        "agent-2",
        client_message_id="user-client-refine",
    )

    payloads = [json.loads(call.args[0]) for call in websocket.send_text.await_args_list]
    assert result["messages"][-1]["id"] == "user-client-refine"
    assert [payload["event"] for payload in payloads[:2]] == [
        "state_patch",
        "message",
    ]
    assert [payload["event"] for payload in payloads[-2:]] == [
        "state_patch",
        "log",
    ]


@pytest.mark.asyncio
async def test_flow_refine_invalid_request_publishes_state_before_error() -> None:
    from src.main import _handle_flow_refine_message
    from src.state import initial_state

    run_id = "run-flow-refine-invalid-order"
    state = initial_state(run_id)
    state.update(
        {
            "workflow_id": "",
            "status": "refining",
            "refining_node_id": "node-2",
            "refine_agent_id": "",
        }
    )
    websocket = MagicMock()
    websocket.send_text = AsyncMock()

    result = await _handle_flow_refine_message(
        websocket,
        run_id,
        state,
        "缺少目标 Agent",
        "",
    )

    payloads = [json.loads(call.args[0]) for call in websocket.send_text.await_args_list]
    assert result["status"] == "refining"
    assert [payload["event"] for payload in payloads] == ["state_patch", "error"]


@pytest.mark.asyncio
@pytest.mark.parametrize("decision", ["approve_once", "retry"])
async def test_flow_refine_approval_resume_keeps_the_canonical_live_stream(
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
    decision: str,
) -> None:
    from src.main import (
        _handle_flow_refine_mcp_decision,
        _run_sessions,
        _run_states,
    )
    from src.mcp_pending import McpPendingApproval, get_pending, store_pending
    from src.state import initial_state

    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    run_id = "run-flow-refine-approval"
    state = initial_state(run_id)
    state.update(
        {
            "workflow_id": "workflow-1",
            "status": "awaiting_human",
            "refining_node_id": "node-2",
            "refine_agent_id": "agent-2",
            "active_agent": "Builder",
            "messages": [
                {
                    "id": "approval-message",
                    "agent": "Builder",
                    "text": "",
                    "planCard": {
                        "title": "Repair UI",
                        "steps": ["inspect", "repair"],
                        "status": "pending",
                    },
                }
            ],
            "pending_tool_steps": [
                {
                    "id": "step-plan",
                    "tool": "propose_plan",
                    "status": "awaiting",
                }
            ],
            "assistant_stream": {
                "last_seq": 2,
                "blocks": [
                    {
                        "block_id": "assistant-block-1",
                        "kind": "narration",
                        "text": "先确认计划。",
                        "sealed": True,
                    },
                    {
                        "block_id": "tool-block:step-plan",
                        "kind": "tool",
                        "tool_step_id": "step-plan",
                        "sealed": True,
                    },
                ],
            },
        }
    )
    _run_states[run_id] = state
    session = MagicMock()
    session.compiled.get_state.return_value.values = {"execution_context": {"model_id": "gpt-4o"}}
    _run_sessions[run_id] = session
    monkeypatch.setattr("src.agent_storage.get_agent_by_id", lambda _id: {
        "id": "agent-2", "name": "Builder", "builtin": True,
    })
    store_pending(
        run_id,
        McpPendingApproval(
            agent_id="agent-2",
            reply_label="Builder",
            chat_messages=[{"role": "user", "content": "repair"}],
            servers=[{"id": "filesystem"}],
            tool_call_id="call-plan",
            func_name="propose_plan",
            func_args={"title": "Repair UI", "steps": ["inspect", "repair"]},
            step_idx=0,
            kind="plan",
            step_id="step-plan",
            source="flow_refine",
            files_changed=["preview.html"],
            html_wrapup_nudged=True,
            answer_prefix="001 已有正文\n\n",
            output_limit_recoveries=1,
        ),
    )
    captured: dict[str, object] = {}

    async def fake_llm(call_state, text, **kwargs):
        captured["call_state"] = call_state
        captured["text"] = text
        captured["kwargs"] = kwargs
        await kwargs["emit_lifecycle"]("assistant_delta", "修订完成")
        return (
            "Builder",
            "Clutch MCP",
            "修订完成",
            [],
            None,
            None,
            [],
            None,
            None,
            False,
        )

    async def fake_finalize(_websocket, _run_id, final_state, **kwargs):
        captured["final_state"] = final_state
        captured["final_kwargs"] = kwargs
        return final_state

    monkeypatch.setattr("src.main._llm_chat_reply", fake_llm)
    monkeypatch.setattr("src.main._finalize_flow_refine_reply", fake_finalize)
    websocket = MagicMock()
    websocket.send_text = AsyncMock()

    result = await _handle_flow_refine_mcp_decision(
        websocket,
        run_id,
        state,
        decision,
        "" if decision == "approve_once" else "先检查再修改",
    )

    kwargs = captured["kwargs"]
    assert captured["text"] == ""
    assert kwargs["session_model_id"] == "gpt-4o"
    assert kwargs["chat_source"] == "flow_refine"
    assert kwargs["mcp_resume"]["servers"] == [{"id": "filesystem"}]
    assert kwargs["mcp_resume"]["answer_prefix"] == "001 已有正文\n\n"
    assert kwargs["mcp_resume"]["output_limit_recoveries"] == 1
    if decision == "approve_once":
        assert kwargs["mcp_approved_tool"]["tool_call_id"] == "call-plan"
        assert kwargs["mcp_approved_tool"]["files_changed"] == ["preview.html"]
        assert kwargs["mcp_approved_tool"]["html_wrapup_nudged"] is True
    else:
        assert kwargs["mcp_approved_tool"] is None
        assert "先检查再修改" in kwargs["mcp_resume"]["chat_messages"][-1]["content"]
    plan = interaction_receipt_payload(result["messages"][0], interaction="plan")
    assert plan is not None
    assert plan["status"] == ("approved" if decision == "approve_once" else "revised")
    assert result["status"] == "refining"
    assert result["assistant_stream"]["blocks"][-1]["text"] == "修订完成"
    assert get_pending(run_id) is None
    _run_states.pop(run_id, None)


@pytest.mark.asyncio
async def test_flow_refine_rejection_seals_failed_tool_without_resuming(
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.main import _handle_flow_refine_mcp_decision, _run_states
    from src.mcp_pending import McpPendingApproval, get_pending, store_pending
    from src.state import initial_state

    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    run_id = "run-flow-refine-reject"
    state = initial_state(run_id)
    state.update(
        {
            "workflow_id": "workflow-1",
            "status": "awaiting_human",
            "refining_node_id": "node-2",
            "refine_agent_id": "agent-2",
            "messages": [
                {
                    "id": "approval-message",
                    "agent": "Builder",
                    "text": "",
                    "planCard": {"kind": "tool_approval", "status": "pending"},
                }
            ],
            "pending_tool_steps": [
                {
                    "id": "step-shell",
                    "tool": "run_terminal_cmd",
                    "status": "awaiting",
                }
            ],
            "assistant_stream": {
                "turn_id": "flow-refine-approval-turn",
                "last_seq": 1,
                "blocks": [
                    {
                        "block_id": "assistant-answer",
                        "kind": "answer",
                        "text": "001 已有正文",
                        "sealed": True,
                    },
                    {
                        "block_id": "tool-block:step-shell",
                        "kind": "tool",
                        "tool_step_id": "step-shell",
                        "sealed": True,
                    }
                ],
            },
        }
    )
    _run_states[run_id] = state
    store_pending(
        run_id,
        McpPendingApproval(
            agent_id="agent-2",
            reply_label="Builder",
            chat_messages=[{"role": "user", "content": "repair"}],
            servers=[{"id": "filesystem"}],
            tool_call_id="call-shell",
            func_name="run_terminal_cmd",
            func_args={"command": "false"},
            step_idx=0,
            kind="tool",
            step_id="step-shell",
            source="flow_refine",
        ),
    )
    llm = AsyncMock()
    monkeypatch.setattr("src.main._llm_chat_reply", llm)
    websocket = MagicMock()
    websocket.send_text = AsyncMock()

    result = await _handle_flow_refine_mcp_decision(
        websocket,
        run_id,
        state,
        "reject",
        "不要执行",
    )

    llm.assert_not_awaited()
    assert result["status"] == "refining"
    assert result["approval_required"] is None
    assert result["pending_tool_steps"] == []
    assert result["assistant_stream"] == {
        "turn_id": "flow-refine-approval-turn",
        "last_seq": 0,
        "blocks": [],
    }
    plan = interaction_receipt_payload(result["messages"][0], interaction="plan")
    assert plan is not None
    assert plan["status"] == "cancelled"
    rejection = result["messages"][-1]
    assert rejection["agent"] == "Builder"
    assert rejection["text"] == "001 已有正文"
    assert rejection["toolSteps"][0]["status"] == "failed"
    assert rejection["contentBlocks"] == [
        {
            "id": "assistant-answer",
            "seq": 0,
            "kind": "answer",
            "lifecycle": "sealed",
            "text": "001 已有正文",
        },
        {
            "id": "tool-block:step-shell",
            "seq": 1,
            "kind": "tool",
            "lifecycle": "failed",
            "toolStepId": "step-shell",
        }
    ]
    payloads = [json.loads(call.args[0]) for call in websocket.send_text.await_args_list]
    assert [payload["event"] for payload in payloads[-2:]] == [
        "state_patch",
        "message",
    ]
    assert get_pending(run_id) is None
    _run_states.pop(run_id, None)
