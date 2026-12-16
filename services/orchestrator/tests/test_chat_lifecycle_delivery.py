"""Exercise the actual worker bridges with synthetic producers, never live tasks."""

import asyncio
import json
import threading

import pytest

from src import main
from src.engine_router import EngineResult
from src.mcp_react import McpRunOutcome
from src.state import initial_state


@pytest.fixture
def watch_warning(monkeypatch):
    """Signal after the real log call, even when the event loop is blocked."""
    from src import chat_lifecycle_delivery

    written = threading.Event()
    log = chat_lifecycle_delivery.log_delivery_diagnostic

    def observe(message, **fields):
        log(message, **fields)
        if message == "turn_no_progress":
            written.set()

    monkeypatch.setattr(chat_lifecycle_delivery, "log_delivery_diagnostic", observe)
    return written


@pytest.mark.asyncio
async def test_delivery_watch_records_blocked_consumer_without_stopping_it(caplog, watch_warning):
    from src.chat_lifecycle_delivery import LifecycleDelivery

    async def emit(_kind, _payload):
        # Deliberately block this event loop like synchronous disk I/O. An
        # asyncio timer cannot diagnose this interval; the producer still exits.
        assert watch_warning.wait(timeout=3), "No diagnostic while the event loop was blocked"

    bridge = LifecycleDelivery(loop=asyncio.get_running_loop(), emit=emit,
        check_cancelled=lambda:None, run_id="watch-run", turn_id="turn-one", warn_after=0.03)
    bridge.submit("tool_step", {"id":"call-one", "status":"completed", "output":"PRIVATE_RESULT"})
    await bridge.finish()
    records=[json.loads(record.message) for record in caplog.records if record.name=="yunbao.lifecycle"]
    assert len(records)==1
    assert records[0]["run_id"]=="watch-run"
    assert records[0]["turn_id"]=="turn-one"
    assert records[0]["waiting_for"]=="tool_step"
    assert records[0]["last_tool_id"]=="call-one"
    assert records[0]["pending_events"]==1
    assert records[0]["silent_ms"]>=30
    assert "PRIVATE_RESULT" not in caplog.text
    assert bridge.consumer_task.done() and not bridge.consumer_task.cancelled()
    bridge._watch_thread.join(timeout=1)
    assert not bridge._watch_thread.is_alive()


@pytest.mark.asyncio
async def test_delivery_watch_warns_once_per_silent_period_and_stops_on_abort(caplog, watch_warning):
    from src.chat_lifecycle_delivery import LifecycleDelivery

    async def emit(_kind, _payload):
        pass

    warn_after = 0.02
    bridge = LifecycleDelivery(
        loop=asyncio.get_running_loop(), emit=emit, check_cancelled=lambda: None,
        run_id="watch-idle", turn_id="turn-two", warn_after=warn_after,
    )

    async def expect_one_warning():
        assert await asyncio.to_thread(watch_warning.wait, timeout=3)
        watch_warning.clear()
        # A second full timeout without progress must not repeat the warning.
        assert not await asyncio.to_thread(watch_warning.wait, timeout=2 * warn_after)

    try:
        await expect_one_warning()
        bridge.submit("chat_delivery_phase", "model")
        await expect_one_warning()
    finally:
        await bridge.abort()
    bridge._watch_thread.join(timeout=1)
    assert not bridge._watch_thread.is_alive()
    assert not watch_warning.is_set()
    phases = [json.loads(r.message)["phase"] for r in caplog.records if r.name == "yunbao.lifecycle"]
    assert phases == ["executing", "model"]


@pytest.mark.asyncio
async def test_delivery_failure_remains_failure_and_logs_no_payload(caplog):
    from src.chat_lifecycle_delivery import LifecycleDelivery

    async def emit(_kind,_payload): raise OSError("SECRET_WRITE_CONTENT")
    bridge=LifecycleDelivery(loop=asyncio.get_running_loop(),emit=emit,
        check_cancelled=lambda:None,run_id="watch-error",turn_id="turn-three")
    bridge.submit("assistant_delta","SECRET_BODY")
    with pytest.raises(OSError,match="SECRET_WRITE_CONTENT"):
        await bridge.finish()
    record=json.loads(next(record.message for record in caplog.records if record.name=="yunbao.lifecycle"))
    assert record["message"]=="lifecycle_delivery_failed"
    assert record["error_type"]=="OSError"
    assert "SECRET" not in caplog.text


