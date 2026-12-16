from __future__ import annotations

import json
import os
import runpy
import shutil
import sqlite3
import subprocess
import time
from pathlib import Path
from types import SimpleNamespace

import pytest


ROOT = Path(__file__).resolve().parents[3]
GUARD = ROOT / "scripts/yunbao-data-continuity.py"


def _write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _seed_user_data(root: Path) -> None:
    _write_json(
        root / "sessions/history.json",
        [{"run_id": "run_kept", "title": "kept"}],
    )
    _write_json(
        root / "sessions/states/run_kept.json",
        {
            "run_id": "run_kept",
            "messages": [
                {"id": "user_1", "agent": "User", "text": "do it"},
                {"id": "msg_1", "agent": "Agent", "text": "done"},
            ],
            "agent_todos": [{"id": "todo_1", "content": "keep", "status": "done"}],
            "agent_goal": {"id": "goal_1", "content": "ship"},
            "pending_tool_steps": [{"id": "tool_1", "name": "shell", "status": "done"}],
            "verification_report": {"id": "verify_1", "status": "passed"},
        },
    )
    note = root / "notes/kept.md"
    note.parent.mkdir(parents=True)
    note.write_text("kept note", encoding="utf-8")
    version = root / "notes/.versions/kept/1.md"
    version.parent.mkdir(parents=True)
    version.write_text("older note", encoding="utf-8")
    artifact = root / "artifacts/artifact-ONE.html"
    artifact.parent.mkdir(parents=True)
    artifact.write_text("<title>kept artifact</title>", encoding="utf-8")
    _write_json(
        root / "artifacts/index.json",
        [{"id": "ONE", "fileName": artifact.name, "title": "kept artifact"}],
    )
    _write_json(
        root / "annotations/annotations.json",
        {"annotations": [{"id": "ann_1", "run_id": "run_kept", "comment": "keep"}]},
    )
    _write_json(
        root / "workspaces.json",
        {"workspaces": [{"id": "ws_1", "workspace_path": "/project"}]},
    )
    memory = root / "sessions/memory.sqlite"
    with sqlite3.connect(memory) as connection:
        connection.execute(
            "CREATE TABLE conversations (id TEXT PRIMARY KEY, message_count INTEGER, body TEXT)"
        )
        connection.execute(
            "INSERT INTO conversations VALUES (?, ?, ?)",
            ("run_kept", 2, "do it\ndone"),
        )


def _run(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [os.environ.get("YUNBAO_DATA_GUARD_PYTHON", "python3"), str(GUARD), *args],
        check=check,
        capture_output=True,
        text=True,
    )


def test_snapshot_verify_allows_additions_but_rejects_lost_task_content(
    tmp_path: Path,
) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    _seed_user_data(data)

    _run("snapshot", str(data), str(backup))
    _write_json(
        data / "sessions/states/run_new.json",
        {"run_id": "run_new", "messages": [{"id": "new", "text": "new"}]},
    )
    history = json.loads((data / "sessions/history.json").read_text(encoding="utf-8"))
    history.append({"run_id": "run_new", "title": "new"})
    _write_json(data / "sessions/history.json", history)
    _run("verify", str(data), str(backup))

    state_path = data / "sessions/states/run_kept.json"
    state = json.loads(state_path.read_text(encoding="utf-8"))
    state["messages"] = state["messages"][:1]
    _write_json(state_path, state)
    failed = _run("verify", str(data), str(backup), check=False)

    assert failed.returncode != 0
    assert "session_message" in failed.stderr
    assert "msg_1" in failed.stderr


