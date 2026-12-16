"""Workspace and repository-group HTTP routes."""

from __future__ import annotations

import asyncio
import threading
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from src.http_errors import workspace_http_error as _workspace_http_error
from src.preferences_storage import tr
from src.workspace import WorkspaceError

router = APIRouter(tags=["workspace"])

class WorkspaceRequest(BaseModel):
    path: str


class RepositoryGroupRequest(BaseModel):
    name: str


class RepositoryGroupUpdateRequest(BaseModel):
    name: str | None = None
    collapsed: bool | None = None
    workspace_ids: list[str] | None = None

@router.get("/api/workspaces")
async def list_workspaces_endpoint() -> dict[str, Any]:
    from src.workspace import list_workspaces

    return list_workspaces()


@router.post("/api/workspaces")
async def add_workspace_endpoint(body: WorkspaceRequest) -> dict[str, str]:
    from src.skills_storage import ensure_default_skill_mounts
    from src.workspace import WorkspaceError, add_workspace

    try:
        entry = add_workspace(body.path)
        ensure_default_skill_mounts(workspace_path=entry.get("workspace_path"))
        return entry
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.post("/api/workspaces/{workspace_id}/activate")
async def activate_workspace_endpoint(workspace_id: str) -> dict[str, str]:
    from src.skills_storage import ensure_default_skill_mounts
    from src.workspace import WorkspaceError, activate_workspace

    try:
        entry = activate_workspace(workspace_id)
        ensure_default_skill_mounts(workspace_path=entry.get("workspace_path"))
        return entry
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.delete("/api/workspaces/{workspace_id}")
async def remove_workspace_endpoint(workspace_id: str) -> dict[str, str]:
    from src.workspace import WorkspaceError, remove_workspace

    try:
        remove_workspace(workspace_id)
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc
    return {"status": "removed", "workspace_id": workspace_id}


class WorkspaceMoveRequest(BaseModel):
    workspace_id: str
    target_group_id: str


class WorkspacesReorderRequest(BaseModel):
    ordered_ids: list[str]
    move: WorkspaceMoveRequest | None = None


@router.post("/api/workspaces/reorder")
async def reorder_workspaces_endpoint(body: WorkspacesReorderRequest) -> dict[str, Any]:
    """Image#217(new)：侧栏项目文件夹拖拽排序——按前端有序 id 列表重排并持久化。"""
    from src.workspace import WorkspaceError, reorder_workspaces

    try:
        # Like the other workspace mutations, commit on the event loop without
        # yielding: a worker-thread write could race another group mutation.
        return reorder_workspaces(body.ordered_ids,
            workspace_id=body.move.workspace_id if body.move else None,
            target_group_id=body.move.target_group_id if body.move else None)
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.get("/api/repository-groups")
async def list_repository_groups_endpoint() -> dict[str, Any]:
    from src.workspace import list_repository_groups

    return list_repository_groups()


