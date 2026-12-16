"""Persist project-bound chat / workflow sessions (M2-07)."""

from __future__ import annotations

import json
import re
import sys
from collections.abc import Collection
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from src.platform_lock import file_lock
from src.session_paths import get_session_record, load_session_records, sessions_data_dir

_LEGACY_NOTE_COMPANION_TITLE_RE = re.compile(
    r"^(?:📝\s*)?笔记陪写(?:\s+\d+)?$"
)


def is_note_companion_record(record: dict[str, Any] | None) -> bool:
    """Return whether a run belongs to the private Notes collaboration domain."""
    if not record:
        return False
    if str(record.get("conversation_scope") or "") == "note_companion":
        return True
    if record.get("is_notes") is True:
        return True
    return bool(
        _LEGACY_NOTE_COMPANION_TITLE_RE.fullmatch(
            str(record.get("title") or "").strip()
        )
    )


def _history_dir() -> Path:
    return sessions_data_dir()


def _history_file() -> Path:
    return _history_dir() / "history.json"


def _history_path_ready() -> Path:
    directory = _history_dir()
    directory.mkdir(parents=True, exist_ok=True)
    path = directory.joinpath("history.json")
    if not path.is_file():
        path.write_text("[]\n", encoding="utf-8")
    return path


def _mutate_records(mutator) -> Any:
    path = _history_path_ready()
    with path.open("r+", encoding="utf-8") as handle:
        with file_lock(handle):
            handle.seek(0)
            raw = handle.read().strip()
            records: list[dict[str, Any]] = json.loads(raw) if raw else []
            result = mutator(records)
            handle.seek(0)
            handle.truncate()
            handle.write(json.dumps(records, indent=2, ensure_ascii=False))
            handle.write("\n")
            return result


def _load_records() -> list[dict[str, Any]]:
    return load_session_records()


