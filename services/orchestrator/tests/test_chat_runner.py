from __future__ import annotations

import asyncio
import json
import os
import subprocess
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from src.chat_message_blocks import (
    interaction_receipt_payload,
    semantic_block_payload,
)
from src.state import initial_state


def _plan_receipt(message: dict[str, Any]) -> dict[str, Any]:
    payload = interaction_receipt_payload(message, interaction="plan")
    assert payload is not None
    return payload


def _question_receipt(message: dict[str, Any]) -> dict[str, Any]:
    payload = interaction_receipt_payload(message, interaction="question")
    assert payload is not None
    return payload


class _Hooks:
    def __init__(self) -> None:
        self.commits: list[dict[str, Any]] = []
        self.stream_commits: list[dict[str, Any]] = []
        self.activities: list[str] = []
        self.activity_payloads: list[dict[str, Any]] = []
        self.progress: list[dict[str, Any]] = []
        self.finishes: list[str] = []

    def commit(self, _run_id: str, state: dict[str, Any], **_kwargs: Any) -> None:
        self.commits.append(dict(state))

    def commit_stream(self, _run_id: str, state: dict[str, Any]) -> None:
        self.stream_commits.append(dict(state))

    def start_activity(self, **_kwargs: Any) -> None:
        self.activities.append("start")
        self.activity_payloads.append(_kwargs)

    def progress_activity(self, **kwargs: Any) -> None:
        self.progress.append(kwargs)

    def finish_activity(self, **_kwargs: Any) -> None:
        self.activities.append("finish")
        self.activity_payloads.append(_kwargs)

    def finish(self, run_id: str, **_kwargs: Any) -> None:
        self.finishes.append(run_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["thinking", "answer"])
@pytest.mark.parametrize("pending_tool", [False, True])
async def test_supplement_boundary_seals_prior_text_without_settling_inflight_tool(kind, pending_tool):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(request, state, events):
        if kind == "thinking":
            await events.reasoning("补充前内容")
        else:
            await events.assistant_delta("补充前内容")
        if pending_tool:
            await events.tool_step({"id": "inflight", "name": "read_file", "status": "running"})
        runner._queue.enqueue("run", text="B", client_message_id="B", steer=True)
        assert await events.injected("B", "B", require_queued=True)
        consumed = states["run"]
        assert [m["agent"] == "User" for m in consumed["messages"]] == [True, False, True]
        earlier = consumed["messages"][1]
        assert earlier["turnId"] == "A"
        assert [(b["kind"], b.get("text")) for b in earlier["contentBlocks"]] == [(kind, "补充前内容")]
        assert earlier["contentBlocks"][0]["lifecycle"] == "sealed"
        assert not any(b.get("text") == "补充前内容" for b in consumed["assistant_stream"]["blocks"])
        if pending_tool:
            assert consumed["pending_tool_steps"][0]["status"] == "running"
            assert consumed["assistant_stream"]["blocks"][0]["tool_step_id"] == "inflight"
            await events.tool_step({"id": "inflight", "name": "read_file", "status": "completed", "detail": "result"})
        await events.assistant_delta("补充后内容")
        return ChatExecutionResult(reply_text="补充后内容", agent_label="Agent")

    runner, states, _ = _runner(execute)
    final = await runner.run_turn(ChatTurnRequest(run_id="run", text="A", client_message_id="A"), _Transport())
    assert final["status"] == "idle"
    assert final["messages"][-1]["text"] == "补充后内容"
    assert final["messages"][-1]["turnId"] == "B"
    blocks = [b for m in final["messages"] for b in m.get("contentBlocks", [])]
    assert len({b["id"] for b in blocks}) == len(blocks)
    if pending_tool:
        tools = [s for m in final["messages"] for s in m.get("toolSteps", [])]
        assert [(s["id"], s["status"]) for s in tools] == [("inflight", "completed")]


@pytest.mark.asyncio
async def test_consumed_boundary_keeps_tool_ownership_and_late_enrichment():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.chat_history import history_for_llm

    async def execute(request, state, events):
        await events.assistant_delta("F")
        await events.seal_assistant_block("answer")
        await events.tool_step({"id": "before", "name": "read_file", "status": "completed", "detail": "BEFORE"})
        runner._queue.enqueue("run", text="B", client_message_id="B", steer=True)
        assert await events.injected("B", "B", require_queued=True)
        # The receipt keeps its original owner after the completed prefix moves.
        await events.verification({"status": "passed", "summary": "VERIFIED"})
        await events.tool_step({"id": "before", "name": "read_file", "status": "completed", "detail": "BEFORE-ENRICHED"})
        await events.tool_step({"id": "after", "name": "read_file", "status": "completed", "detail": "AFTER"})
        await events.assistant_delta("G")
        await events.seal_assistant_block("answer")
        return ChatExecutionResult(reply_text="F\n\nG", agent_label="Agent")

    runner, states, _ = _runner(execute)
    final = await runner.run_turn(ChatTurnRequest(run_id="run", text="A", client_message_id="A"), _Transport())
    messages = final["messages"]
    assert [(m["agent"] == "User", m["text"]) for m in messages] == [
        (True, "A"), (False, "F"), (True, "B"), (False, "G"),
    ]
    steps = [s for m in messages for s in m.get("toolSteps", [])]
    assert [s["id"] for s in steps] == ["before", "after"]
    assert steps[0]["verificationReport"]["summary"] == "VERIFIED"
    assert steps[0]["detail"] == "BEFORE-ENRICHED"
    assert len({b["id"] for m in messages for b in m.get("contentBlocks", [])}) == 4
    history = history_for_llm(messages)
    assert "BEFORE-ENRICHED" in history[1]["content"]
    assert "AFTER" in history[-1]["content"]


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["tool_failure_fuse", "runtime_resource_missing"])
async def test_runtime_stop_is_error_evidence_not_a_completed_answer(reason):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(request, state, events):
        await events.subtask({"id": "running-child", "status": "running", "summary": ""})
        await events.subtask({"id": "finished-child", "status": "done", "summary": "evidence"})
        await events.run_stats({"stop_reason": reason})
        return ChatExecutionResult(reply_text="运行未完成；工具失败", agent_label="Test",
                                   files_changed=["evidence.md"])

    runner, states, hooks = _runner(execute)
    result = await runner.run_turn(ChatTurnRequest(run_id="run", text="inspect"), _Transport())
    blocks = result["messages"][-1]["contentBlocks"]
    assert not any(block["kind"] == "answer" for block in blocks)
    errors = [block for block in blocks if block["kind"] == "error"]
    assert errors[-1]["payload"]["code"] == reason
    assert any(block["kind"] == "artifact-ref" and "evidence.md" in block["payload"]["paths"]
               for block in blocks)
    children = next(block["payload"] for block in blocks if block["kind"] == "subtask")
    assert [card["status"] for card in children] == ["failed", "done"]
    assert result["awaiting_continue"] is (reason == "tool_failure_fuse")
    if reason == "runtime_resource_missing":
        assert result["status"] == "failed"
        assert not runner._queue_can_drain(result)
    assert hooks.activity_payloads[-1]["outcome"] == "incomplete"


def test_plan_revision_closes_unexecuted_calls_from_same_batch():
    from src.chat_runner import project_approval_decision

    pending = {
        "kind": "plan", "tool_call_id": "plan", "func_args": {},
        "chat_messages": [{"role": "assistant", "tool_calls": [
            {"id": "read", "function": {"name": "read_file"}},
            {"id": "plan", "function": {"name": "propose_plan"}},
            {"id": "write", "function": {"name": "write_file"}},
        ]}, {"role": "tool", "tool_call_id": "read", "content": "original evidence"}],
    }
    transition = project_approval_decision([], pending, decision="revise", instructions="change plan")
    results = [item for item in transition.chat_messages if item.get("role") == "tool"]
    assert [item["tool_call_id"] for item in results] == ["read", "plan", "write"]
    assert results[0]["content"] == "original evidence"
    assert "not executed" in results[-1]["content"]


@pytest.mark.asyncio
async def test_nested_local_resource_failure_stops_parent_and_parks_queue(monkeypatch, tmp_path):
    from src import builtin_tools
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.llm.router import ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test", "custom", "fixture", "https://fixture.invalid",
                             capabilities=("text", "tools")), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls == 1:
                name, args = "delegate_subtask", {"type": "explore", "prompt": "Read a public source"}
            elif self.calls == 2:
                name, args = "web_search", {"query": "fixture"}
            else:
                return "Parent reports done"
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": f"call-{self.calls}", "function": {
                    "name": "clutch-tools__" + name, "arguments": args,
                },
            }]}

    router = Router()
    original = builtin_tools.execute_builtin_tool

    def execute_tool(name, args, **kwargs):
        if name == "web_search":
            return "Error executing tool: local_network_resource_missing: CA missing"
        return original(name, args, **kwargs)

    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr(builtin_tools, "execute_builtin_tool", execute_tool)

    async def execute(request, state, events):
        children = []
        outcome = run_mcp_react_loop(
            messages=[{"role": "user", "content": request.text}],
            servers=[{"id": "clutch-tools", "virtual": True}],
            permission_mode="full", workspace_path=str(tmp_path),
            callbacks=ReActLifecycleCallbacks(on_subtask=children.append),
        )
        for child in children:
            await events.subtask(child)
        await events.run_stats(outcome.run_stats)
        return ChatExecutionResult(reply_text=outcome.output, agent_label="Test")

    runner, states, _ = _runner(execute, workspace_path=str(tmp_path))
    result = await runner.run_turn(ChatTurnRequest(run_id="run", text="Inspect sources"), _Transport())
    assert router.calls == 2
    assert result["status"] == "failed"
    assert not runner._queue_can_drain(result)
    blocks = result["messages"][-1]["contentBlocks"]
    assert any(block["kind"] == "error" and block["payload"]["code"] == "runtime_resource_missing"
               for block in blocks)
    assert not any(block["kind"] == "answer" for block in blocks)


class _Transport:
    def __init__(self) -> None:
        self.patches: list[dict[str, Any]] = []
        self.messages: list[dict[str, Any]] = []
        self.errors: list[dict[str, str]] = []
        self.events: list[str] = []

    async def state_patch(self, patch: dict[str, Any]) -> None:
        self.patches.append(patch)
        self.events.append("state_patch")

    async def message(self, message: dict[str, Any]) -> None:
        self.messages.append(message)
        self.events.append("message")

    async def log(self, _line: str) -> None:
        return None

    async def human_required(self, _payload: dict[str, Any]) -> None:
        self.events.append("human_required")
        return None

    async def error(self, *, code: str, message: str) -> None:
        self.errors.append({"code": code, "message": message})
        self.events.append("error")


def _runner(execute, *, scope: str = "task", workspace_path: str = "/original"):
    from src.chat_runner import ChatRunner, ChatRunnerDependencies

    states = {"run": initial_state("run")}
    hooks = _Hooks()
    runner = ChatRunner(
        ChatRunnerDependencies(
            load_state=lambda run_id: states[run_id],
            store_state=lambda run_id, state: states.__setitem__(run_id, state),
            execute=execute,
            hooks=hooks,
            resolve_workspace=lambda _run_id: {
                "workspace_id": "ws-original",
                "workspace_path": workspace_path,
            },
            conversation_scope=lambda _run_id: scope,
        )
    )
    return runner, states, hooks


def test_state_commit_diagnostic_keeps_failure_and_does_not_publish_new_state(caplog):
    runner, states, hooks = _runner(None)
    states["run"] = {"run_id":"run", "messages":[]}
    candidate={"run_id":"run", "messages":[{"id":"private","text":"SECRET_BODY"}],
               "assistant_stream":{"turn_id":"turn-storage"}}
    def fail(*args, **kwargs): raise OSError("SECRET_STORAGE_PATH")
    hooks.commit=fail
    with pytest.raises(OSError,match="SECRET_STORAGE_PATH"):
        runner._store("run",candidate)
    assert states["run"]["messages"]==[]
    record=json.loads(next(item.message for item in caplog.records if item.name=="yunbao.lifecycle"))
    assert record["message"]=="state_commit_failed"
    assert record["turn_id"]=="turn-storage" and record["error_type"]=="OSError"
    assert "SECRET" not in caplog.text


def test_slow_store_logs_elapsed_only_after_success(monkeypatch,caplog):
    runner, states, _hooks = _runner(None)
    states["run"] = {"run_id":"run", "messages":[]}
    ticks=iter([10.0,131.0])
    monkeypatch.setattr("src.chat_runner.time.monotonic", lambda: next(ticks))
    runner._store("run",{"run_id":"run","messages":[],"assistant_stream":{"turn_id":"slow"}})
    record=json.loads(next(item.message for item in caplog.records if item.name=="yunbao.lifecycle"))
    assert record["message"]=="state_commit_slow" and record["elapsed_ms"]==121000


@pytest.mark.asyncio
async def test_retry_of_consumed_input_republishes_receipt_without_reexecution():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    executions = []

    async def execute(request, state, events):
        executions.append(request.client_message_id)
        return ChatExecutionResult(reply_text="accepted", agent_label="Test")

    runner, states, _ = _runner(execute)
    request = ChatTurnRequest(run_id="run", text="first", client_message_id="first")
    await runner.run_turn(request, _Transport())
    reconnected = _Transport()
    await runner.run_turn(request, reconnected)
    assert executions == ["first"]
    assert reconnected.patches
    assert reconnected.patches[-1]["messages"] == states["run"]["messages"]
    assert reconnected.patches[-1]["pending_chat_queue"] == []


@pytest.mark.asyncio
async def test_task_record_observation_uses_released_owner_not_each_queued_finish():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    entered, release = asyncio.Event(), asyncio.Event()
    starts, observations = [], []

    async def execute(request, state, events):
        if request.text == "first":
            entered.set()
            await release.wait()
        return ChatExecutionResult(reply_text="kept result", agent_label="Test")

    runner, states, hooks = _runner(execute)
    runner._deps = replace(runner._deps, before_turn=lambda run_id: starts.append(run_id))

    def observe(run_id, state):
        assert runner.can_observe(run_id), "do not schedule behind an active owner"
        assert hooks.finishes and state == states[run_id]
        observations.append(state["assistant_stream"]["turn_id"])

    runner._deps = replace(runner._deps, after_turn=observe)
    first = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="first"), _Transport()))
    await entered.wait()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="queued", client_message_id="queued"), _Transport())
    assert not observations and not runner.can_observe("run")
    release.set()
    await first
    assert len(starts) == 2 and len(observations) == 1


@pytest.mark.asyncio
async def test_failed_or_waiting_turn_never_triggers_task_record_model():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(request, state, events):
        await events.run_stats({"stop_reason": "tool_failure_fuse"})
        return ChatExecutionResult(reply_text="needs help", agent_label="Test")

    runner, _, _ = _runner(execute)
    observations = []
    runner._deps = replace(runner._deps, after_turn=lambda *args: observations.append(args))
    await runner.run_turn(ChatTurnRequest(run_id="run", text="first"), _Transport())
    assert not observations and not runner.can_observe("run")


@pytest.mark.asyncio
async def test_unchanged_reasoning_does_not_repeat_checkpoint_or_sequence():
    from src.chat_runner import RunnerLifecycleEvents
    patches = []
    async def apply(patch):
        patches.append(patch)
    events = RunnerLifecycleEvents(apply, turn_id="same-reasoning")
    await events.reasoning("cumulative")
    await events.reasoning("cumulative")
    assert len(patches) == 1
    assert patches[0]["assistant_stream"]["last_seq"] == 1


@pytest.mark.asyncio
async def test_large_history_real_bridge_checkpoints_and_input_receipt(monkeypatch, record_property):
    """8 MB / 10k delta full Runner path, real atomic disk writes, synthetic model."""
    import time
    from src import main
    from src.chat_lifecycle_delivery import LifecycleDelivery
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.mcp_react import McpRunOutcome
    from src.run_state_store import load_run_state, save_run_state

    bridges = []
    class ObservedDelivery(LifecycleDelivery):
        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            bridges.append(self)
    monkeypatch.setattr("src.chat_lifecycle_delivery.LifecycleDelivery", ObservedDelivery)
    expected = "".join(f"字{i}" for i in range(10_000))

    def produce(**kwargs):
        cb = kwargs["callbacks"]
        kwargs["on_steer_ready"]()
        for index in range(10_000):
            if index == 5000:
                cb.on_assistant_seal("answer")
                cb.on_tool_step({"id": "read", "tool": "read_file", "status": "running"})
                cb.on_tool_step({"id": "read", "tool": "read_file", "status": "completed", "detail": "synthetic"})
                assert kwargs["on_injected"]("synthetic followup", "followup", [])
            cb.on_assistant_delta(f"字{index}")
        return McpRunOutcome(output=expected, logs=[], engine_label="Fixture")
    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", produce)

    async def execute(request, state, events):
        runner._queue.enqueue("run", text="synthetic followup", client_message_id="followup", steer=True)
        result = await main._llm_chat_reply(
            state, request.text, emit_lifecycle=events.emit,
            emit_injected=lambda text, mid, materials: events.injected(text, mid, materials, require_queued=True),
            mcp_resume={"servers": [{"id": "fake"}], "chat_messages": []},
        )
        return ChatExecutionResult(reply_text=result[2], agent_label="Fixture")

    runner, states, hooks = _runner(execute)
    states["run"]["messages"] = [{"id": f"old-{i}", "agent": "User", "text": "a" * 100_000} for i in range(80)]
    writes, durations = [], []
    for name in ["commit", "commit_stream"]:
        original = getattr(hooks, name)
        def persist(run_id, state, _original=original, _kind=name, **kwargs):
            start = time.perf_counter()
            save_run_state(state)
            durations.append(time.perf_counter() - start)
            writes.append(_kind)
            _original(run_id, state, **kwargs)
        monkeypatch.setattr(hooks, name, persist)
    encoding = {}
    for label, options in [("old", {"indent": 2}), ("compact", {"separators": (",", ":")})]:
        start = time.process_time()
        for _ in range(5):
            json.dumps(states["run"], ensure_ascii=False, **options)
        encoding[label] = (time.process_time() - start) / 5
    gaps = []
    async def control_probe():
        last = time.perf_counter()
        while True:
            await asyncio.sleep(0.001)
            now = time.perf_counter()
            gaps.append(now - last)
            last = now
    probe = asyncio.create_task(control_probe())
    started = time.process_time()
    try:
        final = await runner.run_turn(ChatTurnRequest(run_id="run", text="synthetic task", client_message_id="input"), _Transport())
    finally:
        probe.cancel()
        with pytest.raises(asyncio.CancelledError):
            await probe
    disk = load_run_state("run")
    assert disk["messages"] == final["messages"]
    assert sum(message["id"] == "followup" for message in disk["messages"]) == 1
    assert disk["pending_chat_queue"] == []
    assert "".join(m["text"] for m in final["messages"] if m["agent"] != "User") == expected
    assert final["messages"][-1]["text"] == "".join(f"字{i}" for i in range(5000, 10_000))
    assert any(step["id"] == "read" for message in disk["messages"] for step in message.get("toolSteps", []))
    assert len(writes) < 100  # Not 10,000 full snapshots; bounded coalescing, not a time threshold.
    assert gaps and bridges[0].consumer_task.done()
    assert bridges[0].peak_pending_events <= 64
    assert bridges[0].peak_pending_bytes <= 131072
    metrics = {"history_bytes": 8_000_000, "deltas": 10_000, "writes": len(writes),
               "cpu_seconds": time.process_time() - started, "loop_max_gap_seconds": max(gaps),
               "write_max_seconds": max(durations), "encoding_cpu_seconds": encoding,
               "peak_events": bridges[0].peak_pending_events, "peak_bytes": bridges[0].peak_pending_bytes}
    record_property("lifecycle_delivery_metrics", json.dumps(metrics))
    print("lifecycle_delivery_metrics=" + json.dumps(metrics))


@pytest.mark.asyncio
async def test_stop_revokes_pool_admission_and_preserves_accepted_request(task_note_material):
    from src import plain_chat_pool_queue as pool
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    seen = []

    async def execute(request, _state, _events):
        seen.append(request)
        return ChatExecutionResult(reply_text="finished", agent_label="Test")

    runner, states, _ = _runner(execute)
    states["run"].update({
        "status": "running", "shell_session_status": "queued_pool",
        "messages": [{"id": "accepted", "agent": "User", "text": "pool request"}],
    })
    pool.reset_for_tests()
    runner.retain_pool_request(ChatTurnRequest(
        run_id="run", text="pool request", agent_id="clutch-agent", model_id="chosen-model", client_message_id="accepted",
        task_note_materials=[task_note_material],
        expert_snapshot={"id": "expert", "name": "Accepted"},
        skill_invocations=("accepted/skill",),
    ))
    pool.enqueue_turn(pool.PoolQueuedTurn("run", "accepted"))
    try:
        await runner.stop("run", _Transport())
        await runner.stop("run", _Transport())
        assert pool.pool_queue_depth() == 0
        assert seen == []
        pending = runner._queue.snapshot("run")
        assert len(pending) == 1
        assert pending[0].client_message_id == "accepted"
        assert states["run"]["shell_session_status"] != "queued_pool"
        request = runner.prepare_continuation(
            ChatTurnRequest(run_id="run", text="continue"), "accepted",
        )
        assert request is not None
        await runner.run_turn(request, _Transport())
        assert len(seen) == 1
        assert seen[0].text == "pool request"
        assert seen[0].model_id == "chosen-model"
        assert seen[0].task_note_materials == [task_note_material]
        assert seen[0].expert_snapshot == {"id": "expert", "name": "Accepted"}
        assert seen[0].skill_invocations == ("accepted/skill",)
        assert not runner._queue.snapshot("run")
        assert [m["id"] for m in states["run"]["messages"] if m["agent"] == "User"] == ["accepted"]
        assert runner.prepare_continuation(
            ChatTurnRequest(run_id="run", text="continue"), "accepted",
        ) is None
    finally:
        pool.reset_for_tests()


@pytest.mark.asyncio
async def test_pool_wait_without_client_id_reuses_the_generated_user_receipt():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.hybrid_concurrency import HybridPlainChatRejected

    blocked = True
    seen = []

    async def execute(request, _state, events):
        await events.emit("chat_delivery_phase", "executing")
        if blocked:
            raise HybridPlainChatRejected("pool_full", "busy")
        seen.append(request)
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _ = _runner(execute)
    request = ChatTurnRequest(run_id="run", text="accepted without an id")
    with pytest.raises(HybridPlainChatRejected):
        await runner.run_turn(request, _Transport())
    assert states["run"]["chat_delivery_phase"] is None
    receipt = states["run"]["messages"][0]["id"]
    assert runner.retain_pool_request(request).client_message_id == receipt
    blocked = False
    await runner.run_turn(runner.pool_resume_request("run", receipt), _Transport())
    assert len(seen) == 1
    assert [m["id"] for m in states["run"]["messages"] if m["agent"] == "User"] == [receipt]


