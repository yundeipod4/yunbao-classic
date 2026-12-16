from __future__ import annotations
from src.llm.router import ModelSpec

import json
from types import SimpleNamespace
import pytest


def test_subagent_failure_keeps_public_output_and_discards_reset_attempt():
    from src.mcp_react import ReActLifecycleCallbacks
    from src.subagent_runner import delegate_result_json, run_subagent

    def react(**kwargs):
        callbacks = kwargs["callbacks"]
        callbacks.on_assistant_delta("Verified first step.")
        callbacks.on_assistant_seal("narration")
        callbacks.on_assistant_delta("discarded retry text")
        callbacks.on_assistant_reset()
        callbacks.on_assistant_delta("Current partial conclusion.")
        raise TimeoutError("provider timed out")

    updates = []
    card = run_subagent(task_type="explore", prompt="fixture", servers=[],
                        react_runner=react, callbacks_factory=ReActLifecycleCallbacks,
                        on_subtask_update=updates.append)
    receipt = json.loads(delegate_result_json(card))
    assert receipt["status"] == "failed"
    assert receipt["error"] == "provider timed out"
    assert "Verified first step." in receipt["summary"]
    assert "Current partial conclusion." in receipt["summary"]
    assert "discarded retry text" not in receipt["summary"]
    assert updates[-1] == card


def test_subagent_success_preserves_tail_beyond_card_preview():
    from src.mcp_react import McpRunOutcome, ReActLifecycleCallbacks
    from src.subagent_runner import delegate_result_json, run_subagent

    output = "evidence " * 300 + "FINAL: unresolved condition"
    card = run_subagent(task_type="explore", prompt="fixture", servers=[],
                        react_runner=lambda **_: McpRunOutcome(output, [], "fixture"),
                        callbacks_factory=ReActLifecycleCallbacks)
    assert card["status"] == "done"
    assert card["summary"] == output
    assert json.loads(delegate_result_json(card))["summary"] == output


def test_subagent_parent_cancel_publishes_partial_before_propagating():
    from src.mcp_react import ReActLifecycleCallbacks
    from src.subagent_runner import run_subagent
    from src.workflow_cancel import WorkflowCancelled

    def cancelled():
        raise WorkflowCancelled("parent stopped")

    def react(**kwargs):
        kwargs["callbacks"].on_assistant_delta("Already checked the target.")
        cancelled()

    updates = []
    with pytest.raises(WorkflowCancelled):
        run_subagent(task_type="explore", prompt="fixture", servers=[],
                     react_runner=react, callbacks_factory=ReActLifecycleCallbacks,
                     check_cancelled=cancelled, on_subtask_update=updates.append)
    assert updates[-1]["summary"] == "Already checked the target."
    # The parent Runner owns cancellation settlement.
    assert updates[-1]["status"] == "running"


def test_subagent_partial_is_bounded_marked_and_scoped_to_this_invocation():
    from src.mcp_react import ReActLifecycleCallbacks
    from src.subagent_runner import run_subagent

    def react(**kwargs):
        kwargs["callbacks"].on_assistant_delta("🙂" * 80000 + "tail finding")
        raise RuntimeError("interrupted")

    card = run_subagent(task_type="explore", prompt="fixture", servers=[],
                        react_runner=react, callbacks_factory=ReActLifecycleCallbacks)
    assert len(card["summary"]) < 33000
    assert "truncated" in card["summary"]
    assert card["summary"].endswith("tail finding")
    fresh = run_subagent(task_type="explore", prompt="fixture", servers=[],
                         react_runner=lambda **_: (_ for _ in ()).throw(RuntimeError("fresh")),
                         callbacks_factory=ReActLifecycleCallbacks)
    assert fresh["summary"] == "fresh"


@pytest.mark.parametrize("interrupted", [False, True])
def test_parent_request_and_card_receive_same_child_evidence(monkeypatch, interrupted):
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    output = "Verified evidence. " * 130 + "Tail condition still unresolved."
    requests = []
    cards = []

    class Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test", "custom", "fixture", "https://fixture.invalid",
                             capabilities=("text", "tools")), model_id

        def chat(self, messages, tools=None, model_id=None, tool_choice=None, on_text_delta=None):
            if messages[0].get("role") == "system" and "exploration subagent" in messages[0]["content"]:
                on_text_delta(output)
                if interrupted:
                    raise RuntimeError("child connection lost")
                return output
            receipts = [message for message in messages if message.get("role") == "tool"]
            if receipts:
                requests.extend(receipts)
                return "Parent reviewed the actual result."
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": "delegate-fixture", "function": {"name": "clutch-tools__delegate_subtask",
                "arguments": {"type": "explore", "prompt": "Inspect fixture"}},
            }]}

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    result = run_mcp_react_loop(messages=[{"role": "user", "content": "Delegate fixture"}],
                                servers=[{"id": "clutch-tools", "virtual": True}],
                                permission_mode="full",
                                callbacks=ReActLifecycleCallbacks(on_subtask=cards.append))
    assert result.output == "Parent reviewed the actual result."
    assert cards[-1]["summary"] == output
    assert cards[-1]["status"] == ("failed" if interrupted else "done")
    assert output in requests[-1]["content"]
    assert ("child connection lost" in requests[-1]["content"]) is interrupted


