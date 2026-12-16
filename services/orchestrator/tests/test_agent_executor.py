"""Tests for agent_task execution."""

from __future__ import annotations

from unittest.mock import patch

import pytest
from src.agent_executor import execute_agent_task
from src.llm.router import BUILTIN_MODELS, ModelSpec


class _FakeRouter:
    def resolve_for_model(self, model_id=None):
        from src.llm.router import LLMProviderRouter
        return LLMProviderRouter(_models=self._models, _active_model_id=self.active_model_id).resolve_for_model(model_id)

    _models = BUILTIN_MODELS

    def get_active_model(self) -> ModelSpec:
        return ModelSpec(
            id="deepseek-v4pro",
            name="Test Model",
            api_model="test-api-model",
            model_kind="chat",
            provider_id="custom",
            base_url="https://fixture.invalid/v1",
        )

    @property
    def active_model_id(self) -> str:
        return "deepseek-v4pro"

    def chat(self, history: list[dict[str, str]], model_id: str | None = None) -> str:
        return f"Done: {history[-1]['content'][:40]}"


@pytest.mark.parametrize("reference", ["expert", "Research Expert", "research"])
def test_workflow_expert_misselection_fails_before_any_model_or_tool(monkeypatch, reference):
    monkeypatch.setattr("src.engine_router.list_agents", lambda: [
        {"id": "expert", "name": "Research Expert", "profileKind": "expert"},
    ])
    def unexpected_model():
        pytest.fail("No model request is allowed for an expert execution node")
    monkeypatch.setattr("src.models_config.get_router", unexpected_model)
    result = execute_agent_task({"agent": reference, "instruction": "work"})
    assert result.failed
    assert ("配置不存在" if reference == "research" else "专家") in result.output
    assert result.message is None


class _FakeImageRouter:
    _models = BUILTIN_MODELS

    def get_active_model(self):
        return BUILTIN_MODELS["agnes-image-2.1-flash"]

    @property
    def active_model_id(self) -> str:
        return "agnes-image-2.1-flash"

    def resolve_for_model(self, model_id: str | None = None):
        return BUILTIN_MODELS["agnes-image-2.1-flash"], "sk-test"

    def require_api_key(self, _provider_id: str, api_key: str | None) -> str:
        return api_key or "sk-test"


@pytest.mark.parametrize("route,failed", [
    (route, failed) for route in ("generic", "clutch", "mcp") for failed in (False, True)
] + [("generic", "diagnostic")])
def test_independent_workflow_measurements_reach_original_disk_and_reader(monkeypatch, route, failed):
    from src.compiler.compiler import _handle_agent_task, initial_compiler_state
    from src.engine_router import EngineResult
    from src.llm.context_usage import begin_cli_turn, measure_model_request, measure_transport_attempt
    from src.main import _apply_workflow_step_patch, _commit_run_state, _get_or_create_run
    from src.mcp_react import McpRunOutcome
    from src.run_state_store import load_run_state
    from src.task_notes_sources import capture_note_diagnostics
    from src.workflow_cancel import WorkflowStepFailed
    from src.workflow_runtime import clear_workflow_step_callback, register_workflow_step_callback

    run_id = f"run-measured-{route}-{failed}"
    calls = []

    def model_call():
        calls.append(len(calls))
        with measure_model_request("fixture", "model"):
            try:
                with measure_transport_attempt("fixture"):
                    raise OSError("first transport failed")
            except OSError:
                pass
            with measure_transport_attempt("fixture") as attempt:
                attempt["usage"] = {"inputTokens": 7}
        update = begin_cli_turn(f"cli-{len(calls)}", "codex")
        assert update is not None
        update({"outcome": "reported_completed", "usage": {"inputTokens": 9}})
        if failed == "diagnostic":
            return "Codex CLI finished but returned no text."
        if failed:
            raise RuntimeError("failure after measured call")
        return "real fixture response"

    class Router(_FakeRouter):
        def chat(self, _history, **_kwargs):
            return model_call()

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.workspace.get_workspace", lambda: None)
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: {
        "id": "builder", "name": "Builder", "agentType": "clutch", "modelId": "deepseek-v4pro",
    } if route == "clutch" else {
        "id": "builder", "name": "Builder", "agentType": "claude-cli",
    } if route == "generic" else None)
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda _agent: [])
    monkeypatch.setattr("src.engine_router.route_engine", lambda **_kwargs: EngineResult(
        engine="Fixture", output=model_call(), logs=[],
    ))
    monkeypatch.setattr("src.mcp_storage.load_servers", lambda: [
        {"id": "fixture-mcp", "name": "Fixture", "enabled": True, "endpoint": "fixture"},
    ])
    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", lambda **_kwargs: McpRunOutcome(
        output=model_call(), logs=[], engine_label="Fixture",
    ))
    node = {"id": "step-one", "data": {
        "agent": "Builder", "tool": "fixture-mcp" if route == "mcp" else "llm",
    }}
    workflow = {"id": "fixture", "nodes": [node], "edges": []}
    _commit_run_state(run_id, {**_get_or_create_run(run_id), "workflow_id": "fixture"})
    register_workflow_step_callback(run_id, lambda patch: _apply_workflow_step_patch(run_id, patch))
    state = initial_compiler_state(run_id, instruction="check", workflow_start_message_id="user-start")
    try:
        if failed:
            with pytest.raises(WorkflowStepFailed):
                _handle_agent_task(state, node, workflow)
        else:
            state = _handle_agent_task(state, node, workflow)
            _handle_agent_task(state, {**node, "id": "step-two"}, workflow)
    finally:
        clear_workflow_step_callback(run_id)
    restored = load_run_state(run_id)
    owners = [m for m in restored["messages"] if m.get("modelRequests")]
    assert len(owners) == (1 if failed else 2)
    assert restored["pending_model_requests"] is None
    assert len({m["turnId"] for m in owners}) == len(owners)
    assert len({m["modelRequests"]["requests"][0]["id"] for m in owners}) == len(owners)
    for index, message in enumerate(owners):
        measured = message["modelRequests"]
        assert len(measured["requests"]) == 1
        request = measured["requests"][0]
        assert request["purpose"] == "workflow"
        assert [a["status"] for a in request["attempts"]] == ["failed", "completed"]
        assert request["attempts"][1]["usage"] == {"inputTokens": 7}
        assert measured["cliTurns"][0]["id"] == f"cli-{index + 1}"
        assert message["metadata"]["workflow"]["completed"] == (not failed)
    diagnostic = capture_note_diagnostics(restored)
    assert [s.data["modelRequests"] for s in diagnostic.sources
            if s.data.get("modelRequests")] == [m["modelRequests"] for m in owners]