@pytest.mark.asyncio
async def test_abort_before_consumer_starts_releases_its_observer():
    from src.chat_lifecycle_delivery import LifecycleDelivery

    async def emit(_kind,_payload): pass
    bridge=LifecycleDelivery(loop=asyncio.get_running_loop(),emit=emit,
        check_cancelled=lambda:None,run_id="early-abort",turn_id="turn-four")
    await bridge.abort()
    bridge._watch_thread.join(timeout=1)
    assert not bridge._watch_thread.is_alive()


async def _reply(monkeypatch, producer, emit, mode="react", receipt=None):
    if mode == "react":
        monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", producer)
        return await main._llm_chat_reply(
            initial_state("delivery-test"), "synthetic", emit_lifecycle=emit,
            emit_injected=receipt,
            mcp_resume={"servers": [{"id": "fake"}], "chat_messages": []},
        )
    monkeypatch.setattr("src.engine_router.route_engine", producer)
    monkeypatch.setattr(main, "_uses_configured_llm", lambda _: False)
    return await main._llm_chat_reply(
        initial_state("delivery-test"), "synthetic", emit_lifecycle=emit,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["react", "route_engine"])
async def test_real_producer_exit_reports_settling_before_delivery_drains(monkeypatch, mode):
    release, settling = asyncio.Event(), asyncio.Event()
    phases, available = [], []

    async def emit(kind, payload):
        if kind == "chat_delivery_phase":
            phases.append(payload)
            if payload == "settling":
                settling.set()
        elif kind == "chat_steer_available":
            available.append(payload)
        elif kind == "reasoning":
            await release.wait()

    async def receipt(*_args):
        return True

    def produce(**kwargs):
        cb = kwargs.get("callbacks")
        if cb:
            kwargs["on_steer_ready"]()
            cb.on_reasoning("thinking")
            return McpRunOutcome(output="done", logs=[], engine_label="Fixture")
        kwargs["on_reasoning_delta"]("thinking")
        return EngineResult(engine="Fixture", output="done", logs=[])

    task = asyncio.create_task(_reply(monkeypatch, produce, emit, mode, receipt))
    try:
        await asyncio.wait_for(settling.wait(), 1)
        assert not task.done()
        assert phases == ["executing", "settling"]
        if mode == "react":
            assert available == [True, False]
    finally:
        release.set()
        await task


@pytest.mark.asyncio
async def test_producer_exit_revokes_steer_while_delivery_is_serial(monkeypatch):
    release, inactive = asyncio.Event(), asyncio.Event()
    entered = 0
    delivered = []

    async def emit(kind, payload):
        nonlocal entered
        if kind == "chat_steer_available" and not payload:
            inactive.set()
        if kind == "reasoning":
            entered += 1
            await release.wait()
            delivered.append(payload)

    async def receipt(*_args):
        return True

    def produce(**kwargs):
        kwargs["on_steer_ready"]()
        for index in range(3):
            kwargs["callbacks"].on_reasoning(f"synthetic {index}")
        return McpRunOutcome(output="done", logs=[], engine_label="Fixture")

    task = asyncio.create_task(_reply(monkeypatch, produce, emit, receipt=receipt))
    try:
        await asyncio.wait_for(inactive.wait(), 3)
        assert not task.done()
        assert entered <= 1, "old bridge creates concurrently pending callbacks"
    finally:
        release.set()
        await task
    assert delivered[-1] == "synthetic 2"


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["react", "route_engine"])
async def test_fast_real_entry_is_bounded_and_preserves_text_and_barriers(monkeypatch, mode):
    from src.chat_lifecycle_delivery import LifecycleDelivery

    bridges = []

    class ObservedDelivery(LifecycleDelivery):
        def __init__(self, **kwargs):
            super().__init__(**kwargs, max_pending_events=4, max_pending_bytes=512)
            bridges.append(self)

    monkeypatch.setattr("src.chat_lifecycle_delivery.LifecycleDelivery", ObservedDelivery)
    entered, release = asyncio.Event(), asyncio.Event()
    events = []
    finished = threading.Event()
    expected = "".join(f"字{i}" for i in range(10_000))

    async def emit(kind, payload):
        if kind == "assistant_delta" and not entered.is_set():
            entered.set()
            await release.wait()
        events.append((kind, payload))

    def produce(**kwargs):
        cb = kwargs.get("callbacks")
        text = cb.on_assistant_delta if cb else kwargs["on_text_delta"]
        tool = cb.on_tool_step if cb else kwargs["on_tool_step"]
        for index in range(10_000):
            if index % 1000 == 0:
                tool({"id": f"tool-{index}", "status": "running"})
                reasoning_text = ""
                for word in ["checking", " synthetic", " input"]:
                    reasoning_text += word
                    if cb:
                        cb.on_reasoning(reasoning_text)
                    else:
                        kwargs["on_reasoning_delta"](word)
            text(f"字{index}")
            if index % 1000 == 999:
                tool({"id": f"tool-{index-999}", "status": "completed"})
        finished.set()
        return (McpRunOutcome(output=expected, logs=[], engine_label="Fixture") if cb
                else EngineResult(engine="Fixture", output=expected, logs=[]))

    task = asyncio.create_task(_reply(monkeypatch, produce, emit, mode))
    try:
        await asyncio.wait_for(entered.wait(), 3)
        # A control coroutine can run while the consumer is deliberately blocked.
        assert await asyncio.create_task(asyncio.sleep(0, result="control")) == "control"
        assert not finished.is_set()
    finally:
        release.set()
        result = await task
    assert result[2] == expected
    assert "".join(payload for kind, payload in events if kind == "assistant_delta") == expected
    assert [(p["id"], p["status"]) for k, p in events if k == "tool_step"] == [
        (f"tool-{i}", status) for i in range(0, 10_000, 1000)
        for status in ["running", "completed"]
    ]
    reasoning = [payload for kind, payload in events if kind == "reasoning"]
    assert reasoning[-1] == "checking synthetic input"
    assert all("checkingchecking" not in text for text in reasoning)
    assert len(bridges) == 1
    assert bridges[0].peak_pending_events <= 4
    assert bridges[0].peak_pending_bytes <= 512
    assert bridges[0].consumer_task.done()


