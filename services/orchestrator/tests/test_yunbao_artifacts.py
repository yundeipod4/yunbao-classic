"""#52 生成网页：extract_html 解析 + 工作台自建 artifacts 库读写。"""

from __future__ import annotations

import importlib
import inspect
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock

import pytest

from src import yunbao_artifacts as ya


@pytest.fixture
def collection_request(tmp_path, monkeypatch, task_note_material):
    from pydantic import TypeAdapter
    from src.task_notes import TaskNoteCollectRequest

    monkeypatch.setattr(ya, "ws_artifacts_dir", lambda: tmp_path)
    return TypeAdapter(TaskNoteCollectRequest).validate_python({
        "request_id": "collect-one", "title": "任务经验", "room": "",
        "kind": "experience", "experience": {
            "selection_id": "experience-one",
            "context": task_note_material["selection"]["source"],
            "text": "测试已通过，安装待验证。", "sources": [],
            "origin": "user_selection",
        },
    })


def test_collection_project_uses_only_source_and_stays_fixed(
    monkeypatch, collection_request,
):
    from src import run_history

    source_run = collection_request.experience.context.run_id
    run_history.upsert_session({"run_id": source_run, "workspace_id": "project-a", "workspace_name": "项目 A"})
    monkeypatch.setattr("src.workspace.get_workspace", Mock(side_effect=AssertionError("no active project")))
    monkeypatch.setattr("src.task_notes_store.load", Mock(side_effect=AssertionError("no live record")))
    artifact, _ = ya.collect_task_notes(collection_request)
    assert artifact.model_dump(mode="json")["project"] == {"workspace_id": "project-a", "name": "项目 A"}
    run_history.update_run_record(source_run, {"workspace_id": "project-b", "workspace_name": "改名 B"})
    run_history.delete_sessions({source_run})
    assert ya.collect_task_notes(collection_request) == (artifact, False)
    assert ya.read_task_note_collection(artifact.id) == artifact
    assert ya.list_ws_artifacts()[0]["project"]["workspace_id"] == "project-a"


def test_collection_missing_project_is_not_assigned_to_active_or_room(
    monkeypatch, collection_request,
):
    monkeypatch.setattr("src.workspace.get_workspace", Mock(side_effect=AssertionError("no active project")))
    artifact, _ = ya.collect_task_notes(collection_request)
    assert artifact.project is None
    assert "project" not in artifact.model_dump(mode="json")
    assert "project" not in ya.list_ws_artifacts()[0]


def test_experience_from_collection_inherits_frozen_project(
    monkeypatch, collection_request,
):
    from src import run_history

    source_run = collection_request.experience.context.run_id
    run_history.upsert_session({"run_id": source_run, "workspace_id": "project-a", "workspace_name": "项目 A"})
    artifact, _ = ya.collect_task_notes(collection_request)
    run_history.delete_sessions({source_run})
    body = collection_request.model_dump(mode="json")
    body["request_id"] = "collect-derived"
    body["experience"]["context"] = {"kind": "collection", "artifact_id": artifact.id}
    derived, _ = ya.collect_task_notes(body)
    assert derived.project == artifact.project
    body["request_id"] = "collect-missing"
    body["experience"]["context"]["artifact_id"] = "missing"
    assert ya.collect_task_notes(body)[0].project is None


def test_scoped_experiences_filter_before_paging_without_reading_bodies(
    tmp_path, monkeypatch,
):
    reference = {"run_id": "r", "document_id": "d", "experience_id": "e", "revision": 4}
    def entry(identity, project, *, ref=None, scenario="验证纠偏"):
        return {"id": identity, "type": "task-note", "title": identity, "createdAt": identity,
                "room": "project-a", "content_kind": "experience",
                **({"project": {"workspace_id": project, "name": project}} if project else {}),
                "experience": {"selection_id": identity, "scenario": scenario,
                               **({"reference": ref} if ref else {})}}
    entries = [entry("z-other", "project-b"), entry("y-new", "project-a", ref=reference),
               entry("x-duplicate", "project-a", ref=reference), entry("w-unknown", None),
               entry("v-next", "project-a"), entry("u-next", "project-a"),
               entry("t-next", "project-a", scenario="其他场景")]
    monkeypatch.setattr(ya, "ws_artifacts_dir", lambda: tmp_path)
    monkeypatch.setattr(ya, "_load_index", lambda: entries)
    monkeypatch.setattr(ya, "read_task_note_collection", Mock(side_effect=AssertionError("no body")))
    result = ya.list_ws_artifacts(workspace_id="project-a", kind="experience", query="验证", limit=2)
    assert [item["id"] for item in result] == ["y-new", "v-next"]
    assert [item["id"] for item in ya.list_ws_artifacts(
        workspace_id="project-a", kind="experience", query="验证", limit=2, offset=2,
    )] == ["u-next"]
    assert [item["id"] for item in ya.list_ws_artifacts(kind="experience", unassociated=True)] == ["w-unknown"]


def test_collection_direct_save_and_retry_survive_source_removal(
    tmp_path, monkeypatch, collection_request,
):
    monkeypatch.setattr(ya, "_llm_complete", Mock(side_effect=AssertionError("no model")))
    monkeypatch.setattr("src.task_notes_store.load", Mock(side_effect=AssertionError("no live read")))
    artifact, created = ya.collect_task_notes(collection_request)
    repeated, new = ya.collect_task_notes(collection_request)
    assert created and not new
    assert artifact == repeated == ya.read_task_note_collection(artifact.id)
    assert artifact.content.experience.text == collection_request.experience.text
    entry = ya._load_index()[0]
    assert entry["type"] == "task-note" and "fileName" not in entry
    assert list(tmp_path.glob("*.html")) == []
    assert len(list(tmp_path.glob("task-note-*.json"))) == 1
    with pytest.raises(ValueError, match="同一请求"):
        ya.collect_task_notes(collection_request.model_copy(update={"title": "不同内容"}))