@pytest.mark.parametrize("changed_part", ["document", "observation_requests"])
def test_install_rejects_task_record_content_or_receipt_loss(
    tmp_path: Path, changed_part: str,
) -> None:
    from src import task_notes_store
    from src.task_notes import TaskNoteObservationRequest

    data = tmp_path / "data"
    backup = tmp_path / "backup"
    _seed_user_data(data)
    task_notes_store.append_observation(
        "run_kept",
        TaskNoteObservationRequest.model_validate({
            "request_id": "install-observation", "document_id": None,
            "expected_revision": 0, "text": "测试已过，安装仍未验收。",
            "sources": [], "related_entry_ids": [],
        }),
    )
    record = data / "sessions/task-notes/run_kept.json"
    record.parent.mkdir(parents=True)
    shutil.copy2(task_notes_store.record_path("run_kept"), record)
    original = record.read_bytes()
    _run("snapshot", str(data), str(backup))

    # New records do not change the captured record's identity or content.
    _write_json(data / "sessions/task-notes/run_new.json", {"new": True})
    _run("verify", str(data), str(backup))
    payload = json.loads(original)
    if changed_part == "document":
        payload["document"]["entries"] = []
    else:
        payload["observation_requests"] = {}
    _write_json(record, payload)

    failed = _run("verify", str(data), str(backup), check=False)
    assert failed.returncode != 0
    assert "task_note" in failed.stderr
    assert "run_kept.json" in failed.stderr

    failed_state = tmp_path / "failed-state"
    _run("restore", str(data), str(backup), str(failed_state))
    assert record.read_bytes() == original
    assert (failed_state / "sessions/task-notes/run_kept.json").read_bytes() != original
    _run("verify", str(data), str(backup))


def test_install_preserves_unreadable_task_record_without_silent_replacement(
    tmp_path: Path,
) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    record = data / "sessions/task-notes/run_kept.json"
    record.parent.mkdir(parents=True)
    original = b'{"document": interrupted write'
    record.write_bytes(original)

    _run("snapshot", str(data), str(backup))
    assert (backup / "data/sessions/task-notes/run_kept.json").read_bytes() == original
    _run("verify", str(data), str(backup))
    record.write_text("{}", encoding="utf-8")
    failed = _run("verify", str(data), str(backup), check=False)
    assert failed.returncode != 0
    assert "task_note" in failed.stderr
    _run("restore", str(data), str(backup), str(tmp_path / "failed-state"))
    assert record.read_bytes() == original


def test_install_preserves_task_record_collection_and_legacy_html(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, task_note_material,
) -> None:
    from pydantic import TypeAdapter
    from src import yunbao_artifacts
    from src.task_notes import TaskNoteCollectRequest

    data = tmp_path / "data"
    backup = tmp_path / "backup"
    _seed_user_data(data)
    monkeypatch.setattr(yunbao_artifacts, "ws_artifacts_dir", lambda: data / "artifacts")
    request = TypeAdapter(TaskNoteCollectRequest).validate_python({
        "request_id": "install-collection", "kind": "experience",
        "title": "核销安装差额", "room": "", "experience": {
            "selection_id": "selected-observation",
            "context": task_note_material["selection"]["source"],
            "text": "保留原出处，安装未验证。", "sources": [],
            "origin": "user_selection",
        },
    })
    artifact, _ = yunbao_artifacts.collect_task_notes(request)
    collection = data / "artifacts" / f"task-note-{artifact.id}.json"
    original = collection.read_bytes()
    legacy_html = (data / "artifacts/artifact-ONE.html").read_bytes()
    _run("snapshot", str(data), str(backup))
    _run("verify", str(data), str(backup))
    collection.write_text("{}", encoding="utf-8")
    failed = _run("verify", str(data), str(backup), check=False)
    assert failed.returncode != 0
    assert artifact.id in failed.stderr
    _run("restore", str(data), str(backup), str(tmp_path / "failed-state"))
    assert collection.read_bytes() == original
    assert (data / "artifacts/artifact-ONE.html").read_bytes() == legacy_html
    assert yunbao_artifacts.read_task_note_collection(artifact.id) == artifact
    assert yunbao_artifacts.collect_task_notes(request) == (artifact, False)
    _run("verify", str(data), str(backup))


def test_verify_allows_expired_annotation_purge_during_install(
    tmp_path: Path,
) -> None:
    """Annotations have a retention window (default 3d). An install-window
    purge of expired rows is a designed cleanup, not data loss — the same
    class as the rolling pet activity log. Surviving rows are still checked.
    """
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    _seed_user_data(data)
    annotations = data / "annotations/annotations.json"
    _write_json(
        annotations,
        {
            "annotations": [
                {"id": "ann_old", "run_id": "run_kept", "comment": "expired"},
                {"id": "ann_1", "run_id": "run_kept", "comment": "keep"},
            ]
        },
    )

    _run("snapshot", str(data), str(backup))
    _write_json(
        annotations,
        {"annotations": [{"id": "ann_1", "run_id": "run_kept", "comment": "keep"}]},
    )
    _run("verify", str(data), str(backup))

    # Tampering with a surviving annotation is still rejected.
    _write_json(
        annotations,
        {"annotations": [{"id": "ann_1", "run_id": "run_kept", "comment": "tampered"}]},
    )
    failed = _run("verify", str(data), str(backup), check=False)
    assert failed.returncode != 0
    assert "annotation" in failed.stderr


