"""Persisted scheduled reminders and optional headless Agent turns."""

from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Callable

from src.preferences_storage import tr
from src.storage_helper import get_storage_dir

logger = logging.getLogger(__name__)

_lock = threading.RLock()
_tasks: dict[str, dict[str, Any]] = {}
_in_flight: set[str] = set()
_events: list[dict[str, Any]] = []
_loaded = False
_notifier: Callable[[dict[str, Any]], None] | None = None
_MAX_EVENTS = 100


def _storage_path() -> Path:
    return get_storage_dir() / "scheduled_tasks.json"


def _iso_now() -> str:
    return datetime.now(UTC).isoformat()


def _persist() -> None:
    path = _storage_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "version": 2,
        "tasks": list(_tasks.values()),
        "events": _events[-_MAX_EVENTS:],
    }
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    temporary.replace(path)


class ScheduledStorageError(RuntimeError):
    """The store exists but cannot be safely loaded for reading or mutation."""


def _ensure_loaded() -> None:
    global _loaded
    with _lock:
        if _loaded:
            return
        path = _storage_path()
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, list):  # Original schedules had no event collection.
                rows, events = raw, []
            elif isinstance(raw, dict) and isinstance(raw.get("tasks"), list):
                rows, events = raw["tasks"], raw.get("events", [])
            else:
                raise ValueError("invalid task collection")
            if not isinstance(events, list) or any(not isinstance(event, dict) for event in events):
                raise ValueError("invalid event collection")
            tasks = {}
            for row in rows:
                if not isinstance(row, dict) or not row.get("id"):
                    raise ValueError("invalid scheduled task")
                task = dict(row)
                task_id = str(task["id"])
                if task_id in tasks:
                    raise ValueError("duplicate scheduled task ID")
                # The claim already advanced the occurrence. Never rerun it on reopen.
                if task.get("last_status") in {"running", "notifying"}:
                    task["last_status"] = "interrupted"
                tasks[task_id] = task
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as exc:
            raise ScheduledStorageError(tr(
                "Unable to read saved schedules. Repair or restore the original file and retry.",
                "计划任务数据无法读取，请修复或恢复原文件后重试。",
            )) from exc
        else:
            _tasks.update(tasks)
            _events.extend(events)
        _loaded = True


def reset_scheduled_tasks_for_tests() -> None:
    global _loaded, _notifier
    with _lock:
        _tasks.clear()
        _in_flight.clear()
        _events.clear()
        _loaded = False
        _notifier = None


def set_scheduled_task_notifier(
    notifier: Callable[[dict[str, Any]], None] | None,
) -> None:
    global _notifier
    _notifier = notifier


def _task_view(task: dict[str, Any]) -> dict[str, Any]:
    return {**task, "in_flight": task["id"] in _in_flight}


def _save_schedule(task_id: str, task: dict[str, Any] | None) -> None:
    """Commit a schedule change while its caller holds _lock."""
    previous = _tasks.get(task_id)
    if task is None:
        del _tasks[task_id]
    else:
        _tasks[task_id] = task
    try:
        _persist()
    except OSError:
        if previous is None:
            del _tasks[task_id]
        else:
            _tasks[task_id] = previous
        raise


def list_scheduled_tasks() -> list[dict[str, Any]]:
    _ensure_loaded()
    with _lock:
        return [
            _task_view(item)
            for item in sorted(
                _tasks.values(), key=lambda row: str(row.get("created_at") or "")
            )
        ]


def list_scheduled_task_events() -> list[dict[str, Any]]:
    _ensure_loaded()
    with _lock:
        return [dict(item) for item in _events]


def get_scheduled_task(task_id: str) -> dict[str, Any] | None:
    _ensure_loaded()
    with _lock:
        item = _tasks.get(task_id)
        return _task_view(item) if item else None


def create_scheduled_task(
    *,
    title: str,
    prompt: str,
    interval_sec: int,
    enabled: bool = False,
    confirmed: bool = False,
    run_agent_turn: bool = False,
    agent_id: str = "",
    workspace_path: str = "",
) -> dict[str, Any]:
    _ensure_loaded()
    if interval_sec < 30:
        raise ValueError(tr("Interval must be at least 30 seconds.", "间隔至少 30 秒。"))
    if enabled and not confirmed:
        raise ValueError(
            tr(
                "Enabling a scheduled task requires explicit confirmation.",
                "启用计划任务需要明确确认。",
            )
        )
    normalized_prompt = prompt.strip()
    if not normalized_prompt:
        raise ValueError(tr("Prompt is required.", "任务内容不能为空。"))
    task_id = f"sched_{uuid.uuid4().hex[:10]}"
    task = {
        "id": task_id,
        "title": title.strip() or tr("Scheduled task", "计划任务"),
        "prompt": normalized_prompt,
        "interval_sec": int(interval_sec),
        "enabled": bool(enabled),
        "run_agent_turn": bool(run_agent_turn),
        "agent_id": agent_id.strip(),
        "workspace_path": workspace_path.strip(),
        "created_at": _iso_now(),
        "last_fired_at": None,
        "next_fire_at": time.time() + interval_sec if enabled else None,
        "last_status": "waiting" if enabled else "off",
        "last_output": "",
        "last_run_id": "",
        "last_error": "",
    }
    with _lock:
        _save_schedule(task_id, task)
    return dict(task)


