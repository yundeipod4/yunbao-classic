from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException


@pytest.fixture
def record_targets(tmp_path):
    from src.run_state_store import save_run_state
    from src.state import initial_state
    from src.task_notes import TaskNoteObservationRequest, TaskNoteCollectExperienceRequest
    from src.task_notes_store import append_observation
    from src.yunbao_artifacts import collect_task_notes

    state = initial_state("record-run")
    state["workspace_path"] = str(tmp_path)
    save_run_state(state)
    document, entry_id, _ = append_observation("record-run", TaskNoteObservationRequest(
        request_id="observation", document_id=None, expected_revision=0,
        text="自动测试通过，安装待核验", sources=[], related_entry_ids=[],
    ))
    artifact, _ = collect_task_notes(TaskNoteCollectExperienceRequest(
        request_id="experience", title="核验经验", room="", kind="experience",
        experience={"selection_id": "selected-experience", "origin": "user_selection",
                    "context": {"kind": "live", "run_id": document.run_id,
                                "document_id": document.id, "revision": document.revision},
                    "text": "不能把自动测试当作用户验收", "sources": []},
    ))
    return document, entry_id, artifact


def _record_comment(*, workspace, **fields):
    from src.routes.collaboration import AnnotationCreateRequest, _create_annotation_for_workspace
    return _create_annotation_for_workspace(workspace, AnnotationCreateRequest(**fields))


def test_whole_snapshot_comments_use_saved_content_identity(tmp_path, record_targets, monkeypatch):
    from src.annotation_store import AnnotationStoreError
    from src.yunbao_artifacts import collect_task_notes

    document, entry_id, _ = record_targets
    artifact, _ = collect_task_notes({"kind": "snapshot", "request_id": "whole-comment",
        "title": "历程", "room": "", "run_id": document.run_id,
        "document_id": document.id, "revision": document.revision})
    monkeypatch.setattr("src.task_notes_store.load", lambda run: None)
    for content_id in (document.id, entry_id):
        comment = _record_comment(workspace=str(tmp_path), source_type="artifact",
            artifact_id=artifact.id, content_id=content_id, quote="保存时的内容", comment="待复核")
        assert comment["artifact_id"] == artifact.id and comment["content_id"] == content_id
    with pytest.raises(AnnotationStoreError, match="不属于"):
        _record_comment(workspace=str(tmp_path), source_type="artifact",
            artifact_id=artifact.id, content_id="foreign", quote="其他内容", comment="不能串入")


@pytest.fixture
def trace_targets(tmp_path):
    from src.run_state_store import save_run_state
    from src.state import initial_state
    state = initial_state("trace-run")
    state["workspace_path"] = str(tmp_path)
    state["messages"] = [{"id": f"m-{turn}", "agent": "Assistant", "turnId": turn,
        "text": "保留结果", "toolSteps": [{"id": "same-tool", "tool": "Bash",
        "status": "failed", "output": "失败，待核查"}]} for turn in ("a", "b")]
    save_run_state(state)
    return state, {"kind": "tool", "run_id": "trace-run", "turn_id": "a", "tool_id": "same-tool"}


@pytest.mark.asyncio
async def test_trace_comments_keep_source_scope_and_follow_original_recovery(tmp_path, trace_targets):
    from src import annotation_store as store
    from src.routes.task_notes import get_task_source
    from src.task_notes import AnnotationSourceKey
    state, key = trace_targets
    created = _record_comment(workspace=str(tmp_path), source_type="trace", run_id=state["run_id"],
        trace_source=key, quote="失败", comment="此失败没有恢复证据", anchor_kind="dom-text-v1", range_start=0, range_end=2)
    assert created["trace_source"] == key and created["message_id"] == ""
    assert store.list_annotations(workspace=str(tmp_path), source_type="trace", trace_source=key) == [created]
    assert store.list_annotations(workspace=str(tmp_path), trace_source={**key, "turn_id": "b"}) == []
    assert store.list_annotations(workspace="/other", trace_source=key) == []
    readback = await get_task_source(state["run_id"], AnnotationSourceKey(kind="annotation", annotation_id=created["id"]))
    assert readback.data["trace_source"] == key
    snapshot = store.snapshot_run_annotations(state["run_id"])
    assert snapshot == [created]
    assert store.delete_run_annotations(run_id=state["run_id"]) == 1
    store.restore_run_annotations(state["run_id"], snapshot)
    assert store.read_annotation(created["id"]) == created