def test_verify_accepts_lossless_legacy_shell_history_migration(
    tmp_path: Path,
) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    _seed_user_data(data)
    state_path = data / "sessions/states/run_kept.json"
    state = json.loads(state_path.read_text(encoding="utf-8"))
    shell_history = [
        {
            "command": "printf first",
            "status": "completed before structured background jobs",
            "output": "first",
        },
        {
            "command": "printf second",
            "status": "completed before structured background jobs",
            "output": "second",
        },
        {
            "command": "printf third",
            "status": "completed before structured background jobs",
            "output": "third",
        },
    ]
    state["bg_jobs"] = shell_history
    _write_json(state_path, state)

    _run("snapshot", str(data), str(backup))
    state = json.loads(state_path.read_text(encoding="utf-8"))
    # Runtime migration keeps a small live-job tail and moves completed shell
    # records into a separate history bucket. The split changes list indexes,
    # but the semantic records are still byte-for-byte present.
    state["bg_jobs"] = [shell_history[1]]
    state["legacy_shell_history"] = [shell_history[2], shell_history[0]]
    _write_json(state_path, state)

    _run("verify", str(data), str(backup))

    state["legacy_shell_history"] = [shell_history[2]]
    _write_json(state_path, state)
    failed = _run("verify", str(data), str(backup), check=False)
    assert failed.returncode != 0
    assert "session_bg_jobs" in failed.stderr


def test_restore_preserves_failed_state_and_returns_exact_preinstall_data(
    tmp_path: Path,
) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    failed_state = tmp_path / "failed-state"
    _seed_user_data(data)
    original_history = (data / "sessions/history.json").read_bytes()
    original_note = (data / "notes/kept.md").read_bytes()
    _run("snapshot", str(data), str(backup))

    _write_json(data / "sessions/history.json", [])
    (data / "notes/kept.md").unlink()
    _run("restore", str(data), str(backup), str(failed_state))

    assert (failed_state / "sessions/history.json").is_file()
    assert not (failed_state / "notes/kept.md").exists()
    assert (data / "sessions/history.json").read_bytes() == original_history
    assert (data / "notes/kept.md").read_bytes() == original_note
    _run("verify", str(data), str(backup))


def test_installer_enforces_data_snapshot_verify_and_rollback() -> None:
    installer = (ROOT / "scripts/install-macos-app.sh").read_text(encoding="utf-8")

    assert "yunbao-data-continuity.py" in installer
    assert '"$DATA_GUARD" snapshot' in installer
    assert '"$DATA_GUARD" verify' in installer
    assert '"$DATA_GUARD" watch' in installer
    assert '"$DATA_GUARD" restore' in installer
    assert '"$DATA_GUARD" snapshot-webview' in installer
    assert '"$DATA_GUARD" verify-webview' in installer
    assert '"$DATA_GUARD" restore-webview' in installer
    assert "user data continuity check failed" in installer


def test_official_build_runs_data_protection_gate_before_packaging() -> None:
    builder = (ROOT / "scripts/build-macos-app.sh").read_text(encoding="utf-8")

    gate_index = builder.index("verify-data-protection.sh")
    tauri_index = builder.index("corepack pnpm exec tauri build")
    assert gate_index < tauri_index


