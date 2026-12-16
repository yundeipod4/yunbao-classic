"""Persist full ClutchState per run_id for session resume (conversation history)."""

from __future__ import annotations

import json
import re
import shutil
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from src.session_paths import sessions_data_dir
from src.shell_result import shell_command_failed
from src.state import ClutchState, initial_state, release_steer_inputs
from src.workspace_changes import filter_workspace_change_paths

_SAFE_RUN_ID = re.compile(r"^[a-zA-Z0-9_-]{1,128}$")


class RunStateReadError(ValueError):
    """An existing state cannot be read; it must never become a new empty run."""

    code = "run_state_unreadable"

    def __init__(self, path: Path, reason: str) -> None:
        super().__init__(
            f"会话状态{reason}，未清空或覆盖原文件：{path}。"
            "请检查文件权限，或从已有恢复备份核对后重试。"
        )


def _states_dir() -> Path:
    return sessions_data_dir() / "states"


def _state_path(run_id: str) -> Path:
    if not _SAFE_RUN_ID.match(run_id):
        raise ValueError(f"Invalid run_id: {run_id!r}")
    return _states_dir() / f"{run_id}.json"


# Optional ClutchState fields written by orchestrator patches (terminal orchestra, hybrid, etc.)
_PERSISTED_OPTIONAL_KEYS = frozenset(
    {
        "agent_todo_turn_ids",
        "selected_expert_id",
        "hybrid_executions",
        "shell_session_status",
        "shell_pool_blocker_run_ids",
        "shell_pool_blockers",
        "shell_pool_queue_position",
        "shell_pool_queue_depth",
        "refining_node_id",
        "refine_draft_output",
        "refine_agent_id",
        "pty_lanes",
        "dispatch_log",
        "dispatch_edges",
        "pending_handoff_drafts",
        "focused_lane_id",
        "pending_pty_inject",
        "workspace_id",
        "workspace_path",
        "conversation_scope",
        "worktree_isolation",
        # Pre-v1.3 state stored every shell invocation in bg_jobs. Keep those
        # records losslessly, but outside the live BackgroundJob projection.
        "legacy_shell_history",
        # 云宝定制（#73）：context 徽标数据随会话持久化——重启后不退灰占位
        "context_used",
        "context_window",
        "pending_model_requests",
    }
)

_BG_JOB_STATUSES = frozenset({"running", "done", "completed", "failed", "killed", "lost"})
_INTERRUPTED_JOB_NOTICE = "[云宝] 上次应用退出后后台命令已终止。"


def _runtime_bg_job(run_id: str, job_id: str) -> dict[str, Any] | None:
    """Return a process-owned job snapshot, if this process still owns it."""
    from src.bg_jobs import get_job

    live = get_job(run_id, job_id)
    return dict(live) if isinstance(live, dict) else None


