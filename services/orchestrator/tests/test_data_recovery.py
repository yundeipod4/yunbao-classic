from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
from pathlib import Path

from src.data_recovery import (build_museum_recovery_plan, build_recovery_plan,
                               create_recovered_tree, recover_legacy_museum)


def _write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def test_conversation_snapshot_recovery_merges_old_and_new_messages(
    tmp_path: Path,
) -> None:
    data_root = tmp_path / "data"
    sessions = data_root / "sessions"
    run_id = "run_merge"
    current_messages = [
        {"id": "new_user", "agent": "User", "text": "你好"},
        {"id": "new_agent", "agent": "云宝助手", "text": "你好"},
    ]
    recovered_messages = [
        {"id": "old_user", "agent": "User", "text": "先阅读文档"},
        {"id": "old_agent", "agent": "云宝助手", "text": "已阅读"},
    ]
    _write_json(
        sessions / "history.json",
        [{"run_id": run_id, "title": "历史任务", "conversation_scope": "task"}],
    )
    _write_json(
        sessions / f"states/{run_id}.json",
        {"run_id": run_id, "status": "idle", "messages": current_messages},
    )
    snapshot_memory = tmp_path / "snapshot-memory.sqlite"
    with sqlite3.connect(snapshot_memory) as connection:
        connection.execute(
            "CREATE TABLE conversations "
            "(id TEXT PRIMARY KEY, title TEXT, message_count INTEGER, full_json TEXT)"
        )
        connection.execute(
            "INSERT INTO conversations VALUES (?, ?, ?, ?)",
            (
                run_id,
                "历史任务",
                len(recovered_messages),
                json.dumps({"run_id": run_id, "messages": recovered_messages}),
            ),
        )

    script = (
        Path(__file__).resolve().parents[3]
        / "scripts/recover-conversation-from-memory-snapshot.py"
    )
    result = subprocess.run(
        [
            sys.executable,
            str(script),
            "--data-root",
            str(data_root),
            "--snapshot-memory",
            str(snapshot_memory),
            "--run-id",
            run_id,
        ],
        check=True,
        capture_output=True,
        text=True,
    )

    assert '"merged_messages": 4' in result.stdout
    state = json.loads(
        (sessions / f"states/{run_id}.json").read_text(encoding="utf-8")
    )
    assert [message["id"] for message in state["messages"]] == [
        "old_user",
        "old_agent",
        "new_user",
        "new_agent",
    ]
    with sqlite3.connect(sessions / "memory.sqlite") as connection:
        row = connection.execute(
            "SELECT title, message_count, full_json FROM conversations WHERE id=?",
            (run_id,),
        ).fetchone()
    assert row is not None
    assert row[0] == "历史任务"
    assert row[1] == 4


def test_recovery_plan_selects_only_sessions_with_user_visible_content(
    tmp_path: Path,
) -> None:
    legacy = tmp_path / "clutch"
    _write_json(
        legacy / "sessions/history.json",
        [
            {"run_id": "run_chat", "title": "chat", "workspace_id": "ws_old"},
            {"run_id": "run_terminal", "title": "terminal", "workspace_id": "ws_old"},
            {"run_id": "run_empty_state", "title": "empty", "workspace_id": "ws_old"},
            {"run_id": "run_missing", "title": "missing", "workspace_id": "ws_old"},
        ],
    )
    _write_json(
        legacy / "sessions/states/run_chat.json",
        {"run_id": "run_chat", "messages": [{"agent": "User", "text": "hello"}]},
    )
    _write_json(
        legacy / "sessions/states/run_terminal.json",
        {"run_id": "run_terminal", "messages": [], "dispatch_log": [{"id": "d1"}]},
    )
    _write_json(
        legacy / "sessions/states/run_empty_state.json",
        {"run_id": "run_empty_state", "messages": [], "dispatch_log": []},
    )
    _write_json(
        legacy / "workspaces.json",
        {
            "workspaces": [
                {"id": "ws_old", "workspace_path": "/projects/old", "name": "old"}
            ],
            "active_id": "ws_old",
        },
    )
    notes = tmp_path / "notes"
    notes.mkdir()
    (notes / "one.md").write_text("one", encoding="utf-8")
    _write_json(notes / ".note-order-v1.json", {"version": 1, "paths": ["one.md"]})

    plan = build_recovery_plan(legacy, notes)

    assert plan["selected_session_ids"] == ["run_chat", "run_terminal"]
    assert plan["excluded_sessions"] == {
        "run_empty_state": "state_has_no_user_visible_content",
        "run_missing": "missing_state",
    }
    assert plan["selected_note_paths"] == ["one.md"]


