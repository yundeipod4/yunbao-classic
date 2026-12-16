"""Explicit user preferences shared across Chat sessions.

This is the Clutch D16 store adapted for Yunbao's memory model.  It does not
replace ``user-memory.md`` (the revised long-term profile), project memory, or
per-run task state; it only records preferences the user explicitly asks the
agent to remember.
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

from src.platform_lock import file_lock

_MAX_ENTRY_CHARS = 400


def _memory_file() -> Path:
    from src.storage_helper import get_storage_dir

    path = get_storage_dir() / "cross_session_memory.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def _load_raw() -> dict[str, Any]:
    path = _memory_file()
    if not path.is_file():
        return {"entries": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {"entries": []}
    if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
        return {"entries": []}
    return {"entries": list(data["entries"])}


def _save_raw(data: dict[str, Any]) -> None:
    path = _memory_file()
    temporary = path.with_suffix(".json.tmp")
    temporary.write_text(
        json.dumps(data, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)


def _dedup_key(text: str) -> str:
    return " ".join(text.casefold().split())


def list_entries() -> list[dict[str, Any]]:
    return list(_load_raw().get("entries") or [])


def add_entry(
    text: str,
    *,
    source_run_id: str | None = None,
) -> dict[str, Any]:
    trimmed = str(text or "").strip()
    if not trimmed:
        raise ValueError("memory text is required")
    if len(trimmed) > _MAX_ENTRY_CHARS:
        trimmed = trimmed[: _MAX_ENTRY_CHARS - 1] + "…"

    path = _memory_file()
    path.touch(exist_ok=True)
    with path.open("r+", encoding="utf-8") as handle:
        with file_lock(handle):
            handle.seek(0)
            raw = handle.read().strip()
            try:
                data = json.loads(raw) if raw else {"entries": []}
            except json.JSONDecodeError:
                data = {"entries": []}
            entries = list(data.get("entries") or [])
            wanted = _dedup_key(trimmed)
            for item in entries:
                if _dedup_key(str(item.get("text") or "")) == wanted:
                    return {**item, "deduplicated": True}

            entry = {
                "id": f"mem_{time.time_ns()}",
                "text": trimmed,
                "created_at": time.time(),
                "source_run_id": source_run_id or "",
            }
            entries.append(entry)
            data = {"entries": entries}
            handle.seek(0)
            handle.truncate()
            handle.write(json.dumps(data, indent=2, ensure_ascii=False))
            handle.write("\n")
    return {**entry, "deduplicated": False}


def clear_all() -> int:
    entries = list_entries()
    _save_raw({"entries": []})
    return len(entries)


def format_memory_prompt_block() -> str:
    from src.preferences_storage import load_cross_session_memory_enabled

    if not load_cross_session_memory_enabled():
        return ""
    lines = [
        str(item.get("text") or "").strip()
        for item in list_entries()
        if str(item.get("text") or "").strip()
    ]
    if not lines:
        return ""
    body = "\n".join(f"- {line}" for line in lines[-16:])
    return (
        "# Explicit cross-session preferences\n"
        "The user explicitly asked Yunbao to remember these preferences:\n"
        f"{body}\n"
        "Apply them when relevant. If entries conflict, the newest explicit "
        "preference wins; ask before overriding an unclear preference."
    )