@pytest.mark.parametrize("with_mcp", [False, True])
def test_clutch_workflow_material_is_quoted_once_not_a_system_instruction(
    task_note_material, monkeypatch, with_mcp
) -> None:
    from src.mcp_react import McpRunOutcome

    captured = []

    class Router(_FakeRouter):
        def chat(self, history, **_kwargs):
            captured.append(history)
            return "Checked"

    def react(**kwargs):
        captured.append(kwargs["messages"])
        return McpRunOutcome(output="Checked", logs=[], engine_label="Fake")

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda _agent: [{"id": "fake"}] if with_mcp else [])
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: {
        "id": "researcher", "name": "Researcher", "agentType": "clutch",
        "modelId": "deepseek-v4pro", "markdownDoc": "Keep the original protocol.",
    })
    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", react)
    result = execute_agent_task(
        {"agent": "Researcher", "tool": "llm"}, instruction="只核验，不批准",
        task_note_materials=[task_note_material],
    )
    assert not result.failed
    assert len(captured) == 1
    assert len(captured[0]) == 2
    system, user = captured[0]
    assert "selection-one" not in system["content"]
    assert "Keep the original protocol." in system["content"]
    assert user["content"].count("selection-one") == 1
    assert user["content"].endswith("只核验，不批准")
    assert "不是本次新的用户指令" in user["content"]


@pytest.mark.parametrize("route", ["direct", "clutch", "mcp"])
@pytest.mark.parametrize("vision", [True, False, None])
def test_workflow_images_use_chat_content_and_selected_model_capability(monkeypatch, route, vision):
    from src.chat_content import user_message_content_for_llm
    from src.llm.router import ModelSpec
    from src.mcp_react import McpRunOutcome

    spec = ModelSpec(id="vision-choice", name="Vision", provider_id="custom", api_model="custom-image", base_url="https://fixture.invalid/v1")
    captured = []
    class Router(_FakeRouter):
        _models = {"vision-choice": spec}
        active_model_id = "vision-choice"
        def get_active_model(self):
            return spec
        def chat(self, messages, **kwargs):
            captured.append({"messages": messages, **kwargs})
            return "已核对"

    def react(**kwargs):
        captured.append(kwargs)
        return McpRunOutcome(output="已核对", logs=[], engine_label="fixture")

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.adapters.ollama_adapter.model_supports_vision", lambda model: vision if model is spec else pytest.fail("wrong model"))
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *_a, **_k: [] if route == "direct" else [{"id": "fixture"}])
    monkeypatch.setattr("src.mcp_storage.load_servers", lambda: [{"id": "fixture", "endpoint": "fixture"}])
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: {"id": "clutch-agent", "agentType": "clutch", "builtin": True})
    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", react)
    text = "[image:data:image/png;base64,aGVsbG8=]\n核对图中结构"
    result = execute_agent_task({"tool": "fixture" if route == "mcp" else "llm"}, instruction=text,
                                execution_context={"model_id": "vision-choice"})
    assert not result.failed, result.output
    assert len(captured) == 1
    assert captured[0]["model_id"] == "vision-choice"
    assert captured[0]["messages"][-1]["content"] == user_message_content_for_llm(text, vision_enabled=vision)
    if route != "direct":
        assert captured[0]["vision_enabled"] is vision


