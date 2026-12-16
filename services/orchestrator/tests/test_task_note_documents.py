"""Explicit checks read registered MD through the original file owner only."""

import asyncio
import json
from copy import deepcopy
from dataclasses import replace

import pytest
from pydantic import TypeAdapter, ValidationError

from src import task_notes_store as store
from src.task_notes import TaskNoteError, TaskNoteEvolutionTarget, TaskNoteKeyDocument, TaskNoteSourceKey, TaskNoteSourceRef
from src.task_notes_evidence import validate_note_references
from src.task_notes_sources import capture_note_sources
from test_task_notes_service import (
    check_candidate, check_generation_candidate, evolution_candidate, merge, request, router_for, service_module, state,
)


def registered(*paths):
    original = merge(candidate=evolution_candidate())
    original.evolution.summaries[-1].documents = [TaskNoteKeyDocument(
        title=f"方案 {index + 1}", location=path,
        purpose={"text": "本任务方案依据", "basis": "source", "sources": [{
            "key": {"kind": "message", "run_id": original.run_id, "message_id": "m-doc"}, "excerpt": path,
        }]},
        requirement_refs=[], decision_refs=[],
    ) for index, path in enumerate(paths)]
    return original


def document_state(original):
    source = state()
    source["messages"].append({"id": "m-doc", "agent": "User", "text": "方案位置：" + "、".join(
        item.location for summary in original.evolution.summaries for item in summary.documents
    )})
    return source


def capture(original, **changes):
    from src.task_notes_sources import capture_check_documents

    body = request(original, purpose="check", **changes)
    return capture_check_documents(capture_note_sources(document_state(original)), original, body)


def bind_root(monkeypatch, root):
    calls = []
    monkeypatch.setattr("src.run_history.get_run_record", lambda run_id: {"run_id": run_id, "workspace_id": "ws-bound"})
    def resolve(run_id):
        calls.append(run_id)
        return root
    monkeypatch.setattr("src.workspace.resolve_run_workspace_path", resolve)
    return calls


@pytest.mark.parametrize("has_record", [False, True])
async def test_check_reads_explicit_md_attachment_before_evolution_and_preserves_receipt(tmp_path, monkeypatch, has_record):
    """A plan attached by the user must not depend on an earlier organize."""
    original = merge() if has_record else None
    if original:
        store.save(original, None, 0)
    (tmp_path / "plan.md").write_text("先核对主目标与实际工作，再考虑外围完善。")
    calls = bind_root(monkeypatch, tmp_path)
    source = state()
    source["messages"][0]["text"] += "\n按这份方案检查：[file: plan.md]"
    seen = []

    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        files = [item for item in payload["sources"]["sources"] if item["key"]["kind"] == "file"]
        assert len(files) == 1
        read = files[0]["data"]["document_read"]
        assert read["segments"][0]["text"] == "先核对主目标与实际工作，再考虑外围完善。"
        candidate = check_generation_candidate()
        candidate["check"]["findings"][0]["agreement"]["sources"] = [read["segments"][0]["reference_id"]]
        seen.append(payload)
        return json.dumps(candidate)

    service = service_module()
    body = request(original, purpose="check")
    saved = await service.generate_note_update(source, body, router=router_for(response), model_id="chosen")
    assert saved.evolution is None
    assert saved.entries == (original.entries if original else [])
    read = saved.checks[-1].document_reads[0]
    assert read.key.document_id == saved.id
    assert saved.checks[-1].findings[0].agreement.sources[0].key == read.key
    assert store.load("run-a") == saved
    assert await service.generate_note_update(source, body, router=router_for(response), model_id="chosen") == saved
    assert len(seen) == 1 and calls == ["run-a"]


def test_task_record_reads_same_name_imports_by_original_path_in_order(tmp_path, monkeypatch):
    import base64

    from src.task_notes_sources import capture_check_documents
    from src.workspace_attachments import save_run_document_attachment

    name = "方案[终].md"
    bind_root(monkeypatch, tmp_path)
    paths = [
        save_run_document_attachment("run-a", name, base64.b64encode(text.encode()).decode())["path"]
        for text in ("first", "second")
    ]
    source = state()
    source["messages"][0]["text"] += "\n" + "\n".join(f"[file: {path}]" for path in reversed(paths))
    captured = capture_check_documents(capture_note_sources(source), None, request(purpose="check"))
    assert [item.title for item in captured.document_reads] == [name, name]
    assert [item.segments[0].text for item in captured.document_reads] == ["second", "first"]


