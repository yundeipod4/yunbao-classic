"""Dependency registry for consumers of the sole-owner ChatRunner."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

_runner_provider: Callable[[], Any] | None = None
_drain_handler: Callable[[str], Awaitable[None]] | None = None


def configure_chat_runner_provider(
    provider: Callable[[], Any], *, drain: Callable[[str], Awaitable[None]],
) -> None:
    global _runner_provider, _drain_handler
    _runner_provider = provider
    _drain_handler = drain


async def drain_submitted_chat(run_id: str) -> None:
    if _drain_handler is None:
        raise RuntimeError("Chat runtime has not been configured")
    await _drain_handler(run_id)


def get_chat_runner() -> Any:
    if _runner_provider is None:
        raise RuntimeError("Chat runtime has not been configured")
    return _runner_provider()
