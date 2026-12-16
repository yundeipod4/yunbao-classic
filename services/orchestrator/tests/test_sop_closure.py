"""SOP execution must keep the conversation input and report real outcomes."""

from types import SimpleNamespace

import pytest

from src.agent_executor import execute_agent_task
from src.compiler.compiler import _handle_check, _handle_end, initial_compiler_state
from src.compiler.node_input import resolve_agent_task_input
from src.llm.router import BUILTIN_MODELS, LLMProviderRouter


def test_materials_and_goal_survive_a_check_between_agent_steps(task_note_material):
    workflow = {"nodes": [
        {"id": "first", "type": "agent_task"},
        {"id": "check", "type": "check"},
        {"id": "last", "type": "agent_task"},
        {"id": "unrelated", "type": "agent_task"},
    ], "edges": [
        {"source": "first", "target": "check"},
        {"source": "check", "target": "last"},
    ]}
    state = {"current_instruction": "核验用户确认的需求", "input_context": "附件正文：真实数据",
             "task_note_materials": [task_note_material],
             "node_outputs": {"first": "已生成初稿", "unrelated": "不可泄漏的另一支路"}}
    resolved = resolve_agent_task_input(state, {"id": "last", "data": {"instruction": "交付终稿"}}, workflow)
    assert "核验用户确认的需求" in resolved.instruction
    assert "附件正文：真实数据" in resolved.instruction
    assert "已生成初稿" in resolved.instruction
    assert "不可泄漏" not in resolved.instruction
    assert resolved.task_note_materials == [task_note_material]


def test_second_check_really_runs_instead_of_reusing_first_result(tmp_path):
    from src.workspace import set_workspace

    set_workspace(str(tmp_path))
    (tmp_path / "first.md").write_text("done")
    state = initial_compiler_state("checks")
    first = _handle_check(state, {"id": "c1", "data": {"checks": [
        {"type": "file_exists", "path": "first.md"}]}}, {})
    assert first["check_result"] == "passed"
    second = _handle_check(first, {"id": "c2", "data": {"checks": [
        {"type": "file_exists", "path": "missing.md"}]}}, {})
    assert second["check_result"] == "failed"


def test_missing_workspace_is_not_a_pass():
    result = _handle_check(initial_compiler_state("no-root"), {"id": "c", "data": {
        "checks": [{"type": "file_exists", "path": "missing.md"}]}}, {})
    assert result["check_result"] == "failed"


def test_empty_check_is_not_verification(tmp_path):
    from src.workspace import set_workspace

    set_workspace(str(tmp_path))
    result = _handle_check(initial_compiler_state("empty-check"),
                           {"id": "check", "data": {"checks": []}}, {})
    assert result["check_result"] == "failed"
    assert result["task_logs"]


def test_reasoning_snapshot_survives_node_pause_resume_and_shared_model_edits(monkeypatch):
    from dataclasses import replace
    from src.agent_executor import AgentTaskResult
    from src.compiler import begin_workflow, resume_workflow
    from src.llm.router import LLMProviderRouter

    router = LLMProviderRouter()
    original = replace(router.get_active_model(), reasoning="enabled", reasoning_effort="high")
    router.register_model(original)
    requests = []
    router._chat = lambda **kwargs: requests.append(kwargs) or "done"

    def execute(_data, **_kwargs):
        router.chat([], model_id=original.id)
        if len(requests) == 1:
            return AgentTaskResult("云宝助手", "", [], None, approval_required={
                "kind": "question", "func_name": "ask_user_question", "tool_call_id": "question",
                "func_args": {}, "chat_messages": [],
            })
        return AgentTaskResult("云宝助手", "done", [], None)

    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", execute)
    workflow = {"nodes": [{"id": "one", "type": "agent_task", "data": {}},
                           {"id": "two", "type": "agent_task", "data": {}},
                           {"id": "end", "type": "end", "data": {}}],
                "edges": [{"id": "e1", "source": "start", "target": "one"},
                          {"id": "e2", "source": "one", "target": "two"},
                          {"id": "e3", "source": "two", "target": "end"}]}
    initial = {**initial_compiler_state("reasoning-pause"), "execution_context": {
        "model_id": original.id, "model_reasoning": {
            "reasoning": "enabled", "reasoning_effort": "high", "reasoning_capabilities": {},
        },
    }}
    session, paused = begin_workflow(workflow, "reasoning-pause", initial_state=initial)
    assert paused["status"] == "awaiting_human"
    router.register_model(replace(original, reasoning="disabled", reasoning_effort="low"))
    assert resume_workflow(session, "reasoning-pause", "approve_once")["status"] == "passed"
    assert [request["reasoning_effort"] for request in requests] == ["high", "high", "high"]
    assert all(request["reasoning"] == "enabled" for request in requests)
    router.chat([], model_id=original.id)
    assert requests[-1]["reasoning_effort"] == "low"