@pytest.mark.parametrize("agent,text", [
    ("Assistant", "[file: plan.md]"),
    ("System", "[file: plan.md]"),
    ("User", "方案在 plan.md，不是附入的文件"),
    ("User", "[file: https://example.com/plan.md] [file: image.png]"),
])
def test_unregistered_document_discovery_uses_only_user_md_attachments(monkeypatch, agent, text):
    from src.task_notes_sources import capture_check_documents

    calls = bind_root(monkeypatch, None)
    source = state()
    source["messages"].append({"id": "m-file", "agent": agent, "text": text})
    captured = capture_check_documents(capture_note_sources(source), None, request(purpose="check"))
    assert not captured.document_reads and not calls


def test_attachment_read_obeys_message_range_and_deduplicates_registered_path(tmp_path, monkeypatch):
    from src.task_notes_sources import capture_check_documents
    from src.task_notes import TaskNoteMessageRange

    original = registered("plan.md")
    (tmp_path / "plan.md").write_text("本次方案")
    bind_root(monkeypatch, tmp_path)
    source = document_state(original)
    source["messages"][0]["text"] += " [file: old.md]"
    source["messages"][-1]["text"] += " [file: plan.md]"
    scope = TaskNoteMessageRange(first_message_id="m-doc", last_message_id="m-doc")
    captured = capture_check_documents(capture_note_sources(source, scope), original, request(original, purpose="check", range=scope))
    assert [item.key.path for item in captured.document_reads] == ["plan.md"]


def test_unregistered_attachments_do_not_expand_selected_entry_scope(monkeypatch):
    from src.task_notes_sources import capture_check_documents

    original = merge()
    source = state()
    source["messages"][0]["text"] += " [file: plan.md]"
    calls = bind_root(monkeypatch, None)
    captured = capture_check_documents(capture_note_sources(source), original,
        request(original, purpose="check", entry_ids=[original.entries[0].id]))
    assert not captured.document_reads and not calls


def test_first_check_attachment_reads_keep_bounds_and_unavailable_evidence(tmp_path, monkeypatch):
    from src.task_notes_sources import capture_check_documents

    bind_root(monkeypatch, tmp_path)
    (tmp_path / "plan.md").write_text("目标\n" + "计划正文\n" * 2000 + "下一步\n")
    source = state()
    source["messages"][0]["text"] += " [file: older.md] [file: omitted.md] [file: plan.md] [file: missing.md]"
    captured = capture_check_documents(capture_note_sources(source), None, request(purpose="check"))
    assert [read.key.path for read in captured.document_reads] == ["omitted.md", "plan.md", "missing.md"]
    assert [read.status for read in captured.document_reads] == ["unavailable", "read", "unavailable"]
    assert sum(len(part.text) for part in captured.document_reads[1].segments) <= 8000
    assert captured.document_reads[1].limitations
    assert "document_id" not in captured.model_dump(mode="json")
    assert "另有 1 份未读取" in "".join(captured.source_range.limitations)


def test_read_uses_persisted_project_not_later_active_project(tmp_path):
    from src import run_history, workspace
    from src.run_state_store import save_run_state
    from src.state import initial_state

    original_root, active_root = tmp_path / "original", tmp_path / "active"
    original_root.mkdir()
    active_root.mkdir()
    (original_root / "plan.md").write_text("任务原项目的目标")
    (active_root / "plan.md").write_text("不属于本任务的其他目标")
    binding = workspace.add_workspace(str(original_root))
    run_history.upsert_session({"run_id": "run-a", "workspace_id": binding["id"], "title": "原任务"})
    source = initial_state("run-a")
    source.update(workspace_id=binding["id"], workspace_path=str(original_root), messages=state()["messages"])
    save_run_state(source)
    active = workspace.add_workspace(str(active_root))

    captured = capture(registered("plan.md"))
    assert captured.document_reads[0].segments[0].text == "任务原项目的目标"
    assert workspace.get_workspace()["id"] == active["id"]
    assert "不属于本任务" not in captured.model_dump_json()


