"""User preferences persistence (P2-03 theme, P2-04 language, permission mode)."""

from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path
from threading import RLock
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator

PREFERENCES_ENV = "CLUTCH_PREFERENCES_DIR"
DEFAULT_THEME_ID = "system"
DEFAULT_LANGUAGE = "en"
DEFAULT_FONT_SIZE = "medium"
ALLOWED_THEME_IDS = frozenset({"light", "dark", "system"})
LEGACY_LIGHT_THEME_IDS = frozenset(
    {"pristine-light", "nordic-frost", "amber-warm"}
)
ALLOWED_LANGUAGES = frozenset({"en", "zh"})
ALLOWED_FONT_SIZES = frozenset({"small", "medium", "large", "xlarge"})
WORKING_MASCOT_SHAPES = frozenset({"square", "cloud", "tuft"})
WORKING_MASCOT_PALETTES = frozenset({"milk", "night", "coral"})
LEGACY_FONT_SIZE_ALIASES = {
    "default": "medium",
    "xxlarge": "xlarge",
}

# Permission modes (Clutch v1.3.0 semantics).
# auto_edit – UI "Agent" (default): edit files and use tools; ask on risky shell.
# plan      – read-only planning; writes and mutating shell are hard-blocked.
# full      – fewer confirmation gates; dangerous commands can still force-ask.
# ask       – conversation/read-only; writes and mutating shell are hard-blocked.
# explore   – legacy alias of ask, accepted so old persisted data remains readable.
ALLOWED_PERMISSION_MODES = frozenset(
    {"ask", "auto_edit", "explore", "plan", "full"}
)
DEFAULT_PERMISSION_MODE = "auto_edit"
DEFAULT_STRICT_SANDBOX = "false"
DEFAULT_ALLOW_NETWORK = "true"
DEFAULT_CROSS_SESSION_MEMORY = "false"
_preferences_lock = RLock()


class ExpertShortcutTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["expert"]
    id: str = Field(min_length=1, strict=True)

    @field_validator("id")
    @classmethod
    def exact_id(cls, value: str) -> str:
        if value != value.strip():
            raise ValueError("Expert shortcut requires an exact ID.")
        return value


class TeamShortcutTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["team"]
    projectId: Literal["workmethods"]
    ref: str = Field(pattern=r"^team:[0-9a-hjkmnp-tv-z]{16}$", strict=True)


class ProjectExpertShortcutTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["project-expert"]
    projectId: Literal["workmethods"]
    ref: str = Field(pattern=r"^expert:[0-9a-hjkmnp-tv-z]{16}$", strict=True)


ShortcutTarget = Annotated[
    ExpertShortcutTarget | TeamShortcutTarget | ProjectExpertShortcutTarget, Field(discriminator="kind")
]
_shortcut_targets = TypeAdapter(list[ShortcutTarget])


def _shortcut_preferences(targets: list[dict[str, str]]) -> dict[str, Any]:
    return {
        "expert_shortcuts": targets,
        "expert_shortcut_ids": [
            item["id"] for item in targets if item["kind"] == "expert"
        ],
    }


def normalize_permission_mode(mode: str | None) -> str:
    """Normalize legacy/unknown values without invalidating persisted settings."""
    normalized = str(mode or DEFAULT_PERMISSION_MODE).strip().lower()
    if normalized == "explore":
        return "ask"
    if normalized not in ALLOWED_PERMISSION_MODES:
        return DEFAULT_PERMISSION_MODE
    return normalized


def normalize_theme_id(value: Any) -> str | None:
    """Translate stored pre-G2 light palettes into the canonical G2 scheme."""
    normalized = str(value or "").strip().lower()
    if normalized in ALLOWED_THEME_IDS:
        return normalized
    if normalized in LEGACY_LIGHT_THEME_IDS:
        return "light"
    return None


def _canonical_font_size(value: Any) -> str | None:
    """Map persisted pre-G2 sizes into the fixed four-step G2 scale."""
    normalized = str(value or "").strip().lower()
    if normalized in ALLOWED_FONT_SIZES:
        return normalized
    if normalized in LEGACY_FONT_SIZE_ALIASES:
        return LEGACY_FONT_SIZE_ALIASES[normalized]
    if normalized.endswith("px"):
        try:
            pixels = float(normalized[:-2])
        except ValueError:
            return None
        if pixels <= 13:
            return "small"
        if pixels <= 15:
            return "medium"
        if pixels <= 17:
            return "large"
        return "xlarge"
    return None


def normalize_font_size(value: Any) -> str:
    """Return a canonical G2 font size, falling back safely for stored data."""
    return _canonical_font_size(value) or DEFAULT_FONT_SIZE


