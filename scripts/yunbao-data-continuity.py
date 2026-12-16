#!/usr/bin/env python3
"""Snapshot and verify Yunbao user data across a macOS app replacement.

The installer stops the workstation before invoking this tool.  A snapshot is
therefore a stable, exact rollback source.  Verification allows newly-created
records but rejects removal of any pre-install identity or stable user content.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sqlite3
import sys
import time
from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional


MANIFEST_NAME = "continuity-manifest.json"
SNAPSHOT_DATA_DIR = "data"
WEBVIEW_KEY_PREFIXES = ("clutch_session_", "yunbao.")
WEBVIEW_KEYS = {
    "clutch.last_cli_agent_id",
    "clutch.workspaceViewMode",
    "clutch_active_agent_id",
    "ctyun_ak",
    "ctyun_avatar_form",
    "ctyun_continue_from",
    "ctyun_handoff_summary",
    "ctyun_scenario",
    "ctyun_sk",
    "workspace_lang",
}
WEBVIEW_MONOTONIC_TIMESTAMP_KEYS = {
    "yunbao.notesWindow.lastOpenedAt.v1",
}
VOLATILE_PROTECTED_FILES = {
    "companion/phone-endpoint.txt",
    "companion/workstation-inbox.json",
}
PROTECTED_PATHS = (
    "agents",
    "annotations",
    "artifacts",
    "capability_packs",
    "companion",
    "cross_session_memory.json",
    "mcp",
    "notes",
    "preferences",
    "pragma/data",
    "sessions",
    "shell_snapshots",
    "skills",
    "workflows",
    "models.json",
    "modelsdev.json",
    "scheduled_tasks.json",
    "tools.json",
    "user-memory.md",
    "user-memory.meta.json",
    "workspaces.json",
)
SQLITE_TABLE_POLICIES: dict[str, dict[str, tuple[tuple[str, ...], frozenset[str], str]]] = {
    "companion/activity.sqlite": {
        "activity_events": (("id",), frozenset(), "rolling"),
        "activity_sessions": (
            ("id",),
            frozenset(
                {
                    "end_time",
                    "duration_seconds",
                    "keyboard_events",
                    "mouse_clicks",
                    "pasteboard_changes",
                }
            ),
            "stable",
        ),
        "app_usage_stats": (
            ("date", "app_bundle_id"),
            frozenset(
                {
                    "app_name",
                    "total_seconds",
                    "session_count",
                    "keyboard_events",
                    "mouse_clicks",
                }
            ),
            "stable",
        ),
        "user_questions": (("id",), frozenset(), "stable"),
        "user_intents": (
            ("id",),
            frozenset({"followed_up", "is_blacklisted"}),
            "stable",
        ),
        "daily_journal": (("date",), frozenset(), "stable"),
    },
    "companion/history.sqlite": {
        "conversations": (("id",), frozenset(), "conversation"),
    },
}
MUTABLE_RECORD_KEYS = {
    "completed_at",
    "completedAt",
    "progress",
    "started_at",
    "startedAt",
    "status",
    "updated_at",
    "updatedAt",
}
STATE_RECORD_FIELDS = (
    "agent_goal",
    "agent_todos",
    "approval_required",
    "bg_jobs",
    "chat_diagnostics",
    "changed_files",
    "current_instruction",
    "diff_summary",
    "dispatch_edges",
    "dispatch_log",
    "foreground_shell",
    "hybrid_executions",
    "messages",
    "pending_chat_queue",
    "pending_handoff_drafts",
    "pending_subtasks",
    "pending_tool_steps",
    "plan",
    "planCard",
    "pty_lanes",
    "question_card",
    "terminal_logs",
    "todoList",
    "toolSteps",
    "verification_report",
    "worktree_isolation",
)


class ContinuityError(RuntimeError):
    """Raised when the install would lose or overwrite user data."""


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)


def _canonical(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _sha_text(value: object) -> str:
    return hashlib.sha256(_canonical(value).encode("utf-8")).hexdigest()


def _sha_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _stable_record(value: object) -> object:
    if isinstance(value, dict):
        return {
            str(key): _stable_record(item)
            for key, item in value.items()
            if str(key) not in MUTABLE_RECORD_KEYS
        }
    if isinstance(value, list):
        return [_stable_record(item) for item in value]
    return value


def _record_identity(field: str, index: int, value: object) -> str:
    if isinstance(value, dict):
        for key in ("id", "message_id", "job_id", "goal_id", "task_id", "name"):
            identity = str(value.get(key) or "").strip()
            if identity:
                return identity
    return f"index:{index}:{_sha_text(_stable_record(value))[:16]}"


def _append_state_records(
    identities: dict[str, list[str]],
    run_id: str,
    state: dict[str, Any],
) -> None:
    for field in STATE_RECORD_FIELDS:
        value = state.get(field)
        if value in (None, "", [], {}):
            continue
        values = value if isinstance(value, list) else [value]
        for index, item in enumerate(values):
            identity = _record_identity(field, index, item)
            stable_hash = _sha_text(_stable_record(item))
            identities.setdefault(f"session_{field}", []).append(
                f"{run_id}\t{identity}\t{stable_hash}"
            )
    # Pre-v1.3 state used ``bg_jobs`` as an undifferentiated Shell-history
    # bucket. Runtime migration moves those records byte-semantically into
    # ``legacy_shell_history`` so they no longer masquerade as live jobs. Keep
    # comparing them under their original continuity identity.
    legacy_shell_history = state.get("legacy_shell_history")
    if isinstance(legacy_shell_history, list):
        for index, item in enumerate(legacy_shell_history):
            identity = _record_identity("bg_jobs", index, item)
            stable_hash = _sha_text(_stable_record(item))
            identities.setdefault("session_bg_jobs", []).append(
                f"{run_id}\t{identity}\t{stable_hash}"
            )


def _requires_file_presence(relative: str) -> bool:
    return (
        relative not in VOLATILE_PROTECTED_FILES
        and not relative.endswith(("-wal", "-shm", ".log"))
    )


def _append_json_identities(
    identities: dict[str, list[str]],
    *,
    path: Path,
    kind: str,
    list_key: Optional[str] = None,
    include_hash: bool = False,
    exclude_builtin: bool = False,
) -> None:
    if not path.is_file():
        return
    payload = _read_json(path)
    values = payload.get(list_key, []) if list_key and isinstance(payload, dict) else payload
    if not isinstance(values, list):
        raise ContinuityError(f"{kind} store is not a list: {path}")
    for index, value in enumerate(values):
        if not isinstance(value, dict):
            raise ContinuityError(f"{kind} store has an invalid entry: {path}")
        if exclude_builtin and (
            value.get("builtin") is True or value.get("id") == "clutch-agent"
        ):
            continue
        identity = str(value.get("id") or value.get("run_id") or "").strip()
        if not identity:
            identity = f"index:{index}:{_sha_text(value)[:16]}"
        if include_hash:
            identity = f"{identity}\t{_sha_text(_stable_record(value))}"
        identities.setdefault(kind, []).append(identity)


def _sqlite_value(value: object) -> object:
    if isinstance(value, bytes):
        return {"blob_sha256": hashlib.sha256(value).hexdigest()}
    return value


def _webview_text_value(value: object) -> str | None:
    if isinstance(value, str):
        return value
    if isinstance(value, bytes):
        try:
            return value.decode("utf-16-le")
        except UnicodeDecodeError:
            return None
    return None


def _webview_timestamp(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc)


@contextmanager
def _sqlite_audit_connection(path: Path) -> Iterator[sqlite3.Connection]:
    """Open a query-only connection without ever ignoring committed WAL rows."""
    connection: sqlite3.Connection | None = None

    def connect(mode: str) -> sqlite3.Connection:
        candidate = sqlite3.connect(
            f"{path.resolve().as_uri()}?mode={mode}",
            uri=True,
        )
        try:
            candidate.execute("PRAGMA query_only=ON")
            # sqlite3.connect is lazy on macOS; force the database and WAL to
            # open here so a CANTOPEN error can select the query-only rw fallback.
            candidate.execute("PRAGMA schema_version").fetchone()
            return candidate
        except Exception:
            candidate.close()
            raise

    try:
        try:
            connection = connect("ro")
        except sqlite3.OperationalError as exc:
            error_code = getattr(exc, "sqlite_errorcode", None)
            cant_open_code = getattr(sqlite3, "SQLITE_CANTOPEN", 14)
            legacy_cant_open = (
                error_code is None
                and str(exc).strip().lower() == "unable to open database file"
            )
            if error_code != cant_open_code and not legacy_cant_open:
                raise
            # macOS SQLite 3.43 cannot open a checkpointed WAL-mode database
            # read-only after -wal/-shm disappear. Read-write mode lets SQLite
            # recreate only those volatile coordination files; query_only keeps
            # the audit connection from changing logical user data.
            connection = connect("rw")
        yield connection
    finally:
        if connection is not None:
            connection.close()


def _sqlite_manifest(path: Path, relative: str) -> dict[str, Any]:
    policies = SQLITE_TABLE_POLICIES.get(relative, {})
    result: dict[str, Any] = {"tables": {}}
    try:
        with _sqlite_audit_connection(path) as connection:
            connection.row_factory = sqlite3.Row
            quick_check = connection.execute("PRAGMA quick_check").fetchone()
            if quick_check is None or str(quick_check[0]).lower() != "ok":
                raise ContinuityError(f"SQLite integrity check failed: {relative}")
            available = {
                str(row[0])
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            }
            for table, (identity_columns, mutable_columns, mode) in policies.items():
                if table not in available:
                    continue
                quoted_table = table.replace('"', '""')
                rows: dict[str, Any] = {}
                retention_end_times: dict[str, float] = {}
                for row in connection.execute(f'SELECT * FROM "{quoted_table}"'):
                    payload = {
                        str(key): _sqlite_value(row[key]) for key in row.keys()
                    }
                    identity = "\t".join(
                        str(payload.get(column, "")) for column in identity_columns
                    )
                    if not identity.strip():
                        raise ContinuityError(
                            f"SQLite row has no identity: {relative}:{table}"
                        )
                    if relative == "companion/activity.sqlite" and table == "activity_sessions":
                        end_time = payload.get("end_time")
                        if isinstance(end_time, (int, float)) and end_time > 0:
                            retention_end_times[identity] = end_time
                    if mode == "conversation":
                        body = str(payload.get("body") or payload.get("full_json") or "")
                        rows[identity] = {
                            "message_count": int(payload.get("message_count") or 0),
                            "body_sha256": _sha_text(body),
                        }
                    else:
                        stable = {
                            key: value
                            for key, value in payload.items()
                            if key not in mutable_columns
                        }
                        rows[identity] = _sha_text(stable)
                result["tables"][table] = {"mode": mode, "rows": rows}
                if retention_end_times:
                    result["tables"][table]["retention_end_times"] = retention_end_times
    except sqlite3.DatabaseError as exc:
        raise ContinuityError(
            f"SQLite database cannot be audited ({relative}): {exc}"
        ) from exc
    return result


def _manifest(root: Path) -> dict[str, Any]:
    root = root.resolve()
    identities: dict[str, list[str]] = {}
    existing_paths: list[str] = []
    protected_files: list[str] = []
    for relative in PROTECTED_PATHS:
        source = root / relative
        if not source.exists():
            continue
        existing_paths.append(relative)
        if source.is_file():
            if _requires_file_presence(relative):
                protected_files.append(relative)
        elif source.is_dir():
            protected_files.extend(
                str(path.relative_to(root))
                for path in source.rglob("*")
                if path.is_file()
                and _requires_file_presence(str(path.relative_to(root)))
            )
        else:
            raise ContinuityError(f"protected data path is not a file or directory: {source}")

    history_path = root / "sessions/history.json"
    if history_path.is_file():
        history = _read_json(history_path)
        if not isinstance(history, list):
            raise ContinuityError("session history is not a list")
        for record in history:
            if not isinstance(record, dict) or not str(record.get("run_id") or ""):
                raise ContinuityError("session history contains an invalid run")
            run_id = str(record["run_id"])
            identities.setdefault("run", []).append(run_id)
            title = str(record.get("title") or "")
            identities.setdefault("run_title", []).append(
                f"{run_id}\t{_sha_text(title)}"
            )

    states_root = root / "sessions/states"
    if states_root.is_dir():
        for state_path in sorted(states_root.glob("*.json")):
            state = _read_json(state_path)
            if not isinstance(state, dict):
                raise ContinuityError(f"session state is not an object: {state_path}")
            run_id = str(state.get("run_id") or state_path.stem).strip()
            identities.setdefault("session_state", []).append(run_id)
            _append_state_records(identities, run_id, state)

    # Organization is manual; startup must not rewrite saved records or their
    # idempotency receipts. Audit bytes, including unreadable records, so backup
    # and rollback preserve the original instead of silently discarding it.
    task_notes_root = root / "sessions/task-notes"
    if task_notes_root.is_dir():
        for record in sorted(task_notes_root.glob("*.json")):
            identities.setdefault("task_note", []).append(
                f"{record.name}\t{_sha_file(record)}"
            )

    notes_root = root / "notes"
    if notes_root.is_dir():
        for note in sorted(notes_root.rglob("*.md")):
            relative = str(note.relative_to(notes_root))
            identities.setdefault("note", []).append(f"{relative}\t{_sha_file(note)}")

    artifacts_root = root / "artifacts"
    artifact_index = artifacts_root / "index.json"
    if artifact_index.is_file():
        artifacts = _read_json(artifact_index)
        if not isinstance(artifacts, list):
            raise ContinuityError("artifact index is not a list")
        for artifact in artifacts:
            if not isinstance(artifact, dict):
                raise ContinuityError("artifact index contains an invalid entry")
            artifact_id = str(artifact.get("id") or "").strip()
            if artifact.get("type") == "task-note":
                file_name = str(artifact.get("dataFileName") or "")
                if (
                    file_name != f"task-note-{artifact_id}.json"
                    or Path(file_name).name != file_name
                    or (artifacts_root / file_name).resolve() != artifacts_root / file_name
                ):
                    raise ContinuityError("task-note artifact index has an invalid path")
            else:
                file_name = str(artifact.get("fileName") or "").strip()
            artifact_file = artifacts_root / file_name
            if not artifact_id or not file_name or not artifact_file.is_file():
                raise ContinuityError("artifact index contains a missing artifact")
            identities.setdefault("artifact", []).append(
                f"{artifact_id}\t{file_name}\t{_sha_file(artifact_file)}\t"
                f"{_sha_text(_stable_record(artifact))}"
            )

    _append_json_identities(
        identities,
        path=root / "annotations/annotations.json",
        kind="annotation",
        list_key="annotations",
        include_hash=True,
    )
    _append_json_identities(
        identities,
        path=root / "scheduled_tasks.json",
        kind="scheduled_task",
        include_hash=True,
    )
    _append_json_identities(
        identities,
        path=root / "workspaces.json",
        kind="workspace",
        list_key="workspaces",
        include_hash=True,
    )
    _append_json_identities(
        identities,
        path=root / "agents/agents.json",
        kind="agent",
        include_hash=True,
        exclude_builtin=True,
    )
    _append_json_identities(
        identities,
        path=root / "cross_session_memory.json",
        kind="explicit_memory",
        list_key="entries",
        include_hash=True,
    )

    sqlite_stores: dict[str, Any] = {}
    for relative in SQLITE_TABLE_POLICIES:
        database = root / relative
        if database.is_file():
            sqlite_stores[relative] = _sqlite_manifest(database, relative)

    memory_path = root / "sessions/memory.sqlite"
    memory: dict[str, dict[str, Any]] = {}
    if memory_path.is_file():
        try:
            with _sqlite_audit_connection(memory_path) as connection:
                columns = {
                    str(row[1])
                    for row in connection.execute("PRAGMA table_info(conversations)")
                }
                if "id" in columns:
                    count_expr = "message_count" if "message_count" in columns else "0"
                    body_expr = "body" if "body" in columns else "''"
                    query = f"SELECT id, {count_expr}, {body_expr} FROM conversations"
                    for row in connection.execute(
                        query  # noqa: S608 - query uses only fixed schema columns
                    ):
                        memory[str(row[0])] = {
                            "message_count": int(row[1] or 0),
                            "body_sha256": _sha_text(str(row[2] or "")),
                        }
        except sqlite3.DatabaseError as exc:
            raise ContinuityError(f"memory database cannot be audited: {exc}") from exc

    return {
        "version": 2,
        "existing_paths": sorted(existing_paths),
        "protected_files": sorted(set(protected_files)),
        "identities": {
            kind: sorted(set(values)) for kind, values in sorted(identities.items())
        },
        "memory": dict(sorted(memory.items())),
        "sqlite": dict(sorted(sqlite_stores.items())),
    }


def _copy_path(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    if source.is_dir():
        shutil.copytree(source, target, copy_function=shutil.copy2)
    else:
        shutil.copy2(source, target)


def _has_personal_stores(root: Path) -> bool:
    # The catalog, empty notes index, logs and shell snapshots can appear on a
    # fresh launch. None identifies the user's model, workspace or documents.
    return any((root / name).is_file() for name in (
        "models.json", "agents/agents.json", "artifacts/index.json", "user-memory.md",
        "sessions/history.json", "workspaces.json", "pragma/data/projects/workmethods/project.json",
    )) or any((root / "notes").rglob("*.md"))


def check_install_source(root: Path, archive: Path) -> None:
    if _has_personal_stores(root):
        return
    for previous in sorted(archive.glob("install-*/pre-install"), key=lambda path: path.stat().st_mtime,
                           reverse=True):
        if (previous / MANIFEST_NAME).is_file() and _has_personal_stores(previous / SNAPSHOT_DATA_DIR):
            raise ContinuityError(
                f"no personal stores in the install source; earlier verified snapshot: {previous}. "
                "Locate the current data before updating. For an explicitly requested empty environment, "
                "set YUNBAO_ALLOW_EMPTY_INSTALL_SOURCE=1 on this installation only."
            )


def snapshot(root: Path, backup: Path) -> None:
    if backup.exists():
        raise ContinuityError(f"data snapshot already exists: {backup}")
    backup_data = backup / SNAPSHOT_DATA_DIR
    backup_data.mkdir(parents=True)
    manifest = _manifest(root) if root.is_dir() else {
        "version": 2,
        "existing_paths": [],
        "protected_files": [],
        "identities": {},
        "memory": {},
        "sqlite": {},
    }
    for relative in manifest["existing_paths"]:
        _copy_path(root / relative, backup_data / relative)
    copied_manifest = _manifest(backup_data)
    if copied_manifest != manifest:
        raise ContinuityError("data snapshot verification did not match the source")
    _write_json(backup / MANIFEST_NAME, manifest)


def _missing_entries(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    missing: list[str] = []
    for relative in before.get("existing_paths", []):
        if relative not in set(after.get("existing_paths", [])):
            missing.append(f"protected_path\t{relative}")
    for relative in before.get("protected_files", []):
        if relative not in set(after.get("protected_files", [])):
            missing.append(f"protected_file\t{relative}")
    after_identities = after.get("identities", {})
    for kind, values in before.get("identities", {}).items():
        current = set(after_identities.get(kind, []))
        if kind == "session_bg_jobs":
            # The v1.3 migration splits the old undifferentiated ``bg_jobs``
            # list between live jobs and ``legacy_shell_history``. Their list
            # indexes necessarily change, so compare the owning run and stable
            # record hash while retaining Counter multiplicity. This remains
            # compatible with manifests written before the migration.
            def semantic_identity(value: str) -> str:
                parts = value.split("\t")
                if len(parts) < 3:
                    return value
                return f"{parts[0]}\t{parts[-1]}"

            remaining = Counter(semantic_identity(value) for value in current)
            for value in values:
                identity = semantic_identity(value)
                if remaining[identity] <= 0:
                    missing.append(f"{kind}\t{value}")
                else:
                    remaining[identity] -= 1
            continue
        current_ids = {value.split("\t", 1)[0] for value in current}
        for value in values:
            if value not in current:
                # Annotations have a designed retention window (default 3d);
                # an install-window purge of expired rows is cleanup, not
                # data loss. The surviving row's id+hash is still checked.
                if kind == "annotation" and value.split("\t", 1)[0] not in current_ids:
                    continue
                if kind == "annotation" and value.split("\t", 1)[0] in current_ids:
                    missing.append(f"{kind}\t{value}")
                    continue
                missing.append(f"{kind}\t{value}")
    after_memory = after.get("memory", {})
    for run_id, record in before.get("memory", {}).items():
        current = after_memory.get(run_id)
        if current is None:
            missing.append(f"memory_conversation\t{run_id}")
            continue
        if int(current.get("message_count", 0)) < int(record.get("message_count", 0)):
            missing.append(
                f"memory_message_count\t{run_id}\t"
                f"{record.get('message_count', 0)}->{current.get('message_count', 0)}"
            )
            continue
        if (
            int(current.get("message_count", 0))
            == int(record.get("message_count", 0))
            and current.get("body_sha256") != record.get("body_sha256")
        ):
            missing.append(f"memory_body\t{run_id}")
    after_sqlite = after.get("sqlite", {})
    for relative, database in before.get("sqlite", {}).items():
        current_database = after_sqlite.get(relative)
        if not isinstance(current_database, dict):
            missing.append(f"sqlite_database\t{relative}")
            continue
        current_tables = current_database.get("tables", {})
        for table, table_manifest in database.get("tables", {}).items():
            current_table = current_tables.get(table)
            if not isinstance(current_table, dict):
                missing.append(f"sqlite_table\t{relative}\t{table}")
                continue
            current_rows = current_table.get("rows", {})
            mode = str(table_manifest.get("mode") or "stable")
            # Prefer the guard's current policy over the snapshot's recorded
            # mode so rolling tables are honoured even against manifests
            # written by an older guard that labelled them stable.
            current_policy = SQLITE_TABLE_POLICIES.get(relative, {}).get(table)
            if current_policy is not None:
                mode = current_policy[2]
            before_row_count = len(table_manifest.get("rows", {}))
            after_row_count = len(current_rows)
            for identity, record in table_manifest.get("rows", {}).items():
                current = current_rows.get(identity)
                if current is None:
                    # rolling tables (48h pet activity log) may legitimately
                    # prune aged rows during the install window; surviving
                    # rows are still content-checked below, and a table that
                    # lost every row is still treated as data loss.
                    if mode == "rolling" and after_row_count > 0:
                        continue
                    # ActivityStore.performMaintenance retains session blocks for
                    # 90 days. They may cross that boundary after the snapshot.
                    # Require the original row timestamp; old manifests lacking
                    # it stay strict. Keep content checks and whole-table loss
                    # protection, unlike treating every session as rolling data.
                    if (relative == "companion/activity.sqlite" and table == "activity_sessions"
                            and after_row_count > 0):
                        ended = table_manifest.get("retention_end_times", {}).get(identity)
                        if isinstance(ended, (int, float)) and 0 < ended < time.time() - 90 * 86400:
                            continue
                    missing.append(
                        f"sqlite_row\t{relative}\t{table}\t{identity}"
                    )
                    continue
                if mode == "conversation":
                    before_count = int(record.get("message_count", 0))
                    after_count = int(current.get("message_count", 0))
                    if after_count < before_count:
                        missing.append(
                            f"sqlite_message_count\t{relative}\t{table}\t"
                            f"{identity}\t{before_count}->{after_count}"
                        )
                    elif (
                        after_count == before_count
                        and current.get("body_sha256") != record.get("body_sha256")
                    ):
                        missing.append(
                            f"sqlite_body\t{relative}\t{table}\t{identity}"
                        )
                elif current != record:
                    missing.append(
                        f"sqlite_row_content\t{relative}\t{table}\t{identity}"
                    )
    return missing


def verify(root: Path, backup: Path) -> None:
    manifest_path = backup / MANIFEST_NAME
    if not manifest_path.is_file():
        raise ContinuityError(f"data snapshot manifest is missing: {manifest_path}")
    before = _read_json(manifest_path)
    if not isinstance(before, dict) or before.get("version") not in {1, 2}:
        raise ContinuityError("data snapshot manifest is invalid")
    after = _manifest(root) if root.is_dir() else {
        "existing_paths": [],
        "protected_files": [],
        "identities": {},
        "memory": {},
        "sqlite": {},
    }
    missing = _missing_entries(before, after)
    if missing:
        preview = "\n".join(missing[:50])
        suffix = f"\n... and {len(missing) - 50} more" if len(missing) > 50 else ""
        raise ContinuityError(f"user data continuity check failed:\n{preview}{suffix}")


def watch(root: Path, backup: Path, *, seconds: float, interval: float) -> None:
    if seconds < 0 or seconds > 60:
        raise ContinuityError("watch seconds must be between 0 and 60")
    if interval <= 0 or interval > 10:
        raise ContinuityError("watch interval must be between 0 and 10")
    deadline = time.monotonic() + seconds
    verify(root, backup)
    while time.monotonic() < deadline:
        time.sleep(min(interval, max(0.0, deadline - time.monotonic())))
        verify(root, backup)


def restore(root: Path, backup: Path, failed_state: Path) -> None:
    if failed_state.exists():
        raise ContinuityError(f"failed-state destination already exists: {failed_state}")
    manifest_path = backup / MANIFEST_NAME
    backup_data = backup / SNAPSHOT_DATA_DIR
    if not manifest_path.is_file() or not backup_data.is_dir():
        raise ContinuityError("data snapshot is incomplete")
    before = _read_json(manifest_path)
    if not isinstance(before, dict) or before.get("version") not in {1, 2}:
        raise ContinuityError("data snapshot manifest is invalid")

    failed_state.mkdir(parents=True)
    root.mkdir(parents=True, exist_ok=True)
    for relative in PROTECTED_PATHS:
        # Legacy snapshots did not include project data. Keep any current
        # project if there is no corresponding backup to restore.
        if relative == "pragma/data" and relative not in before.get("existing_paths", []):
            continue
        current = root / relative
        if current.exists():
            target = failed_state / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(current), str(target))
    for relative in before.get("existing_paths", []):
        _copy_path(backup_data / relative, root / relative)
    verify(root, backup)


def _is_protected_webview_key(key: str) -> bool:
    return key in WEBVIEW_KEYS or key.startswith(WEBVIEW_KEY_PREFIXES)


def _webview_manifest(root: Path) -> dict[str, Any]:
    entries: dict[str, str] = {}
    monotonic_timestamps: dict[str, str] = {}
    databases: list[str] = []
    if root.is_dir():
        for database in sorted(root.rglob("localstorage.sqlite3")):
            relative = str(database.relative_to(root))
            try:
                with _sqlite_audit_connection(database) as connection:
                    quick_check = connection.execute("PRAGMA quick_check").fetchone()
                    if quick_check is None or str(quick_check[0]).lower() != "ok":
                        raise ContinuityError(
                            f"WebView SQLite integrity check failed: {relative}"
                        )
                    tables = {
                        str(row[0])
                        for row in connection.execute(
                            "SELECT name FROM sqlite_master WHERE type='table'"
                        )
                    }
                    if "ItemTable" not in tables:
                        continue
                    databases.append(relative)
                    for key, value in connection.execute(
                        "SELECT key, value FROM ItemTable"
                    ):
                        normalized_key = str(key)
                        if not _is_protected_webview_key(normalized_key):
                            continue
                        if normalized_key in entries:
                            raise ContinuityError(
                                f"duplicate protected WebView key: {normalized_key}"
                            )
                        entries[normalized_key] = _sha_text(_sqlite_value(value))
                        if normalized_key in WEBVIEW_MONOTONIC_TIMESTAMP_KEYS:
                            text_value = _webview_text_value(value)
                            if text_value is not None:
                                monotonic_timestamps[normalized_key] = text_value
            except sqlite3.DatabaseError as exc:
                raise ContinuityError(
                    f"WebView database cannot be audited ({relative}): {exc}"
                ) from exc
    return {
        "version": 2,
        "root_existed": root.is_dir(),
        "databases": databases,
        "entries": dict(sorted(entries.items())),
        "monotonic_timestamps": dict(sorted(monotonic_timestamps.items())),
    }


def snapshot_webview(root: Path, backup: Path) -> None:
    if backup.exists():
        raise ContinuityError(f"WebView snapshot already exists: {backup}")
    backup.mkdir(parents=True)
    backup_data = backup / SNAPSHOT_DATA_DIR
    before = _webview_manifest(root)
    if root.is_dir():
        shutil.copytree(root, backup_data, copy_function=shutil.copy2)
    else:
        backup_data.mkdir()
    copied = _webview_manifest(backup_data)
    copied["root_existed"] = before["root_existed"]
    if copied != before:
        raise ContinuityError("WebView snapshot verification did not match the source")
    _write_json(backup / MANIFEST_NAME, before)


def verify_webview(root: Path, backup: Path) -> None:
    manifest_path = backup / MANIFEST_NAME
    if not manifest_path.is_file():
        raise ContinuityError(f"WebView snapshot manifest is missing: {manifest_path}")
    before = _read_json(manifest_path)
    if not isinstance(before, dict) or before.get("version") not in {1, 2}:
        raise ContinuityError("WebView snapshot manifest is invalid")
    after = _webview_manifest(root)
    missing: list[str] = []
    if before.get("root_existed") and not after.get("root_existed"):
        missing.append(f"webview_root\t{root}")
    current_entries = after.get("entries", {})
    before_monotonic_timestamps = before.get("monotonic_timestamps", {})
    current_monotonic_timestamps = after.get("monotonic_timestamps", {})
    for key, value_hash in before.get("entries", {}).items():
        current_hash = current_entries.get(key)
        if current_hash is None:
            missing.append(f"webview_key\t{key}")
        elif current_hash != value_hash:
            if key in WEBVIEW_MONOTONIC_TIMESTAMP_KEYS:
                before_timestamp = _webview_timestamp(
                    before_monotonic_timestamps.get(key)
                )
                current_timestamp = _webview_timestamp(
                    current_monotonic_timestamps.get(key)
                )
                if (
                    before_timestamp is not None
                    and current_timestamp is not None
                    and current_timestamp >= before_timestamp
                ):
                    continue
            missing.append(f"webview_value\t{key}")
    if missing:
        preview = "\n".join(missing[:50])
        suffix = f"\n... and {len(missing) - 50} more" if len(missing) > 50 else ""
        raise ContinuityError(
            f"WebView data continuity check failed:\n{preview}{suffix}"
        )


def restore_webview(root: Path, backup: Path, failed_state: Path) -> None:
    if failed_state.exists():
        raise ContinuityError(
            f"failed WebView destination already exists: {failed_state}"
        )
    manifest_path = backup / MANIFEST_NAME
    backup_data = backup / SNAPSHOT_DATA_DIR
    if not manifest_path.is_file() or not backup_data.is_dir():
        raise ContinuityError("WebView snapshot is incomplete")
    before = _read_json(manifest_path)
    if not isinstance(before, dict) or before.get("version") not in {1, 2}:
        raise ContinuityError("WebView snapshot manifest is invalid")
    if root.exists():
        failed_state.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(root), str(failed_state))
    if before.get("root_existed"):
        root.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(backup_data, root, copy_function=shutil.copy2)
    verify_webview(root, backup)


def _safe_root(path: str, label: str) -> Path:
    resolved = Path(path).expanduser().resolve()
    if resolved in (Path("/"), Path.home().resolve()) or len(resolved.parts) < 4:
        raise ContinuityError(f"refusing unsafe {label}: {resolved}")
    return resolved


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    for command in ("snapshot", "verify", "check-install-source"):
        subparser = subparsers.add_parser(command)
        subparser.add_argument("data_root")
        subparser.add_argument("backup_root")
    for command in ("snapshot-webview", "verify-webview"):
        subparser = subparsers.add_parser(command)
        subparser.add_argument("data_root")
        subparser.add_argument("backup_root")
    watch_parser = subparsers.add_parser("watch")
    watch_parser.add_argument("data_root")
    watch_parser.add_argument("backup_root")
    watch_parser.add_argument("--seconds", type=float, default=15.0)
    watch_parser.add_argument("--interval", type=float, default=3.0)
    restore_parser = subparsers.add_parser("restore")
    restore_parser.add_argument("data_root")
    restore_parser.add_argument("backup_root")
    restore_parser.add_argument("failed_state_root")
    restore_webview_parser = subparsers.add_parser("restore-webview")
    restore_webview_parser.add_argument("data_root")
    restore_webview_parser.add_argument("backup_root")
    restore_webview_parser.add_argument("failed_state_root")
    args = parser.parse_args(argv)

    data_root = _safe_root(args.data_root, "data root")
    backup_root = _safe_root(args.backup_root, "backup root")
    if args.command == "check-install-source":
        check_install_source(data_root, backup_root)
    elif args.command == "snapshot":
        snapshot(data_root, backup_root)
    elif args.command == "verify":
        verify(data_root, backup_root)
    elif args.command == "snapshot-webview":
        snapshot_webview(data_root, backup_root)
    elif args.command == "verify-webview":
        verify_webview(data_root, backup_root)
    elif args.command == "watch":
        watch(
            data_root,
            backup_root,
            seconds=args.seconds,
            interval=args.interval,
        )
    elif args.command == "restore":
        failed_state_root = _safe_root(args.failed_state_root, "failed-state root")
        restore(data_root, backup_root, failed_state_root)
    else:
        failed_state_root = _safe_root(args.failed_state_root, "failed-state root")
        restore_webview(data_root, backup_root, failed_state_root)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ContinuityError, OSError, ValueError) as exc:
        print(f"yunbao data continuity: {exc}", file=sys.stderr)
        raise SystemExit(2) from exc