@pytest.mark.asyncio
@pytest.mark.parametrize("after_wait", ["capacity", "continue", "reorder", "new_input", "restart", "second_rejection"])
async def test_pool_wait_keeps_later_input_in_fifo_and_owns_each_reply(
    monkeypatch, task_note_material, after_wait,
):
    from unittest.mock import AsyncMock
    from src import main, plain_chat_pool_queue as pool
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.hybrid_concurrency import HybridPlainChatRejected

    blocked = True
    reject_b = after_wait == "second_rejection"
    seen = []

    async def execute(request, state, events):
        if blocked or (request.text == "B" and reject_b):
            raise HybridPlainChatRejected("pool_full", "synthetic capacity full")
        assert not state.get("pending_tool_steps")
        assert not state.get("model_requests")
        assert not state.get("subtasks")
        seen.append(request)
        await events.assistant_delta("checking " + request.text)
        await events.seal_assistant_block("narration")
        tool_id = "read-" + request.text
        await events.tool_step({"id": tool_id, "name": "read_file", "status": "running"})
        await events.tool_step({"id": tool_id, "name": "read_file", "status": "completed"})
        await events.assistant_delta("reply " + request.text)
        await events.seal_assistant_block("answer")
        return ChatExecutionResult(
            reply_text="reply " + request.text, agent_label="Test", runtime_engine="hybrid",
            state_patch={"shell_session_status": "ready", **pool.clear_pool_queue_state_patch()},
        )

    runner, states, _ = _runner(execute)
    monkeypatch.setenv("CLUTCH_RUNTIME_MODE", "hybrid")
    monkeypatch.setattr(main, "_get_chat_runner", lambda: runner)
    monkeypatch.setattr(main, "_get_or_create_run", lambda rid: states[rid])
    monkeypatch.setattr(main, "_commit_run_state", lambda rid, state, **_: states.__setitem__(rid, state))
    monkeypatch.setattr(main, "_companion_model_label", lambda *_: "Test")
    monkeypatch.setattr(main, "_companion_engine_mode", lambda *_: "direct_api")
    monkeypatch.setattr("src.run_state_store.sync_run_state_from_disk", lambda rid, _: states[rid])
    monkeypatch.setattr(pool, "_pool_blocker_snapshots", lambda: [])
    monkeypatch.setattr(pool, "schedule_pool_drain", AsyncMock())
    # Only Skill lookup is external; use the original acceptance, Runner and queues.
    monkeypatch.setattr("src.agent_skills.resolve_user_skill_invocations", lambda keys: tuple(keys or ()))
    ws = main._NullWebSocket()
    pool.reset_for_tests()
    try:
        await main._handle_plain_chat(
            ws, "run", states["run"], "A", client_message_id="A",
            scenario="handoff", continue_from="source-run", handoff_summary="accepted summary",
            goal_objective="accepted goal", session_model_id="A-model",
            expert_snapshot={"id": "A-expert"}, skill_invocations=["accepted/A"],
            task_note_materials=[task_note_material],
        )
        await main._handle_plain_chat(
            ws, "run", states["run"], "B", client_message_id="B",
            session_model_id="B-model", expert_snapshot={"id": "B-expert"},
            task_note_materials=[task_note_material], skill_invocations=["accepted/B"],
        )
        assert [m["id"] for m in states["run"]["messages"] if m["agent"] == "User"] == ["A"]
        assert [item.client_message_id for item in runner._queue.snapshot("run")] == ["A", "B"]
        assert states["run"]["assistant_stream"]["turn_id"] == "A"
        assert runner._queue.cancel("run", "A") is False
        assert runner._queue.reorder("run", ["B"]) is True
        if after_wait not in {"capacity", "second_rejection"}:
            if after_wait == "restart":
                from src.run_state_store import save_run_state
                from src.run_state_runtime import get_or_create_run
                save_run_state(states["run"])
                pool.reset_for_tests()
                main._run_states.clear()
                monkeypatch.setattr("src.session_paths.require_clutch_session", lambda _: None)
                recovered = get_or_create_run("run")
                runner, new_states, _ = _runner(execute)
                states = new_states
                states["run"] = recovered
                assert recovered["status"] == "idle"
                assert recovered["awaiting_continue"] is True
                assert recovered["shell_session_status"] != "queued_pool"
            else:
                await runner.stop("run", _Transport())
            assert pool.pool_queue_depth() == 0
            assert [item.client_message_id for item in runner._queue.snapshot("run")] == ["A", "B"]
            blocked = False
            await pool._drain_pool_queue()
            assert seen == []  # Capacity alone must not revoke the user's Stop.
            if after_wait == "new_input":
                await runner.run_turn(ChatTurnRequest(run_id="run", text="C", client_message_id="C"), _Transport())
            else:
                if after_wait == "reorder":
                    runner._queue.reorder("run", ["B", "A"])
                resume = runner.prepare_continuation(
                    ChatTurnRequest(run_id="run", text="continue"),
                    "B" if after_wait == "reorder" else "A",
                )
                await runner.run_turn(resume, _Transport())
        else:
            blocked = False
            item = pool.withdraw_turn("run")
            assert item is not None
            await main._resume_pool_queued_turn(item, ws)
            if after_wait == "second_rejection":
                assert [request.text for request in seen] == ["A"]
                assert [item.client_message_id for item in runner._queue.snapshot("run")] == ["B"]
                reject_b = False
                await main._resume_pool_queued_turn(pool.withdraw_turn("run"), ws)
        order = ["B", "A"] if after_wait == "reorder" else ["C", "A", "B"] if after_wait == "new_input" else ["A", "B"]
        assert [request.text for request in seen] == order
        request_a = next(request for request in seen if request.text == "A")
        assert (request_a.scenario, request_a.continue_from, request_a.handoff_summary,
                request_a.goal_objective) == ("handoff", "source-run", "accepted summary", "accepted goal")
        assert request_a.model_id == "A-model"
        assert request_a.expert_snapshot == {"id": "A-expert"}
        assert request_a.skill_invocations == ("accepted/A",)
        assert request_a.task_note_materials == [task_note_material]
        request_b = next(request for request in seen if request.text == "B")
        assert request_b.model_id == "B-model"
        assert request_b.expert_snapshot == {"id": "B-expert"}
        assert request_b.task_note_materials == [task_note_material]
        assert request_b.skill_invocations == ("accepted/B",)
        assert [m["id"] for m in states["run"]["messages"] if m["agent"] == "User"] == (
            ["A", "C", "B"] if after_wait == "new_input" else ["A", "B"]
        )
        assert [(m["text"], m["turnId"]) for m in states["run"]["messages"] if m["agent"] == "Test"] == [
            ("reply " + item, item) for item in order
        ]
        for message in states["run"]["messages"]:
            if message["agent"] != "Test":
                continue
            tool_id = "read-" + message["turnId"]
            assert [step["id"] for step in message["toolSteps"]] == [tool_id]
            assert [block["toolStepId"] for block in message["contentBlocks"] if block["kind"] == "tool"] == [tool_id]
        assert runner.prepare_continuation(ChatTurnRequest(run_id="run", text="continue"), "B") is None
        await runner.run_turn(ChatTurnRequest(run_id="run", text="B", client_message_id="B"), _Transport())
        assert [request.text for request in seen] == order
        assert runner._queue.snapshot("run") == []
        assert pool.pool_queue_depth() == 0
        assert states["run"]["shell_session_status"] == "ready"
        assert states["run"]["shell_pool_queue_position"] == 0
        assert not states["run"]["awaiting_continue"]
        from src.run_state_store import save_run_state
        from src.run_state_runtime import get_or_create_run
        save_run_state(states["run"])
        main._run_states.clear()
        monkeypatch.setattr("src.session_paths.require_clutch_session", lambda _: None)
        assert not get_or_create_run("run")["awaiting_continue"]
    finally:
        pool.reset_for_tests()


@pytest.mark.asyncio
async def test_pool_resumed_running_turn_does_not_block_pending_reorder():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    started, release = asyncio.Event(), asyncio.Event()
    executed = []

    async def execute(request, state, events):
        executed.append(request.text)
        if request.text == "A":
            started.set()
            await release.wait()
        return ChatExecutionResult(reply_text=request.text, agent_label="Test")

    runner, states, _ = _runner(execute)
    states["run"].update(shell_session_status="queued_pool", assistant_stream={"turn_id": "A"})
    for text in ["A", "B", "C"]:
        runner._queue.enqueue("run", text=text, client_message_id=text)
    turn = asyncio.create_task(runner.run_turn(runner.pool_resume_request("run", "A"), _Transport()))
    await started.wait()
    try:
        assert [item.client_message_id for item in runner._queue.snapshot("run")] == ["B", "C"]
        assert runner._queue.reorder("run", ["C", "B"])
    finally:
        release.set()
        await turn
    assert executed == ["A", "C", "B"]


@pytest.mark.asyncio
async def test_continuation_rechecks_freeze_before_child_starts(monkeypatch):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest, ContinuationUnavailableError

    frozen = False
    seen = []

    async def execute(request, _state, _events):
        seen.append(request)
        return ChatExecutionResult(reply_text="must not run", agent_label="Test")

    runner, states, _ = _runner(execute)
    monkeypatch.setattr("src.session_guard.session_is_frozen", lambda _: frozen)
    states["run"]["awaiting_continue"] = True
    runner._queue.enqueue("run", text="retained", client_message_id="queued")
    request = runner.prepare_continuation(ChatTurnRequest(run_id="run", text="continue"))
    resumed = asyncio.create_task(runner.run_turn(request, _Transport()))
    await asyncio.sleep(0)  # Owner claimed, but the child has not started.
    frozen = True
    with pytest.raises(ContinuationUnavailableError, match="冻结"):
        await resumed
    assert seen == []
    assert states["run"]["messages"] == []
    assert [item.client_message_id for item in runner._queue.snapshot("run")] == ["queued"]
    with pytest.raises(ContinuationUnavailableError, match="冻结"):
        runner.prepare_continuation(ChatTurnRequest(run_id="run", text="continue"))


@pytest.mark.asyncio
async def test_parked_pool_and_new_steer_stop_continue_keep_both_receipts_once():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    executed = []

    async def execute(request, _state, _events):
        executed.append(request)
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _ = _runner(execute)
    states["run"]["messages"] = [{"id": "accepted", "agent": "User", "text": "pool request"}]
    runner._queue.enqueue("run", text="pool request", client_message_id="accepted", persist_user=False)
    outcome = runner._queue.steer_into_active(
        "run", text="new requirement", client_message_id="new-input", consumer=lambda _item: True,
    )
    accepted, item = outcome.accepted, outcome.item
    assert accepted and item.persist_user
    await runner.stop("run", _Transport())
    request = runner.prepare_continuation(ChatTurnRequest(run_id="run", text="continue"), "new-input")
    transport = _Transport()
    await runner.run_turn(request, transport)
    assert not transport.errors
    assert [request.text for request in executed] == ["pool request\n\nnew requirement"]
    users = [item for item in states["run"]["messages"] if item["agent"] == "User"]
    assert [item["id"] for item in users] == ["accepted", "new-input"]
    assert users[-1]["text"] == "pool request\n\nnew requirement"
    await runner.run_turn(ChatTurnRequest(run_id="run", text="new requirement", client_message_id="new-input"), transport)
    assert len(executed) == 1
    assert not runner._queue.snapshot("run")


@pytest.mark.asyncio
async def test_unconsumed_expert_offer_continues_each_original_input_once(task_note_material):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    executed = []

    async def execute(request, _state, _events):
        executed.append((request.client_message_id, request.expert_snapshot["id"],
                         request.model_snapshot["id"], request.task_note_materials))
        return ChatExecutionResult(reply_text="已核对", agent_label="Test")

    runner, states, _ = _runner(execute)
    for key in ["one", "two"]:
        runner._queue.enqueue("run", text=key, client_message_id=key, expert_snapshot={"id": "B", "profileKind": "expert"},
                              model_id=key, model_snapshot={"id": key, "name": key},
                              task_note_materials=[task_note_material] if key == "two" else [])
    receipt = runner._queue.steer_into_active("run", text="", client_message_id="click", consumer=lambda _: True,
                                             expert_snapshot={"id": "A"}, model_snapshot={"id": "active"}, model_id="active")
    assert receipt.item.expert_snapshot["id"] == "A"
    await runner.stop("run", _Transport())
    request = runner.prepare_continuation(ChatTurnRequest(run_id="run", text="continue"), "one")
    transport = _Transport()
    await runner.run_turn(request, transport)
    assert not transport.errors
    assert executed == [("one", "B", "one", []), ("two", "B", "two", [task_note_material])]
    assert [(m["id"], m["text"]) for m in states["run"]["messages"] if m["agent"] == "User"] == [("one", "one"), ("two", "two")]
    assert runner._queue.was_consumed("run", "click")
    assert not runner._queue.snapshot("run")


@pytest.mark.asyncio
@pytest.mark.parametrize("frozen", [False, True])
async def test_pool_resume_rechecks_stop_or_freeze_before_child_starts(monkeypatch, frozen):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    seen = []

    async def execute(request, _state, _events):
        seen.append(request)
        return ChatExecutionResult(reply_text="must not run", agent_label="Test")

    runner, states, _ = _runner(execute)
    states["run"]["messages"] = [{"id": "accepted", "agent": "User", "text": "pool"}]
    monkeypatch.setattr("src.session_guard.session_is_frozen", lambda _run_id: frozen)
    resume = asyncio.create_task(runner.run_turn(ChatTurnRequest(
        run_id="run", text="pool", client_message_id="accepted", model_id="chosen",
        persist_user=False, pool_resume=True,
    ), _Transport()))
    await asyncio.sleep(0)  # run_turn has claimed the child; it has not started.
    if not frozen:
        states["run"]["awaiting_continue"] = True
    await resume
    assert seen == []
    assert [item.text for item in runner._queue.snapshot("run")] == ["pool"]


@pytest.mark.asyncio
async def test_explicit_queue_continue_retry_never_advances_another_item():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest, ContinuationUnavailableError

    seen = []

    async def execute(request, _state, _events):
        seen.append(request.text)
        return ChatExecutionResult(reply_text="paused again", agent_label="Test",
                                   state_patch={"awaiting_continue": True})

    runner, states, _ = _runner(execute)
    states["run"]["awaiting_continue"] = True
    for item in ["first", "next"]:
        runner._queue.enqueue("run", text=item, client_message_id=item)
    fallback = ChatTurnRequest(run_id="run", text="generic continue")
    with pytest.raises(ContinuationUnavailableError, match="队列已变化"):
        runner.prepare_continuation(fallback, "next")
    await runner.run_turn(runner.prepare_continuation(fallback, "first"), _Transport())
    assert runner.prepare_continuation(fallback, "first") is None
    with pytest.raises(ContinuationUnavailableError, match="队列已变化"):
        runner.prepare_continuation(fallback, "cancelled")
    assert seen == ["first"]
    assert [item.text for item in runner._queue.snapshot("run")] == ["next"]
    assert [item["text"] for item in states["run"]["messages"] if item["agent"] == "User"] == ["first"]


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["cancel", "reorder"])
@pytest.mark.parametrize("boundary", ["prepared", "scheduled"])
async def test_queue_continue_rechecks_target_at_user_receipt(change, boundary):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest, ContinuationUnavailableError

    executed = []

    async def execute(request, _state, _events):
        executed.append(request.text)
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, hooks = _runner(execute)
    states["run"]["awaiting_continue"] = True
    for item in ["first", "next"]:
        runner._queue.enqueue("run", text=item, client_message_id=item)
    request = runner.prepare_continuation(
        ChatTurnRequest(run_id="run", text="generic continue"), "first",
    )
    changed = []

    def change_queue():
        changed.append(
            runner._queue.cancel("run", "first") if change == "cancel"
            else runner._queue.reorder("run", ["next", "first"])
        )

    if boundary == "prepared":
        change_queue()
    else:
        # Runs after run_turn claims the operation, before its child can commit
        # the User receipt. No timers, threads or real session data are involved.
        asyncio.get_running_loop().call_soon(change_queue)
    with pytest.raises(ContinuationUnavailableError, match="队列已变化"):
        await runner.run_turn(request, _Transport())
    assert changed == [True]
    assert executed == []
    assert states["run"]["messages"] == []
    assert states["run"]["awaiting_continue"] is True
    assert hooks.activities == []
    assert "run" not in runner._active
    assert [item.client_message_id for item in runner._queue.snapshot("run")] == (
        ["next"] if change == "cancel" else ["next", "first"]
    )


@pytest.mark.asyncio
async def test_skill_provenance_reaches_canonical_user_and_durable_retry(monkeypatch):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    seen = []

    async def execute(request, _state, _events):
        seen.append(request.skill_invocations)
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _ = _runner(execute)
    runner._queue.enqueue("run", text="原输入", client_message_id="queued",
                          skill_invocations=("accepted/evidence",))
    monkeypatch.setattr("src.agent_skills.resolve_user_skill_invocations",
                        lambda _keys: pytest.fail("retry must not resolve a changed catalog"))
    request = runner.accept_user_skill_invocations(
        ChatTurnRequest(run_id="run", text="retry /skill:other/method", client_message_id="queued"),
        ["other/method"],
    )
    await runner.run_turn(request, _Transport())
    assert seen == [("accepted/evidence",)]
    user = next(message for message in states["run"]["messages"] if message["agent"] == "User")
    assert user["text"] == "原输入"
    assert user["skill_invocations"] == ["accepted/evidence"]


@pytest.mark.asyncio
@pytest.mark.parametrize("decision", ["approve", "revise"])
async def test_approval_resume_keeps_accepted_model(decision):
    from src.chat_runner import ChatExecutionResult

    seen = []

    async def execute(request, _state, _events):
        seen.append(request.model_id)
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, _, _ = _runner(execute)
    await runner.resolve_approval(
        "run", _Transport(), decision=decision, instructions="调整",
        pending={**_pending_approval(), "model_id": "accepted-model"},
    )
    assert seen == ["accepted-model"]


@pytest.mark.asyncio
@pytest.mark.parametrize("decision", ["approve", "revise"])
async def test_approval_resume_keeps_skill_provenance_not_model_user_invoked(decision):
    from src.chat_runner import ChatExecutionResult

    seen = []

    async def execute(request, _state, _events):
        seen.append(request.skill_invocations)
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, _, _ = _runner(execute)
    pending = {**_pending_approval(), "skill_invocations": ["accepted/evidence"]}
    pending["func_args"]["userInvoked"] = True
    await runner.resolve_approval("run", _Transport(), decision=decision,
                                  instructions="调整" if decision == "revise" else "", pending=pending)
    assert seen == [("accepted/evidence",)]


@pytest.mark.asyncio
async def test_active_skill_provenance_changes_only_when_steer_is_consumed():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(request, _state, events):
        runner._queue.steer_into_active(
            "run", text="新增", client_message_id="steer", consumer=lambda _: True,
            skill_invocations=("accepted/review",),
        )
        assert runner.active_skill_invocations("run") == ("accepted/evidence",)
        assert await events.injected("错误正文", "steer", require_queued=True) is False
        assert runner.active_skill_invocations("run") == ("accepted/evidence",)
        assert await events.injected("新增", "steer", require_queued=True) is True
        assert runner.active_skill_invocations("run") == ("accepted/evidence", "accepted/review")
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _ = _runner(execute)
    transport = _Transport()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="核对",
                                         skill_invocations=("accepted/evidence",)), transport)
    assert not transport.errors
    assert states["run"]["messages"][1]["skill_invocations"] == ["accepted/review"]
    assert runner.active_skill_invocations("run") is None


@pytest.mark.asyncio
async def test_plain_send_reports_missing_skill_without_calling_model_or_persisting_user(tmp_path, monkeypatch):
    from unittest.mock import AsyncMock
    from src import main
    from src.skills_storage import save_registry

    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    save_registry(mounted_directories=[], skills=[])
    execute = AsyncMock()
    runner, states, _ = _runner(execute)
    error = AsyncMock()
    monkeypatch.setattr(main, "_get_chat_runner", lambda: runner)
    monkeypatch.setattr(main, "_get_or_create_run", lambda run_id: states[run_id])
    monkeypatch.setattr(main, "_send_error_event", error)
    monkeypatch.setattr(main, "_companion_model_label", lambda *_: "test")
    monkeypatch.setattr(main, "_companion_engine_mode", lambda *_: "test")
    result = await main._handle_plain_chat(
        object(), "run", states["run"], "请核对", client_message_id="u1",
        skill_invocations=["missing/evidence"],
    )
    execute.assert_not_awaited()
    assert result["messages"] == []
    assert error.await_args.kwargs["code"] == "skill_unavailable"
    assert error.await_args.kwargs["request_id"] == "u1"



@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["completed", "failed", "cancelled"])
async def test_runner_retains_actual_loop_steps_without_inventing_a_bubble(ending):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest, RunnerLifecycleEvents
    from src.run_state_store import load_run_state, save_run_state

    ready = asyncio.Event()

    async def execute(request, state, events):
        await events.emit("loop_step", 1)
        assert states["run"]["assistant_stream"]["execution_steps"] == 1
        if ending != "cancelled":
            await events.assistant_delta("actual partial")
            await events.emit("loop_step", 2)
            await events.reset_assistant_draft()
            assert states["run"]["assistant_stream"]["execution_steps"] == 2
        ready.set()
        if ending == "failed":
            raise RuntimeError("actual failure")
        if ending == "cancelled":
            await asyncio.Event().wait()
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _ = _runner(execute)
    transport = _Transport()
    task = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="test"), transport))
    if ending == "cancelled":
        await asyncio.wait_for(ready.wait(), 2)
        await runner.stop("run", transport)
    await task
    save_run_state(states["run"])
    restored = load_run_state("run")
    owners = [message for message in restored["messages"] if "executionSteps" in message]
    assert len(owners) == 1
    assert owners[0]["executionSteps"] == (1 if ending == "cancelled" else 2)
    assert owners[0].get("turnId") or owners[0].get("executionTurnId")
    assert "execution_steps" not in restored["assistant_stream"]
    if ending == "cancelled":
        assert len(restored["messages"]) == 1
        assert "turnId" not in owners[0]
    if ending == "failed":
        assert restored["status"] == "failed"

    resumed = RunnerLifecycleEvents.from_state(transport.state_patch, {
        **restored, "assistant_stream": {"turn_id": "resume", "last_seq": 9, "blocks": [], "execution_steps": 3},
    })
    await resumed.emit("loop_step", 4)
    await resumed.assistant_delta("resume")
    assert transport.patches[-1]["assistant_stream"]["execution_steps"] == 4


@pytest.mark.asyncio
async def test_steer_offer_keeps_the_original_shell_alive_until_it_returns(monkeypatch, tmp_path):
    from src import foreground_shell as fg, yunbao_inject

    runner, states, _ = _runner(None, workspace_path=str(tmp_path))
    monkeypatch.setattr(yunbao_inject, "get_backend_chat_queue", lambda: runner._queue)
    monkeypatch.setattr("src.chat_runtime_registry.get_chat_runner", lambda: runner)
    states["run"]["status"] = "running"
    foreground = fg.start_foreground("run", "exec sleep 30", str(tmp_path))
    yunbao_inject.mark_loop_active("run", True)
    try:
        offered = runner._queue.steer_into_active(
            "run", text="supplement", client_message_id="followup",
            consumer=lambda item: yunbao_inject.push_injected(
                "run", item.text, client_message_id=item.client_message_id,
            ),
        )
        assert offered.status == "accepted"
        assert foreground.proc.poll() is None
        assert fg.get_foreground("run") is not None
        assert yunbao_inject.drain_injected("run")[0]["client_message_id"] == "followup"
        assert not states["run"]["messages"]  # Offer/poll is not consumption.
    finally:
        yunbao_inject.mark_loop_active("run", False)
        fg.stop_foreground("run")


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["completed", "failed", "approval", "stopped"])
async def test_delivery_phase_is_transient_across_every_terminal_boundary(ending):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    ready = asyncio.Event()

    async def execute(request, state, events):
        assert state.get("chat_delivery_phase") is None
        await events.emit("chat_delivery_phase", "executing")
        assert states["run"]["chat_delivery_phase"] == "executing"
        await events.reasoning("real work")
        await events.emit("chat_delivery_phase", "settling")
        assert states["run"]["chat_delivery_phase"] == "settling"
        ready.set()
        if ending == "stopped":
            await asyncio.Event().wait()
        if ending == "failed":
            raise RuntimeError("delivery failure")
        return ChatExecutionResult(
            reply_text="done", agent_label="Test",
            approval_required={"kind": "tool", "tool_name": "fixture"} if ending == "approval" else None,
            state_patch={"chat_delivery_phase": "executing"},
        )

    runner, states, _ = _runner(execute)
    states["run"]["chat_delivery_phase"] = "settling"
    transport = _Transport()
    task = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="fixture"), transport))
    if ending == "stopped":
        await asyncio.wait_for(ready.wait(), 2)
        await runner.stop("run", transport)
    await task
    assert states["run"]["chat_delivery_phase"] is None
    assert transport.patches[-1]["chat_delivery_phase"] is None
    assert states["run"]["chat_steer_available"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("fails", [False, True])
async def test_runner_owns_current_turn_steer_projection_and_resets_it(fails):
    from src.chat_runner import ChatTurnRequest, ChatExecutionResult

    async def execute(request, state, events):
        assert state["chat_steer_available"] is False
        await events.emit("chat_steer_available", True)
        assert states["run"]["chat_steer_available"] is True
        if fails:
            raise RuntimeError("fixture failure")
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _hooks = _runner(execute)
    transport = _Transport()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="check"), transport)
    assert any(patch.get("chat_steer_available") is True for patch in transport.patches)
    assert states["run"]["chat_steer_available"] is False
    assert transport.patches[-1]["chat_steer_available"] is False


@pytest.mark.asyncio
async def test_expert_selection_during_turn_does_not_change_accepted_fifo_roles():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    started, finish = asyncio.Event(), asyncio.Event()
    seen = []
    role_a = {"id": "a", "name": "A", "markdownDoc": "ACCEPTED"}
    role_b = {"id": "b", "name": "B", "markdownDoc": "NEXT"}

    async def execute(request, state, events):
        seen.append(request.expert_snapshot)
        if len(seen) == 1:
            started.set()
            await finish.wait()
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _ = _runner(execute)
    states["run"]["selected_expert_id"] = "a"
    transport = _Transport()
    task = asyncio.create_task(runner.run_turn(ChatTurnRequest(
        run_id="run", text="first", client_message_id="first", expert_snapshot=role_a,
    ), transport))
    await started.wait()
    states["run"]["selected_expert_id"] = "b"
    await runner.run_turn(ChatTurnRequest(
        run_id="run", text="second", client_message_id="second", expert_snapshot=role_b,
    ), transport)
    role_b["markdownDoc"] = "EDITED_AFTER_ACCEPTANCE"
    finish.set()
    await task
    assert [role["markdownDoc"] for role in seen] == ["ACCEPTED", "NEXT"]
    assert states["run"]["selected_expert_id"] == "b"


