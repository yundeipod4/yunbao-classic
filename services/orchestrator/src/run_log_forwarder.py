"""Per-run log forwarding: persist ClutchState and push to WebSocket sinks."""

from __future__ import annotations

import asyncio
import concurrent.futures
import threading
from collections.abc import Awaitable, Callable
from typing import Any

PersistFn = Callable[[str, str], None]
WsEmitFn = Callable[[str, str], Awaitable[None]]
WsStatePatchFn = Callable[[dict[str, Any], str], Awaitable[None]]
WsMessageEmitFn = Callable[[dict[str, Any], str], Awaitable[None]]
WsHybridExecutionEmitFn = Callable[[str, str | None, list[dict[str, Any]] | None], Awaitable[None]]
WsErrorEmitFn = Callable[[str, str], Awaitable[None]]

_lock = threading.Lock()
_forwarders: dict[str, RunLogForwarder] = {}


class RunLogForwarder:
    __slots__ = (
        "run_id",
        "_loop",
        "_persist",
        "_ws_emit",
        "_ws_state_emit",
        "_ws_message_emit",
        "_ws_hybrid_emit",
        "_ws_error_emit",
        "_ws_task_note_emit",
        "_dispatch_lock",
        "_ws_tail",
    )

    def __init__(self, run_id: str) -> None:
        self.run_id = run_id
        self._loop: asyncio.AbstractEventLoop | None = None
        self._persist: PersistFn | None = None
        self._ws_emit: WsEmitFn | None = None
        self._ws_state_emit: WsStatePatchFn | None = None
        self._ws_message_emit: WsMessageEmitFn | None = None
        self._ws_hybrid_emit: WsHybridExecutionEmitFn | None = None
        self._ws_error_emit: WsErrorEmitFn | None = None
        self._ws_task_note_emit: Callable[[dict[str, Any] | None], Awaitable[None]] | None = None
        self._dispatch_lock = threading.Lock()
        self._ws_tail: concurrent.futures.Future[None] | None = None

    def set_persist(self, callback: PersistFn | None) -> None:
        self._persist = callback

    def attach_ws(
        self,
        loop: asyncio.AbstractEventLoop,
        emit: WsEmitFn,
        state_patch_emit: WsStatePatchFn | None = None,
        message_emit: WsMessageEmitFn | None = None,
        hybrid_execution_emit: WsHybridExecutionEmitFn | None = None,
        error_emit: WsErrorEmitFn | None = None,
        task_note_emit: Callable[[dict[str, Any] | None], Awaitable[None]] | None = None,
    ) -> None:
        # A reopened WebView owns a fresh delivery generation. It hydrates the
        # canonical state independently and must never wait for a stalled send
        # that captured the previous socket callback.
        with self._dispatch_lock:
            self._ws_tail = None
        self._loop = loop
        self._ws_emit = emit
        self._ws_state_emit = state_patch_emit
        self._ws_message_emit = message_emit
        self._ws_hybrid_emit = hybrid_execution_emit
        self._ws_error_emit = error_emit
        self._ws_task_note_emit = task_note_emit

    def detach_ws(self, emit: WsEmitFn | None = None) -> None:
        """Detach the matching sink, preserving a newer reopened-window sink."""
        if emit is not None and self._ws_emit is not emit:
            return
        self._loop = None
        self._ws_emit = None
        self._ws_state_emit = None
        self._ws_message_emit = None
        self._ws_hybrid_emit = None
        self._ws_error_emit = None
        self._ws_task_note_emit = None
        with self._dispatch_lock:
            self._ws_tail = None

    def emit(self, line: str, *, node_id: str = "") -> None:
        if not line:
            return
        if self._persist is not None:
            self._persist(line, node_id)
        if self._ws_emit is not None and self._loop is not None:
            callback = self._ws_emit
            self._schedule_ws(lambda: callback(line, node_id))

    def emit_state_patch(self, patch: dict[str, Any], status: str) -> None:
        if self._ws_state_emit is not None and self._loop is not None:
            callback = self._ws_state_emit
            self._schedule_ws(lambda: callback(patch, status))

    def emit_message(self, message: dict[str, Any], *, node_id: str = "") -> None:
        if self._ws_message_emit is not None and self._loop is not None:
            callback = self._ws_message_emit
            self._schedule_ws(lambda: callback(message, node_id))

    def emit_hybrid_execution(
        self,
        message_id: str,
        *,
        raw_output: str | None,
        output_events: list[dict[str, Any]] | None,
    ) -> None:
        if self._ws_hybrid_emit is not None and self._loop is not None:
            callback = self._ws_hybrid_emit
            self._schedule_ws(
                lambda: callback(message_id, raw_output, output_events)
            )

    def emit_error(self, *, code: str, message: str) -> None:
        if self._ws_error_emit is not None and self._loop is not None:
            callback = self._ws_error_emit
            self._schedule_ws(lambda: callback(code, message))

    def emit_task_note_attention(self, attention: dict[str, Any] | None) -> None:
        if self._ws_task_note_emit is not None and self._loop is not None:
            callback = self._ws_task_note_emit
            self._schedule_ws(lambda: callback(attention))

    def _schedule_ws(self, factory: Callable[[], Awaitable[None]]) -> None:
        """Serialize one run's WS events even when individual sends yield."""
        loop = self._loop
        if loop is None:
            return
        with self._dispatch_lock:
            previous = self._ws_tail

            async def dispatch_after_previous() -> None:
                if previous is not None:
                    try:
                        await asyncio.wrap_future(previous)
                    except (Exception, asyncio.CancelledError):
                        # A closed/stale sink must not block the next canonical
                        # event from reaching a subsequently healthy socket.
                        pass
                await factory()

            self._ws_tail = asyncio.run_coroutine_threadsafe(
                dispatch_after_previous(),
                loop,
            )


def get_forwarder(run_id: str) -> RunLogForwarder:
    with _lock:
        forwarder = _forwarders.get(run_id)
        if forwarder is None:
            forwarder = RunLogForwarder(run_id)
            _forwarders[run_id] = forwarder
        return forwarder


def clear_forwarder(run_id: str) -> None:
    with _lock:
        _forwarders.pop(run_id, None)