@pytest.mark.parametrize("identity", [None, {"workspace_id": ""}])
def test_missing_project_never_falls_back(tmp_path, monkeypatch, identity):
    from src import workspace

    (tmp_path / "plan.md").write_text("当前项目里同名但不属于任务的方案")
    workspace.add_workspace(str(tmp_path))
    monkeypatch.setattr("src.run_history.get_run_record", lambda _: identity)
    monkeypatch.setattr("src.workspace.resolve_run_workspace_path", lambda _: pytest.fail("unbound or other Runtime must not use Clutch/current project"))

    captured = capture(registered("plan.md"))
    read = captured.document_reads[0]
    assert read.status == "unavailable" and not read.segments
    assert any("未" in item for item in read.limitations)
    assert "当前项目里同名" not in captured.model_dump_json()


def test_registered_md_uses_run_file_owner_and_keeps_read_time_lines_and_identity(tmp_path, monkeypatch):
    text = "# 已确认方案\n\n目标：保留初始约束。\n下一步：完成安装验证。\n"
    (tmp_path / "plan.md").write_text(text)
    calls = bind_root(monkeypatch, tmp_path)
    original = registered("plan.md", "plan.md")
    before = deepcopy(original)
    captured = capture(original)
    assert calls == ["run-a"]
    assert len(captured.document_reads) == 1
    read = captured.document_reads[0]
    assert read.status == "read" and read.captured_at
    assert read.key.model_dump() == {
        "kind": "file", "run_id": "run-a", "document_id": original.id,
        "request_id": "update-1", "path": "plan.md",
    }
    assert read.total_lines == 4
    assert [segment.model_dump() for segment in read.segments] == [{
        "first_line": 1, "last_line": 4, "text": text,
    }]
    source = next(item for item in captured.sources if item.key.kind == "file")
    assert source.text == text and source.data["document_read"] == read.model_dump(mode="json")
    assert "document_reads" not in captured.model_dump(mode="json"), "no duplicate file bodies in model payload"
    assert original == before and (tmp_path / "plan.md").read_text() == text


def test_large_md_selection_keeps_head_tail_and_marks_omitted_middle(tmp_path, monkeypatch):
    text = "初始目标必须保留\n" + ("未选中的普通过程材料。" * 12 + "\n") * 100 + "最近计划：完成用户验收。\n"
    (tmp_path / "plan.md").write_text(text)
    bind_root(monkeypatch, tmp_path)
    captured = capture(registered("plan.md"))
    read = captured.document_reads[0]
    assert read.status == "read" and len(read.segments) == 2
    assert "初始目标必须保留" in read.segments[0].text
    assert "最近计划：完成用户验收" in read.segments[-1].text
    assert read.segments[0].last_line < read.segments[-1].first_line
    assert sum(len(segment.text) for segment in read.segments) <= 8000
    assert captured.source_range.coverage == "partial"
    assert any("中间" in item for item in read.limitations)
    source = next(item for item in captured.sources if item.key.kind == "file")
    from src.task_notes import TaskNoteSourceRef
    with pytest.raises(TaskNoteError, match="摘录"):
        validate_note_references([TaskNoteSourceRef(key=source.key, excerpt=source.text)], captured)


def test_only_three_recent_registered_documents_are_read(tmp_path, monkeypatch):
    from src import workspace

    paths = [f"plan-{index}.md" for index in range(5)]
    for path in paths:
        (tmp_path / path).write_text(f"原文 {path}")
    bind_root(monkeypatch, tmp_path)
    reads = []
    original_read = workspace.read_file
    def read(path, **kwargs):
        reads.append(path)
        return original_read(path, **kwargs)
    monkeypatch.setattr(workspace, "read_file", read)
    captured = capture(registered(*paths))
    assert reads == paths[-3:] and [item.key.path for item in captured.document_reads] == paths[-3:]
    assert any("另有 2 份未读取" in item for item in captured.source_range.limitations)


@pytest.mark.parametrize("text, status", [("", "read"), ("超" * 9000, "read"), ("超" * 512001, "unavailable")])
def test_empty_single_long_line_and_file_size_limit_keep_truthful_scope(tmp_path, monkeypatch, text, status):
    (tmp_path / "plan.md").write_text(text)
    bind_root(monkeypatch, tmp_path)
    captured = capture(registered("plan.md"))
    read = captured.document_reads[0]
    assert read.status == status and not read.segments
    if status == "read":
        assert read.total_lines == (0 if not text else 1)
    else:
        assert read.total_lines is None
    assert read.limitations