def test_recovered_tree_replaces_g1_domains_and_preserves_product_settings(
    tmp_path: Path,
) -> None:
    production_backup = tmp_path / "production-backup"
    legacy = tmp_path / "clutch"
    notes = tmp_path / "dev-notes"
    destination = tmp_path / "recovered"

    _write_json(production_backup / "preferences/preferences.json", {"theme": "cloud"})
    _write_json(
        production_backup / "sessions/history.json",
        [{"run_id": "run_g1", "title": "G1"}],
    )
    _write_json(production_backup / "sessions/states/run_g1.json", {"messages": []})
    (production_backup / "notes").mkdir(parents=True)
    (production_backup / "notes/g1.md").write_text("g1", encoding="utf-8")
    (production_backup / "user-memory.md").write_text("g1 memory", encoding="utf-8")
    (production_backup / "companion").mkdir(parents=True)
    (production_backup / "companion/phone-endpoint.txt").write_text(
        "http://phone.invalid",
        encoding="utf-8",
    )
    _write_json(
        production_backup / "workspaces.json",
        {
            "workspaces": [
                {
                    "id": "ws_current",
                    "workspace_path": "/projects/current",
                    "name": "current",
                }
            ],
            "active_id": "ws_current",
            "repository_groups": [],
        },
    )

    _write_json(
        legacy / "sessions/history.json",
        [{"run_id": "run_chat", "title": "legacy", "workspace_id": "ws_old"}],
    )
    _write_json(
        legacy / "sessions/states/run_chat.json",
        {
            "run_id": "run_chat",
            "status": "idle",
            "messages": [{"agent": "User", "text": "legacy message"}],
        },
    )
    _write_json(
        legacy / "workspaces.json",
        {
            "workspaces": [
                {"id": "ws_old", "workspace_path": "/projects/old", "name": "old"}
            ],
            "active_id": "ws_old",
            "repository_groups": [],
        },
    )

    notes.mkdir()
    (notes / "one.md").write_text("restored note", encoding="utf-8")
    version = notes / ".versions/one/1000.md"
    version.parent.mkdir(parents=True)
    version.write_text("older note", encoding="utf-8")
    _write_json(notes / ".note-order-v1.json", {"version": 1, "paths": ["one.md"]})
    _write_json(notes / ".legacy-workspaces-import-v1.json", {"version": 1})

    plan = build_recovery_plan(legacy, notes)
    result = create_recovered_tree(
        production_backup=production_backup,
        destination=destination,
        legacy_root=legacy,
        notes_source_root=notes,
        plan=plan,
    )

    assert json.loads(
        (destination / "preferences/preferences.json").read_text(encoding="utf-8")
    ) == {"theme": "cloud"}
    history = json.loads(
        (destination / "sessions/history.json").read_text(encoding="utf-8")
    )
    assert [item["run_id"] for item in history] == ["run_chat"]
    state = json.loads(
        (destination / "sessions/states/run_chat.json").read_text(encoding="utf-8")
    )
    assert state["workspace_id"] == "ws_old"
    assert state["workspace_path"] == "/projects/old"
    assert state["conversation_scope"] == "task"
    assert not (destination / "sessions/states/run_g1.json").exists()
    assert not (destination / "notes/g1.md").exists()
    assert (destination / "notes/one.md").read_text(encoding="utf-8") == "restored note"
    assert (destination / "notes/.versions/one/1000.md").is_file()
    assert not (destination / "user-memory.md").exists()
    assert not (destination / "companion/phone-endpoint.txt").exists()
    workspaces = json.loads(
        (destination / "workspaces.json").read_text(encoding="utf-8")
    )
    assert workspaces["active_id"] == "ws_current"
    assert [item["id"] for item in workspaces["workspaces"]] == ["ws_current", "ws_old"]
    assert result == {"sessions": 1, "notes": 1, "workspaces_added": 1}


