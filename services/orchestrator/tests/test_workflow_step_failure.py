"""Workflow must stop when an agent_task step fails."""

from __future__ import annotations

import pytest

from src.compiler import compile_workflow, initial_compiler_state, workflow_run_config
from src.workflow_cancel import WorkflowStepFailed


WORKFLOW = {
    "id": "fail-stop-test",
    "name": "Fail Stop Test",
    "version": 1,
    "nodes": [
        {
            "id": "step1",
            "type": "agent_task",
            "data": {"label": "Architect", "agent": "agent-1", "tool": "agy-cli"},
        },
        {
            "id": "step2",
            "type": "agent_task",
            "data": {"label": "Writer", "agent": "agent-2", "tool": "claude-cli"},
        },
        {"id": "end", "type": "end", "data": {"label": "Done"}},
    ],
    "edges": [
        {"id": "e1", "source": "start", "target": "step1"},
        {"id": "e2", "source": "step1", "target": "step2"},
        {"id": "e3", "source": "step2", "target": "end"},
    ],
}


@pytest.mark.parametrize("mcp_bound", [False, True])
@pytest.mark.parametrize("output", ["", " \n\t", "visible answer"])
def test_real_workflow_no_tools_requires_visible_output(monkeypatch, mcp_bound, output):
    from src.llm.router import ModelSpec

    spec = ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid",
                     capabilities=("no_tools",))
    calls, emitted = [], []

    class Router:
        _models = {"fixture": spec}
        active_model_id = "fixture"

        def get_active_model(self):
            return spec

        def resolve_for_model(self, model_id=None):
            return spec, "fixture"

        def chat(self, messages, **kwargs):
            calls.append(messages)
            if callback := kwargs.get("on_reasoning_delta"):
                callback("Reasoning is not a deliverable")
            return output

    monkeypatch.setattr("src.models_config.get_router", Router)
    monkeypatch.setattr("src.engine_router.find_agent", lambda ref: {
        "id": ref, "name": ref, "agentType": "clutch", "modelId": "fixture",
    })
    monkeypatch.setattr("src.workspace.get_workspace", lambda *_: None)
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *_, **__: (
        [{"name": "unused", "endpoint": "builtin://filesystem"}] if mcp_bound else []
    ))
    monkeypatch.setattr("src.compiler.compiler.emit_workflow_agent_step",
                        lambda _, patch: emitted.append(patch))
    compiled = compile_workflow(WORKFLOW)
    if output.strip():
        compiled.invoke(initial_compiler_state("run-output", instruction="answer this"),
                        workflow_run_config("run-output"))
        assert len(calls) == 2
    else:
        with pytest.raises(WorkflowStepFailed):
            compiled.invoke(initial_compiler_state("run-output", instruction="answer this"),
                            workflow_run_config("run-output"))
        assert len(calls) == 1  # Writer cannot execute after an empty Architect.
        assert not any(step.get("completed") for patch in emitted
                       for step in patch.get("pending_subtasks", []))


def test_workflow_stops_after_failed_agent_step(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    emitted: list[dict] = []

    def fake_execute(node_data, *, instruction="", run_id="", node_id=""):
        from src.agent_executor import AgentTaskResult
        from src.chat_events import chat_message

        agent = str(node_data.get("agent", ""))
        calls.append(agent)
        if agent == "agent-1":
            return AgentTaskResult(
                agent="Architect",
                output="Antigravity CLI finished but returned no text.",
                logs=[],
                message=None,
                state_patch={
                    "pending_tool_steps": [],
                    "pending_subtasks": [],
                    "assistant_stream": {"last_seq": 0, "blocks": []},
                },
                failed=True,
            )
        return AgentTaskResult(
            agent="Writer",
            output="should not run",
            logs=[],
            message=chat_message("Writer", "should not run"),
        )

    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", fake_execute)
    monkeypatch.setattr(
        "src.compiler.compiler.emit_workflow_agent_step",
        lambda _run_id, patch: emitted.append(dict(patch)),
    )

    compiled = compile_workflow(WORKFLOW)
    with pytest.raises(WorkflowStepFailed):
        compiled.invoke(
            initial_compiler_state("run_fail_stop", instruction="test"),
            workflow_run_config("run_fail_stop"),
        )

    assert calls == ["agent-1"]
    assert emitted[-1].get("new_messages", []) == []
    assert emitted[-1]["pending_tool_steps"] == []
    assert emitted[-1]["assistant_stream"] == {"last_seq": 0, "blocks": []}