@pytest.mark.parametrize("path", ["missing.md", "../outside.md", "escape.md"])
def test_missing_outside_or_symlink_file_is_visible_unknown_not_a_fallback(tmp_path, monkeypatch, path):
    root = tmp_path / "project"
    root.mkdir()
    (tmp_path / "outside.md").write_text("不可被跨项目读取的目标")
    (root / "escape.md").symlink_to(tmp_path / "outside.md")
    bind_root(monkeypatch, root)
    captured = capture(registered(path))
    read = captured.document_reads[0]
    assert read.status == "unavailable" and not read.segments and read.total_lines is None
    assert read.limitations and captured.source_range.coverage == "partial"
    assert "不可被跨项目" not in captured.model_dump_json()


def test_local_check_does_not_expand_to_unrelated_registered_documents(tmp_path, monkeypatch):
    (tmp_path / "plan.md").write_text("不在局部范围的方案")
    calls = bind_root(monkeypatch, tmp_path)
    original = registered("plan.md")
    target = {"node_id": original.evolution.nodes[1].id, "report_revision": 1}
    local = capture(original, focus=target)
    assert not local.document_reads and not calls
    original.evolution.summaries[-1].documents[0].decision_refs = [TaskNoteEvolutionTarget.model_validate(target)]
    local = capture(original, focus=target)
    assert len(local.document_reads) == 1 and calls == ["run-a"]


def test_non_md_and_unregistered_paths_do_not_trigger_file_reads(monkeypatch):
    calls = bind_root(monkeypatch, None)
    captured = capture(registered("https://example.com/plan.md", "output.png"))
    assert not captured.document_reads and not calls
    assert any("文档" in item for item in captured.source_range.limitations)


def test_local_message_range_does_not_reopen_a_document_from_older_file_reference(tmp_path, monkeypatch):
    from src.task_notes_merge import merge_note_update
    from src.task_notes_sources import capture_check_documents

    (tmp_path / "plan.md").write_text("plan.md 中的旧依据")
    calls = bind_root(monkeypatch, tmp_path)
    original = registered("plan.md")
    prior_capture = capture(original)
    prior = merge_note_update(original, check_candidate(), prior_capture, request(original, purpose="check"), is_report_tool=lambda _: False)
    prior.evolution.summaries[-1].documents[0].purpose.sources = [TaskNoteSourceRef.model_validate({
        "key": prior_capture.document_reads[0].key, "excerpt": "plan.md",
    })]
    body = request(prior, "local-check", purpose="check", range={"first_message_id": "m1", "last_message_id": "m2"})
    local = capture_note_sources(document_state(prior), body.range, document=prior)
    selected = capture_check_documents(local, prior, body)
    assert not selected.document_reads and calls == ["run-a"], "an old file citation is not a message in this scope"


async def test_one_check_persists_actual_file_sources_and_replay_never_rereads(tmp_path, monkeypatch):
    from jsonschema import Draft202012Validator

    path = tmp_path / "plan.md"
    path.write_text("# 有效方案\n保留已确认约束，安装验证仍待补。\n")
    calls = bind_root(monkeypatch, tmp_path)
    original = registered("plan.md")
    store.save(original, None, 0)
    requests = []
    async def response(**kwargs):
        requests.append(kwargs)
        payload = json.loads(kwargs["messages"][1]["content"])
        source = next(item for item in payload["sources"]["sources"] if item["key"]["kind"] == "file" and item["key"]["request_id"] == payload["check_request_id"])
        result = check_generation_candidate()
        assert source["text"] == "", "line-numbered file content enters model context once"
        result["check"]["findings"][0]["agreement"]["sources"] = [
            source["data"]["document_read"]["segments"][0]["reference_id"],
        ]
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        Draft202012Validator.check_schema(schema)
        Draft202012Validator(schema).validate(result)
        return json.dumps(result)
    service = service_module()
    body = request(original, purpose="check")
    result = await service.generate_note_update(document_state(original), body, router=router_for(response), model_id="chosen")
    assert len(result.checks[-1].document_reads) == 1
    assert result.checks[-1].document_reads[0].segments[0].text == path.read_text()
    assert "当前文件不证明历史版本" in requests[0]["messages"][0]["content"]
    assert store.load("run-a") == result and original.checks == []
    path.write_text("已经改写的新目标，不得冒充上次读取。")
    assert await service.generate_note_update(document_state(original), body, router=router_for(response), model_id="chosen") == result
    assert len(requests) == 1 and calls == ["run-a"]
    following = await service.generate_note_update(document_state(result), request(result, "next-check", purpose="check"), router=router_for(response), model_id="chosen")
    payload = json.loads(requests[-1]["messages"][1]["content"])
    files = [item for item in payload["sources"]["sources"] if item["key"]["kind"] == "file"]
    assert {item["key"]["request_id"] for item in files} == {"update-1", "next-check"}
    assert following.checks[0] == result.checks[0]
    assert following.checks[-1].document_reads[0].segments[0].text == path.read_text()
    assert following.checks[0].document_reads[0].segments[0].text != path.read_text()
    assert store.load("run-a") == following and len(requests) == 2 and calls == ["run-a", "run-a"]


