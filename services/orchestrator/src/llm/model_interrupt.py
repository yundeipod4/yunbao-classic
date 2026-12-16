"""Cancel one streamed model request at an eligible steering boundary."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Awaitable, Callable
from typing import TypeVar

T = TypeVar("T")


class ModelRequestSteered(Exception):
    """The held model request ended early at a tool-free boundary."""


class ModelRequestInterrupt:
    """Wake the existing model request owner after durable queue acceptance."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._offered = False
        self._stopped = False
        self._request: tuple[asyncio.AbstractEventLoop, Callable[[], None], Callable[[], None]] | None = None

    def offer(self) -> None:
        with self._lock:
            self._offered = True
            if self._request is not None:
                loop, steer, _ = self._request
                loop.call_soon_threadsafe(steer)

    def polled(self) -> None:
        with self._lock:
            self._offered = False

    def stop(self) -> None:
        with self._lock:
            self._stopped = True
            if self._request is not None:
                loop, _, stop = self._request
                loop.call_soon_threadsafe(stop)

    async def request(
        self, send: Callable[[Callable[[], None]], Awaitable[T]], *, allow_steer: bool,
    ) -> T:
        task = asyncio.current_task()
        assert task is not None
        received_tool = interrupted = False

        def mark_tool() -> None:
            nonlocal received_tool
            received_tool = True

        def steer() -> None:
            nonlocal interrupted
            if allow_steer and not received_tool and not task.cancelling():
                interrupted = task.cancel()

        def stop() -> None:
            if not task.cancelling():
                task.cancel()

        with self._lock:
            if self._stopped:
                raise asyncio.CancelledError
            if self._offered and allow_steer:
                raise ModelRequestSteered
            self._request = (asyncio.get_running_loop(), steer, stop)
        try:
            return await send(mark_tool)
        except asyncio.CancelledError:
            with self._lock:
                if interrupted and not self._stopped:
                    raise ModelRequestSteered from None
            raise
        finally:
            with self._lock:
                self._request = None