@pytest.mark.asyncio
@pytest.mark.parametrize("decision", ["approve", "revise"])
async def test_expert_approval_resume_uses_accepted_role_not_new_selection(decision):
    from src.chat_runner import ChatExecutionResult

    seen = []

    async def execute(request, _state, _events):
        seen.append(request.expert_snapshot)
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _ = _runner(execute)
    states["run"]["selected_expert_id"] = "b"
    pending = {**_pending_approval(), "expert_snapshot": {"id": "a", "markdownDoc": "ORIGINAL"}}
    await runner.resolve_approval("run", _Transport(), decision=decision,
                                  instructions="调整" if decision == "revise" else "", pending=pending)
    assert seen == [pending["expert_snapshot"]]
    assert states["run"]["selected_expert_id"] == "b"


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["completed", "failed", "cancelled", "awaiting_human", "incomplete"])
async def test_companion_activity_reports_real_outcome_not_finally_success(ending):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    started = asyncio.Event()

    async def execute(request, state, events):
        started.set()
        if ending == "failed":
            raise RuntimeError("execution failed")
        if ending == "cancelled":
            await asyncio.Event().wait()
        if ending == "incomplete":
            await events.run_stats({"tool_steps": 3, "stop_reason": "tool_failure_fuse"})
        return ChatExecutionResult(
            reply_text="reply", agent_label="Test",
            approval_required={"kind": "tool", "func_name": "write"} if ending == "awaiting_human" else None,
        )

    runner, _, hooks = _runner(execute)
    turn = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="test"), _Transport()))
    await started.wait()
    if ending == "cancelled":
        await runner.stop("run")
    await turn
    start, finish = hooks.activity_payloads
    assert start["run_id"] == finish["run_id"] == "run"
    assert start["turn_id"] == finish["turn_id"]
    assert start["turn_id"]
    assert finish["outcome"] == ending


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["completed", "failed", "cancelled", "awaiting_human", "incomplete"])
async def test_companion_keeps_working_until_last_concurrent_turn_ends(ending):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    started = {key: asyncio.Event() for key in ("run", "other")}
    release = {key: asyncio.Event() for key in started}

    async def execute(request, state, events):
        started[request.run_id].set()
        await release[request.run_id].wait()
        if request.run_id == "run":
            if ending == "failed":
                raise RuntimeError("first run failed")
            if ending == "incomplete":
                await events.run_stats({"stop_reason": "tool_failure_fuse"})
        return ChatExecutionResult(
            reply_text="reply", agent_label="Test",
            approval_required={"kind": "tool", "func_name": "write"}
            if request.run_id == "run" and ending == "awaiting_human" else None,
        )

    runner, states, hooks = _runner(execute)
    states["other"] = initial_state("other")
    # Persisted status without a live Runner owner is not another running task.
    states["stale"] = {**initial_state("stale"), "status": "running"}
    turns = {
        key: asyncio.create_task(runner.run_turn(
            ChatTurnRequest(run_id=key, text="test"), _Transport(),
        )) for key in started
    }
    await asyncio.gather(*(event.wait() for event in started.values()))
    try:
        if ending == "cancelled":
            await runner.stop("run")
        else:
            release["run"].set()
        await turns["run"]
        first_finish = hooks.activity_payloads[-1]
        assert first_finish["outcome"] == ending
        assert first_finish["other_running"] is True
    finally:
        for event in release.values():
            event.set()
        await asyncio.gather(*turns.values())
    assert hooks.activity_payloads[-1]["run_id"] == "other"
    assert hooks.activity_payloads[-1]["other_running"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("approval", [False, True])
async def test_companion_does_not_count_terminal_delivery_as_running(approval):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    waiting = asyncio.Event()
    delivered = asyncio.Event()

    class CompletingTransport(_Transport):
        async def state_patch(self, patch):
            await super().state_patch(patch)
            if patch.get("status") and patch["status"] != "running":
                waiting.set()
                await delivered.wait()

    async def execute(request, state, events):
        return ChatExecutionResult(
            reply_text="reply", agent_label="Test",
            approval_required={"kind": "tool", "func_name": "write"}
            if request.run_id == "other" and approval else None,
        )

    runner, states, hooks = _runner(execute)
    states["other"] = initial_state("other")
    other = asyncio.create_task(runner.run_turn(
        ChatTurnRequest(run_id="other", text="test"), CompletingTransport(),
    ))
    await waiting.wait()
    try:
        await runner.run_turn(ChatTurnRequest(run_id="run", text="test"), _Transport())
        assert hooks.activity_payloads[-1]["other_running"] is False
    finally:
        delivered.set()
        await other


@pytest.mark.asyncio
async def test_companion_does_not_resurrect_cancelled_producer_during_stop_cleanup():
    from dataclasses import replace

    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    started = asyncio.Event()
    cleaning = asyncio.Event()
    cleaned = asyncio.Event()

    async def execute(request, state, events):
        if request.run_id == "other":
            started.set()
            await asyncio.Event().wait()
        return ChatExecutionResult(reply_text="reply", agent_label="Test")

    async def interrupt(run_id):
        cleaning.set()
        await cleaned.wait()

    runner, states, hooks = _runner(execute)
    runner._deps = replace(runner._deps, interrupt=interrupt)
    states["other"] = initial_state("other")
    other = asyncio.create_task(runner.run_turn(
        ChatTurnRequest(run_id="other", text="test"), _Transport(),
    ))
    await started.wait()
    stopping = asyncio.create_task(runner.stop("other"))
    await cleaning.wait()
    try:
        await runner.run_turn(ChatTurnRequest(run_id="run", text="test"), _Transport())
        assert hooks.activity_payloads[-1]["other_running"] is False
    finally:
        cleaned.set()
        await asyncio.gather(other, stopping)


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["iteration_limit", "summary_failed", "tool_failure_fuse", "output_limit"])
async def test_stop_fact_drives_continue_without_parsing_answer_and_clears_next_turn(reason):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    calls = 0

    async def execute(request, state, events):
        nonlocal calls
        calls += 1
        if calls == 1:
            await events.run_stats({"tool_steps": 30, "stop_reason": reason})
        return ChatExecutionResult(reply_text="阶段结果", agent_label="Test")

    runner, states, _ = _runner(execute)
    transport = _Transport()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="first"), transport)
    assert states["run"]["awaiting_continue"] is True
    assert transport.patches[-1]["awaiting_continue"] is True
    first_reply = states["run"]["messages"][-1]["id"]
    await runner.run_turn(ChatTurnRequest(run_id="run", text="next"), transport)
    assert states["run"]["awaiting_continue"] is False
    assert first_reply in {row["id"] for row in states["run"]["messages"]}


@pytest.mark.asyncio
@pytest.mark.parametrize("partial", ["已读资料", ""])
async def test_output_limit_continuation_preserves_ordered_blocks_once(monkeypatch, partial):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.llm.http_complete import LLMOutputLimitError
    from src.llm.router import ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    lifecycle = []

    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("test", "Test", "custom", "test", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            kwargs["on_reasoning_delta"](f"思考片段{self.calls}")
            if self.calls == 1:
                if partial:
                    kwargs["on_text_delta"](partial)
                raise LLMOutputLimitError(partial, has_tool_calls=True)
            kwargs["on_text_delta"]("简短结果")
            return "简短结果"

    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    router = Router()

    async def execute(request, state, events):
        outcome = run_mcp_react_loop(
            messages=[], servers=[{"id": "clutch-tools", "virtual": True}], max_steps=3,
            callbacks=ReActLifecycleCallbacks(
                on_reasoning=lambda value: lifecycle.append(("reasoning", value)),
                on_assistant_delta=lambda value: lifecycle.append(("assistant_delta", value)),
                on_assistant_seal=lambda value: lifecycle.append(("assistant_seal", value)),
                on_run_stats=lambda value: lifecycle.append(("run_stats", value)),
            ),
        )
        for kind, value in lifecycle:
            await events.emit(kind, value)
        return ChatExecutionResult(reply_text=outcome.output, agent_label="Test")

    runner, states, _ = _runner(execute)
    transport = _Transport()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="explain"), transport)
    assert not transport.errors
    blocks = states["run"]["messages"][-1]["contentBlocks"]
    expected = [("thinking", "思考片段1")]
    if partial:
        expected.append(("narration", partial))
    expected += [("thinking", "思考片段2"), ("answer", "简短结果")]
    assert [(b["kind"], b.get("text")) for b in blocks] == expected
    assert len({b["id"] for b in blocks}) == len(blocks)


@pytest.mark.asyncio
async def test_output_limit_exception_has_original_continue_and_partial_error_projection():
    from src.chat_runner import ChatTurnRequest
    from src.llm.http_complete import LLMOutputLimitError

    async def execute(request, state, events):
        await events.assistant_delta("未完成片段")
        raise LLMOutputLimitError("未完成片段", has_tool_calls=False)

    runner, states, hooks = _runner(execute)
    transport = _Transport()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="test"), transport)
    assert states["run"]["awaiting_continue"] is True
    assert states["run"]["status"] == "failed"
    assert transport.errors[-1]["code"] == "output_limit"
    blocks = states["run"]["messages"][-1]["contentBlocks"]
    assert blocks[0]["text"] == "未完成片段"
    assert blocks[-1]["kind"] == "error"
    assert hooks.activity_payloads[-1]["outcome"] != "completed"


@pytest.mark.asyncio
@pytest.mark.parametrize("streamed", [False, True])
@pytest.mark.parametrize(("partial", "continuation", "expected"), [
    ("001 首段\n\n", "002 末段", "001 首段\n\n002 末段"),
    ("001 首段", "\n\n002 末段", "001 首段\n\n002 末段"),
    ('```json\n{"name":"前半', '后半"}\n```',
     '```json\n{"name":"前半后半"}\n```'),
])
async def test_text_only_limit_continuation_seals_one_complete_answer(
    monkeypatch, streamed, partial, continuation, expected,
):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.llm.http_complete import LLMOutputLimitError
    from src.llm.router import ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    lifecycle = []

    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("test", "Test", "custom", "test", "https://fixture.invalid",
                             capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            kwargs["on_reasoning_delta"](f"思考片段{self.calls}")
            if self.calls == 1:
                if streamed:
                    kwargs["on_text_delta"](partial)
                raise LLMOutputLimitError(partial, has_tool_calls=False)
            if streamed:
                kwargs["on_text_delta"](continuation)
                # HTTP adapters return stripped text; the real streamed seam
                # must not disappear when the final answer is persisted.
                return continuation.strip()
            return continuation

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)

    async def execute(request, state, events):
        outcome = run_mcp_react_loop(
            messages=[], servers=[{"id": "clutch-tools", "virtual": True}], max_steps=3,
            callbacks=ReActLifecycleCallbacks(
                on_reasoning=lambda value: lifecycle.append(("reasoning", value)),
                on_assistant_delta=lambda value: lifecycle.append(("assistant_delta", value)),
                on_assistant_seal=lambda value: lifecycle.append(("assistant_seal", value)),
                on_run_stats=lambda value: lifecycle.append(("run_stats", value)),
            ),
        )
        for kind, value in lifecycle:
            await events.emit(kind, value)
        return ChatExecutionResult(reply_text=outcome.output, agent_label="Test")

    runner, states, _ = _runner(execute)
    transport = _Transport()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="排版测试"), transport)
    assert not transport.errors
    reply = states["run"]["messages"][-1]
    assert reply["text"] == expected
    assert [(b["kind"], b.get("text")) for b in reply["contentBlocks"]] == [
        ("thinking", "思考片段1"), ("answer", partial),
        ("thinking", "思考片段2"), ("answer", continuation),
    ]
    reloaded = json.loads(json.dumps(states["run"]["messages"]))
    from src.chat_history import history_for_llm
    assert history_for_llm(reloaded, include_execution_receipts=False)[-1]["content"] == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("max_steps", [1, 3])
async def test_text_limit_exhaustion_retains_body_and_incomplete_status(monkeypatch, max_steps):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.llm.http_complete import LLMOutputLimitError
    from src.llm.router import ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    lifecycle = []

    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("test", "Test", "custom", "test", "https://fixture.invalid",
                             capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            partial = f"{self.calls:03d} 已有正文\n\n"
            kwargs["on_text_delta"](partial)
            raise LLMOutputLimitError(partial, has_tool_calls=False)

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)

    async def execute(request, state, events):
        outcome = run_mcp_react_loop(
            messages=[], servers=[{"id": "clutch-tools", "virtual": True}], max_steps=max_steps,
            callbacks=ReActLifecycleCallbacks(
                on_assistant_delta=lambda v: lifecycle.append(("assistant_delta", v)),
                on_assistant_seal=lambda v: lifecycle.append(("assistant_seal", v)),
                on_run_stats=lambda v: lifecycle.append(("run_stats", v)),
            ),
        )
        for kind, value in lifecycle:
            await events.emit(kind, value)
        return ChatExecutionResult(reply_text=outcome.output, agent_label="Test")

    runner, states, hooks = _runner(execute)
    result = await runner.run_turn(ChatTurnRequest(run_id="run", text="排版测试"), _Transport())
    reply = result["messages"][-1]
    assert router.calls == min(max_steps, 2)
    assert reply["text"].startswith("001 已有正文\n\n")
    for index in range(1, router.calls + 1):
        assert reply["text"].count(f"{index:03d} 已有正文") == 1
    assert "".join(b["text"] for b in reply["contentBlocks"] if b["kind"] == "answer") == reply["text"]
    assert "尚未完成" in reply["contentBlocks"][-1]["payload"]["message"]
    assert reply["contentBlocks"][-1]["kind"] == "error"
    assert result["awaiting_continue"] is True
    assert hooks.activity_payloads[-1]["outcome"] == "incomplete"
    assert result["assistant_stream"]["blocks"] == []


@pytest.mark.asyncio
@pytest.mark.parametrize("injection_call", [1, 2])
async def test_text_limit_steer_preserves_same_turn_answer_once(monkeypatch, injection_call):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.llm.http_complete import LLMOutputLimitError
    from src.llm.router import ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("test", "Test", "custom", "test", "https://fixture.invalid",
                             capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls == 1:
                kwargs["on_text_delta"]("001 已有正文\n\n")
                raise LLMOutputLimitError("001 已有正文\n\n", has_tool_calls=False)
            assert sum("后续用短段落" in str(m.get("content")) for m in messages) == int(self.calls > injection_call)
            text = f"{self.calls:03d} 接续正文\n\n"
            kwargs["on_text_delta"](text)
            return text.strip()

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)

    async def execute(request, state, events):
        loop = asyncio.get_running_loop()
        def dispatch(kind, value):
            return asyncio.run_coroutine_threadsafe(events.emit(kind, value), loop).result()
        def injected(text, message_id, materials):
            return asyncio.run_coroutine_threadsafe(
                events.injected(text, message_id, materials, require_queued=True), loop,
            ).result()
        polled = False
        def poll():
            nonlocal polled
            if router.calls == injection_call and not polled:
                polled = True
                return [{"text": "后续用短段落", "client_message_id": "steer", "task_note_materials": []}]
            return []
        runner._queue.enqueue("run", text="后续用短段落", client_message_id="steer", steer=True)
        outcome = await asyncio.to_thread(
            run_mcp_react_loop,
            messages=[], servers=[{"id": "clutch-tools", "virtual": True}], max_steps=3,
            poll_injected=poll, on_injected=injected,
            callbacks=ReActLifecycleCallbacks(
                on_assistant_delta=lambda v: dispatch("assistant_delta", v),
                on_assistant_seal=lambda v: dispatch("assistant_seal", v),
                on_run_stats=lambda v: dispatch("run_stats", v),
            ),
        )
        return ChatExecutionResult(reply_text=outcome.output, agent_label="Test")

    runner, states, hooks = _runner(execute)
    result = await runner.run_turn(ChatTurnRequest(run_id="run", text="排版测试"), _Transport())
    assert router.calls == injection_call + 1
    assert "".join(m["text"] for m in result["messages"] if m["agent"] != "User") == "001 已有正文\n\n" + "".join(
        f"{index:03d} 接续正文\n\n" for index in range(2, router.calls + 1)
    )
    assert sum(m["id"] == "steer" for m in result["messages"]) == 1
    assert not result["pending_chat_queue"]


@pytest.mark.asyncio
@pytest.mark.parametrize("streamed", [False, True])
@pytest.mark.parametrize("supplements", [1, 2])
@pytest.mark.parametrize("ending", ["completed", "failed", "cancelled"])
@pytest.mark.parametrize("same_reply", [False, True])
async def test_complete_answer_before_steer_survives_final_seal_and_reload(
    monkeypatch, streamed, supplements, ending, same_reply,
):
    import threading

    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.llm.router import ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    loop = asyncio.get_running_loop()
    ready = asyncio.Event()
    released = threading.Event()

    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("test", "Test", "custom", "test", "https://fixture.invalid",
                             capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls > 1:
                previous = "相同正文" if same_reply else f"完整回复{self.calls - 1}"
                assert any(m.get("content") == previous for m in messages)
                assert messages[-1]["role"] == "user"
                assert messages[-1]["content"] == f"补充{self.calls - 1}"
                assert messages[-1]["yunbao_input_sources"] == [{
                    "kind": "message", "id": f"steer-{self.calls - 1}",
                    "characters": len(messages[-1]["content"]),
                }]
                if ending == "failed" and self.calls > supplements:
                    raise RuntimeError("provider failed after accepting supplement")
                if ending == "cancelled" and self.calls > supplements:
                    loop.call_soon_threadsafe(ready.set)
                    assert released.wait(5), "Stop test did not release the provider"
                    raise asyncio.CancelledError()
            kwargs["on_reasoning_delta"](f"思考{self.calls}")
            text = "相同正文" if same_reply else f"完整回复{self.calls}"
            if streamed:
                kwargs["on_text_delta"](text)
            return text

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)

    async def execute(request, state, events):
        loop = asyncio.get_running_loop()

        def dispatch(kind, value):
            return asyncio.run_coroutine_threadsafe(events.emit(kind, value), loop).result()

        def injected(text, message_id, materials):
            return asyncio.run_coroutine_threadsafe(
                events.injected(text, message_id, materials, require_queued=True), loop,
            ).result()

        polled = set()

        def poll():
            call = router.calls
            if 1 <= call <= supplements and call not in polled:
                polled.add(call)
                return [{"text": f"补充{call}", "client_message_id": f"steer-{call}"}]
            return []

        for index in range(1, supplements + 1):
            runner._queue.enqueue("run", text=f"补充{index}",
                                  client_message_id=f"steer-{index}", steer=True)
        outcome = await asyncio.to_thread(
            run_mcp_react_loop, messages=[],
            servers=[{"id": "clutch-tools", "virtual": True}], max_steps=4,
            poll_injected=poll, on_injected=injected,
            callbacks=ReActLifecycleCallbacks(
                on_reasoning=lambda v: dispatch("reasoning", v),
                on_assistant_delta=lambda v: dispatch("assistant_delta", v),
                on_assistant_seal=lambda v: dispatch("assistant_seal", v),
            ),
        )
        return ChatExecutionResult(reply_text=outcome.output, agent_label="Test")

    runner, states, _ = _runner(execute)
    transport = _Transport()
    task = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="合成测试"), transport))
    if ending == "cancelled":
        try:
            await asyncio.wait_for(ready.wait(), 2)
            await runner.stop("run", transport)
        finally:
            released.set()
    await task
    # Stop owns the final persisted state after the cancelled child returns.
    result = states["run"]
    reply = result["messages"][-1]
    if ending == "completed":
        assert not transport.errors
        assert reply["text"] == ("相同正文" if same_reply else f"完整回复{supplements + 1}")
        assert not result["pending_chat_queue"]
        assert router.calls == supplements + 1
        for index in range(1, supplements + 1):
            assert sum(m["id"] == f"steer-{index}" for m in result["messages"]) == 1
    else:
        assert router.calls == supplements + 1
        assert result["status"] == ("failed" if ending == "failed" else "idle")
        assert len(result["pending_chat_queue"]) == 0
        assert sum(m["id"] == "steer-1" for m in result["messages"]) == 1
    from src.run_state_store import save_run_state, load_run_state
    from src.chat_history import history_for_llm

    save_run_state(result)
    reloaded = load_run_state("run")["messages"]
    expected_order = [("user", "合成测试")]
    expected_history = [("user", "合成测试")]
    completed = supplements + 1 if ending == "completed" else supplements
    for index in range(1, completed + 1):
        text = "相同正文" if same_reply else f"完整回复{index}"
        expected_order.extend([("thinking", f"思考{index}"), ("answer", text)])
        expected_history.append(("assistant", text))
        if index <= supplements:
            expected_order.append(("user", f"补充{index}"))
            expected_history.append(("user", f"补充{index}"))
    order = []
    segment_id = None
    for message in reloaded:
        if message["agent"] == "User":
            segment_id = message["id"]
            order.append(("user", message["text"]))
        else:
            assert message["turnId"] == segment_id
            assert message["executionTurnId"] == reloaded[0]["id"]
            order.extend((b["kind"], b["text"]) for b in message.get("contentBlocks", [])
                         if b["kind"] in {"thinking", "answer"})
    assert order == expected_order
    assert [(m["role"], m["content"]) for m in
            history_for_llm(reloaded, include_execution_receipts=False)] == expected_history


@pytest.mark.asyncio
async def test_permission_policy_fault_uses_original_failure_projection(monkeypatch):
    from src import main
    from src.chat_runner import ChatTurnRequest
    from src.permission_rules import PermissionRulesError

    async def fail_permission(*_args, **_kwargs):
        raise PermissionRulesError("permission-rules 读取失败；未执行命令")

    monkeypatch.setattr(main, "_llm_chat_reply_impl", fail_permission)

    async def execute(request, state, events):
        await events.assistant_delta("正在核对命令权限")
        await events.seal_assistant_block("narration")
        await events.tool_step({"id": "command", "name": "run_terminal_cmd", "status": "running"})
        return await main._llm_chat_reply(state, request.text, run_id=request.run_id)

    runner, states, hooks = _runner(execute)
    transport = _Transport()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="test"), transport)
    assert states["run"]["status"] == "failed"
    assert not runner._queue_can_drain(states["run"])
    assert transport.errors[-1]["code"] == "chat_reply_failed"
    blocks = states["run"]["messages"][-1]["contentBlocks"]
    assert blocks[-1]["kind"] == "error"
    assert "未执行命令" in str(blocks[-1])
    assert not any(block["kind"] == "answer" for block in blocks)
    assert states["run"]["messages"][-1]["toolSteps"][0]["status"] == "failed"
    assert hooks.activity_payloads[-1]["outcome"] != "completed"