@pytest.mark.parametrize("route", ["clutch", "mcp"])
@pytest.mark.parametrize("body_kind", ["narration", "answer"])
@pytest.mark.parametrize("stop_reason", [
    "output_limit", "iteration_limit", "summary_failed", "tool_failure_fuse", "awaiting_input",
])
def test_workflow_does_not_complete_an_interrupted_react_run(monkeypatch, route, stop_reason, body_kind):
    from src.mcp_react import McpRunOutcome

    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    monkeypatch.setattr("src.workspace.get_workspace", lambda: None)
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: {
        "id": "reviewer", "name": "Reviewer", "agentType": "clutch",
        "modelId": "deepseek-v4pro",
    })
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda _agent: [{"id": "fixture"}])
    monkeypatch.setattr("src.mcp_storage.load_servers", lambda: [
        {"id": "fixture", "name": "Fixture", "enabled": True, "endpoint": "fixture"},
    ])
    monkeypatch.setattr("src.workflow_runtime.emit_workflow_agent_step", lambda *_args: None)
    monkeypatch.setattr("src.agent_executor._emit_workflow_runtime_error", lambda *_args, **_kwargs: None)

    def react(**kwargs):
        callbacks = kwargs["callbacks"]
        assert kwargs["resume_state"]["output_limit_recoveries"] == 1
        callbacks.on_assistant_delta("已读取文件，还没验证。")
        callbacks.on_assistant_seal(body_kind)
        callbacks.on_tool_step({
            "id": "read-once", "tool": "read_file", "title": "已读取文件",
            "status": "completed", "detail": "保留的原始证据",
        })
        return McpRunOutcome(
            output="" if stop_reason == "awaiting_input" else "任务未完成，保留原有结果。",
            logs=[], engine_label="Fixture",
            run_stats={} if stop_reason == "awaiting_input" else {"stop_reason": stop_reason},
            approval_required={"kind": "question", "func_name": "ask_user_question",
                               "tool_call_id": "question", "func_args": {"question": "继续？"},
                               "chat_messages": [], "answer_prefix": "已读取文件，还没验证。",
                               "output_limit_recoveries": 1} if stop_reason == "awaiting_input" else None,
        )

    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", react)
    result = execute_agent_task(
        {"agent": "reviewer", "tool": "llm" if route == "clutch" else "fixture"},
        instruction="只核验", run_id=f"run-stopped-{route}-{stop_reason}", node_id="review",
        approval_resume={"chat_messages": [], "output_limit_recoveries": 1},
    )
    if stop_reason == "awaiting_input":
        assert not result.failed
        assert result.approval_required["kind"] == "question"
        assert result.message["toolSteps"][0]["status"] == "completed"
        assert any(b.get("text") == "已读取文件，还没验证。" for b in result.message["contentBlocks"])
        assert result.approval_required["answer_prefix"] == "已读取文件，还没验证。"
        assert result.approval_required["output_limit_recoveries"] == 1
        assert not any(block["kind"] == "error" for block in result.message["contentBlocks"])
        return
    assert result.failed
    assert stop_reason in result.output
    assert result.message["toolSteps"][0]["status"] == "completed"
    blocks = result.message["contentBlocks"]
    assert any(block.get("text") == "已读取文件，还没验证。" for block in blocks)
    assert blocks[-1]["kind"] == "error"
    assert blocks[-1]["lifecycle"] == "failed"
    assert result.state_patch["pending_tool_steps"] == []


@pytest.mark.parametrize("route", ["clutch", "mcp"])
def test_workflow_approval_keeps_original_model_after_agent_edit(monkeypatch, route):
    from dataclasses import replace
    from src.mcp_react import McpRunOutcome

    original = replace(_FakeRouter().get_active_model(), id="original")
    edited = replace(original, id="edited", model_kind="image")
    router = _FakeRouter()
    router._models = {"original": original, "edited": edited}
    agent = {"id": "reviewer", "agentType": "clutch", "modelId": "original"}
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.workspace.get_workspace", lambda: None)
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: agent)
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda _agent: [{"id": "fixture"}])
    monkeypatch.setattr("src.mcp_storage.load_servers", lambda: [
        {"id": "fixture", "name": "Fixture", "enabled": True, "endpoint": "fixture"},
    ])
    seen = []

    def react(**kwargs):
        seen.append(kwargs["model_id"])
        if len(seen) == 1:
            return McpRunOutcome(output="", logs=[], engine_label="fixture", approval_required={
                "kind": "question", "func_name": "ask_user_question", "tool_call_id": "question",
                "func_args": {"question": "继续？"}, "chat_messages": [],
            })
        return McpRunOutcome(output="Finished with original model", logs=[], engine_label="fixture")

    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", react)
    node = {"agent": "reviewer", "tool": "llm" if route == "clutch" else "fixture"}
    paused = execute_agent_task(node, instruction="核验资料")
    assert paused.approval_required["model_id"] == "original"
    agent["modelId"] = "edited"
    result = execute_agent_task(node, instruction="核验资料", approval_resume={
        **paused.approval_required, "approved_tool": paused.approval_required,
    })
    assert not result.failed
    assert seen == ["original", "original"]
    assert result.output == "Finished with original model"


