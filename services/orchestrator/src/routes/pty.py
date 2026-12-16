"""HTTP diagnostics for the embedded PTY runtime."""

from __future__ import annotations

from fastapi import APIRouter

from src.interactive_pty_runtime import interactive_pty_manager

router = APIRouter(tags=["pty"])


@router.get("/api/pty/status")
async def get_pty_status() -> dict[str, str | int]:
    return interactive_pty_manager.status_snapshot()
