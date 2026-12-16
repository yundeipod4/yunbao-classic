"""Fixed-G2 conversation edit semantics over Yunbao's canonical run state."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from typing import Any

from src.state import ClutchState

_ACTIVE_STATUSES = frozenset({"running", "refining", "awaiting_human"})


class ChatTurnUndoError(ValueError):
    """A guarded latest-turn undo could not be applied safely."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class ChatTurnUndoResult:
    state: ClutchState
    patch: dict[str, Any]
    removed_message_ids: tuple[str, ...]
    undone_turns: int


def _is_user_message(message: object) -> bool:
    return isinstance(message, dict) and (
        str(message.get("agent") or "") == "User" or message.get("isUser") is True
    )


def undo_latest_chat_turn(
    state: ClutchState,
    *,
    expected_latest_user_message_id: str,
    count: int = 1,
) -> ChatTurnUndoResult:
    """Remove complete latest user exchanges behind one stable-id race guard.

    This is the backend half of fixed G2's ``undo -> refill Composer`` flow.
    Only transcript and per-turn live projections are changed. Workspace files,
    terminal history, Todo/Goal/subtask state, notes, preferences, and other
    product data remain untouched.
    """

    if count < 1:
        raise ChatTurnUndoError("invalid_count", "撤销轮次数必须大于零")
    if str(state.get("status") or "idle") in _ACTIVE_STATUSES:
        raise ChatTurnUndoError("run_active", "当前回合尚未结束，不能撤销")
    if state.get("pending_chat_queue"):
        raise ChatTurnUndoError("queue_pending", "队列中仍有待发送消息，不能撤销")

    messages = list(state.get("messages") or [])
    user_indices = [
        index for index, message in enumerate(messages) if _is_user_message(message)
    ]
    if not user_indices:
        raise ChatTurnUndoError("no_user_turn", "当前对话没有可撤销的用户消息")
    if count > len(user_indices):
        raise ChatTurnUndoError("insufficient_turns", "可撤销的历史轮次不足")

    latest_user = messages[user_indices[-1]]
    latest_user_id = (
        str(latest_user.get("id") or "").strip()
        if isinstance(latest_user, dict)
        else ""
    )
    expected_id = expected_latest_user_message_id.strip()
    if not expected_id or latest_user_id != expected_id:
        raise ChatTurnUndoError("stale_latest_user", "最新消息已变化，请重试")

    start_index = user_indices[-count]
    removed = messages[start_index:]
    removed_ids = tuple(
        str(message.get("id") or "").strip()
        for message in removed
        if isinstance(message, dict) and str(message.get("id") or "").strip()
    )
    removed_id_set = set(removed_ids)
    hybrid = {
        key: value
        for key, value in dict(state.get("hybrid_executions") or {}).items()
        if key not in removed_id_set
    }

    patch: dict[str, Any] = {
        "messages": messages[:start_index],
        "status": "idle",
        "pending_tool_steps": [],
        "assistant_stream": {"last_seq": 0, "blocks": []},
        "live_reasoning": "",
        "live_response": "",
        "approval_required": None,
        "question_card": None,
        "verification_report": None,
        "diff_summary": None,
        "awaiting_continue": False,
        "hybrid_executions": hybrid,
    }
    updated = deepcopy(state)
    updated.update(patch)  # type: ignore[typeddict-item]
    return ChatTurnUndoResult(
        state=updated,
        patch=patch,
        removed_message_ids=removed_ids,
        undone_turns=count,
    )
