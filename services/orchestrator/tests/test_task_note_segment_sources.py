from src.task_notes_sources import _capture_note_sources

import pytest


def test_live_supplement_tool_source_keeps_identity_when_sealed():
    messages = [
        {"id": "A", "agent": "User", "text": "Original"},
        {"id": "F", "agent": "云宝", "turnId": "A", "executionTurnId": "A", "text": "Before"},
        {"id": "B", "agent": "User", "text": "Supplement"},
    ]
    step = {"id": "after", "tool": "Read", "kind": "read", "title": "Read", "status": "completed"}
    state = {"run_id": "run", "messages": messages,
             "assistant_stream": {"turn_id": "A", "segment_id": "B", "blocks": []},
             "pending_tool_steps": [step]}
    live = _capture_note_sources(state, messages, include_live=True)
    keys = [source.key for source in live.sources if source.key.kind == "tool"]
    assert [(key.turn_id, key.tool_id) for key in keys] == [("B", "after")]
    sealed_messages = [*messages, {
        "id": "G", "agent": "云宝", "turnId": "B", "executionTurnId": "A",
        "text": "After", "toolSteps": [step],
    }]
    sealed = _capture_note_sources(
        {**state, "messages": sealed_messages, "pending_tool_steps": [], "assistant_stream": None},
        sealed_messages, include_live=True,
    )
    assert [source.key for source in sealed.sources if source.key.kind == "tool"] == keys


@pytest.mark.asyncio
async def test_runner_supplement_to_stable_observation_keeps_sources_and_one_execution():
    from dataclasses import replace

    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.task_notes_service import _check_work_input
    from src.task_notes_sources import capture_note_sources, resolve_note_source
    from test_chat_runner import _runner, _Transport

    live_keys = []
    checkpoints, observations = [], []

    async def execute(request, state, events):
        await events.assistant_delta("已有结果")
        await events.seal_assistant_block("answer")
        runner._queue.enqueue("run", text="补充核对", client_message_id="B", steer=True)
        assert await events.injected("补充核对", "B", require_queued=True)
        await events.tool_step({"id": "read-plan", "name": "read_file", "status": "running"})
        captured = capture_note_sources(states["run"])
        source = next(item for item in captured.sources if item.key.kind == "tool")
        assert source.key.turn_id == "B" and source.data["executionTurnId"] == "A"
        live_keys.append(source.key)
        assert not observations and not runner.can_observe("run")
        await events.tool_step({"id": "read-plan", "name": "read_file", "status": "completed", "detail": "原目标与待验收项"})
        await events.assistant_delta("核对结果保留")
        await events.seal_assistant_block("answer")
        return ChatExecutionResult(reply_text="已有结果\n\n核对结果保留", agent_label="Agent")

    runner, states, _ = _runner(execute)

    def observe(run_id, state):
        assert runner.can_observe(run_id) and checkpoints == [run_id]
        captured = capture_note_sources(state)
        source = resolve_note_source(live_keys[0], captured)
        assert source is not None and source.data["status"] == "completed"
        offered = [{**item.model_dump(mode="json"), "reference_id": str(i)}
                   for i, item in enumerate(captured.sources)]
        work = _check_work_input([], offered)
        assert work["captured_turn_count"] == 1
        observations.append(source.key)

    runner._deps = replace(runner._deps,
        checkpoint_progress=lambda run_id, state: checkpoints.append(run_id), after_turn=observe)
    await runner.run_turn(ChatTurnRequest(run_id="run", text="原任务", client_message_id="A"), _Transport())
    assert observations == live_keys and len(observations) == 1