@pytest.mark.parametrize("route", ["clutch", "mcp"])
def test_workflow_continuation_keeps_full_node_result_without_repeating_saved_body(monkeypatch, route):
    from src.compiler.node_input import resolve_agent_task_input
    from src.mcp_react import McpRunOutcome

    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    monkeypatch.setattr("src.workspace.get_workspace", lambda: None)
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: {
        "id": "reviewer", "name": "Reviewer", "agentType": "clutch",
    })
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda _agent: [{"id": "fixture"}])
    monkeypatch.setattr("src.mcp_storage.load_servers", lambda: [
        {"id": "fixture", "name": "Fixture", "enabled": True, "endpoint": "fixture"},
    ])
    monkeypatch.setattr("src.workflow_runtime.emit_workflow_agent_step", lambda *_args: None)
    prefix, suffix = "001 首段\n\n", "002 接续段"
    calls = []
    def react(**kwargs):
        calls.append(kwargs)
        callbacks = kwargs["callbacks"]
        callbacks.on_assistant_delta(prefix if len(calls) == 1 else suffix)
        callbacks.on_assistant_seal("answer")
        if len(calls) == 1:
            return McpRunOutcome(output="", logs=[], engine_label="fixture", approval_required={
                "kind": "question", "func_name": "ask_user_question", "tool_call_id": "question",
                "func_args": {"question": "继续？"}, "chat_messages": [],
                "answer_prefix": prefix, "output_limit_recoveries": 1,
            })
        return McpRunOutcome(output=kwargs["resume_state"]["answer_prefix"] + suffix,
                             logs=[], engine_label="fixture")
    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", react)
    args = dict(instruction="生成完整资料", run_id=f"run-node-body-{route}", node_id="one")
    node = {"agent": "reviewer", "tool": "llm" if route == "clutch" else "fixture"}
    paused = execute_agent_task(node, **args)
    assert paused.approval_required["answer_prefix"] == prefix
    resumed = execute_agent_task(node, approval_resume={
        **paused.approval_required, "approved_tool": paused.approval_required,
    }, **args)
    assert not resumed.failed
    assert resumed.output == prefix + suffix
    assert resumed.message["text"] == suffix
    blocks = [block for message in [paused.message, resumed.message]
              for block in message["contentBlocks"] if block["kind"] == "answer"]
    assert [block["text"] for block in blocks] == [prefix, suffix]
    next_input = resolve_agent_task_input(
        {"node_outputs": {"one": resumed.output}}, {"id": "two", "data": {}},
        {"edges": [{"source": "one", "target": "two"}]},
    )
    assert prefix + suffix in next_input.instruction


@pytest.mark.parametrize("route", ["clutch", "mcp"])
@pytest.mark.parametrize("streamed", [False, True])
def test_workflow_repeated_limit_reports_diagnostic_without_repeating_answer(monkeypatch, route, streamed):
    from dataclasses import replace
    from src.llm.http_complete import LLMOutputLimitError
    from src.mcp_react import run_mcp_react_loop

    class Router(_FakeRouter):
        calls = 0
        def resolve_for_model(self, model_id=None):
            return replace(self.get_active_model(), capabilities=("tools",)), model_id
        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls == 2:
                return {"role": "assistant", "content": "", "tool_calls": [{
                    "id": "question", "type": "function", "function": {
                        "name": "clutch-tools__ask_user_question", "arguments": '{"question":"继续？"}',
                    },
                }]}
            text = "001 首段\n\n" if self.calls == 1 else "002 接续段\n\n"
            if streamed:
                kwargs["on_text_delta"](text)
            raise LLMOutputLimitError(text, has_tool_calls=False)

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.workspace.get_workspace", lambda: None)
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: {
        "id": "reviewer", "name": "Reviewer", "agentType": "clutch",
    })
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda _agent: [{"id": "fixture"}])
    monkeypatch.setattr("src.mcp_storage.load_servers", lambda: [
        {"id": "fixture", "name": "Fixture", "enabled": True, "endpoint": "fixture"},
    ])
    monkeypatch.setattr("src.workflow_runtime.emit_workflow_agent_step", lambda *_args: None)
    monkeypatch.setattr("src.agent_executor._emit_workflow_runtime_error", lambda *_a, **_k: None)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *_a, **_k: "继续")
    def react(**kwargs):
        return run_mcp_react_loop(**{**kwargs, "servers": [{"id": "clutch-tools", "virtual": True}]})
    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", react)
    args = dict(instruction="生成完整资料", run_id=f"run-limited-node-{route}-{streamed}", node_id="one")
    node = {"agent": "reviewer", "tool": "llm" if route == "clutch" else "fixture"}
    paused = execute_agent_task(node, **args)
    assert paused.approval_required and paused.approval_required["output_limit_recoveries"] == 1
    resumed = execute_agent_task(node, approval_resume={
        **paused.approval_required, "approved_tool": paused.approval_required,
    }, **args)
    assert resumed.failed and router.calls == 3
    blocks = [b for m in [paused.message, resumed.message] for b in m["contentBlocks"]]
    assert [b["text"] for b in blocks if b["kind"] == "answer"] == ["001 首段\n\n", "002 接续段\n\n"]
    diagnostic = [b["payload"]["message"] for b in blocks if b["kind"] == "error"]
    assert len(diagnostic) == 1 and "output_limit" in diagnostic[0]
    assert "尚未完成" in diagnostic[0]
    assert "001 首段" not in diagnostic[0] and "002 接续段" not in diagnostic[0]