def _save_records(records: list[dict[str, Any]]) -> None:
    path = _history_path_ready()
    # 云宝定制（原子写）：旧实现 open("w") 打开即截断、且截断先于拿锁——并发读者
    # 持共享锁读到被截空的 history.json → 会话列表整批"消失"（Image#75 同类第二通路）。
    # 改 tmp+replace：读者要么看旧完整文件、要么看新完整文件。
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(
        json.dumps(records, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    tmp.replace(path)


def append_run_record(record: dict[str, Any]) -> dict[str, Any]:
    return upsert_session(record)


def upsert_session(record: dict[str, Any]) -> dict[str, Any]:
    run_id = record.get("run_id")

    def mutate(records: list[dict[str, Any]]) -> dict[str, Any]:
        for index, existing in enumerate(records):
            if existing.get("run_id") == run_id:
                updated = {**existing, **record}
                records[index] = updated
                return updated
        records.insert(0, record)
        return record

    return _mutate_records(mutate)


def update_run_record(run_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
    def mutate(records: list[dict[str, Any]]) -> dict[str, Any] | None:
        for index, record in enumerate(records):
            if record.get("run_id") == run_id:
                updated = {**record, **patch}
                # Capture the real transition under the existing history lock.
                # Repeated archive requests must not invent a date for legacy records.
                if "archived" in patch:
                    if patch["archived"] and not record.get("archived"):
                        updated["archived_at"] = datetime.now(UTC).isoformat()
                    elif not patch["archived"]:
                        updated["archived_at"] = None
                records[index] = updated
                return updated
        return None

    return _mutate_records(mutate)


def patch_run_records(
    patches: dict[str, dict[str, Any]],
    *,
    remove_fields: dict[str, set[str]] | None = None,
) -> list[dict[str, Any]]:
    """Atomically patch several records and optionally remove stale keys."""

    remove_fields = remove_fields or {}

    def mutate(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
        changed: list[dict[str, Any]] = []
        for index, record in enumerate(records):
            run_id = str(record.get("run_id") or "")
            patch = patches.get(run_id)
            fields = remove_fields.get(run_id, set())
            if patch is None and not fields:
                continue
            updated = {**record, **(patch or {})}
            for field in fields:
                updated.pop(field, None)
            records[index] = updated
            changed.append(updated)
        return changed

    return _mutate_records(mutate)


def delete_sessions(run_ids: set[str]) -> None:
    """Atomically delete a set of session records."""

    targets = {str(run_id) for run_id in run_ids if str(run_id).strip()}

    def mutate(records: list[dict[str, Any]]) -> None:
        records[:] = [record for record in records if str(record.get("run_id") or "") not in targets]
        return None

    _mutate_records(mutate)


_DEFAULT_SESSION_TITLES = frozenset({"New session", "New Chat", "新建会话"})
_BUILTIN_AGENT_ONLY_TITLE_RE = re.compile(r"^@?\s*云宝助手\s*$")


def is_default_session_title(title: str) -> bool:
    """#50：标题还是默认形态（未定名）——autoTitle 只覆盖这种（对齐云宝 autoTitleIfNeeded）。"""
    cleaned = title.strip()
    return (
        cleaned in _DEFAULT_SESSION_TITLES
        or bool(_BUILTIN_AGENT_ONLY_TITLE_RE.fullmatch(cleaned))
        or not cleaned
        or not any(char.isalnum() for char in cleaned)
    )


def close_empty_open_drafts(workspace_id: str, keep_run_id: str) -> None:
    """新建 open 草稿时，把同 workspace 下其它"默认标题的 open 草稿"关掉（open=False）。

    它们若仍空会在下次 ``list_runs`` 被 ``_prune_empty_records`` 清掉 → 至多保留一个空白"新建会话"，
    避免侧栏堆积多个空会话（用户报 Image#36）。标题非默认（已有内容/已命名）的不受影响。
    纯后端处理、不触发前端即时增删 → 不引入列表闪烁。
    """
    def mutate(records: list[dict[str, Any]]) -> None:
        for record in records:
            if (
                record.get("run_id") != keep_run_id
                and record.get("workspace_id") == workspace_id
                and record.get("open")
                and is_default_session_title(str(record.get("title") or ""))
            ):
                record["open"] = False
        return None

    _mutate_records(mutate)


def _should_keep_session_record(record: dict[str, Any], state: dict[str, Any] | None) -> bool:
    from src.session_content import session_has_persistable_content

    # 云宝对齐（ChatViewModel 工作集永不 prune）：当前打开的对话（open=True）恒保留——空白新会话
    # 立即可见、不被清掉。「可见」归工作集层，「持久归档」归 memory.sqlite mirror 层（只存有 user
    # 消息的），两层分家。这是工作台之前缺的半边（一层同时干 prune+可见，导致新建会话不显示）。
    if record.get("open"):
        return True
    # 云宝定制（#51 归档）：归档会话恒保留——归档≠删除，取消归档随时恢复
    if record.get("archived"):
        return True
    if state is not None and session_has_persistable_content(state):
        return True
    status = str(record.get("status") or "").strip().lower()
    if status in {"running", "refining", "awaiting_human"}:
        return True
    title = str(record.get("title") or "").strip()
    if title and title not in _DEFAULT_SESSION_TITLES:
        return True
    # Human observations can exist before the first chat message. A saved (or
    # damaged) record must keep its source session reachable; listing does not
    # parse the document or turn its contents into message history.
    from src.task_notes_store import record_path

    return record_path(str(record["run_id"])).is_file()


def _prune_empty_records(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    from src.run_state_store import load_run_state
    from src.session_titles import derive_title_from_messages

    kept: list[dict[str, Any]] = []
    for record in records:
        run_id = str(record.get("run_id") or "").strip()
        if not run_id:
            continue
        # Native Missions own their transcript. Keep even an unknown future
        # Runtime reachable; its source reader reports unsupported identities.
        if "runtime_ref" in record:
            kept.append(record)
            continue
        try:
            state = load_run_state(run_id)
            keep_record = _should_keep_session_record(record, state)
        except (json.JSONDecodeError, OSError, ValueError):
            # 云宝定制（fail-open）：读 state／记录路径失败**绝不删记录**——
            # 保留待下轮再判。曾因 fail-delete 致"任务执行中新建对话→运行中的对话消失"（Image#75）。
            kept.append(record)
            continue
        if not keep_record:
            continue
        display_record = record
        if state is not None and is_default_session_title(
            str(record.get("title") or "")
        ):
            candidate = derive_title_from_messages(state.get("messages"), limit=24)
            if candidate:
                # 历史异常标题即时修复保持为纯视图：不在 list 时回写 history.json，
                # 避免主窗口/笔记窗口并发读取重新引入会话丢失风险。
                display_record = {**record, "title": candidate}
        kept.append(display_record)
    # port 自上游 c1d9e57（#39）：剪枝是**纯视图过滤，绝不在 list 时落盘**——
    # 并发 list（主窗口+笔记独立窗口 #71 已是双写者）持久化删除会扫掉「刚建 record、
    # state 尚未落」的生成中会话；磁盘上多留空草稿可接受，删除只走显式 delete。
    return kept


def get_run_record(run_id: str) -> dict[str, Any] | None:
    """Read persisted identity only; do not prune or load conversation bodies."""
    return get_session_record(run_id)


def get_run_runtime(run_id: str) -> dict[str, Any]:
    """Resolve persisted product identity, never the active workspace or title."""
    record = get_run_record(run_id)
    if record is None:
        raise LookupError(f"Task not found: {run_id}")
    if "runtime_ref" not in record:
        return {"run_id": run_id, "runtime": "clutch", "runtime_ref": None}
    ref = record["runtime_ref"]
    if (
        not isinstance(ref, dict)
        or ref.get("runtime") != "pragma"
        or not isinstance(ref.get("missionId"), str)
        or not ref["missionId"].strip()
        or not isinstance(ref.get("workspacePath"), str)
        or not Path(ref["workspacePath"]).is_absolute()
    ):
        raise ValueError("任务的 Runtime 来源无法识别，未改用其他引擎。")
    return {"run_id": run_id, "runtime": "pragma", "runtime_ref": ref}


def register_pragma_task(
    run_id: str, *, mission_id: str, workspace: dict[str, str], title: str,
    active_clutch_ids: Collection[str],
) -> dict[str, Any]:
    """Record a new independent task after the original Host accepts its Mission.

    Internal composition only, not an API for attaching arbitrary native IDs.
    Existing product records/state are never converted. Core/Mission continue
    to own resource revisions, execution, messages and human interactions.
    """
    from src.run_state_store import _state_path

    state_path = _state_path(run_id)
    if not mission_id.strip() or not workspace["id"]:
        raise ValueError("An exact Mission and authorized workspace are required")
    workspace_path = workspace["workspace_path"]
    if not Path(workspace_path).is_absolute():
        raise ValueError("Native workspace must already be resolved by the Host")
    ref = {"runtime": "pragma", "missionId": mission_id, "workspacePath": workspace_path}

    def mutate(records: list[dict[str, Any]]) -> dict[str, Any]:
        existing = next((row for row in records if row.get("run_id") == run_id), None)
        if existing is not None:
            if existing.get("runtime_ref") == ref and existing.get("workspace_id") == workspace["id"]:
                return existing
            raise ValueError("Existing task identity cannot be converted or reassigned")
        if any(
            isinstance(row.get("runtime_ref"), dict)
            and row["runtime_ref"].get("runtime") == "pragma"
            and row["runtime_ref"].get("missionId") == mission_id
            for row in records
        ):
            raise ValueError("The native Mission is already bound to another product task")
        if run_id in active_clutch_ids or state_path.exists():
            raise ValueError("Existing Clutch state cannot become a native task")
        record = {
            "run_id": run_id, "runtime_ref": ref, "workspace_id": workspace["id"],
            "workspace_name": workspace["name"], "title": title,
            "workflow_id": "", "status": "running", "conversation_scope": "task",
            "started_at": datetime.now(UTC).isoformat(),
        }
        records.insert(0, record)
        return record

    return _mutate_records(mutate)


def list_runs(*, workspace_id: str | None = None) -> list[dict[str, Any]]:
    records = _prune_empty_records(_load_records())
    if workspace_id is None:
        return records
    return [record for record in records if record.get("workspace_id") == workspace_id]


def query_session_page(
    *, page: int, page_size: int, query: str = "",
    workspace_ids: list[str] | None = None, archived: bool | None = None,
    activity_after: float | None = None, activity_before: float | None = None,
    ids_only: bool = False, cursor: str = "",
) -> dict[str, Any]:
    """Read the original metadata index; no transcript reads or second index."""
    needle = query.strip().casefold()
    matches: list[tuple[float, dict[str, Any]]] = []
    for record in list_runs():
        if is_note_companion_record(record):
            continue
        if archived is not None and bool(record.get("archived")) != archived:
            continue
        if workspace_ids and record.get("workspace_id", "") not in workspace_ids:
            continue
        if needle and not any(needle in str(record.get(key) or "").casefold()
                              for key in ("title", "last_prompt", "workspace_name")):
            continue
        raw_time = record.get("ended_at") or record.get("started_at")
        try:
            parsed = datetime.fromisoformat(raw_time) if raw_time else None
            if parsed and parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=UTC)
            activity = parsed.timestamp() * 1000 if parsed else float("-inf")
        except (ValueError, TypeError):
            activity = float("-inf")  # Legacy unknown dates remain visible without a range.
        if (activity_after is not None or activity_before is not None) and activity == float("-inf"):
            continue
        if activity_after is not None and activity < activity_after:
            continue
        if activity_before is not None and activity > activity_before:
            continue
        matches.append((activity, record))
    total = len(matches)
    if ids_only:
        # IDs are stable across activity updates: a running session cannot move
        # between scan pages merely because its ended_at changed.
        records = sorted((row for _, row in matches), key=lambda row: row["run_id"])
        records = [row for row in records if row["run_id"] > cursor]
        selected = records[:page_size]
        has_more = len(records) > page_size
        return {
            "runs": [{"run_id": row["run_id"], "archived": bool(row.get("archived"))} for row in selected],
            "total": total, "has_more": has_more,
            "next_cursor": selected[-1]["run_id"] if has_more else None,
        }
    matches.sort(key=lambda item: (item[0], item[1]["run_id"]), reverse=True)
    start = (page - 1) * page_size
    return {
        "runs": [row for _, row in matches[start:start + page_size]],
        "total": total, "has_more": start + page_size < total, "next_cursor": None,
    }


def remap_workspace_ids(id_map: dict[str, str]) -> int:
    """Atomically remap session workspace references after workspace-id migration."""
    if not id_map:
        return 0

    path = _history_file()
    backup = path.with_name(path.name + ".pre-stable-workspace-ids")
    if path.is_file() and not backup.exists():
        try:
            import shutil

            shutil.copy2(path, backup)
        except OSError:
            pass

    def mutate(records: list[dict[str, Any]]) -> int:
        touched = 0
        for record in records:
            old_id = record.get("workspace_id")
            if isinstance(old_id, str) and old_id in id_map:
                record["workspace_id"] = id_map[old_id]
                touched += 1
        return touched

    return int(_mutate_records(mutate) or 0)


def reconcile_persisted_workspace_bindings() -> dict[str, int]:
    """Heal state and long-term-memory bindings from authoritative run records."""
    from src import memory_db, run_state_store

    records = _load_records()
    return {
        "states": run_state_store.reconcile_workspace_bindings(records),
        "memory": memory_db.reconcile_workspace_bindings(records),
    }


def delete_session(run_id: str) -> None:
    # P6：改走 _mutate_records（全程排他锁）——旧写法 load→save 无锁跨段，
    # 与并发写者（主窗口+笔记独立窗口同 sidecar 多线程）互踩会用陈旧快照覆盖别人的更新。
    def mutate(records: list[dict[str, Any]]) -> None:
        records[:] = [r for r in records if r.get("run_id") != run_id]
        return None

    _mutate_records(mutate)