def test_legacy_museum_recovery_is_backed_up_verified_and_idempotent(
    tmp_path: Path,
) -> None:
    source = tmp_path / "legacy-artifacts"
    destination = tmp_path / "workstation"
    backup = tmp_path / "recovery-backup"
    source.mkdir()
    first_html = source / "artifact-ONE.html"
    second_html = source / "artifact-TWO.html"
    first_html.write_text("<!doctype html><title>one</title>", encoding="utf-8")
    second_html.write_text("<!doctype html><title>two</title>", encoding="utf-8")
    _write_json(
        source / "index.json",
        [
            {
                "id": "ONE",
                "title": "One",
                "fileName": first_html.name,
                "createdAt": "2026-07-16T15:58:49Z",
                "modeRaw": "direct_api",
            },
            {
                "id": "TWO",
                "title": "Two",
                "fileName": second_html.name,
                "createdAt": "2026-07-15T13:48:06Z",
                "modeRaw": "direct_api",
            },
        ],
    )

    plan = build_museum_recovery_plan(source)
    result = recover_legacy_museum(
        source_artifacts_root=source,
        destination_storage_root=destination,
        backup_root=backup,
        plan=plan,
    )

    assert result == {"artifacts": 2, "copied": 2, "already_present": 0}
    assert (backup / "index.json").read_bytes() == (source / "index.json").read_bytes()
    assert (backup / first_html.name).read_bytes() == first_html.read_bytes()
    assert (
        json.loads((backup / "recovery-plan.json").read_text(encoding="utf-8")) == plan
    )
    assert (
        destination / "artifacts" / first_html.name
    ).read_bytes() == first_html.read_bytes()
    recovered_index = json.loads(
        (destination / "artifacts/index.json").read_text(encoding="utf-8")
    )
    assert [entry["id"] for entry in recovered_index] == ["ONE", "TWO"]

    second_result = recover_legacy_museum(
        source_artifacts_root=source,
        destination_storage_root=destination,
        backup_root=backup,
        plan=plan,
    )
    assert second_result == {"artifacts": 2, "copied": 0, "already_present": 2}


def test_legacy_museum_recovery_stops_on_destination_content_conflict(
    tmp_path: Path,
) -> None:
    source = tmp_path / "legacy-artifacts"
    destination = tmp_path / "workstation"
    source.mkdir()
    artifact = source / "artifact-ONE.html"
    artifact.write_text("source", encoding="utf-8")
    _write_json(
        source / "index.json",
        [
            {
                "id": "ONE",
                "title": "One",
                "fileName": artifact.name,
                "createdAt": "2026-07-16T15:58:49Z",
                "modeRaw": "direct_api",
            }
        ],
    )
    target = destination / "artifacts" / artifact.name
    target.parent.mkdir(parents=True)
    target.write_text("different", encoding="utf-8")

    plan = build_museum_recovery_plan(source)
    try:
        recover_legacy_museum(
            source_artifacts_root=source,
            destination_storage_root=destination,
            backup_root=tmp_path / "backup",
            plan=plan,
        )
    except ValueError as exc:
        assert "artifact content conflict" in str(exc)
    else:
        raise AssertionError("content conflict must stop museum recovery")