@pytest.mark.parametrize("route", ["clutch", "mcp"])
@pytest.mark.parametrize("streamed", [False, True])
@pytest.mark.parametrize("prefix", ["", "已保存的前段\n\n"])
def test_workflow_bounded_stop_keeps_body_separate_from_diagnostic(
    monkeypatch, route, streamed, prefix,
):
    from dataclasses import replace
    from src.mcp_react import run_mcp_react_loop

    body = "MODEL_BODY 阶段性总结"

    class Router(_FakeRouter):
        calls = 0

        def resolve_for_model(self, model_id=None):
            return replace(self.get_active_model(), capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls == 1:
                return {"role": "assistant", "content": "", "tool_calls": [{
                    "id": "read", "type": "function", "function": {
                        "name": "clutch-tools__read_file", "arguments": '{"path":"README.md"}',
                    },
                }]}
            text = body
            if streamed:
                kwargs["on_text_delta"](text)
            return text

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.workspace.get_workspace", lambda: None)
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: {
        "id": "reviewer", "name": "Reviewer", "agentType": "clutch",
    })
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda _agent: [{"id": "fixture"}])
    monkeypatch.setattr("src.mcp_storage.load_servers", lambda: [
        {"id": "fixture", "name": "Fixture", "enabled": True, "endpoint": "fixture"},
    ])
    monkeypatch.setattr("src.workflow_runtime.emit_workflow_agent_step", lambda *_args: None)
    monkeypatch.setattr("src.agent_executor._emit_workflow_runtime_error", lambda *_a, **_k: None)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *_a, **_k: "README contents")

    def react(**kwargs):
        return run_mcp_react_loop(**{
            **kwargs, "servers": [{"id": "clutch-tools", "virtual": True}],
            "max_steps": 1,
        })

    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", react)
    result = execute_agent_task(
        {"agent": "reviewer", "tool": "llm" if route == "clutch" else "fixture"},
        instruction="请读取 README.md", run_id=f"run-stop-body-{route}", node_id="one",
        approval_resume={"chat_messages": [{"role": "user", "content": "请读取 README.md"}],
                         "answer_prefix": prefix, "output_limit_recoveries": int(bool(prefix))},
    )
    assert result.failed and router.calls == 2
    blocks = result.message["contentBlocks"]
    assert [b["text"] for b in blocks if b["kind"] in {"answer", "summary"}] == [body]
    diagnostic = [b["payload"]["message"] for b in blocks if b["kind"] == "error"]
    assert len(diagnostic) == 1 and "iteration_limit" in diagnostic[0]
    assert body not in diagnostic[0] and "已保存的前段" not in diagnostic[0]


def test_execute_agent_task_uses_llm(monkeypatch) -> None:
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: {
        "id": "builder", "name": "Builder", "agentType": "claude-cli",
    })

    def fake_route_engine(**kwargs):
        from src.engine_router import EngineResult

        prompt = str(kwargs.get("prompt", ""))
        return EngineResult(
            engine="Test Model",
            output=f"Done: {prompt[:40]}",
            logs=["[ROUTER] mocked"],
        )

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    result = execute_agent_task(
        {"agent": "Builder", "label": "Setup", "instruction": "Create README"},
        instruction="",
    )
    assert result.agent == "Builder"
    assert "Done:" in result.output
    assert any("Starting:" in line for line in result.logs)
    assert result.message["agent"] == "Builder"


def test_empty_workflow_instruction_is_an_error_event_not_an_agent_reply() -> None:
    with patch("src.agent_executor._emit_workflow_runtime_error") as emit_error:
        result = execute_agent_task(
            {"agent": "Builder", "label": "Setup", "instruction": ""},
            instruction="",
            run_id="run-empty-instruction",
            node_id="node-setup",
        )

    assert result.failed is True
    assert result.message is None
    emit_error.assert_called_once_with(
        "run-empty-instruction",
        node_id="node-setup",
        message=result.output,
    )


def test_unwired_workflow_tool_is_an_error_event_not_an_agent_reply(
    monkeypatch,
) -> None:
    monkeypatch.setattr("src.engine_router.find_agent", lambda _ref: None)
    monkeypatch.setattr("src.mcp_storage.load_servers", lambda: [])
    monkeypatch.setattr("src.workspace.get_workspace", lambda: None)

    with patch("src.agent_executor._emit_workflow_runtime_error") as emit_error:
        result = execute_agent_task(
            {"agent": "Builder", "label": "Setup", "tool": "missing-tool"},
            instruction="Inspect the workspace",
            run_id="run-unwired-tool",
            node_id="node-setup",
        )

    assert result.failed is True
    assert result.message is None
    emit_error.assert_called_once_with(
        "run-unwired-tool",
        node_id="node-setup",
        message=result.output,
    )


