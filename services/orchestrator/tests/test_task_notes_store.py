from concurrent.futures import ThreadPoolExecutor
import json
from copy import deepcopy
from pathlib import Path

import pytest

from src import task_notes_store as store
from src.task_notes import TaskNoteError, TaskNoteObservationRequest, TaskNotesDocument


def request(request_id="one", **changes):
    return TaskNoteObservationRequest.model_validate({
        "request_id": request_id, "document_id": None, "expected_revision": 0,
        "text": "安装验证仍缺，不能仅以构建通过关闭。", "sources": [],
        "related_entry_ids": [], **changes,
    })


def test_restart_load_preserves_manual_observation_and_idempotency():
    document, entry_id, created = store.append_observation("run-a", request())
    assert created
    assert store.load("run-a") == document
    retry, same_id, created = store.append_observation("run-a", request())
    assert (retry, same_id, created) == (document, entry_id, False)


def test_legacy_observation_receipt_remains_idempotent_without_optional_target():
    document, entry_id, _ = store.append_observation("run-a", request())
    path = store.record_path("run-a")
    payload = json.loads(path.read_text())
    payload["observation_requests"]["one"]["request"].pop("evolution_target")
    path.write_text(json.dumps(payload))
    assert store.observation_result("run-a", request()) == (document, entry_id)
    assert store.append_observation("run-a", request()) == (document, entry_id, False)


def test_concurrent_first_observations_do_not_overwrite_each_other():
    def write(index):
        try:
            return store.append_observation("run-a", request(str(index)))[0]
        except TaskNoteError as error:
            return error.detail["code"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(write, [1, 2]))
    assert results.count("DOCUMENT_CHANGED") == 1
    assert len(store.load("run-a").entries) == 1


def test_failed_replace_preserves_original_record(monkeypatch):
    document, _, _ = store.append_observation("run-a", request())
    original = store.record_path("run-a").read_bytes()
    def fail_replace(*args, **kwargs):
        raise OSError("disk full")
    monkeypatch.setattr(Path, "replace", fail_replace)
    with pytest.raises(TaskNoteError) as failure:
        store.append_observation("run-a", request("two", document_id=document.id, expected_revision=1))
    assert failure.value.detail["code"] == "STORAGE_FAILED"
    assert store.record_path("run-a").read_bytes() == original


def test_save_cannot_overwrite_manual_content_or_delete_existing_entries():
    document, _, _ = store.append_observation("run-a", request())
    for delete in [False, True]:
        raw = deepcopy(document.model_dump())
        raw["revision"] = 2
        if delete:
            raw["entries"] = []
        else:
            raw["entries"][0]["task_context"]["text"] = "已经完成"
        with pytest.raises(TaskNoteError):
            store.save(TaskNotesDocument.model_validate(raw), document.id, 1)
    assert store.load("run-a") == document


def test_same_request_after_later_observation_does_not_create_duplicate():
    first, _, _ = store.append_observation("run-a", request())
    current, _, _ = store.append_observation("run-a", request("two", document_id=first.id, expected_revision=1))
    retry, _, created = store.append_observation("run-a", request())
    assert retry == current
    assert not created


def test_cleared_document_cannot_be_recreated_by_old_noninitial_request():
    document, _, _ = store.append_observation("run-a", request())
    store.record_path("run-a").unlink()
    with pytest.raises(TaskNoteError) as failure:
        store.append_observation("run-a", request("two", document_id=document.id, expected_revision=1))
    assert failure.value.detail["code"] == "DOCUMENT_CHANGED"
    assert store.load("run-a") is None
