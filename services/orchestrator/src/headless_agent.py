"""Headless/CI entry that executes through the sole-owner ChatRunner."""

from __future__ import annotations

import asyncio
import logging
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from src.chat_message_blocks import message_prose_blocks
from src.preferences_storage import tr

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class HeadlessRunResult:
    exit_code: int
    output: str
    run_id: str
    logs: list[str]
    error: dict[str, str] | None = None


class HeadlessTransport:
    """Collects the same events as WebSocket Chat without requiring a GUI."""

    def __init__(self) -> None:
        self.patches: list[dict[str, Any]] = []
        self.messages: list[dict[str, Any]] = []
        self.logs: list[str] = []
        self.approvals: list[dict[str, Any]] = []
        self.errors: list[dict[str, str]] = []

    async def state_patch(self, patch: dict[str, Any]) -> None:
        self.patches.append(dict(patch))

    async def message(self, message: dict[str, Any]) -> None:
        self.messages.append(dict(message))

    async def log(self, line: str) -> None:
        self.logs.append(str(line))

    async def human_required(self, payload: dict[str, Any]) -> None:
        self.approvals.append(dict(payload))

    async def error(self, *, code: str, message: str) -> None:
        self.errors.append({"code": code, "message": message})


def _authorized_workspace(path: str) -> dict[str, str] | None:
    from src.workspace import get_workspace, list_workspaces

    requested = str(path or "").strip()
    if not requested:
        return get_workspace()
    resolved = Path(requested).expanduser().resolve()
    for entry in list_workspaces().get("workspaces", []):
        candidate = Path(str(entry.get("workspace_path") or "")).expanduser().resolve()
        if candidate == resolved and candidate.is_dir():
            return entry
    return None


def _reply_receipt(state: dict[str, Any]) -> tuple[str, dict[str, str] | None]:
    for item in reversed(state.get("messages") or []):
        if item.get("agent") == "User":
            break
        if item.get("agent") == "System":
            continue
        blocks = item.get("contentBlocks") or []
        prose = blocks if blocks else message_prose_blocks(item)
        output = "\n".join(
            str(block.get("text") or "") for block in prose
            if block.get("kind") in {"text", "answer"}
        ).strip()
        for block in reversed(blocks):
            if block.get("kind") == "error":
                payload = block["payload"]
                return output, {"code": str(payload.get("code") or "run_failed"),
                                "message": str(payload.get("message") or "")}
        return output, None
    return "", None


async def run_headless_agent(
    *,
    prompt: str,
    workspace_path: str = "",
    agent_id: str = "",
) -> HeadlessRunResult:
    from src.chat_runner import ChatTurnRequest
    from src.chat_runtime_registry import get_chat_runner
    from src.run_state_runtime import commit_run_state, merge_run_patch
    from src.state import initial_state

    stripped = prompt.strip()
    if not stripped:
        return HeadlessRunResult(2, "", "", [], {"code": "invalid_prompt", "message": "prompt required"})
    workspace = _authorized_workspace(workspace_path)
    if workspace is None:
        return HeadlessRunResult(
            2, "", "", [],
            {"code": "workspace_required", "message": tr(
                "An authorized workspace is required for headless execution.",
                "无界面执行需要一个已授权的项目。",
            )},
        )

    run_id = f"headless_{uuid.uuid4().hex[:12]}"
    state = merge_run_patch(
        initial_state(run_id),
        {
            "workspace_id": str(workspace.get("id") or ""),
            "workspace_path": str(workspace.get("workspace_path") or ""),
            "conversation_scope": "task",
        },
    )
    commit_run_state(run_id, state)
    transport = HeadlessTransport()
    try:
        final = await get_chat_runner().run_turn(
            ChatTurnRequest(
                run_id=run_id,
                text=stripped,
                agent_id=agent_id.strip() or None,
                persist_user=True,
            ),
            transport,
        )
    except Exception as exc:
        logger.exception("headless Agent failed run_id=%s", run_id)
        return HeadlessRunResult(1, "", run_id, transport.logs, {"code": "run_failed", "message": str(exc)})

    status = str(final.get("status") or "idle")
    output, error = _reply_receipt(final)
    if transport.errors:
        error = transport.errors[-1]
    if status == "awaiting_human":
        exit_code = 3
    elif status in {"idle", "passed"} and not final.get("awaiting_continue") and error is None:
        exit_code = 0
    else:
        exit_code = 1
        if error is None:
            reason = (final.get("run_stats") or {}).get("stop_reason") or status
            error = {"code": str(reason), "message": str(reason)}
    return HeadlessRunResult(
        exit_code=exit_code,
        output=output,
        error=error,
        run_id=run_id,
        logs=[str(line) for line in final.get("terminal_logs") or transport.logs],
    )


def run_headless_agent_sync(
    *,
    prompt: str,
    workspace_path: str = "",
    agent_id: str = "",
) -> HeadlessRunResult:
    return asyncio.run(
        run_headless_agent(
            prompt=prompt,
            workspace_path=workspace_path,
            agent_id=agent_id,
        )
    )