async def test_check_selects_one_captured_file_segment_not_unread_gaps(tmp_path, monkeypatch):
    text = "\n".join(f"第 {index} 行：保留原目标与待确认事项。" for index in range(1000))
    (tmp_path / "plan.md").write_text(text)
    bind_root(monkeypatch, tmp_path)
    original = registered("plan.md")
    store.save(original, None, 0)

    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        source = next(item for item in payload["sources"]["sources"] if item["key"]["kind"] == "file")
        segments = source["data"]["document_read"]["segments"]
        assert len(segments) > 1
        assert "reference_id" not in source, "unread gaps cannot be selected as a whole file"
        return json.dumps({"check": {
            "findings": [], "unknowns": [{"text": "文件保留待确认事项", "basis": "inference",
                                         "sources": [segments[-1]["reference_id"]]}],
        }})

    result = await service_module().generate_note_update(
        document_state(original), request(original, purpose="check"), router=router_for(response), model_id="chosen",
    )
    read = result.checks[-1].document_reads[0]
    ref = result.checks[-1].unknowns[0].sources[0]
    assert ref.key == read.key and ref.excerpt == read.segments[-1].text
    assert ref.excerpt != text and result.entries == original.entries
    assert "reference_id" not in store.record_path("run-a").read_text()


@pytest.mark.parametrize("scope", [
    {},
    {"range": {"first_message_id": "m1", "last_message_id": "m2"}},
])
async def test_organize_reuses_last_registered_plan_read_without_reading_current_file(tmp_path, monkeypatch, scope):
    from src.task_notes_merge import merge_note_update

    path = tmp_path / "plan.md"
    calls = bind_root(monkeypatch, tmp_path)
    original = registered("plan.md")
    store.save(original, None, 0)
    previous = original
    for number, text in enumerate(["先完成草稿。", "先核实关键数据，再交付简报。"]):
        path.write_text(text)
        captured = capture(previous, request_id=f"read-{number}")
        updated = merge_note_update(previous, check_candidate(), captured,
                                    request(previous, f"read-{number}", purpose="check"),
                                    is_report_tool=lambda _: False)
        previous = store.save(updated, previous.id, previous.revision)
    path.write_text("此后改写的当前文件，不能冒充历史核对。")
    monkeypatch.setattr("src.workspace.read_file", lambda *args, **kwargs: pytest.fail("organize must not read current files"))
    latest = previous.checks[-1].document_reads[0]
    requests = []

    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        requests.append(payload)
        if scope:
            messages = [item["key"]["message_id"] for item in payload["sources"]["sources"]
                        if item["key"]["kind"] == "message"]
            assert messages == ["m1", "m2"], "saved plan context must not widen the selected execution range"
        assert "previous_check" not in payload, "reuse evidence, not the previous check's conclusions"
        files = [item for item in payload["sources"]["sources"] if item["key"]["kind"] == "file"]
        assert len(files) == 1, "the latest retained plan must reach organization without duplicating old snapshots"
        assert files[0]["key"] == latest.key.model_dump(mode="json")
        assert files[0]["data"]["document_read"]["captured_at"] == latest.captured_at
        segment = files[0]["data"]["document_read"]["segments"][0]
        assert segment["text"] == "先核实关键数据，再交付简报。"
        assert "不是本次文件读取" in " ".join(payload["sources"]["source_range"]["limitations"])
        return json.dumps({"updates": [], "creates": [], "evolution": {"overview": None if scope else {
            "text": segment["text"], "basis": "source", "sources": [segment["reference_id"]],
        }, "updates": [{
            "node_id": previous.evolution.nodes[0].id,
            "report": {"summary": {"text": segment["text"], "basis": "source", "sources": [segment["reference_id"]]},
                       "instruction": None, "choice": None, "result": None, "status": "unknown",
                       "remaining_questions": [], "evidence_refs": [], "return_to_node_id": None},
        }]}})

    result = await service_module().generate_note_update(
        document_state(previous), request(previous, "organize-after-check", **scope),
        router=router_for(response), model_id="chosen",
    )
    assert len(requests) == 1 and calls == ["run-a", "run-a"]
    assert result.checks == previous.checks
    ref = result.evolution.nodes[0].reports[-1].summary.sources[0]
    assert ref.key == latest.key and ref.excerpt == latest.segments[0].text
    assert store.load("run-a") == result