def test_installer_keeps_preinstall_data_snapshot_outside_temporary_storage(
    tmp_path: Path,
) -> None:
    source = tmp_path / "source/云宝工作台.app"
    main_executable = source / "Contents/MacOS/yunbao-workstation"
    pet_executable = (
        source
        / "Contents/Resources/embedded-pet/云宝桌宠.app/Contents/MacOS/CtyunPet"
    )
    # Reach the simulated copy failure with a valid embedded companion.
    shutil.copytree(
        ROOT / "apps/desktop-pet/Resources",
        pet_executable.parents[1] / "Resources",
    )
    manifest = source / "Contents/Resources/yunbao-build-info.json"
    for executable in (main_executable, pet_executable):
        executable.parent.mkdir(parents=True, exist_ok=True)
        executable.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        executable.chmod(0o755)
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text(
        json.dumps(
            {
                "product": "yunbao-workstation",
                "build_id": "ybw-0123456789ab-0123456789abcdef",
            }
        ),
        encoding="utf-8",
    )

    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    shims = {
        "uname": "#!/bin/sh\necho Darwin\n",
        "codesign": "#!/bin/sh\nexit 0\n",
        "pkill": "#!/bin/sh\nexit 0\n",
        "pgrep": "#!/bin/sh\nexit 1\n",
        "cp": "#!/bin/sh\nexit 1\n",
    }
    for name, body in shims.items():
        shim = fake_bin / name
        shim.write_text(body, encoding="utf-8")
        shim.chmod(0o755)

    home = tmp_path / "home"
    home.mkdir()
    environment = {
        **os.environ,
        "HOME": str(home),
        "PATH": f"{fake_bin}:{os.environ['PATH']}",
        "YUNBAO_INSTALL_PATH": str(tmp_path / "Applications/云宝工作台.app"),
    }
    result = subprocess.run(
        ["bash", str(ROOT / "scripts/install-macos-app.sh"), str(source)],
        check=False,
        capture_output=True,
        text=True,
        env=environment,
    )

    assert result.returncode != 0
    assert "copy failed" in result.stderr
    durable_root = (
        home / "Library/Application Support/yunbao-workstation-backups"
    )
    manifests = list(durable_root.glob("*/pre-install/continuity-manifest.json"))
    assert len(manifests) == 1


def test_restore_keeps_companion_sqlite_wal_records(tmp_path: Path) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    failed_state = tmp_path / "failed-state"
    database = data / "companion/activity.sqlite"
    database.parent.mkdir(parents=True)
    with sqlite3.connect(database) as connection:
        connection.execute(
            "CREATE TABLE activity_events "
            "(id INTEGER PRIMARY KEY, timestamp REAL, event_type TEXT)"
        )
    connection = sqlite3.connect(database)
    try:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA wal_autocheckpoint=0")
        connection.execute(
            "INSERT INTO activity_events VALUES (?, ?, ?)",
            (1, 123.0, "kept-event"),
        )
        connection.commit()
        assert database.with_name(database.name + "-wal").is_file()

        _run("snapshot", str(data), str(backup))
    finally:
        connection.close()

    shutil.rmtree(data / "companion")
    _run("restore", str(data), str(backup), str(failed_state))

    with sqlite3.connect(database) as restored:
        rows = restored.execute(
            "SELECT id, event_type FROM activity_events ORDER BY id"
        ).fetchall()
    assert rows == [(1, "kept-event")]


def test_verify_rejects_deleted_companion_sqlite_rows(tmp_path: Path) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    database = data / "companion/activity.sqlite"
    database.parent.mkdir(parents=True)
    with sqlite3.connect(database) as connection:
        connection.execute(
            "CREATE TABLE activity_events "
            "(id INTEGER PRIMARY KEY, timestamp REAL, event_type TEXT)"
        )
        connection.execute(
            "INSERT INTO activity_events VALUES (?, ?, ?)",
            (1, 123.0, "kept-event"),
        )

    _run("snapshot", str(data), str(backup))
    with sqlite3.connect(database) as connection:
        connection.execute("DELETE FROM activity_events")

    failed = _run("verify", str(data), str(backup), check=False)

    assert failed.returncode != 0
    assert "companion/activity.sqlite" in failed.stderr
    assert "activity_events" in failed.stderr


