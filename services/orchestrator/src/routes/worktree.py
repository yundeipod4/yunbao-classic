"""Session-scoped HTTP API for optional git worktree isolation."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from src.preferences_storage import tr

router = APIRouter(tags=["worktree"])


class WorktreeEnableRequest(BaseModel):
    run_id: str = Field(min_length=1)


class WorktreeActionRequest(BaseModel):
    run_id: str = Field(min_length=1)
    confirm: bool = False


def _session_workspace_root(run_id: str, state: dict[str, Any]) -> Path:
    from src.workspace import get_workspace_for_run, list_workspaces

    raw_path = str(state.get("workspace_path") or "").strip()
    if not raw_path:
        raw_path = str(
            (get_workspace_for_run(run_id) or {}).get("workspace_path") or ""
        ).strip()
    if not raw_path:
        raise HTTPException(status_code=400, detail="workspace unavailable")
    resolved = Path(raw_path).expanduser().resolve()
    authorized = {
        Path(str(item.get("workspace_path") or "")).expanduser().resolve()
        for item in list_workspaces().get("workspaces", [])
    }
    if resolved not in authorized:
        raise HTTPException(status_code=403, detail="workspace is not authorized")
    return resolved


def _owned_worktree(
    run_id: str,
    worktree_id: str,
) -> tuple[dict[str, Any], dict[str, Any], Path]:
    from src.run_state_runtime import get_or_create_run

    state = get_or_create_run(run_id)
    info = state.get("worktree_isolation")
    if not isinstance(info, dict) or str(info.get("id") or "") != worktree_id:
        raise HTTPException(
            status_code=404,
            detail=tr(
                "This worktree does not belong to the requested session.",
                "该 Worktree 不属于请求的会话。",
            ),
        )
    return state, info, _session_workspace_root(run_id, state)


@router.post("/api/worktree/enable")
async def enable_worktree(body: WorktreeEnableRequest) -> dict[str, Any]:
    from src.run_state_runtime import (
        commit_run_state,
        get_or_create_run,
        merge_run_patch,
    )
    from src.worktree_isolation import create_worktree, describe_worktree

    run_id = body.run_id.strip()
    state = get_or_create_run(run_id)
    existing = state.get("worktree_isolation")
    if isinstance(existing, dict) and existing.get("enabled"):
        return {"run_id": run_id, "worktree": existing, "state": state}
    if str(state.get("status") or "idle") in {"running", "awaiting_human"}:
        raise HTTPException(
            status_code=409,
            detail=tr(
                "Stop the current run before enabling worktree isolation.",
                "请先停止当前任务，再启用 Worktree 隔离。",
            ),
        )
    root = _session_workspace_root(run_id, state)
    try:
        info = create_worktree(root)
        payload = describe_worktree(info, root)
    except (RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    state = merge_run_patch(state, {"worktree_isolation": payload})
    commit_run_state(run_id, state)
    return {"run_id": run_id, "worktree": payload, "state": state}


@router.post("/api/worktree/{worktree_id}/merge")
async def merge_worktree_route(
    worktree_id: str,
    body: WorktreeActionRequest,
) -> dict[str, Any]:
    from src.run_state_runtime import commit_run_state, merge_run_patch
    from src.worktree_isolation import merge_worktree

    if not body.confirm:
        raise HTTPException(status_code=400, detail="confirm=true required")
    state, _info, root = _owned_worktree(body.run_id.strip(), worktree_id)
    if str(state.get("status") or "idle") in {"running", "awaiting_human"}:
        raise HTTPException(status_code=409, detail="run is active")
    try:
        summary = merge_worktree(root, worktree_id)
    except (RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    state = merge_run_patch(state, {"worktree_isolation": None})
    commit_run_state(body.run_id.strip(), state)
    return {"worktree_id": worktree_id, "summary": summary, "state": state}


@router.post("/api/worktree/{worktree_id}/discard")
async def discard_worktree_route(
    worktree_id: str,
    body: WorktreeActionRequest,
) -> dict[str, Any]:
    from src.run_state_runtime import commit_run_state, merge_run_patch
    from src.worktree_isolation import discard_worktree

    if not body.confirm:
        raise HTTPException(status_code=400, detail="confirm=true required")
    state, _info, root = _owned_worktree(body.run_id.strip(), worktree_id)
    if str(state.get("status") or "idle") in {"running", "awaiting_human"}:
        raise HTTPException(status_code=409, detail="run is active")
    try:
        discard_worktree(root, worktree_id)
    except (RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    state = merge_run_patch(state, {"worktree_isolation": None})
    commit_run_state(body.run_id.strip(), state)
    return {"worktree_id": worktree_id, "discarded": True, "state": state}


@router.get("/api/worktree/{worktree_id}/status")
async def worktree_status(worktree_id: str, run_id: str) -> dict[str, Any]:
    from src.worktree_isolation import describe_worktree

    _state, info, root = _owned_worktree(run_id.strip(), worktree_id)
    try:
        return {"worktree": describe_worktree(info, root)}
    except (RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
