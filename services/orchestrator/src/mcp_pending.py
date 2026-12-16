"""Recoverable MCP tool approvals for plain chat (P2-19)."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from src.session_paths import sessions_data_dir

_SAFE_RUN_ID = re.compile(r"^[a-zA-Z0-9_-]{1,128}$")


class ApprovalStorageError(OSError):
    code = "approval_storage_unavailable"


@dataclass
class McpPendingApproval:
    agent_id: str
    reply_label: str
    chat_messages: list[dict[str, Any]]
    servers: list[dict[str, Any]]
    tool_call_id: str
    func_name: str
    func_args: dict[str, Any]
    step_idx: int
    logs: list[str] = field(default_factory=list)
    kind: str = ""
    step_id: str = ""
    source: str = "plain_chat"
    expert_snapshot: dict[str, Any] | None = None
    skill_invocations: tuple[str, ...] = ()
    files_changed: list[str] = field(default_factory=list)
    html_wrapup_nudged: bool = False
    answer_prefix: str = ""
    output_limit_recoveries: int = 0
    model_id: str | None = None
    model_snapshot: dict[str, Any] | None = None


_pending: dict[str, McpPendingApproval] = {}
_approved_keys: dict[str, set[str]] = {}


def _pending_path(run_id: str) -> Path:
    if not _SAFE_RUN_ID.fullmatch(run_id):
        raise ValueError(f"Invalid run_id: {run_id!r}")
    return sessions_data_dir() / "pending-approvals" / f"{run_id}.json"


def _persist_pending(run_id: str, pending: McpPendingApproval) -> None:
    path = _pending_path(run_id)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    payload = {
        "agent_id": pending.agent_id,
        "reply_label": pending.reply_label,
        "chat_messages": pending.chat_messages,
        # MCP server definitions may contain environment secrets. They are
        # resolved again from the Agent record after restart, never written.
        "servers": [],
        "tool_call_id": pending.tool_call_id,
        "func_name": pending.func_name,
        "func_args": pending.func_args,
        "step_idx": pending.step_idx,
        "logs": pending.logs,
        "kind": pending.kind,
        "step_id": pending.step_id,
        "source": pending.source,
        "files_changed": pending.files_changed,
        "html_wrapup_nudged": pending.html_wrapup_nudged,
        "answer_prefix": pending.answer_prefix,
        "output_limit_recoveries": pending.output_limit_recoveries,
        "model_id": pending.model_id,
        "model_snapshot": pending.model_snapshot,
        **({"expert_snapshot": pending.expert_snapshot} if pending.expert_snapshot is not None else {}),
        **({"skill_invocations": list(pending.skill_invocations)} if pending.skill_invocations else {}),
    }
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def _load_pending(run_id: str) -> McpPendingApproval | None:
    try:
        path = _pending_path(run_id)
        payload = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(payload, dict):
            return None
        return McpPendingApproval(
            agent_id=str(payload.get("agent_id") or ""),
            reply_label=str(payload.get("reply_label") or ""),
            chat_messages=[
                dict(item)
                for item in payload.get("chat_messages") or []
                if isinstance(item, dict)
            ],
            servers=[],
            tool_call_id=str(payload.get("tool_call_id") or ""),
            func_name=str(payload.get("func_name") or ""),
            func_args=dict(payload.get("func_args") or {}),
            step_idx=int(payload.get("step_idx") or 0),
            logs=[str(item) for item in payload.get("logs") or []],
            kind=str(payload.get("kind") or ""),
            step_id=str(payload.get("step_id") or ""),
            source=str(payload.get("source") or "plain_chat"),
            expert_snapshot=payload.get("expert_snapshot"),
            skill_invocations=tuple(payload.get("skill_invocations") or ()),
            files_changed=list(payload.get("files_changed") or []),
            html_wrapup_nudged=bool(payload.get("html_wrapup_nudged")),
            answer_prefix=str(payload.get("answer_prefix", "")),
            output_limit_recoveries=int(payload.get("output_limit_recoveries", 0)),
            model_id=str(payload.get("model_id") or "").strip() or None,
            model_snapshot=payload.get("model_snapshot"),
        )
    except (OSError, ValueError, TypeError, json.JSONDecodeError):
        return None


def _delete_persisted(run_id: str) -> None:
    try:
        _pending_path(run_id).unlink(missing_ok=True)
    except OSError as exc:
        raise ApprovalStorageError("原确认事项无法写入变更，请检查存储后重试。") from exc


def store_pending(run_id: str, pending: McpPendingApproval) -> None:
    try:
        _persist_pending(run_id, pending)
    except OSError as exc:
        raise ApprovalStorageError("新确认事项未保存，请检查存储后重试。") from exc
    _pending[run_id] = pending


def pop_pending(run_id: str) -> McpPendingApproval | None:
    pending = get_pending(run_id)
    _delete_persisted(run_id)
    _pending.pop(run_id, None)
    return pending


def get_pending(run_id: str) -> McpPendingApproval | None:
    pending = _pending.get(run_id)
    if pending is not None:
        return pending
    pending = _load_pending(run_id)
    if pending is not None:
        _pending[run_id] = pending
    return pending


def record_mcp_approval(run_id: str, tool_name: str, func_args: dict[str, Any]) -> None:
    from src.mcp_risk import mcp_approval_key

    _approved_keys.setdefault(run_id, set()).add(mcp_approval_key(tool_name, func_args))


def get_approved_mcp_keys(run_id: str) -> set[str]:
    return set(_approved_keys.get(run_id, set()))


def clear_mcp_approval_state(run_id: str) -> None:
    _delete_persisted(run_id)
    _pending.pop(run_id, None)
    _approved_keys.pop(run_id, None)