def test_verify_allows_pruned_rolling_activity_events(tmp_path: Path) -> None:
    """activity_events is a 48h rolling pet log (ActivityStore.pruneEvents).

    The embedded pet may legitimately prune aged rows during an install
    window; verify must accept shrinking to surviving rows while still
    checking that surviving rows keep their content.
    """
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    database = data / "companion/activity.sqlite"
    database.parent.mkdir(parents=True)
    with sqlite3.connect(database) as connection:
        connection.execute(
            "CREATE TABLE activity_events "
            "(id INTEGER PRIMARY KEY, timestamp REAL, event_type TEXT)"
        )
        for row_id in (1, 2, 3):
            connection.execute(
                "INSERT INTO activity_events VALUES (?, ?, ?)",
                (row_id, float(row_id), f"event-{row_id}"),
            )

    _run("snapshot", str(data), str(backup))
    with sqlite3.connect(database) as connection:
        connection.execute("DELETE FROM activity_events WHERE id = 1")

    _run("verify", str(data), str(backup))

    # Surviving rows must still be content-checked.
    with sqlite3.connect(database) as connection:
        connection.execute(
            "UPDATE activity_events SET event_type = 'tampered' WHERE id = 2"
        )
    tampered = _run("verify", str(data), str(backup), check=False)
    assert tampered.returncode != 0
    assert "activity_events" in tampered.stderr


def test_verify_allows_sqlite_checkpoint_to_remove_wal_when_rows_survive(
    tmp_path: Path,
) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    database = data / "companion/activity.sqlite"
    database.parent.mkdir(parents=True)
    with sqlite3.connect(database) as connection:
        connection.execute(
            "CREATE TABLE activity_events "
            "(id INTEGER PRIMARY KEY, timestamp REAL, event_type TEXT)"
        )
    connection = sqlite3.connect(database)
    try:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA wal_autocheckpoint=0")
        connection.execute(
            "INSERT INTO activity_events VALUES (?, ?, ?)",
            (1, 123.0, "kept-event"),
        )
        connection.commit()
        _run("snapshot", str(data), str(backup))
    finally:
        connection.close()

    with sqlite3.connect(database) as connection:
        connection.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    for suffix in ("-wal", "-shm"):
        database.with_name(database.name + suffix).unlink(missing_ok=True)

    _run("verify", str(data), str(backup))


def test_sqlite_audit_reads_wal_committed_after_connection_strategy_selected(
    tmp_path: Path,
    monkeypatch,
) -> None:
    database = tmp_path / "activity.sqlite"
    with sqlite3.connect(database) as connection:
        connection.execute(
            "CREATE TABLE activity_events "
            "(id INTEGER PRIMARY KEY, timestamp REAL, event_type TEXT)"
        )
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    for suffix in ("-wal", "-shm"):
        database.with_name(database.name + suffix).unlink(missing_ok=True)

    guard = runpy.run_path(str(GUARD))
    guard_sqlite = guard["sqlite3"]
    real_connect = guard_sqlite.connect
    writer: list[sqlite3.Connection] = []
    raced = False

    def connect_after_commit(target, *args, **kwargs):
        nonlocal raced
        if not raced and str(database.resolve()) in str(target):
            raced = True
            connection = real_connect(database)
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute(
                "INSERT INTO activity_events VALUES (?, ?, ?)",
                (1, 123.0, "committed-during-audit"),
            )
            connection.commit()
            writer.append(connection)
        return real_connect(target, *args, **kwargs)

    monkeypatch.setattr(guard_sqlite, "connect", connect_after_commit)
    try:
        manifest = guard["_sqlite_manifest"](
            database,
            "companion/activity.sqlite",
        )
    finally:
        for connection in writer:
            connection.close()

    rows = manifest["tables"]["activity_events"]["rows"]
    assert "1" in rows


def test_verify_rejects_deleted_user_agent(tmp_path: Path) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    _write_json(
        data / "agents/agents.json",
        [
            {"id": "clutch-agent", "builtin": True, "name": "云宝助手"},
            {
                "id": "user-researcher",
                "builtin": False,
                "name": "研究助手",
                "markdownDoc": "keep this prompt",
            },
        ],
    )
    _run("snapshot", str(data), str(backup))

    _write_json(
        data / "agents/agents.json",
        [{"id": "clutch-agent", "builtin": True, "name": "云宝助手"}],
    )
    failed = _run("verify", str(data), str(backup), check=False)

    assert failed.returncode != 0
    assert "agent" in failed.stderr
    assert "user-researcher" in failed.stderr