@pytest.mark.asyncio
@pytest.mark.parametrize("engine", ["codex", "claude"])
async def test_subprocess_usage_reaches_runner_disk_and_original_diagnostics(monkeypatch, engine):
    import json
    import sys

    from src.adapters import cli_adapter
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.run_state_store import save_run_state, load_run_state
    from src.task_notes_sources import capture_note_diagnostics

    native_stream = cli_adapter._run_cli_streaming
    report = ({"type": "turn.completed", "usage": {"input_tokens": 8}}
              if engine == "codex" else
              {"type": "result", "subtype": "success", "result": "answer",
               "usage": {"input_tokens": 8}})
    body = (json.dumps({"type": "item.completed", "item": {
        "id": "answer", "type": "agent_message", "text": "answer",
    }}) + "\n" if engine == "codex" else "") + json.dumps(report)

    def local_process(_cmd, **kwargs):
        return native_stream([sys.executable, "-c", f"print({body!r})"], **kwargs)

    monkeypatch.setattr(cli_adapter, "_run_cli_streaming", local_process)

    async def execute(*args):
        if engine == "claude":
            from src.adapters.claude_cli_adapter import chat_claude_cli
            reply = await asyncio.to_thread(chat_claude_cli, "local fixture")
        else:
            reply = await asyncio.to_thread(cli_adapter.chat_generic_cli, "local fixture",
                                            binary="codex", extra_args=["exec", "--json"])
        return ChatExecutionResult(reply_text=reply, agent_label="Test")

    runner, states, _ = _runner(execute)
    await runner.run_turn(ChatTurnRequest(run_id="run", text="question"), _Transport())
    save_run_state(states["run"])
    restored = load_run_state("run")
    owners = [row["modelRequests"] for row in restored["messages"] if row.get("modelRequests")]
    assert len(owners) == 1
    assert len(owners[0]["cliTurns"]) == 1
    assert owners[0]["cliTurns"][0]["usage"] == {"inputTokens": 8}
    assert owners[0]["requests"] == []
    assert restored["messages"][-1]["text"] == "answer"
    diagnostics = capture_note_diagnostics(restored)
    assert [source.data["modelRequests"] for source in diagnostics.sources
            if source.data.get("modelRequests")] == owners


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["completed", "cancelled", "paused"])
@pytest.mark.parametrize("engine", ["codex", "claude"])
async def test_cli_totals_survive_original_runner_and_persistence(ending, engine):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.llm.context_usage import begin_cli_turn
    from src.run_state_store import save_run_state, load_run_state
    from src.task_notes_sources import capture_note_diagnostics

    ready = asyncio.Event()
    updates = []
    model_usage = {"scope": "cli_call_snapshot", "items": [{"model": "main-and-child",
                    "usage": {"inputTokens": 250, "outputTokens": 12}}], "omittedModels": 0}

    async def execute(*args):
        update = begin_cli_turn(f"shell-{len(updates)}", engine)
        updates.append(update)
        if engine == "claude":
            update({"inputMessage": {"messageId": "same-id-across-invocations", "usage": {"inputTokens": 45}}})
        if ending != "cancelled":
            update({"outcome": "reported_completed", "usage": {"inputTokens": 100},
                    **({"modelUsage": model_usage} if engine == "claude" else {})})
        ready.set()
        if ending == "cancelled":
            await asyncio.Event().wait()
        return ChatExecutionResult(reply_text="answer", agent_label="Test",
            approval_required={"kind": "tool", "func_name": "write"} if ending == "paused" and len(updates) == 1 else None)

    runner, states, _ = _runner(execute)
    transport = _Transport()
    task = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="hello"), transport))
    if ending == "cancelled":
        await asyncio.wait_for(ready.wait(), 2)
        await runner.stop("run", transport)
    await task
    save_run_state(states["run"])
    restored = load_run_state("run")
    if ending == "paused":
        assert restored["pending_model_requests"]["cliTurns"][0]["id"] == "shell-0"
        states["run"] = restored
        await runner.run_turn(ChatTurnRequest(run_id="run", text="resume", persist_user=False), transport)
        save_run_state(states["run"])
        restored = load_run_state("run")
    owners = [m["modelRequests"] for m in restored["messages"] if m.get("modelRequests")]
    assert len(owners) == 1
    assert not restored.get("pending_model_requests")
    assert owners[0]["requests"] == []
    assert len(owners[0]["cliTurns"]) == (2 if ending == "paused" else 1)
    if engine == "claude":
        for turn in owners[0]["cliTurns"]:
            assert turn["inputMessages"]["items"] == [{"messageId": "same-id-across-invocations", "usage": {"inputTokens": 45}}]
            if ending == "cancelled":
                assert "modelUsage" not in turn
            else:
                assert turn["modelUsage"] == model_usage
    updates[0]({"outcome": "reported_failed", "usage": {"inputTokens": 999}})
    assert owners[0]["cliTurns"][0]["usage"] == (None if ending == "cancelled" else {"inputTokens": 100})
    diagnostics = capture_note_diagnostics(restored)
    assert [s.data["modelRequests"] for s in diagnostics.sources if s.data.get("modelRequests")] == owners
    assert diagnostics.availability.request_usage == "unavailable"


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["completed", "failed", "cancelled", "paused", "rejected"])
@pytest.mark.parametrize("source_kind", ["task_record", "prompt_layer", "compaction"])
@pytest.mark.parametrize("protocol", ["openai", "ollama"])
async def test_request_metadata_survives_turn_end_and_original_persistence(monkeypatch, ending, source_kind, protocol):
    import io
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.llm.http_complete import http_chat_complete
    from src.adapters.ollama_adapter import chat_ollama
    from src.run_state_store import save_run_state, load_run_state
    from src.task_notes_sources import capture_note_diagnostics

    ready = asyncio.Event()
    calls = 0
    wire = b'{"choices":[{"finish_reason":"stop","message":{"content":"answer"}}],"usage":{"prompt_tokens":10,"completion_tokens":2}}'
    if protocol == "ollama":
        wire = b'{"message":{"content":"answer"},"done":true,"prompt_eval_count":10,"eval_count":2}'
    # One body must be identical through iteration and read(); an empty mock
    # iterator previously passed only because it triggered a second request.
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **k: io.BytesIO(wire))

    source = {"kind": source_kind, "id": "selection-one", "characters": 4}
    if source_kind == "prompt_layer":
        source["components"] = {"items": [
            {"kind": "rule_file", "id": "AGENTS.md", "characters": 2, "truncated": True},
        ], "omitted": 1}

    async def execute(*args):
        nonlocal calls
        calls += 1
        messages = [{
            "role": "user", "content": "固定来源",
            "yunbao_input_sources": [source],
        }]
        if protocol == "ollama":
            await asyncio.to_thread(chat_ollama, "固定来源", model="model", history=messages)
        else:
            await asyncio.to_thread(
                http_chat_complete, provider_id="custom", base_url="http://local.test",
                api_model="model", api_key="secret", messages=messages,
            )
        ready.set()
        if ending == "failed":
            raise RuntimeError("later tool failed")
        if ending == "cancelled":
            await asyncio.Event().wait()
        return ChatExecutionResult(
            reply_text="answer", agent_label="Test",
            approval_required={"kind": "tool", "func_name": "write"} if ending in {"paused", "rejected"} and calls == 1 else None,
        )

    runner, states, _ = _runner(execute)
    transport = _Transport()
    task = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="hello"), transport))
    if ending == "cancelled":
        await asyncio.wait_for(ready.wait(), 2)
        await runner.stop("run", transport)
    await task
    if ending == "rejected":
        await runner.reject_approval("run", transport, reason="declined")
    save_run_state(states["run"])
    restored = load_run_state("run")
    if ending == "paused":
        measured = restored.get("pending_model_requests")
    else:
        owners = [message["modelRequests"] for message in restored["messages"] if message.get("modelRequests")]
        assert len(owners) == 1, "One original message owns the turn measurement"
        measured = owners[0]
        assert not restored.get("pending_model_requests")
    assert measured, "Request metadata was lost at the Runner/persistence boundary"
    assert len(measured["requests"]) == 1
    request = measured["requests"][0]
    assert request["purpose"] == "chat"
    assert request["inputComposition"]["sources"]["items"] == [
        {**source, "messageIndex": 0},
    ]
    assert request["attempts"][-1]["usage"]["inputTokens"] == 10
    assert request["attempts"][-1]["usage"]["format"] == protocol
    assert request["inputComposition"]["parts"] == [
        {"kind": "user", "items": 1, "characters": 4, "estimatedTokens": 4},
    ]
    diagnostic = capture_note_diagnostics(restored)
    displayed = [source.data["modelRequests"] for source in diagnostic.sources
                 if "modelRequests" in source.data]
    assert displayed == ([] if ending == "paused" else [measured])
    assert diagnostic.availability.request_usage == (
        "unavailable" if ending == "paused" else "partial"
    )
    if ending == "cancelled":
        assert len(restored["messages"]) == 1, "Measurement alone must not create a message bubble"
    if ending == "paused":
        states["run"] = restored
        await runner.run_turn(
            ChatTurnRequest(run_id="run", text="resume", persist_user=False), transport,
        )
        save_run_state(states["run"])
        resumed = load_run_state("run")
        requests = resumed["messages"][-1]["modelRequests"]["requests"]
        assert [item["sequence"] for item in requests] == [1, 2]
        assert requests[0]["id"] == request["id"]
        assert requests[0]["inputComposition"] == request["inputComposition"]
        assert requests[1]["id"] != request["id"]
        assert resumed["pending_model_requests"] is None
        await runner.run_turn(ChatTurnRequest(run_id="run", text="new turn"), transport)
        assert len(states["run"]["messages"][-1]["modelRequests"]["requests"]) == 1


@pytest.mark.asyncio
async def test_stop_during_approval_receipt_delivery_prevents_resume() -> None:
    publishing = asyncio.Event()
    release = asyncio.Event()
    executions = []

    class SlowReceiptTransport(_Transport):
        async def state_patch(self, patch):
            if patch.get("status") == "running":
                publishing.set()
                await release.wait()
            await super().state_patch(patch)

    async def execute(*args):
        executions.append(args)
        await asyncio.Event().wait()

    runner, states, _hooks = _runner(execute)
    states["run"].update(status="awaiting_human", approval_required={"kind": "plan"})
    transport = SlowReceiptTransport()
    approval = asyncio.create_task(runner.resolve_approval(
        "run", transport, decision="approve", instructions="", pending=_pending_approval(),
    ))
    try:
        await asyncio.wait_for(publishing.wait(), timeout=1)
        await runner.stop("run", transport)
        assert approval.done(), "Stop must own cancellation before provider startup, too"
        release.set()
        await asyncio.sleep(0)
        assert executions == []
        assert states["run"]["status"] == "idle"
        assert states["run"]["awaiting_continue"] is True
    finally:
        release.set()
        approval.cancel()
        await asyncio.gather(approval, return_exceptions=True)


@pytest.mark.asyncio
async def test_stop_removes_recoverable_pending_decision_not_session_permissions() -> None:
    from src.mcp_pending import (
        McpPendingApproval, get_approved_mcp_keys, get_pending,
        record_mcp_approval, store_pending,
    )

    async def execute(*_args):
        raise AssertionError("An awaiting decision must not execute on Stop")

    runner, states, _hooks = _runner(execute)
    states["run"].update(status="awaiting_human", approval_required={"kind": "plan"})
    store_pending("run", McpPendingApproval(
        agent_id="clutch-agent", reply_label="云宝助手", chat_messages=[], servers=[],
        tool_call_id="plan-stop", func_name="clutch-tools__propose_plan", func_args={}, step_idx=0,
    ))
    record_mcp_approval("run", "write_file", {"path": "allowed.md"})
    approved_keys = get_approved_mcp_keys("run")
    await runner.stop("run", _Transport())
    assert get_pending("run") is None, "A late approval must not revive a stopped request"
    assert get_approved_mcp_keys("run") == approved_keys


@pytest.mark.asyncio
async def test_stop_owns_cleanup_and_duplicate_stop_while_next_message_queues() -> None:
    from dataclasses import replace

    from src.chat_runner import ChatTurnRequest

    entered = asyncio.Event()
    cleanup_entered = asyncio.Event()
    release_cleanup = asyncio.Event()
    executions = []
    cleanups = []

    async def execute(request, *_args):
        executions.append(request.text)
        entered.set()
        await asyncio.Event().wait()

    async def interrupt(run_id):
        cleanups.append(run_id)
        cleanup_entered.set()
        await release_cleanup.wait()

    runner, states, _hooks = _runner(execute)
    runner._deps = replace(runner._deps, interrupt=interrupt)
    transport = _Transport()
    first = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="old"), transport))
    await entered.wait()
    stop = asyncio.create_task(runner.stop("run", transport))
    await cleanup_entered.wait()
    next_turn = asyncio.create_task(runner.run_turn(
        ChatTurnRequest(run_id="run", text="next", client_message_id="next-id"), transport,
    ))
    duplicate_stop = asyncio.create_task(runner.stop("run", transport))
    late_approval = asyncio.create_task(runner.resolve_approval(
        "run", transport, decision="approve", instructions="", pending=_pending_approval(),
    ))
    try:
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert executions == ["old"], "Cleanup must keep ownership; new work goes to the existing FIFO"
        assert cleanups == ["run"], "Repeated Stop must await the same cleanup operation"
        release_cleanup.set()
        await asyncio.wait_for(asyncio.gather(stop, duplicate_stop, first, next_turn, late_approval), 1)
        assert states["run"]["status"] == "idle"
        assert states["run"]["awaiting_continue"] is True
        assert states["run"]["pending_chat_queue"][0]["client_message_id"] == "next-id"
    finally:
        release_cleanup.set()
        for task in (first, stop, next_turn, duplicate_stop, late_approval):
            task.cancel()
        await asyncio.gather(first, stop, next_turn, duplicate_stop, late_approval, return_exceptions=True)


@pytest.mark.asyncio
async def test_goal_mode_enters_the_canonical_run_state_before_execution() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    observed_goal: dict[str, Any] | None = None

    async def execute(_request, state, _events):
        nonlocal observed_goal
        observed_goal = dict(state.get("agent_goal") or {})
        return ChatExecutionResult(reply_text="working", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(
            run_id="run",
            text="完成消息契约收口",
            client_message_id="goal-user-1",
            goal_objective="完成消息契约收口",
        ),
        _Transport(),
    )

    assert observed_goal == {
        "title": "完成消息契约收口",
        "progress": 0,
        "done": False,
        "startMessageId": "goal-user-1",
    }
    assert final["agent_goal"] == observed_goal


@pytest.mark.asyncio
async def test_todo_owner_survives_stop_and_changes_only_on_a_successful_write() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.run_state_store import load_run_state, save_run_state

    written = asyncio.Event()
    todos = [{"id": "step", "content": "验证", "status": "in_progress"}]

    async def execute(request, _state, events):
        if request.client_message_id == "read":
            await events.tool_step({"id": "failed", "tool": "todo_write", "status": "failed"})
        else:
            await events.todo(todos, merge=request.client_message_id == "rewrite")
            if request.client_message_id == "first":
                written.set()
                await asyncio.Event().wait()
        return ChatExecutionResult(reply_text="回答", agent_label="Agent")

    runner, states, _hooks = _runner(execute)

    async def run(message_id, transport):
        return await runner.run_turn(
            ChatTurnRequest(run_id="run", text=message_id, client_message_id=message_id),
            transport,
        )

    first = _Transport()
    task = asyncio.create_task(run("first", first))
    await asyncio.wait_for(written.wait(), timeout=3)
    await runner.stop("run")
    await task
    save_run_state(states["run"])
    restored = load_run_state("run")
    assert restored is not None
    states["run"] = restored
    assert states["run"]["status"] == "idle"
    assert states["run"]["agent_todos"] == todos
    assert states["run"]["agent_todo_turn_ids"] == {"step": "first"}
    assert any(p.get("agent_todos") == todos and p.get("agent_todo_turn_ids") == {"step": "first"}
               for p in first.patches)

    unchanged = await run("read", _Transport())
    assert unchanged["agent_todos"] == todos
    assert unchanged["agent_todo_turn_ids"] == {"step": "first"}
    rewritten = await run("rewrite", _Transport())
    assert rewritten["agent_todos"] == todos
    assert rewritten["agent_todo_turn_ids"] == {"step": "rewrite"}


def test_companion_ignores_malformed_historical_progress_without_leaking_details():
    from src.chat_runner import _companion_progress

    assert _companion_progress({
        "chat_delivery_phase": "private text", "pending_tool_steps": 1,
        "agent_todos": [{"id": []}], "agent_todo_turn_ids": {},
    }, "new") == {"phase": "executing"}
    assert _companion_progress({
        "pending_tool_steps": [{"kind": [], "status": "running"}],
    }, "new") == {"phase": "tools"}


@pytest.mark.asyncio
@pytest.mark.parametrize("release", ["decline", "stop"])
async def test_companion_releases_paused_turn_without_a_new_execution(release):
    async def execute(*_args):
        raise AssertionError("decline or stop must not resume execution")

    runner, states, hooks = _runner(execute)
    states["run"].update({
        "status": "awaiting_human", "approval_required": {"id": "request"},
        "assistant_stream": {"turn_id": "waiting-turn", "last_seq": 1, "blocks": []},
    })
    if release == "stop":
        await runner.stop("run", _Transport())
    else:
        await runner.reject_approval("run", _Transport(), reason="declined")
    assert hooks.activities == ["finish"]
    assert hooks.activity_payloads[-1]["turn_id"] == "waiting-turn"
    assert hooks.activity_payloads[-1]["outcome"] == "cancelled"
    assert states["run"]["status"] == "idle"


@pytest.mark.asyncio
async def test_companion_progress_uses_confirmed_tool_and_checklist_updates_only():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.emit("chat_delivery_phase", "model")
        await events.emit("chat_delivery_phase", "model")
        await events.tool_step({"id": "t", "name": "read_file", "status": "running",
                                "arguments": {"path": "PRIVATE.txt"}})
        await events.tool_step({"id": "t", "name": "read_file", "status": "running", "title": "PRIVATE"})
        await events.todo([{"id": "b", "content": "PRIVATE", "status": "pending"}], merge=True)
        assert states["run"]["agent_todos"][-1]["id"] == "b"
        await events.tool_step({"id": "t", "name": "read_file", "status": "completed", "detail": "PRIVATE"})
        await events.todo([{"id": "b", "content": "PRIVATE", "status": "completed"}], merge=True)
        await events.todo([])
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, hooks = _runner(execute)
    states["run"].update({
        "agent_todos": [{"id": "a", "content": "PRIVATE", "status": "completed"}],
        "agent_todo_turn_ids": {"a": "earlier"},
    })
    await runner.run_turn(ChatTurnRequest(run_id="run", text="PRIVATE", client_message_id="current"), _Transport())
    assert [item["progress"] for item in hooks.progress] == [
        {"phase": "model"},
        {"phase": "read"},
        {"phase": "read", "completed": 1, "total": 2},
        {"phase": "model", "completed": 1, "total": 2},
        {"phase": "model", "completed": 2, "total": 2},
        {"phase": "model"},
    ]
    assert all(item["turn_id"] == "current" for item in hooks.progress)
    assert "PRIVATE" not in json.dumps(hooks.progress)
    assert hooks.activities == ["start", "finish"]


@pytest.mark.asyncio
async def test_partial_todo_merge_only_claims_written_steps_across_supplements() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.todo([{"id": "b", "content": "B", "status": "in_progress"}], merge=True)
        runner._queue.enqueue("run", text="C", client_message_id="C", steer=True)
        assert await events.injected("C", "C", require_queued=True)
        await events.todo([{"id": "c", "content": "C", "status": "pending"}], merge=True)
        assert states["run"]["agent_todo_turn_ids"] == {"a": "A", "b": "B", "c": "B"}
        await events.todo([{"id": "b", "content": "B", "status": "completed"}])
        return ChatExecutionResult(reply_text="回答", agent_label="Agent")

    runner, states, _ = _runner(execute)
    states["run"]["agent_todos"] = [{"id": "a", "content": "A", "status": "in_progress"}]
    states["run"]["agent_todo_turn_ids"] = {"a": "A"}
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="B", client_message_id="B"), _Transport(),
    )
    assert final["agent_todo_turn_ids"] == {"b": "B"}
    assert [item["id"] for item in final["agent_todos"]] == ["b"]


@pytest.mark.asyncio
async def test_explicit_new_goal_replaces_current_todos_atomically_not_history() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    observed = {}

    async def execute(_request, state, events):
        observed.update(state)
        await events.goal({"title": "新目标", "progress": 20, "done": False})
        await events.todo([{"id": "new", "content": "新步骤", "status": "pending"}], merge=True)
        return ChatExecutionResult(reply_text="新目标的进度", agent_label="Agent")

    runner, states, hooks = _runner(execute)
    old_todos = [{"id": "old", "content": "旧步骤", "status": "in_progress"}]
    old_message = {"id": "old-answer", "agent": "Agent", "text": "旧证据", "todoList": old_todos}
    states["run"].update({
        "agent_goal": {"title": "旧目标", "progress": 50, "done": False},
        "agent_todos": old_todos, "agent_todo_turn_ids": {"old": "old-goal"}, "messages": [old_message],
    })
    final = await runner.run_turn(ChatTurnRequest(
        run_id="run", text="新目标", client_message_id="new-goal", goal_objective="新目标",
    ), _Transport())

    assert observed["agent_todos"] == []
    assert hooks.commits[0]["agent_todos"] == []
    assert hooks.commits[0]["agent_todo_turn_ids"] == {}
    assert hooks.commits[0]["agent_goal"]["startMessageId"] == "new-goal"
    assert [item["id"] for item in final["agent_todos"]] == ["new"]
    assert final["agent_todo_turn_ids"] == {"new": "new-goal"}
    assert final["agent_goal"]["startMessageId"] == "new-goal"
    assert final["messages"][0] == old_message