@pytest.mark.parametrize("change", [
    {"run_id": "other"}, {"workspace": "/other"}, {"message_id": "fake-message"},
    {"trace_source": {"kind": "tool", "run_id": "trace-run", "turn_id": "missing", "tool_id": "same-tool"}},
    {"trace_source": {"kind": "annotation", "annotation_id": "fake"}},
    {"trace_source": None},
])
def test_trace_comments_reject_missing_or_mixed_identity(tmp_path, trace_targets, change):
    from src.annotation_store import list_annotations
    state, key = trace_targets
    with pytest.raises((ValueError, HTTPException)):
        _record_comment(**(dict(workspace=str(tmp_path), source_type="trace", run_id=state["run_id"],
            trace_source=key, quote="失败", comment="核查") | change))
    assert list_annotations(workspace=str(tmp_path)) == []


def test_trace_comment_http_reuse_and_frozen_source(tmp_path, trace_targets, monkeypatch):
    from fastapi.testclient import TestClient
    from src.main import app
    from src.workspace import set_workspace
    from src import session_guard, yunbao_artifacts
    from src.run_state_store import save_run_state

    set_workspace(str(tmp_path))
    state, key = trace_targets
    client = TestClient(app)
    body = dict(source_type="trace", run_id=state["run_id"], trace_source=key,
                quote="失败", comment="安装尚缺证据")
    response = client.post("/api/yunbao/annotations", json=body)
    assert response.status_code == 200, response.text
    saved = response.json()["annotation"]
    params = {"source_type": "trace", "run_id": state["run_id"], "trace_source": json.dumps(key)}
    assert client.get("/api/yunbao/annotations", params=params).json() == {"annotations": [saved]}
    assert client.get("/api/yunbao/annotations", params={"trace_source": "{"}).status_code == 422
    ref = {"key": {"kind": "annotation", "annotation_id": saved["id"]}, "excerpt": saved["comment"]}
    observation = client.post(f"/api/yunbao/task-notes/{state['run_id']}/observations", json={
        "request_id": "trace-observation", "document_id": None, "expected_revision": 0,
        "text": "保留这个疑问", "sources": [ref], "related_entry_ids": [],
    })
    assert observation.status_code == 201, observation.text
    collection, _ = yunbao_artifacts.collect_task_notes({
        "request_id": "trace-comment-collection", "title": "失败核查", "room": "", "kind": "experience",
        "experience": {"selection_id": "trace-comment-selection", "origin": "user_selection",
                       "context": {"kind": "trace", "run_id": state["run_id"], "captured_at": "2026-09-19T00:00:00Z"},
                       "text": "安装尚缺证据", "sources": [ref]},
    })
    readback = client.post(f"/api/yunbao/artifact/task-notes/{collection.id}/source", json=ref["key"])
    assert readback.status_code == 200, readback.text
    assert readback.json()["data"]["trace_source"] == key
    monkeypatch.setattr(session_guard, "session_is_frozen", lambda run_id: True)
    assert client.post("/api/yunbao/annotations", json=body).status_code == 409
    monkeypatch.setattr(session_guard, "session_is_frozen", lambda run_id: False)
    state["messages"] = []
    save_run_state(state)
    assert client.post("/api/yunbao/annotations", json=body).status_code == 422
    assert client.get("/api/yunbao/annotations", params=params).json() == {"annotations": [saved]}


def test_record_comments_keep_exact_source_and_global_collection_scope(tmp_path, record_targets):
    from src import annotation_store as store
    document, entry_id, artifact = record_targets
    live = _record_comment(
        workspace=str(tmp_path), source_type="task_note", run_id=document.run_id,
        document_id=document.id, entry_id=entry_id, quote="安装待核验", comment="需要补证据",
        anchor_kind="dom-text-v1", range_start=8, range_end=13,
    )
    saved = _record_comment(
        workspace=str(tmp_path), source_type="artifact", artifact_id=artifact.id,
        content_id="selected-experience", quote="用户验收", comment="保留这个区别",
        anchor_kind="dom-text-v1",
    )
    assert live["message_id"] == saved["message_id"] == ""
    assert live["document_id"] == document.id
    assert store.list_annotations(workspace=str(tmp_path), source_type="task_note", document_id=document.id, entry_id=entry_id) == [live]
    assert store.list_annotations(workspace="/another/project", source_type="artifact", artifact_id=artifact.id) == [saved]
    assert store.list_annotations(workspace="/another/project", source_type="task_note", document_id=document.id) == []
    assert store.update_annotation_comment(workspace="/another/project", annotation_id=saved["id"], comment="仍属于同一藏品")["artifact_id"] == artifact.id
    assert store.delete_run_annotations(run_id=document.run_id) == 1
    assert store.read_annotation(saved["id"]) is not None


