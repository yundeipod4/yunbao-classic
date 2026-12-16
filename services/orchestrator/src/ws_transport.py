"""Fail-soft WebSocket notification boundary.

Run execution and persistence must continue after a desktop WebView disconnects.
Only transport-closure errors are swallowed; application errors still surface.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable

from anyio import BrokenResourceError, ClosedResourceError, EndOfStream
from fastapi import WebSocketDisconnect

logger = logging.getLogger(__name__)

_CLOSED_TRANSPORT_ERRORS = (
    WebSocketDisconnect,
    ClosedResourceError,
    BrokenResourceError,
    EndOfStream,
)


def is_ws_transport_error(exc: BaseException) -> bool:
    """Return true only when the ASGI/WebSocket send target is already gone."""
    if isinstance(exc, _CLOSED_TRANSPORT_ERRORS):
        return True
    message = str(exc).lower()
    return any(
        token in message
        for token in (
            "websocket.close",
            "websocket.send",
            "not connected",
            "connection closed",
            "once a close message has been sent",
            "asgi message",
            "response already completed",
        )
    )


async def try_ws_notify(
    coro: Awaitable[None],
    *,
    run_id: str,
    what: str,
) -> None:
    try:
        await coro
    except Exception as exc:
        if not is_ws_transport_error(exc):
            raise
        logger.warning(
            "WebSocket unavailable during %s run_id=%s: %s",
            what,
            run_id,
            exc,
        )