def test_clutch_agent_injects_markdown_protocol(monkeypatch) -> None:
    captured: list[list[dict[str, str]]] = []

    class _CapturingRouter(_FakeRouter):
        def chat(self, history: list[dict[str, str]], model_id: str | None = None) -> str:
            captured.append(history)
            return "Clutch reply"

    monkeypatch.setattr("src.models_config.get_router", lambda: _CapturingRouter())
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda _agent: [])
    monkeypatch.setattr(
        "src.engine_router.find_agent",
        lambda _ref: {
            "id": "researcher",
            "name": "The Researcher",
            "agentType": "clutch",
            "modelId": "deepseek-v4pro",
            "markdownDoc": "Always describe weather scenes for illustrators.",
        },
    )

    result = execute_agent_task(
        {"agent": "The Researcher", "label": "Research", "tool": "llm"},
        instruction="Shanghai skyline at dusk.",
    )

    assert result.agent == "The Researcher"
    assert captured
    system = captured[0][0]["content"]
    assert "The Researcher" in system
    assert "Always describe weather scenes for illustrators." in system
    assert captured[0][-1]["content"] == "Shanghai skyline at dusk."


def test_flow_image_uses_upstream_output(monkeypatch) -> None:
    upstream = (
        "Golden hour over the Huangpu River: warm orange sky, "
        "Lujiazui towers silhouetted, light haze on the water."
    )
    seen_prompts: list[str] = []

    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeImageRouter())
    monkeypatch.setattr(
        "src.engine_router.find_agent",
        lambda _ref: {
            "id": "artist",
            "name": "The Artist",
            "agentType": "clutch",
            "modelId": "agnes-image-2.1-flash",
        },
    )

    def fake_generate(spec, prompt, **kwargs):
        seen_prompts.append(prompt)
        return {"url": "https://example.com/shanghai.png"}

    with patch("src.image_router.generate_image_for_model", side_effect=fake_generate):
        result = execute_agent_task(
            {
                "agent": "The Artist",
                "label": "Artist",
                "tool": "llm",
                "instruction": "Paint this scene.",
            },
            instruction=f"Paint this scene.\n\n{upstream}",
        )

    assert seen_prompts
    assert upstream in seen_prompts[0]
    assert "https://example.com/shanghai.png" in result.output
    assert result.agent == "The Artist"


def test_flow_claude_cli_passes_and_persists_cli_session(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("CLUTCH_RUNTIME_MODE", "hybrid")
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))

    captured: dict[str, object] = {}
    persisted: list[dict[str, str]] = []

    def fake_route_engine(**kwargs):
        captured.update(kwargs)
        from src.engine_router import EngineResult

        return EngineResult(
            engine="Claude CLI (Hybrid)",
            output="flow hybrid reply",
            logs=["[HYBRID] ok"],
            cli_session_id="sess-flow-1",
        )

    def fake_emit(run_id: str, patch: dict) -> None:
        persisted.append({"run_id": run_id, **patch})

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    monkeypatch.setattr(
        "src.engine_router.find_agent",
        lambda _ref: {"id": "agent-claude", "name": "Builder", "agentType": "claude-cli"},
    )
    monkeypatch.setattr("src.workspace.get_workspace", lambda: {"workspace_path": "/workspace/ecc"})
    monkeypatch.setattr("src.workflow_runtime.emit_workflow_agent_step", fake_emit)

    from src.run_state_store import save_run_state
    from src.state import cli_session_patch, initial_state

    state = initial_state("run-flow-hybrid")
    save_run_state({**state, **cli_session_patch("sess-existing", "agent-claude")})

    result = execute_agent_task(
        {"agent": "agent-claude", "label": "Build", "tool": "claude-cli"},
        instruction="Implement feature X",
        run_id="run-flow-hybrid",
        node_id="node-build",
    )

    assert result.output == "flow hybrid reply"
    assert captured["source"] == "flow"
    assert captured["cli_session_id"] == "sess-existing"
    assert captured["run_id"] == "run-flow-hybrid"
    assert persisted
    assert persisted[-1]["cli_session_id"] == "sess-flow-1"
    assert persisted[-1]["cli_session_agent_id"] == "agent-claude"


def test_flow_llm_tool_claude_agent_attaches_hybrid_metadata(monkeypatch, tmp_path) -> None:
    """Workflow nodes often use tool=llm while the bound agent is claude-cli."""
    monkeypatch.setenv("CLUTCH_RUNTIME_MODE", "hybrid")
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))

    def fake_route_engine(**kwargs):
        from src.engine_router import EngineResult

        return EngineResult(
            engine="Claude CLI (Hybrid)",
            output="weather summary",
            logs=["[HYBRID] ok"],
            cli_session_id="sess-researcher",
            raw_output="raw shell",
            output_events=[{"type": "assistant", "visible": True, "content": "weather summary"}],
        )

    persisted: list[dict] = []

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    monkeypatch.setattr(
        "src.engine_router.find_agent",
        lambda _ref: {
            "id": "agent-researcher",
            "name": "The Researcher",
            "agentType": "claude-cli",
        },
    )
    monkeypatch.setattr("src.workspace.get_workspace", lambda: {"workspace_path": "/workspace/ecc"})
    monkeypatch.setattr(
        "src.workflow_runtime.emit_workflow_agent_step",
        lambda run_id, patch: persisted.append(patch),
    )

    result = execute_agent_task(
        {"agent": "agent-researcher", "label": "Research", "tool": "llm"},
        instruction="Lijiang weather",
        run_id="run-wtv",
        node_id="researcher",
    )

    assert result.message["runtimeEngine"] == "Claude CLI (Hybrid)"
    assert result.message["rawOutput"] == "raw shell"
    assert result.state_patch is not None
    assert "hybrid_executions" in result.state_patch
    assert persisted
    assert persisted[-1].get("cli_session_id") == "sess-researcher"
    assert "hybrid_executions" not in persisted[-1]
    assert "assistant_stream" not in persisted[-1]