@pytest.mark.parametrize("changes", [
    {"document_id": "other"}, {"entry_id": "missing"},
    {"message_id": "pretend-message"}, {"artifact_id": "mixed"},
    {"workspace": "/wrong/project"},
    {"run_id": "../other"},
])
def test_record_comment_rejects_wrong_or_mixed_identity(tmp_path, record_targets, changes):
    document, entry_id, _ = record_targets
    args = dict(workspace=str(tmp_path), source_type="task_note", run_id=document.run_id,
                document_id=document.id, entry_id=entry_id, quote="原文", comment="核对")
    with pytest.raises(ValueError):
        _record_comment(**(args | changes))


def test_collection_delete_cleans_only_its_comments_and_rolls_back_failure(tmp_path, record_targets, monkeypatch):
    from src import annotation_store as store, yunbao_artifacts as artifacts
    _, _, artifact = record_targets
    comment = _record_comment(workspace=str(tmp_path), source_type="artifact",
        artifact_id=artifact.id, content_id="selected-experience", quote="引用", comment="保留")
    original = store._save_payload
    monkeypatch.setattr(store, "_save_payload", lambda _: (_ for _ in ()).throw(OSError("disk full")))
    with pytest.raises(ValueError):
        artifacts.delete_ws_artifact(None, artifact_id=artifact.id)
    assert artifacts.read_task_note_collection(artifact.id) == artifact
    assert store.read_annotation(comment["id"]) is not None
    monkeypatch.setattr(store, "_save_payload", original)
    assert artifacts.delete_ws_artifact(None, artifact_id=artifact.id)
    assert store.read_annotation(comment["id"]) is None


def test_collection_comment_delete_failure_keeps_other_comments(tmp_path, record_targets, monkeypatch):
    from pathlib import Path
    from src import annotation_store as store, yunbao_artifacts as artifacts
    document, entry_id, artifact = record_targets
    saved = _record_comment(workspace=str(tmp_path), source_type="artifact", artifact_id=artifact.id,
                                    content_id="selected-experience", quote="原文", comment="藏品评论")
    live = _record_comment(workspace=str(tmp_path), source_type="task_note", run_id=document.run_id,
        document_id=document.id, entry_id=entry_id, quote="原文", comment="任务评论")
    unlink = Path.unlink
    def fail_content(path, *args, **kwargs):
        if path.name == f"task-note-{artifact.id}.json":
            raise OSError("permission denied")
        return unlink(path, *args, **kwargs)
    monkeypatch.setattr(Path, "unlink", fail_content)
    assert not artifacts.delete_ws_artifact(None, artifact_id=artifact.id)
    assert store.read_annotation(saved["id"]) == saved
    assert store.read_annotation(live["id"]) == live
    monkeypatch.setattr(Path, "unlink", unlink)
    assert artifacts.delete_ws_artifact(None, artifact_id=artifact.id)
    assert store.read_annotation(live["id"]) == live


def test_collection_comment_requires_actual_content_id(tmp_path, record_targets):
    from src.annotation_store import AnnotationStoreError
    _, _, artifact = record_targets
    with pytest.raises(AnnotationStoreError, match="不属于此藏品"):
        _record_comment(workspace=str(tmp_path), source_type="artifact", artifact_id=artifact.id,
                          content_id="made-up-entry", quote="引用", comment="评论")


def test_record_comment_http_round_trip_and_stale_source(tmp_path, record_targets):
    from fastapi.testclient import TestClient
    from src.main import app
    from src.workspace import set_workspace
    from src.task_notes_store import clear_active
    set_workspace(str(tmp_path))
    document, entry_id, _ = record_targets
    client = TestClient(app)
    body = dict(source_type="task_note", run_id=document.run_id, document_id=document.id,
                entry_id=entry_id, quote="原摘录", comment="不强贴更新后的文本", anchor_kind="dom-text-v1")
    created = client.post("/api/yunbao/annotations", json=body)
    assert created.status_code == 200, created.text
    record = created.json()["annotation"]
    assert record["entry_id"] == entry_id
    assert client.get("/api/yunbao/annotations", params={"source_type": "task_note", "entry_id": "other"}).json() == {"annotations": []}
    clear_active(document.run_id)
    assert client.get("/api/yunbao/annotations", params={"document_id": document.id, "entry_id": entry_id}).json()["annotations"] == [record]
    assert client.post("/api/yunbao/annotations", json=body).status_code == 422
    assert client.delete(f"/api/yunbao/annotations/{record['id']}").status_code == 200