def test_verify_rejects_lost_dispatch_history(tmp_path: Path) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    state_path = data / "sessions/states/run_dispatch.json"
    _write_json(
        state_path,
        {
            "run_id": "run_dispatch",
            "messages": [{"id": "user_1", "agent": "User", "text": "delegate"}],
            "dispatch_log": [
                {
                    "id": "dispatch_1",
                    "target": "Claude Code CLI",
                    "output": "kept subtask result",
                }
            ],
        },
    )
    _run("snapshot", str(data), str(backup))

    _write_json(
        state_path,
        {
            "run_id": "run_dispatch",
            "messages": [{"id": "user_1", "agent": "User", "text": "delegate"}],
            "dispatch_log": [],
        },
    )
    failed = _run("verify", str(data), str(backup), check=False)

    assert failed.returncode != 0
    assert "session_dispatch_log" in failed.stderr
    assert "dispatch_1" in failed.stderr


def test_verify_rejects_lost_explicit_long_term_memory(tmp_path: Path) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    memory_path = data / "cross_session_memory.json"
    _write_json(
        memory_path,
        {
            "entries": [
                {
                    "id": "mem_1",
                    "text": "Never delete task data during an update",
                    "source_run_id": "run_memory",
                }
            ]
        },
    )
    _run("snapshot", str(data), str(backup))

    _write_json(memory_path, {"entries": []})
    failed = _run("verify", str(data), str(backup), check=False)

    assert failed.returncode != 0
    assert "explicit_memory" in failed.stderr
    assert "mem_1" in failed.stderr


def test_watch_rejects_delayed_data_loss_after_initial_health(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = tmp_path / "data"
    backup = tmp_path / "backup"
    note = data / "notes/kept.md"
    note.parent.mkdir(parents=True)
    note.write_text("keep this note", encoding="utf-8")
    _run("snapshot", str(data), str(backup))

    guard = runpy.run_path(str(GUARD))
    watch_globals = guard["watch"].__globals__
    verified = []
    elapsed = 0.0

    def verify_and_record(root: Path, snapshot: Path) -> None:
        guard["verify"](root, snapshot)
        verified.append(root)

    def delete_after_initial_check(_interval: float) -> None:
        nonlocal elapsed
        # Synchronize with the actual initial check, not subprocess startup.
        assert verified == [data]
        note.unlink()
        elapsed = 0.5

    monkeypatch.setitem(watch_globals, "verify", verify_and_record)
    monkeypatch.setitem(watch_globals, "time", SimpleNamespace(
        monotonic=lambda: elapsed, sleep=delete_after_initial_check,
    ))
    with pytest.raises(guard["ContinuityError"], match="user data continuity check failed") as error:
        guard["watch"](data, backup, seconds=0.5, interval=0.05)
    assert "notes/kept.md" in str(error.value)
    failed = _run("watch", str(data), str(backup), "--seconds", "0", check=False)
    assert failed.returncode != 0
    assert "notes/kept.md" in failed.stderr


def test_webview_snapshot_rejects_and_restores_lost_session_preferences(
    tmp_path: Path,
) -> None:
    webview = tmp_path / "WebKit/com.ctyun.yunbao.workstation"
    backup = tmp_path / "backup"
    failed_state = tmp_path / "failed-webview"
    database = (
        webview
        / "WebsiteData/Default/origin/origin/LocalStorage/localstorage.sqlite3"
    )
    database.parent.mkdir(parents=True)
    with sqlite3.connect(database) as connection:
        connection.execute(
            "CREATE TABLE ItemTable "
            "(key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL)"
        )
    connection = sqlite3.connect(database)
    try:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA wal_autocheckpoint=0")
        connection.execute(
            "INSERT INTO ItemTable VALUES (?, ?)",
            ("clutch_session_model_run_kept", "model-kept".encode("utf-16-le")),
        )
        connection.execute(
            "INSERT INTO ItemTable VALUES (?, ?)",
            ("yunbao.noteCommands", "kept-command".encode("utf-16-le")),
        )
        connection.commit()
        _run("snapshot-webview", str(webview), str(backup))
    finally:
        connection.close()

    with sqlite3.connect(database) as connection:
        connection.execute(
            "DELETE FROM ItemTable WHERE key = ?",
            ("clutch_session_model_run_kept",),
        )
    failed = _run("verify-webview", str(webview), str(backup), check=False)

    assert failed.returncode != 0
    assert "clutch_session_model_run_kept" in failed.stderr

    _run("restore-webview", str(webview), str(backup), str(failed_state))
    restored_database = next(webview.rglob("localstorage.sqlite3"))
    with sqlite3.connect(restored_database) as restored:
        keys = {
            str(row[0]) for row in restored.execute("SELECT key FROM ItemTable")
        }
    assert keys == {"clutch_session_model_run_kept", "yunbao.noteCommands"}


@pytest.mark.parametrize("key,value", [
    ("ctyun_handoff_summary", json.dumps({
        "targetRunId": "receiving-task", "continuationRunId": "source-task",
        "summary": "保留固定选材及证据，安装未验收。",
    }, ensure_ascii=False)),
    ("ctyun_handoff_summary", "旧版六节交接正文"),
    ("ctyun_continue_from", "source-task"),
])
@pytest.mark.parametrize("change", ["remove", "overwrite"])
def test_webview_install_preserves_pending_handoff_and_legacy_continuation(
    tmp_path: Path, key: str, value: str, change: str,
) -> None:
    webview = tmp_path / "WebKit/com.ctyun.yunbao.workstation"
    backup = tmp_path / "backup"
    failed_state = tmp_path / "failed-webview"
    database = webview / "WebsiteData/Default/origin/LocalStorage/localstorage.sqlite3"
    database.parent.mkdir(parents=True)
    original = value.encode("utf-16-le")
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB NOT NULL)")
        connection.execute("INSERT INTO ItemTable VALUES (?, ?)", (key, original))
    _run("snapshot-webview", str(webview), str(backup))
    _run("verify-webview", str(webview), str(backup))
    with sqlite3.connect(database) as connection:
        if change == "remove":
            connection.execute("DELETE FROM ItemTable WHERE key = ?", (key,))
        else:
            connection.execute("UPDATE ItemTable SET value = ? WHERE key = ?", (b"", key))
    failed = _run("verify-webview", str(webview), str(backup), check=False)
    assert failed.returncode != 0
    assert key in failed.stderr
    _run("restore-webview", str(webview), str(backup), str(failed_state))
    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT value FROM ItemTable WHERE key = ?", (key,)).fetchone() == (original,)
    _run("verify-webview", str(webview), str(backup))


