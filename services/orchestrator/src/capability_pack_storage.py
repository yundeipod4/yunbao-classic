"""Existing capability-pack registry shared by lifecycle and Skill consumers."""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path
from typing import Any

from src.storage_helper import get_storage_dir

_PACK_ID = re.compile(r"^pack_[a-f0-9]{8}$")
_registry_lock = threading.RLock()


def _packs_root() -> Path:
    root = get_storage_dir() / "capability_packs"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _registry_path() -> Path:
    return _packs_root() / "registry.json"


def _load_registry() -> list[dict[str, Any]]:
    path = _registry_path()
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return []
    records = data.get("packs") if isinstance(data, dict) else data
    return [dict(item) for item in records or [] if isinstance(item, dict)]


def _save_registry(records: list[dict[str, Any]]) -> None:
    path = _registry_path()
    temporary = path.with_suffix(".json.tmp")
    temporary.write_text(
        json.dumps({"version": 1, "packs": records}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    temporary.replace(path)


def _validated_pack_id(pack_id: str) -> str:
    normalized = str(pack_id or "").strip()
    if not _PACK_ID.fullmatch(normalized):
        raise ValueError(f"Invalid capability pack id: {pack_id!r}")
    return normalized


def _pack_install_dir(pack_id: str) -> Path:
    return (_packs_root() / _validated_pack_id(pack_id)).resolve()


def list_installed_packs() -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for item in _load_registry():
        try:
            pack_id = _validated_pack_id(str(item.get("id") or ""))
        except ValueError:
            continue
        install_dir = _pack_install_dir(pack_id)
        records.append({**item, "id": pack_id, "path": str(install_dir)})
    return records


def installed_pack_skill_scopes() -> dict[str, dict[str, dict[str, str]]]:
    """Native selections remain exact across normal capability-library scans."""
    return {
        record["skills_mount"]: {
            item["directory"]: item for item in record["bundle_skills"]
        }
        for record in list_installed_packs()
        if record.get("bundle_skills")
    }
