import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src import main, task_notes_store
from src.annotation_store import create_annotation, list_annotations
from src.run_state_store import load_run_state, save_run_state
from src.state import initial_state
from src.task_notes import TaskNoteError, TaskNoteObservationRequest, TaskNoteUpdateMeasurement, TaskNoteUpdateRequest
from test_pragma_runtime_source import native_source

client = TestClient(main.app)


@pytest.fixture
def native_recorded_task(native_source, monkeypatch):
    from src import pragma_task_host

    _, record, _ = native_source
    source = {"execution": {"executionId": "original-execution", "status": "succeeded"}}

    async def read(run_id, **kwargs):
        assert run_id == record["run_id"]
        return source

    monkeypatch.setattr(pragma_task_host, "read_runtime_source", read)
    document, _, _ = task_notes_store.append_observation(record["run_id"], TaskNoteObservationRequest(
        request_id="native-observation", document_id=None, expected_revision=0,
        text="恢复记录不代表恢复任务执行", sources=[], related_entry_ids=[],
    ))
    return record, document, source


@pytest.mark.parametrize("entry", ["single", "tree"])
def test_native_delete_and_joint_restore_keep_original_identity_without_classic_state(native_recorded_task, tmp_path, entry):
    from src import run_history

    record, document, _ = native_recorded_task
    run_id = record["run_id"]
    assert client.delete(f"/api/runs/{run_id}").status_code == 409
    original = task_notes_store.snapshot_for_recovery(run_id)
    confirmation = clear_payload(document)["task_notes_confirmation"]
    result = (client.request("DELETE", f"/api/runs/{run_id}", json=confirmation) if entry == "single" else
              client.post("/api/sessions/tree/delete", json={"run_id": run_id, "task_notes_confirmations": {run_id: confirmation}}))
    assert result.status_code == 200, result.text
    assert run_history.get_run_record(run_id) is None and task_notes_store.load(run_id) is None
    backups = list((tmp_path / "recovery/clear-messages" / run_id).glob("*.task-notes.json"))
    assert len(backups) == 1, "Native record deletion must have an original-owner recovery archive"
    archive = backups[0].with_name(backups[0].name.replace(".task-notes.json", ".json"))
    run_history.upsert_session({**record, "run_id": "other-owner"})
    with pytest.raises(TaskNoteError, match="原 Mission 已属于其他任务"):
        main._restore_chat_archive(archive, None)
    assert task_notes_store.load(run_id) is None
    run_history.delete_session("other-owner")
    for _ in range(2):
        restored = main._restore_chat_archive(archive, None)
        assert restored["state"] is None
        assert run_history.get_run_record(run_id) == record
        assert task_notes_store.snapshot_for_recovery(run_id) == original
        assert load_run_state(run_id) is None and run_id not in main._run_states
    run_history.update_run_record(run_id, {"title": "保留新任务信息"})
    with pytest.raises(TaskNoteError, match="新会话元数据"):
        main._restore_chat_archive(archive, None)
    assert run_history.get_run_record(run_id)["title"] == "保留新任务信息"