@pytest.mark.asyncio
async def test_plain_continuation_preserves_goal_scope_and_current_todos() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.goal({"title": "当前目标", "progress": 60, "done": False})
        return ChatExecutionResult(reply_text="接着做", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    todos = [{"id": "current", "content": "当前步骤", "status": "in_progress"}]
    states["run"].update({
        "agent_goal": {"title": "当前目标", "progress": 40, "done": False, "startMessageId": "original-goal"},
        "agent_todos": todos,
    })
    final = await runner.run_turn(ChatTurnRequest(run_id="run", text="继续"), _Transport())

    assert final["agent_goal"]["startMessageId"] == "original-goal"
    assert final["agent_goal"]["progress"] == 60
    assert final["agent_todos"] == todos


@pytest.mark.asyncio
async def test_runner_commits_final_snapshot_before_message_notification() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.assistant_delta("完整回答")
        await events.seal_assistant_block("answer")
        return ChatExecutionResult(reply_text="完整回答", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    transport = _Transport()

    await runner.run_turn(
        ChatTurnRequest(
            run_id="run",
            text="开始",
            client_message_id="user-final-order",
        ),
        transport,
    )

    assert transport.events[-2:] == ["state_patch", "message"]
    assert transport.patches[-1]["assistant_stream"] == {
        "turn_id": "user-final-order",
        "last_seq": 0,
        "blocks": [],
    }
    assert transport.patches[-1]["messages"][-1]["turnId"] == "user-final-order"
    assert transport.patches[-1]["messages"][-1]["id"] == transport.messages[-1]["id"]


@pytest.mark.asyncio
async def test_runner_commits_user_start_state_before_message_notification() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, _events):
        return ChatExecutionResult(reply_text="完成", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    transport = _Transport()

    await runner.run_turn(
        ChatTurnRequest(
            run_id="run",
            text="开始",
            client_message_id="user-client-1",
        ),
        transport,
    )

    assert transport.events[:2] == ["state_patch", "message"]
    assert transport.patches[0]["messages"][-1]["id"] == "user-client-1"
    assert transport.messages[0]["id"] == "user-client-1"


@pytest.mark.asyncio
async def test_runner_scopes_every_assistant_snapshot_to_the_stable_turn_id() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.assistant_delta("逐字")
        await events.assistant_delta("输出")
        await events.seal_assistant_block("answer")
        return ChatExecutionResult(reply_text="逐字输出", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    transport = _Transport()

    await runner.run_turn(
        ChatTurnRequest(
            run_id="run",
            text="开始",
            client_message_id="user-client-turn-1",
        ),
        transport,
    )

    stream_snapshots = [
        patch["assistant_stream"]
        for patch in transport.patches
        if "assistant_stream" in patch
    ]
    assert stream_snapshots
    assert {
        snapshot.get("turn_id") for snapshot in stream_snapshots
    } == {"user-client-turn-1"}
    assert stream_snapshots[-1] == {
        "turn_id": "user-client-turn-1",
        "last_seq": 0,
        "blocks": [],
    }


@pytest.mark.asyncio
async def test_runner_commits_approval_pause_before_notifications() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.assistant_delta("需要确认")
        await events.seal_assistant_block("narration")
        await events.tool_step({"id": "shell-1", "name": "Bash", "status": "awaiting"})
        return ChatExecutionResult(
            reply_text="",
            agent_label="Agent",
            approval_required={
                "kind": "tool",
                "tool_call_id": "shell-1",
                "func_name": "Bash",
                "func_args": {"command": "pwd"},
            },
        )

    runner, _states, _hooks = _runner(execute)
    transport = _Transport()

    await runner.run_turn(
        ChatTurnRequest(
            run_id="run",
            text="检查",
            client_message_id="user-approval-order",
        ),
        transport,
    )

    assert transport.events[-3:] == ["state_patch", "message", "human_required"]
    assert transport.patches[-1]["status"] == "awaiting_human"
    assert transport.patches[-1]["messages"][-1]["turnId"] == "user-approval-order"
    assert transport.patches[-1]["messages"][-1]["id"] == transport.messages[-1]["id"]


@pytest.mark.asyncio
async def test_runner_commits_failure_snapshot_before_notifications() -> None:
    from src.chat_runner import ChatTurnRequest

    async def execute(_request, _state, events):
        await events.assistant_delta("已经读取")
        await events.seal_assistant_block("narration")
        raise RuntimeError("boom")

    runner, _states, _hooks = _runner(execute)
    transport = _Transport()

    await runner.run_turn(
        ChatTurnRequest(
            run_id="run",
            text="检查",
            client_message_id="user-failure-order",
        ),
        transport,
    )

    assert transport.events[-3:] == ["state_patch", "message", "error"]
    assert transport.patches[-1]["status"] == "failed"
    assert transport.patches[-1]["assistant_stream"] == {
        "turn_id": "user-failure-order",
        "last_seq": 0,
        "blocks": [],
    }
    assert transport.patches[-1]["messages"][-1]["turnId"] == "user-failure-order"


@pytest.mark.asyncio
async def test_runner_commits_rejection_snapshot_before_evidence_notification() -> None:
    from src.chat_runner import ChatExecutionResult

    async def execute(_request, _state, _events):
        return ChatExecutionResult(reply_text="unused", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    states["run"].update(
        {
            "status": "awaiting_human",
            "active_agent": "Agent",
            "assistant_stream": {
                "turn_id": "approval-turn-order",
                "last_seq": 2,
                "blocks": [
                    {
                        "block_id": "assistant-block-1",
                        "kind": "narration",
                        "text": "准备执行",
                        "sealed": True,
                    },
                    {
                        "block_id": "tool-block:shell-1",
                        "kind": "tool",
                        "tool_step_id": "shell-1",
                        "sealed": True,
                    },
                ],
            },
            "pending_tool_steps": [
                {"id": "shell-1", "name": "Bash", "status": "awaiting"}
            ],
        }
    )
    transport = _Transport()

    await runner.reject_approval("run", transport, reason="用户拒绝")

    assert transport.events[-2:] == ["state_patch", "message"]
    assert transport.patches[-1]["assistant_stream"] == {
        "turn_id": "approval-turn-order",
        "last_seq": 0,
        "blocks": [],
    }


@pytest.mark.asyncio
async def test_runner_starts_each_turn_with_a_fresh_chat_activity_boundary() -> None:
    """A new user turn must not project the previous turn's completion log."""
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    started = asyncio.Event()
    release = asyncio.Event()

    async def execute(_request, _state, _events):
        started.set()
        await release.wait()
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    states["run"]["terminal_logs"] = [
        "[2026-08-16 10:00:00 CST] [CHAT] Starting: previous",
        "[2026-08-16 10:00:01 CST] [CHAT] Agent via CLI: 20 chars",
    ]
    transport = _Transport()
    turn = asyncio.create_task(
        runner.run_turn(
            ChatTurnRequest(
                run_id="run",
                text="next question",
                client_message_id="user-next",
            ),
            transport,
        )
    )
    await asyncio.wait_for(started.wait(), timeout=1)

    running_patch = transport.patches[0]
    assert running_patch["status"] == "running"
    assert running_patch["terminal_logs"][-1].endswith("[CHAT] Starting: next question")
    assert states["run"]["terminal_logs"] == running_patch["terminal_logs"]

    release.set()
    await asyncio.wait_for(turn, timeout=1)


@pytest.mark.asyncio
async def test_runner_is_single_owner_and_drains_same_run_submissions_fifo() -> None:
    """Two windows cannot execute the same run concurrently or lose queue state."""
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    first_started = asyncio.Event()
    release_first = asyncio.Event()
    execution_order: list[str] = []

    async def execute(request, _state, _events):
        execution_order.append(request.text)
        if request.text == "first":
            first_started.set()
            await release_first.wait()
        return ChatExecutionResult(
            reply_text=f"done:{request.text}",
            agent_label="Agent",
        )

    runner, states, _hooks = _runner(execute)
    first_task = asyncio.create_task(
        runner.run_turn(
            ChatTurnRequest(
                run_id="run",
                text="first",
                client_message_id="user-1",
            ),
            _Transport(),
        )
    )
    await asyncio.wait_for(first_started.wait(), timeout=1)

    queued_state = await runner.run_turn(
        ChatTurnRequest(
            run_id="run",
            text="second",
            client_message_id="user-2",
        ),
        _Transport(),
    )

    assert execution_order == ["first"]
    assert [
        item["client_message_id"] for item in queued_state["pending_chat_queue"]
    ] == ["user-2"]

    release_first.set()
    final = await asyncio.wait_for(first_task, timeout=1)

    assert execution_order == ["first", "second"]
    assert final["pending_chat_queue"] == []
    assert [
        message["id"] for message in final["messages"] if message["agent"] == "User"
    ] == ["user-1", "user-2"]
    assert states["run"] == final


@pytest.mark.asyncio
async def test_runner_materials_reach_persisted_users_and_queued_execution(task_note_material):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.chat_history import history_for_llm

    started, release = asyncio.Event(), asyncio.Event()
    seen = []

    async def execute(request, state, _events):
        if request.text == "first":
            started.set()
            await release.wait()
        else:
            seen.append(request.task_note_materials)
            user = next(message for message in state["messages"] if message["id"] == "u2")
            assert user["task_note_materials"] == [task_note_material]
            assert user["text"] == "只补验证"
            assert history_for_llm([user])[0]["content"].count("selection-one") == 1
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    task = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="first", client_message_id="u1"), _Transport()))
    try:
        await asyncio.wait_for(started.wait(), 1)
        await runner.run_turn(ChatTurnRequest(run_id="run", text="只补验证", client_message_id="u2", task_note_materials=[task_note_material]), _Transport())
        release.set()
        await asyncio.wait_for(task, 1)
        assert seen == [[task_note_material]]
        assert not states["run"]["pending_chat_queue"]
    finally:
        release.set()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_source_pointer_callback_only_follows_actual_user_commit(monkeypatch, task_note_material):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    started, release = asyncio.Event(), asyncio.Event()
    accepted = []

    async def execute(request, state, events):
        if request.text == "first":
            started.set()
            await release.wait()
        else:
            runner._queue.enqueue("run", text="追加", client_message_id="u3", steer=True, task_note_materials=[task_note_material])
            assert await events.injected("追加", "u3", [task_note_material], require_queued=True)
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, states, hooks = _runner(execute)
    original_commit = hooks.commit

    def commit(run_id, state, **kwargs):
        user = kwargs.get("accepted_user")
        if user is not None:
            assert user in state["messages"], "link callback receives the exact User in the committed snapshot"
            assert user["agent"] == "User"
            accepted.append(user["id"])
        original_commit(run_id, state, **kwargs)

    monkeypatch.setattr(hooks, "commit", commit)
    task = asyncio.create_task(runner.run_turn(ChatTurnRequest(
        run_id="run", text="first", client_message_id="u1", task_note_materials=[task_note_material],
    ), _Transport()))
    try:
        await asyncio.wait_for(started.wait(), 1)
        assert accepted == ["u1"]
        await runner.run_turn(ChatTurnRequest(run_id="run", text="later", client_message_id="u2", task_note_materials=[task_note_material]), _Transport())
        assert accepted == ["u1"], "queue ACK must not invoke linkage"
        release.set()
        await asyncio.wait_for(task, 1)
        assert accepted == ["u1", "u2", "u3"], "neither stream nor completion checkpoints replay linkage"
    finally:
        release.set()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_stop_before_consumption_retains_material_and_rejects_late_receipt(task_note_material):
    from src.chat_runner import ChatTurnRequest

    started = asyncio.Event()
    captured = []

    async def execute(_request, _state, events):
        captured.append(events)
        started.set()
        await asyncio.Event().wait()

    runner, states, _hooks = _runner(execute)
    transport = _Transport()
    task = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="start"), transport))
    await asyncio.wait_for(started.wait(), 1)
    runner._queue.enqueue("run", text="check", client_message_id="steer", steer=True, task_note_materials=[task_note_material])
    await runner.stop("run")
    await task
    assert await captured[0].injected("check", "steer", [task_note_material], require_queued=True) is False
    assert not any(message.get("id") == "steer" for message in states["run"]["messages"])
    assert runner._queue.snapshot("run")[0].task_note_materials == [task_note_material]
    assert not runner._queue.snapshot("run")[0].steer
    assert transport.patches[-1]["pending_chat_queue"][0].get("steer") is not True


@pytest.mark.asyncio
async def test_cancel_between_poll_and_receipt_does_not_restore_user_input():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        runner._queue.enqueue("run", text="cancelled", client_message_id="u-cancel", steer=True)
        runner._queue.cancel("run", "u-cancel")
        assert await events.injected("cancelled", "u-cancel", require_queued=True) is False
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    transport = _Transport()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="start"), transport)
    assert not transport.errors
    assert not any(item.get("id") == "u-cancel" for item in states["run"]["messages"])


@pytest.mark.asyncio
async def test_receipt_write_failure_retains_queue_and_does_not_advertise_consumption(task_note_material):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        runner._queue.enqueue("run", text="check", client_message_id="steer", steer=True, task_note_materials=[task_note_material])
        original = hooks.commit
        def fail_once(run_id, state, **kwargs):
            hooks.commit = original
            raise OSError("receipt disk full")
        hooks.commit = fail_once
        with pytest.raises(OSError, match="receipt disk full"):
            await events.injected("check", "steer", [task_note_material], require_queued=True)
        assert not any(item.get("id") == "steer" for item in states["run"]["messages"])
        assert runner._queue.snapshot("run")[0].task_note_materials == [task_note_material]
        return ChatExecutionResult(reply_text="done", agent_label="Agent", state_patch={"awaiting_continue": True})

    runner, states, hooks = _runner(execute)
    transport = _Transport()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="start"), transport)
    assert not transport.errors


@pytest.mark.asyncio
async def test_merged_prompt_sources_survive_consumption_and_queue_drain():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.chat_history import history_for_llm
    import json

    for at_boundary in (True, False):
        async def execute(request, state, events):
            if at_boundary:
                runner._queue.enqueue("run", text="MATERIAL A\nQuestion A", client_message_id="a")
                item = runner._queue.steer_into_active(
                    "run", text="MATERIAL B\nQuestion B", client_message_id="b", consumer=lambda _: True,
                ).item
                assert await events.injected(item.text, item.client_message_id, [], require_queued=True)
            return ChatExecutionResult(reply_text="done", agent_label="Test")

        runner, states, _hooks = _runner(execute)
        if at_boundary:
            await runner.run_turn(ChatTurnRequest(run_id="run", text="start"), _Transport())
        else:
            runner._queue.enqueue("run", text="MATERIAL A\nQuestion A", client_message_id="a")
            runner._queue.steer_into_active("run", text="MATERIAL B\nQuestion B",
                                            client_message_id="b", consumer=lambda _: False)
            runner._latest_transport["run"] = _Transport()
            await runner._drain_next_queued_turn("run", states["run"])
        cold = json.loads(json.dumps(states["run"]))
        user = next(message for message in cold["messages"] if message["id"] == "b")
        assert user["source_prompts"] == [
            {"client_message_id": "a", "text": "MATERIAL A\nQuestion A"},
            {"client_message_id": "b", "text": "MATERIAL B\nQuestion B"},
        ]
        assert [entry["content"] for entry in history_for_llm(cold["messages"], include_execution_receipts=False)
                if entry["role"] == "user"][-1] == user["text"]
        assert runner._queue.was_consumed("run", "a")
        assert not runner._queue.snapshot("run")


@pytest.mark.asyncio
async def test_queue_drain_without_transport_preserves_input():
    runner, states, _hooks = _runner(None)
    runner._queue.enqueue("run", text="keep", client_message_id="queued")
    await runner._drain_next_queued_turn("run", states["run"])
    assert runner._queue.snapshot("run")[0].client_message_id == "queued"


@pytest.mark.asyncio
@pytest.mark.parametrize("pause_at", ["before_drain", "child_start"])
async def test_automatic_queue_drain_obeys_current_stop_not_old_idle_snapshot(pause_at, monkeypatch):
    from src.chat_runner import ChatExecutionResult

    executed = []

    async def execute(request, _state, _events):
        executed.append(request.client_message_id)
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _ = _runner(execute)
    runner._queue.steer_into_active("run", text="correction", client_message_id="correct",
                                   consumer=lambda _: False, agent_id="chosen", model_id="chosen-model")
    idle = dict(states["run"])
    runner._latest_transport["run"] = _Transport()
    if pause_at == "before_drain":
        states["run"]["awaiting_continue"] = True
    else:
        run_owned = runner._run_turn_owned

        async def pause_before_child(request, transport):
            states["run"]["awaiting_continue"] = True
            return await run_owned(request, transport)

        monkeypatch.setattr(runner, "_run_turn_owned", pause_before_child)
    await runner._drain_next_queued_turn("run", idle)
    assert executed == []
    assert runner._queue.snapshot("run")[0].client_message_id == "correct"
    assert not states["run"]["messages"]


@pytest.mark.asyncio
async def test_finished_turn_submission_drains_once_with_original_configuration(task_note_material):
    from src.chat_runner import ChatExecutionResult

    executed = []

    async def execute(request, _state, _events):
        executed.append(request)
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _ = _runner(execute)
    runner._latest_transport["run"] = _Transport()
    runner._queue.steer_into_active("run", text="correction", client_message_id="correct",
                                   consumer=lambda _: False, agent_id="chosen", model_id="chosen-model",
                                   skill_invocations=("method",), task_note_materials=[task_note_material])
    await asyncio.gather(*(runner._drain_next_queued_turn("run", states["run"]) for _ in range(2)))
    assert len(executed) == 1
    assert (executed[0].agent_id, executed[0].model_id) == ("chosen", "chosen-model")
    assert executed[0].skill_invocations == ("method",)
    assert executed[0].task_note_materials == [task_note_material]
    assert not runner._queue.snapshot("run")


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["cancel", "reorder", "cancel_then_stop"])
async def test_automatic_drain_reselects_fifo_after_head_changes_before_child(change):
    from src.chat_runner import ChatExecutionResult

    executed = []

    async def execute(request, _state, _events):
        executed.append(request.client_message_id)
        return ChatExecutionResult(reply_text="done", agent_label="Test")

    runner, states, _ = _runner(execute)
    if change == "reorder":
        for message_id in ("A", "B"):
            runner._queue.enqueue("run", text=message_id, client_message_id=message_id)
    else:
        for message_id in ("A", "B"):
            runner._queue.steer_into_active("run", text=message_id, client_message_id=message_id,
                                           consumer=lambda _: False)
    runner._latest_transport["run"] = _Transport()

    def change_head():
        if change == "reorder":
            assert runner._queue.reorder("run", ["B", "A"])
        else:
            assert runner._queue.cancel("run", "A")
        if change == "cancel_then_stop":
            states["run"]["awaiting_continue"] = True

    asyncio.get_running_loop().call_soon(change_head)
    await runner._drain_next_queued_turn("run", states["run"])
    expected = [] if change == "cancel_then_stop" else ["B", "A"] if change == "reorder" else ["B"]
    assert executed == expected
    assert [item["id"] for item in states["run"]["messages"] if item.get("agent") == "User"] == expected
    assert [item.client_message_id for item in runner._queue.snapshot("run")] == (
        ["B"] if change == "cancel_then_stop" else []
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("paused", [False, True])
@pytest.mark.parametrize("connected", [False, True])
async def test_http_submission_reuses_real_chat_entry_after_natural_end_but_not_stop(monkeypatch, paused, connected):
    from fastapi import BackgroundTasks
    from src import main, plain_chat_pool_queue as pool
    from src.routes import collaboration
    from src.chat_runner import ChatExecutionResult

    seen = []
    async def execute(request, _state, _events):
        seen.append(request)
        return ChatExecutionResult(reply_text="synthetic reply", agent_label="Test")

    runner, states, _ = _runner(execute)
    states["run"]["awaiting_continue"] = paused
    states["run"]["assistant_stream"] = {"turn_id": "ended"}
    monkeypatch.setattr(main, "_get_chat_runner", lambda: runner)
    monkeypatch.setattr("src.chat_runtime_registry.get_chat_runner", lambda: runner)
    monkeypatch.setattr(main, "_get_or_create_run", lambda rid: states[rid])
    monkeypatch.setattr(collaboration, "get_or_create_run", lambda rid: states[rid])
    monkeypatch.setattr(collaboration, "get_backend_chat_queue", lambda: runner._queue)
    monkeypatch.setattr(main, "_companion_model_label", lambda *_: "Test")
    monkeypatch.setattr(main, "_companion_engine_mode", lambda *_: "direct_api")
    monkeypatch.setattr(main, "_notify_run_state", lambda *_: asyncio.sleep(0))
    ws = main._NullWebSocket()
    if connected:
        pool.register_plain_chat_ws("run", ws)
    try:
        tasks = BackgroundTasks()
        response = await collaboration.yunbao_chat_steer(collaboration.ChatSteerRequest(
            run_id="run", text="synthetic correction", client_message_id="input",
            model_id="original-model", expected_turn_id="ended",
        ), tasks)
        assert response["status"] == "queued"
        assert response["pending_chat_queue"][0]["submitted_at"]
        await tasks()
        if paused:
            assert not seen
            assert runner._queue.snapshot("run")[0].text == "synthetic correction"
        else:
            assert len(seen) == 1
            assert seen[0].model_id == "original-model"
            assert not runner._queue.snapshot("run")
    finally:
        pool.unregister_plain_chat_ws("run", ws)


@pytest.mark.asyncio
async def test_steer_preserves_pool_admission_and_executes_followup_once():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    seen = []
    async def execute(request, _state, _events):
        seen.append(request.client_message_id)
        return ChatExecutionResult(reply_text="synthetic", agent_label="Test")

    runner, states, _ = _runner(execute)
    states["run"].update(status="running", shell_session_status="queued_pool",
                         assistant_stream={"turn_id": "pool-A"},
                         messages=[{"id": "pool-A", "agent": "User", "text": "A"}])
    runner.retain_pool_request(ChatTurnRequest(run_id="run", text="A", client_message_id="pool-A"))
    outcome = runner._queue.steer_into_active("run", text="B", client_message_id="steer-B",
                                              consumer=lambda _: False)
    assert outcome.status == "queued"
    assert [item.client_message_id for item in runner._queue.snapshot("run")] == ["pool-A", "steer-B"]
    request = runner.pool_resume_request("run", "pool-A")
    assert request is not None
    await runner.run_turn(request, _Transport())
    assert seen == ["pool-A", "steer-B"]
    assert not runner._queue.snapshot("run")


@pytest.mark.asyncio
@pytest.mark.parametrize("replayed_id", ["live", "first"])
async def test_lost_accept_response_replay_uses_durable_merged_input(task_note_material, replayed_id):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    captured = []
    async def execute(request, _state, _events):
        captured.append(request)
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    runner._queue.enqueue("run", text="first", client_message_id="first", task_note_materials=[task_note_material])
    runner._queue.steer_into_active("run", text="live", client_message_id="live", consumer=lambda _item: True)
    runner._queue.on_stop("run")
    states["run"]["awaiting_continue"] = True
    # The HTTP acceptance was lost. The sender only retries its own original
    # text, while the durable queue still owns the complete merged selection.
    await runner.run_turn(ChatTurnRequest(run_id="run", text=replayed_id, client_message_id=replayed_id), _Transport())
    assert len(captured) == 1
    assert captured[0].text == "first\n\nlive"
    assert captured[0].client_message_id == "live"
    assert captured[0].task_note_materials == [task_note_material]
    assert runner._queue.snapshot("run") == []


@pytest.mark.asyncio
async def test_recovered_merged_queue_consumes_source_ids_once(task_note_material):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    executed = []
    async def execute(request, _state, _events):
        executed.append(request.client_message_id)
        assert request.task_note_materials == [task_note_material]
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    runner._queue.enqueue("run", text="first", client_message_id="first", task_note_materials=[task_note_material])
    runner._queue.steer_into_active("run", text="live", client_message_id="live", consumer=lambda _item: True)
    runner._queue.release_steers("run")
    transport = _Transport()
    runner._latest_transport["run"] = transport
    await runner._drain_next_queued_turn("run", states["run"])
    assert not transport.errors
    await runner.run_turn(ChatTurnRequest(run_id="run", text="first", client_message_id="first"), transport)
    await runner.run_turn(ChatTurnRequest(run_id="run", text="live", client_message_id="live"), transport)
    assert executed == ["live"]
    assert runner._queue.snapshot("run") == []


@pytest.mark.asyncio
async def test_injected_receipt_atomically_consumes_queue_and_keeps_late_items(task_note_material):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        runner._queue.enqueue("run", text="check", client_message_id="steer", steer=True, task_note_materials=[task_note_material])
        runner._queue.enqueue("run", text="later", client_message_id="later")
        await events.injected("check", "steer", [task_note_material], require_queued=True)
        stored = states["run"]
        assert [item["client_message_id"] for item in stored["pending_chat_queue"]] == ["later"]
        assert stored["messages"][-1]["task_note_materials"] == [task_note_material]
        assert stored["messages"][-1]["metadata"]["steer"]["turnId"] == stored["assistant_stream"]["turn_id"]
        assert any(
            commit["messages"][-1].get("id") == "steer"
            and [item["client_message_id"] for item in commit["pending_chat_queue"]] == ["later"]
            for commit in hooks.commits
        )
        return ChatExecutionResult(reply_text="done", agent_label="Agent", state_patch={"awaiting_continue": True})

    runner, states, hooks = _runner(execute)
    transport = _Transport()
    await runner.run_turn(ChatTurnRequest(run_id="run", text="start"), transport)
    assert not transport.errors


@pytest.mark.asyncio
async def test_disk_receipt_survives_lost_notification_and_restart(task_note_material):
    from src.chat_queue import get_backend_chat_queue
    from src.chat_runner import ChatExecutionResult, ChatRunner, ChatRunnerDependencies, ChatTurnRequest
    from src.run_state_runtime import commit_run_state, get_or_create_run, run_states
    from src.run_state_store import load_run_state
    from src.yunbao_chat_hooks import YunbaoChatHooks

    executions = []
    class DisconnectedOnce(_Transport):
        async def state_patch(self, patch):
            if not executions and any(item.get("id") == "steer" for item in patch.get("messages", [])):
                raise ConnectionError("receipt notification disconnected")
            await super().state_patch(patch)

    async def execute(_request, _state, events):
        queue = get_backend_chat_queue()
        queue.enqueue("disk-receipt", text="check", client_message_id="steer", steer=True, task_note_materials=[task_note_material])
        queue.enqueue("disk-receipt", text="later", client_message_id="later")
        with pytest.raises(ConnectionError, match="notification disconnected"):
            await events.injected("check", "steer", [task_note_material], require_queued=True)
        saved = load_run_state("disk-receipt")
        assert saved["messages"][-1]["task_note_materials"] == [task_note_material]
        assert [item["client_message_id"] for item in saved["pending_chat_queue"]] == ["later"]
        executions.append("consumed")
        return ChatExecutionResult(reply_text="done", agent_label="Agent", state_patch={"awaiting_continue": True})

    runner = ChatRunner(ChatRunnerDependencies(
        load_state=get_or_create_run,
        store_state=lambda run_id, state: run_states.__setitem__(run_id, state),
        execute=execute,
        hooks=YunbaoChatHooks(persist_state=commit_run_state),
        resolve_workspace=lambda _run_id: {"workspace_id": "ws", "workspace_path": "/original"},
    ))
    transport = DisconnectedOnce()
    await runner.run_turn(ChatTurnRequest(run_id="disk-receipt", text="start"), transport)
    assert not transport.errors
    run_states.pop("disk-receipt")
    await runner.run_turn(ChatTurnRequest(run_id="disk-receipt", text="check", client_message_id="steer"), _Transport())
    assert executions == ["consumed"]
    assert sum(item.get("id") == "steer" for item in get_or_create_run("disk-receipt")["messages"]) == 1


@pytest.mark.asyncio
async def test_injected_material_receipt_keeps_original_user_text_once(task_note_material):
    from src.chat_runner import ChatRunner, RunnerLifecycleEvents

    state = initial_state("run")

    async def apply(patch):
        nonlocal state
        state, _ = ChatRunner._merge_event_patch(state, patch)

    events = RunnerLifecycleEvents(apply, turn_id="turn")
    await events.injected("检查", "injected-1", [task_note_material])
    await events.injected("检查", "injected-1", [task_note_material])
    users = [message for message in state["messages"] if message["agent"] == "User"]
    assert len(users) == 1
    assert users[0]["text"] == "检查"
    assert users[0]["task_note_materials"] == [task_note_material]


@pytest.mark.asyncio
async def test_runner_final_commit_preserves_live_background_state_events() -> None:
    """Background completion arriving mid-turn must survive assistant sealing."""
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    states_ref: dict[str, dict[str, Any]] = {}
    finished_job = {
        "id": "bg-1",
        "command": "pytest -q",
        "status": "done",
        "output": "1 passed",
        "exit_code": 0,
    }
    background_message = {
        "id": "msg-bg-1",
        "agent": "Supervisor",
        "text": "Background job finished",
        "bgJob": finished_job,
    }

    async def execute(_request, _state, _events):
        live = dict(states_ref["states"]["run"])
        live["messages"] = [*live["messages"], background_message]
        live["bg_jobs"] = [finished_job]
        live["terminal_logs"] = ["[BG] pytest finished"]
        states_ref["states"]["run"] = live
        return ChatExecutionResult(reply_text="turn complete", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    states_ref["states"] = states

    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="run tests", client_message_id="user-1"),
        _Transport(),
    )

    assert [message["id"] for message in final["messages"][:2]] == [
        "user-1",
        "msg-bg-1",
    ]
    assert len(final["messages"]) == 3
    assert final["messages"][-1]["text"] == "turn complete"
    assert final["bg_jobs"] == [finished_job]
    assert final["terminal_logs"][0] == "[BG] pytest finished"
    assert final["terminal_logs"][-1].endswith("[CHAT] Starting: run tests")
    assert states["run"] == final


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["stopped", "failed"])
@pytest.mark.parametrize("tool_status", ["completed", "running"])
async def test_interrupted_turn_retains_real_blocks_identity_order_and_status(
    ending: str, tool_status: str,
) -> None:
    from src.chat_runner import ChatTurnRequest

    started = asyncio.Event()
    source_ids: list[str] = []

    async def execute(_request, _state, events):
        await events.reasoning("已经实际返回的思考")
        await events.tool_step({
            "id": "read-partial", "tool": "Read", "kind": "read",
            "status": tool_status, "arguments": {"file_path": "result.md"},
        })
        await events.assistant_delta("已经实际返回的部分回答")
        source_ids.extend(
            block["block_id"] for block in states["run"]["assistant_stream"]["blocks"]
        )
        started.set()
        if ending == "failed":
            raise RuntimeError("provider disconnected")
        await asyncio.Event().wait()

    runner, states, _hooks = _runner(execute)
    transport = _Transport()
    active = asyncio.create_task(runner.run_turn(
        ChatTurnRequest(run_id="run", text="start", client_message_id="partial-turn"),
        transport,
    ))
    await asyncio.wait_for(started.wait(), timeout=1)
    final = await runner.stop("run", transport) if ending == "stopped" else await active
    await active

    assert len(final["messages"]) == 2
    message = final["messages"][-1]
    blocks = [block for block in message["contentBlocks"] if block["kind"] != "error"]
    assert message["turnId"] == "partial-turn"
    assert [block["id"] for block in blocks] == source_ids
    assert [block["kind"] for block in blocks] == ["thinking", "tool", "answer"]
    assert blocks[0]["text"] == "已经实际返回的思考"
    assert blocks[0]["lifecycle"] == "sealed"
    assert blocks[-1]["text"] == "已经实际返回的部分回答"
    terminal = "cancelled" if ending == "stopped" else "failed"
    assert blocks[-1]["lifecycle"] == terminal
    expected_tool_status = "completed" if tool_status == "completed" else terminal
    assert message["toolSteps"][0]["status"] == expected_tool_status
    assert blocks[1]["lifecycle"] == ("sealed" if tool_status == "completed" else terminal)
    assert final["assistant_stream"]["blocks"] == []
    assert final["pending_tool_steps"] == []
    assert transport.patches[-1]["messages"][-1]["id"] == message["id"]
    assert transport.messages[-1]["id"] == message["id"]
    if ending == "stopped":
        assert not transport.errors
        assert (await runner.stop("run", transport))["messages"] == final["messages"]
    else:
        assert message["contentBlocks"][-1]["payload"] == {
            "message": "provider disconnected", "code": "run_failed",
        }