def test_entry_only_organization_does_not_import_task_wide_prior_plan_reads(tmp_path, monkeypatch):
    from src.task_notes_merge import merge_note_update

    (tmp_path / "plan.md").write_text("完整任务的历史计划")
    bind_root(monkeypatch, tmp_path)
    original = registered("plan.md")
    previous = merge_note_update(original, check_candidate(), capture(original), request(original, purpose="check"),
                                 is_report_tool=lambda _: False)
    body = request(previous, "local-organize", entry_ids=["one-selected-entry"])
    captured = capture_note_sources(document_state(previous), body.range, document=previous)
    _, payload = service_module()._bounded_update_input(captured, previous, [], body, system="", budget=100000)
    assert not [item for item in json.loads(payload)["sources"]["sources"] if item["key"]["kind"] == "file"]


def test_local_organization_does_not_add_unregistered_reads_or_drop_plan_to_fit_budget(tmp_path, monkeypatch):
    from src.task_notes_merge import merge_note_update

    (tmp_path / "plan.md").write_text("已保存的任务目标与交付范围。" * 80)
    (tmp_path / "other.md").write_text("未登记的其他资料。")
    bind_root(monkeypatch, tmp_path)
    original = registered("plan.md", "other.md")
    previous = merge_note_update(original, check_candidate(), capture(original), request(original, purpose="check"),
                                 is_report_tool=lambda _: False)
    previous.evolution.summaries[-1].documents.pop()
    body = request(previous, "local-organize", range={"first_message_id": "m1", "last_message_id": "m2"})
    captured = capture_note_sources(document_state(previous), body.range, document=previous)
    service = service_module()
    _, payload = service._bounded_update_input(captured, previous, [], body, system="", budget=100000)
    files = [item for item in json.loads(payload)["sources"]["sources"] if item["key"]["kind"] == "file"]
    assert [item["key"]["path"] for item in files] == ["plan.md"]
    without_reads = previous.model_copy(update={"checks": []})
    _, base_payload = service._bounded_update_input(captured, without_reads, [], body, system="", budget=100000)
    budget = service.estimate_request_budget_tokens([
        {"role": "system", "content": ""}, {"role": "user", "content": base_payload},
    ], None) + 100
    # This capacity fits the messages and saved goal. The additional plan is
    # required evidence, not optional text that may be dropped to make it fit.
    service._bounded_update_input(captured, without_reads, [], body, system="", budget=budget)
    with pytest.raises(TaskNoteError) as error:
        service._bounded_update_input(captured, previous, [], body, system="", budget=budget)
    assert error.value.detail["code"] == "MATERIAL_TOO_LARGE"
    assert error.value.detail["required_input_tokens"] > budget


def test_organization_retains_latest_unavailable_read_not_older_success(tmp_path, monkeypatch):
    from src.task_notes_merge import merge_note_update

    (tmp_path / "plan.md").write_text("曾经读到的计划")
    bind_root(monkeypatch, tmp_path)
    original = registered("plan.md")
    previous = merge_note_update(original, check_candidate(), capture(original), request(original, purpose="check"),
                                 is_report_tool=lambda _: False)

    def unavailable(*args, **kwargs):
        raise OSError("当前文件不可读")

    monkeypatch.setattr("src.workspace.read_file", unavailable)
    latest = merge_note_update(previous, check_candidate(), capture(previous, request_id="read-failed"),
                              request(previous, "read-failed", purpose="check"), is_report_tool=lambda _: False)
    captured = capture_note_sources(document_state(latest), document=latest)
    _, payload = service_module()._bounded_update_input(captured, latest, [], request(latest, "organize-latest"), system="", budget=100000)
    files = [item for item in json.loads(payload)["sources"]["sources"] if item["key"]["kind"] == "file"]
    assert len(files) == 1
    assert files[0]["key"]["request_id"] == "read-failed"
    assert files[0]["data"]["document_read"]["status"] == "unavailable"
    assert files[0]["data"]["document_read"]["segments"] == []
    assert "reference_id" not in files[0], "unavailable reads are not quotable text"
    assert previous.checks[0].document_reads[0].segments[0].text == "曾经读到的计划"


