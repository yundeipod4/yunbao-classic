"""Shared session paths and index reads, independent of execution/state owners."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from src.platform_lock import file_lock


_HISTORY_ENV = "CLUTCH_RUN_HISTORY_DIR"


def sessions_data_dir() -> Path:
    """Return the shared root for history, state and approval persistence."""
    override = os.environ.get(_HISTORY_ENV)
    if override:
        return Path(override)

    from src.storage_helper import get_storage_dir

    return get_storage_dir() / "sessions"


def load_session_records() -> list[dict[str, Any]]:
    """Read the original index only; keep its existing corrupt-file recovery."""
    path = sessions_data_dir() / "history.json"
    if not path.is_file():
        return []
    with path.open("r", encoding="utf-8") as handle:
        with file_lock(handle, exclusive=False):
            raw = handle.read().strip()
    if not raw:
        return []
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        try:
            path.replace(path.with_name(f"{path.name}.corrupt-{int(time.time())}"))
        except OSError:
            pass
        return []


def get_session_record(run_id: str) -> dict[str, Any] | None:
    return next((row for row in load_session_records() if row.get("run_id") == run_id), None)


def require_clutch_session(run_id: str) -> None:
    """Do not create legacy state for an index entry owned by another Runtime."""
    record = get_session_record(run_id)
    if record is not None and "runtime_ref" in record:
        raise HTTPException(status_code=409, detail={
            "code": "RUN_RUNTIME_MISMATCH",
            "message": "此任务须通过已保存的 Runtime 来源读取或执行，未改用 Clutch。",
        })