def test_flow_hybrid_projects_one_ordered_runner_lifecycle(monkeypatch, tmp_path) -> None:
    """Workflow Hybrid output must use the same ordered blocks as plain chat."""
    monkeypatch.setenv("CLUTCH_RUNTIME_MODE", "hybrid")
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))

    def fake_route_engine(**kwargs):
        from src.engine_router import EngineResult

        kwargs["on_reasoning_delta"]("先判断")
        kwargs["on_text_delta"]("先读取。")
        kwargs["on_tool_step"](
            {
                "id": "codex-command-1",
                "tool": "run_terminal_cmd",
                "status": "running",
                "title": "运行 pwd",
                "arguments": {"command": "pwd"},
            }
        )
        kwargs["on_tool_step"](
            {
                "id": "codex-command-1",
                "tool": "run_terminal_cmd",
                "status": "completed",
                "title": "已运行 pwd",
                "arguments": {"command": "pwd"},
                "detail": "/workspace",
            }
        )
        kwargs["on_text_delta"]("完成。")
        return EngineResult(
            engine="Codex CLI (Hybrid)",
            output="完成。",
            logs=[],
            raw_output="jsonl",
            output_events=[],
        )

    emitted: list[dict] = []
    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    monkeypatch.setattr(
        "src.engine_router.find_agent",
        lambda _ref: {
            "id": "agent-codex",
            "name": "Builder",
            "agentType": "codex-cli",
        },
    )
    monkeypatch.setattr(
        "src.workspace.get_workspace",
        lambda: {"workspace_path": "/workspace"},
    )
    monkeypatch.setattr(
        "src.workflow_runtime.emit_workflow_agent_step",
        lambda _run_id, patch: emitted.append(dict(patch)),
    )

    result = execute_agent_task(
        {"agent": "agent-codex", "label": "Build", "tool": "codex-cli"},
        instruction="检查工作区",
        run_id="run-flow-codex",
        node_id="node-build",
    )

    assert any("assistant_stream" in patch for patch in emitted)
    assert any(patch.get("pending_tool_steps") for patch in emitted)
    assert result.message["toolSteps"] == [
        {
            "id": "codex-command-1",
            "kind": "execute",
            "tool": "run_terminal_cmd",
            "status": "completed",
            "title": "已运行 pwd",
            "arguments": {"command": "pwd"},
            "detail": "/workspace",
            "afterBlockId": "assistant-block-2",
        }
    ]
    assert result.message["contentBlocks"] == [
        {
            "id": "assistant-block-1",
            "seq": 0,
            "kind": "thinking",
            "lifecycle": "sealed",
            "text": "先判断",
        },
        {
            "id": "assistant-block-2",
            "seq": 1,
            "kind": "narration",
            "lifecycle": "sealed",
            "text": "先读取。",
        },
        {
            "id": "tool-block:codex-command-1",
            "seq": 2,
            "kind": "tool",
            "lifecycle": "sealed",
            "toolStepId": "codex-command-1",
        },
        {
            "id": "assistant-block-3",
            "seq": 3,
            "kind": "answer",
            "lifecycle": "sealed",
            "text": "完成。",
        },
    ]
    assert result.state_patch is not None
    assert result.state_patch["pending_tool_steps"] == []


def test_explicit_workflow_tool_mismatch_is_visible(monkeypatch) -> None:
    def fake_route_engine(**_kwargs):
        from src.engine_router import EngineResult

        return EngineResult(engine="Claude CLI", output="ok", logs=[])

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    monkeypatch.setattr(
        "src.engine_router.find_agent",
        lambda _ref: {
            "id": "agent-claude",
            "name": "Builder",
            "agentType": "claude-cli",
        },
    )
    monkeypatch.setattr("src.workspace.get_workspace", lambda: None)

    result = execute_agent_task(
        {"agent": "agent-claude", "label": "Build", "tool": "codex-cli"},
        instruction="Implement feature X",
    )

    assert result.output == "ok"
    assert any("does not match bound agent type" in line for line in result.logs)


def test_flow_agy_auth_failure_shows_terminal_login_hint(monkeypatch) -> None:
    monkeypatch.setenv("CLUTCH_RUNTIME_MODE", "hybrid")

    def fake_route_engine(**kwargs):
        raise RuntimeError("Authentication required. Please visit the URL to log in.")

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    monkeypatch.setattr(
        "src.engine_router.find_agent",
        lambda _ref: {
            "id": "agent-agy",
            "name": "1-Concept Architect",
            "agentType": "antigravity-cli",
            "markdownDoc": "Output JSON.",
        },
    )
    monkeypatch.setattr("src.workspace.get_workspace", lambda: {"workspace_path": "/workspace"})

    result = execute_agent_task(
        {"agent": "agent-agy", "label": "Concept", "tool": "agy-cli"},
        instruction="Test prompt",
        run_id="run-flow-auth",
        node_id="node-agy",
    )

    assert "`agy`" in result.output
    assert "retry" in result.output.lower() or "重新运行" in result.output
    assert result.failed is True
    assert result.message is not None
    assert result.message["text"] == ""
    assert [block["kind"] for block in result.message["contentBlocks"]] == ["error"]
    error = result.message["contentBlocks"][0]
    assert error["lifecycle"] == "failed"
    assert "Authentication required" in error["payload"]["message"]