@pytest.mark.parametrize("reason", ["iteration_limit", "output_limit", "tool_failure_fuse", "approval_required", "runtime_resource_missing"])
def test_subagent_incomplete_outcome_is_not_completed(reason):
    from src.mcp_react import McpRunOutcome, ReActLifecycleCallbacks
    from src.subagent_runner import run_subagent

    outcome = McpRunOutcome(
        "", [], "fixture",
        approval_required={"kind": "tool"} if reason == "approval_required" else None,
        run_stats={"stop_reason": reason} if reason != "approval_required" else None,
    )
    result = run_subagent(task_type="implement", prompt="fixture", servers=[],
                          react_runner=lambda **kw: outcome,
                          callbacks_factory=ReActLifecycleCallbacks)
    assert result["status"] == "failed"
    assert result["error"]
    assert result["summary"] != "Completed"
    assert result["stop_reason"] == reason


@pytest.mark.parametrize("reason", ["iteration_limit", "output_limit", "tool_failure_fuse", "approval_required", "runtime_resource_missing"])
def test_delegate_retains_stop_reason_but_only_local_resource_loss_stops_parent(reason):
    from src.run_control import runtime_resource_failure_detail
    from src.subagent_runner import delegate_result_json

    result = "Error executing tool: delegate_subtask failed: " + delegate_result_json({
        "status": "failed", "stop_reason": reason, "error": "child details",
    })
    assert runtime_resource_failure_detail("delegate_subtask", result) == (
        "child details" if reason == "runtime_resource_missing" else None
    )
    assert runtime_resource_failure_detail("read_file", result) is None


def test_subagent_inherits_workspace_and_cancel_boundary(tmp_path):
    from src.mcp_react import McpRunOutcome, ReActLifecycleCallbacks
    from src.subagent_runner import run_subagent
    from src.workflow_cancel import WorkflowCancelled

    def cancelled():
        raise WorkflowCancelled("parent stopped")

    def react(**kwargs):
        assert kwargs["workspace_path"] == str(tmp_path)
        assert "ask_user_question" in kwargs["exclude_builtin_tools"]
        kwargs["check_cancelled"]()
        pytest.fail("child continued after parent stop")

    with pytest.raises(WorkflowCancelled):
        run_subagent(task_type="implement", prompt="fixture", servers=[],
                     workspace_path=str(tmp_path), check_cancelled=cancelled,
                     react_runner=react, callbacks_factory=ReActLifecycleCallbacks)


def test_parent_stop_prevents_nested_tool_execution(tmp_path, monkeypatch):
    from src import builtin_tools
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop
    from src.workflow_cancel import WorkflowCancelled

    cancelled = False
    writes = []

    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test", "custom", "fixture", "https://fixture.invalid",
                             capabilities=("text", "tools")), model_id

        def chat(self, messages, **kwargs):
            nonlocal cancelled
            self.calls += 1
            if self.calls == 1:
                name, args = "delegate_subtask", {"type": "implement", "prompt": "fixture"}
            elif self.calls == 2:
                cancelled = True
                name, args = "write_file", {"path": "not-written", "content": "fixture"}
            else:
                return "done"
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": f"call-{self.calls}", "function": {
                    "name": "clutch-tools__" + name, "arguments": args,
                },
            }]}

    def check_cancelled():
        if cancelled:
            raise WorkflowCancelled("parent stopped")

    original = builtin_tools.execute_builtin_tool

    def execute(name, args, **kwargs):
        if name == "write_file":
            writes.append(args)
            return "fixture"
        return original(name, args, **kwargs)

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr(builtin_tools, "execute_builtin_tool", execute)
    with pytest.raises(WorkflowCancelled):
        run_mcp_react_loop(
            messages=[{"role": "user", "content": "fixture"}],
            servers=[{"id": "clutch-tools", "virtual": True}],
            permission_mode="full", workspace_path=str(tmp_path),
            check_cancelled=check_cancelled,
        )
    assert writes == []


def test_delegate_subtask_is_registered_and_requires_parent_context() -> None:
    from src.builtin_tools import (
        execute_builtin_tool,
        is_delegate_subtask_tool,
        list_builtin_tools,
    )

    assert "delegate_subtask" in {tool["name"] for tool in list_builtin_tools()}
    assert is_delegate_subtask_tool("clutch-tools__delegate_subtask") is True
    output = execute_builtin_tool(
        "delegate_subtask", {"type": "explore", "prompt": "inspect routes"}
    )
    assert output.startswith("Error executing tool:")
    assert "active Chat agent context" in output


