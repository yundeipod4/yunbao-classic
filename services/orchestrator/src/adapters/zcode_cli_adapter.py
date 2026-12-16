"""Z.AI ZCode CLI adapter with safe Clutch session semantics."""

from __future__ import annotations

import os
from collections.abc import Callable

from src.adapters.cli_adapter import run_cli

_DEFAULT_CHAT_TIMEOUT_SEC = float(
    os.environ.get("CLUTCH_ZCODE_CLI_TIMEOUT", "600")
)


def chat_zcode_cli(
    prompt: str,
    *,
    cwd: str | None = None,
    system_prompt: str | None = None,
    session_id: str | None = None,
    resume_session_id: str | None = None,
    dangerously_skip_permissions: bool = True,
    allowed_tools: list[str] | None = None,
    disallowed_tools: list[str] | None = None,
    timeout: float | None = None,
    binary: str | None = None,
    on_log: Callable[[str], None] | None = None,
) -> str:
    """Run ZCode non-interactively without leaking Clutch UUIDs into ZCode."""
    from src.adapters.cli_adapter import chat_generic_cli

    del allowed_tools
    extra_args = [
        "--json",
        "--mode",
        "yolo" if dangerously_skip_permissions else "edit",
    ]
    if disallowed_tools:
        extra_args += ["--disallowed-tools", ",".join(disallowed_tools)]

    return chat_generic_cli(
        prompt,
        binary=binary or "zcode",
        conversation_mode="history_only",
        extra_args=extra_args,
        prepend_system_prompt=False,
        supports_append_system_prompt=False,
        cwd=cwd,
        system_prompt=system_prompt,
        session_id=session_id,
        resume_session_id=resume_session_id,
        timeout=timeout or _DEFAULT_CHAT_TIMEOUT_SEC,
        on_log=on_log,
        log_prefix="ZCODE",
        run_cli_fn=run_cli,
        prompt_flag="-p",
    )