@pytest.mark.asyncio
async def test_stop_keeps_queued_turns_parked_while_sealing_partial_output() -> None:
    from src.chat_runner import ChatTurnRequest

    started = asyncio.Event()
    executed: list[str] = []

    async def execute(request, _state, events):
        executed.append(request.text)
        await events.assistant_delta("partial output")
        started.set()
        await asyncio.Event().wait()

    runner, states, _hooks = _runner(execute)
    transport = _Transport()
    active = asyncio.create_task(runner.run_turn(
        ChatTurnRequest(run_id="run", text="first", client_message_id="first"), transport,
    ))
    await asyncio.wait_for(started.wait(), timeout=1)
    await runner.run_turn(
        ChatTurnRequest(run_id="run", text="queued", client_message_id="queued"), transport,
    )
    await runner.stop("run", transport)
    await asyncio.wait_for(active, timeout=1)
    assert executed == ["first"]
    assert len(states["run"]["pending_chat_queue"]) == 1
    assert states["run"]["awaiting_continue"] is True
    assert states["run"]["messages"][-1]["contentBlocks"][-1]["text"] == "partial output"


@pytest.mark.asyncio
async def test_stop_finishes_cancellation_before_immediate_continue() -> None:
    """Continue sent immediately after Stop must run, not become a stuck queue item."""
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    started = asyncio.Event()
    execution_order: list[str] = []

    async def execute(request, _state, _events):
        execution_order.append(request.text)
        if request.text == "long task":
            started.set()
            await asyncio.Event().wait()
        return ChatExecutionResult(
            reply_text=f"done:{request.text}",
            agent_label="Agent",
        )

    runner, states, _hooks = _runner(execute)
    active = asyncio.create_task(
        runner.run_turn(
            ChatTurnRequest(run_id="run", text="long task", client_message_id="u1"),
            _Transport(),
        )
    )
    await asyncio.wait_for(started.wait(), timeout=1)

    stopped = await runner.stop("run")
    continued = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="continue now", client_message_id="u2"),
        _Transport(),
    )
    await asyncio.wait_for(active, timeout=1)

    assert stopped["awaiting_continue"] is True
    assert execution_order == ["long task", "continue now"]
    assert continued["pending_chat_queue"] == []
    assert continued["messages"][-1]["text"] == "done:continue now"
    assert states["run"] == continued


@pytest.mark.asyncio
async def test_stop_commits_state_before_log_notification() -> None:
    from src.chat_runner import ChatExecutionResult

    async def execute(_request, _state, _events):
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    class _OrderedTransport(_Transport):
        async def log(self, _line: str) -> None:
            self.events.append("log")

    runner, states, _hooks = _runner(execute)
    states["run"]["assistant_stream"] = {
        "turn_id": "turn-stop-order",
        "last_seq": 1,
        "blocks": [{"block_id": "assistant-block-1", "kind": "narration"}],
    }
    transport = _OrderedTransport()

    stopped = await runner.stop("run", transport, log_line="stopped")

    assert transport.events == ["state_patch", "log"]
    assert stopped["assistant_stream"] == {
        "turn_id": "turn-stop-order",
        "last_seq": 0,
        "blocks": [],
    }


@pytest.mark.asyncio
async def test_runner_uses_enabled_worktree_as_effective_workspace(tmp_path) -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.workspace import require_workspace

    root = tmp_path / "repo"
    root.mkdir()
    git_env = os.environ.copy()
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        git_env.pop(key, None)
    subprocess.run(
        ["git", "init", "-b", "main"],
        cwd=root,
        check=True,
        capture_output=True,
        env=git_env,
    )
    (root / "README.md").write_text("main\n", encoding="utf-8")
    subprocess.run(
        ["git", "add", "README.md"],
        cwd=root,
        check=True,
        capture_output=True,
        env=git_env,
    )
    subprocess.run(
        [
            "git",
            "-c",
            "user.name=Yunbao Test",
            "-c",
            "user.email=yunbao-test@example.invalid",
            "commit",
            "-m",
            "initial",
        ],
        cwd=root,
        check=True,
        capture_output=True,
        env=git_env,
    )
    from src.worktree_isolation import create_worktree

    info = create_worktree(root, worktree_id="wt_safe")
    worktree = Path(str(info["path"]))
    seen: list[tuple[str, str]] = []

    async def execute(request, _state, _events):
        seen.append((request.workspace_path, str(require_workspace())))
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, states, _hooks = _runner(execute, workspace_path=str(root))
    states["run"]["worktree_isolation"] = {
        "id": "wt_safe",
        "path": str(worktree),
        "branch": "yunbao/wt_safe",
        "enabled": True,
    }

    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="edit"), _Transport()
    )

    assert final["status"] == "idle"
    assert seen == [(str(worktree.resolve()), str(worktree.resolve()))]


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["task", "note_companion"])
async def test_runner_projects_live_events_then_seals_and_cleans(scope: str) -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    timing = {"startedAt": "2026-09-16T00:00:00Z", "finishedAt": "2026-09-16T00:00:00.125Z",
              "elapsedMs": 125, "measurement": "executor_wall"}
    skill_read = {"key": "skills/review", "path": "/skills/review/SKILL.md",
                  "readAt": "2026-09-17T00:00:00Z", "declaredVersion": None,
                  "bodyCharacters": 123, "source": "registered_skill_file"}

    async def execute(request, _state, events):
        assert request.workspace_path == "/original"
        await events.active_agent("云宝助手")
        await events.reasoning("checking source")
        await events.assistant_delta("真实")
        await events.assistant_delta("流式")
        await events.seal_assistant_block("answer")
        await events.tool_step({"id": "t1", "name": "read_skill", "status": "running"})
        await events.todo([{"content": "inspect", "status": "completed"}])
        await events.goal({"content": "migrate runner", "progress": 50})
        await events.tool_step({"id": "t1", "name": "read_skill", "status": "completed",
                                "executionTiming": timing, "skillRead": skill_read,
                                "result": {"status": "complete", "text": "actual return",
                                           "characters": 13, "retainedCharacters": 13}})
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, states, hooks = _runner(execute, scope=scope)
    transport = _Transport()
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="go", client_message_id="user-1"),
        transport,
    )

    assert [
        message["id"] for message in final["messages"] if message["agent"] == "User"
    ] == ["user-1"]
    assistant = final["messages"][-1]
    # Real stream facts outrank the adapter's legacy aggregate return.
    assert assistant["text"] == "真实流式"
    assert assistant["toolSteps"][-1]["status"] == "completed"
    assert assistant["toolSteps"][-1]["executionTiming"] == timing
    assert assistant["toolSteps"][-1]["skillRead"] == skill_read
    assert assistant["toolSteps"][-1]["result"] == {
        "status": "complete", "text": "actual return", "characters": 13,
        "retainedCharacters": 13, "turnId": "user-1",
    }
    assert any(step.get("skillRead") == skill_read for patch in transport.patches
               for step in patch.get("pending_tool_steps", []))
    assert semantic_block_payload(
        assistant,
        kind="todo-receipt",
    )[0]["status"] == "completed"
    assert final["pending_tool_steps"] == []
    assert final["live_reasoning"] == ""
    assert final["assistant_stream"] == {
        "turn_id": "user-1",
        "last_seq": 0,
        "blocks": [],
    }
    assert final["agent_todos"][0]["content"] == "inspect"
    assert final["agent_goal"]["content"] == "migrate runner"
    assert final["active_agent"] == "云宝助手"
    assert final["status"] == "idle"
    assert states["run"] == final
    assert hooks.activities == ["start", "finish"]

    streamed = [
        patch["assistant_stream"]
        for patch in transport.patches
        if patch.get("assistant_stream", {}).get("blocks")
    ]
    assistant_stream_patches = [
        patch for patch in transport.patches if "assistant_stream" in patch
    ]
    assert all(
        "live_response" not in patch and "live_reasoning" not in patch
        for patch in assistant_stream_patches
    )
    text_streamed = [
        snapshot for snapshot in streamed if "text" in snapshot["blocks"][-1]
    ]
    assert [snapshot["blocks"][-1]["text"] for snapshot in text_streamed] == [
        "checking source",
        "真实",
        "真实流式",
        "真实流式",
    ]
    assert text_streamed[0]["blocks"][-1]["kind"] == "thinking"
    assert text_streamed[-1]["blocks"][-1]["kind"] == "answer"
    assert text_streamed[-1]["blocks"][-1]["sealed"] is True
    assert all(
        [block["seq"] for block in snapshot["blocks"]]
        == list(range(len(snapshot["blocks"])))
        for snapshot in streamed
    )
    assert all(
        block["lifecycle"]
        in {"started", "delta", "awaiting", "sealed", "failed", "cancelled"}
        for snapshot in streamed
        for block in snapshot["blocks"]
    )
    assert any(
        snapshot["blocks"][-1].get("tool_step_id") == "t1"
        for snapshot in streamed
    )
    final_live_blocks = streamed[-1]["blocks"]
    assert final_live_blocks[-1]["tool_step_id"] == "t1"
    assert final_live_blocks[-1]["lifecycle"] == "sealed"
    assert {block["block_id"] for block in final_live_blocks} <= {
        block["id"] for block in assistant["contentBlocks"]
    }
    assert [
        snapshot["assistant_stream"]["blocks"][-1]["text"]
        for snapshot in hooks.stream_commits
        if "text" in snapshot["assistant_stream"]["blocks"][-1]
    ] == ["checking source", "真实", "真实流式", "真实流式"]
    assert all(
        snapshot["status"] in {"running", "idle"}
        for snapshot in hooks.commits
    )
    assert not any(
        snapshot.get("assistant_stream", {}).get("last_seq") in {1, 2}
        for snapshot in hooks.commits
    )
    assert [message["text"] for message in transport.messages if message["agent"] == "Agent"] == [
        "真实流式"
    ]


@pytest.mark.asyncio
async def test_runner_preserves_multi_round_narration_tool_and_answer_order() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.assistant_delta("先检查配置")
        await events.seal_assistant_block("narration")
        await events.tool_step(
            {"id": "read-1", "name": "read_file", "status": "running"}
        )
        await events.tool_step(
            {"id": "read-1", "name": "read_file", "status": "completed"}
        )
        await events.assistant_delta("再核对样式")
        await events.seal_assistant_block("narration")
        await events.tool_step(
            {"id": "grep-1", "name": "grep", "status": "running"}
        )
        await events.tool_step(
            {"id": "grep-1", "name": "grep", "status": "completed"}
        )
        await events.assistant_delta("已完成核对")
        await events.seal_assistant_block("answer")
        return ChatExecutionResult(reply_text="已完成核对", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    transport = _Transport()
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="检查消息顺序"), transport
    )

    assistant = final["messages"][-1]
    assert [step.get("afterBlockId") for step in assistant["toolSteps"]] == [
        "assistant-block-1",
        "assistant-block-2",
    ]
    assert assistant["contentBlocks"] == [
        {
            "id": "assistant-block-1",
            "seq": 0,
            "kind": "narration",
            "lifecycle": "sealed",
            "text": "先检查配置",
        },
        {
            "id": "tool-block:read-1",
            "seq": 1,
            "kind": "tool",
            "lifecycle": "sealed",
            "toolStepId": "read-1",
        },
        {
            "id": "assistant-block-2",
            "seq": 2,
            "kind": "narration",
            "lifecycle": "sealed",
            "text": "再核对样式",
        },
        {
            "id": "tool-block:grep-1",
            "seq": 3,
            "kind": "tool",
            "lifecycle": "sealed",
            "toolStepId": "grep-1",
        },
        {
            "id": "assistant-block-3",
            "seq": 4,
            "kind": "answer",
            "lifecycle": "sealed",
            "text": "已完成核对",
        },
    ]
    live_tool_snapshots = [
        patch["pending_tool_steps"]
        for patch in transport.patches
        if patch.get("pending_tool_steps")
    ]
    assert live_tool_snapshots[0][0]["afterBlockId"] == "assistant-block-1"
    assert live_tool_snapshots[-1][-1]["afterBlockId"] == "assistant-block-2"


@pytest.mark.asyncio
async def test_runner_hybrid_fallback_removes_discarded_text_and_tool_projection() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.assistant_delta("将被丢弃的 Hybrid narration")
        await events.seal_assistant_block("narration")
        await events.tool_step(
            {
                "id": "toolu-discarded",
                "name": "Read",
                "status": "running",
            }
        )
        await events.reset_hybrid_projection()
        return ChatExecutionResult(reply_text="Legacy final", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    transport = _Transport()
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="检查回退"),
        transport,
    )

    assistant = final["messages"][-1]
    assert assistant["text"] == "Legacy final"
    assert assistant.get("toolSteps") is None
    assert assistant["contentBlocks"] == [
        {
            "id": "block:answer",
            "seq": 0,
            "kind": "answer",
            "lifecycle": "sealed",
            "text": "Legacy final",
        }
    ]
    reset_patch = next(
        patch
        for patch in transport.patches
        if patch.get("pending_tool_steps") == []
        and patch.get("assistant_stream", {}).get("last_seq", 0) > 0
    )
    assert reset_patch["assistant_stream"]["blocks"] == []

@pytest.mark.asyncio
async def test_runner_preserves_thinking_text_and_tool_blocks_in_call_order() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.reasoning("先判断配置来源")
        await events.assistant_delta("我先读取配置")
        await events.seal_assistant_block("narration")
        await events.tool_step(
            {"id": "read-thinking", "name": "read_file", "status": "completed"}
        )
        await events.reasoning("再判断样式归属")
        await events.assistant_delta("结论已确认")
        await events.seal_assistant_block("answer")
        return ChatExecutionResult(reply_text="结论已确认", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="检查思考顺序"), _Transport()
    )

    assistant = final["messages"][-1]
    assert assistant["contentBlocks"] == [
        {
            "id": "assistant-block-1",
            "seq": 0,
            "kind": "thinking",
            "lifecycle": "sealed",
            "text": "先判断配置来源",
        },
        {
            "id": "assistant-block-2",
            "seq": 1,
            "kind": "narration",
            "lifecycle": "sealed",
            "text": "我先读取配置",
        },
        {
            "id": "tool-block:read-thinking",
            "seq": 2,
            "kind": "tool",
            "lifecycle": "sealed",
            "toolStepId": "read-thinking",
        },
        {
            "id": "assistant-block-3",
            "seq": 3,
            "kind": "thinking",
            "lifecycle": "sealed",
            "text": "再判断样式归属",
        },
        {
            "id": "assistant-block-4",
            "seq": 4,
            "kind": "answer",
            "lifecycle": "sealed",
            "text": "结论已确认",
        },
    ]


@pytest.mark.asyncio
async def test_react_tool_only_response_preserves_real_thinking_and_block_identity(
    monkeypatch,
) -> None:
    from types import SimpleNamespace

    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    lifecycle: list[tuple[str, Any]] = []

    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            from src.llm.router import ModelSpec
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(
            self, messages, tools=None, model_id=None,
            on_text_delta=None, on_reasoning_delta=None,
        ):
            self.calls += 1
            if self.calls == 1:
                on_reasoning_delta("先判断配置来源")
                return {
                    "role": "assistant", "content": "",
                    "tool_calls": [{
                        "id": "read-thinking", "type": "function",
                        "function": {"name": "test__list_dir", "arguments": "{}"},
                    }],
                }
            on_reasoning_delta("再判断样式归属")
            on_text_delta("结论已确认")
            return "结论已确认"

    class Client:
        def __init__(self, *args, **kwargs):
            pass

        def start(self):
            return True

        def list_tools(self):
            return [{"name": "list_dir", "inputSchema": {"type": "object"}}]

        def call_tool(self, name, arguments):
            return {"content": [{"type": "text", "text": "result.md"}]}

        def close(self):
            pass

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.mcp_react.McpClient", Client)
    monkeypatch.setattr(
        "src.adapters.ollama_adapter.model_supports_tool_calling", lambda _: True,
    )

    async def execute(_request, _state, events):
        outcome = run_mcp_react_loop(
            messages=[{"role": "user", "content": "检查"}],
            servers=[{"id": "test", "name": "Test", "endpoint": "unused"}],
            permission_mode="full",
            callbacks=ReActLifecycleCallbacks(
                on_reasoning=lambda value: lifecycle.append(("reasoning", value)),
                on_assistant_delta=lambda value: lifecycle.append(
                    ("assistant_delta", value)
                ),
                on_assistant_seal=lambda value: lifecycle.append(
                    ("assistant_seal", value)
                ),
                on_assistant_reset=lambda: lifecycle.append(("assistant_reset", None)),
                on_tool_step=lambda value: lifecycle.append(("tool_step", value)),
            ),
        )
        for kind, value in lifecycle:
            await events.emit(kind, value)
        return ChatExecutionResult(reply_text=outcome.output, agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    transport = _Transport()
    final = await runner.run_turn(ChatTurnRequest(run_id="run", text="检查"), transport)
    tool_steps = [value for kind, value in lifecycle if kind == "tool_step"]
    assert tool_steps and len({step["id"] for step in tool_steps}) == 1
    step_id = tool_steps[0]["id"]
    expected = [
        ("assistant-block-1", "thinking", "先判断配置来源"),
        (f"tool-block:{step_id}", "tool", None),
        ("assistant-block-2", "thinking", "再判断样式归属"),
        ("assistant-block-3", "answer", "结论已确认"),
    ]
    assert [
        (b["id"], b["kind"], b.get("text"))
        for b in final["messages"][-1]["contentBlocks"]
    ] == expected
    streams = [
        p["assistant_stream"] for p in transport.patches if "assistant_stream" in p
    ]
    # Ignore the initial empty snapshot, but not a later destructive reset.
    first = next(i for i, stream in enumerate(streams) if stream["blocks"])
    assert all(
        s["blocks"] and s["blocks"][0]["text"] == "先判断配置来源"
        for s in streams[first:-1]
    )


@pytest.mark.asyncio
async def test_runner_keeps_a_tool_first_turn_before_later_text() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.tool_step(
            {"id": "tool-first", "name": "read_file", "status": "completed"}
        )
        await events.assistant_delta("读取后继续核对")
        await events.seal_assistant_block("narration")
        await events.assistant_delta("核对完成")
        await events.seal_assistant_block("answer")
        return ChatExecutionResult(reply_text="核对完成", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="直接检查"), _Transport()
    )

    assert final["messages"][-1]["contentBlocks"] == [
        {
            "id": "tool-block:tool-first",
            "seq": 0,
            "kind": "tool",
            "lifecycle": "sealed",
            "toolStepId": "tool-first",
        },
        {
            "id": "assistant-block-1",
            "seq": 1,
            "kind": "narration",
            "lifecycle": "sealed",
            "text": "读取后继续核对",
        },
        {
            "id": "assistant-block-2",
            "seq": 2,
            "kind": "answer",
            "lifecycle": "sealed",
            "text": "核对完成",
        },
    ]


@pytest.mark.asyncio
async def test_runner_seals_complete_turn_evidence_and_preserves_run_file_history() -> (
    None
):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.tool_step(
            {
                "id": "edit-1",
                "name": "apply_patch",
                "status": "running",
                "fileDiff": {"path": "src/repeated.ts", "status": "M"},
            }
        )
        await events.files_changed(["src/repeated.ts"])
        await events.verification(
            {
                "title": "Focused checks",
                "conclusion": "passed",
                "steps": [{"id": "test-1", "name": "pytest", "status": "passed"}],
            }
        )
        return ChatExecutionResult(
            reply_text="done",
            agent_label="Agent",
            files_changed=("src/new.ts",),
        )

    runner, states, _hooks = _runner(execute)
    states["run"]["changed_files"] = ["src/repeated.ts", "src/old.ts"]

    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="edit"), _Transport()
    )

    assistant = final["messages"][-1]
    assert assistant["toolSteps"][0]["status"] == "completed"
    assert assistant["filesChanged"] == ["src/repeated.ts", "src/new.ts"]
    # Fixed G2 keeps verification on the source-ordered tool block; it does not
    # insert a second assistant message ahead of the provider text.
    sealed_cards = [
        message
        for message in final["messages"]
        if isinstance(message.get("verificationReport"), dict)
    ]
    assert sealed_cards == []
    assert assistant["toolSteps"][0]["verificationReport"]["changedFiles"] == [
        "src/repeated.ts",
    ]
    assert final["changed_files"] == [
        "src/repeated.ts",
        "src/old.ts",
        "src/new.ts",
    ]


@pytest.mark.asyncio
async def test_runner_enriches_the_ordered_verification_tool_block() -> None:
    """Fixed G2 renders structured verification on its original tool block."""
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.tool_step({"id": "t1", "name": "run", "status": "running"})
        await events.verification(
            {
                "title": "Focused checks",
                "conclusion": "passed",
                "steps": [{"id": "s1", "name": "pytest", "status": "passed"}],
            }
        )
        # Work continues after the same live tool block is enriched.
        await events.tool_step({"id": "t1", "name": "run", "status": "completed"})
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    transport = _Transport()
    final = await runner.run_turn(ChatTurnRequest(run_id="run", text="go"), transport)

    duplicate_cards = [
        message
        for message in final["messages"]
        if isinstance(message.get("verificationReport"), dict)
    ]
    assert duplicate_cards == []
    step = final["messages"][-1]["toolSteps"][0]
    assert step["verificationReport"]["title"] == "Focused checks"
    assert step["verificationReport"]["conclusion"] == "passed"
    assert final["messages"][-1]["text"] == "done"
    verification_patches = [
        patch for patch in transport.patches if "verification_report" in patch
    ]
    assert len(verification_patches) == 1


