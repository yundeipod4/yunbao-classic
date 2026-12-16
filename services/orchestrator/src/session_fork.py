"""Task-session fork domain adapted from Clutch v1.3.0 D23.

The upstream module establishes an independent owner.  Yunbao keeps its richer
message-id cut point and task-chain metadata while explicitly excluding Notes
companions and all live terminal/CLI state.
"""

from __future__ import annotations

import uuid
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any


@dataclass(frozen=True, slots=True)
class SessionForkError(ValueError):
    code: str
    message: str

    def __str__(self) -> str:
        return self.message


def _timestamp() -> str:
    return datetime.now(UTC).isoformat()


def fork_session(
    source_run_id: str,
    *,
    at_message_id: str = "",
) -> dict[str, Any]:
    """Create an independent task branch without copying live runtime owners."""
    from src.run_history import list_runs, upsert_session
    from src.run_state_store import load_run_state, save_run_state
    from src.session_guard import require_task_session
    from src.session_tree import next_segment, task_root_id
    from src.state import initial_state

    source_run_id = source_run_id.strip()
    at_message_id = at_message_id.strip()
    source_record = require_task_session(source_run_id)
    records = list_runs()
    source_state = load_run_state(source_run_id)
    if source_state is None and source_record is None:
        raise SessionForkError("session_not_found", "源会话不存在")

    messages = list((source_state or {}).get("messages") or [])
    if at_message_id:
        cut = next(
            (
                index
                for index, message in enumerate(messages)
                if str(message.get("id") or "") == at_message_id
            ),
            None,
        )
        if cut is None:
            raise SessionForkError("message_not_found", "选定消息不存在")
        messages = messages[: cut + 1]

    new_run_id = f"run_{uuid.uuid4().hex[:12]}"
    state = initial_state(new_run_id, "")
    state["messages"] = deepcopy(messages)
    state["conversation_scope"] = "task"
    for key in (
        "context_used",
        "context_window",
        "engine_mode",
        "workspace_id",
        "workspace_path",
    ):
        if source_state and source_state.get(key) is not None:
            state[key] = deepcopy(source_state[key])  # type: ignore[literal-required]
    # A fork replays its copied history through a fresh engine session.  Never
    # share a mutable CLI/PTTY/shell owner with the parent.
    state["cli_session_id"] = ""
    state["cli_session_agent_id"] = ""
    save_run_state(state)

    record_source = source_record or {}
    source_title = str(record_source.get("title") or "").strip() or "对话"
    record: dict[str, Any] = {
        "run_id": new_run_id,
        "workspace_id": record_source.get("workspace_id", state.get("workspace_id", "")),
        "workspace_name": record_source.get("workspace_name", ""),
        "title": f"{source_title[:60]} · 分支",
        "workflow_id": "",
        "status": "idle",
        "open": True,
        "started_at": _timestamp(),
        "conversation_scope": "task",
        "branch_of": source_run_id,
        "forked_at": at_message_id,
        "chain_id": task_root_id(records, source_run_id),
        "segment": next_segment(records, source_run_id),
    }
    upsert_session(record)
    return {"run_id": new_run_id, "record": record}
