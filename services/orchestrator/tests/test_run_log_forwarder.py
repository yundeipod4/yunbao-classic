"""Tests for per-run workflow log forwarding."""

from __future__ import annotations

import asyncio

from src.run_log_forwarder import clear_forwarder, get_forwarder
from src.terminal_logs import TAG_WORKFLOW, tagged


def test_forwarder_persist_and_ws() -> None:
    clear_forwarder("run_fwd_test")
    forwarder = get_forwarder("run_fwd_test")
    persisted: list[tuple[str, str]] = []
    streamed: list[tuple[str, str]] = []

    forwarder.set_persist(lambda line, node_id: persisted.append((line, node_id)))

    loop = asyncio.new_event_loop()

    async def ws_emit(line: str, node_id: str) -> None:
        streamed.append((line, node_id))

    forwarder.attach_ws(loop, ws_emit)
    forwarder.emit(tagged(TAG_WORKFLOW, "hello"), node_id="n1")
    loop.run_until_complete(asyncio.sleep(0))
    forwarder.detach_ws()
    loop.close()
    clear_forwarder("run_fwd_test")

    assert persisted == [(tagged(TAG_WORKFLOW, "hello"), "n1")]
    assert streamed == [(tagged(TAG_WORKFLOW, "hello"), "n1")]


def test_forwarder_routes_runtime_errors_outside_chat_messages() -> None:
    clear_forwarder("run_fwd_error")
    forwarder = get_forwarder("run_fwd_error")
    errors: list[tuple[str, str]] = []
    loop = asyncio.new_event_loop()

    async def ws_emit(_line: str, _node_id: str) -> None:
        return None

    async def error_emit(code: str, message: str) -> None:
        errors.append((code, message))

    forwarder.attach_ws(loop, ws_emit, error_emit=error_emit)
    forwarder.emit_error(code="workflow_agent_failed", message="provider unavailable")
    loop.run_until_complete(asyncio.sleep(0))
    forwarder.detach_ws()
    loop.close()
    clear_forwarder("run_fwd_error")

    assert errors == [("workflow_agent_failed", "provider unavailable")]


def test_forwarder_preserves_state_barrier_before_message_when_send_yields() -> None:
    run_id = "run_fwd_state_before_message"
    clear_forwarder(run_id)
    forwarder = get_forwarder(run_id)
    streamed: list[str] = []
    loop = asyncio.new_event_loop()

    async def ws_emit(_line: str, _node_id: str) -> None:
        return None

    async def state_emit(_patch: dict[str, object], _status: str) -> None:
        await asyncio.sleep(0.01)
        streamed.append("state_patch")

    async def message_emit(_message: dict[str, object], _node_id: str) -> None:
        streamed.append("message")

    forwarder.attach_ws(
        loop,
        ws_emit,
        state_patch_emit=state_emit,
        message_emit=message_emit,
    )
    forwarder.emit_state_patch({"messages": [{"id": "assistant-1"}]}, "idle")
    forwarder.emit_message({"id": "assistant-1"})
    loop.run_until_complete(asyncio.sleep(0.02))
    forwarder.detach_ws()
    loop.close()
    clear_forwarder(run_id)

    assert streamed == ["state_patch", "message"]


def test_get_forwarder_returns_singleton_per_run() -> None:
    clear_forwarder("run_singleton")
    first = get_forwarder("run_singleton")
    second = get_forwarder("run_singleton")
    assert first is second
    clear_forwarder("run_singleton")


def test_attention_uses_original_ordered_socket_and_detaches() -> None:
    run_id = "run_attention_forward"
    forwarder = get_forwarder(run_id)
    received = []
    loop = asyncio.new_event_loop()

    async def log_emit(_line, _node):
        return None

    async def attention_emit(value):
        await asyncio.sleep(0)
        received.append(value)

    forwarder.attach_ws(loop, log_emit, task_note_emit=attention_emit)
    attention = {"document_id": "doc-a", "request_id": "check-a", "finding_ids": ["f1"]}
    forwarder.emit_task_note_attention(attention)
    forwarder.emit_task_note_attention(None)
    loop.run_until_complete(asyncio.sleep(0.01))
    forwarder.detach_ws()
    forwarder.emit_task_note_attention(attention)
    loop.run_until_complete(asyncio.sleep(0))
    loop.close()
    clear_forwarder(run_id)
    assert received == [attention, None]


def test_stale_ws_detach_keeps_reopened_window_sink() -> None:
    run_id = "run_fwd_reopened"
    clear_forwarder(run_id)
    forwarder = get_forwarder(run_id)
    streamed: list[str] = []
    loop = asyncio.new_event_loop()

    async def old_emit(_line: str, _node_id: str) -> None:
        streamed.append("old")

    async def reopened_emit(_line: str, _node_id: str) -> None:
        streamed.append("reopened")

    forwarder.attach_ws(loop, old_emit)
    forwarder.attach_ws(loop, reopened_emit)
    forwarder.detach_ws(old_emit)
    forwarder.emit("after reopen")
    loop.run_until_complete(asyncio.sleep(0))
    forwarder.detach_ws(reopened_emit)
    loop.close()
    clear_forwarder(run_id)

    assert streamed == ["reopened"]


def test_reopened_window_does_not_wait_for_stalled_old_sink() -> None:
    run_id = "run_fwd_reopened_stalled"
    clear_forwarder(run_id)
    forwarder = get_forwarder(run_id)
    streamed: list[str] = []
    loop = asyncio.new_event_loop()
    release_old = asyncio.Event()

    async def old_emit(_line: str, _node_id: str) -> None:
        await release_old.wait()
        streamed.append("old")

    async def reopened_emit(_line: str, _node_id: str) -> None:
        streamed.append("reopened")

    forwarder.attach_ws(loop, old_emit)
    forwarder.emit("stalled old event")
    loop.run_until_complete(asyncio.sleep(0))
    forwarder.attach_ws(loop, reopened_emit)
    forwarder.emit("new window event")
    loop.run_until_complete(asyncio.sleep(0.01))

    observed_before_release = list(streamed)
    release_old.set()
    loop.run_until_complete(asyncio.sleep(0.01))
    forwarder.detach_ws(reopened_emit)
    loop.close()
    clear_forwarder(run_id)

    assert observed_before_release == ["reopened"]