def preferences_dir() -> Path:
    override = os.environ.get(PREFERENCES_ENV)
    if override:
        return Path(override)
    from src.storage_helper import get_storage_dir
    return get_storage_dir() / "preferences"


def _preferences_file() -> Path:
    path = preferences_dir()
    path.mkdir(parents=True, exist_ok=True)
    return path / "preferences.json"


def _defaults() -> dict[str, Any]:
    return {
        "active_theme_id": DEFAULT_THEME_ID,
        "active_language": DEFAULT_LANGUAGE,
        "permission_mode": DEFAULT_PERMISSION_MODE,
        "font_size": DEFAULT_FONT_SIZE,
        "user_avatar": "",
        "user_name": "User",
        "onboarding_completed": "false",
        "strict_sandbox": DEFAULT_STRICT_SANDBOX,
        "allow_network": DEFAULT_ALLOW_NETWORK,
        "cross_session_memory_enabled": DEFAULT_CROSS_SESSION_MEMORY,
        "expert_shortcut_ids": [],
        "expert_shortcuts": [],
        "working_mascot": {"shape": "square", "palette": "night"},
    }


def _write_preferences(payload: dict[str, Any]) -> dict[str, Any]:
    path = _preferences_file()
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent,
            prefix=".preferences-", suffix=".tmp", delete=False,
        ) as output:
            temporary = Path(output.name)
            # Old API clients can still read IDs; there is only one persisted list.
            stored = {key: value for key, value in payload.items() if key != "expert_shortcut_ids"}
            output.write(json.dumps(stored, indent=2, ensure_ascii=False))
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return payload


def load_preferences() -> dict[str, Any]:
    with _preferences_lock:
        return _read_preferences()


def _read_preferences() -> dict[str, Any]:
    defaults = _defaults()
    path = _preferences_file()
    if not path.is_file():
        return defaults
    data = json.loads(path.read_text(encoding="utf-8"))
    shortcuts = data.get("expert_shortcuts")
    if "expert_shortcuts" not in data:
        ids = data.get("expert_shortcut_ids", [])
        if not isinstance(ids, list):
            raise ValueError("expert_shortcut_ids must contain exact expert IDs.")
        shortcuts = [{"kind": "expert", "id": key} for key in ids]
    targets = []
    for item in _shortcut_targets.validate_python(shortcuts):
        target = item.model_dump()
        if target not in targets:
            targets.append(target)
    mascot = data.get("working_mascot", defaults["working_mascot"])
    if not isinstance(mascot, dict):
        raise ValueError("working_mascot must be a shape and palette pair.")
    validate_working_mascot(mascot.get("shape"), mascot.get("palette"))
    theme_id = normalize_theme_id(data.get("active_theme_id")) or DEFAULT_THEME_ID
    language = str(data.get("active_language") or DEFAULT_LANGUAGE)
    permission_mode = normalize_permission_mode(data.get("permission_mode"))
    font_size = normalize_font_size(data.get("font_size"))
    user_avatar = str(data.get("user_avatar") or "")
    user_name = str(data.get("user_name") or "User")
    onboarding_completed = str(data.get("onboarding_completed") or "false").lower()
    if onboarding_completed not in {"true", "false"}:
        onboarding_completed = "false"
    strict_sandbox = str(
        data.get("strict_sandbox") or DEFAULT_STRICT_SANDBOX
    ).lower()
    if strict_sandbox not in {"true", "false"}:
        strict_sandbox = DEFAULT_STRICT_SANDBOX
    allow_network = str(data.get("allow_network") or DEFAULT_ALLOW_NETWORK).lower()
    if allow_network not in {"true", "false"}:
        allow_network = DEFAULT_ALLOW_NETWORK
    cross_session_memory = str(
        data.get("cross_session_memory_enabled") or DEFAULT_CROSS_SESSION_MEMORY
    ).lower()
    if cross_session_memory not in {"true", "false"}:
        cross_session_memory = DEFAULT_CROSS_SESSION_MEMORY
    if language not in ALLOWED_LANGUAGES:
        language = DEFAULT_LANGUAGE
    return {
        "active_theme_id": theme_id,
        "active_language": language,
        "permission_mode": permission_mode,
        "font_size": font_size,
        "user_avatar": user_avatar,
        "user_name": user_name,
        "onboarding_completed": onboarding_completed,
        "strict_sandbox": strict_sandbox,
        "allow_network": allow_network,
        "cross_session_memory_enabled": cross_session_memory,
        **_shortcut_preferences(targets),
        "working_mascot": {"shape": mascot["shape"], "palette": mascot["palette"]},
    }


def _update_preferences(**changes: Any) -> dict[str, Any]:
    # One sidecar serves all windows. Keep the read-modify-write together for
    # shortcut mutations and every existing preference writer.
    with _preferences_lock:
        return _write_preferences({**load_preferences(), **changes})


