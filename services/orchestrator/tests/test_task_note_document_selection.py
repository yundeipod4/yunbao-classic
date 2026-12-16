"""Relevant original plan passages and confirmed changes survive a long task."""

import json
from copy import deepcopy

import pytest
from pydantic import ValidationError

from src.task_notes import (
    TaskNoteCheckReport, TaskNoteDocumentRead, TaskNoteEvolutionTarget,
    TaskNoteKeyDocument, TaskNoteMessageRange, TaskNoteRequirement,
)
from src.task_notes_sources import capture_check_documents, capture_note_sources
from test_task_note_documents import bind_root
from test_task_note_requirements import (
    STORY, document_candidate, merge, requirement_ref, statement,
)
from test_task_notes_service import request, router_for, service_module


async def test_recheck_reads_plan_gap_named_by_previous_unknown_without_extra_model_call(tmp_path, monkeypatch):
    from src import task_notes_store as store
    from test_task_note_documents import registered, document_state

    original = registered("plan.md")
    text = ("# 原方案\n" + "已知背景。\n" * 800
            + "## 核心前置验证\n先做本地取消验证，无需先调用付费模型。\n"
            + "其余实施说明。\n" * 800 + "## 末尾\n允许支撑工作并行，不代表应无限后移主干。\n")
    (tmp_path / "plan.md").write_text(text)
    bind_root(monkeypatch, tmp_path)
    store.save(original, None, 0)
    source = document_state(original)
    calls = []

    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        reads = [row["data"]["document_read"] for row in payload["sources"]["sources"] if row["key"]["kind"] == "file"]
        current = next(read for read in reads if read["key"]["request_id"] == payload["check_request_id"])
        selected = "".join(part["text"] for part in current["segments"])
        if not calls:
            assert "先做本地取消验证" not in selected
        else:
            assert "先做本地取消验证" in selected, "read the known gap instead of repeating the same head/tail"
            assert any(read["key"]["request_id"] == "first" for read in reads)
            assert sum(len(part["text"]) for part in current["segments"]) <= 8000
            assert current["segments"] != reads[0]["segments"]
        calls.append(payload)
        return json.dumps({"check": {"findings": [], "unknowns": [{
            "text": "原计划中间正文未读到，核心前置与当前安排的依据仍需核对。",
            "basis": "inference", "sources": [current["segments"][0]["reference_id"]],
        }]}})

    first = await service_module().generate_note_update(
        source, request(original, "first", purpose="check"), router=router_for(response), model_id="chosen",
    )
    old_read = first.checks[-1].document_reads[0].model_dump_json()
    second = await service_module().generate_note_update(
        source, request(first, "second", purpose="check"), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 2  # Exactly one call per explicit check, not an automatic retry.
    assert first.entries == second.entries and first.evolution == second.evolution
    assert second.checks[0].document_reads[0].model_dump_json() == old_read
    assert (tmp_path / "plan.md").read_text() == text


def remember_document_gap(document, captured, request_id, **changes):
    read = captured.document_reads[0]
    check = TaskNoteCheckReport(
        request_id=request_id, created_revision=document.revision,
        source_range=captured.source_range, range=None, entry_ids=None, focus=None,
        findings=[], document_reads=[read], unknowns=[{
            "text": "这份计划还有未读正文，需要补查当前安排的依据。", "basis": "inference",
            "sources": [{"key": read.key, "excerpt": read.segments[0].text}],
        }],
    ).model_copy(update=changes)
    document.checks.append(check)


@pytest.mark.parametrize("case", ["closed", "latest_closed", "different_range", "different_focus", "other_file"])
def test_gap_selection_requires_latest_same_scope_unknown_for_this_file(tmp_path, monkeypatch, case):
    from test_task_note_documents import registered, capture

    document = registered("plan.md")
    (tmp_path / "plan.md").write_text(long_plan("这里是原计划中段。\n"))
    bind_root(monkeypatch, tmp_path)
    first = capture(document, request_id="first")
    remember_document_gap(document, first, "first")
    if case == "closed":
        document.checks[-1].unknowns = []
    elif case == "latest_closed":
        remember_document_gap(document, first, "closed", unknowns=[])
    elif case == "different_range":
        document.checks[-1].range = TaskNoteMessageRange(first_message_id="m-doc", last_message_id="m-doc")
    elif case == "different_focus":
        node = document.evolution.nodes[0]
        document.checks[-1].focus = TaskNoteEvolutionTarget(
            node_id=node.id, report_revision=node.reports[0].created_revision,
        )
    else:
        document.checks[-1].unknowns[0].sources[0].key.path = "other.md"
    next_read = capture(document, request_id="second").document_reads[0]
    assert next_read.segments == first.document_reads[0].segments
    assert not any("补读" in item for item in next_read.limitations)


def test_follow_up_reads_new_gaps_without_losing_edited_lines_or_mutating_history(tmp_path, monkeypatch):
    from test_task_note_documents import registered, capture

    document = registered("plan.md")
    text = "".join(f"第 {i:04d} 行：原计划正文与实施依据。\n" for i in range(1800))
    path = tmp_path / "plan.md"
    path.write_text(text)
    bind_root(monkeypatch, tmp_path)
    first = capture(document, request_id="first")
    remember_document_gap(document, first, "first")
    old_read = document.checks[0].document_reads[0].model_dump_json()
    second = capture(document, request_id="second")
    remember_document_gap(document, second, "second")
    third = capture(document, request_id="third")
    covered = {i for check in document.checks for part in check.document_reads[0].segments
               for i in range(part.first_line, part.last_line + 1)}
    assert all(i not in covered for part in third.document_reads[0].segments
               for i in range(part.first_line, part.last_line + 1))
    assert third.document_reads[0].segments
    changed = text.replace("第 0000 行：原计划正文与实施依据。", "第 0000 行：当前改写不是历史目标获确认的证据。")
    path.write_text(changed)
    current = capture(document, request_id="changed").document_reads[0]
    assert "当前改写不是历史目标获确认的证据" in current.segments[0].text
    assert document.checks[0].document_reads[0].model_dump_json() == old_read
    for read, original in [(second.document_reads[0], text), (third.document_reads[0], text), (current, changed)]:
        lines = original.splitlines(keepends=True)
        assert len(read.segments) <= 6 and sum(len(part.text) for part in read.segments) <= 8000
        assert all(part.text == "".join(lines[part.first_line - 1:part.last_line]) for part in read.segments)
        assert any("不是已理解／已验证游标" in item for item in read.limitations)


def changed_agreement():
    original = merge(document_candidate())
    entry = original.entries[0]
    changed = merge({"creates": [], "updates": [{"entry_id": entry.id, "requirements": [
        {**statement(STORY["replacement_goal"], "replace"), "state": "confirmed", "purpose": "goal",
         "applicability": {"kind": "task", "detail": None},
         "replaces": requirement_ref(entry, "看懂任务主线"),
         "change_reason": statement("用户明确替代原目标，验收重新核对", "replace")},
        {**statement("本阶段只调颜色", "color"), "state": "confirmed", "purpose": "constraint",
         "applicability": {"kind": "stage", "detail": statement("本阶段", "color")}},
    ]}]}, original)
    return original, changed


def registered_comparison_documents(document, paths_and_refs):
    source = deepcopy(STORY)
    paths = [path for path, _ in paths_and_refs]
    source["messages"].append({"id": "comparison-docs", "agent": "User", "text": "参考文件：" + "、".join(paths)})
    document.evolution.summaries[-1].documents = [TaskNoteKeyDocument(
        title=path, location=path,
        purpose={"text": "任务参考文件", "basis": "source", "sources": [{
            "key": {"kind": "message", "run_id": document.run_id, "message_id": "comparison-docs"}, "excerpt": path,
        }]}, requirement_refs=refs,
    ) for path, refs in paths_and_refs]
    return source


def test_goal_and_acceptance_files_survive_newer_handoffs_with_same_read_limit(tmp_path, monkeypatch):
    document = merge(document_candidate())
    entry = document.entries[0]
    source = registered_comparison_documents(document, [
        ("delivery.md", [requirement_ref(entry, "看懂任务主线")]),
        ("acceptance.md", [requirement_ref(entry, "安装体验")]),
        ("older-work.md", []), ("work.md", []), ("handoff.md", []),
    ])
    for item in document.evolution.summaries[-1].documents:
        (tmp_path / item.location).write_text(f"# {item.title}\n已登记内容；文件本身不确认目标变更。\n")
    calls = bind_root(monkeypatch, tmp_path)
    before = document.model_dump_json()
    body = request(document, purpose="check")
    captured = capture_check_documents(capture_note_sources(source, document=document), document, body)
    assert [read.key.path for read in captured.document_reads] == ["delivery.md", "acceptance.md", "handoff.md"]
    assert calls == [document.run_id] and document.model_dump_json() == before
    limits = "\n".join(captured.source_range.limitations)
    assert "另有 2 份未读取" in limits and "older-work.md" in limits and "work.md" in limits
    assert all("不表示目标变更已获确认" in "".join(read.limitations) for read in captured.document_reads)


@pytest.mark.parametrize("replacement_confirmed", [False, True])
def test_reference_selection_uses_effective_requirement_not_document_name(tmp_path, monkeypatch, replacement_confirmed):
    _, document = changed_agreement()
    entry = document.entries[0]
    if not replacement_confirmed:
        next(item for item in entry.requirements if item.text == STORY["replacement_goal"]).state = "proposed"
    source = registered_comparison_documents(document, [
        ("old.md", [requirement_ref(entry, "看懂任务主线")]),
        ("new.md", [requirement_ref(entry, STORY["replacement_goal"])]),
        ("work.md", []), ("goal-and-acceptance.md", []),
    ])
    for item in document.evolution.summaries[-1].documents:
        (tmp_path / item.location).write_text(item.title)
    bind_root(monkeypatch, tmp_path)
    body = request(document, purpose="check")
    captured = capture_check_documents(capture_note_sources(source, document=document), document, body)
    assert [read.key.path for read in captured.document_reads] == [
        "new.md" if replacement_confirmed else "old.md", "work.md", "goal-and-acceptance.md",
    ]


def test_reference_priority_never_expands_an_explicit_message_range(tmp_path, monkeypatch):
    document = merge(document_candidate())
    entry = document.entries[0]
    source = registered_comparison_documents(document, [
        ("delivery.md", [requirement_ref(entry, "看懂任务主线")]),
    ])
    source["messages"].append({"id": "local-work", "agent": "User", "text": "只检查这里 [file: work.md]"})
    (tmp_path / "work.md").write_text("本次局部材料")
    bind_root(monkeypatch, tmp_path)
    scope = TaskNoteMessageRange(first_message_id="local-work", last_message_id="local-work")
    body = request(document, purpose="check", range=scope)
    captured = capture_check_documents(capture_note_sources(source, scope, document=document), document, body)
    assert [read.key.path for read in captured.document_reads] == ["work.md"]


async def test_prioritized_references_reach_single_check_without_approving_handoff(tmp_path, monkeypatch):
    from src import task_notes_store as store

    document = merge(document_candidate())
    entry = document.entries[0]
    source = registered_comparison_documents(document, [
        ("delivery.md", [requirement_ref(entry, "看懂任务主线")]),
        ("acceptance.md", [requirement_ref(entry, "安装体验")]),
        ("old-work.md", []), ("work.md", []), ("handoff.md", []),
    ])
    for item in document.evolution.summaries[-1].documents:
        (tmp_path / item.location).write_text("助手交接：下一步先继续调色，暂不做安装体验。" if item.location == "handoff.md" else item.title)
    bind_root(monkeypatch, tmp_path)
    store.save(document, None, 0)
    before = document.model_dump_json()
    calls = []

    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        reads = {item["key"]["path"]: item["data"]["document_read"]
                 for item in payload["sources"]["sources"] if item["key"]["kind"] == "file"}
        assert set(reads) == {"delivery.md", "acceptance.md", "handoff.md"}
        assert any(row["ref"] == requirement_ref(entry, "安装体验") and row["status"] == "confirmed"
                   for row in payload["check_agreements"])
        calls.append(payload)
        # This fixture tests selection, source validation and saving, not the
        # model's ability to judge the relative priority of these activities.
        return json.dumps({"check": {"findings": [], "unknowns": [{
            "text": "交接中的调整还没有用户确认依据。", "basis": "inference",
            "sources": [reads["handoff.md"]["segments"][0]["reference_id"],
                        reads["acceptance.md"]["segments"][0]["reference_id"]],
        }]}})

    saved = await service_module().generate_note_update(
        source, request(document, purpose="check"), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1
    assert [ref.key.path for ref in saved.checks[-1].unknowns[0].sources] == ["handoff.md", "acceptance.md"]
    assert saved.entries == document.entries and saved.evolution == document.evolution
    assert document.model_dump_json() == before and store.load(document.run_id) == saved


def write_plan(tmp_path, text):
    path = tmp_path / STORY["document_case"]["location"]
    path.parent.mkdir()
    path.write_text(text)
    return path


def long_plan(*passages):
    filler = ("普通过程材料。" * 30 + "\n") * 60
    return "# 任务设计\n" + filler + (filler.join(passages)) + filler + "## 下一步\n核对后续行动。\n"


def test_middle_passages_keep_original_constraint_and_confirmed_replacement(tmp_path, monkeypatch):
    _, changed = changed_agreement()
    text = long_plan("## 原约定\n看懂任务主线；手动触发整理。\n",
                     "## 确认变更\n交付跨项目经验复用，保留未解问题。\n")
    write_plan(tmp_path, text)
    bind_root(monkeypatch, tmp_path)
    body = request(changed, purpose="check")
    captured = capture_check_documents(capture_note_sources(STORY, document=changed), changed, body)
    read = captured.document_reads[0]
    selected = "\n".join(part.text for part in read.segments)
    assert "手动触发整理" in selected and "交付跨项目经验复用" in selected
    assert "# 任务设计" in selected and "核对后续行动" in selected
    assert 2 < len(read.segments) <= 6
    assert sum(len(part.text) for part in read.segments) <= 8000
    lines = text.splitlines(keepends=True)
    for part in read.segments:
        assert part.text == "".join(lines[part.first_line - 1:part.last_line])
    assert any("相关" in item and "未" in item for item in read.limitations)


def test_related_selection_is_literal_bounded_and_reports_unselected_matches():
    from src.task_notes_sources import _document_segments

    anchors = tuple(f"第 {index} 项已确认约束" for index in range(12))
    text = long_plan(*(f"## 场景 {index}\n{anchor}\n" for index, anchor in enumerate(anchors)))
    segments, total, limitations = _document_segments(text, anchors)
    assert len(segments) <= 6 and sum(len(part["text"]) for part in segments) <= 8000
    assert total == len(text.splitlines())
    assert anchors[0] in "".join(part["text"] for part in segments)
    assert not all(anchor in "".join(part["text"] for part in segments) for anchor in anchors)
    assert any("未选入" in item for item in limitations)
    unmatched, _, limits = _document_segments(text, ("原文不存在的约束",))
    assert len(unmatched) == 2 and any("未定位" in item for item in limits)


def test_confirmed_replacement_in_another_entry_keeps_its_related_middle(tmp_path, monkeypatch):
    original = merge(document_candidate())
    changed = merge({"updates": [], "creates": [{
        "key": "replacement-entry", "title": "确认的新目标", "task_context": statement(STORY["replacement_goal"], "replace"),
        "requirements": [{**statement(STORY["replacement_goal"], "replace"), "state": "confirmed", "purpose": "goal",
                          "applicability": {"kind": "task", "detail": None},
                          "replaces": requirement_ref(original.entries[0], "看懂任务主线"),
                          "change_reason": statement("用户明确替代原目标，验收重新核对", "replace")}],
    }]}, original)
    write_plan(tmp_path, long_plan("交付跨项目经验复用。\n"))
    bind_root(monkeypatch, tmp_path)
    captured = capture_check_documents(capture_note_sources(STORY, document=changed), changed, request(changed, purpose="check"))
    assert STORY["replacement_goal"] in "".join(part.text for part in captured.document_reads[0].segments)
    local = capture_check_documents(capture_note_sources(STORY, document=changed), changed,
                                    request(changed, purpose="check", entry_ids=[original.entries[0].id]))
    assert STORY["replacement_goal"] not in "".join(part.text for part in local.document_reads[0].segments)


def test_repeated_literal_keeps_first_and_later_context_without_guessing_effectiveness():
    from src.task_notes_sources import _document_segments

    text = long_plan("原版：手动触发整理。\n", "未确认的新提议：不用手动触发整理。\n")
    segments, _, _ = _document_segments(text, ("手动触发整理",))
    selected = "\n".join(part["text"] for part in segments)
    assert "原版：手动触发整理" in selected and "未确认的新提议" in selected


def test_matching_long_line_is_not_cut_or_falsely_reported_as_selected():
    from src.task_notes_sources import _document_segments

    text = "# 原方案\n" + "手动触发整理" + "过长行" * 4000 + "\n## 结尾\n"
    segments, total, limits = _document_segments(text, ("手动触发整理",))
    assert total == 3 and "手动触发整理" not in "".join(part["text"] for part in segments)
    assert any("未选入" in item for item in limits)


def test_check_agreement_projection_keeps_scope_and_history_not_latest_summary():
    _, changed = changed_agreement()
    before = changed.model_dump_json()
    rows = service_module()._check_agreements(changed.entries)
    indexed = {row["ref"]["requirement_id"]: row for row in rows}
    entry = changed.entries[0]
    old = requirement_ref(entry, "看懂任务主线")
    new = requirement_ref(entry, STORY["replacement_goal"])
    assert indexed[old["requirement_id"]]["status"] == "replaced"
    assert indexed[old["requirement_id"]]["replaced_by"] == [new]
    assert indexed[new["requirement_id"]]["status"] == "confirmed"
    assert indexed[requirement_ref(entry, "手动触发整理")["requirement_id"]]["status"] == "confirmed"
    assert indexed[requirement_ref(entry, "本阶段只调颜色")["requirement_id"]]["status"] == "confirmed"
    assert changed.model_dump_json() == before


def test_proposal_and_later_exact_revision_do_not_silently_replace_confirmed_goal():
    original, changed = changed_agreement()
    entry = original.entries[0].model_copy(deep=True)
    proposal = changed.entries[0].requirements[-2].model_copy(update={"state": "proposed"})
    entry.requirements.append(proposal)
    rows = service_module()._check_agreements([entry])
    assert rows[0]["status"] == "confirmed" and rows[-1]["status"] == "proposed"
    assert "replaced_by" not in rows[0]
    # A confirmed replacement points to one old revision, not all future
    # confirmations of that identity. Do not choose a winner for this conflict.
    entry.requirements[-1] = changed.entries[0].requirements[-2]
    entry.requirements.append(entry.requirements[0].model_copy(update={"revision": 3}))
    rows = service_module()._check_agreements([entry])
    assert rows[0]["status"] == "confirmed" and rows[0]["ref"]["revision"] == 3
    assert rows[-1]["status"] == "confirmed"


def test_legacy_identity_and_scope_stay_unknown_and_body_is_not_duplicated():
    original = merge(document_candidate())
    entry = original.entries[0].model_copy(deep=True)
    entry.requirements = [TaskNoteRequirement.model_validate({
        **statement("保留原始约束"), "state": "confirmed",
    })]
    before = entry.model_dump_json()
    assert service_module()._check_agreements([entry]) == [{
        "entry_id": entry.id, "status": "confirmed", "ref": None, "legacy_index": 0,
    }]
    assert entry.model_dump_json() == before and entry.requirements[0].applicability is None


def test_six_disjoint_segments_roundtrip_and_cross_gap_excerpt_remains_rejected(tmp_path, monkeypatch):
    from src.task_notes_evidence import validate_note_references
    from src.task_notes import TaskNoteError, TaskNoteSourceRef

    _, changed = changed_agreement()
    read_text = long_plan(*(f"{item['text']}\n" for item in STORY["requirements"]))
    write_plan(tmp_path, read_text)
    bind_root(monkeypatch, tmp_path)
    body = request(changed, purpose="check")
    captured = capture_check_documents(capture_note_sources(STORY, document=changed), changed, body)
    read = captured.document_reads[0]
    assert len(read.segments) == 6
    assert TaskNoteDocumentRead.model_validate_json(read.model_dump_json()) == read
    source = next(item for item in captured.sources if item.key.kind == "file")
    validate_note_references([TaskNoteSourceRef(key=source.key, excerpt=read.segments[2].text)], captured)
    with pytest.raises(TaskNoteError, match="摘录"):
        validate_note_references([TaskNoteSourceRef(key=source.key, excerpt=source.text)], captured)
    invalid = read.model_dump(mode="json")
    invalid["segments"].append(invalid["segments"][-1])
    with pytest.raises(ValidationError):
        TaskNoteDocumentRead.model_validate(invalid)


def test_unapproved_file_rewrite_cannot_confirm_or_replace_the_saved_goal(tmp_path, monkeypatch):
    from src.task_notes import TaskNoteError
    from src.task_notes_merge import merge_note_update

    original = merge(document_candidate())
    write_plan(tmp_path, "# 未经确认的新方案\n自动永久整理，不再保留旧约定。\n")
    bind_root(monkeypatch, tmp_path)
    body = request(original, purpose="check")
    captured = capture_check_documents(capture_note_sources(STORY, document=original), original, body)
    read = captured.document_reads[0]
    value = {"text": "自动永久整理", "basis": "source", "sources": [{
        "key": read.key.model_dump(mode="json"), "excerpt": "自动永久整理，不再保留旧约定。",
    }]}
    before = original.model_dump_json()
    candidate = {"creates": [], "updates": [{"entry_id": original.entries[0].id, "requirements": [{
        **value, "state": "confirmed", "purpose": "goal", "applicability": {"kind": "task", "detail": None},
        "replaces": requirement_ref(original.entries[0], "看懂任务主线"), "change_reason": value,
    }]}], "check": {"findings": [], "unknowns": []}}
    with pytest.raises(TaskNoteError, match="归纳格式"):
        merge_note_update(original, candidate, captured, body, is_report_tool=lambda _: False)
    # Checks cannot change a goal at all; organizing still requires actual
    # user confirmation, not a rewritten file presented as authorization.
    candidate.pop("check")
    with pytest.raises(TaskNoteError, match="用户指示"):
        merge_note_update(original, candidate, captured, request(original), is_report_tool=lambda _: False)
    assert original.model_dump_json() == before


def test_local_input_projects_only_selected_entries_without_copying_document_bodies():
    _, changed = changed_agreement()
    unrelated = changed.entries[0].model_copy(deep=True, update={"id": "another-entry", "requirements": []})
    changed.entries.append(unrelated)
    body = request(changed, purpose="check", entry_ids=[unrelated.id])
    captured = capture_note_sources(STORY, document=changed, entry_ids={unrelated.id})
    _, rendered = service_module()._bounded_update_input(captured, changed, [unrelated], body, system="check", budget=100000)
    payload = json.loads(rendered)
    assert payload["check_agreements"] == []
    assert len(payload["existing_entries"]) == 1 and payload["existing_evolution"] is None
    assert "document_reads" not in payload and not any(source["key"]["kind"] == "file" for source in payload["sources"]["sources"])


def test_cancelling_replacement_does_not_silently_restore_retired_goal():
    from src.task_notes_merge import merge_note_update

    _, changed = changed_agreement()
    ref = requirement_ref(changed.entries[0], STORY["replacement_goal"])
    source = deepcopy(STORY)
    source["messages"].append({"id": "end-new-goal", "agent": "User", "text": "明确取消新目标，下一目标待确认"})
    basis = {"text": source["messages"][-1]["text"], "basis": "source", "sources": [{
        "key": {"kind": "message", "run_id": STORY["run_id"], "message_id": "end-new-goal"},
        "excerpt": source["messages"][-1]["text"],
    }]}
    ended = merge_note_update(changed, {"creates": [], "updates": [{"entry_id": changed.entries[0].id, "requirements": [{
        **basis, "text": STORY["replacement_goal"], "state": "superseded", "revises": ref,
        "change_reason": basis,
    }]}]}, capture_note_sources(source), request(changed), is_report_tool=lambda _: False)
    rows = service_module()._check_agreements(ended.entries)
    statuses = {row["ref"]["requirement_id"]: row["status"] for row in rows}
    assert statuses[ref["requirement_id"]] == "superseded"
    assert statuses[requirement_ref(ended.entries[0], "看懂任务主线")["requirement_id"]] == "replaced"
    active = service_module()._current_requirements(ended.entries)
    assert not any(item.purpose == "goal" for item in active)
    assert any(item.text == "手动触发整理" for item in active)


async def test_two_compactions_send_original_agreement_change_todo_and_action_once(tmp_path, monkeypatch):
    from src import task_notes_store as store

    original, changed = changed_agreement()
    store.save(original, None, 0)
    store.save(changed, original.id, original.revision)
    text = long_plan("设计版本 v1；手动触发整理。\n", "交付跨项目经验复用；安装体验仍待核对。\n")
    path = write_plan(tmp_path, text)
    bind_root(monkeypatch, tmp_path)
    source = deepcopy(STORY)
    source["messages"].insert(1, {"id": "compact-1", "agent": "System", "text": "hidden digest one",
        "metadata": {"origin": {"kind": "compaction_summary", "historyRetained": True}}})
    source["messages"].append({"id": "compact-2", "agent": "System", "text": "hidden digest two",
        "metadata": {"origin": {"kind": "compaction_summary", "historyRetained": True}}})
    source["messages"].append({"id": "later-action", "agent": "Assistant", "text": "本次仍手动整理，安装体验未完成。"})
    source["agent_todos"] = [{"id": "only-color", "content": "调颜色", "status": "completed"}]
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        payload = json.loads(kwargs["messages"][-1]["content"])
        assert payload["check_agreements"]
        assert payload["sources"]["current_reference"]["agent_todos"] == source["agent_todos"]
        keys = {item["key"].get("message_id") for item in payload["sources"]["sources"]}
        assert {"goal", "replace", "compact-1", "compact-2", "later-action"} <= keys
        assert "hidden digest" not in json.dumps(payload)
        read = next(item for item in payload["sources"]["sources"] if item["key"]["kind"] == "file")
        assert "手动触发整理" in "".join(part["text"] for part in read["data"]["document_read"]["segments"])
        assert payload["existing_evolution"]["summaries"][0]["documents"][0]["version"]["text"] == "设计版本 v1"
        assert "本阶段" in json.dumps(payload["existing_entries"], ensure_ascii=False)
        return json.dumps({"check": {"findings": [], "unknowns": []}})

    saved = await service_module().generate_note_update(source, request(changed, purpose="check"), router=router_for(response), model_id="chosen")
    assert len(calls) == 1 and saved.entries == changed.entries and saved.evolution == changed.evolution
    assert len(saved.checks[-1].source_range.compactions) == 2
    assert saved.checks[-1].document_reads[0].key.request_id == "update-1"
    assert path.read_text() == text
    assert "合理调整" in calls[0]["messages"][0]["content"]
    assert "未完成" in calls[0]["messages"][0]["content"]