@pytest.mark.asyncio
async def test_snapshot_delta_and_reset_semantics():
    from src.chat_lifecycle_delivery import LifecycleDelivery

    output = []
    async def emit(kind, payload):
        output.append((kind, payload))
    bridge = LifecycleDelivery(loop=asyncio.get_running_loop(), emit=emit, check_cancelled=lambda: None)
    def produce():
        for event in [("reasoning", "old"), ("reasoning", "new"), ("tool_step", {"id": "t"}),
                      ("reasoning_delta", "a"), ("reasoning_delta", "b"),
                      ("text_reset", None), ("reasoning_delta", "c"),
                      ("assistant_delta", "1"), ("assistant_seal", "narration"),
                      ("assistant_delta", "2")]:
            bridge.submit(*event)
    await asyncio.to_thread(produce)
    await bridge.finish()
    reset = output.index(("text_reset", None))
    assert "".join(p for k, p in output[:reset] if k == "reasoning_delta") == "ab"
    assert "".join(p for k, p in output[reset:] if k == "reasoning_delta") == "c"
    assert [p for k, p in output if k == "reasoning"][-1] == "new"
    assert output[-3:] == [("assistant_delta", "1"), ("assistant_seal", "narration"), ("assistant_delta", "2")]


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["react", "route_engine"])
@pytest.mark.parametrize("ending", ["failure", "stop", "stop_settling"])
async def test_accepted_tool_facts_survive_producer_failure_or_stop(monkeypatch, mode, ending):
    entered, release = asyncio.Event(), asyncio.Event()
    settling = asyncio.Event()
    queued = threading.Event()
    events = []

    async def emit(kind, payload):
        if kind == "chat_delivery_phase" and payload == "settling":
            settling.set()
        if kind == "assistant_delta":
            entered.set()
            await release.wait()
        events.append((kind, payload))

    def produce(**kwargs):
        cb = kwargs.get("callbacks")
        (cb.on_assistant_delta if cb else kwargs["on_text_delta"])("partial")
        (cb.on_tool_step if cb else kwargs["on_tool_step"])(
            {"id": "written", "tool": "write_file", "status": "completed"})
        if cb:
            cb.on_files_changed(["result.md"])
        queued.set()
        if ending == "failure":
            raise ValueError("synthetic subsequent producer failure")
        if ending == "stop_settling":
            return (McpRunOutcome(output="done", logs=[], engine_label="Fixture") if cb
                    else EngineResult(engine="Fixture", output="done", logs=[]))
        # A real producer observes the invocation cancellation, even while
        # already accepted facts are still awaiting the original consumer.
        while True:
            from src.foreground_shell import get_foreground_context
            get_foreground_context()["check_cancelled"]()
            threading.Event().wait(.01)

    task = asyncio.create_task(_reply(monkeypatch, produce, emit, mode))
    await asyncio.wait_for(entered.wait(), 3)
    assert await asyncio.to_thread(queued.wait, 2)
    if ending == "stop_settling":
        await asyncio.wait_for(settling.wait(), 3)
    if ending.startswith("stop"):
        task.cancel()
    await asyncio.sleep(.02)
    release.set()
    with pytest.raises(asyncio.CancelledError if ending.startswith("stop") else main.ChatReplyRuntimeError):
        await task
    assert ("tool_step", {"id": "written", "tool": "write_file", "status": "completed"}) in events
    if mode == "react":
        assert ("files_changed", ["result.md"]) in events
    # The CLI projector seals prior narration at a tool boundary, not a final.
    assert ("assistant_seal", "final") not in events


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["react", "route_engine"])
@pytest.mark.parametrize("failure", ["stop", "consumer", "producer", "capability", "settling"])
async def test_real_entry_failure_leaves_no_delivery_or_blocked_worker(monkeypatch, mode, failure):
    if mode == "route_engine" and failure == "capability":
        return  # CLI does not publish a ReAct steer lease.
    entered, release = asyncio.Event(), asyncio.Event()
    finished = threading.Event()
    events = []

    async def emit(kind, payload):
        events.append(kind)
        if kind == "assistant_delta":
            entered.set()
            if failure == "consumer":
                raise OSError("synthetic checkpoint failure")
            if failure in {"stop", "producer", "capability", "settling"}:
                await release.wait()
        if kind == "chat_steer_available" and payload is False and failure == "capability":
            raise OSError("synthetic capability delivery failure")
        if kind == "chat_delivery_phase" and payload == "settling" and failure == "settling":
            raise OSError("synthetic settling delivery failure")

    async def receipt(*_args):
        return True

    def produce(**kwargs):
        try:
            cb = kwargs.get("callbacks")
            send = cb.on_assistant_delta if cb else kwargs["on_text_delta"]
            count = 1 if failure in {"producer", "capability", "settling"} else 100_000
            for _ in range(count):
                send("x" * 1024)
            if failure == "producer":
                raise ValueError("synthetic producer failure")
            return (McpRunOutcome(output="done", logs=[], engine_label="Fixture") if cb
                    else EngineResult(engine="Fixture", output="done", logs=[]))
        finally:
            finished.set()

    task = asyncio.create_task(_reply(monkeypatch, produce, emit, mode, receipt))
    try:
        if failure == "stop":
            await asyncio.wait_for(entered.wait(), 3)
            task.cancel()
            assert await asyncio.to_thread(finished.wait, 2)
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            assert await asyncio.to_thread(finished.wait, 2)
            release.set()
            with pytest.raises(main.ChatReplyRuntimeError, match="synthetic"):
                await asyncio.wait_for(task, 3)
        assert await asyncio.to_thread(finished.wait, 2)
        assert not [t for t in asyncio.all_tasks() if t.get_name() == "chat-lifecycle-delivery" and not t.done()]
        assert "assistant_seal" not in events
    finally:
        release.set()


@pytest.mark.asyncio
async def test_barrier_receipt_follows_prior_events_and_large_atomic_is_exclusive():
    from src.chat_lifecycle_delivery import LifecycleDelivery
    events = []
    async def emit(kind, payload):
        events.append((kind, payload))
    bridge = LifecycleDelivery(loop=asyncio.get_running_loop(), emit=emit, check_cancelled=lambda: None,
                               max_pending_events=2, max_pending_bytes=100)
    async def receipt():
        assert events == [("assistant_delta", "prior")]
        events.append(("injected", "user-1"))
        return True
    def produce():
        bridge.submit("assistant_delta", "prior")
        assert bridge.call(receipt) is True
        bridge.submit("tool_step", {"output": "x" * 300})
        bridge.submit("assistant_delta", "after")
    await asyncio.to_thread(produce)
    await bridge.finish()
    assert [k for k, _ in events] == ["assistant_delta", "injected", "tool_step", "assistant_delta"]
    assert bridge.peak_pending_bytes == len('{"output": "' + 'x' * 300 + '"}')
