"""Manual commands shared by task chats and Notes companion chats."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

router = APIRouter(tags=["chat"])


@router.post("/api/runs/{run_id}/compact")
async def compact_run(run_id: str) -> dict[str, Any]:
    """Manually compact one idle conversation without changing its data scope."""
    from src.compaction import CompactionError, compact_run_messages
    from src.chat_history import model_request_messages
    from src.run_state_runtime import commit_run_state, get_or_create_run
    from src.run_log_forwarder import get_forwarder

    state = get_or_create_run(run_id)
    status = str(state.get("status") or "idle")
    if status in {"running", "refining", "awaiting_human"}:
        raise HTTPException(
            status_code=409,
            detail={"message": "Cannot compact while the run is active"},
        )

    before_count = len(state.get("messages") or [])
    scope = str(state.get("conversation_scope") or "task")
    if len(model_request_messages(state.get("messages") or [])) <= 5:
        return {
            "run_id": run_id,
            "compacted": False,
            "message_count": before_count,
            "session_tokens": int(state.get("session_tokens") or 0),
            "conversation_scope": scope,
            "detail": "Not enough messages to compact (need more than 5).",
        }

    def still_current() -> bool:
        return get_or_create_run(run_id) is state and state.get("status") == status

    try:
        new_state = await compact_run_messages(run_id, state, still_current=still_current)
    except CompactionError as exc:
        raise HTTPException(status_code=502, detail={
            "code": exc.code, "message": str(exc),
        }) from exc
    if not still_current():
        raise HTTPException(status_code=409, detail={
            "message": "Conversation changed during compaction; the newer turn was preserved",
        })
    new_state["conversation_scope"] = scope
    commit_run_state(run_id, new_state)
    after_count = len(new_state.get("messages") or [])
    compacted = after_count == before_count + 1
    get_forwarder(run_id).emit_state_patch(
        {
            "messages": new_state.get("messages"),
            "session_tokens": new_state.get("session_tokens"),
            "input_tokens": new_state.get("input_tokens"),
            "output_tokens": new_state.get("output_tokens"),
            "context_used": new_state.get("context_used"),
            "conversation_scope": scope,
        },
        str(new_state.get("status") or "idle"),
    )
    return {
        "run_id": run_id,
        "compacted": compacted,
        "message_count": after_count,
        "session_tokens": int(new_state.get("session_tokens") or 0),
        "conversation_scope": scope,
        "detail": (
            "Context compacted."
            if compacted
            else "Compaction returned unchanged state."
        ),
    }