def delete_scheduled_task(task_id: str) -> bool:
    _ensure_loaded()
    with _lock:
        if task_id not in _tasks:
            return False
        _save_schedule(task_id, None)
        return True


def set_scheduled_task_enabled(
    task_id: str,
    *,
    enabled: bool,
    confirmed: bool = False,
) -> dict[str, Any] | None:
    _ensure_loaded()
    if enabled and not confirmed:
        raise ValueError("confirm=true required")
    with _lock:
        current = _tasks.get(task_id)
        if current is None:
            return None
        task = dict(current)
        task["enabled"] = enabled
        task["next_fire_at"] = (
            time.time() + int(task.get("interval_sec") or 60) if enabled else None
        )
        task["last_status"] = "waiting" if enabled else "off"
        _save_schedule(task_id, task)
        return _task_view(task)


def _run_due_task(task: dict[str, Any]) -> dict[str, Any]:
    status = "notified"
    output = ""
    run_id = ""
    error = ""
    error_code = ""
    if task.get("run_agent_turn"):
        try:
            from src.headless_agent import run_headless_agent_sync

            result = run_headless_agent_sync(
                prompt=str(task.get("prompt") or ""),
                workspace_path=str(task.get("workspace_path") or ""),
                agent_id=str(task.get("agent_id") or ""),
            )
            status = {0: "completed", 3: "awaiting_human"}.get(result.exit_code, "failed")
            output = result.output[:4000]
            run_id = result.run_id
            if result.error:
                error = result.error["message"][:1000]
                error_code = result.error["code"]
        except Exception as exc:
            logger.exception("scheduled Agent turn failed task_id=%s", task.get("id"))
            status = "failed"
            error = str(exc)[:1000]
            error_code = "run_failed"

    return {
        "id": f"sched_evt_{uuid.uuid4().hex[:10]}",
        "task_id": str(task.get("id") or ""),
        "title": str(task.get("title") or ""),
        "prompt": str(task.get("prompt") or ""),
        "status": status,
        "output": output,
        "run_id": run_id,
        "error": error,
        "error_code": error_code,
        "timestamp": _iso_now(),
        "acknowledged": False,
    }


def tick_scheduled_tasks() -> list[dict[str, Any]]:
    _ensure_loaded()
    now = time.time()
    with _lock:
        task_ids = tuple(_tasks)

    fired: list[dict[str, Any]] = []
    for task_id in task_ids:
        with _lock:
            current = _tasks.get(task_id)
            if current is None or not current.get("enabled") or task_id in _in_flight:
                continue
            next_at = current.get("next_fire_at")
            if next_at is None or float(next_at) > now:
                continue
            task = {
                **current,
                "next_fire_at": time.time() + int(current.get("interval_sec") or 60),
                "last_status": "running" if current.get("run_agent_turn") else "notifying",
            }
            _save_schedule(task_id, task)
            _in_flight.add(task_id)
        try:
            event = _run_due_task(task)
            result = {
                "last_fired_at": event["timestamp"],
                "last_status": event["status"],
                "last_output": event["output"],
                "last_run_id": event["run_id"],
                "last_error": event["error"],
                "last_error_code": event["error_code"],
            }
            with _lock:
                current = _tasks.get(task_id)
                if current is not None:
                    updated = {**current, **result}
                    if current is not task:
                        # Enable or disable wrote a newer scheduling state.
                        updated["last_status"] = current["last_status"]
                    _tasks[task_id] = updated
                # Even a deleted schedule retains the receipt for the run
                # that had already started.
                _events.append(event)
                del _events[:-_MAX_EVENTS]
                _persist()
        finally:
            with _lock:
                _in_flight.discard(task_id)
        if _notifier is not None:
            try:
                _notifier(dict(event))
            except Exception:
                logger.exception("scheduled task notifier failed")
        fired.append({**task, **result})
    return fired
