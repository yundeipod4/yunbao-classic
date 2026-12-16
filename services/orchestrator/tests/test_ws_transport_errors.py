"""Closed WebSocket sends are transport loss, not model/tool failures."""

from __future__ import annotations

import pytest
from anyio import ClosedResourceError


def test_ws_transport_error_recognizes_asgi_send_after_close() -> None:
    from src.main import _is_ws_transport_error

    error = RuntimeError(
        "Unexpected ASGI message 'websocket.send', after sending 'websocket.close'"
    )
    assert _is_ws_transport_error(error) is True
    assert _is_ws_transport_error(RuntimeError("application invariant failed")) is False


def test_ws_transport_error_recognizes_starlette_send_once_closed() -> None:
    """The installed Starlette runtime uses this wording after a reconnect race."""
    from src.main import _is_ws_transport_error

    error = RuntimeError('Cannot call "send" once a close message has been sent.')
    assert _is_ws_transport_error(error) is True


@pytest.mark.asyncio
async def test_try_ws_notify_swallows_closed_asgi_runtime_error() -> None:
    from src.main import _try_ws_notify

    async def closed_send() -> None:
        raise RuntimeError(
            "Unexpected ASGI message 'websocket.send', after sending 'websocket.close'"
        )

    await _try_ws_notify(closed_send(), run_id="run_closed", what="state_patch")


@pytest.mark.asyncio
async def test_try_ws_notify_swallows_anyio_closed_resource() -> None:
    from src.main import _is_ws_transport_error, _try_ws_notify

    async def closed_send() -> None:
        raise ClosedResourceError

    assert _is_ws_transport_error(ClosedResourceError()) is True
    await _try_ws_notify(closed_send(), run_id="run_closed", what="message")


@pytest.mark.asyncio
async def test_try_ws_notify_does_not_hide_logic_runtime_error() -> None:
    from src.main import _try_ws_notify

    async def logic_failure() -> None:
        raise RuntimeError("application invariant failed")

    with pytest.raises(RuntimeError, match="application invariant failed"):
        await _try_ws_notify(logic_failure(), run_id="run_logic", what="state_patch")


@pytest.mark.asyncio
async def test_chat_transport_retargets_live_events_to_reconnected_socket(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src import main
    from src.plain_chat_pool_queue import (
        register_plain_chat_ws,
        reset_for_tests,
        unregister_plain_chat_ws,
    )

    reset_for_tests()
    old_socket = object()
    replacement_socket = object()
    seen: list[object] = []

    async def capture_notify(websocket, _run_id, _state, _patch) -> None:
        seen.append(websocket)

    monkeypatch.setattr(main, "_notify_run_state", capture_notify)
    register_plain_chat_ws("run_reconnected", replacement_socket)

    transport = main._WebSocketChatTransport(old_socket, "run_reconnected")
    await transport.state_patch({"status": "running"})

    assert seen == [replacement_socket]
    unregister_plain_chat_ws("run_reconnected", replacement_socket)
