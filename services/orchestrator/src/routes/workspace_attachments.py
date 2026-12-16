"""Workspace attachment upload and path-resolution routes."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from src.http_errors import workspace_http_error as _workspace_http_error
from src.attachment_context import DEFAULT_MAX_FILE_BYTES
from src.workspace import WorkspaceError

router = APIRouter(tags=["workspace"])


class AttachmentUploadBody(BaseModel):
    data_url: str = Field(..., min_length=16)
    analyze: bool = True


class DocumentAttachmentUploadBody(BaseModel):
    draft_workspace_path: str | None = None
    run_id: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=255)
    content: str = Field(min_length=1, max_length=4 * ((DEFAULT_MAX_FILE_BYTES + 2) // 3))


@router.post("/api/workspace/attachments/document")
async def upload_document_attachment(body: DocumentAttachmentUploadBody) -> dict[str, Any]:
    from src.workspace_attachments import save_run_document_attachment

    try:
        return await asyncio.to_thread(
            save_run_document_attachment, body.run_id, body.name, body.content, draft_workspace_path=body.draft_workspace_path,
        )
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.post("/api/workspace/attachments")
async def upload_workspace_attachment(body: AttachmentUploadBody) -> dict[str, Any]:
    from src.workspace_attachments import save_attachment_data_url

    try:
        return save_attachment_data_url(body.data_url, analyze=body.analyze)
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.get("/api/workspace/file/resolve")
async def resolve_workspace_file(
    path: str, run_id: str = "", exact_only: bool = False,
) -> dict[str, Any]:
    from src.workspace_attachments import resolve_workspace_file_path
    from src.workspace import resolve_run_workspace_path

    try:
        workspace_path = resolve_run_workspace_path(run_id)
        result = resolve_workspace_file_path(
            path,
            workspace_path=str(workspace_path),
            exact_only=exact_only,
        )
        if result.get("ok"):
            result["workspace_path"] = str(workspace_path)
        return result
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc
