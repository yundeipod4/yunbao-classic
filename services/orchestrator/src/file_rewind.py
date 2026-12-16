"""Run-owned shadow snapshots before Agent file writes (Clutch D23)."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

from src.platform_lock import file_lock
from src.workspace import WorkspaceError, require_workspace, resolve_allowed_path, to_workspace_relative

_MAX_SNAPSHOTS = 64


def _rewind_dir(root: Path, run_id: str) -> Path:
    path = root / ".clutch" / "rewind" / run_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def _index_path(root: Path, run_id: str) -> Path:
    return _rewind_dir(root, run_id) / "snapshots.json"


def _parse_index(raw: str) -> list[dict[str, Any]]:
    if not raw.strip():
        return []
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return []
    if isinstance(data, list):
        return [dict(item) for item in data if isinstance(item, dict)]
    entries = data.get("entries") if isinstance(data, dict) else None
    return [dict(item) for item in entries or [] if isinstance(item, dict)]


def _load_index(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    try:
        return _parse_index(path.read_text(encoding="utf-8"))
    except OSError:
        return []


def snapshot_before_write(run_id: str, rel_path: str) -> None:
    """Record exact pre-write text; a missing file records ``exists=false``."""
    if not run_id or not rel_path.strip():
        return
    try:
        root = require_workspace().resolve()
        target = resolve_allowed_path(rel_path, workspace_path=str(root))
        relative = to_workspace_relative(str(target), workspace_path=str(root)) or rel_path.strip()
    except WorkspaceError:
        return
    entry: dict[str, Any] = {
        "path": relative,
        "timestamp": time.time(),
        "exists": target.is_file(),
        "content": target.read_text(encoding="utf-8", errors="replace") if target.is_file() else "",
    }
    index_path = _index_path(root, run_id)
    with index_path.open("a+", encoding="utf-8") as handle:
        with file_lock(handle):
            handle.seek(0)
            entries = _parse_index(handle.read())
            entries.append(entry)
            handle.seek(0)
            handle.truncate()
            handle.write(
                json.dumps(
                    {"entries": entries[-_MAX_SNAPSHOTS:]},
                    ensure_ascii=False,
                )
            )
            handle.write("\n")


def snapshot_paths_before_write(run_id: str, paths: list[str]) -> None:
    seen: set[str] = set()
    for raw in paths:
        relative = str(raw).strip()
        if relative and relative not in seen:
            seen.add(relative)
            snapshot_before_write(run_id, relative)


def rewind_last_writes(run_id: str, count: int = 1) -> list[dict[str, Any]]:
    if count <= 0:
        return []
    try:
        root = require_workspace().resolve()
    except WorkspaceError as exc:
        raise ValueError(str(exc)) from exc
    index_path = _index_path(root, run_id)
    if not index_path.is_file():
        return []
    with index_path.open("r+", encoding="utf-8") as handle:
        with file_lock(handle):
            handle.seek(0)
            entries = _parse_index(handle.read())
            if not entries:
                return []
            batch = entries[-count:]
            remaining = entries[:-count]
            restored: list[dict[str, Any]] = []
            for entry in reversed(batch):
                relative = str(entry.get("path") or "").strip()
                if not relative:
                    continue
                target = resolve_allowed_path(relative, workspace_path=str(root))
                if bool(entry.get("exists")):
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(str(entry.get("content") or ""), encoding="utf-8")
                elif target.is_file():
                    target.unlink()
                restored.append({"path": relative, "restored": True})
            handle.seek(0)
            handle.truncate()
            if remaining:
                handle.write(json.dumps({"entries": remaining}, ensure_ascii=False))
                handle.write("\n")
    return restored


def snapshot_count(run_id: str) -> int:
    try:
        root = require_workspace().resolve()
    except WorkspaceError:
        return 0
    return len(_load_index(_index_path(root, run_id)))