@pytest.mark.asyncio
@pytest.mark.parametrize("source", ["flow_refine", "plain_chat"])
async def test_refine_reasoning_is_scoped_and_reset_on_failure(monkeypatch, source):
    from dataclasses import replace
    from src.llm.router import LLMProviderRouter
    from src.main import ChatReplyRuntimeError, _llm_chat_reply, _run_sessions
    from src.state import initial_state

    router = LLMProviderRouter()
    model_id = router.active_model_id
    router.register_model(replace(router.get_active_model(), reasoning_effort="low"))
    _run_sessions["refine-reasoning"] = SimpleNamespace(
        config={}, compiled=SimpleNamespace(get_state=lambda _config: SimpleNamespace(values={
            "execution_context": {"model_id": model_id, "model_reasoning": {
                "reasoning": "", "reasoning_effort": "high", "reasoning_capabilities": {},
            }},
        })),
    )
    observed = []

    async def reply(*_args, **_kwargs):
        assert _kwargs["execution_context"] == ({
            "model_id": model_id, "model_reasoning": {
                "reasoning": "", "reasoning_effort": "high", "reasoning_capabilities": {},
            },
        } if source == "flow_refine" else {})
        observed.append(router.resolve_for_model(model_id)[0].reasoning_effort)
        raise ChatReplyRuntimeError("fixture failure")

    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.main._llm_chat_reply_impl", reply)
    with pytest.raises(ChatReplyRuntimeError):
        await _llm_chat_reply(initial_state("refine-reasoning"), "修改", run_id="refine-reasoning",
                              session_model_id=model_id, chat_source=source)
    assert observed == (["high"] if source == "flow_refine" else ["low"])
    assert router.resolve_for_model(model_id)[0].reasoning_effort == "low"


@pytest.mark.asyncio
async def test_refine_tools_keep_original_permissions_and_workspace(monkeypatch, tmp_path):
    from src.engine_router import EngineResult
    from src.main import _llm_chat_reply_impl
    from src.state import initial_state
    from src.workspace import set_workspace

    original = tmp_path / "original"
    original.mkdir()
    other = tmp_path / "other"
    other.mkdir()
    set_workspace(str(other))
    captured = {}
    monkeypatch.setattr("src.preferences_storage.load_permission_mode", lambda: "yolo")

    def compose(_agent, **kwargs):
        captured["permission"] = kwargs["permission_mode"]
        return "fixture system"

    def servers(_agent, **kwargs):
        captured["workspace"] = kwargs["workspace"]["workspace_path"]
        return []

    monkeypatch.setattr("src.main._compose_agent_system_prompt", compose)
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", servers)
    monkeypatch.setattr("src.engine_router.route_engine", lambda **_kw: EngineResult(
        engine="fixture", output="done", logs=[]))
    await _llm_chat_reply_impl(initial_state("refine-context"), "修订", run_id="refine-context",
                              check_cancelled=lambda: None, cancel_producer=lambda: None, execution_context={
                                  "workspace_path": str(original), "permission_mode": "ask",
                              })
    assert captured == {"permission": "ask", "workspace": str(original)}


def test_failed_branch_cannot_turn_green_at_end():
    state = {**initial_compiler_state("end"), "check_result": "failed"}
    assert _handle_end(state, {"id": "end"}, {})["status"] == "failed"


def test_artifact_check_requires_evidence_from_this_execution(tmp_path):
    from src.workspace import set_workspace

    set_workspace(str(tmp_path))
    (tmp_path / "result.png").write_bytes(b"image fixture")
    state = {**initial_compiler_state("artifact"), "workflow_start_message_id": "new-start",
             "task_messages": [{"id": "old-output", "filesChanged": ["result.png"], "metadata": {
                 "workflow": {"nodeId": "artist", "startMessageId": "old-start", "completed": True}}}]}
    check = {"id": "verify", "data": {"checks": [
        {"type": "file_exists", "path": "result.png", "produced_by": "artist"}]}}
    assert _handle_check(state, check, {})["check_result"] == "failed"
    state["task_messages"].append({"id": "new-output", "filesChanged": ["result.png"], "metadata": {
        "workflow": {"nodeId": "artist", "startMessageId": "new-start", "completed": True}}})
    assert _handle_check(state, check, {})["check_result"] == "passed"