@router.post("/api/repository-groups")
async def create_repository_group_endpoint(
    body: RepositoryGroupRequest,
) -> dict[str, Any]:
    from src.workspace import create_repository_group

    try:
        return create_repository_group(body.name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc


@router.patch("/api/repository-groups/{group_id}")
async def update_repository_group_endpoint(
    group_id: str, body: RepositoryGroupUpdateRequest
) -> dict[str, Any]:
    from src.workspace import WorkspaceError, update_repository_group

    try:
        return update_repository_group(
            group_id,
            name=body.name,
            collapsed=body.collapsed,
            workspace_ids=body.workspace_ids,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.delete("/api/repository-groups/{group_id}")
async def delete_repository_group_endpoint(group_id: str) -> dict[str, str]:
    from src.workspace import WorkspaceError, delete_repository_group

    try:
        delete_repository_group(group_id)
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc
    return {"status": "removed", "group_id": group_id}


@router.get("/api/workspace")
async def get_workspace_endpoint() -> dict[str, str]:
    from src.workspace import get_workspace

    info = get_workspace()
    if info is None:
        raise HTTPException(
            status_code=404,
            detail={"message": tr("Workspace not authorized yet", "尚未授权工作区")},
        )
    return info


@router.post("/api/workspace")
async def set_workspace_endpoint(body: WorkspaceRequest) -> dict[str, str]:
    from src.skills_storage import ensure_default_skill_mounts
    from src.workspace import WorkspaceError, add_workspace

    try:
        entry = add_workspace(body.path)
        ensure_default_skill_mounts(workspace_path=entry.get("workspace_path"))
        return entry
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.get("/api/workspace/git")
async def get_workspace_git(run_id: str = "") -> dict[str, Any]:
    from src.workspace import WorkspaceError, get_git_info, resolve_run_workspace_path

    try:
        root = resolve_run_workspace_path(run_id) if run_id.strip() else None
        return await asyncio.to_thread(get_git_info, root)
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.get("/api/workspace/changes")
async def get_workspace_changes(run_id: str = "") -> dict[str, Any]:
    """G2 fs:git_status semantic adapter over the authorized Clutch workspace."""
    from src.workspace import (
        WorkspaceError,
        get_git_info,
        list_git_changes,
        resolve_run_workspace_path,
    )

    try:
        root = resolve_run_workspace_path(run_id) if run_id.strip() else None
        git_info = await asyncio.to_thread(get_git_info, root)
        changes = (
            await asyncio.to_thread(list_git_changes, root)
            if git_info["is_git_repo"]
            else []
        )
        return {"changes": changes, "git_info": git_info}
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.get("/api/workspace/diff")
async def get_workspace_diff(path: str, run_id: str = "") -> dict[str, str]:
    """G2 fs:diff semantic adapter for one authorized repository path."""
    from src.workspace import WorkspaceError, get_git_diff, resolve_run_workspace_path

    try:
        root = resolve_run_workspace_path(run_id)
        return {
            "path": path,
            "diff": await asyncio.to_thread(get_git_diff, path, root=root),
        }
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.get("/api/workspace/tree")
async def get_workspace_tree(run_id: str = "", path: str = ".") -> dict[str, Any]:
    from src.workspace import WorkspaceError, list_tree, resolve_run_workspace_path

    try:
        # iterdir 走 os.listdir，工作区在 ~/Desktop 等 TCC 门控目录时 open() 会挂到用户点权限框，
        # 不能阻塞事件循环（否则整个 sidecar 无响应）
        root = resolve_run_workspace_path(run_id)
        return {"nodes": await asyncio.to_thread(list_tree, path, root=root)}
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.get("/api/workspace/file")
async def read_workspace_file(path: str, run_id: str = "") -> dict[str, str]:
    from src.workspace import WorkspaceError, read_file, resolve_run_workspace_path

    try:
        workspace_path = resolve_run_workspace_path(run_id)
        return {
            "path": path,
            "content": await asyncio.to_thread(
                read_file,
                path,
                workspace_path=str(workspace_path),
            ),
        }
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc


@router.get("/api/workspace/search")
async def search_workspace_file(
    request: Request, query: str = "", run_id: str = "",
) -> dict[str, Any]:
    from pathlib import Path
    from src.run_state_store import load_run_state
    from src.workspace import get_workspace_for_run, resolve_run_workspace_path, search_workspace_files

    try:
        if run_id and load_run_state(run_id) is not None:
            root = resolve_run_workspace_path(run_id)
        else:
            workspace = get_workspace_for_run(run_id)
            if not workspace:
                raise WorkspaceError("请先选择项目文件夹，再引用文件。")
            root = Path(workspace["workspace_path"])
        cancelled = threading.Event()

        async def disconnected() -> None:
            while (await request.receive())["type"] != "http.disconnect":
                pass

        operation = asyncio.create_task(asyncio.to_thread(
            search_workspace_files, query, root=root, cancelled=cancelled,
        ))
        watcher = asyncio.create_task(disconnected())
        try:
            done, _ = await asyncio.wait((operation, watcher), return_when=asyncio.FIRST_COMPLETED)
            if watcher in done:
                raise HTTPException(status_code=499, detail="文件搜索已取消")
            return operation.result()
        finally:
            # Cancelling to_thread alone does not stop its filesystem worker.
            cancelled.set()
            operation.cancel()
            watcher.cancel()
            await asyncio.gather(operation, watcher, return_exceptions=True)
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc
