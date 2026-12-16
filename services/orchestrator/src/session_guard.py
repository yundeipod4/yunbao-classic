"""Durable execution guards shared by HTTP, WebSocket, and background entrypoints."""

from __future__ import annotations

from fastapi import HTTPException


def require_task_session(run_id: str) -> dict | None:
    """Reject Notes-private conversations at every task-only boundary."""
    from src.run_history import is_note_companion_record, list_runs

    record = next(
        (row for row in list_runs() if str(row.get("run_id") or "") == run_id),
        None,
    )
    if is_note_companion_record(record):
        raise HTTPException(
            status_code=409,
            detail={
                "message": "笔记陪写是独立上下文，不能用于任务分支、交接或接续",
                "message_zh": "笔记陪写是独立上下文，不能用于任务分支、交接或接续",
            },
        )
    return record


def session_is_frozen(run_id: str) -> bool:
    from src.run_history import list_runs

    record = next((row for row in list_runs() if row.get("run_id") == run_id), None)
    return bool(record and record.get("frozen"))


def raise_if_session_frozen(run_id: str) -> None:
    if session_is_frozen(run_id):
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Session is frozen",
                "message_zh": "会话已冻结，请恢复后再执行",
            },
        )