@pytest.mark.asyncio
async def test_runner_dedupes_repeated_verification_tool_enrichment() -> None:
    """Re-submitting a report updates one tool block without a second owner."""
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    report = {
        "title": "Focused checks",
        "conclusion": "passed",
        "steps": [{"id": "s1", "name": "pytest", "status": "passed"}],
    }

    async def execute(_request, _state, events):
        await events.tool_step({"id": "verify-1", "name": "verify", "status": "completed"})
        await events.verification(report)
        await events.verification(report)
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="go"), _Transport()
    )

    sealed_cards = [
        message
        for message in final["messages"]
        if isinstance(message.get("verificationReport"), dict)
    ]
    assert sealed_cards == []
    assert final["messages"][-1]["toolSteps"][0]["verificationReport"] == report
    assert final["verification_report"]["title"] == "Focused checks"


@pytest.mark.asyncio
async def test_runner_enriches_the_ordered_diff_tool_block() -> None:
    """Fixed G2 renders a Diff result on its source-ordered tool block."""
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.tool_step({"id": "diff-1", "name": "diff", "status": "completed"})
        await events.diff(
            {
                "title": "Edit summary",
                "files": [{"path": "src/a.ts", "status": "M"}],
            }
        )
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="go"), _Transport()
    )

    sealed_cards = [
        message
        for message in final["messages"]
        if isinstance(message.get("diffSummary"), dict)
    ]
    assert sealed_cards == []
    assert final["messages"][-1]["toolSteps"][0]["diffSummary"]["title"] == "Edit summary"
    assert final["messages"][-1]["text"] == "done"


@pytest.mark.asyncio
async def test_runner_binds_run_owned_shell_context_during_execution() -> None:
    from src.bg_jobs import get_bg_job_context
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.foreground_shell import get_foreground_context
    from src.workspace import require_workspace

    seen: list[tuple[dict[str, Any] | None, dict[str, Any] | None, str]] = []

    async def execute(request, _state, _events):
        seen.append(
            (
                get_bg_job_context(),
                get_foreground_context(),
                str(require_workspace()),
            )
        )
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="go"), _Transport()
    )

    expected = {
        "run_id": "run",
        "workspace_id": "ws-original",
        "workspace_path": "/original",
    }
    assert final["status"] == "idle"
    assert seen == [(expected, expected, "/original")]
    assert get_bg_job_context() is None
    assert get_foreground_context() is None


@pytest.mark.asyncio
async def test_runner_pauses_for_approval_without_sealing() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.tool_step(
            {
                "id": "t1",
                "name": "clutch-tools__run_command",
                "arguments": {"command": "ctyun-solo --help"},
                "status": "awaiting",
                "step_index": 0,
            }
        )
        return ChatExecutionResult(
            reply_text="",
            agent_label="Agent",
            approval_required={"tool_call_id": "t1", "func_name": "shell"},
            state_patch={"active_agent": "云宝助手"},
        )

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="run"), _Transport()
    )

    assert final["status"] == "awaiting_human"
    assert final["active_agent"] == "云宝助手"
    assert final["pending_tool_steps"][-1] == {
        "id": "t1",
        "kind": "execute",
        "tool": "clutch-tools__run_command",
        "status": "awaiting",
        "title": "clutch-tools__run_command",
        "arguments": {"command": "ctyun-solo --help"},
        "stepIndex": 0,
    }
    assert final["messages"][-1]["agent"] == "User"


@pytest.mark.asyncio
async def test_runner_keeps_ordered_stream_across_tool_approval_resume() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    executions = 0

    async def execute(request, state, events):
        nonlocal executions
        executions += 1
        if executions == 1:
            await events.assistant_delta("先申请运行命令")
            await events.seal_assistant_block("narration")
            await events.tool_step(
                {
                    "id": "shell-1",
                    "name": "clutch-tools__run_command",
                    "status": "awaiting",
                }
            )
            return ChatExecutionResult(
                reply_text="",
                agent_label="Agent",
                approval_required={
                    "kind": "tool",
                    "tool_call_id": "shell-1",
                    "func_name": "clutch-tools__run_command",
                    "func_args": {"command": "pnpm test"},
                },
            )

        assert request.persist_user is False
        assert state["assistant_stream"]["blocks"] == [
                {
                    "block_id": "assistant-block-1",
                    "seq": 0,
                    "kind": "narration",
                    "lifecycle": "sealed",
                    "text": "先申请运行命令",
                    "sealed": True,
                },
                {
                    "block_id": "tool-block:shell-1",
                    "seq": 1,
                    "kind": "tool",
                    "lifecycle": "awaiting",
                    "tool_step_id": "shell-1",
                    "sealed": False,
                },
        ]
        assert state["pending_tool_steps"][0]["afterBlockId"] == "assistant-block-1"
        await events.tool_step(
            {
                "id": "shell-1",
                "name": "clutch-tools__run_command",
                "status": "completed",
            }
        )
        await events.assistant_delta("命令执行完成")
        await events.seal_assistant_block("answer")
        return ChatExecutionResult(reply_text="命令执行完成", agent_label="Agent")

    runner, _states, _hooks = _runner(execute)
    paused = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="运行测试"), _Transport()
    )

    assert paused["status"] == "awaiting_human"
    assert paused["assistant_stream"]["blocks"][0]["text"] == "先申请运行命令"
    assert paused["pending_tool_steps"][0]["afterBlockId"] == "assistant-block-1"

    final = await runner.resolve_approval(
        "run",
        _Transport(),
        decision="approve",
        instructions="",
        pending={
            "kind": "tool",
            "agent_id": "clutch-agent",
            "reply_label": "Agent",
            "chat_messages": [{"role": "user", "content": "运行测试"}],
            "servers": [{"id": "clutch-tools", "virtual": True}],
            "tool_call_id": "shell-1",
            "func_name": "clutch-tools__run_command",
            "func_args": {"command": "pnpm test"},
            "step_idx": 0,
            "step_id": "shell-1",
        },
    )

    assistant = final["messages"][-1]
    assert assistant["contentBlocks"] == [
        {
            "id": "assistant-block-1",
            "seq": 0,
            "kind": "narration",
            "lifecycle": "sealed",
            "text": "先申请运行命令",
        },
        {
            "id": "tool-block:shell-1",
            "seq": 1,
            "kind": "tool",
            "lifecycle": "sealed",
            "toolStepId": "shell-1",
        },
        {
            "id": "assistant-block-2",
            "seq": 2,
            "kind": "answer",
            "lifecycle": "sealed",
            "text": "命令执行完成",
        },
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("body_kind", ["narration", "answer"])
async def test_runner_seals_ordered_stream_when_tool_approval_is_rejected(body_kind) -> None:
    from src.chat_runner import ChatExecutionResult

    async def execute(_request, _state, _events):
        return ChatExecutionResult(reply_text="unused", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    states["run"].update(
        {
            "status": "awaiting_human",
            "active_agent": "Agent",
            "assistant_stream": {
                "turn_id": "approval-turn-reject",
                "last_seq": 3,
                "blocks": [
                    {
                        "block_id": "assistant-block-1",
                        "kind": body_kind,
                        "text": "准备执行命令",
                        "sealed": True,
                    },
                    {
                        "block_id": "tool-block:shell-reject",
                        "kind": "tool",
                        "tool_step_id": "shell-reject",
                        "sealed": True,
                    },
                ],
            },
            "pending_tool_steps": [
                {
                    "id": "shell-reject",
                    "kind": "execute",
                    "tool": "run_command",
                    "status": "awaiting",
                    "title": "Run command",
                }
            ],
        }
    )

    final = await runner.reject_approval(
        "run",
        _Transport(),
        reason="用户拒绝执行命令。",
    )

    assert final["messages"][-1]["contentBlocks"] == [
        {
            "id": "assistant-block-1",
            "seq": 0,
            "kind": body_kind,
            "lifecycle": "sealed",
            "text": "准备执行命令",
        },
        {
            "id": "tool-block:shell-reject",
            "seq": 1,
            "kind": "tool",
            "lifecycle": "failed",
            "toolStepId": "shell-reject",
        },
    ]
    assert final["messages"][-1]["agent"] == "Agent"
    assert final["messages"][-1]["text"] == ("准备执行命令" if body_kind == "answer" else "")
    assert final["assistant_stream"] == {
        "turn_id": "approval-turn-reject",
        "last_seq": 0,
        "blocks": [],
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("steps", [
    ["1. 补测试", "2) 接入组件"],
    [{"content": "1. 补测试", "label": "RED"}, {"content": "2) 接入组件", "label": "GREEN"}],
])
async def test_runner_seals_plan_pause_as_pending_plan_card(steps: list[Any]) -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.tool_step(
            {
                "id": "plan-1",
                "name": "clutch-tools__propose_plan",
                "status": "awaiting",
            }
        )
        return ChatExecutionResult(
            reply_text="",
            agent_label="云宝助手",
            approval_required={
                "kind": "plan",
                "tool_call_id": "plan-1",
                "func_name": "clutch-tools__propose_plan",
                "func_args": {
                    "title": "同步消息流",
                    "steps": steps,
                    "summary": "采用上游结构",
                },
            },
        )

    runner, _states, _hooks = _runner(execute)
    transport = _Transport()
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="执行迁移"), transport
    )

    assert final["status"] == "awaiting_human"
    assert final["approval_required"]["kind"] == "plan"
    plan = _plan_receipt(final["messages"][-1])
    assert plan == {
        "title": "同步消息流",
        "steps": ["补测试", "接入组件"],
        "summary": "采用上游结构",
        "kind": "plan_review",
        "status": "pending",
        "toolCallId": "plan-1",
    }
    assert final["messages"][-1]["contentBlocks"] == [
        {
            "id": f"block:{final['messages'][-1]['id']}:plan",
                "seq": 0,
                "kind": "interaction-receipt",
                "interaction": "plan",
                "lifecycle": "awaiting",
            "payload": plan,
        }
    ]
    assert transport.messages[-1]["id"] == final["messages"][-1]["id"]


@pytest.mark.asyncio
async def test_runner_seals_shell_pause_as_specialized_approval_card() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.tool_step(
            {
                "id": "shell-1",
                "name": "clutch-tools__run_terminal_cmd",
                "arguments": {
                    "command": "rm -rf build/cache",
                    "cwd": "/workspace",
                },
                "status": "awaiting",
            }
        )
        return ChatExecutionResult(
            reply_text="",
            agent_label="云宝助手",
            approval_required={
                "tool_call_id": "shell-1",
                "func_name": "clutch-tools__run_terminal_cmd",
                "func_args": {
                    "command": "rm -rf build/cache",
                    "cwd": "/workspace",
                },
            },
        )

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="清理缓存"), _Transport()
    )

    assert _plan_receipt(final["messages"][-1]) == {
        "title": "Approve command",
        "steps": [],
        "kind": "shell",
        "status": "pending",
        "toolCallId": "shell-1",
        "toolName": "clutch-tools__run_terminal_cmd",
        "command": "rm -rf build/cache",
        "cwd": "/workspace",
        "danger": "Potentially destructive command",
    }


@pytest.mark.asyncio
async def test_runner_seals_upstream_multi_question_pause() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, _events):
        return ChatExecutionResult(
            reply_text="",
            agent_label="云宝助手",
            approval_required={
                "kind": "question",
                "tool_call_id": "question-1",
                "func_name": "clutch-tools__ask_user_question",
                "func_args": {
                    "questions": [
                        {
                            "question": "选择数据库？",
                            "header": "存储",
                            "options": [
                                {
                                    "label": "Postgres（推荐）",
                                    "description": "适合多人协作",
                                },
                                {"label": "SQLite"},
                            ],
                        },
                        {
                            "question": "需要哪些能力？",
                            "options": [{"label": "备份"}, {"label": "审计"}],
                            "multi_select": True,
                        },
                    ]
                },
            },
        )

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="请我选择"), _Transport()
    )

    card = _question_receipt(final["messages"][-1])
    assert card["questionId"] == "question-1"
    assert card["question"] == "选择数据库？"
    assert len(card["questions"]) == 2
    assert card["questions"][0]["header"] == "存储"
    assert card["questions"][0]["options"][0]["description"] == "适合多人协作"
    assert card["questions"][1]["multiSelect"] is True
    assert card["questions"][1]["allowOther"] is True


@pytest.mark.asyncio
async def test_runner_seals_patch_pause_as_specialized_diff_approval_card() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    patch = "*** Begin Patch\n*** Update File: src/App.tsx\n@@\n-old\n+next\n*** End Patch"

    async def execute(_request, _state, events):
        await events.tool_step(
            {
                "id": "edit-1",
                "name": "clutch-tools__apply_patch",
                "arguments": {"patch": patch},
                "status": "awaiting",
            }
        )
        return ChatExecutionResult(
            reply_text="",
            agent_label="云宝助手",
            approval_required={
                "tool_call_id": "edit-1",
                "func_name": "clutch-tools__apply_patch",
                "func_args": {"patch": patch},
            },
        )

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="修改界面"), _Transport()
    )

    card = _plan_receipt(final["messages"][-1])
    assert card["kind"] == "diff"
    assert card["toolCallId"] == "edit-1"
    assert card["files"][0]["path"] == "src/App.tsx"
    assert any(line["type"] == "addition" for line in card["files"][0]["diffs"])


@pytest.mark.asyncio
async def test_runner_merges_todos_by_id_when_callback_requests_merge() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.todo(
            [{"id": "build", "content": "接入组件", "status": "in_progress"}],
            merge=True,
        )
        return ChatExecutionResult(reply_text="继续", agent_label="云宝助手")

    runner, states, _hooks = _runner(execute)
    states["run"]["agent_todos"] = [
        {"id": "inspect", "content": "审计结构", "status": "completed"},
        {"id": "build", "content": "旧描述", "status": "pending"},
    ]

    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="继续"), _Transport()
    )

    assert final["agent_todos"] == [
        {"id": "inspect", "content": "审计结构", "status": "completed"},
        {"id": "build", "content": "接入组件", "status": "in_progress"},
    ]
    assert semantic_block_payload(
        final["messages"][-1],
        kind="todo-receipt",
    ) == final["agent_todos"]
    assert any(
        block["kind"] == "todo-receipt"
        and block["payload"] == final["agent_todos"]
        for block in final["messages"][-1]["contentBlocks"]
    )


@pytest.mark.asyncio
async def test_runner_does_not_repeat_previous_todos_on_an_unrelated_turn() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, _events):
        return ChatExecutionResult(reply_text="普通回答", agent_label="云宝助手")

    runner, states, _hooks = _runner(execute)
    states["run"]["agent_todos"] = [
        {"id": "old", "content": "上一轮任务", "status": "completed"}
    ]

    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="问一个无关问题"), _Transport()
    )

    assert final["agent_todos"][0]["id"] == "old"
    assert "todoList" not in final["messages"][-1]


@pytest.mark.asyncio
async def test_runner_does_not_write_non_contract_goal_or_bg_jobs_message_fields() -> (
    None
):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, _state, events):
        await events.goal({"title": "同步结构", "progress": 60, "done": False})
        await events.background_job(
            {
                "id": "job-1",
                "command": "pnpm test",
                "title": "测试",
                "status": "done",
            }
        )
        return ChatExecutionResult(reply_text="继续", agent_label="云宝助手")

    runner, _states, _hooks = _runner(execute)
    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="继续"), _Transport()
    )

    assistant = final["messages"][-1]
    assert "goal" not in assistant
    assert "bgJobs" not in assistant
    assert final["agent_goal"]["title"] == "同步结构"
    assert final["bg_jobs"][0]["id"] == "job-1"


@pytest.mark.asyncio
async def test_supplement_segment_survives_approval_and_resume():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.chat_history import history_for_llm

    async def execute(request, state, events):
        if request.approval_resume:
            await events.tool_step({"id": "plan-1", "name": "propose_plan", "status": "completed"})
            await events.assistant_delta("G")
            await events.seal_assistant_block("answer")
            return ChatExecutionResult(reply_text="G", agent_label="Test")
        await events.assistant_delta("F")
        await events.seal_assistant_block("answer")
        runner._queue.enqueue("run", text="B", client_message_id="B", steer=True)
        await events.injected("B", "B", [], require_queued=True)
        await events.tool_step({"id": "plan-1", "name": "propose_plan", "status": "awaiting"})
        return ChatExecutionResult(reply_text="", agent_label="Test", approval_required=_pending_approval())

    runner, states, _ = _runner(execute)
    paused = await runner.run_turn(ChatTurnRequest(run_id="run", text="A", client_message_id="A"), _Transport())
    assert paused["messages"][-1]["turnId"] == "B"
    assert paused["messages"][-1]["executionTurnId"] == "A"
    await runner.resolve_approval("run", _Transport(), decision="approve", instructions="", pending=paused["approval_required"])
    messages = states["run"]["messages"]
    assert messages[-1]["turnId"] == "B"
    assert messages[-1]["executionTurnId"] == "A"
    assert [(m["role"], m["content"]) for m in history_for_llm(messages, include_execution_receipts=False)] == [
        ("user", "A"), ("assistant", "F"), ("user", "B"), ("assistant", "G"),
    ]
    assert sum(len(m.get("toolSteps", [])) for m in messages) == 1


def _pending_approval(*, kind: str = "plan") -> dict[str, Any]:
    if kind == "question":
        func_name = "clutch-tools__ask_user_question"
        func_args = {
            "question": "选择哪套结构？",
            "options": [
                {"id": "upstream", "label": "上游"},
                {"id": "legacy", "label": "旧结构"},
            ],
        }
    else:
        func_name = "clutch-tools__propose_plan"
        func_args = {
            "title": "同步消息流",
            "steps": ["补测试", "迁结构"],
        }
    return {
        "kind": kind,
        "agent_id": "clutch-agent",
        "reply_label": "云宝助手",
        "chat_messages": [{"role": "user", "content": "继续"}],
        "servers": [{"id": "clutch-tools", "virtual": True}],
        "tool_call_id": f"{kind}-1",
        "func_name": func_name,
        "func_args": func_args,
        "step_idx": 0,
        "step_id": f"{kind}-1",
    }


@pytest.mark.parametrize("kind", ["plan", "question"])
def test_decision_updates_exact_step_even_with_a_later_pending_lookalike(kind):
    from src.chat_runner import _approval_pause_message, project_approval_decision

    pending = {**_pending_approval(kind=kind), "step_id": "current-step", "tool_call_id": "reused-provider-id"}
    current = _approval_pause_message(pending, "Test")
    later = _approval_pause_message({**pending, "step_id": "other-step"}, "Test")
    result = project_approval_decision([current, later], pending, decision="deny", instructions="")
    read = _plan_receipt if kind == "plan" else _question_receipt
    assert read(result.messages[0])["status"] == "cancelled"
    assert read(result.messages[1])["status"] == "pending"


def test_legacy_decision_does_not_pick_one_of_multiple_idless_plan_cards() -> None:
    from src.chat_runner import project_approval_decision

    pending = _pending_approval()
    messages = [
        {"id": key, "agent": "Test", "text": "", "planCard": {
            "title": key, "steps": ["inspect"], "status": "pending",
        }}
        for key in ("plan-before", "plan-after")
    ]
    result = project_approval_decision(messages, pending, decision="deny", instructions="")
    assert result.messages == messages


def test_background_list_keeps_completed_history_from_previous_process() -> None:
    from src.chat_runner import ChatRunner

    state = initial_state("run")
    state["bg_jobs"] = [
        {"id": "historical", "command": "printf old", "status": "done", "output": "old", "exit_code": 0},
    ]
    next_state, projected = ChatRunner._merge_event_patch(
        state,
        {
            "__background_job__": {
                "jobs": [{"id": "fresh", "title": "new", "status": "completed"}],
                "replace": True,
            }
        },
    )

    assert projected["bg_jobs"] == [
        {"id": "historical", "command": "printf old", "status": "done", "output": "old", "exit_code": 0},
        {"id": "fresh", "title": "new", "status": "completed"}
    ]
    assert next_state["bg_jobs"] == projected["bg_jobs"]


def test_runner_upserts_live_subtask_updates_by_id() -> None:
    from src.chat_runner import ChatRunner

    state = initial_state("run")
    state["pending_subtasks"] = [
        {"id": "sub-1", "title": "Audit", "status": "running"},
    ]
    next_state, projected = ChatRunner._merge_event_patch(
        state,
        {
            "__subtask__": {
                "id": "sub-1",
                "title": "Audit",
                "status": "done",
                "summary": "mapped",
            }
        },
    )

    assert projected["pending_subtasks"] == [
        {
            "id": "sub-1",
            "title": "Audit",
            "status": "done",
            "summary": "mapped",
        }
    ]
    assert next_state["pending_subtasks"] == projected["pending_subtasks"]


@pytest.mark.asyncio
async def test_runner_approval_updates_plan_card_before_resuming_tool() -> None:
    from src.chat_runner import ChatExecutionResult

    observed: dict[str, Any] = {}

    async def execute(request, state, events):
        observed["resume"] = request.approval_resume
        observed["card_status"] = _plan_receipt(state["messages"][-1])["status"]
        await events.tool_step(
            {
                "id": "plan-1",
                "name": "clutch-tools__propose_plan",
                "status": "completed",
            }
        )
        return ChatExecutionResult(reply_text="开始执行", agent_label="云宝助手")

    runner, states, _hooks = _runner(execute)
    states["run"].update(
        {
            "status": "awaiting_human",
            "approval_required": {"kind": "plan"},
            "messages": [
                {
                    "id": "plan-message",
                    "agent": "云宝助手",
                    "text": "",
                    "planCard": {
                        "title": "同步消息流",
                        "toolCallId": "plan-1",
                        "steps": ["补测试", "迁结构"],
                        "status": "pending",
                    },
                }
            ],
        }
    )

    final = await runner.resolve_approval(
        "run",
        _Transport(),
        decision="approve",
        instructions="",
        pending={**_pending_approval(), "files_changed": ["preview.html"], "html_wrapup_nudged": True,
                 "answer_prefix": "001 首段\n\n", "output_limit_recoveries": 1},
    )

    assert observed["card_status"] == "approved"
    assert observed["resume"]["approved_tool"]["func_name"].endswith("propose_plan")
    assert observed["resume"]["approved_tool"]["files_changed"] == ["preview.html"]
    assert observed["resume"]["approved_tool"]["html_wrapup_nudged"] is True
    assert observed["resume"]["approved_tool"]["answer_prefix"] == "001 首段\n\n"
    assert observed["resume"]["approved_tool"]["output_limit_recoveries"] == 1
    assert _plan_receipt(final["messages"][0])["status"] == "approved"
    assert final["messages"][-1]["text"] == "开始执行"


@pytest.mark.asyncio
async def test_runner_approval_updates_specialized_tool_card_before_resume() -> None:
    from src.chat_runner import ChatExecutionResult

    observed: dict[str, Any] = {}

    async def execute(_request, state, _events):
        observed["card_status"] = _plan_receipt(state["messages"][0])["status"]
        return ChatExecutionResult(reply_text="命令已执行", agent_label="云宝助手")

    runner, states, _hooks = _runner(execute)
    states["run"].update(
        {
            "status": "awaiting_human",
            "approval_required": {"kind": "tool"},
            "messages": [
                {
                    "id": "approval-message",
                    "agent": "云宝助手",
                    "text": "",
                    "planCard": {
                        "title": "Approve command",
                        "steps": [],
                        "kind": "shell",
                        "status": "pending",
                        "toolCallId": "shell-1",
                        "command": "pwd",
                    },
                }
            ],
        }
    )

    final = await runner.resolve_approval(
        "run",
        _Transport(),
        decision="approve",
        instructions="",
        pending={
            "kind": "tool",
            "tool_call_id": "shell-1",
            "func_name": "clutch-tools__run_terminal_cmd",
            "func_args": {"command": "pwd"},
            "chat_messages": [],
            "servers": [],
        },
    )

    assert observed["card_status"] == "approved"
    assert _plan_receipt(final["messages"][0])["status"] == "approved"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("decision", "expected_session_key_count"),
    [("approve_once", 0), ("approve_session", 1)],
)
async def test_runner_tool_approval_preserves_once_vs_session_scope(
    decision: str,
    expected_session_key_count: int,
) -> None:
    from src.chat_runner import ChatExecutionResult
    from src.mcp_pending import clear_mcp_approval_state, get_approved_mcp_keys

    async def execute(_request, _state, _events):
        return ChatExecutionResult(reply_text="命令已执行", agent_label="云宝助手")

    clear_mcp_approval_state("run")
    runner, states, _hooks = _runner(execute)
    states["run"].update(
        {
            "status": "awaiting_human",
            "approval_required": {"kind": "tool"},
            "messages": [
                {
                    "id": "approval-message",
                    "agent": "云宝助手",
                    "text": "",
                    "planCard": {
                        "title": "Approve command",
                        "steps": [],
                        "kind": "shell",
                        "status": "pending",
                        "toolCallId": "shell-1",
                        "command": "pwd",
                    },
                }
            ],
        }
    )

    final = await runner.resolve_approval(
        "run",
        _Transport(),
        decision=decision,
        instructions="",
        pending={
            "kind": "tool",
            "tool_call_id": "shell-1",
            "func_name": "clutch-tools__run_terminal_cmd",
            "func_args": {"command": "pwd"},
            "chat_messages": [],
            "servers": [],
        },
    )

    assert _plan_receipt(final["messages"][0])["status"] == "approved"
    assert len(get_approved_mcp_keys("run")) == expected_session_key_count
    clear_mcp_approval_state("run")