def test_webview_notes_open_timestamp_may_advance_but_never_regress_or_corrupt(
    tmp_path: Path,
) -> None:
    webview = tmp_path / "WebKit/com.ctyun.yunbao.workstation"
    backup = tmp_path / "backup"
    database = (
        webview
        / "WebsiteData/Default/origin/origin/LocalStorage/localstorage.sqlite3"
    )
    database.parent.mkdir(parents=True)
    with sqlite3.connect(database) as connection:
        connection.execute(
            "CREATE TABLE ItemTable "
            "(key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL)"
        )
        connection.execute(
            "INSERT INTO ItemTable VALUES (?, ?)",
            (
                "yunbao.notesWindow.lastOpenedAt.v1",
                "2026-08-23T14:44:46.466Z".encode("utf-16-le"),
            ),
        )
    _run("snapshot-webview", str(webview), str(backup))

    with sqlite3.connect(database) as connection:
        connection.execute(
            "UPDATE ItemTable SET value = ? WHERE key = ?",
            (
                "2026-08-24T03:11:46.232Z".encode("utf-16-le"),
                "yunbao.notesWindow.lastOpenedAt.v1",
            ),
        )
    _run("verify-webview", str(webview), str(backup))

    with sqlite3.connect(database) as connection:
        connection.execute(
            "UPDATE ItemTable SET value = ? WHERE key = ?",
            (
                "2026-08-22T03:11:46.232Z".encode("utf-16-le"),
                "yunbao.notesWindow.lastOpenedAt.v1",
            ),
        )
    regressed = _run(
        "verify-webview",
        str(webview),
        str(backup),
        check=False,
    )
    assert regressed.returncode != 0
    assert "yunbao.notesWindow.lastOpenedAt.v1" in regressed.stderr

    with sqlite3.connect(database) as connection:
        connection.execute(
            "UPDATE ItemTable SET value = ? WHERE key = ?",
            (
                "not-a-timestamp".encode("utf-16-le"),
                "yunbao.notesWindow.lastOpenedAt.v1",
            ),
        )
    corrupted = _run(
        "verify-webview",
        str(webview),
        str(backup),
        check=False,
    )
    assert corrupted.returncode != 0
    assert "yunbao.notesWindow.lastOpenedAt.v1" in corrupted.stderr