@pytest.fixture
def collection_revision(collection_request):
    from src import run_history
    from src.task_notes import TaskNoteExperienceContent, task_note_experience_text

    run_history.upsert_session({"run_id": collection_request.experience.context.run_id,
                                "workspace_id": "project-a", "workspace_name": "项目 A"})
    example = json.loads((Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/task-note-experience.json").read_text())
    content = TaskNoteExperienceContent.model_validate(example["content"])
    original = collection_request.model_dump(mode="json")
    original["experience"].update(content=content.model_dump(mode="json"), text=task_note_experience_text(content))
    parent, _ = ya.collect_task_notes(original)
    content = content.model_copy(update={"body": "只补安装验证，沿用已通过的回归。", "result": None})
    body = {**original, "request_id": "explicit-collection-revision", "revises": parent.id,
            "experience": {**original["experience"], "selection_id": "fixed-new-draft",
                           "context": {"kind": "collection", "artifact_id": parent.id},
                           "content": content.model_dump(mode="json"), "text": task_note_experience_text(content),
                           "sources": [{"key": {"kind": "artifact", "artifact_id": parent.id,
                                                "content_id": parent.content.experience.selection_id}, "excerpt": ""}]}}
    return parent, body


def test_experience_card_indexes_use_case_without_reading_or_rewriting_body(
    monkeypatch, collection_revision,
):
    parent, _ = collection_revision
    content = parent.content.experience.content
    assert content.when_to_use != content.scenario
    before = ya.read_task_note_collection(parent.id)
    monkeypatch.setattr(
        ya, "read_task_note_collection",
        Mock(side_effect=AssertionError("list cards must not fetch full bodies")),
    )
    listed = ya.list_ws_artifacts(kind="experience", query=content.when_to_use)
    assert [item["id"] for item in listed] == [parent.id]
    assert listed[0]["experience"]["when_to_use"] == content.when_to_use
    assert listed[0]["experience"]["scenario"] == content.scenario
    assert before == parent


@pytest.mark.asyncio
async def test_explicit_collection_revision_keeps_old_content_comments_and_retries(
    tmp_path, monkeypatch, collection_revision,
):
    from fastapi import HTTPException
    from src import run_history
    from src.annotation_store import create_annotation, read_annotation
    from src.routes.task_notes import get_collection_source
    from src.task_notes import ArtifactSourceKey

    parent, body = collection_revision
    old_entry = ya._load_index()[0]
    old_bytes = (tmp_path / old_entry["dataFileName"]).read_bytes()
    comment = create_annotation(workspace="/project/a", source_type="artifact", artifact_id=parent.id,
                                content_id=parent.content.experience.selection_id, quote="旧做法", comment="旧版评论")
    sent = parent.content.model_copy(deep=True)
    run_history.delete_sessions({parent.content.experience.context.run_id})
    monkeypatch.setattr("src.workspace.get_workspace", Mock(side_effect=AssertionError("no active project")))
    revised, created = ya.collect_task_notes(body)
    assert created and revised.id != parent.id and revised.revises == parent.id
    assert ya.read_task_note_collection(revised.id).revises == parent.id
    assert revised.content.experience.content.body == "只补安装验证，沿用已通过的回归。"
    assert revised.content.experience.content.result is None
    assert revised.project == parent.project and revised.project.workspace_id == "project-a"
    assert ya.read_task_note_collection(parent.id) == parent
    assert (tmp_path / old_entry["dataFileName"]).read_bytes() == old_bytes
    assert next(entry for entry in ya._load_index() if entry["id"] == parent.id) == old_entry
    assert read_annotation(comment["id"]) == comment and sent == parent.content
    assert ya.collect_task_notes(body) == (revised, False)
    assert len(ya.list_ws_artifacts()) == 2
    assert ya.list_ws_artifacts()[0]["revises"] == parent.id
    assert parent.id in ya.artifact_export_content(revised.id)[1].decode()
    old_source = await get_collection_source(revised.id, ArtifactSourceKey(kind="artifact", artifact_id=parent.id,
                                                                   content_id=parent.content.experience.selection_id))
    assert old_source.data["experience"] == parent.content.experience.model_dump(mode="json")
    assert ya.delete_ws_artifact(None, artifact_id=parent.id)
    with pytest.raises(HTTPException) as missing:
        await get_collection_source(revised.id, old_source.key)
    assert missing.value.status_code == 404
    assert ya.read_task_note_collection(revised.id) == revised
    assert ya.collect_task_notes(body) == (revised, False)


@pytest.mark.parametrize("invalid", ["context", "content_id", "missing_reference"])
def test_collection_revision_requires_the_exact_fixed_parent(collection_revision, invalid):
    parent, body = collection_revision
    if invalid == "context":
        body["experience"]["context"]["artifact_id"] = "another-collection"
    elif invalid == "content_id":
        body["experience"]["sources"][0]["key"]["content_id"] = "other-content"
    else:
        body["experience"]["sources"] = []
    with pytest.raises(ValueError, match="原收藏"):
        ya.collect_task_notes(body)
    assert ya.read_task_note_collection(parent.id) == parent
    assert len(ya.list_ws_artifacts()) == 1


def test_collection_revision_recovery_uses_captured_receipt_not_live_parent(
    tmp_path, monkeypatch, collection_revision,
):
    parent, body = collection_revision
    save = ya._save_index
    monkeypatch.setattr(ya, "_save_index", Mock(side_effect=KeyboardInterrupt))
    with pytest.raises(KeyboardInterrupt):
        ya.collect_task_notes(body)
    captured = next(path for path in tmp_path.glob("task-note-*.json") if parent.id not in path.name)
    before = captured.read_bytes()
    monkeypatch.setattr(ya, "_save_index", save)
    save([])  # The old collection is no longer available through its owner.
    recovered, created = ya.collect_task_notes(body)
    assert created and recovered.revises == parent.id and captured.read_bytes() == before
    assert ya.collect_task_notes(body) == (recovered, False)


def test_ordinary_collection_keeps_legacy_request_shape(collection_request):
    artifact, _ = ya.collect_task_notes(collection_request)
    assert "revises" not in artifact.model_dump(mode="json")
    assert "revises" not in collection_request.model_dump(mode="json")
    assert "revises" not in ya._load_index()[0]["request"]


@pytest.mark.parametrize("with_check", [False, True])
@pytest.mark.asyncio
async def test_full_record_collection_keeps_evolution_after_source_removal(
    tmp_path, monkeypatch, collection_request, task_note_material, with_check,
):
    from src.task_notes import TaskNotesDocument, normalize_task_note_materials
    from src.routes.task_notes import get_collection_source
    from src.task_notes import ArtifactSourceKey

    source = task_note_material["selection"]["source"]
    statement = {"text": "只完成源码，安装仍需核验", "basis": "inference", "sources": []}
    scope = {"captured_at": "then", "first_message_id": None, "last_message_id": None,
             "coverage": "partial", "limitations": ["旧消息未保留"]}
    report = {"summary": statement, "instruction": None, "choice": statement,
              "result": None, "status": "awaiting", "evidence_refs": [],
              "remaining_questions": [statement], "return_to_node_id": None,
              "created_revision": 2}
    doc = TaskNotesDocument.model_validate({
        "id": source["document_id"], "run_id": source["run_id"], "revision": 10,
        "updated_at": "now", "last_update_request_id": None, "source_range": scope,
        "entries": task_note_material["selection"]["entries"],
        "evolution": {"summaries": [{"statement": statement, "source_range": scope, "created_revision": 2}],
                      "mainline": ["goal"], "nodes": [
                          {"id": "goal", "title": "交付", "kind": "goal", "origin_node_id": None, "reports": [report]},
                          {"id": "branch", "title": "必要修复", "kind": "branch", "origin_node_id": "goal", "reports": [report]},
                      ]},
        **({"checks": [{"request_id": "checked-once", "created_revision": 9, "source_range": scope,
                         "range": None, "entry_ids": None, "focus": None, "unknowns": [statement], "findings": [{
                             "id": "check-finding", "conclusion": statement, "agreement": statement,
                             "change": statement, "impact": statement, "next_step": {**statement, "kind": "execute"},
                             "target": {"node_id": "branch", "report_revision": 2}, "requirement_refs": [],
                         }]}]} if with_check else {}),
    })
    monkeypatch.setattr("src.task_notes_store.load", lambda run: doc)
    body = {"request_id": "whole", "title": "任务历程", "room": "", "kind": "snapshot",
            "run_id": doc.run_id, "document_id": doc.id, "revision": doc.revision}
    artifact, created = ya.collect_task_notes(body)
    assert created and artifact.content.kind == "task_note_snapshot"
    frozen = artifact.model_dump(mode="json")
    assert frozen["content"]["document"] == doc.model_dump(mode="json")
    doc.evolution.nodes[1].title = "后来改名"
    if with_check:
        doc.checks[0].findings[0].conclusion.text = "后来检查改变判断"
    doc.revision += 1
    with pytest.raises(ValueError, match="变化"):
        ya.collect_task_notes({**body, "request_id": "changed"})
    monkeypatch.setattr("src.task_notes_store.load", lambda run: None)
    assert ya.read_task_note_collection(artifact.id).model_dump(mode="json") == frozen
    assert ya.collect_task_notes(body) == (artifact, False)
    with pytest.raises(ValueError, match="材料结构"):
        normalize_task_note_materials([frozen["content"]])  # Not a Composer material.
    own = ArtifactSourceKey(kind="artifact", artifact_id=artifact.id, content_id=source["document_id"])
    assert "必要修复" in (await get_collection_source(artifact.id, own)).text
    entry_ref = own.model_copy(update={"content_id": doc.entries[0].id})
    assert (await get_collection_source(artifact.id, entry_ref)).data["entry"]["id"] == doc.entries[0].id
    _, markdown = ya.artifact_export_content(artifact.id)
    for expected in ["必要修复", "旧消息未保留", "安装仍需核验"]:
        assert expected in markdown.decode()
    if with_check:
        assert "任务体检历史" in markdown.decode() and "建议下一步" in markdown.decode()
        assert "后来检查改变判断" not in markdown.decode()


def test_collection_list_is_metadata_only_and_retains_broken_content_entry(
    tmp_path, collection_request,
):
    artifact, _ = ya.collect_task_notes(collection_request)
    metadata = {"id": artifact.id, "type": "task-note", "title": artifact.title,
                "room": artifact.room, "created_at": artifact.created_at,
                "content_kind": "experience", "experience": {"selection_id": "experience-one",
                                                             "excerpt": collection_request.experience.text}}
    assert ya.list_ws_artifacts() == [metadata]
    (tmp_path / f"task-note-{artifact.id}.json").write_text("broken", encoding="utf-8")
    assert ya.list_ws_artifacts() == [metadata]
    assert ya.list_ws_artifacts(kind="experience", query="待验证") == [metadata]
    with pytest.raises(ValueError, match="无法读取"):
        ya.read_task_note_collection(artifact.id)


def test_legacy_card_uses_only_bounded_selected_text_and_ignores_invalid_metadata(monkeypatch):
    base = {"type": "task-note", "title": "经验", "createdAt": "2026-01-01",
            "content_kind": "experience", "experience": {"selection_id": "sample"}}
    entries = [
        {**base, "id": "saved", "request": {"experience": {"text": "明" * 123 + "正文末尾"}}},
        {**base, "id": "broken", "experience": [], "request": {"experience": {"text": [1]}}},
        {**base, "id": "invalid", "experience": "old", "request": [2]},
        {**base, "id": "other", "project": {"workspace_id": "another"},
         "request": {"experience": {"text": "另一个项目"}}},
    ]
    monkeypatch.setattr(ya, "_load_index", lambda: entries)
    result = ya.list_ws_artifacts(kind="experience", unassociated=True)
    assert len(result) == 3
    assert result[0]["experience"]["excerpt"] == "明" * 120 + "…"
    assert "excerpt" not in entries[0]["experience"]
    assert "experience" not in result[1] and "experience" not in result[2]
    assert not ya.list_ws_artifacts(kind="experience", query="正文末尾")
    assert not ya.list_ws_artifacts(kind="experience", unassociated=True, query="另一个项目")


def test_collection_selection_checks_selected_entry_not_document_revision(
    tmp_path, monkeypatch, collection_request, task_note_material,
):
    from copy import deepcopy
    from pydantic import TypeAdapter
    from src.task_notes import TaskNoteCollectRequest, TaskNotesDocument

    source = task_note_material["selection"]["source"]
    entry = task_note_material["selection"]["entries"][0]
    document = TaskNotesDocument.model_validate({
        "id": source["document_id"], "run_id": source["run_id"],
        "revision": source["revision"] + 1, "updated_at": "now",
        "last_update_request_id": None, "source_range": None, "entries": [entry],
    })
    monkeypatch.setattr("src.task_notes_store.load", lambda run: document)
    request = TypeAdapter(TaskNoteCollectRequest).validate_python({
        "request_id": "entries-one", "title": "核验", "room": "", "kind": "entries",
        "run_id": source["run_id"], "document_id": source["document_id"],
        "selected": [{"entry_id": entry["id"], "revision": entry["updated_revision"]}],
    })
    artifact, _ = ya.collect_task_notes(request)
    assert artifact.content.selection.entries[0].model_dump(mode="json") == entry
    assert artifact.content.selection.source.revision == document.revision
    export_name, exported = ya.artifact_export_content(artifact.id)
    assert export_name.endswith(".md")
    for value in (entry["id"], entry["title"], "agent_claim", "reported", source["document_id"]):
        assert value in exported.decode("utf-8")
    changed = deepcopy(document)
    changed.entries[0].updated_revision += 1
    monkeypatch.setattr("src.task_notes_store.load", lambda run: changed)
    assert ya.collect_task_notes(request)[0] == artifact
    with pytest.raises(ValueError, match="所选"):
        ya.collect_task_notes(request.model_copy(update={"request_id": "entries-two"}))
    monkeypatch.setattr("src.task_notes_store.load", lambda run: None)
    assert ya.read_task_note_collection(artifact.id) == artifact


def test_collection_index_failure_removes_only_unpublished_file(
    tmp_path, monkeypatch, collection_request,
):
    old = ya.persist_generated_artifact(title="旧网页", html="<html><body>old</body></html>", mode="chat")
    original_index = (tmp_path / "index.json").read_bytes()
    save = ya._save_index
    monkeypatch.setattr(ya, "_save_index", Mock(side_effect=OSError("disk full")))
    with pytest.raises(ValueError, match="未保存"):
        ya.collect_task_notes(collection_request)
    assert (tmp_path / "index.json").read_bytes() == original_index
    assert ya.resolve_ws_artifact(old["path"]).is_file()
    assert list(tmp_path.glob("task-note-*.json")) == []
    monkeypatch.setattr(ya, "_save_index", save)
    assert ya.collect_task_notes(collection_request)[1]


def test_collection_interrupted_publish_reuses_same_fixed_content(
    tmp_path, monkeypatch, collection_request,
):
    save = ya._save_index
    monkeypatch.setattr(ya, "_save_index", Mock(side_effect=KeyboardInterrupt))
    with pytest.raises(KeyboardInterrupt):
        ya.collect_task_notes(collection_request)
    path = next(tmp_path.glob("task-note-*.json"))
    before = path.read_bytes()
    monkeypatch.setattr(ya, "_save_index", Mock(side_effect=OSError("still full")))
    with pytest.raises(ValueError, match="未保存"):
        ya.collect_task_notes(collection_request)
    assert path.read_bytes() == before  # A previous interrupted capture is not ours to discard.
    monkeypatch.setattr(ya, "_save_index", save)
    artifact, created = ya.collect_task_notes(collection_request)
    assert created and path.read_bytes() == before
    assert ya.collect_task_notes(collection_request) == (artifact, False)


@pytest.mark.parametrize("raw", ['{broken', '{}'])
def test_corrupt_index_is_not_replaced(tmp_path, monkeypatch, collection_request, raw):
    path = tmp_path / "index.json"
    path.write_text(raw)
    with pytest.raises(ValueError, match="索引"):
        ya.collect_task_notes(collection_request)
    with pytest.raises(ValueError, match="索引"):
        ya.persist_generated_artifact(title="new", html="<html><body>new</body></html>", mode="chat")
    assert path.read_text() == raw
    assert list(tmp_path.glob("*.html")) == []


def test_parallel_html_and_collection_preserve_all_index_entries(
    tmp_path, monkeypatch, collection_request,
):
    import time

    original = ya._load_index
    def delayed_load():
        entries = original()
        time.sleep(0.005)
        return entries
    monkeypatch.setattr(ya, "_load_index", delayed_load)
    def create(index):
        if index % 2:
            return ya.collect_task_notes(collection_request.model_copy(update={"request_id": f"c-{index}"}))
        return ya.persist_generated_artifact(title=str(index), html="<html><body>ok</body></html>", mode="chat")
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(create, range(16)))
    entries = original()
    assert len(entries) == len({entry["id"] for entry in entries}) == 16
    assert len(ya.list_ws_artifacts()) == 16
    assert sum(item.get("type") == "task-note" for item in ya.list_ws_artifacts()) == 8


def test_legacy_delete_preserves_unknown_entries_and_rolls_back_index_failure(
    tmp_path, monkeypatch, collection_request,
):
    artifact = ya.persist_generated_artifact(title="网页", html="<html><body>ok</body></html>", mode="chat")
    future = ["unknown future record", {"id": "future", "type": "future"}]
    ya._save_index(ya._load_index() + future)
    original = ya._save_index
    monkeypatch.setattr(ya, "_save_index", Mock(side_effect=OSError("disk full")))
    with pytest.raises(OSError):
        ya.delete_ws_artifact(artifact["path"])
    assert ya.resolve_ws_artifact(artifact["path"]).is_file()
    monkeypatch.setattr(ya, "_save_index", original)
    assert ya.delete_ws_artifact(artifact["path"])
    assert ya._load_index() == future


def test_collection_room_metadata_does_not_rewrite_snapshot(tmp_path, collection_request):
    room = ya.create_room("验证记录")
    artifact, _ = ya.collect_task_notes(collection_request.model_copy(update={"room": room["id"]}))
    path = tmp_path / ya._load_index()[0]["dataFileName"]
    original = path.read_bytes()
    assert ya.delete_room(room["id"])
    assert ya.read_task_note_collection(artifact.id).room == ""
    assert path.read_bytes() == original
    with pytest.raises(ValueError, match="藏品 ID"):
        ya.delete_ws_artifact(f"wsartifacts/{path.name}")
    assert path.read_bytes() == original


def test_room_delete_failure_keeps_membership(tmp_path, monkeypatch, collection_request):
    room = ya.create_room("验证记录")
    artifact, _ = ya.collect_task_notes(collection_request.model_copy(update={"room": room["id"]}))
    monkeypatch.setattr(ya, "_save_rooms", Mock(side_effect=OSError("disk full")))
    with pytest.raises(OSError):
        ya.delete_room(room["id"])
    assert ya.read_task_note_collection(artifact.id).room == room["id"]


@pytest.mark.parametrize("damage", ["content", "path", "symlink", "metadata"])
def test_collection_read_rejects_damaged_storage_without_overwriting(
    tmp_path, collection_request, damage,
):
    artifact, _ = ya.collect_task_notes(collection_request)
    entries = ya._load_index()
    path = tmp_path / entries[0]["dataFileName"]
    if damage == "content":
        path.write_text("broken")
    elif damage == "path":
        entries[0]["dataFileName"] = "../outside.json"
    elif damage == "metadata":
        del entries[0]["title"]
    else:
        source = tmp_path / "other" / "source.json"
        source.parent.mkdir()
        path.replace(source)
        path.symlink_to(source)
    ya._save_index(entries)
    before = path.read_bytes()
    with pytest.raises(ValueError, match="收藏"):
        ya.read_task_note_collection(artifact.id)
    assert path.read_bytes() == before


def test_collection_rejects_empty_material_and_missing_room(tmp_path, collection_request):
    with pytest.raises(ValueError, match="不能为空"):
        ya.collect_task_notes(collection_request.model_copy(update={
            "experience": collection_request.experience.model_copy(update={"text": " "}),
        }))
    with pytest.raises(ValueError, match="房间不存在"):
        ya.collect_task_notes(collection_request.model_copy(update={"room": "missing"}))
    assert not (tmp_path / "index.json").exists()


@pytest.mark.parametrize("name", ["index.json", "rooms.json", "unpublished.html"])
def test_legacy_delete_requires_an_indexed_html_artifact(tmp_path, collection_request, name):
    artifact, _ = ya.collect_task_notes(collection_request)
    ya.create_room("保留")
    if name == "unpublished.html":
        (tmp_path / name).write_text("<html><body>unpublished</body></html>")
    original = (tmp_path / name).read_bytes()
    assert not ya.delete_ws_artifact(f"wsartifacts/{name}")
    assert (tmp_path / name).read_bytes() == original
    assert ya.read_task_note_collection(artifact.id) == artifact


def test_legacy_delete_does_not_match_another_directory_by_basename(tmp_path, collection_request):
    artifact = ya.persist_generated_artifact(title="保留", html="<html><body>ok</body></html>", mode="chat")
    original = ya.resolve_ws_artifact(artifact["path"])
    nested = tmp_path / "nested" / original.name
    nested.parent.mkdir()
    nested.write_bytes(original.read_bytes())
    assert not ya.delete_ws_artifact(f"wsartifacts/nested/{original.name}")
    assert nested.is_file() and original.is_file()
    assert ya.list_ws_artifacts() == [artifact]


def test_id_operations_preserve_collection_body_and_source(tmp_path, collection_request):
    artifact, _ = ya.collect_task_notes(collection_request)
    file = tmp_path / ya._load_index()[0]["dataFileName"]
    original = file.read_bytes()
    room = ya.create_room("经验")
    assert ya.assign_room(None, room["id"], artifact_id=artifact.id)
    assert ya.rename_ws_artifact(None, "新标题", artifact_id=artifact.id)
    updated = ya.read_task_note_collection(artifact.id)
    assert updated.title == "新标题" and updated.room == room["id"]
    assert file.read_bytes() == original
    name, content = ya.artifact_export_content(artifact.id)
    assert name.endswith(".md")
    text = content.decode("utf-8")
    assert "新标题" in text and artifact.content.experience.text in text
    assert artifact.content.experience.context.run_id in text
    assert "user_selection" in text
    assert ya.delete_ws_artifact(None, artifact_id=artifact.id)
    assert not file.exists() and ya._load_index() == []


def test_id_delete_failure_preserves_collection_and_index(tmp_path, monkeypatch, collection_request):
    artifact, _ = ya.collect_task_notes(collection_request)
    file = tmp_path / ya._load_index()[0]["dataFileName"]
    original_unlink = Path.unlink
    def fail_unlink(path, *args, **kwargs):
        if path == file:
            raise OSError("permission denied")
        return original_unlink(path, *args, **kwargs)
    monkeypatch.setattr(Path, "unlink", fail_unlink)
    assert not ya.delete_ws_artifact(None, artifact_id=artifact.id)
    assert ya.read_task_note_collection(artifact.id) == artifact


@pytest.mark.parametrize("operation", ["assign", "rename", "delete"])
def test_item_mutations_reject_two_selectors_and_wrong_paths(tmp_path, collection_request, operation):
    artifact, _ = ya.collect_task_notes(collection_request)
    fn = {"assign": ya.assign_room, "rename": ya.rename_ws_artifact, "delete": ya.delete_ws_artifact}[operation]
    arguments = [] if operation == "delete" else ["new"]
    with pytest.raises(ValueError, match="选择"):
        fn("wsartifacts/some.html", *arguments, artifact_id=artifact.id)
    with pytest.raises(ValueError, match="不存在"):
        fn(None, *arguments, artifact_id="missing")
    assert ya.read_task_note_collection(artifact.id) == artifact


def test_html_id_mutations_and_export_still_use_same_index(tmp_path, collection_request):
    artifact = ya.persist_generated_artifact(title="页面", html="<html><body>old</body></html>", mode="chat")
    assert ya.rename_ws_artifact(None, "改名", artifact_id=artifact["id"])
    assert ya.assign_room(None, "", artifact_id=artifact["id"])
    name, content = ya.artifact_export_content(artifact["id"])
    assert name.endswith(".html") and b"old" in content
    assert ya.delete_ws_artifact(None, artifact_id=artifact["id"])
    assert ya.list_ws_artifacts() == []


def test_sse_finish_reason_terminates_without_done_marker() -> None:
    lines = [
        (
            b'data: {"choices":[{"delta":{"content":"<!doctype html><html>'
            b'<body>x</body></html>"},"finish_reason":"stop"}]}\n'
        ),
    ]

    assert ya._consume_openai_sse(lines).endswith("</html>")


def test_sse_total_deadline_raises_with_partial_marker() -> None:
    ticks = iter([0.0, 10.0, 301.0])
    lines = [
        b'data: {"choices":[{"delta":{"content":"<html>"}}]}\n',
        b": keep-alive\n",
    ]

    with pytest.raises(ya.ArtifactStreamError) as caught:
        ya._consume_openai_sse(
            lines,
            monotonic=lambda: next(ticks),
            total_timeout_sec=300.0,
        )

    assert caught.value.partial is True
    assert caught.value.fallback_allowed is False


def test_default_stream_budget_allows_content_after_five_minutes() -> None:
    ticks = iter([0.0, 301.0, 539.0])
    lines = [
        b'data: {"choices":[{"delta":{"content":"<!doctype html><html>"},"finish_reason":null}]}\n',
        b'data: {"choices":[{"delta":{"content":"<body>x</body></html>"},"finish_reason":"stop"}]}\n',
    ]

    assert ya._consume_openai_sse(
        lines,
        monotonic=lambda: next(ticks),
    ).endswith("</html>")
    assert (
        inspect.signature(ya._stream_openai_complete)
        .parameters["total_timeout_sec"]
        .default
        == inspect.signature(ya._consume_openai_sse)
        .parameters["total_timeout_sec"]
        .default
    )


def test_llm_complete_does_not_fallback_after_partial_stream(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    router = Mock()
    monkeypatch.setattr(
        "src.models_config.get_router",
        lambda: router,
    )
    monkeypatch.setattr(
        ya,
        "_stream_openai_complete",
        Mock(
            side_effect=ya.ArtifactStreamError(
                "stream interrupted",
                partial=True,
                fallback_allowed=False,
            )
        ),
    )

    with pytest.raises(ya.ArtifactStreamError, match="stream interrupted"):
        ya._llm_complete("prompt")

    router.complete.assert_not_called()


def test_llm_complete_falls_back_after_zero_content_startup_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    router = Mock()
    router.complete.return_value = "fallback"
    monkeypatch.setattr(
        "src.models_config.get_router",
        lambda: router,
    )
    monkeypatch.setattr(
        ya,
        "_stream_openai_complete",
        Mock(
            side_effect=ya.ArtifactStreamError(
                "connection failed before content",
                partial=False,
                fallback_allowed=True,
            )
        ),
    )

    assert ya._llm_complete("prompt") == "fallback"
    router.complete.assert_called_once_with("prompt")


def test_extract_html_strips_html_fence() -> None:
    raw = '好的，这是网页：\n```html\n<!DOCTYPE html><html><body>hi</body></html>\n```\n完成'
    out = ya.extract_html(raw)
    assert out.startswith("<!DOCTYPE html>")
    assert out.endswith("</html>")
    assert "好的" not in out and "完成" not in out


def test_extract_html_cuts_to_doctype_without_fence() -> None:
    raw = '这是给你的页面 <!DOCTYPE html><html>x</html>'
    assert ya.extract_html(raw).startswith("<!DOCTYPE html>")


def test_extract_html_bare_html_tag() -> None:
    raw = '闲聊 <html><body>y</body></html>'
    assert ya.extract_html(raw).startswith("<html>")


def test_extract_html_plain_fence_no_lang() -> None:
    raw = '```\n<!DOCTYPE html><html>z</html>\n```'
    assert ya.extract_html(raw) == "<!DOCTYPE html><html>z</html>"


def test_build_prompt_embeds_title_and_content() -> None:
    p = ya.build_prompt("周报", "# 本周\n- 做了 A")
    assert "周报" in p and "做了 A" in p
    assert "只输出 HTML 代码本身" in p


def test_build_revision_prompt_preserves_unrequested_content() -> None:
    prompt = ya.build_revision_prompt(
        "Token 供应链",
        "<!doctype html><html><body><h1>原内容</h1></body></html>",
        "把配色改成冷灰蓝",
    )

    assert "Token 供应链" in prompt
    assert "<h1>原内容</h1>" in prompt
    assert "把配色改成冷灰蓝" in prompt
    assert "未要求修改的事实、正文和结构尽量保留" in prompt
    assert "绝不编造" in prompt
    assert "只输出 HTML" in prompt


def test_revise_artifact_creates_independent_file_and_inherits_metadata(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ya, "ws_artifacts_dir", lambda: tmp_path)
    original = tmp_path / "artifact-original.html"
    original_html = "<!doctype html><html><body>原网页</body></html>"
    original.write_text(original_html, encoding="utf-8")
    (tmp_path / "index.json").write_text(
        json.dumps(
            [
                {
                    "id": "original",
                    "title": "原网页",
                    "fileName": original.name,
                    "createdAt": "2026-07-30T10:00:00",
                    "modeRaw": "note",
                    "room": "room-a",
                }
            ],
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(
        ya,
        "_llm_complete",
        lambda prompt, on_progress=None: (
            "<!doctype html><html><body>修改后的网页</body></html>"
        ),
    )

    revised = ya.revise_artifact(
        "wsartifacts/artifact-original.html",
        "改成冷灰蓝",
    )

    assert original.read_text(encoding="utf-8") == original_html
    assert revised["id"] != "original"
    assert revised["path"] != "wsartifacts/artifact-original.html"
    assert revised["title"] == "原网页 · 修改版"
    assert revised["room"] == "room-a"
    entries = json.loads((tmp_path / "index.json").read_text(encoding="utf-8"))
    assert entries[0]["modeRaw"] == "note"
    assert entries[0]["room"] == "room-a"
    assert entries[1]["id"] == "original"


def test_revise_artifact_rejects_missing_or_non_html_source(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ya, "ws_artifacts_dir", lambda: tmp_path)

    with pytest.raises(ValueError, match="原网页已不存在"):
        ya.revise_artifact("wsartifacts/missing.html", "调整配色")
    with pytest.raises(ValueError, match="不支持修改"):
        ya.revise_artifact("wsartifacts/source.txt", "调整配色")


def test_revise_artifact_rejects_path_traversal(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.yunbao_data import YunbaoDataError

    monkeypatch.setattr(ya, "ws_artifacts_dir", lambda: tmp_path)

    with pytest.raises(YunbaoDataError, match="路径越界"):
        ya.revise_artifact("wsartifacts/../../outside.html", "调整配色")


def test_store_roundtrip(tmp_path, monkeypatch) -> None:
    """generate 落盘 → list 出现 → resolve 命中 → delete 移除。用假 router 免真 LLM。"""
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    importlib.reload(ya)

    class _FakeRouter:
        def complete(self, prompt: str) -> str:  # noqa: ARG002
            return "```html\n<!DOCTYPE html><html><body>报告</body></html>\n```"

    import src.models_config as mc

    monkeypatch.setattr(mc, "get_router", lambda: _FakeRouter())

    art = ya.generate_artifact("测试网页", "# 内容", mode="chat")
    assert art["path"].startswith("wsartifacts/")
    assert art["title"] == "测试网页"

    items = ya.list_ws_artifacts()
    assert len(items) == 1 and items[0]["id"] == art["id"]

    target = ya.resolve_ws_artifact(art["path"])
    assert target.is_file() and "报告" in target.read_text(encoding="utf-8")

    assert ya.delete_ws_artifact(art["path"]) is True
    assert ya.list_ws_artifacts() == []


def test_resolve_ws_artifact_blocks_traversal(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    importlib.reload(ya)
    from src.yunbao_data import YunbaoDataError

    with pytest.raises(YunbaoDataError):
        ya.resolve_ws_artifact("wsartifacts/../../etc/passwd")


def test_make_html_embeddable_defers_legacy_tailwind_without_duplication() -> None:
    legacy = (
        '<!doctype html><head><script src="https://cdn.tailwindcss.com"></script>'
        "</head><body>可阅读正文</body>"
    )
    repaired = ya.make_html_embeddable(legacy)
    assert '<script defer src="https://cdn.tailwindcss.com">' in repaired
    assert "<body>可阅读正文</body>" in repaired
    assert ya.make_html_embeddable(repaired) == repaired


def test_make_html_embeddable_closes_a_truncated_legacy_body() -> None:
    truncated = "<!doctype html><html><body><main>仍可阅读"
    repaired = ya.make_html_embeddable(truncated)
    assert "<main>仍可阅读" in repaired
    assert repaired.endswith("</body>\n</html>")
    assert ya.make_html_embeddable(repaired) == repaired


def test_make_html_embeddable_replaces_head_only_legacy_blank_with_recovery() -> None:
    truncated = "<!doctype html><html><head><style>body { color: red"
    repaired = ya.make_html_embeddable(truncated)
    assert 'data-yunbao-artifact-recovery="incomplete"' in repaired
    assert "原始网页不完整" in repaired
    assert "<body" in repaired and "</html>" in repaired


def test_generate_artifact_persists_non_blocking_tailwind(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(ya, "ws_artifacts_dir", lambda: tmp_path)
    monkeypatch.setattr(
        ya,
        "_llm_complete",
        lambda _prompt, on_progress=None: (
            '<!doctype html><html><head><script src="https://cdn.tailwindcss.com"></script>'
            "</head><body>正文</body></html>"
        ),
    )
    art = ya.generate_artifact("非阻塞", "# 正文")
    html = ya.resolve_ws_artifact(art["path"]).read_text(encoding="utf-8")
    assert '<script defer src="https://cdn.tailwindcss.com">' in html


def test_generate_artifact_rejects_truncated_html_before_indexing(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(ya, "ws_artifacts_dir", lambda: tmp_path)
    monkeypatch.setattr(
        ya,
        "_llm_complete",
        lambda _prompt, on_progress=None: (
            "<!doctype html><html><head><style>body { color: red"
        ),
    )

    with pytest.raises(ValueError, match="网页不完整"):
        ya.generate_artifact("截断网页", "# 正文")

    assert not list(tmp_path.glob("artifact-*.html"))
    assert ya.list_ws_artifacts() == []


def test_media_endpoint_repairs_legacy_html_without_rewriting_it(tmp_path, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    from src.main import app

    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    importlib.reload(ya)
    legacy = (
        '<!doctype html><head><script src="https://cdn.tailwindcss.com"></script>'
        "</head><body><main>端点可见正文</main></body>"
    )
    target = ya.ws_artifacts_dir() / "legacy.html"
    target.write_text(legacy, encoding="utf-8")

    response = TestClient(app).get(
        "/api/yunbao/media",
        params={"path": "wsartifacts/legacy.html"},
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert "attachment" not in response.headers.get("content-disposition", "")
    assert '<script defer src="https://cdn.tailwindcss.com">' in response.text
    assert "<main>端点可见正文</main>" in response.text
    assert target.read_text(encoding="utf-8") == legacy


def test_rooms_crud_and_assign(tmp_path, monkeypatch) -> None:
    """#79 储藏间：创建/重命名/入间(拖入)/移出/删房间藏品退回主馆。"""
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    importlib.reload(ya)

    class _FakeRouter:
        def complete(self, prompt: str) -> str:  # noqa: ARG002
            return "<!DOCTYPE html><html><body>x</body></html>"

    import src.models_config as mc

    monkeypatch.setattr(mc, "get_router", lambda: _FakeRouter())
    art = ya.generate_artifact("展品A", "# a")

    room = ya.create_room("病理云专题")
    assert room and room["id"].startswith("room_")
    assert ya.create_room("病理云专题")["id"] == room["id"]  # 同名幂等
    assert ya.rename_room(room["id"], "病理云")
    assert ya.list_rooms()[0]["name"] == "病理云"

    assert ya.assign_room(art["path"], room["id"])
    assert ya.list_ws_artifacts()[0]["room"] == room["id"]
    assert ya.assign_room(art["path"], "")  # 移出回主馆
    assert ya.list_ws_artifacts()[0]["room"] == ""

    ya.assign_room(art["path"], room["id"])
    assert ya.delete_room(room["id"])  # 删房间→藏品退回主馆
    assert ya.list_rooms() == []
    assert ya.list_ws_artifacts()[0]["room"] == ""
    assert not ya.assign_room(art["path"], "room_ghost")  # 幽灵房间拒绝
