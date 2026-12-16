"""Run-scoped Chat file operations split out of the application entrypoint."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from src.preferences_storage import tr
from src.run_state_runtime import get_or_create_run

router = APIRouter()


class RewindFilesRequest(BaseModel):
    count: int = Field(default=1, ge=1, le=64)


@router.post("/api/runs/{run_id}/rewind")
async def rewind_files_endpoint(
    run_id: str,
    body: RewindFilesRequest,
) -> dict[str, Any]:
    from src.file_rewind import rewind_last_writes, snapshot_count
    from src.workspace import (
        bind_effective_workspace_root,
        get_workspace_for_run,
        release_effective_workspace_root,
    )

    state = get_or_create_run(run_id)
    workspace_path = str(state.get("workspace_path") or "").strip()
    if not workspace_path:
        workspace = get_workspace_for_run(run_id) or {}
        workspace_path = str(workspace.get("workspace_path") or "").strip()
    if not workspace_path or not Path(workspace_path).expanduser().is_dir():
        raise HTTPException(
            status_code=400,
            detail={"message": tr("Run workspace is unavailable", "任务工作区不可用")},
        )

    token = bind_effective_workspace_root(Path(workspace_path).expanduser())
    try:
        try:
            restored = await asyncio.to_thread(rewind_last_writes, run_id, body.count)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
        remaining = snapshot_count(run_id)
    finally:
        release_effective_workspace_root(token)

    if not restored:
        return {
            "run_id": run_id,
            "restored": [],
            "remaining_snapshots": remaining,
            "detail": tr(
                "No file snapshots to rewind.",
                "没有可回退的文件快照。",
            ),
        }

    paths = ", ".join(str(item["path"]) for item in restored)
    return {
        "run_id": run_id,
        "restored": restored,
        "remaining_snapshots": remaining,
        "detail": tr(
            f"Rewound agent file changes: {paths}",
            f"已回退 Agent 文件改动：{paths}",
        ),
    }
