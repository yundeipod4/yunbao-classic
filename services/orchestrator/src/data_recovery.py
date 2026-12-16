"""Explicit, reviewable recovery of selected legacy Yunbao user data.

The migration is deliberately opt-in and builds a new storage tree from an
immutable backup.  It never treats a non-empty development directory as an
authoritative source and never copies metadata-only sessions into history.
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
from pathlib import Path
from typing import Any

_SAFE_RUN_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_SAFE_ARTIFACT_FILE = re.compile(r"^artifact-[A-Za-z0-9_-]+\.html$")


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_museum_recovery_plan(source_artifacts_root: Path) -> dict[str, Any]:
    """Audit a legacy Yunbao museum without changing either storage root."""

    index_path = source_artifacts_root / "index.json"
    payload = _read_json(index_path)
    if not isinstance(payload, list):
        raise ValueError("legacy museum index must be a JSON list")

    selected: list[dict[str, Any]] = []
    hashes = {"index.json": _sha256(index_path)}
    seen_ids: set[str] = set()
    seen_files: set[str] = set()
    for candidate in payload:
        if not isinstance(candidate, dict):
            raise ValueError("legacy museum index contains an invalid entry")
        artifact_id = str(candidate.get("id") or "").strip()
        file_name = str(candidate.get("fileName") or "").strip()
        if not artifact_id or artifact_id in seen_ids:
            raise ValueError(
                "legacy museum contains a missing or duplicate artifact id"
            )
        if not _SAFE_ARTIFACT_FILE.fullmatch(file_name) or file_name in seen_files:
            raise ValueError("legacy museum contains an unsafe or duplicate file name")
        source = source_artifacts_root / file_name
        if source.parent != source_artifacts_root or not source.is_file():
            raise ValueError(f"legacy museum artifact is missing: {file_name}")
        seen_ids.add(artifact_id)
        seen_files.add(file_name)
        selected.append(dict(candidate))
        hashes[file_name] = _sha256(source)

    return {
        "version": 1,
        "selected_artifacts": selected,
        "source_hashes": dict(sorted(hashes.items())),
    }


def _verify_museum_sources(
    source_artifacts_root: Path,
    plan: dict[str, Any],
) -> None:
    expected = plan.get("source_hashes")
    if not isinstance(expected, dict):
        raise ValueError("museum recovery plan has no source hash manifest")
    for relative, wanted in expected.items():
        if not isinstance(relative, str) or not isinstance(wanted, str):
            raise ValueError("invalid museum source hash entry")
        source = source_artifacts_root / relative
        if source.parent != source_artifacts_root:
            raise ValueError("invalid museum source path")
        if not source.is_file() or _sha256(source) != wanted:
            raise ValueError(f"museum recovery source changed after audit: {relative}")


def _ensure_museum_backup(
    source_artifacts_root: Path,
    backup_root: Path,
    plan: dict[str, Any],
) -> None:
    if not backup_root.exists():
        shutil.copytree(
            source_artifacts_root,
            backup_root,
            copy_function=shutil.copy2,
        )
    _verify_museum_sources(backup_root, plan)
    audit_path = backup_root / "recovery-plan.json"
    if audit_path.is_file() and _read_json(audit_path) != plan:
        raise ValueError("museum recovery backup has a different audit plan")
    if not audit_path.is_file():
        _write_json(audit_path, plan)


def recover_legacy_museum(
    *,
    source_artifacts_root: Path,
    destination_storage_root: Path,
    backup_root: Path,
    plan: dict[str, Any],
) -> dict[str, int]:
    """Copy audited legacy artifacts once into the workstation-owned museum.

    The source remains untouched. Existing identical files are accepted so an
    interrupted recovery can be resumed; any content or index conflict stops
    before an existing artifact is overwritten.
    """

    _verify_museum_sources(source_artifacts_root, plan)
    _ensure_museum_backup(source_artifacts_root, backup_root, plan)
    selected = plan.get("selected_artifacts")
    if not isinstance(selected, list) or not all(
        isinstance(entry, dict) for entry in selected
    ):
        raise ValueError("museum recovery plan has invalid artifacts")

    destination = destination_storage_root / "artifacts"
    destination.mkdir(parents=True, exist_ok=True)
    index_path = destination / "index.json"
    existing_payload = _read_json(index_path) if index_path.is_file() else []
    if not isinstance(existing_payload, list) or not all(
        isinstance(entry, dict) for entry in existing_payload
    ):
        raise ValueError("workstation museum index is invalid")
    existing = [dict(entry) for entry in existing_payload]
    existing_by_id = {str(entry.get("id") or ""): entry for entry in existing}
    existing_by_file = {str(entry.get("fileName") or ""): entry for entry in existing}

    copied = 0
    already_present = 0
    for entry in selected:
        artifact_id = str(entry.get("id") or "")
        file_name = str(entry.get("fileName") or "")
        source = source_artifacts_root / file_name
        target = destination / file_name
        indexed_by_id = existing_by_id.get(artifact_id)
        indexed_by_file = existing_by_file.get(file_name)
        if indexed_by_id is not None and indexed_by_id != entry:
            raise ValueError(f"artifact index conflict for id: {artifact_id}")
        if indexed_by_file is not None and indexed_by_file != entry:
            raise ValueError(f"artifact index conflict for file: {file_name}")
        if target.exists():
            if not target.is_file() or _sha256(target) != _sha256(source):
                raise ValueError(f"artifact content conflict: {file_name}")
            already_present += 1
        else:
            shutil.copy2(source, target)
            copied += 1
        if indexed_by_id is None and indexed_by_file is None:
            existing.append(dict(entry))
            existing_by_id[artifact_id] = existing[-1]
            existing_by_file[file_name] = existing[-1]

    existing.sort(key=lambda item: str(item.get("createdAt") or ""), reverse=True)
    _write_json(index_path, existing)
    return {
        "artifacts": len(selected),
        "copied": copied,
        "already_present": already_present,
    }


def _state_has_user_visible_content(state: dict[str, Any]) -> bool:
    messages = state.get("messages")
    if isinstance(messages, list) and messages:
        return True
    dispatch_log = state.get("dispatch_log")
    return isinstance(dispatch_log, list) and bool(dispatch_log)


def _note_paths(notes_source_root: Path) -> list[str]:
    order_path = notes_source_root / ".note-order-v1.json"
    ordered: list[str] = []
    if order_path.is_file():
        payload = _read_json(order_path)
        values = payload.get("paths", []) if isinstance(payload, dict) else []
        if isinstance(values, list):
            for value in values:
                if not isinstance(value, str) or value in ordered:
                    continue
                candidate = notes_source_root / value
                if candidate.parent == notes_source_root and candidate.is_file():
                    ordered.append(value)
    for path in sorted(notes_source_root.glob("*.md"), key=lambda item: item.name):
        if path.name not in ordered:
            ordered.append(path.name)
    return ordered


def _source_hashes(
    legacy_root: Path,
    notes_source_root: Path,
    selected_session_ids: list[str],
    selected_note_paths: list[str],
) -> dict[str, str]:
    files = [
        legacy_root / "sessions/history.json",
        legacy_root / "workspaces.json",
    ]
    files.extend(
        legacy_root / "sessions/states" / f"{run_id}.json"
        for run_id in selected_session_ids
    )
    files.extend(notes_source_root / path for path in selected_note_paths)
    for hidden in (".note-order-v1.json", ".legacy-workspaces-import-v1.json"):
        candidate = notes_source_root / hidden
        if candidate.is_file():
            files.append(candidate)
    versions = notes_source_root / ".versions"
    if versions.is_dir():
        files.extend(path for path in versions.rglob("*.md") if path.is_file())
    result: dict[str, str] = {}
    for path in files:
        if path.is_relative_to(legacy_root):
            key = f"legacy/{path.relative_to(legacy_root).as_posix()}"
        else:
            key = f"notes/{path.relative_to(notes_source_root).as_posix()}"
        result[key] = _sha256(path)
    return dict(sorted(result.items()))


def build_recovery_plan(
    legacy_root: Path,
    notes_source_root: Path,
) -> dict[str, Any]:
    history_payload = _read_json(legacy_root / "sessions/history.json")
    if not isinstance(history_payload, list):
        raise ValueError("legacy session history must be a JSON list")

    selected_ids: list[str] = []
    selected_records: list[dict[str, Any]] = []
    excluded: dict[str, str] = {}
    for candidate in history_payload:
        if not isinstance(candidate, dict):
            continue
        run_id = str(candidate.get("run_id") or "").strip()
        if not _SAFE_RUN_ID.fullmatch(run_id):
            if run_id:
                excluded[run_id] = "invalid_run_id"
            continue
        state_path = legacy_root / "sessions/states" / f"{run_id}.json"
        if not state_path.is_file():
            excluded[run_id] = "missing_state"
            continue
        state = _read_json(state_path)
        if not isinstance(state, dict) or not _state_has_user_visible_content(state):
            excluded[run_id] = "state_has_no_user_visible_content"
            continue
        selected_ids.append(run_id)
        selected_records.append(dict(candidate))

    selected_notes = _note_paths(notes_source_root)
    return {
        "version": 1,
        "selected_session_ids": selected_ids,
        "selected_session_records": selected_records,
        "excluded_sessions": excluded,
        "selected_note_paths": selected_notes,
        "source_hashes": _source_hashes(
            legacy_root,
            notes_source_root,
            selected_ids,
            selected_notes,
        ),
    }


def verify_recovery_sources(
    legacy_root: Path,
    notes_source_root: Path,
    plan: dict[str, Any],
) -> None:
    expected = plan.get("source_hashes")
    if not isinstance(expected, dict):
        raise ValueError("recovery plan has no source hash manifest")
    for key, wanted in expected.items():
        if not isinstance(key, str) or not isinstance(wanted, str):
            raise ValueError("invalid source hash entry")
        if key.startswith("legacy/"):
            path = legacy_root / key.removeprefix("legacy/")
        elif key.startswith("notes/"):
            path = notes_source_root / key.removeprefix("notes/")
        else:
            raise ValueError(f"invalid recovery source key: {key}")
        if not path.is_file() or _sha256(path) != wanted:
            raise ValueError(f"recovery source changed after audit: {key}")


def _legacy_workspaces(legacy_root: Path) -> dict[str, dict[str, Any]]:
    payload = _read_json(legacy_root / "workspaces.json")
    rows = payload.get("workspaces", []) if isinstance(payload, dict) else []
    if not isinstance(rows, list):
        raise ValueError("legacy workspaces must be a JSON list")
    return {
        str(row.get("id")): dict(row)
        for row in rows
        if isinstance(row, dict) and str(row.get("id") or "").strip()
    }


def _replace_sessions(
    destination: Path,
    legacy_root: Path,
    plan: dict[str, Any],
) -> None:
    sessions = destination / "sessions"
    if sessions.exists():
        shutil.rmtree(sessions)
    states = sessions / "states"
    states.mkdir(parents=True)

    legacy_workspaces = _legacy_workspaces(legacy_root)
    records = plan.get("selected_session_records")
    if not isinstance(records, list):
        raise ValueError("recovery plan has no selected session records")
    normalized_records: list[dict[str, Any]] = []
    for source_record in records:
        if not isinstance(source_record, dict):
            raise ValueError("invalid selected session record")
        run_id = str(source_record.get("run_id") or "")
        workspace_id = str(source_record.get("workspace_id") or "")
        workspace = legacy_workspaces.get(workspace_id, {})
        source_state = legacy_root / "sessions/states" / f"{run_id}.json"
        state = _read_json(source_state)
        if not isinstance(state, dict):
            raise ValueError(f"invalid state for {run_id}")
        state.update(
            {
                "run_id": run_id,
                "workspace_id": workspace_id,
                "workspace_path": str(workspace.get("workspace_path") or ""),
                "conversation_scope": "task",
            }
        )
        _write_json(states / f"{run_id}.json", state)
        record = {
            **source_record,
            "conversation_scope": "task",
            "workspace_path": str(workspace.get("workspace_path") or ""),
        }
        normalized_records.append(record)
    _write_json(sessions / "history.json", normalized_records)


def _replace_notes(
    destination: Path,
    notes_source_root: Path,
    selected_note_paths: list[str],
) -> None:
    notes = destination / "notes"
    if notes.exists():
        shutil.rmtree(notes)
    notes.mkdir(parents=True)
    for relative in selected_note_paths:
        source = notes_source_root / relative
        shutil.copy2(source, notes / relative)
        source_versions = notes_source_root / ".versions" / source.stem
        if source_versions.is_dir():
            shutil.copytree(
                source_versions,
                notes / ".versions" / source.stem,
                copy_function=shutil.copy2,
            )
    for hidden in (".legacy-workspaces-import-v1.json",):
        source = notes_source_root / hidden
        if source.is_file():
            shutil.copy2(source, notes / hidden)
    _write_json(
        notes / ".note-order-v1.json",
        {"version": 1, "paths": selected_note_paths},
    )


def _merge_workspaces(
    destination: Path,
    legacy_root: Path,
    selected_records: list[dict[str, Any]],
) -> int:
    path = destination / "workspaces.json"
    current = _read_json(path) if path.is_file() else {}
    if not isinstance(current, dict):
        raise ValueError("production workspaces must be a JSON object")
    rows = current.get("workspaces", [])
    if not isinstance(rows, list):
        raise ValueError("production workspace list is invalid")
    merged = [dict(row) for row in rows if isinstance(row, dict)]
    by_id = {str(row.get("id") or ""): row for row in merged}
    referenced = {
        str(record.get("workspace_id") or "")
        for record in selected_records
        if str(record.get("workspace_id") or "")
    }
    added = 0
    for workspace_id, candidate in _legacy_workspaces(legacy_root).items():
        if workspace_id not in referenced:
            continue
        existing = by_id.get(workspace_id)
        if existing is not None:
            if existing.get("workspace_path") != candidate.get("workspace_path"):
                raise ValueError(f"workspace id conflict: {workspace_id}")
            continue
        merged.append(candidate)
        by_id[workspace_id] = candidate
        added += 1
    current["workspaces"] = merged
    current.setdefault("repository_groups", [])
    _write_json(path, current)
    return added


def create_recovered_tree(
    *,
    production_backup: Path,
    destination: Path,
    legacy_root: Path,
    notes_source_root: Path,
    plan: dict[str, Any],
) -> dict[str, int]:
    if not production_backup.is_dir():
        raise ValueError("production backup does not exist")
    if destination.exists():
        raise ValueError("recovery destination already exists")
    verify_recovery_sources(legacy_root, notes_source_root, plan)
    shutil.copytree(production_backup, destination, copy_function=shutil.copy2)
    try:
        _replace_sessions(destination, legacy_root, plan)
        note_paths = plan.get("selected_note_paths")
        records = plan.get("selected_session_records")
        if not isinstance(note_paths, list) or not all(
            isinstance(path, str) for path in note_paths
        ):
            raise ValueError("recovery plan has invalid note paths")
        if not isinstance(records, list):
            raise ValueError("recovery plan has invalid session records")
        _replace_notes(destination, notes_source_root, note_paths)
        for name in ("user-memory.md", "user-memory.meta.json"):
            path = destination / name
            if path.exists():
                path.unlink()
        retired_phone_endpoint = destination / "companion" / "phone-endpoint.txt"
        if retired_phone_endpoint.exists():
            retired_phone_endpoint.unlink()
        workspaces_added = _merge_workspaces(
            destination,
            legacy_root,
            [record for record in records if isinstance(record, dict)],
        )
        return {
            "sessions": len(records),
            "notes": len(note_paths),
            "workspaces_added": workspaces_added,
        }
    except Exception:
        shutil.rmtree(destination, ignore_errors=True)
        raise