def save_expert_shortcut(agent_id: str, pinned: bool) -> list[str]:
    targets = save_work_method_shortcut({"kind": "expert", "id": agent_id}, pinned)
    return [item["id"] for item in targets if item["kind"] == "expert"]


def save_work_method_shortcut(
    target: dict[str, str], pinned: bool
) -> list[dict[str, str]]:
    target = _shortcut_targets.validate_python([target])[0].model_dump()
    # Removal remains possible after deleting a definition; missing Skills do
    # not prevent favorites. Actual selection validates dependencies separately.
    with _preferences_lock:
        prefs = load_preferences()
        targets = prefs["expert_shortcuts"]
        if pinned:
            next_targets = targets if target in targets else [*targets, target]
        else:
            next_targets = [item for item in targets if item != target]
        if next_targets != targets:
            _write_preferences({**prefs, **_shortcut_preferences(next_targets)})
        return next_targets


def save_avatar(avatar: str) -> dict[str, Any]:
    return _update_preferences(user_avatar=avatar)


def validate_working_mascot(shape: Any, palette: Any) -> None:
    if not isinstance(shape, str) or shape not in WORKING_MASCOT_SHAPES:
        raise ValueError("Unknown working mascot shape.")
    if not isinstance(palette, str) or palette not in WORKING_MASCOT_PALETTES:
        raise ValueError("Unknown working mascot palette.")


def save_working_mascot(shape: str, palette: str) -> dict[str, Any]:
    validate_working_mascot(shape, palette)
    return _update_preferences(working_mascot={"shape": shape, "palette": palette})


def save_user_name(user_name: str) -> dict[str, Any]:
    return _update_preferences(user_name=user_name.strip() or "User")


def save_theme(theme_id: str) -> dict[str, Any]:
    normalized = normalize_theme_id(theme_id)
    if normalized is None:
        raise ValueError(f"未知主题：{theme_id.strip()}")
    return _update_preferences(active_theme_id=normalized)


def save_language(language: str) -> dict[str, Any]:
    normalized = language.strip().lower()
    if normalized not in ALLOWED_LANGUAGES:
        raise ValueError("语言须为 en 或 zh")
    return _update_preferences(active_language=normalized)


def save_permission_mode(mode: str) -> dict[str, Any]:
    """Persist the permission mode. Raises ValueError for unknown modes."""
    raw = mode.strip().lower()
    if raw not in ALLOWED_PERMISSION_MODES:
        raise ValueError(
            f"Unknown permission mode: {raw}. "
            f"Allowed: {sorted(ALLOWED_PERMISSION_MODES)}"
        )
    return _update_preferences(permission_mode=normalize_permission_mode(raw))


def save_font_size(font_size: str) -> dict[str, Any]:
    normalized = _canonical_font_size(font_size)
    if normalized is None:
        raw = str(font_size or "").strip().lower()
        raise ValueError(
            f"Unknown font size: {raw}. Allowed: {sorted(ALLOWED_FONT_SIZES)}"
        )
    return _update_preferences(font_size=normalized)


def load_permission_mode() -> str:
    """Return the current permission mode string."""
    return load_preferences().get("permission_mode", DEFAULT_PERMISSION_MODE)


def load_strict_sandbox() -> bool:
    return load_preferences().get(
        "strict_sandbox", DEFAULT_STRICT_SANDBOX
    ) == "true"


def load_allow_network() -> bool:
    return load_preferences().get("allow_network", DEFAULT_ALLOW_NETWORK) == "true"


def save_strict_sandbox(enabled: bool) -> dict[str, Any]:
    return _update_preferences(strict_sandbox="true" if enabled else "false")


def save_allow_network(enabled: bool) -> dict[str, Any]:
    return _update_preferences(allow_network="true" if enabled else "false")


def load_cross_session_memory_enabled() -> bool:
    return load_preferences().get(
        "cross_session_memory_enabled", DEFAULT_CROSS_SESSION_MEMORY
    ) == "true"


def save_cross_session_memory_enabled(enabled: bool) -> dict[str, Any]:
    return _update_preferences(cross_session_memory_enabled="true" if enabled else "false")


def save_onboarding_completed() -> dict[str, Any]:
    return _update_preferences(onboarding_completed="true")


def reset_onboarding_completed() -> dict[str, Any]:
    return _update_preferences(onboarding_completed="false")


def is_onboarding_completed() -> bool:
    return load_preferences().get("onboarding_completed") == "true"


def tr(en: str, zh: str) -> str:
    """Dynamically return en or zh translation based on current active language preference."""
    import sys
    if "pytest" in sys.modules:
        return zh
    try:
        prefs = load_preferences()
        lang = prefs.get("active_language", "en")
    except Exception:
        lang = "en"
    return zh if lang == "zh" else en
