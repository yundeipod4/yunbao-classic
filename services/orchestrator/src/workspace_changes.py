"""Canonical filters for file-change evidence shown in the conversation."""

from __future__ import annotations

from pathlib import Path, PurePath
from typing import Iterable


def is_transient_document_lock(path: str) -> bool:
    """Return true for Office/LibreOffice lock artifacts, not real outputs."""
    name = PurePath(str(path)).name
    lowered = name.lower()
    return (
        name.startswith("~$")
        or name.startswith(".~")
        or (lowered.startswith(".~lock.") and lowered.endswith("#"))
    )


def document_lock_target_path(path: str) -> str | None:
    """Infer the real document name represented by an Office lock artifact."""
    raw = str(path).strip()
    name = PurePath(raw).name
    lowered = name.lower()
    target_name = ""
    if lowered.startswith(".~lock.") and lowered.endswith("#"):
        target_name = name[len(".~lock.") : -1]
    elif name.startswith(".~") or name.startswith("~$"):
        target_name = name[2:]
    if not target_name:
        return None
    parent = str(PurePath(raw).parent)
    return target_name if parent in {"", "."} else str(PurePath(parent) / target_name)


def _existing_document_lock_target(path: str, workspace_path: str) -> str | None:
    inferred = document_lock_target_path(path)
    if not inferred:
        return None
    try:
        root = Path(workspace_path).expanduser().resolve()
        target = (root / inferred).resolve()
        target.relative_to(root)
    except (OSError, ValueError):
        return None
    if target.is_file():
        return str(target.relative_to(root)).replace("\\", "/")
    try:
        matches = [
            entry
            for entry in target.parent.iterdir()
            if entry.is_file()
            and not is_transient_document_lock(entry.name)
            and entry.name.endswith(target.name)
        ]
    except OSError:
        return None
    if len(matches) != 1:
        return None
    return str(matches[0].resolve().relative_to(root)).replace("\\", "/")


def filter_workspace_change_paths(
    paths: Iterable[object],
    *,
    workspace_path: str | None = None,
) -> list[str]:
    filtered: list[str] = []
    for raw in paths:
        path = str(raw).strip()
        if not path:
            continue
        if is_transient_document_lock(path):
            if workspace_path:
                path = _existing_document_lock_target(path, workspace_path) or ""
            else:
                path = ""
        if not path:
            continue
        if path in filtered:
            continue
        filtered.append(path)
    return filtered
