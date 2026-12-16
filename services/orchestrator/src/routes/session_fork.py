"""HTTP boundary for task-session branching."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from src.session_fork import SessionForkError, fork_session

router = APIRouter(tags=["sessions"])


class SessionForkRequest(BaseModel):
    source_run_id: str
    at_message_id: str = ""


@router.post("/api/sessions/fork")
async def fork_session_endpoint(body: SessionForkRequest) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(
            fork_session,
            body.source_run_id,
            at_message_id=body.at_message_id,
        )
    except SessionForkError as exc:
        status = 404 if exc.code == "session_not_found" else 400
        raise HTTPException(
            status_code=status,
            detail={"message": exc.message, "message_zh": exc.message},
        ) from exc