def test_organization_bounds_registered_reads_and_keeps_them_under_input_budget(tmp_path, monkeypatch):
    from src.task_notes_merge import merge_note_update

    paths = [f"plan-{index}.md" for index in range(4)]
    for path in paths:
        (tmp_path / path).write_text(f"原约定：{path}")
    bind_root(monkeypatch, tmp_path)
    original = registered(*paths[:3])
    previous = merge_note_update(original, check_candidate(), capture(original), request(original, purpose="check"),
                                 is_report_tool=lambda _: False)
    previous.evolution.summaries[-1].documents = registered(*paths).evolution.summaries[-1].documents
    latest = merge_note_update(previous, check_candidate(), capture(previous, request_id="read-new-plan"),
                              request(previous, "read-new-plan", purpose="check"), is_report_tool=lambda _: False)
    source = document_state(latest)
    source["messages"][1:1] = [{"id": f"routine-{index}", "agent": "Assistant", "text": "常规进度报告" * 500}
                              for index in range(30)]
    captured = capture_note_sources(source, document=latest)
    before = captured.model_dump(mode="json")
    bounded, payload = service_module()._bounded_update_input(captured, latest, [], request(latest, "organize-latest"), system="", budget=8000)
    files = [item for item in json.loads(payload)["sources"]["sources"] if item["key"]["kind"] == "file"]
    assert {item["key"]["path"] for item in files} == set(paths[-3:])
    assert {item["key"]["request_id"] for item in files} == {"read-new-plan"}
    assert bounded.source_range.input_selection.omitted_source_count > 0
    assert bounded.source_range.coverage == "partial"
    assert any("另有 1 份未主动补入" in item for item in bounded.source_range.limitations)
    assert captured.model_dump(mode="json") == before
    with pytest.raises(TaskNoteError) as error:
        service_module()._bounded_update_input(captured, latest, [], request(latest, "organize-latest"), system="", budget=10)
    assert error.value.detail["code"] == "MATERIAL_TOO_LARGE"


async def test_cancel_during_document_read_never_calls_model_or_saves(tmp_path, monkeypatch):
    import threading
    entered, release = threading.Event(), threading.Event()
    original = registered("plan.md")
    store.save(original, None, 0)
    bind_root(monkeypatch, tmp_path)
    def blocked(*args, **kwargs):
        entered.set()
        assert release.wait(3)
        return "不得迟到保存"
    monkeypatch.setattr("src.workspace.read_file", blocked)
    async def response(**kwargs):
        pytest.fail("cancelled file read must not start a model")
    work = asyncio.create_task(service_module().generate_note_update(
        document_state(original), request(original, purpose="check"), router=router_for(response), model_id="chosen",
    ))
    try:
        assert await asyncio.to_thread(entered.wait, 1)
        work.cancel()
        with pytest.raises(asyncio.CancelledError):
            await work
    finally:
        release.set()
    assert store.load("run-a") == original


async def test_required_document_input_over_budget_never_calls_model_or_saves(tmp_path, monkeypatch):
    (tmp_path / "plan.md").write_text("不能遗失的原目标与验收约束。\n" * 350)
    calls = bind_root(monkeypatch, tmp_path)
    original = registered("plan.md")
    store.save(original, None, 0)
    async def response(**kwargs):
        pytest.fail("an over-budget check must not call the model")
    router = router_for(response)
    router.register_model(replace(router._models["chosen"], context_window=4096))
    with pytest.raises(TaskNoteError) as failure:
        await service_module().generate_note_update(document_state(original), request(original, purpose="check"), router=router, model_id="chosen")
    assert failure.value.detail["code"] == "MATERIAL_TOO_LARGE"
    assert calls == ["run-a"] and store.load("run-a") == original