def test_annotations_are_workspace_scoped_and_versioned(tmp_path) -> None:
    from src.annotation_store import (
        GLOBAL_NOTE_WORKSPACE,
        create_annotation,
        list_annotations,
    )

    first = create_annotation(
        workspace="/project/alpha",
        source_type="message",
        run_id="run-1",
        message_id="message-1",
        quote="协议适配层",
        range_start=2,
        range_end=7,
        comment="这里需要补充边界。",
    )
    create_annotation(
        workspace="/project/beta",
        source_type="note",
        note_path="notes/design.md",
        quote="存储机制",
        comment="补充原子写说明。",
    )

    records = list_annotations(workspace="/project/alpha", run_id="run-1")
    assert records == [first]
    payload = json.loads(
        (tmp_path / "annotations" / "annotations.json").read_text(encoding="utf-8")
    )
    assert payload["version"] == 5
    assert payload["settings"] == {"retention_days": 3}
    assert payload["annotations"][0]["message_id"] == "message-1"
    assert payload["annotations"][0]["status"] == "open"
    assert payload["annotations"][1]["workspace"] == GLOBAL_NOTE_WORKSPACE
    assert [
        item["note_path"]
        for item in list_annotations(workspace="/project/alpha")
        if item["source_type"] == "note"
    ] == ["notes/design.md"]


def test_legacy_list_is_migrated_only_after_successful_mutation(tmp_path) -> None:
    from src.annotation_store import (
        GLOBAL_NOTE_WORKSPACE,
        create_annotation,
        list_annotations,
    )

    path = tmp_path / "annotations" / "annotations.json"
    path.parent.mkdir(parents=True)
    legacy = {
        "id": "ann_legacy",
        "workspace": "/project/alpha",
        "source_type": "note",
        "run_id": "",
        "message_id": "",
        "note_path": "notes/old.md",
        "quote": "旧评论",
        "range_start": None,
        "range_end": None,
        "comment": "保留它",
        "created_at": datetime.now(UTC).isoformat(),
    }
    path.write_text(json.dumps([legacy], ensure_ascii=False), encoding="utf-8")

    assert list_annotations(workspace="/project/alpha") == [
        {
            **legacy,
            "workspace": GLOBAL_NOTE_WORKSPACE,
            "status": "open",
            "anchor_kind": "source",
            "updated_at": legacy["created_at"],
        }
    ]
    assert isinstance(json.loads(path.read_text(encoding="utf-8")), list)

    create_annotation(
        workspace="/project/alpha",
        source_type="note",
        note_path="notes/new.md",
        quote="新评论",
        comment="新增",
    )
    migrated = json.loads(path.read_text(encoding="utf-8"))
    assert migrated["version"] == 5
    assert (
        next(item for item in migrated["annotations"] if item["id"] == "ann_legacy")[
            "status"
        ]
        == "open"
    )
    assert (
        next(item for item in migrated["annotations"] if item["id"] == "ann_legacy")[
            "workspace"
        ]
        == GLOBAL_NOTE_WORKSPACE
    )
    assert {item["id"] for item in migrated["annotations"]} >= {
        "ann_legacy",
    }


def test_note_annotations_follow_rename_and_are_deleted_with_note() -> None:
    from src.annotation_store import (
        create_annotation,
        delete_note_annotations,
        list_annotations,
        migrate_note_annotations,
    )

    created = create_annotation(
        workspace="/project/alpha",
        source_type="note",
        note_path="旧目录/设计.md",
        quote="结构",
        comment="保留评论",
    )

    assert migrate_note_annotations(
        old_path="旧目录/设计.md",
        new_path="新目录/设计.md",
    ) == [created["id"]]
    assert (
        list_annotations(
            workspace="/project/beta",
            note_path="新目录/设计.md",
        )[
            0
        ]["id"]
        == created["id"]
    )
    assert delete_note_annotations(note_path="新目录/设计.md") == 1
    assert (
        list_annotations(
            workspace="/project/alpha",
            note_path="新目录/设计.md",
        )
        == []
    )