@pytest.mark.parametrize("prompt", [
    "Review this thoroughly",
    "Use an explore subagent to inspect the routes",
    "Follow the explicitly selected workflow and its assigned members",
])
def test_actual_model_catalog_carries_delegation_discipline(monkeypatch, prompt):
    from src.mcp_react import run_mcp_react_loop

    class Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec(name="Fixture", id="fixture", provider_id="custom",
                             api_model="fixture", base_url="https://fixture.invalid",
                             capabilities=("text", "tools")), model_id

        def chat(self, messages, tools=None, **kwargs):
            delegate = next(tool["function"] for tool in tools
                            if tool["function"]["name"].endswith("__delegate_subtask"))
            description = delegate["description"]
            assert "explicitly asks for a subagent, delegation, or parallel agents" in description
            assert "AGENTS.md or a skill" in description
            assert "selected workflow" in description
            assert "complexity, depth, thoroughness" in description
            assert "exact paths" in description
            assert messages[-1]["content"] == prompt
            return "ordinary parent reply"

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    result = run_mcp_react_loop(
        messages=[{"role": "user", "content": prompt}],
        servers=[{"id": "clutch-tools", "virtual": True}],
        permission_mode="full",
    )
    assert result.output == "ordinary parent reply"


def test_run_subagent_uses_isolated_react_loop_and_projects_card(monkeypatch) -> None:
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop
    from src.subagent_runner import run_subagent

    class _Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec(name="Test Model", id="test-model", provider_id="custom", api_model="fixture", base_url="https://fixture.invalid", capabilities=("text", "tools")), model_id

        def chat(self, messages, tools=None, model_id=None, tool_choice=None, on_text_delta=None):
            assert any("read-only exploration subagent" in item["content"] for item in messages)
            return "Found route ownership in src/main.py"

    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())
    updates: list[dict] = []
    card = run_subagent(
        task_type="explore",
        prompt="Inspect route ownership",
        servers=[{"id": "clutch-tools", "name": "Builtin", "virtual": True}],
        on_subtask_update=updates.append,
        max_steps=4,
        pause_on_risky=False,
        react_runner=run_mcp_react_loop,
        callbacks_factory=ReActLifecycleCallbacks,
    )

    assert card["status"] == "done"
    assert "src/main.py" in card["summary"]
    assert updates[0]["status"] == "running"
    assert updates[-1]["status"] == "done"


def test_delegate_tool_projects_final_card_from_bound_context(monkeypatch) -> None:
    from src.builtin_tools import execute_builtin_tool
    from src.subagent_runner import bind_delegate_context, release_delegate_context

    monkeypatch.setattr(
        "src.subagent_runner.run_subagent",
        lambda **kwargs: {
            "id": kwargs.get("subtask_id") or "sub-1",
            "type": kwargs["task_type"],
            "title": kwargs.get("title") or "Inspect",
            "status": "done",
            "summary": "ownership mapped",
            "toolSteps": [{"name": "grep", "status": "completed"}],
        },
    )
    token = bind_delegate_context(
        {
            "servers": [{"id": "clutch-tools", "virtual": True}],
            "permission_mode": "auto_edit",
            "pause_on_risky": True,
            "subtask_id": "sub-parent",
        }
    )
    try:
        raw = execute_builtin_tool(
            "delegate_subtask",
            {"type": "explore", "prompt": "map ownership", "title": "Inspect"},
        )
    finally:
        release_delegate_context(token)

    payload = json.loads(raw)
    assert payload["id"] == "sub-parent"
    assert payload["status"] == "done"


def test_parent_react_binds_delegate_context_and_emits_subtask(monkeypatch) -> None:
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    class _ParentRouter:
        def __init__(self) -> None:
            self.calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec(name="Test Model", id="test-model", provider_id="custom", api_model="fixture", base_url="https://fixture.invalid", capabilities=("text", "tools")), model_id

        def chat(self, messages, tools=None, model_id=None, tool_choice=None):
            self.calls += 1
            if self.calls == 1:
                return {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": "delegate-1",
                            "function": {
                                "name": "clutch-tools__delegate_subtask",
                                "arguments": {
                                    "type": "explore",
                                    "prompt": "inspect runner",
                                    "title": "Runner audit",
                                },
                            },
                        }
                    ],
                }
            return "parent done"

    def _run_subagent(**kwargs):
        assert kwargs["servers"][0]["id"] == "clutch-tools"
        assert kwargs["parent_tool_call_id"] == steps[0]["id"]
        return {
            "id": kwargs["subtask_id"],
            "parentToolCallId": kwargs["parent_tool_call_id"],
            "type": kwargs["task_type"],
            "title": kwargs["title"],
            "status": "done",
            "summary": "runner inspected",
            "toolSteps": [],
        }

    monkeypatch.setattr("src.models_config.get_router", lambda: _ParentRouter())
    monkeypatch.setattr("src.subagent_runner.run_subagent", _run_subagent)
    observed: list[dict] = []
    steps: list[dict] = []
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "delegate inspection"}],
        servers=[{"id": "clutch-tools", "name": "Builtin", "virtual": True}],
        permission_mode="full",
        callbacks=ReActLifecycleCallbacks(on_subtask=observed.append, on_tool_step=steps.append),
    )

    assert outcome.output == "parent done"
    assert observed[-1]["status"] == "done"
    assert observed[-1]["summary"] == "runner inspected"
    assert observed[-1]["parentToolCallId"] == steps[0]["id"]
    assert steps[0]["id"] == steps[-1]["id"]
    assert steps[-1]["status"] == "completed"
