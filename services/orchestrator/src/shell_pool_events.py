"""One-way notification port from ShellSession to the global wait queue."""

from __future__ import annotations

from collections.abc import Callable


_slot_notifier: Callable[[], None] | None = None


def set_shell_pool_slot_notifier(notifier: Callable[[], None] | None) -> None:
    global _slot_notifier
    _slot_notifier = notifier


def notify_shell_pool_slot_available() -> None:
    notifier = _slot_notifier
    if notifier is not None:
        notifier()