@pytest.mark.asyncio
async def test_runner_tool_feedback_is_persisted_on_the_card_and_rejection() -> None:
    from src.chat_runner import ChatExecutionResult

    async def execute(_request, _state, _events):
        return ChatExecutionResult(reply_text="unused", agent_label="云宝助手")

    runner, states, _hooks = _runner(execute)
    states["run"].update(
        {
            "status": "awaiting_human",
            "approval_required": {"kind": "tool"},
            "messages": [
                {
                    "id": "approval-message",
                    "agent": "云宝助手",
                    "text": "",
                    "planCard": {
                        "title": "Approve command",
                        "steps": [],
                        "kind": "shell",
                        "status": "pending",
                        "toolCallId": "shell-feedback",
                        "command": "rm -rf build/cache",
                    },
                }
            ],
        }
    )

    final = await runner.resolve_approval(
        "run",
        _Transport(),
        decision="retry",
        instructions="请改为只清理临时目录",
        pending={
            "kind": "tool",
            "tool_call_id": "shell-feedback",
            "func_name": "clutch-tools__run_terminal_cmd",
            "func_args": {"command": "rm -rf build/cache"},
            "chat_messages": [],
            "servers": [],
        },
    )

    assert _plan_receipt(final["messages"][0])["status"] == "cancelled"
    assert _plan_receipt(final["messages"][0])["note"] == "请改为只清理临时目录"
    assert len(final["messages"]) == 1
    assert final["messages"][0]["text"] == ""


@pytest.mark.asyncio
async def test_runner_plan_revision_preserves_step_comments_and_requests_new_plan() -> (
    None
):
    from src.chat_runner import ChatExecutionResult

    observed: dict[str, Any] = {}

    async def execute(request, state, _events):
        observed["resume"] = request.approval_resume
        observed["card"] = _plan_receipt(state["messages"][-1])
        return ChatExecutionResult(reply_text="我会重拟计划", agent_label="云宝助手")

    runner, states, _hooks = _runner(execute)
    states["run"]["messages"] = [
        {
            "id": "plan-message",
            "agent": "云宝助手",
            "text": "",
            "planCard": {
                "title": "同步消息流",
                "toolCallId": "plan-1",
                "steps": ["补测试", "迁结构"],
                "status": "pending",
            },
        }
    ]

    instructions = (
        '{"note":"以新版为基线","stepComments":['
        '{"step":2,"text":"迁结构","comment":"不要保留旧 ChatFeed"}]}'
    )
    await runner.resolve_approval(
        "run",
        _Transport(),
        decision="retry",
        instructions=instructions,
        pending={**_pending_approval(), "answer_prefix": "001 正文", "output_limit_recoveries": 1},
    )

    assert observed["card"]["status"] == "revised"
    assert observed["card"]["stepComments"] == ["", "不要保留旧 ChatFeed"]
    assert "approved_tool" not in observed["resume"]
    assert observed["resume"]["mcp_resume"]["answer_prefix"] == "001 正文"
    assert observed["resume"]["mcp_resume"]["output_limit_recoveries"] == 1
    feedback = observed["resume"]["mcp_resume"]["chat_messages"][-1]
    assert feedback["role"] == "tool"
    assert "Call propose_plan again" in feedback["content"]


@pytest.mark.asyncio
async def test_runner_question_answer_updates_card_and_resumes_with_selection() -> None:
    from src.chat_runner import ChatExecutionResult

    observed: dict[str, Any] = {}

    async def execute(request, state, _events):
        observed["selected"] = request.approval_resume["approved_tool"]["func_args"][
            "selected"
        ]
        observed["card"] = _question_receipt(state["messages"][-1])
        return ChatExecutionResult(reply_text="采用上游结构", agent_label="云宝助手")

    runner, states, _hooks = _runner(execute)
    states["run"]["messages"] = [
        {
            "id": "question-message",
            "agent": "云宝助手",
            "text": "",
            "questionCard": {
                "questionId": "question-1",
                "question": "选择哪套结构？",
                "options": [
                    {"id": "upstream", "label": "上游"},
                    {"id": "legacy", "label": "旧结构"},
                ],
                "status": "pending",
            },
        }
    ]

    await runner.resolve_approval(
        "run",
        _Transport(),
        decision="approve",
        instructions='{"id":"upstream","label":"上游"}',
        pending=_pending_approval(kind="question"),
    )

    assert observed["selected"] == {"id": "upstream", "label": "上游"}
    assert observed["card"]["status"] == "answered"
    assert observed["card"]["selectedId"] == "upstream"


@pytest.mark.asyncio
async def test_runner_multi_question_answer_persists_answers_before_resume() -> None:
    from src.chat_runner import ChatExecutionResult

    observed: dict[str, Any] = {}

    async def execute(request, state, _events):
        observed["selected"] = request.approval_resume["approved_tool"]["func_args"][
            "selected"
        ]
        observed["card"] = _question_receipt(state["messages"][-1])
        return ChatExecutionResult(reply_text="已采用选择", agent_label="云宝助手")

    runner, states, _hooks = _runner(execute)
    questions = [
        {
            "id": "storage",
            "question": "选择数据库？",
            "options": [{"id": "pg", "label": "Postgres"}],
        },
        {
            "id": "features",
            "question": "需要哪些能力？",
            "options": [{"id": "backup", "label": "备份"}],
            "multiSelect": True,
        },
    ]
    states["run"]["messages"] = [
        {
            "id": "question-message",
            "agent": "云宝助手",
            "text": "",
            "questionCard": {
                "questionId": "question-1",
                "question": "选择数据库？",
                "options": questions[0]["options"],
                "questions": questions,
                "status": "pending",
            },
        }
    ]
    response = {
        "answers": {
            "storage": {"kind": "single", "optionId": "pg"},
            "features": {"kind": "multi", "optionIds": ["backup"]},
        },
        "method": "click",
    }
    pending = _pending_approval(kind="question")
    pending["func_args"] = {"questions": questions}

    await runner.resolve_approval(
        "run",
        _Transport(),
        decision="approve",
        instructions=json.dumps(response, ensure_ascii=False),
        pending=pending,
    )

    assert observed["selected"] == response
    assert observed["card"]["status"] == "answered"
    assert observed["card"]["answers"] == response["answers"]


@pytest.mark.asyncio
async def test_runner_clears_stale_approval_state_on_new_turn_and_stop() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    async def execute(_request, state, _events):
        assert state["approval_required"] is None
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    states["run"]["approval_required"] = {
        "tool_call_id": "stale",
        "func_name": "shell",
    }

    final = await runner.run_turn(
        ChatTurnRequest(run_id="run", text="retry"), _Transport()
    )

    assert final["approval_required"] is None

    states["run"]["approval_required"] = {
        "tool_call_id": "stale-again",
        "func_name": "shell",
    }
    stopped = await runner.stop("run")
    assert stopped["approval_required"] is None


@pytest.mark.asyncio
async def test_runner_error_closes_live_fields_and_records_failure() -> None:
    from src.chat_runner import ChatTurnRequest

    async def execute(_request, _state, events):
        await events.tool_step({"id": "t1", "name": "read", "status": "running"})
        raise RuntimeError("boom")

    runner, _states, hooks = _runner(execute)
    transport = _Transport()
    final = await runner.run_turn(ChatTurnRequest(run_id="run", text="run"), transport)

    assert final["status"] == "failed"
    assert final["pending_tool_steps"] == []
    assert final["live_reasoning"] == ""
    assert all(message["agent"] != "Supervisor" for message in final["messages"])
    assert final["messages"][-1]["text"] == ""
    assert final["messages"][-1]["status"] == "FAILED"
    assert final["messages"][-1]["toolSteps"][0]["status"] == "failed"
    assert transport.errors == [{"code": "run_failed", "message": "boom"}]
    assert hooks.activities[-1] == "finish"


@pytest.mark.parametrize("failed", [False, True])
def test_workflow_step_captures_requests_and_cli_without_cross_step_leak(failed):
    from src.chat_runner import SynchronousRunnerLifecycle
    from src.llm.context_usage import begin_cli_turn, measure_model_request, measure_transport_attempt

    patches = []
    lifecycle = SynchronousRunnerLifecycle(initial_state("run-workflow"), patches.append)
    lifecycle.react_callbacks().on_loop_step(2)
    assert patches[-1]["assistant_stream"]["execution_steps"] == 2
    with measure_model_request("fixture", "model"):
        assert patches[-1]["pending_model_requests"]["incomplete"] == 1
        with measure_transport_attempt("fixture") as attempt:
            attempt["usage"] = {"inputTokens": 7}
    update = begin_cli_turn("cli-workflow", "codex")
    update({"outcome": "reported_completed", "usage": {"inputTokens": 9}})
    fields = (lifecycle.fail_message_fields("failed after request") if failed
              else lifecycle.finish_message_fields("answer"))
    measured = fields["modelRequests"]
    assert fields["executionSteps"] == 2
    assert measured["requests"][0]["purpose"] == "workflow"
    assert measured["requests"][0]["attempts"][0]["usage"] == {"inputTokens": 7}
    assert measured["cliTurns"][0]["id"] == "cli-workflow"
    update({"outcome": "reported_failed", "usage": None})
    assert measured["cliTurns"][0]["outcome"] == "reported_completed"
    assert begin_cli_turn("outside-step", "codex") is None
    next_step = SynchronousRunnerLifecycle(lifecycle.state, patches.append)
    assert "modelRequests" not in next_step.finish_message_fields("next answer")


def test_workflow_loop_before_output_retains_steps_on_stop_without_a_bubble():
    from src.chat_runner import SynchronousRunnerLifecycle

    state = {**initial_state("run-workflow-stop"), "workflow_id": "flow"}
    lifecycle = SynchronousRunnerLifecycle(state, lambda _patch: None)
    try:
        lifecycle.react_callbacks().on_loop_step(1)
        fields = lifecycle.events.interrupted_message_fields(
            lifecycle.state, "stopped", lifecycle="cancelled",
        )
        assert fields["executionSteps"] == 1
        assert fields["turnId"] == lifecycle.events.turn_id
        assert "contentBlocks" not in fields
        assert "modelRequests" not in fields
    finally:
        lifecycle.close()


def test_synchronous_failure_seals_real_evidence_without_error_prose() -> None:
    from src.chat_runner import SynchronousRunnerLifecycle

    patches: list[dict[str, Any]] = []
    lifecycle = SynchronousRunnerLifecycle(initial_state("run-sync-failure"), patches.append)
    lifecycle.on_text_delta("先检查环境。")
    lifecycle.on_tool_step({"id": "read-1", "name": "Read", "status": "running"})

    fields = lifecycle.fail_message_fields("provider unavailable")

    assert fields["toolSteps"][0]["status"] == "failed"
    assert fields["contentBlocks"] == [
        {
            "id": "assistant-block-1",
            "seq": 0,
            "kind": "narration",
            "lifecycle": "sealed",
            "text": "先检查环境。",
        },
        {
            "id": "tool-block:read-1",
            "seq": 1,
            "kind": "tool",
            "lifecycle": "failed",
            "toolStepId": "read-1",
        },
        {
            "id": f"block:{lifecycle.events.turn_id}:error",
            "seq": 2,
            "kind": "error",
            "lifecycle": "failed",
            "payload": {"message": "provider unavailable", "code": "run_failed"},
        },
    ]


@pytest.mark.asyncio
async def test_runner_binds_workspace_once_even_if_active_workspace_changes() -> None:
    from src.chat_runner import (
        ChatExecutionResult,
        ChatRunner,
        ChatRunnerDependencies,
        ChatTurnRequest,
    )

    states = {"run": initial_state("run")}
    active = {"id": "ws-a", "path": "/a"}
    seen: list[tuple[str, str]] = []

    async def execute(request, _state, _events):
        seen.append((request.workspace_id, request.workspace_path))
        active.update(id="ws-b", path="/b")
        return ChatExecutionResult(reply_text="done", agent_label="Agent")

    runner = ChatRunner(
        ChatRunnerDependencies(
            load_state=lambda run_id: states[run_id],
            store_state=lambda run_id, state: states.__setitem__(run_id, state),
            execute=execute,
            hooks=_Hooks(),
            resolve_workspace=lambda _run_id: {
                "workspace_id": active["id"],
                "workspace_path": active["path"],
            },
        )
    )

    await runner.run_turn(ChatTurnRequest(run_id="run", text="one"), _Transport())
    await runner.run_turn(ChatTurnRequest(run_id="run", text="two"), _Transport())

    assert seen == [("ws-a", "/a"), ("ws-a", "/a")]


@pytest.mark.asyncio
async def test_stop_marks_awaiting_continue_and_cancels_active_turn() -> None:
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    started = asyncio.Event()

    async def execute(_request, _state, _events):
        started.set()
        await asyncio.Event().wait()
        return ChatExecutionResult(reply_text="unreachable", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    task = asyncio.create_task(
        runner.run_turn(ChatTurnRequest(run_id="run", text="long"), _Transport())
    )
    await started.wait()
    stopped = await runner.stop("run")
    await task

    assert stopped["awaiting_continue"] is True
    assert states["run"]["status"] == "idle"


@pytest.mark.asyncio
async def test_stopped_producer_cannot_overwrite_an_immediate_continuation() -> None:
    from src.chat_runner import ChatTurnRequest

    producers = []
    started = asyncio.Queue()

    async def execute(_request, _state, events):
        producers.append(events)
        await events.reasoning("当前真实思考")
        started.put_nowait(None)
        await asyncio.Event().wait()

    runner, states, _hooks = _runner(execute)
    first = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="first"), _Transport()))
    await started.get()
    await runner.stop("run")
    await first
    next_turn = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id="run", text="continue"), _Transport()))
    await started.get()
    before = json.dumps(states["run"], ensure_ascii=False)
    try:
        # A callback scheduled by the old worker may arrive after its async
        # wrapper was cancelled. Only the current producer may publish facts.
        await producers[0].reasoning("旧线程迟到")
        assert json.dumps(states["run"], ensure_ascii=False) == before
    finally:
        await runner.stop("run")
        await next_turn


@pytest.mark.asyncio
async def test_runner_applies_engine_state_and_finalize_adapter_before_commit() -> None:
    from src.chat_runner import (
        ChatExecutionResult,
        ChatRunner,
        ChatRunnerDependencies,
        ChatTurnRequest,
    )

    states = {"run": initial_state("run")}

    async def execute(_request, _state, _events):
        return ChatExecutionResult(
            reply_text="done",
            agent_label="Agent",
            runtime_engine="Hybrid",
            raw_output="raw",
            output_events=({"type": "assistant", "content": "done"},),
            state_patch={"cli_session_id": "cli-1", "context_used": 42},
            assistant_fields={"runtimeEngine": "Hybrid"},
        )

    async def finalize(_run_id: str, state: dict[str, Any], _model_id: str | None):
        states["run"]["messages"].append({"id": "late-background", "agent": "System", "text": "Background done"})
        return {**state, "compaction_digest": "sealed"}

    runner = ChatRunner(
        ChatRunnerDependencies(
            load_state=lambda run_id: states[run_id],
            store_state=lambda run_id, state: states.__setitem__(run_id, state),
            execute=execute,
            hooks=_Hooks(),
            resolve_workspace=lambda _run_id: {},
            finalize_state=finalize,
        )
    )

    transport = _Transport()
    final = await runner.run_turn(ChatTurnRequest(run_id="run", text="go"), transport)

    assert final["cli_session_id"] == "cli-1"
    assert final["context_used"] == 42
    assert final["compaction_digest"] == "sealed"
    assert final["messages"][-1]["runtimeEngine"] == "Hybrid"
    message_id = final["messages"][-1]["id"]
    assert final["hybrid_executions"][message_id]["rawOutput"] == "raw"
    assert transport.patches[-1]["messages"] == states["run"]["messages"]
    assert "late-background" in [m["id"] for m in final["messages"]]


@pytest.mark.asyncio
async def test_summary_failure_keeps_sealed_answer_once_and_parks_queue(monkeypatch, tmp_path):
    from dataclasses import replace
    from types import SimpleNamespace
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.compaction import compact_run_messages
    from src.chat_history import model_request_messages

    async def execute(_request, _state, events):
        await events.assistant_delta("已完成字段检查。")
        runner._enqueue_request(ChatTurnRequest(run_id="run", text="queued follow-up"))
        return ChatExecutionResult(reply_text="已完成字段检查。", agent_label="Agent")

    def summarize(*args, **kwargs):
        raise RuntimeError("synthetic summary unavailable")

    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    monkeypatch.setattr("src.compaction.get_archive_dir", lambda _: tmp_path)
    runner, states, hooks = _runner(execute)
    states["run"]["messages"] = [
        {"id": f"old-{i}", "agent": "User" if i % 2 == 0 else "Agent", "text": f"original {i}"}
        for i in range(6)
    ]
    async def finalize(run_id, state, model_id):
        return await compact_run_messages(run_id, state, model_id=model_id)
    runner._deps = replace(runner._deps, finalize_state=finalize)
    transport = _Transport()
    result = await runner.run_turn(ChatTurnRequest(run_id="run", text="check"), transport)
    assert len(result["messages"]) == 8
    assert len(model_request_messages(result["messages"])) == 8
    assert result["messages"][-1]["text"] == "已完成字段检查。"
    answers = [message for message in transport.messages if message["agent"] != "User"]
    assert len(answers) == 1
    assert answers[0]["id"] == result["messages"][-1]["id"]
    assert result["status"] == "failed"
    assert not runner._queue_can_drain(result)
    assert len(result["pending_chat_queue"]) == 1
    assert transport.errors[-1]["code"] == "context_compaction_failed"
    assert "原始对话" in transport.errors[-1]["message"]
    # A disconnected window can miss transport.error. The canonical reply,
    # not an extra transient notice store, must explain the parked queue.
    from src.run_state_store import load_run_state, save_run_state
    save_run_state(result)
    restored = load_run_state("run")
    blocks = restored["messages"][-1]["contentBlocks"]
    error_block = next(block for block in blocks if block["kind"] == "error")
    assert error_block["payload"]["code"] == "context_compaction_failed"
    assert "原始对话" in error_block["payload"]["message"]
    assert next(block for block in blocks if block["kind"] == "answer")["lifecycle"] == "sealed"
    assert hooks.activity_payloads[-1]["outcome"] == "incomplete"


@pytest.mark.asyncio
@pytest.mark.parametrize("streamed", [False, True])
@pytest.mark.parametrize("reason", [None, "unknown", "tool_calls"])
@pytest.mark.parametrize("tools_enabled", [False, True])
async def test_unconfirmed_provider_reply_seals_partial_body_and_parks_queue(monkeypatch, streamed, reason, tools_enabled):
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.llm.http_complete import http_chat_complete
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    spec = ModelSpec("fixture", "Fixture", "ollama", "fixture", "https://fixture.invalid",
                     capabilities=("text", "tools") if tools_enabled else ("text", "no_tools"))
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id, _chat=http_chat_complete)
    requests, tool_calls = [], []
    def response(_url, _headers, body, **kwargs):
        requests.append(body)
        if streamed:
            kwargs["on_text_delta"]("Partial narration")
        return {"choices": [{"finish_reason": reason, "message": {
            "content": "Partial narration",
            **({"tool_calls": [{"id": "bad", "function": {"arguments": "{}"}}]} if reason == "tool_calls" else {}),
        }}]}
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.llm.http_complete._post_openai_stream", response)
    monkeypatch.setattr("src.mcp_react._execute_tool_call", lambda **kw: tool_calls.append(kw))
    async def execute(request, state, events):
        runner._enqueue_request(ChatTurnRequest(run_id="run", text="later", client_message_id="later"))
        deltas = []
        try:
            outcome = run_mcp_react_loop(messages=[], servers=[{"id": "clutch-tools", "virtual": True}],
                                        callbacks=ReActLifecycleCallbacks(on_assistant_delta=deltas.append))
            return ChatExecutionResult(reply_text=outcome.output, agent_label="Fixture")
        finally:
            for delta in deltas:
                await events.assistant_delta(delta)
    runner, states, hooks = _runner(execute)
    transport = _Transport()
    result = await runner.run_turn(ChatTurnRequest(run_id="run", text="start"), transport)
    assert len(requests) == 1 and tool_calls == [], transport.errors
    assert result["status"] == "failed" and not runner._queue_can_drain(result)
    assert len(result["pending_chat_queue"]) == 1
    blocks = result["messages"][-1]["contentBlocks"]
    assert [block["text"] for block in blocks if block["kind"] == "answer"] == ["Partial narration"]
    assert next(block for block in blocks if block["kind"] == "answer")["lifecycle"] == "failed"
    assert any(block["kind"] == "error" for block in blocks)
    assert hooks.activity_payloads[-1]["outcome"] == "failed"
    from src.run_state_store import save_run_state, load_run_state
    save_run_state(result)
    cold = load_run_state("run")
    details = next(block["payload"] for block in cold["messages"][-1]["contentBlocks"] if block["kind"] == "error")
    assert details["providerFinishReason"] == reason
    assert details["toolCallIds"] == (["bad"] if reason == "tool_calls" else [])


@pytest.mark.asyncio
async def test_reject_parks_submitted_input_until_explicit_continue():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    executed = []
    pending = _pending_approval(kind="tool")

    async def execute(request, _state, _events):
        executed.append(request.client_message_id)
        if request.client_message_id == "a":
            runner._queue.steer_into_active(
                "run", text="B", client_message_id="b", consumer=lambda _: False,
            )
            return ChatExecutionResult(reply_text="", agent_label="Agent", approval_required=pending)
        return ChatExecutionResult(reply_text="B done", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    await runner.run_turn(ChatTurnRequest(run_id="run", text="A", client_message_id="a"), _Transport())
    rejected = await runner.resolve_approval(
        "run", _Transport(), decision="reject", instructions="", pending=pending,
    )
    assert rejected["awaiting_continue"] is True
    await runner._drain_next_queued_turn("run", rejected)
    assert executed == ["a"]
    assert [item.client_message_id for item in runner._queue.snapshot("run")] == ["b"]
    request = runner.prepare_continuation(ChatTurnRequest(run_id="run", text="继续"), "b")
    await runner.run_turn(request, _Transport())
    assert executed == ["a", "b"]
    assert [item["id"] for item in states["run"]["messages"] if item["agent"] == "User"] == ["a", "b"]
    assert runner._queue.snapshot("run") == []


@pytest.mark.asyncio
async def test_reject_approval_closes_awaiting_step_and_returns_idle() -> None:
    from src.chat_runner import ChatExecutionResult

    async def execute(_request, _state, _events):
        return ChatExecutionResult(reply_text="unused", agent_label="Agent")

    runner, states, _hooks = _runner(execute)
    states["run"].update(
        {
            "status": "awaiting_human",
            "chat_delivery_phase": "settling",
            "chat_steer_available": True,
            "active_agent": "Agent",
            "pending_tool_steps": [{"id": "t1", "name": "shell", "status": "awaiting"}],
            "assistant_stream": {"turn_id": "paused-turn", "last_seq": 3, "blocks": [], "execution_steps": 3},
        }
    )
    transport = _Transport()

    final = await runner.reject_approval("run", transport, reason="rejected")

    assert final["status"] == "idle"
    assert final["chat_delivery_phase"] is None
    assert final["chat_steer_available"] is False
    assert final["pending_tool_steps"] == []
    assert final["messages"][-1]["agent"] == "Agent"
    assert final["messages"][-1]["text"] == ""
    assert final["messages"][-1]["toolSteps"][0]["status"] == "failed"
    assert final["messages"][-1]["turnId"] == "paused-turn"
    assert final["messages"][-1]["executionSteps"] == 3
