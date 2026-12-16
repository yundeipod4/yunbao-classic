"""Dependency-neutral error contract for the persistent Shell runtime."""

from __future__ import annotations


class ShellSessionBusyError(RuntimeError):
    pass


class ShellSessionError(RuntimeError):
    pass


class ShellSessionPoolFullError(ShellSessionError):
    pass