async def test_ordinary_update_never_rereads_registered_files_or_expands_file_schema(tmp_path, monkeypatch):
    original = registered("plan.md")
    store.save(original, None, 0)
    monkeypatch.setattr("src.workspace.read_file", lambda *args, **kwargs: pytest.fail("ordinary updates must not read MD"))
    monkeypatch.setattr("src.workspace.resolve_run_workspace_path", lambda _: pytest.fail("ordinary updates must not resolve a file root"))
    calls = []
    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"creates": [], "updates": []})
    result = await service_module().generate_note_update(
        document_state(original), request(original), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1 and not result.checks
    assert "FileSourceKey" not in calls[0]["messages"][0]["content"]
    assert "check_request_id" not in json.loads(calls[0]["messages"][1]["content"])
    assert result.evolution == original.evolution


def test_file_source_is_bound_to_saved_read_not_current_files(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from src.main import app
    from src.task_notes_merge import merge_note_update

    path = tmp_path / "plan.md"
    path.write_text("保存时的方案原文")
    bind_root(monkeypatch, tmp_path)
    original = registered("plan.md")
    captured = capture(original)
    saved = merge_note_update(original, check_candidate(), captured, request(original, purpose="check"), is_report_tool=lambda _: False)
    store.save(original, None, 0)
    store.save(saved, original.id, original.revision)
    key = captured.document_reads[0].key.model_dump(mode="json")
    path.unlink()
    monkeypatch.setattr("src.workspace.read_file", lambda *args, **kwargs: pytest.fail("historical source reads must not re-read current MD"))
    monkeypatch.setattr("src.routes.task_notes._task_state", lambda *args: pytest.fail("saved file evidence does not require a current Runtime"))
    client = TestClient(app)
    response = client.post("/api/yunbao/task-notes/run-a/source", json=key)
    assert response.status_code == 200, response.text
    assert response.json()["text"] == "保存时的方案原文"
    assert client.post("/api/yunbao/task-notes/run-a/source", json={**key, "run_id": "other"}).status_code == 403
    assert client.post("/api/yunbao/task-notes/run-a/source", json={**key, "request_id": "unknown"}).status_code == 404
    assert client.post("/api/yunbao/task-notes/run-a/source", json={**key, "path": "unread.md"}).status_code == 404
    assert TypeAdapter(TaskNoteSourceKey).validate_python(key).kind == "file"
    raw = saved.model_dump(mode="json")
    raw["checks"][-1]["document_reads"][0]["key"]["document_id"] = "different-record"
    with pytest.raises(ValidationError, match="文档读取"):
        type(saved).model_validate(raw)


def test_full_museum_snapshot_keeps_original_file_read_without_source_task(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from src.main import app
    from src import yunbao_artifacts
    from src.task_notes_merge import merge_note_update

    path = tmp_path / "plan.md"
    path.write_text("收藏时固定的文档原文")
    bind_root(monkeypatch, tmp_path)
    original = registered("plan.md")
    captured = capture(original)
    saved = merge_note_update(original, check_candidate(), captured, request(original, purpose="check"), is_report_tool=lambda _: False)
    store.save(original, None, 0)
    store.save(saved, original.id, original.revision)
    artifact, _ = yunbao_artifacts.collect_task_notes({
        "request_id": "collect-read", "title": "固定历程", "room": "", "kind": "snapshot",
        "run_id": saved.run_id, "document_id": saved.id, "revision": saved.revision,
    })
    store.record_path(saved.run_id).unlink()
    path.unlink()
    monkeypatch.setattr("src.workspace.read_file", lambda *args, **kwargs: pytest.fail("collection evidence must not read current file"))
    monkeypatch.setattr("src.routes.task_notes._task_state", lambda *args: pytest.fail("collection evidence must not require live Runtime"))
    monkeypatch.setattr(store, "load", lambda _: pytest.fail("full collection evidence must not require original record"))
    key = captured.document_reads[0].key.model_dump(mode="json")
    endpoint = f"/api/yunbao/artifact/task-notes/{artifact.id}/source"
    client = TestClient(app)
    response = client.post(endpoint, json=key)
    assert response.status_code == 200, response.text
    assert response.json()["text"] == "收藏时固定的文档原文"
    assert client.post(endpoint, json={**key, "path": "other.md"}).status_code == 403
    assert yunbao_artifacts.read_task_note_collection(artifact.id) == artifact