def test_artifact_check_cannot_reference_a_deleted_producer():
    from src.workflow_validator import (WorkflowValidationError, load_and_validate_workflow,
                                        validate_workflow)

    workflow = load_and_validate_workflow("weather-to-vision")
    check_node = next(node for node in workflow["nodes"] if node["type"] == "check")
    check_node["data"]["checks"][0]["produced_by"] = "deleted-producer"
    with pytest.raises(WorkflowValidationError) as error:
        validate_workflow(workflow)
    assert any("deleted-producer" in detail for detail in error.value.errors)


def test_builtin_executor_keeps_the_returned_artifact_evidence(monkeypatch, tmp_path):
    from src.mcp_react import McpRunOutcome

    (tmp_path / "result.png").write_bytes(b"image fixture")
    router = LLMProviderRouter(_models=dict(BUILTIN_MODELS), _active_model_id="deepseek-v4pro")
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *_a, **_kw: [{"id": "fixture"}])
    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", lambda **_kw: McpRunOutcome(
        output="生成完成", logs=[], engine_label="Fixture", files_changed=["result.png"]))
    result = execute_agent_task({"agent":"clutch-agent", "instruction":"生成图片"},
                                run_id="artifact-return", execution_context={"workspace_path":str(tmp_path)})
    assert not result.failed
    assert result.message["filesChanged"] == ["result.png"]


@pytest.mark.parametrize("agent_ref", ["", "clutch-agent"])
def test_default_executor_inherits_model_and_run_root(monkeypatch, tmp_path, agent_ref):
    from src.mcp_react import McpRunOutcome

    captured = {}
    router = LLMProviderRouter(_models=dict(BUILTIN_MODELS), _active_model_id="deepseek-v4pro")
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.engine_router.find_agent", lambda ref: {
        "id": "clutch-agent", "name": "云宝助手", "agentType": "clutch", "builtin": True,
    } if ref == "clutch-agent" else None)
    def servers(agent, **kwargs):
        captured["workspace"] = kwargs.get("workspace")
        return [{"id": "fixture"}]
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", servers)
    def react(**kwargs):
        captured.update(kwargs)
        return McpRunOutcome(output="核验完成", logs=[], engine_label="Fixture")
    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", react)
    result = execute_agent_task({"agent": agent_ref, "instruction": "完成步骤"},
                                execution_context={"model_id": "gpt-4o",
                                                   "workspace_path": str(tmp_path),
                                                   "permission_mode": "ask"})
    assert not result.failed
    assert captured["model_id"] == "gpt-4o"
    assert captured["workspace_path"] == str(tmp_path)
    assert captured["workspace"]["workspace_path"] == str(tmp_path)
    assert captured["permission_mode"] == "ask"


def test_unknown_explicit_executor_is_not_silently_replaced(monkeypatch):
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: None)
    def unexpected_router():
        pytest.fail("An unresolved executor must fail before a model request")
    monkeypatch.setattr("src.models_config.get_router", unexpected_router)
    result = execute_agent_task({"agent": "deleted-executor", "tool": "llm", "instruction": "做事"})
    assert result.failed
    assert "deleted-executor" in result.output


def test_partial_executor_name_cannot_bind_an_unrelated_agent(monkeypatch):
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: {
        "id": "clutch-agent", "name": "云宝助手", "agentType": "clutch", "builtin": True,
    })
    monkeypatch.setattr("src.models_config.get_router", lambda: pytest.fail("Must reject fuzzy binding"))
    result = execute_agent_task({"agent": "clutch", "tool": "llm", "instruction": "做事"})
    assert result.failed
    assert "clutch" in result.output


def test_shared_agent_cannot_implicitly_target_the_first_step():
    from src.flow_refine import workflow_node_id_for_agent

    workflow = {"nodes": [
        {"id": "one", "type": "agent_task", "data": {"agent": "clutch-agent"}},
        {"id": "two", "type": "agent_task", "data": {"agent": "clutch-agent"}},
    ], "edges": [{"source": "start", "target": "one"}, {"source": "one", "target": "two"}]}
    assert workflow_node_id_for_agent(workflow, "clutch-agent") == ""


