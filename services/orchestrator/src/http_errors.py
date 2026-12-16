"""Shared HTTP adapters for domain errors."""

from __future__ import annotations

from fastapi import HTTPException

from src.workspace import NoteRevisionConflict, WorkspaceError


def workspace_http_error(exc: WorkspaceError) -> HTTPException:
    if isinstance(exc, NoteRevisionConflict):
        return HTTPException(
            status_code=409,
            detail={"code": "note_revision_conflict", "message": str(exc)},
        )
    return HTTPException(status_code=403, detail={"message": str(exc)})
