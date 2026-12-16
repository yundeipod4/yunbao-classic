"""Skills catalog routes, separated from application assembly."""

from __future__ import annotations

import asyncio
import zipfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from src.preferences_storage import tr
from src.capability_pack import _registry_lock

router = APIRouter(tags=["skills"])


class SkillsMountRequest(BaseModel):
    path: str


class SkillsToggleRequest(BaseModel):
    key: str
    is_active: bool = Field(default=True)


class CapabilityPackImportRequest(BaseModel):
    path: str
    confirm: bool = Field(default=False)
    selected_skills: list[str] | None = Field(default=None, max_length=12)
    previous_source: dict[str, Any] | None = None


class CapabilityPackUninstallRequest(BaseModel):
    pack_id: str
    confirm: bool = Field(default=False)


def skills_registry_payload(*, rescan: bool = True) -> dict[str, Any]:
    from src.skills_scanner import scan_mounted_directories
    from src.skills_storage import (
        ensure_default_skill_mounts,
        load_registry,
        commit_skill_scan,
    )
    from src.workspace import get_workspace

    workspace = get_workspace()
    workspace_path = workspace.get("workspace_path") if workspace else None
    ensure_default_skill_mounts(workspace_path=workspace_path,
        is_current=lambda: (get_workspace() or {}).get("workspace_path") == workspace_path)
    # Do not scan a half-installed pack. The storage transaction remains short:
    # a slow scan cannot override a concurrent unmount or user's enable choice.
    with _registry_lock:
        data = load_registry()
        if rescan:
            scanned = scan_mounted_directories(
                data["mounted_directories"],
                existing_skills=data["skills"],
            )
            data = commit_skill_scan(data["mounted_directories"], scanned)
        return data


def _change_skill_mount(path: str, *, mounted: bool) -> dict[str, Any]:
    from src.skills_storage import load_registry, save_registry, registry_transaction

    with registry_transaction():
        data = load_registry()
        directories = list(data["mounted_directories"]) if mounted else [item for item in data["mounted_directories"] if item != path]
        if mounted and path not in directories:
            directories.append(path)
        skills = data["skills"] if mounted else [item for item in data["skills"] if item.get("source") != path]
        save_registry(mounted_directories=directories, skills=skills)
    return skills_registry_payload(rescan=True)


@router.get("/api/skills")
async def get_skills_registry() -> dict[str, Any]:
    # Mount scans can traverse user-controlled trees; never block the event loop.
    return await asyncio.to_thread(skills_registry_payload, rescan=True)


@router.post("/api/skills/mount")
async def mount_skills_directory(body: SkillsMountRequest) -> dict[str, Any]:
    raw = body.path.strip()
    if not raw:
        raise HTTPException(
            status_code=400,
            detail={"message": tr("Path cannot be empty", "路径不能为空")},
        )
    resolved = str(Path(raw).expanduser().resolve())
    return await asyncio.to_thread(_change_skill_mount, resolved, mounted=True)


@router.post("/api/skills/unmount")
async def unmount_skills_directory(body: SkillsMountRequest) -> dict[str, Any]:
    raw = body.path.strip()
    if not raw:
        raise HTTPException(
            status_code=400,
            detail={"message": tr("Path cannot be empty", "路径不能为空")},
        )
    resolved = str(Path(raw).expanduser().resolve())
    return await asyncio.to_thread(_change_skill_mount, resolved, mounted=False)


@router.post("/api/skills/toggle")
async def toggle_skill(body: SkillsToggleRequest) -> dict[str, Any]:
    return await asyncio.to_thread(_toggle_skill, body)


def _toggle_skill(body: SkillsToggleRequest) -> dict[str, Any]:
    from src.skills_storage import load_registry, save_registry, registry_transaction

    with registry_transaction():
        data = load_registry()
        if not any(item.get("key") == body.key for item in data["skills"]):
            raise HTTPException(
                status_code=404,
                detail={"message": tr("Skill not found", "未找到该 Skill")},
            )
        return save_registry(skills=[
            {**item, "isActiveGlobally": body.is_active} if item.get("key") == body.key else item
            for item in data["skills"]
        ])


@router.get("/api/capability-packs")
async def list_capability_packs() -> dict[str, Any]:
    from src.capability_pack import list_installed_packs

    return {"packs": await asyncio.to_thread(list_installed_packs)}


@router.post("/api/capability-packs/import")
async def import_capability_pack(
    body: CapabilityPackImportRequest,
) -> dict[str, Any]:
    from src.capability_pack import import_pack

    if not body.confirm:
        raise HTTPException(
            status_code=400,
            detail={
                "message": tr(
                    "Importing a capability pack requires confirmation because it may enable hooks and MCP commands.",
                    "能力包可能启用 Hooks 和 MCP 命令，导入前需要明确确认。",
                )
            },
        )
    try:
        record = await asyncio.to_thread(
            import_pack, body.path.strip(), selected_skills=body.selected_skills,
            previous_source=body.previous_source,
        )
        return record
    except (ValueError, OSError, UnicodeError, zipfile.BadZipFile) as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc


@router.post("/api/capability-packs/uninstall")
async def uninstall_capability_pack(
    body: CapabilityPackUninstallRequest,
) -> dict[str, Any]:
    from src.capability_pack import uninstall_pack

    if not body.confirm:
        raise HTTPException(
            status_code=400,
            detail={"message": tr("Uninstall requires confirmation.", "卸载前需要确认。")},
        )
    try:
        return await asyncio.to_thread(uninstall_pack, body.pack_id.strip())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