@pytest.mark.asyncio
async def test_refined_artifact_evidence_reaches_the_downstream_check(monkeypatch, tmp_path):
    from unittest.mock import AsyncMock
    from src.agent_executor import AgentTaskResult
    from src.compiler import begin_workflow
    from src.main import (_commit_flow_refine_and_continue, _run_sessions, _run_states,
                          _setup_run_log_forwarder)
    from src.state import initial_state

    run_id = "refine-artifact"
    workflow = {"id": "refine-evidence", "name": "Refine evidence", "version": 1, "nodes": [
        {"id": "artist", "type": "agent_task", "data": {"agent": "clutch-agent", "instruction": "交付"}},
        {"id": "check", "type": "check", "data": {"checks": [
            {"type": "file_exists", "path": "result.md", "produced_by": "artist"}]}},
        {"id": "end", "type": "end", "data": {}},
    ], "edges": [{"id": "start-artist", "source": "start", "target": "artist"},
                 {"id": "artist-check", "source": "artist", "target": "check"},
                 {"id": "check-end", "source": "check", "target": "end"}]}
    (tmp_path / "result.md").write_text("new artifact")
    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", lambda *_a, **_kw: AgentTaskResult(
        "云宝助手", "文字声明", [], {"id": "old-result", "agent": "云宝助手", "text": "文字声明"}))
    compiler_state = {**initial_compiler_state(run_id, workflow_start_message_id="start-user"),
                      "execution_context": {"workspace_path": str(tmp_path)}}
    session, failed = begin_workflow(workflow, run_id, initial_state=compiler_state)
    assert failed["status"] == "failed"
    _run_sessions[run_id] = session
    state = {**initial_state(run_id), "workflow_id": workflow["id"], "status": "refining",
             "workflow_start_message_id": "start-user", "refining_node_id": "artist",
             "refine_draft_output": "已交付文件", "messages": [*failed["task_messages"], {
                 "id": "refined-result", "agent": "云宝助手", "text": "已交付文件", "filesChanged": ["result.md"],
                 "metadata": {"workflow": {"startMessageId": "start-user", "nodeId": "artist", "completed": True}},
             }]}
    _run_states[run_id] = state
    _setup_run_log_forwarder(run_id)
    monkeypatch.setattr("src.main.resolve_workflow", lambda _id: (workflow, "fixture"))
    result = await _commit_flow_refine_and_continue(SimpleNamespace(send_text=AsyncMock()), run_id, state)
    assert result["status"] == "passed"
    assert any("file_exists OK" in line for line in result["terminal_logs"])


@pytest.mark.asyncio
async def test_refine_continuation_does_not_mislabel_a_tool_question_as_failed_checks(monkeypatch):
    import json
    from unittest.mock import AsyncMock, MagicMock
    from src.main import _commit_flow_refine_and_continue, _run_sessions, _run_states
    from src.state import initial_state

    run_id = "refine-question"
    graph = {**initial_compiler_state(run_id), "status": "awaiting_human", "active_node_id": "second",
             "approval_required": {"kind": "question", "question": "继续吗？"}}
    session = MagicMock()
    session.compiled.get_state.return_value.values = {}
    _run_sessions[run_id] = session
    state = {**initial_state(run_id), "workflow_id": "workflow", "status": "refining",
             "refining_node_id": "first", "refine_draft_output": "已修正"}
    _run_states[run_id] = state
    monkeypatch.setattr("src.flow_refine.continue_workflow_after_refine", lambda *_a, **_kw: graph)
    monkeypatch.setattr("src.main.resolve_workflow", lambda _id: ({"id": "workflow", "nodes": []}, "fixture"))
    socket = SimpleNamespace(send_text=AsyncMock())
    result = await _commit_flow_refine_and_continue(socket, run_id, state)
    assert result["approval_required"]["kind"] == "question"
    assert not any(json.loads(call.args[0])["event"] == "human_required"
                   for call in socket.send_text.await_args_list)


def test_checks_use_the_run_root_not_the_active_project(tmp_path):
    from src.workspace import set_workspace

    run_root = tmp_path / "run"
    run_root.mkdir()
    (run_root / "verified.md").write_text("evidence")
    active_root = tmp_path / "active"
    active_root.mkdir()
    set_workspace(str(active_root))
    state = {**initial_compiler_state("scoped"), "execution_context": {"workspace_path": str(run_root)}}
    result = _handle_check(state, {"id": "c", "data": {"checks": [
        {"type": "file_exists", "path": "verified.md"}]}}, {})
    assert result["check_result"] == "passed"


def test_file_search_finds_deep_artifacts_without_leaking_other_roots(tmp_path):
    from src.workspace import search_workspace_files

    project = tmp_path / "project"
    target = project / ".clutch/artifacts/nested/level/final.md"
    target.parent.mkdir(parents=True)
    target.write_text("evidence")
    private = tmp_path / "private"
    private.mkdir()
    (private / "final-secret.md").write_text("private")
    (project / "external").symlink_to(private, target_is_directory=True)
    result = search_workspace_files("final", root=project)
    assert [file["path"] for file in result["files"]] == [".clutch/artifacts/nested/level/final.md"]
    assert not result["truncated"]


def test_question_pauses_the_graph_and_resumes_only_the_pending_node(monkeypatch):
    from src.agent_executor import AgentTaskResult
    from src.compiler import begin_workflow, is_awaiting_human_gate, resume_workflow

    calls = []
    pending = {"kind": "question", "func_name": "ask_user_question",
               "answer_prefix": "001 已有正文\n\n", "output_limit_recoveries": 1,
               "tool_call_id": "question-one", "func_args": {"question": "继续吗？"},
               "chat_messages": [{"role": "assistant", "tool_calls": [{
                   "id": "question-one", "type": "function",
                   "function": {"name": "ask_user_question", "arguments": "{}"},
               }]}]}
    def execute(_data, **kwargs):
        calls.append(kwargs)
        if kwargs["node_id"] == "first":
            return AgentTaskResult("云宝助手", "已执行的前置工具", [], None)
        if not kwargs.get("approval_resume"):
            return AgentTaskResult("云宝助手", "", [], None, approval_required=pending)
        return AgentTaskResult("云宝助手", "已回答并完成", [], None)
    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", execute)
    workflow = {"nodes": [
        {"id": "first", "type": "agent_task", "data": {}},
        {"id": "second", "type": "agent_task", "data": {}},
        {"id": "end", "type": "end", "data": {}},
    ], "edges": [
        {"id": "e1", "source": "start", "target": "first"},
        {"id": "e2", "source": "first", "target": "second"},
        {"id": "e3", "source": "second", "target": "end"},
    ]}
    session, paused = begin_workflow(workflow, "run-question", instruction="用户目标")
    assert paused["status"] == "awaiting_human"
    assert paused["active_node_id"] == "second"
    assert is_awaiting_human_gate(session.compiled, session.config, workflow)
    assert [call["node_id"] for call in calls] == ["first", "second"]
    result = resume_workflow(session, "run-question", "approve_once", instruction="继续")
    assert result["status"] == "passed"
    assert result["current_instruction"] == "用户目标"
    assert [call["node_id"] for call in calls] == ["first", "second", "second"]
    resume = calls[-1]["approval_resume"]
    assert resume["approved_tool"]["tool_call_id"] == "question-one"
    assert resume["chat_messages"] == pending["chat_messages"]
    assert resume["answer_prefix"] == pending["answer_prefix"]
    assert resume["output_limit_recoveries"] == 1
    assert "selected" in resume["approved_tool"]["func_args"]
    assert not result.get("approval_required")


@pytest.mark.parametrize("kind", ["tool", "question", "plan"])
def test_rejecting_an_interaction_never_runs_pending_tools_or_downstream(monkeypatch, kind):
    from src.agent_executor import AgentTaskResult
    from src.compiler import begin_workflow, resume_workflow

    calls = []
    pending = {"kind":kind, "func_name":"ask_user_question", "tool_call_id":"pending",
               "func_args":{}, "chat_messages":[]}
    def execute(_data, **kwargs):
        calls.append(kwargs["node_id"])
        return AgentTaskResult("云宝助手", "", [], None, approval_required=pending)
    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", execute)
    workflow = {"nodes":[{"id":"one","type":"agent_task","data":{}},
                         {"id":"later","type":"agent_task","data":{}},
                         {"id":"end","type":"end","data":{}}],
                "edges":[{"id":"e1","source":"start","target":"one"},
                         {"id":"e2","source":"one","target":"later"}, {"id":"e3","source":"later","target":"end"}]}
    session, paused = begin_workflow(workflow, f"reject-{kind}")
    assert paused["status"] == "awaiting_human"
    result = resume_workflow(session, f"reject-{kind}", "reject")
    assert result["status"] == "failed"
    assert calls == ["one"]
    assert result["approval_required"] is None


