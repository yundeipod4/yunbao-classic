"""Truthful shell-result classification shared by foreground and background jobs."""

from __future__ import annotations

import re

_SHELL_PREFIX = re.compile(r"^\s*(?:zsh|bash|sh|dash|fish|/[^:\n]+):", re.IGNORECASE)
_SHELL_FAILURE_MARKERS = (
    "command not found",
    "no such file or directory",
    "permission denied",
)


def shell_failure_line(output: str | None) -> str | None:
    """Recognize shell launch failures without interpreting ordinary stdout."""
    for line in str(output or "").splitlines():
        lowered = line.lower()
        if _SHELL_PREFIX.match(line) and any(
            marker in lowered for marker in _SHELL_FAILURE_MARKERS
        ):
            return line
    return None


def shell_command_failed(exit_code: int | None, output: str | None) -> bool:
    """A compound command can report exit 0 after an earlier launch failure."""
    return exit_code not in (0, None) or shell_failure_line(output) is not None


def format_terminal_tool_result(exit_code: int, output: str) -> str:
    body = output if output.strip() else "(no output)"
    if shell_command_failed(exit_code, output):
        return f"Error executing tool: command failed (exit_code={exit_code})\n{body}"
    return f"exit_code={exit_code}\n{body}"