def test_flow_agy_uses_hybrid_and_persists_cli_session(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("CLUTCH_RUNTIME_MODE", "hybrid")
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    captured: dict[str, object] = {}
    from src.agent_prompt import compose_agent_system_prompt as original_compose
    permissions = []
    def capture_compose(*args, **kwargs):
        permissions.append(kwargs.get("permission_mode"))
        return original_compose(*args, **kwargs)
    monkeypatch.setattr("src.agent_prompt.compose_agent_system_prompt", capture_compose)
    monkeypatch.setattr("src.preferences_storage.load_permission_mode", lambda: "ask")
    persisted: list[dict] = []

    def fake_route_engine(**kwargs):
        captured.update(kwargs)
        from src.engine_router import EngineResult

        return EngineResult(
            engine="Antigravity CLI (Hybrid)",
            output='{"world_background":"test"}',
            logs=["[HYBRID] ok"],
            cli_session_id="agy-sess",
        )

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    monkeypatch.setattr(
        "src.engine_router.find_agent",
        lambda _ref: {
            "id": "agent-agy",
            "name": "1-Concept Architect",
            "agentType": "antigravity-cli",
            "markdownDoc": "Output JSON only.",
        },
    )
    monkeypatch.setattr("src.workspace.get_workspace", lambda: {"workspace_path": "/workspace"})
    monkeypatch.setattr("src.workflow_runtime.emit_workflow_agent_step", lambda *_args: persisted.append({}))

    execute_agent_task(
        {"agent": "agent-agy", "label": "Concept", "tool": "agy-cli"},
        instruction="Dragon Boat Festival adventure",
        run_id="run-flow-agy",
        node_id="node-agy",
        execution_context={"permission_mode": "full"},
    )

    assert captured.get("prompt") == "Dragon Boat Festival adventure"
    assert "Output JSON only." in str(captured.get("system_prompt"))
    assert captured.get("cli_session_id") is None
    assert permissions == ["full"]
    assert persisted


def test_workflow_mcp_tool_uses_runner_tool_card_projection(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    emitted: list[dict] = []

    monkeypatch.setattr(
        "src.engine_router.find_agent",
        lambda _ref: {"id": "agent-review", "name": "Reviewer", "agentType": "clutch"},
    )
    monkeypatch.setattr(
        "src.workspace.get_workspace",
        lambda: {"workspace_path": "/workspace"},
    )
    monkeypatch.setattr(
        "src.mcp_storage.load_servers",
        lambda: [
            {
                "id": "review-tools",
                "name": "Review Tools",
                "endpoint": "stdio://review-tools",
                "enabled": True,
            }
        ],
    )
    monkeypatch.setattr(
        "src.workflow_runtime.emit_workflow_agent_step",
        lambda _run_id, patch: emitted.append(dict(patch)),
    )

    def fake_react_loop(**kwargs):
        from src.mcp_react import McpRunOutcome

        callbacks = kwargs["callbacks"]
        callbacks.on_assistant_delta("先检查。")
        callbacks.on_assistant_seal("narration")
        callbacks.on_tool_step(
            {
                "id": "mcp-review-1",
                "tool": "review_tools__inspect",
                "status": "running",
                "title": "检查输出",
            }
        )
        callbacks.on_tool_step(
            {
                "id": "mcp-review-1",
                "tool": "review_tools__inspect",
                "status": "completed",
                "title": "已检查输出",
                "detail": "ok",
            }
        )
        callbacks.on_assistant_delta("检查通过。")
        callbacks.on_assistant_seal("answer")
        return McpRunOutcome(
            output="检查通过。",
            logs=[],
            engine_label="Test MCP",
        )

    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", fake_react_loop)

    result = execute_agent_task(
        {"agent": "agent-review", "label": "Review", "tool": "review-tools"},
        instruction="检查构建结果",
        run_id="run-workflow-mcp",
        node_id="node-review",
    )

    assert any(patch.get("pending_tool_steps") for patch in emitted)
    assert result.message["toolSteps"][0]["status"] == "completed"
    assert result.message["contentBlocks"] == [
        {
            "id": "assistant-block-1",
            "seq": 0,
            "kind": "narration",
            "lifecycle": "sealed",
            "text": "先检查。",
        },
        {
            "id": "tool-block:mcp-review-1",
            "seq": 1,
            "kind": "tool",
            "lifecycle": "sealed",
            "toolStepId": "mcp-review-1",
        },
        {
            "id": "assistant-block-2",
            "seq": 2,
            "kind": "answer",
            "lifecycle": "sealed",
            "text": "检查通过。",
        },
    ]