def _normalize_persisted_bg_jobs(
    data: dict[str, Any], run_id: str
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Separate old shell history and reconcile process-bound running jobs.

    A BackgroundJob is only live while its subprocess exists in ``bg_jobs``'
    in-process registry. After an app restart a persisted ``running`` label is
    therefore an orphan, not evidence that the command is still executing.
    """
    legacy = [
        dict(item)
        for item in data.get("legacy_shell_history") or []
        if isinstance(item, dict)
    ]
    legacy_counts: dict[str, int] = {}
    for item in legacy:
        signature = json.dumps(item, ensure_ascii=False, sort_keys=True)
        legacy_counts[signature] = legacy_counts.get(signature, 0) + 1
    seen_legacy: dict[str, int] = {}
    jobs: list[dict[str, Any]] = []

    raw_jobs = data.get("bg_jobs")
    if not isinstance(raw_jobs, list):
        return jobs, legacy
    for raw in raw_jobs:
        if not isinstance(raw, dict):
            continue
        item = dict(raw)
        job_id = str(item.get("id") or item.get("job_id") or "").strip()
        command = str(item.get("command") or item.get("cmd") or "").strip()
        status = str(item.get("status") or "").strip().lower()
        if not job_id or not command or status not in _BG_JOB_STATUSES:
            signature = json.dumps(item, ensure_ascii=False, sort_keys=True)
            seen_legacy[signature] = seen_legacy.get(signature, 0) + 1
            if seen_legacy[signature] > legacy_counts.get(signature, 0):
                legacy.append(item)
            continue

        item["id"] = job_id
        item["command"] = command
        item["status"] = "done" if status == "completed" else status
        if status == "running":
            live = _runtime_bg_job(run_id, job_id)
            if live is not None:
                item.update(live)
            else:
                item.update(status="lost", exit_code=None)
        elif (
            status == "failed" and item.get("exit_code") == -1
            and not item.get("finished_at")
            and str(item.get("output") or "").splitlines()[-1:] == [_INTERRUPTED_JOB_NOTICE]
        ):
            # Older cold loads could persist this synthetic termination notice.
            item.update(status="lost", exit_code=None)
            item["output"] = str(item["output"]).rstrip().removesuffix(_INTERRUPTED_JOB_NOTICE).removesuffix("\n")
        elif (
            status == "failed" and item.get("exit_code") == 0
            and item.get("finished_at") is not None and not item.get("failure_diagnostic")
            and isinstance(item.get("output_offset"), int) and item["output_offset"] > 0
        ):
            # A previous cold read may already have checkpointed its false
            # failure. The owner records every zero-exit failure's diagnostic.
            item["status"] = "done"
        if (
            item["status"] == "done" and "output_offset" not in item
            and "failure_diagnostic" not in item
        ):
            # Only pre-diagnostic receipts need migration. Current output is a
            # window and may begin part-way through an otherwise harmless line.
            raw_exit_code = item.get("exit_code")
            exit_code = raw_exit_code if isinstance(raw_exit_code, int) else None
            if shell_command_failed(exit_code, str(item.get("output") or "")):
                item["status"] = "failed"
        jobs.append(item)
    return jobs, legacy


def _coerce_state(data: dict[str, Any], run_id: str) -> ClutchState:
    workflow_id = str(data.get("workflow_id", ""))
    state = initial_state(run_id, workflow_id)
    for key in state:
        if key in data:
            state[key] = data[key]  # type: ignore[literal-required]
    for key in _PERSISTED_OPTIONAL_KEYS:
        if key in data:
            state[key] = data[key]  # type: ignore[literal-required]
    jobs, legacy = _normalize_persisted_bg_jobs(data, run_id)
    state["bg_jobs"] = jobs
    workspace_path = str(state.get("workspace_path") or "").strip() or None
    state["changed_files"] = filter_workspace_change_paths(
        state.get("changed_files") or [],
        workspace_path=workspace_path,
    )
    messages: list[Any] = []
    for raw_message in state.get("messages") or []:
        if not isinstance(raw_message, dict):
            messages.append(raw_message)
            continue
        message = dict(raw_message)
        if isinstance(message.get("filesChanged"), list):
            message["filesChanged"] = filter_workspace_change_paths(
                message["filesChanged"],
                workspace_path=workspace_path,
            )
        messages.append(message)
    state["messages"] = messages  # type: ignore[assignment]
    # A persisted steer intent is recoverable input, not a live-loop lease.
    state["chat_steer_available"] = False
    state["chat_delivery_phase"] = None
    # Cold loading never silently resumes or discards it.
    state["pending_chat_queue"] = release_steer_inputs(state.get("pending_chat_queue") or [])
    if legacy:
        state["legacy_shell_history"] = legacy
    state["run_id"] = run_id
    return state


def load_run_state(run_id: str) -> ClutchState | None:
    path = _state_path(run_id)
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except (OSError, UnicodeError) as exc:
        raise RunStateReadError(path, "无法读取") from exc
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RunStateReadError(path, "内容损坏") from exc
    if not isinstance(data, dict):
        raise RunStateReadError(path, "格式无效")
    return _coerce_state(data, run_id)


def save_run_state(state: ClutchState) -> None:
    from src.session_paths import require_clutch_session

    require_clutch_session(state["run_id"])
    directory = _states_dir()
    directory.mkdir(parents=True, exist_ok=True)
    path = _state_path(state["run_id"])
    # 云宝定制（原子写，吸收云宝 StorageManager 精髓）：tmp+rename——直接覆写会让并发读者
    # 读到半截 JSON → prune 误判 → 运行中的对话从侧栏消失（用户报 Image#75）。
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(
        json.dumps(dict(state), separators=(",", ":"), ensure_ascii=False),
        encoding="utf-8",
    )
    tmp.replace(path)


def archive_run_state_before_clear(
    state: ClutchState | None, *, session_record: dict[str, Any] | None = None,
) -> Path:
    """Archive the original owner plus product records; native SDK files stay put."""
    from src.annotation_store import snapshot_run_annotations
    from src.task_notes_store import snapshot_for_recovery

    if state is None and (session_record is None or "runtime_ref" not in session_record):
        raise ValueError("原生恢复资料必须保留原任务索引")
    original = state if state is not None else session_record
    run_id = original["run_id"]
    _state_path(run_id)  # Validate before constructing a recovery directory.
    task_notes = snapshot_for_recovery(run_id)
    annotations = snapshot_run_annotations(run_id)
    recovery_dir = sessions_data_dir() / "recovery" / "clear-messages" / run_id
    recovery_dir.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    destination = recovery_dir / f"{timestamp}-{uuid4().hex}.json"
    source = _state_path(run_id)
    if state is None and source.exists():
        raise ValueError("原生任务存在冲突的旧会话状态，未清理")
    if state is not None and source.is_file():
        shutil.copy2(source, destination)
    else:
        temporary = destination.with_name(destination.name + ".tmp")
        temporary.write_text(
            json.dumps(dict(original), indent=2, ensure_ascii=False), encoding="utf-8",
        )
        temporary.replace(destination)
    if task_notes is not None or annotations or session_record is not None:
        companion = destination.with_suffix(".task-notes.json")
        temporary = companion.with_suffix(".json.tmp")
        temporary.write_text(json.dumps({
            "task_notes": task_notes, "annotations": annotations,
            "session_record": session_record,
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(companion)
    read_clear_archive(destination)  # A parseable pair is a clear precondition.
    return destination


def read_clear_archive(backup_path: Path) -> dict[str, Any]:
    """Read the old run JSON plus optional product companion; never regenerate it."""
    from src.task_notes_store import validate_recovery_payload

    path = Path(backup_path).resolve()
    root = (sessions_data_dir() / "recovery" / "clear-messages").resolve()
    if not path.is_relative_to(root) or path.name.endswith(".task-notes.json"):
        raise ValueError("只能读取原会话恢复目录中的备份")
    state = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(state, dict) or state.get("run_id") != path.parent.name:
        raise ValueError("恢复资料的任务标识无效")
    companion_path = path.with_suffix(".task-notes.json")
    companion = {"task_notes": None, "annotations": [], "session_record": None}
    if companion_path.exists():
        companion = json.loads(companion_path.read_text(encoding="utf-8"))
        payload = companion["task_notes"]
        if payload is not None:
            validate_recovery_payload(state["run_id"], payload)
        if not isinstance(companion["annotations"], list):
            raise ValueError("评论恢复资料无效")
        if any(item.get("run_id") != state["run_id"] for item in companion["annotations"]):
            raise ValueError("评论恢复资料的任务标识无效")
    native = "runtime_ref" in state
    if native and companion["session_record"] != state:
        raise ValueError("原生恢复资料缺少一致的原任务索引")
    return {"run_id": state["run_id"], "state": None if native else _coerce_state(state, state["run_id"]), **companion,
            "has_companion": companion_path.exists()}


def delete_run_state(run_id: str) -> None:
    try:
        path = _state_path(run_id)
        if path.is_file():
            path.unlink()
    except ValueError:
        pass


def remap_workspace_ids(id_map: dict[str, str]) -> int:
    """Atomically remap persisted per-run workspace references."""
    if not id_map:
        return 0
    directory = _states_dir()
    if not directory.is_dir():
        return 0
    backup = directory.with_name(directory.name + ".pre-stable-workspace-ids")
    if not backup.exists():
        try:
            shutil.copytree(directory, backup)
        except OSError:
            pass
    changed = 0
    for path in sorted(directory.glob("*.json")):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            continue
        if not isinstance(payload, dict):
            continue
        old_id = payload.get("workspace_id")
        if not isinstance(old_id, str) or old_id not in id_map:
            continue
        payload["workspace_id"] = id_map[old_id]
        temporary = path.with_name(path.name + ".tmp")
        temporary.write_text(
            json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        temporary.replace(path)
        changed += 1
    return changed


def reconcile_workspace_bindings(records: list[dict[str, Any]]) -> int:
    """Heal state files after an older partial workspace-id migration."""
    directory = _states_dir()
    if not directory.is_dir():
        return 0
    changed = 0
    backup_created = False
    for record in records:
        run_id = str(record.get("run_id") or "").strip()
        desired_id = str(record.get("workspace_id") or "").strip()
        desired_path = str(record.get("workspace_path") or "").strip()
        if not _SAFE_RUN_ID.fullmatch(run_id) or not desired_id:
            continue
        path = directory / f"{run_id}.json"
        if not path.is_file():
            continue
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            continue
        if not isinstance(payload, dict):
            continue
        state_id = str(payload.get("workspace_id") or "").strip()
        state_path = str(payload.get("workspace_path") or "").strip()
        if state_id == desired_id and (not desired_path or state_path == desired_path):
            continue
        if state_path and desired_path and Path(state_path) != Path(desired_path):
            continue
        if not backup_created:
            backup = directory.with_name(directory.name + ".pre-stable-workspace-ids")
            if not backup.exists():
                try:
                    shutil.copytree(directory, backup)
                except OSError:
                    pass
            backup_created = True
        payload["workspace_id"] = desired_id
        if desired_path:
            payload["workspace_path"] = desired_path
        temporary = path.with_name(path.name + ".tmp")
        temporary.write_text(
            json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        temporary.replace(path)
        changed += 1
    return changed


def persisted_state_preferred(persisted: ClutchState, memory: ClutchState) -> bool:
    """True when disk has a newer completed turn than in-memory (HRT-09)."""
    p_msgs = len(persisted.get("messages") or [])
    m_msgs = len(memory.get("messages") or [])
    if p_msgs > m_msgs:
        return True
    return (
        p_msgs == m_msgs
        and persisted.get("status") == "idle"
        and memory.get("status") == "running"
    )


def sync_run_state_from_disk(run_id: str, memory: ClutchState) -> ClutchState:
    from src.hybrid_concurrency import clear_stale_shell_rejection_status

    persisted = load_run_state(run_id)
    if persisted is None:
        chosen = memory
    elif persisted_state_preferred(persisted, memory):
        chosen = persisted
    else:
        chosen = memory
    stale_patch = clear_stale_shell_rejection_status(chosen)
    if stale_patch:
        chosen = {**chosen, **stale_patch}  # type: ignore[typeddict-item]
        save_run_state(chosen)
    return chosen
