"""Bounded, invocation-scoped worker → async lifecycle delivery.

This replaces per-delta futures, not the durable user-input queue. Exactly one
consumer invokes the existing projector/Runner. A worker can wait for a barrier
receipt without blocking the event loop. Cancellation wakes blocked producers.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from collections import deque
from concurrent.futures import Future, TimeoutError
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any, Awaitable, Callable

_logger = logging.getLogger("yunbao.lifecycle")


def configure_delivery_diagnostics(log_directory: Path) -> RotatingFileHandler:
    """The native shell does not consume sidecar stderr. Keep bounded diagnostics."""
    path = log_directory / "lifecycle.log"
    for handler in _logger.handlers:
        if isinstance(handler, RotatingFileHandler) and handler.baseFilename == str(path):
            return handler
    log_directory.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(path, maxBytes=1_048_576, backupCount=2,
                                  encoding="utf-8", delay=True)
    handler.setFormatter(logging.Formatter("%(message)s"))
    _logger.addHandler(handler)
    return handler


def log_delivery_diagnostic(message: str, *, run_id: str, turn_id: str,
                            level: int = logging.WARNING, **fields: Any) -> None:
    # Callers pass identity, enums, counts and exception types, never payloads.
    _logger.log(level, json.dumps({
        "message": message, "run_id": run_id, "turn_id": turn_id,
        "node_id": "chat", "source": "chat_lifecycle_delivery",
        "level": logging.getLevelName(level).lower(),
        "timestamp": datetime.now(UTC).isoformat(), **fields,
    }))


@dataclass(slots=True)
class _Event:
    kind: str
    payload: Any
    size: int
    receipt: Future | None = None


class LifecycleDelivery:
    def __init__(
        self, *, loop: asyncio.AbstractEventLoop,
        emit: Callable[[str, Any], Awaitable[None]],
        check_cancelled: Callable[[], None],
        max_pending_events: int = 64, max_pending_bytes: int = 131072,
        run_id: str = "", turn_id: str = "", warn_after: float = 120.0,
    ) -> None:
        if max_pending_events < 1 or max_pending_bytes < 1:
            raise ValueError("Lifecycle capacity must be positive")
        self._loop, self._emit, self._check_cancelled = loop, emit, check_cancelled
        self._event_capacity, self._byte_capacity = max_pending_events, max_pending_bytes
        self._condition = threading.Condition()
        self._events: deque[_Event] = deque()
        self._pending_events = self._pending_bytes = 0
        self.peak_pending_events = self.peak_pending_bytes = 0
        self._closed = False
        self._failure: BaseException | None = None
        self._wake = asyncio.Event()
        self._run_id, self._turn_id = run_id, turn_id
        self._warn_after = warn_after
        self._last_progress = time.monotonic()
        self._warned = self._watch_finished = False
        self._inflight: _Event | None = None
        self._phase = "executing"
        self._last_tool_id: str | None = None
        self._watch_thread: threading.Thread | None = None
        self.consumer_task = loop.create_task(self._consume(), name="chat-lifecycle-delivery")
        if run_id:
            self._watch_thread = threading.Thread(target=self._watch, daemon=True,
                                                   name="yunbao-delivery-watch")
            self._watch_thread.start()

    def _progress(self) -> None:
        self._last_progress = time.monotonic()
        self._warned = False
        self._condition.notify_all()

    def _watch(self) -> None:
        # Same invocation owner. A condition wait costs no polling loop or
        # per-delta timer, and still runs while synchronous persistence blocks.
        while True:
            with self._condition:
                if self._watch_finished:
                    return
                remaining = self._warn_after - (time.monotonic() - self._last_progress)
                if self._warned or remaining > 0:
                    self._condition.wait(timeout=None if self._warned else remaining)
                    continue
                self._warned = True
                fields = {
                    "phase": self._phase,
                    "waiting_for": self._inflight.kind if self._inflight else "producer",
                    "last_tool_id": self._last_tool_id,
                    "pending_events": self._pending_events,
                    "pending_bytes": self._pending_bytes,
                    "silent_ms": round((time.monotonic() - self._last_progress) * 1000),
                }
            log_delivery_diagnostic("turn_no_progress", run_id=self._run_id,
                                    turn_id=self._turn_id, **fields)

    def _check_open(self) -> None:
        self._check_cancelled()
        if self._failure is not None:
            raise self._failure
        if self._closed:
            raise asyncio.CancelledError()

    def _enqueue(self, event: _Event) -> None:
        with self._condition:
            if event.kind == "chat_delivery_phase":
                self._phase = event.payload
            elif event.kind == "tool_step":
                self._last_tool_id = event.payload.get("id")
            while True:
                self._check_open()
                tail = self._events[-1] if self._events else None
                if (tail is not None and tail.kind == event.kind
                        and tail.receipt is None and event.receipt is None
                        and isinstance(tail.payload, str) and isinstance(event.payload, str)):
                    combined = None
                    if event.kind in {"assistant_delta", "text_delta", "reasoning_delta"}:
                        combined = tail.payload + event.payload
                    elif event.kind == "reasoning":
                        combined = event.payload  # ReAct sends cumulative snapshots.
                    if combined is not None:
                        size = len(combined.encode("utf-8"))
                        if self._pending_bytes - tail.size + size <= self._byte_capacity:
                            self._pending_bytes += size - tail.size
                            tail.payload, tail.size = combined, size
                            self.peak_pending_bytes = max(self.peak_pending_bytes, self._pending_bytes)
                            self._progress()
                            return
                # An indivisible oversized receipt is allowed only by itself.
                if (self._pending_events < self._event_capacity
                        and (self._pending_bytes + event.size <= self._byte_capacity
                             or self._pending_events == 0)):
                    was_empty = not self._events
                    self._events.append(event)
                    self._pending_events += 1
                    self._pending_bytes += event.size
                    self.peak_pending_events = max(self.peak_pending_events, self._pending_events)
                    self.peak_pending_bytes = max(self.peak_pending_bytes, self._pending_bytes)
                    self._progress()
                    if was_empty:
                        self._loop.call_soon_threadsafe(self._wake.set)
                    return
                self._condition.wait(timeout=0.05)

    def submit(self, kind: str, payload: Any) -> None:
        """Called by the synchronous producer; capacity includes in-flight work."""
        value = payload if isinstance(payload, str) else deepcopy(payload)
        size = len((value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)).encode("utf-8"))
        self._enqueue(_Event(kind, value, size))

    def call(self, operation: Callable[[], Awaitable[Any]]) -> Any:
        """Synchronous barrier using the same ordered consumer (poll/receipt)."""
        receipt: Future = Future()
        self._enqueue(_Event("_barrier", operation, 0, receipt))
        while True:
            self._check_cancelled()
            try:
                return receipt.result(timeout=0.05)
            except TimeoutError:
                if receipt.done():
                    raise

    def _fail(self, error: BaseException) -> None:
        with self._condition:
            self._failure = error
            self._closed = True
            while self._events:
                event = self._events.popleft()
                self._pending_events -= 1
                self._pending_bytes -= event.size
                if event.receipt is not None:
                    event.receipt.set_exception(error)
            self._condition.notify_all()

    async def _consume(self) -> None:
        try:
            while True:
                with self._condition:
                    if self._events:
                        event = self._events.popleft()
                        self._inflight = event
                    elif self._closed:
                        return
                    else:
                        self._wake.clear()
                        event = None
                if event is None:
                    await self._wake.wait()
                    continue
                try:
                    result = (await event.payload() if event.receipt is not None
                              else await self._emit(event.kind, event.payload))
                    if event.receipt is not None:
                        event.receipt.set_result(result)
                except BaseException as error:
                    if not isinstance(error, asyncio.CancelledError):
                        log_delivery_diagnostic("lifecycle_delivery_failed", run_id=self._run_id,
                            turn_id=self._turn_id, level=logging.ERROR, waiting_for=event.kind,
                            error_type=type(error).__name__)
                    if event.receipt is not None:
                        event.receipt.set_exception(error)
                    raise
                finally:
                    with self._condition:
                        self._pending_events -= 1
                        self._pending_bytes -= event.size
                        self._inflight = None
                        self._progress()
                # A backlog must not starve control requests when emit is synchronous I/O.
                await asyncio.sleep(0)
        except BaseException as error:
            self._fail(error)
            raise
        finally:
            with self._condition:
                self._watch_finished = True
                self._condition.notify_all()

    async def finish(self, *, cancel_pending_calls: bool = False) -> None:
        with self._condition:
            self._closed = True
            if cancel_pending_calls:
                # Stop accepting control work, not facts already produced. A
                # pending poll must not inject new user input during teardown.
                retained = deque()
                for event in self._events:
                    if event.receipt is None:
                        retained.append(event)
                    else:
                        self._pending_events -= 1
                        self._pending_bytes -= event.size
                        event.receipt.set_exception(asyncio.CancelledError())
                self._events = retained
            self._condition.notify_all()
        self._wake.set()
        # Caller cancellation stops the producer, then joins this same consumer.
        # Cancelling the consumer here would erase accepted tool/file receipts.
        await asyncio.shield(self.consumer_task)

    async def abort(self) -> None:
        """Abort an unusable consumer; ordinary producer exit must use finish."""
        self._fail(asyncio.CancelledError())
        self.consumer_task.cancel()
        try:
            await self.consumer_task
        except asyncio.CancelledError:
            pass
        finally:
            # A task cancelled before its first await never enters _consume's
            # finally block, but its diagnostic observer must still end.
            with self._condition:
                self._watch_finished = True
                self._condition.notify_all()
