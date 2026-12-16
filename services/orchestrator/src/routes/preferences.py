"""User preference routes, separated from application assembly."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator

from src.preferences_storage import ShortcutTarget

router = APIRouter(tags=["preferences"])


class ThemePreferenceRequest(BaseModel):
    theme_id: str


class LanguagePreferenceRequest(BaseModel):
    language: str


class PermissionModeRequest(BaseModel):
    mode: str


class PermissionRulesRequest(BaseModel):
    rules: list[dict[str, Any]]

    @field_validator("rules")
    @classmethod
    def valid_rules(cls, value: list[dict[str, Any]]) -> list[dict[str, Any]]:
        from src.permission_rules import normalize_permission_rules

        return normalize_permission_rules(value)


class BooleanPreferenceRequest(BaseModel):
    enabled: bool


class FontSizePreferenceRequest(BaseModel):
    font_size: str


class WorkingMascotPreferenceRequest(BaseModel):
    shape: Literal["square", "cloud", "tuft"]
    palette: Literal["milk", "night", "coral"]


@router.post("/api/preferences/working-mascot")
async def save_working_mascot_preference(
    body: WorkingMascotPreferenceRequest,
) -> dict[str, Any]:
    from src.preferences_storage import save_working_mascot

    try:
        return save_working_mascot(body.shape, body.palette)
    except OSError as exc:
        raise HTTPException(status_code=500, detail={"message": str(exc)}) from exc


class AvatarPreferenceRequest(BaseModel):
    avatar: str


class UserNamePreferenceRequest(BaseModel):
    user_name: str


class ExpertShortcutRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    agent_id: str = Field(min_length=1, strict=True)
    pinned: StrictBool

    @field_validator("agent_id")
    @classmethod
    def exact_id(cls, value: str) -> str:
        if value != value.strip():
            raise ValueError("agent_id must be an exact expert ID.")
        return value


class WorkMethodShortcutRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target: ShortcutTarget
    pinned: StrictBool


@router.post("/api/preferences/expert-shortcuts")
async def save_expert_shortcut_preference(
    body: ExpertShortcutRequest | WorkMethodShortcutRequest,
) -> dict[str, Any]:
    from src.agent_storage import get_agent_by_id
    from src.preferences_storage import save_expert_shortcut, save_work_method_shortcut
    from src.pragma_projects import team_library
    from src.pragma_source import PragmaSourceError

    try:
        target = body.target.model_dump() if isinstance(body, WorkMethodShortcutRequest) else {"kind": "expert", "id": body.agent_id}
        if body.pinned and target["kind"] == "expert":
            agent = get_agent_by_id(target["id"])
            if agent is None or agent.get("profileKind") != "expert":
                raise ValueError("Only an existing expert can be added to Dock.")
        if body.pinned and target["kind"] == "team":
            library = await team_library()
            if library["projectId"] != target["projectId"] or not any(team["source"]["ref"] == target["ref"] for team in library["teams"]):
                raise ValueError("团队已删除或不在当前库中，请刷新后核对。")
        if body.pinned and target["kind"] == "project-expert":
            library = await team_library()
            if not any(expert["projectSource"]["projectId"] == target["projectId"]
                       and expert["projectSource"]["ref"] == target["ref"] for expert in library["experts"]):
                raise ValueError("专家已删除或不在当前库中，请刷新后核对。")
        if isinstance(body, ExpertShortcutRequest):
            return {"expert_shortcut_ids": save_expert_shortcut(body.agent_id, body.pinned)}
        return {"expert_shortcuts": save_work_method_shortcut(target, body.pinned)}
    except PragmaSourceError as exc:
        raise HTTPException(exc.status, detail={"message": str(exc)}) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    except OSError as exc:
        raise HTTPException(status_code=500, detail={"message": str(exc)}) from exc


@router.get("/api/preferences")
async def get_preferences() -> dict[str, Any]:
    from src.preferences_storage import load_preferences

    return load_preferences()


@router.get("/api/preferences/theme")
async def get_theme_preference() -> dict[str, Any]:
    from src.preferences_storage import load_preferences

    return load_preferences()


@router.post("/api/preferences/theme")
async def save_theme_preference(body: ThemePreferenceRequest) -> dict[str, Any]:
    from src.preferences_storage import save_theme

    try:
        return save_theme(body.theme_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc


@router.get("/api/preferences/language")
async def get_language_preference() -> dict[str, str]:
    from src.preferences_storage import load_preferences

    return {"active_language": load_preferences()["active_language"]}


@router.post("/api/preferences/language")
async def save_language_preference(
    body: LanguagePreferenceRequest,
) -> dict[str, Any]:
    from src.preferences_storage import save_language

    try:
        return save_language(body.language)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc


@router.post("/api/preferences/onboarding-complete")
async def complete_onboarding_preference() -> dict[str, Any]:
    from src.preferences_storage import save_onboarding_completed

    return save_onboarding_completed()


@router.post("/api/preferences/onboarding-reset")
async def reset_onboarding_preference() -> dict[str, Any]:
    from src.preferences_storage import reset_onboarding_completed

    return reset_onboarding_completed()


@router.get("/api/preferences/permission-mode")
async def get_permission_mode() -> dict[str, str]:
    from src.preferences_storage import load_permission_mode

    return {"permission_mode": load_permission_mode()}


@router.post("/api/preferences/permission-mode")
async def save_permission_mode_route(
    body: PermissionModeRequest,
) -> dict[str, Any]:
    from src.preferences_storage import save_permission_mode

    try:
        return save_permission_mode(body.mode)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc


@router.get("/api/preferences/permission-rules")
async def get_permission_rules() -> dict[str, Any]:
    from src.permission_rules import PermissionRulesError, load_permission_rules

    try:
        return {"rules": load_permission_rules()}
    except (PermissionRulesError, OSError) as exc:
        raise HTTPException(status_code=500, detail={"message": str(exc)}) from exc


@router.post("/api/preferences/permission-rules")
async def save_permission_rules_route(
    body: PermissionRulesRequest,
) -> dict[str, Any]:
    from src.permission_rules import save_permission_rules

    try:
        return {"rules": save_permission_rules(body.rules)}
    except OSError as exc:
        raise HTTPException(status_code=500, detail={"message": str(exc)}) from exc


@router.get("/api/preferences/strict-sandbox")
async def get_strict_sandbox() -> dict[str, bool]:
    from src.preferences_storage import load_strict_sandbox

    return {"strict_sandbox": load_strict_sandbox()}


@router.post("/api/preferences/strict-sandbox")
async def save_strict_sandbox_route(
    body: BooleanPreferenceRequest,
) -> dict[str, Any]:
    from src.preferences_storage import save_strict_sandbox

    return save_strict_sandbox(body.enabled)


@router.get("/api/preferences/allow-network")
async def get_allow_network() -> dict[str, bool]:
    from src.preferences_storage import load_allow_network

    return {"allow_network": load_allow_network()}


@router.post("/api/preferences/allow-network")
async def save_allow_network_route(
    body: BooleanPreferenceRequest,
) -> dict[str, Any]:
    from src.preferences_storage import save_allow_network

    return save_allow_network(body.enabled)


@router.get("/api/preferences/cross-session-memory")
async def get_cross_session_memory() -> dict[str, Any]:
    from src.cross_session_memory import list_entries
    from src.preferences_storage import load_cross_session_memory_enabled

    return {
        "enabled": load_cross_session_memory_enabled(),
        "entries": list_entries(),
    }


@router.post("/api/preferences/cross-session-memory")
async def save_cross_session_memory_route(
    body: BooleanPreferenceRequest,
) -> dict[str, Any]:
    from src.preferences_storage import save_cross_session_memory_enabled

    return save_cross_session_memory_enabled(body.enabled)


@router.post("/api/preferences/cross-session-memory/clear")
async def clear_cross_session_memory_route() -> dict[str, Any]:
    from src.cross_session_memory import clear_all, list_entries

    removed = clear_all()
    return {"cleared": removed, "entries": list_entries()}


@router.post("/api/preferences/font-size")
async def save_font_size_preference(
    body: FontSizePreferenceRequest,
) -> dict[str, Any]:
    from src.preferences_storage import save_font_size

    try:
        return save_font_size(body.font_size)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc


@router.post("/api/preferences/avatar")
async def save_avatar_preference(body: AvatarPreferenceRequest) -> dict[str, Any]:
    from src.preferences_storage import save_avatar

    return save_avatar(body.avatar)


@router.post("/api/preferences/name")
async def save_user_name_preference(
    body: UserNamePreferenceRequest,
) -> dict[str, Any]:
    from src.preferences_storage import save_user_name

    return save_user_name(body.user_name)