def test_plan_revision_can_pause_again_on_the_same_node_without_replaying(monkeypatch):
    from src.agent_executor import AgentTaskResult
    from src.compiler import begin_workflow, resume_workflow

    calls = []
    def execute(_data, **kwargs):
        calls.append(kwargs)
        if len(calls) == 3:
            return AgentTaskResult("云宝助手", "本次计划已执行", [], None)
        pending = {"kind":"plan", "func_name":"propose_plan", "tool_call_id":f"plan-{len(calls)}",
                   "answer_prefix":"001 已有正文\n\n", "output_limit_recoveries":1,
                   "func_args":{"title":"计划","steps":["做事"]}, "chat_messages":[]}
        return AgentTaskResult("云宝助手", "", [], None, approval_required=pending)
    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", execute)
    workflow = {"nodes":[{"id":"one","type":"agent_task","data":{}},
                         {"id":"end","type":"end","data":{}}],
                "edges":[{"id":"e1","source":"start","target":"one"},{"id":"e2","source":"one","target":"end"}]}
    session, _ = begin_workflow(workflow, "revise-plan")
    result = resume_workflow(session, "revise-plan", "retry", instruction="先检查再修改")
    assert result["status"] == "awaiting_human"
    assert result["approval_required"]["tool_call_id"] == "plan-2"
    assert calls[1]["approval_resume"]["approved_tool"] is None
    assert calls[1]["approval_resume"]["answer_prefix"] == "001 已有正文\n\n"
    assert calls[1]["approval_resume"]["output_limit_recoveries"] == 1
    assert "先检查再修改" in calls[1]["approval_resume"]["chat_messages"][-1]["content"]
    result = resume_workflow(session, "revise-plan", "approve_once")
    assert result["status"] == "passed"
    assert calls[2]["approval_resume"]["approved_tool"]["tool_call_id"] == "plan-2"
    assert calls[2]["approval_resume"]["answer_prefix"] == "001 已有正文\n\n"
    assert calls[2]["approval_resume"]["output_limit_recoveries"] == 1
    assert [call["node_id"] for call in calls] == ["one", "one", "one"]


def test_clear_workflow_waits_for_ack_and_cannot_detach_a_busy_run():
    from fastapi.testclient import TestClient
    from src.main import app, _commit_run_state, _get_or_create_run

    run_id = "run-clear-ack"
    original = _get_or_create_run(run_id)
    _commit_run_state(run_id, {**original, "workflow_id": "old", "status": "running"})
    with TestClient(app) as client:
        response = client.post(f"/api/runs/{run_id}/workflow/clear")
        assert response.status_code == 409
        assert _get_or_create_run(run_id)["workflow_id"] == "old"
        _commit_run_state(run_id, {**_get_or_create_run(run_id), "status": "passed"})
        response = client.post(f"/api/runs/{run_id}/workflow/clear")
        assert response.status_code == 200
        assert response.json()["state"]["workflow_id"] == ""


def test_approval_receipt_updates_by_id_without_duplicate_projection():
    from src.workflow_projection import merge_workflow_messages

    existing = [{"id": "question", "questionCard": {"status": "pending"}}]
    updated = [{"id": "question", "questionCard": {"status": "answered"}}]
    assert merge_workflow_messages(existing, updated) == updated


def test_development_templates_do_not_read_last_build_assets():
    from src.workflow_validator import workflows_dir, load_and_validate_workflow

    assert workflows_dir().name == "workflows"
    for workflow_id in ("video-production", "weather-to-vision"):
        workflow = load_and_validate_workflow(workflow_id)
        assert all(node["data"]["agent"] == "clutch-agent" for node in workflow["nodes"]
                   if node["type"] == "agent_task")


def test_file_picker_does_not_switch_roots_when_a_bound_folder_disappears(tmp_path):
    from fastapi.testclient import TestClient
    from src.main import app
    from src.run_history import upsert_session
    from src.workspace import add_workspace, activate_workspace

    bound = tmp_path / "bound"
    bound.mkdir()
    other = tmp_path / "other"
    other.mkdir()
    (other / "private.md").write_text("not this session")
    original = add_workspace(str(bound))
    active = add_workspace(str(other))
    activate_workspace(active["id"])
    upsert_session({"run_id": "missing-bound-folder", "workspace_id": original["id"], "open": True})
    bound.rmdir()
    response = TestClient(app).get("/api/workspace/search", params={"run_id": "missing-bound-folder"})
    assert response.status_code >= 400
    assert "private.md" not in response.text