@pytest.mark.parametrize("owner", ["record", "index"])
def test_native_partial_recovery_retries_same_archive(native_recorded_task, tmp_path, monkeypatch, owner):
    from src import run_history

    record, document, _ = native_recorded_task
    run_id = record["run_id"]
    result = client.request("DELETE", f"/api/runs/{run_id}", json=clear_payload(document)["task_notes_confirmation"])
    assert result.status_code == 200, result.text
    archive = next(path for path in (tmp_path / "recovery/clear-messages" / run_id).glob("*.json")
                   if not path.name.endswith(".task-notes.json"))
    module, method = (task_notes_store, "restore_recovery") if owner == "record" else (run_history, "upsert_session")
    original = getattr(module, method)
    calls = 0

    def fail_once(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise OSError("restore owner unavailable")
        return original(*args, **kwargs)

    monkeypatch.setattr(module, method, fail_once)
    with pytest.raises(TaskNoteError, match="恢复未完成") as error:
        main._restore_chat_archive(archive, None)
    assert str(archive) in str(error.value)
    main._restore_chat_archive(archive, None)
    assert task_notes_store.load(run_id) == document
    assert run_history.get_run_record(run_id) == record
    assert load_run_state(run_id) is None


@pytest.mark.parametrize("failure", ["backup", "index"])
def test_native_delete_failure_preserves_record_and_index(native_recorded_task, monkeypatch, failure):
    from src import run_history

    record, document, _ = native_recorded_task
    if failure == "backup":
        original_replace = Path.replace

        def fail_companion(path, target):
            if str(target).endswith(".task-notes.json"):
                raise OSError("recovery disk full")
            return original_replace(path, target)

        monkeypatch.setattr(Path, "replace", fail_companion)
    else:
        def fail_index(run_id):
            raise OSError("index write failed")
        monkeypatch.setattr(run_history, "delete_session", fail_index)
    result = client.request("DELETE", f"/api/runs/{record['run_id']}", json=clear_payload(document)["task_notes_confirmation"])
    assert result.status_code >= 500
    assert task_notes_store.load(record["run_id"]) == document
    assert run_history.get_run_record(record["run_id"]) == record
    assert load_run_state(record["run_id"]) is None


@pytest.mark.parametrize("mode", ["running", "waiting", "active-host"])
def test_native_delete_requires_original_execution_to_be_idle(native_recorded_task, monkeypatch, mode):
    from src import pragma_task_host, run_history

    record, document, source = native_recorded_task
    if mode == "active-host":
        monkeypatch.setitem(pragma_task_host.active_hosts, record["run_id"], object())
    else:
        source["execution"]["status"] = mode
    result = client.request("DELETE", f"/api/runs/{record['run_id']}", json=clear_payload(document)["task_notes_confirmation"])
    assert result.status_code == 409, result.text
    assert task_notes_store.load(record["run_id"]) == document
    assert run_history.get_run_record(record["run_id"]) == record


@pytest.fixture
def recorded_task():
    state = initial_state("run-recorded")
    state["workspace_path"] = "/project/a"
    state["messages"] = [{"id": "message-1", "agent": "User", "text": "保留过程证据"}]
    save_run_state(state)
    main._run_states[state["run_id"]] = state
    document, _, _ = task_notes_store.append_observation(
        state["run_id"], TaskNoteObservationRequest(
            request_id="manual-1", document_id=None, expected_revision=0,
            text="人工确认安装尚未验证", sources=[], related_entry_ids=[],
        ),
    )
    annotation = create_annotation(
        workspace="/project/a", source_type="message", run_id=state["run_id"],
        message_id="message-1", quote="过程证据", comment="请保留失败记录",
    )
    return state, document, annotation


def clear_payload(document=None):
    payload = {"action": "clear_messages", "confirmed": True,
               "expected_message_count": 1, "expected_terminal_log_count": 0}
    if document is not None:
        payload["task_notes_confirmation"] = {
            "document_id": document.id, "revision": document.revision,
            "entry_count": len(document.entries), "observation_count": 1,
        }
    return payload


def send_clear(payload):
    with client.websocket_connect("/ws/runs/run-recorded") as ws:
        ws.receive_json()
        ws.send_json(payload)


def test_old_clear_confirmation_cannot_delete_new_product_record(recorded_task):
    state, document, annotation = recorded_task
    send_clear(clear_payload())
    assert load_run_state(state["run_id"]) == state
    assert task_notes_store.load(state["run_id"]) == document
    assert list_annotations(workspace="/project/a") == [annotation]


def test_clear_saves_joint_recovery_before_removing_active_data(recorded_task, tmp_path):
    state, document, annotation = recorded_task
    send_clear(clear_payload(document))
    assert load_run_state(state["run_id"])["messages"] == []
    assert task_notes_store.load(state["run_id"]) is None
    assert list_annotations(workspace="/project/a") == []
    recovery = list((tmp_path / "recovery/clear-messages/run-recorded").glob("*.task-notes.json"))
    assert len(recovery) == 1
    companion = json.loads(recovery[0].read_text())
    assert companion["task_notes"]["document"] == document.model_dump(mode="json")
    assert companion["annotations"] == [annotation]
    assert companion["task_notes"]["observation_requests"]["manual-1"]["entry_id"] == document.entries[0].id


def measured_record(document):
    request = TaskNoteUpdateRequest(request_id="measured", document_id=document.id,
                                    expected_revision=document.revision, model_id="chosen", range=None, entry_ids=None)
    updated = document.model_copy(update={"revision": document.revision + 1, "last_update_request_id": request.request_id})
    measurement = TaskNoteUpdateMeasurement(request_id=request.request_id, document_id=document.id,
        revision=updated.revision, measured={"requests": [{
            "id": "http-request", "sequence": 1, "provider": "custom", "model": "chosen",
            "purpose": "task_record_update", "status": "completed", "attempts": [{
                "number": 1, "transport": "json", "startedAt": "2026-09-16T12:00:00Z",
                "elapsedMs": 12.0, "status": "completed", "usage": None,
            }],
        }], "omitted": 0, "incomplete": 0})
    return task_notes_store.save(updated, document.id, document.revision, update_request=request, update_measurement=measurement)


def test_saved_measurement_follows_original_read_and_joint_recovery(recorded_task, tmp_path):
    state, document, _ = recorded_task
    document = measured_record(document)
    original = task_notes_store.record_path(state["run_id"]).read_bytes()
    public = client.get(f"/api/yunbao/task-notes/{state['run_id']}").json()
    assert public["last_update_measurement"]["revision"] == document.revision
    assert public["last_update_measurement"]["measured"]["requests"][0]["attempts"][0]["usage"] is None
    assert task_notes_store.record_path(state["run_id"]).read_bytes() == original
    send_clear(clear_payload(document))
    recovery = next((tmp_path / "recovery/clear-messages/run-recorded").glob("*.task-notes.json"))
    payload = json.loads(recovery.read_text())["task_notes"]
    assert payload == json.loads(original)
    task_notes_store.validate_recovery_payload(state["run_id"], payload)
    task_notes_store._write_payload(state["run_id"], payload)
    assert task_notes_store.read_view(state["run_id"])["last_update_measurement"] == public["last_update_measurement"]


@pytest.mark.parametrize("damage", ["request_id", "document_id", "revision", "private_body", "negative_usage"])
def test_invalid_measurement_preserves_original_file(recorded_task, damage):
    state, document, _ = recorded_task
    measured_record(document)
    path = task_notes_store.record_path(state["run_id"])
    payload = json.loads(path.read_text())
    receipt = payload["last_update_measurement"]
    if damage in {"request_id", "document_id"}:
        receipt[damage] = "mismatch"
    elif damage == "revision":
        receipt[damage] = 999
    elif damage == "private_body":
        receipt["measured"]["requests"][0]["prompt"] = "must not escape recovery"
    else:
        receipt["measured"]["requests"][0]["attempts"][0]["usage"] = {"format": "openai", "inputTokens": -1}
    path.write_text(json.dumps(payload))
    original = path.read_bytes()
    with pytest.raises(TaskNoteError, match="原文件已保留"):
        task_notes_store.read_view(state["run_id"])
    assert path.read_bytes() == original


def test_joint_archive_failure_does_not_clear_any_owner(recorded_task, monkeypatch):
    state, document, annotation = recorded_task
    original = Path.replace
    def fail_companion(path, target):
        if str(target).endswith(".task-notes.json"):
            raise OSError("recovery disk full")
        return original(path, target)
    monkeypatch.setattr(Path, "replace", fail_companion)
    send_clear(clear_payload(document))
    assert load_run_state(state["run_id"]) == state
    assert task_notes_store.load(state["run_id"]) == document
    assert list_annotations(workspace="/project/a") == [annotation]


def test_state_commit_failure_restores_message_record_and_comments(recorded_task, monkeypatch):
    state, document, annotation = recorded_task
    original = main._commit_run_state
    def fail_clear(run_id, candidate):
        if candidate["messages"] == []:
            # Match commit_run_state's real ordering: memory changes before IO.
            main._run_states[run_id] = candidate
            raise OSError("state save failed")
        return original(run_id, candidate)
    monkeypatch.setattr(main, "_commit_run_state", fail_clear)
    send_clear(clear_payload(document))
    assert main._run_states[state["run_id"]] == state
    assert load_run_state(state["run_id"]) == state
    assert task_notes_store.load(state["run_id"]) == document
    assert list_annotations(workspace="/project/a") == [annotation]


def test_old_delete_request_cannot_skip_record_confirmation(recorded_task):
    state, document, annotation = recorded_task
    response = client.delete("/api/runs/run-recorded")
    assert response.status_code == 409
    assert load_run_state(state["run_id"]) == state
    assert task_notes_store.load(state["run_id"]) == document
    assert list_annotations(workspace="/project/a") == [annotation]


def test_running_task_is_not_cleared(recorded_task):
    state, document, _ = recorded_task
    state["status"] = "running"
    save_run_state(state)
    main._run_states[state["run_id"]] = state
    send_clear(clear_payload(document))
    assert load_run_state(state["run_id"]) == state
    assert task_notes_store.load(state["run_id"]) == document


def test_explicit_maintenance_restore_updates_disk_memory_and_manual_receipts(recorded_task, tmp_path):
    state, document, annotation = recorded_task
    # Read provenance follows the original run archive, never a second Skill log.
    read = {"key": "skills/review", "path": "/skills/review/SKILL.md",
            "readAt": "2026-09-17T00:00:00Z", "declaredVersion": None,
            "bodyCharacters": 123, "source": "registered_skill_file"}
    state["messages"].append({"id": "assistant-1", "agent": "Assistant", "text": "",
                              "turnId": "message-1", "toolSteps": [{"id": "read-1",
                                  "tool": "read_skill", "status": "completed", "skillRead": read}]})
    save_run_state(state)
    send_clear({**clear_payload(document), "expected_message_count": 2})
    path = next(path for path in (tmp_path / "recovery/clear-messages/run-recorded").glob("*.json") if not path.name.endswith(".task-notes.json"))
    cleared = load_run_state(state["run_id"])
    archive = main._restore_chat_archive(path, cleared)
    assert archive["has_companion"]
    assert load_run_state(state["run_id"]) == state
    assert main._run_states[state["run_id"]] == state
    public = client.get(f"/api/yunbao/task-notes/{state['run_id']}/diagnostics").json()
    tools = [source for source in public["sources"] if source["key"]["kind"] == "tool"]
    assert tools[0]["data"]["skillRead"] == read
    assert task_notes_store.load(state["run_id"]) == document
    assert list_annotations(workspace="/project/a") == [annotation]
    assert task_notes_store.snapshot_for_recovery(state["run_id"])["observation_requests"]["manual-1"]


def test_restore_refuses_new_state_or_new_observations(recorded_task, tmp_path):
    from src.task_notes import TaskNoteError

    state, document, _ = recorded_task
    send_clear(clear_payload(document))
    path = next(path for path in (tmp_path / "recovery/clear-messages/run-recorded").glob("*.json") if not path.name.endswith(".task-notes.json"))
    cleared = load_run_state(state["run_id"])
    next_state = dict(cleared, messages=[{"id": "new", "agent": "User", "text": "新的任务内容"}])
    save_run_state(next_state)
    main._run_states[state["run_id"]] = next_state
    with pytest.raises(TaskNoteError, match="新会话内容"):
        main._restore_chat_archive(path, cleared)
    assert load_run_state(state["run_id"]) == next_state


def test_restore_checks_new_manual_record_before_restoring_chat(recorded_task, tmp_path):
    from src.task_notes import TaskNoteError

    state, document, _ = recorded_task
    send_clear(clear_payload(document))
    cleared = load_run_state(state["run_id"])
    path = next(path for path in (tmp_path / "recovery/clear-messages/run-recorded").glob("*.json") if not path.name.endswith(".task-notes.json"))
    new_document, _, _ = task_notes_store.append_observation(
        state["run_id"], TaskNoteObservationRequest(
            request_id="new-observation", document_id=None, expected_revision=0,
            text="清空后新的人工记录", sources=[], related_entry_ids=[],
        ),
    )
    with pytest.raises(TaskNoteError):
        main._restore_chat_archive(path, cleared)
    assert load_run_state(state["run_id"]) == cleared
    assert main._run_states[state["run_id"]] == cleared
    assert task_notes_store.load(state["run_id"]) == new_document


def test_confirmed_delete_keeps_joint_backup_and_can_restore(recorded_task, tmp_path):
    state, document, annotation = recorded_task
    response = client.request("DELETE", "/api/runs/run-recorded", json=clear_payload(document)["task_notes_confirmation"])
    assert response.status_code == 200
    assert task_notes_store.load(state["run_id"]) is None
    assert load_run_state(state["run_id"]) is None
    assert state["run_id"] not in main._run_states
    path = next(path for path in (tmp_path / "recovery/clear-messages/run-recorded").glob("*.json") if not path.name.endswith(".task-notes.json"))
    main._restore_chat_archive(path, None)
    assert load_run_state(state["run_id"]) == state
    assert task_notes_store.load(state["run_id"]) == document
    assert list_annotations(workspace="/project/a") == [annotation]


def test_session_index_delete_failure_restores_files_and_manual_record(recorded_task, monkeypatch):
    from src import run_history

    state, document, annotation = recorded_task
    run_history.upsert_session({"run_id": state["run_id"], "title": "保留观察"})
    def fail_index_delete(run_id):
        raise OSError("session index write failed")

    monkeypatch.setattr(run_history, "delete_session", fail_index_delete)
    response = client.request(
        "DELETE", "/api/runs/run-recorded",
        json=clear_payload(document)["task_notes_confirmation"],
    )
    assert response.status_code >= 500
    assert load_run_state(state["run_id"]) == state
    assert task_notes_store.load(state["run_id"]) == document
    assert list_annotations(workspace="/project/a") == [annotation]
    assert any(row["run_id"] == state["run_id"] for row in run_history.list_runs())


def test_legacy_archive_without_companion_is_explicitly_limited(tmp_path):
    from src.run_state_store import read_clear_archive

    path = tmp_path / "recovery/clear-messages/run-old/old.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps(initial_state("run-old")))
    result = read_clear_archive(path)
    assert result["has_companion"] is False
    assert result["task_notes"] is None
    assert result["annotations"] == []


def test_partial_restore_failure_is_reported_with_recovery_path(recorded_task, tmp_path, monkeypatch):
    state, document, _ = recorded_task
    send_clear(clear_payload(document))
    path = next(path for path in (tmp_path / "recovery/clear-messages/run-recorded").glob("*.json") if not path.name.endswith(".task-notes.json"))
    def fail_restore(*args, **kwargs):
        raise OSError("annotation disk full")
    monkeypatch.setattr("src.annotation_store.restore_run_annotations", fail_restore)
    from src.task_notes import TaskNoteError

    with pytest.raises(TaskNoteError) as error:
        main._restore_chat_archive(path, load_run_state(state["run_id"]))
    assert str(path) in str(error.value)
    assert "恢复未完成" in str(error.value)
    assert task_notes_store.load(state["run_id"]) == document


@pytest.mark.parametrize("failed_owner", ["messages", "record", "comments", "index"])
def test_partial_joint_restore_retries_same_archive_without_duplicate_records(
    recorded_task, tmp_path, monkeypatch, failed_owner,
):
    from src import annotation_store, run_history

    state, document, annotation = recorded_task
    run_history.upsert_session({"run_id": state["run_id"], "title": "恢复同一任务"})
    original_index = next(row for row in run_history.list_runs() if row["run_id"] == state["run_id"])
    if failed_owner == "index":
        response = client.request("DELETE", "/api/runs/run-recorded",
                                  json=clear_payload(document)["task_notes_confirmation"])
        assert response.status_code == 200
    else:
        send_clear(clear_payload(document))
    cleared = load_run_state(state["run_id"])
    archive = next(path for path in (tmp_path / "recovery/clear-messages/run-recorded").glob("*.json")
                   if not path.name.endswith(".task-notes.json"))
    original_archive = archive.read_bytes()
    module, method = {
        "messages": (main, "_commit_run_state"),
        "record": (task_notes_store, "restore_recovery"),
        "comments": (annotation_store, "restore_run_annotations"),
        "index": (run_history, "upsert_session"),
    }[failed_owner]
    original = getattr(module, method)
    attempts = 0

    def fail_once(*args, **kwargs):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise OSError(f"{failed_owner} write unavailable")
        return original(*args, **kwargs)

    monkeypatch.setattr(module, method, fail_once)
    with pytest.raises(TaskNoteError, match="恢复未完成") as failure:
        main._restore_chat_archive(archive, cleared)
    assert str(archive) in str(failure.value)
    # Already restored owners are accepted on an explicit retry of this same
    # archive. No second recovery file or observation identity is required.
    for _ in range(2):
        main._restore_chat_archive(archive, cleared)
        assert load_run_state(state["run_id"]) == state
        assert main._run_states[state["run_id"]] == state
        assert task_notes_store.load(state["run_id"]) == document
        assert list_annotations(workspace="/project/a") == [annotation]
        index = [row for row in run_history.list_runs() if row["run_id"] == state["run_id"]]
        assert index == [original_index]
        receipt = TaskNoteObservationRequest(
            request_id="manual-1", document_id=None, expected_revision=0,
            text="人工确认安装尚未验证", sources=[], related_entry_ids=[],
        )
        assert task_notes_store.append_observation(state["run_id"], receipt) == (
            document, document.entries[0].id, False,
        )
        assert archive.read_bytes() == original_archive
