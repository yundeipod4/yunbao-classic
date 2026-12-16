"""Skills registry persistence (P2-01)."""

from __future__ import annotations

import json
import os
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path
from threading import RLock
from contextlib import contextmanager
from typing import Any

SKILLS_ENV = "CLUTCH_SKILLS_DIR"
BUILTIN_SKILLS_ROOT = Path(__file__).parent / "builtin_skills"
BUILTIN_SKILL_NAMES = ("ctyun-research",)
_BUILTIN_METADATA = {
    "ctyun-research": {
        "label": "科研计算",
        "desc": "科研计算方法：开发机、训练作业、科研文件、镜像和资源池的选型、查询、操作与验证。显式选用后按任务范围执行，咨询不自动访问账号或安装环境。",
    },
}


def _with_builtin_skills(skills: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Project shipped methods into the original registry with portable identities."""
    reserved = {f"yunbao-builtin/{name}" for name in BUILTIN_SKILL_NAMES}
    previous = {item["key"]: item for item in skills if item.get("key") in reserved}
    result = [item for item in skills if item.get("key") not in reserved]
    for name in BUILTIN_SKILL_NAMES:
        key = f"yunbao-builtin/{name}"
        result.append({
            "key": key, **_BUILTIN_METADATA[name],
            "source": str(BUILTIN_SKILLS_ROOT.resolve()), "relativePath": name,
            "isActiveGlobally": bool(previous.get(key, {}).get("isActiveGlobally")),
        })
    return result


_write_lock = RLock()


@contextmanager
def registry_transaction():
    """Keep a registry read/modify/save in the existing storage lock."""
    with _write_lock:
        yield


def commit_skill_scan(mounts: list[str], scanned: list[dict[str, Any]]) -> dict[str, Any]:
    with _write_lock:
        current = load_registry()
        if current["mounted_directories"] != mounts:
            # An unmount/workspace switch owns the newer catalog. Do not
            # restore its removed roots from a completed background scan.
            return current
        by_key = {item["key"]: item for item in current["skills"]}
        merged = []
        for item in scanned:
            previous = by_key.get(item["key"])
            if previous and "isActiveGlobally" in previous:
                item = {**item, "isActiveGlobally": previous["isActiveGlobally"]}
            merged.append(item)
        return save_registry(skills=merged)


def skills_dir() -> Path:
    override = os.environ.get(SKILLS_ENV)
    if override:
        return Path(override)
    from src.storage_helper import get_storage_dir
    return get_storage_dir() / "skills"


def _registry_file() -> Path:
    path = skills_dir()
    path.mkdir(parents=True, exist_ok=True)
    return path / "registry.json"


def load_registry() -> dict[str, Any]:
    path = _registry_file()
    if not path.is_file():
        return {
            "mounted_directories": [],
            "skills": _with_builtin_skills([]),
            "auto_workspace_mounts": [],
        }
    data = json.loads(path.read_text(encoding="utf-8"))
    return {
        "mounted_directories": list(data.get("mounted_directories") or []),
        "skills": _with_builtin_skills(list(data.get("skills") or [])),
        "auto_workspace_mounts": list(data.get("auto_workspace_mounts") or []),
    }


def _resolve_mount(raw: str) -> str:
    return str(Path(raw).expanduser().resolve())


def discover_user_skill_directories() -> list[str]:
    """Discover supported user-global skill roots."""
    from src.skills_scanner import directory_has_skills

    home = Path.home()
    candidates = [
        home / ".cursor" / "skills-cursor",
        home / ".cursor" / "skills",
        home / ".claude" / "skills",
        home / ".agents" / "skills",
        home / ".grok" / "skills",
        home / ".codex" / "skills",
        home / ".config" / "opencode" / "skills",
        home / ".copilot" / "skills",
    ]
    discovered: list[str] = []
    seen: set[str] = set()
    for candidate in candidates:
        if not directory_has_skills(candidate):
            continue
        resolved = str(candidate.resolve())
        if resolved not in seen:
            seen.add(resolved)
            discovered.append(resolved)
    return discovered


def discover_workspace_skill_directories(
    workspace_path: str | None,
) -> list[str]:
    """Discover project-local skill roots without leaving the bound workspace."""
    from src.skills_scanner import directory_has_skills

    if not workspace_path:
        return []
    workspace = Path(workspace_path).expanduser().resolve()
    candidates = [
        workspace / "skills",
        workspace / ".cursor" / "skills",
        workspace / ".claude" / "skills",
        workspace / ".agents" / "skills",
        workspace / ".grok" / "skills",
        workspace / ".opencode" / "skills",
        workspace / ".codex" / "skills",
        workspace / ".github" / "skills",
    ]
    discovered: list[str] = []
    seen: set[str] = set()
    for candidate in candidates:
        if not directory_has_skills(candidate):
            continue
        resolved = str(candidate.resolve())
        if resolved not in seen:
            seen.add(resolved)
            discovered.append(resolved)
    return discovered


def discover_default_skill_directories(*, workspace_path: str | None = None) -> list[str]:
    """Return deduplicated user-global and project-local skill roots."""
    discovered: list[str] = []
    seen: set[str] = set()
    for resolved in (
        *discover_user_skill_directories(),
        *discover_workspace_skill_directories(workspace_path),
    ):
        if resolved not in seen:
            seen.add(resolved)
            discovered.append(resolved)
    return discovered


def sync_workspace_skill_mounts(
    *, workspace_path: str | None = None, is_current: Callable[[], bool] | None = None
) -> dict[str, Any]:
    """Rotate only automatic project mounts; preserve user-mounted roots."""
    defaults = discover_default_skill_directories(workspace_path=workspace_path)
    with _write_lock:
        if is_current is not None and not is_current():
            return {"added": [], "removed": [], "auto_workspace_mounts": load_registry()["auto_workspace_mounts"]}
        return _sync_workspace_skill_mounts(defaults, workspace_path)


def _sync_workspace_skill_mounts(defaults: list[str], workspace_path: str | None) -> dict[str, Any]:
    data = load_registry()
    mounted = [_resolve_mount(item) for item in data["mounted_directories"]]
    mounted_set = set(mounted)
    previous_auto = {
        _resolve_mount(item) for item in data.get("auto_workspace_mounts") or []
    }
    added: list[str] = []

    workspace_root = (
        Path(workspace_path).expanduser().resolve() if workspace_path else None
    )
    next_auto: list[str] = []
    global_defaults: list[str] = []
    for candidate in defaults:
        candidate_path = Path(candidate).expanduser().resolve()
        is_project = False
        if workspace_root is not None:
            try:
                candidate_path.relative_to(workspace_root)
                is_project = True
            except ValueError:
                is_project = False
        (next_auto if is_project else global_defaults).append(str(candidate_path))

    for candidate in global_defaults:
        if candidate not in mounted_set:
            mounted.append(candidate)
            mounted_set.add(candidate)
            added.append(candidate)

    stale = previous_auto - set(next_auto)
    next_mounted = [item for item in mounted if item not in stale]
    removed = [item for item in stale if item in mounted_set]
    next_set = set(next_mounted)
    for candidate in next_auto:
        if candidate not in next_set:
            next_mounted.append(candidate)
            next_set.add(candidate)
            added.append(candidate)

    skills = [
        skill
        for skill in data["skills"]
        if _resolve_mount(str(skill.get("source") or "")) in next_set
    ]
    save_registry(
        mounted_directories=next_mounted,
        skills=skills,
        auto_workspace_mounts=next_auto,
    )
    return {
        "added": added,
        "removed": removed,
        "auto_workspace_mounts": next_auto,
    }


def ensure_default_skill_mounts(*, workspace_path: str | None = None, is_current: Callable[[], bool] | None = None) -> list[str]:
    return list(sync_workspace_skill_mounts(workspace_path=workspace_path, is_current=is_current)["added"])


def save_registry(
    *,
    mounted_directories: list[str] | None = None,
    skills: list[dict[str, Any]] | None = None,
    auto_workspace_mounts: list[str] | None = None,
) -> dict[str, Any]:
    # Catalog scans run on worker threads. Readers must see either complete
    # snapshot, and independent partial saves must not lose each other's fields.
    with _write_lock:
        current = load_registry()
        if mounted_directories is not None:
            current["mounted_directories"] = mounted_directories
        if skills is not None:
            reserved = {f"yunbao-builtin/{name}" for name in BUILTIN_SKILL_NAMES}
            supplied = {item.get("key") for item in skills}
            current["skills"] = _with_builtin_skills(skills + [
                item for item in current["skills"]
                if item.get("key") in reserved and item.get("key") not in supplied
            ])
        if auto_workspace_mounts is not None:
            current["auto_workspace_mounts"] = auto_workspace_mounts
        path = _registry_file()
        persisted = dict(current)
        # App updates may move bundled resources; do not persist their old paths.
        reserved = {f"yunbao-builtin/{name}" for name in BUILTIN_SKILL_NAMES}
        persisted["skills"] = [
            {"key": item["key"], "isActiveGlobally": item["isActiveGlobally"]}
            if item["key"] in reserved else item for item in current["skills"]
        ]
        temporary: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=path.parent,
                prefix=".registry-", suffix=".tmp", delete=False,
            ) as output:
                temporary = Path(output.name)
                output.write(json.dumps(persisted, indent=2, ensure_ascii=False))
            os.replace(temporary, path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        return current