def test_activity_session_expiry_during_install_preserves_other_protections(tmp_path: Path, monkeypatch) -> None:
    guard = runpy.run_path(str(GUARD))
    root = tmp_path / 'data'
    database = root / 'companion/activity.sqlite'
    database.parent.mkdir(parents=True)
    now = time.time()
    with sqlite3.connect(database) as connection:
        connection.execute('CREATE TABLE activity_sessions (id TEXT PRIMARY KEY, end_time REAL, app_name TEXT)')
        connection.executemany('INSERT INTO activity_sessions VALUES (?, ?, ?)', [
            ('old', now - 91 * 86400, 'old-app'),
            ('crossing', now - 90 * 86400 + 10, 'boundary-app'),
            ('fresh', now, 'current-app'),
            ('survivor', now, 'other-app'),
        ])
    before = guard['_manifest'](root)
    with sqlite3.connect(database) as connection:
        connection.execute("DELETE FROM activity_sessions WHERE id IN ('old', 'crossing')")
    after = guard['_manifest'](root)
    monkeypatch.setattr(guard['time'], 'time', lambda: now + 20)
    assert guard['_missing_entries'](before, after) == []
    # The same deletion before the retention boundary is still rejected.
    monkeypatch.setattr(guard['time'], 'time', lambda: now)
    assert any('crossing' in item for item in guard['_missing_entries'](before, after))
    monkeypatch.setattr(guard['time'], 'time', lambda: now + 20)
    with sqlite3.connect(database) as connection:
        connection.execute("UPDATE activity_sessions SET app_name='changed' WHERE id='fresh'")
    assert any('sqlite_row_content' in item for item in guard['_missing_entries'](before, guard['_manifest'](root)))
    with sqlite3.connect(database) as connection:
        connection.execute("DELETE FROM activity_sessions WHERE id='fresh'")
    assert any('\tfresh' in item for item in guard['_missing_entries'](before, guard['_manifest'](root)))
    with sqlite3.connect(database) as connection:
        connection.execute('DELETE FROM activity_sessions')
    missing = guard['_missing_entries'](before, guard['_manifest'](root))
    assert len([item for item in missing if item.startswith('sqlite_row\t')]) == 4
    # Legacy snapshots without the original end-time evidence remain strict.
    before['sqlite']['companion/activity.sqlite']['tables']['activity_sessions'].pop('retention_end_times', None)
    assert any('old' in item for item in guard['_missing_entries'](before, after))


def test_project_data_survives_restore_without_cache_or_prior_parent(tmp_path):
    data, backup = tmp_path / "data", tmp_path / "backup"
    project = Path("pragma/data/projects/workmethods/project.json")
    obj = Path("pragma/data/objects/sha256/ab/test.blob")
    _write_json(data / project, {"revision": 1})
    (data / obj).parent.mkdir(parents=True)
    (data / obj).write_text("fixture expert")
    (data / "pragma/cache").mkdir()
    _run("snapshot", str(data), str(backup))
    assert (backup / "data" / obj).read_text() == "fixture expert"
    assert not (backup / "data/pragma/cache").exists()
    shutil.rmtree(data / "pragma")
    assert _run("verify", str(data), str(backup), check=False).returncode != 0
    _run("restore", str(data), str(backup), str(tmp_path / "failed"))
    assert json.loads((data / project).read_text()) == {"revision": 1}
    assert (data / obj).read_text() == "fixture expert"


def test_empty_install_source_is_checked_against_prior_durable_data(tmp_path):
    data, backups = tmp_path / "data", tmp_path / "backups"
    def check():
        return _run("check-install-source", str(data), str(backups), check=False)
    assert check().returncode == 0
    prior = backups / "install-old/pre-install"
    _seed_user_data(data)
    _run("snapshot", str(data), str(prior))
    assert check().returncode == 0
    shutil.rmtree(data)
    (data / "shell_snapshots").mkdir(parents=True)
    (data / "modelsdev.json").write_text("{}")
    failed = check()
    assert failed.returncode != 0 and "install-old" in failed.stderr