def test_annotation_retention_defaults_to_three_days_and_is_configurable(
    tmp_path,
) -> None:
    from src.annotation_store import (
        create_annotation,
        get_annotation_settings,
        list_annotations,
        update_annotation_settings,
    )

    recent = create_annotation(
        workspace="/project/alpha",
        source_type="message",
        run_id="run-recent",
        message_id="message-recent",
        quote="近期",
        comment="保留",
    )
    path = tmp_path / "annotations" / "annotations.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["annotations"].append(
        {
            **recent,
            "id": "ann_expired",
            "run_id": "run-old",
            "message_id": "message-old",
            "created_at": (datetime.now(UTC) - timedelta(days=4)).isoformat(),
            "updated_at": (datetime.now(UTC) - timedelta(days=4)).isoformat(),
        }
    )
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    assert get_annotation_settings() == {"retention_days": 3}
    assert list_annotations(workspace="/project/alpha") == [recent]
    assert update_annotation_settings(retention_days=0) == {"retention_days": 0}
    assert get_annotation_settings() == {"retention_days": 0}


def test_clearing_a_run_deletes_only_its_message_annotations() -> None:
    from src.annotation_store import (
        create_annotation,
        delete_run_annotations,
        list_annotations,
    )

    create_annotation(
        workspace="/project/alpha",
        source_type="message",
        run_id="run-clear",
        message_id="message-1",
        quote="清空",
        comment="删除",
    )
    keep = create_annotation(
        workspace="/project/alpha",
        source_type="message",
        run_id="run-keep",
        message_id="message-2",
        quote="保留",
        comment="保留",
    )

    assert delete_run_annotations(run_id="run-clear") == 1
    assert list_annotations(workspace="/project/alpha") == [keep]


def test_invalid_message_annotation_does_not_create_store(tmp_path) -> None:
    from src.annotation_store import AnnotationStoreError, create_annotation

    with pytest.raises(AnnotationStoreError, match="会话和消息标识"):
        create_annotation(
            workspace="/project/alpha",
            source_type="message",
            quote="引用",
            comment="评论",
        )
    assert not (tmp_path / "annotations" / "annotations.json").exists()


def test_annotation_api_requires_an_active_workspace() -> None:
    from src import main

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(main.yunbao_list_annotations())
    assert exc_info.value.status_code == 409


def test_annotation_api_round_trip_does_not_touch_run_state(tmp_path) -> None:
    from src import main
    from src.workspace import set_workspace

    set_workspace(str(tmp_path))
    before = dict(main._run_states)
    created = asyncio.run(
        main.yunbao_create_annotation(
            main.AnnotationCreateRequest(
                source_type="message",
                run_id="run-1",
                message_id="message-1",
                quote="引用",
                range_start=0,
                range_end=2,
                anchor_kind="dom-text-v1",
                comment="独立评论",
            )
        )
    )
    listed = asyncio.run(main.yunbao_list_annotations(run_id="run-1"))
    edited = asyncio.run(
        main.yunbao_update_annotation(
            created["annotation"]["id"],
            main.AnnotationUpdateRequest(comment="直接修改后的评论"),
        )
    )
    resolved = asyncio.run(
        main.yunbao_update_annotation_status(
            created["annotation"]["id"],
            main.AnnotationStatusRequest(status="resolved"),
        )
    )

    assert listed["annotations"] == [created["annotation"]]
    assert created["annotation"]["anchor_kind"] == "dom-text-v1"
    assert edited["annotation"]["comment"] == "直接修改后的评论"
    assert edited["annotation"]["quote"] == "引用"
    assert edited["annotation"]["range_start"] == 0
    assert edited["annotation"]["range_end"] == 2
    assert resolved["annotation"]["status"] == "resolved"
    assert main._run_states == before


def test_annotation_rejects_silent_content_truncation(tmp_path) -> None:
    from src.annotation_store import AnnotationStoreError, create_annotation

    with pytest.raises(AnnotationStoreError, match="最多 8000"):
        create_annotation(
            workspace="/project/alpha",
            source_type="message",
            run_id="run-1",
            message_id="message-1",
            quote="x" * 8001,
            comment="评论",
            anchor_kind="dom-text-v1",
        )


def test_annotation_status_rejects_unknown_values(tmp_path) -> None:
    from src.annotation_store import (
        AnnotationStoreError,
        create_annotation,
        update_annotation_status,
    )

    record = create_annotation(
        workspace="/project/alpha",
        source_type="note",
        note_path="notes/design.md",
        quote="引用",
        comment="评论",
    )
    with pytest.raises(AnnotationStoreError, match="状态无效"):
        update_annotation_status(
            workspace="/project/alpha",
            annotation_id=record["id"],
            status="archived",  # type: ignore[arg-type]
        )
