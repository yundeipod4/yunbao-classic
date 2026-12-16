"""Temporary changes and completion claims must not replace the agreed task."""

import json
from copy import deepcopy
from pathlib import Path

import pytest
from pydantic import ValidationError

from src.task_notes import TaskNoteEntry, TaskNoteError, TaskNoteUpdateRequest, TaskNotesDocument
from src.task_notes_merge import merge_note_update
from src.task_notes_sources import capture_note_sources


STORY = json.loads((Path(__file__).parents[3] / "packages/shared-types/fixtures/task-note-agreements.json").read_text())


def statement(text, message="goal"):
    original = next(item for item in STORY["messages"] if item["id"] == message)
    return {"text": text, "basis": "inference", "sources": [{
        "key": {"kind": "message", "run_id": STORY["run_id"], "message_id": message},
        "excerpt": original["text"],
    }]}


def merge(candidate, previous=None, **changes):
    capture = capture_note_sources(STORY)
    request = TaskNoteUpdateRequest(
        request_id=f"update-{previous.revision + 1 if previous else 1}",
        document_id=previous.id if previous else None,
        expected_revision=previous.revision if previous else 0,
        range=None, entry_ids=None, **changes,
    )
    return merge_note_update(previous, candidate, capture, request, is_report_tool=lambda _: False)


def initial():
    requirements = [{**statement(item["text"]), "key": item["key"],
                     "state": "confirmed", "purpose": item["purpose"],
                     "applicability": {"kind": "task", "detail": None}}
                    for item in STORY["requirements"]]
    def ref(key):
        return {"entry_id": "main", "requirement_id": key}
    return {"updates": [], "creates": [{"key": "main", "title": "任务主线", "task_context": statement("看懂任务主线"),
                                          "requirements": requirements}], "evolution": {
        "overview": statement("目标与两项验收已确认"),
        "acceptance": {**statement("完整验收为自动回归、安装体验"),
                       "requirement_refs": [ref("a1"), ref("a2")], "goal_refs": [ref("g1")]},
        "creates": [{"key": "goal", "kind": "goal", "title": "看懂任务主线", "origin_node_id": None,
                     "report": {"summary": statement("开始实施"), "instruction": statement("看懂任务主线"),
                                "choice": None, "result": None, "status": "running", "evidence_refs": [],
                                "remaining_questions": [], "return_to_node_id": None}}],
    }}


def requirement_ref(entry, text):
    requirement = next(item for item in entry.requirements if item.text == text)
    return {"entry_id": entry.id, "requirement_id": requirement.id, "revision": requirement.revision}


def document_candidate():
    candidate = initial()
    case = STORY["document_case"]
    candidate["evolution"]["creates"][0]["report"]["choice"] = statement("沿已确认设计实施手动更新", "design-doc")
    candidate["evolution"]["documents"] = [{
        "title": case["title"], "location": case["location"], "purpose": statement(case["purpose"], "design-doc"),
        "version": {**statement(case["version"], "design-doc"), "basis": "source"},
        "requirement_refs": [{"entry_id": "main", "requirement_id": key} for key in case["requirement_keys"]],
        "decision_refs": [{"node_id": "goal"}],
    }]
    return candidate


def test_documents_pin_the_actual_requirements_and_decision_without_proving_acceptance():
    document = merge(document_candidate())
    saved = document.evolution.summaries[0].documents[0]
    assert saved.location == STORY["document_case"]["location"]
    assert [ref.model_dump() for ref in saved.requirement_refs] == [requirement_ref(document.entries[0], text)
                                      for text in ["看懂任务主线", "手动触发整理"]]
    assert saved.decision_refs[0].node_id == document.evolution.nodes[0].id
    assert saved.decision_refs[0].report_revision == 1
    assert document.entries[0].reviews == []
    assert TaskNotesDocument.model_validate_json(document.model_dump_json()) == document
    assert "documents" not in merge(initial()).evolution.summaries[0].model_dump()


def test_later_document_versions_append_and_omission_never_deletes_old_documents():
    first = merge(document_candidate())
    original = first.model_dump_json()
    omitted = merge({"creates": [], "updates": [], "evolution": {"overview": statement("继续实施，安装仍未验证", "design-doc-v2")}}, first)
    assert omitted.evolution.summaries[-1].documents == []
    assert omitted.evolution.summaries[0] == first.evolution.summaries[0]
    saved = omitted.evolution.summaries[0].documents[0].model_dump()
    saved["purpose"] = statement("补充更正后的主线定位；不改变验收边界", "design-doc-v2")
    saved["version"] = {**statement(STORY["document_case"]["updated_version"], "design-doc-v2"), "basis": "source"}
    updated = merge({"creates": [], "updates": [], "evolution": {"overview": statement("设计依据更新，安装仍未验证", "design-doc-v2"), "documents": [saved]}}, omitted)
    assert updated.evolution.summaries[0].documents[0].version.text == STORY["document_case"]["version"]
    assert updated.evolution.summaries[-1].documents[0].version.text == STORY["document_case"]["updated_version"]
    assert first.model_dump_json() == original


def test_documents_require_an_explicit_full_scope_and_exact_updates_do_not_duplicate_metadata():
    capture = capture_note_sources(STORY)
    request = TaskNoteUpdateRequest(request_id="partial-docs", document_id=None, expected_revision=0,
        range={"first_message_id": "goal", "last_message_id": "design-doc"}, entry_ids=None)
    partial = document_candidate()
    del partial["evolution"]["acceptance"]
    with pytest.raises(TaskNoteError, match="全范围"):
        merge_note_update(None, partial, capture, request, is_report_tool=lambda _: False)
    first = merge(document_candidate())
    saved = first.evolution.summaries[0].documents[0].model_dump()
    updated = merge({"creates": [], "updates": [], "evolution": {
        "overview": statement("只继续实施，不重复设计依据", "design-doc"), "documents": [saved]}}, first)
    assert updated.evolution.summaries[-1].documents == []
    assert updated.evolution.summaries[0] == first.evolution.summaries[0]


def test_unchanged_document_facts_survive_compaction_but_new_associations_need_a_new_basis():
    first = merge(document_candidate())
    retained = deepcopy(STORY)
    retained["messages"] = [message for message in STORY["messages"] if message["id"] == "design-doc-v2"]
    capture = capture_note_sources(retained)
    request = TaskNoteUpdateRequest(request_id="later-docs", document_id=first.id, expected_revision=1,
        range=None, entry_ids=None)
    saved = first.evolution.summaries[0].documents[0].model_dump()
    candidate = {"creates": [], "updates": [], "evolution": {
        "overview": statement("继续实施，旧设计仍保留", "design-doc-v2"), "documents": [saved]}}
    unchanged = merge_note_update(first, candidate, capture, request, is_report_tool=lambda _: False)
    assert unchanged.evolution.summaries[-1].documents == []
    saved["version"] = {**statement(STORY["document_case"]["updated_version"], "design-doc-v2"), "basis": "source"}
    changed = merge_note_update(first, candidate, capture, request, is_report_tool=lambda _: False)
    assert changed.evolution.summaries[-1].documents[0].purpose == first.evolution.summaries[0].documents[0].purpose
    assert changed.evolution.summaries[-1].documents[0].version.text == STORY["document_case"]["updated_version"]
    saved["version"] = first.evolution.summaries[0].documents[0].version.model_dump()
    saved["requirement_refs"] = [requirement_ref(first.entries[0], "保留未解问题")]
    with pytest.raises(TaskNoteError):
        merge(candidate, first)


def test_version_evidence_cannot_be_borrowed_from_another_document():
    state = deepcopy(STORY)
    state["messages"].append({"id": "other-doc", "agent": "Assistant", "text": "docs/another-design.md 的设计版本 v1 已保存。"})
    capture = capture_note_sources(state)
    candidate = document_candidate()
    candidate["evolution"]["documents"][0]["version"]["sources"] = [{
        "key": {"kind": "message", "run_id": STORY["run_id"], "message_id": "other-doc"},
        "excerpt": state["messages"][-1]["text"],
    }]
    request = TaskNoteUpdateRequest(request_id="wrong-version", document_id=None, expected_revision=0, range=None, entry_ids=None)
    with pytest.raises(TaskNoteError):
        merge_note_update(None, candidate, capture, request, is_report_tool=lambda _: False)


@pytest.mark.parametrize("damage", ["path", "version", "requirement", "decision", "future", "no_choice", "duplicate", "no_overview"])
def test_invalid_document_references_reject_the_entire_candidate(damage):
    candidate = document_candidate()
    item = candidate["evolution"]["documents"][0]
    if damage == "path":
        item["location"] = "/invented/secret.md"
    elif damage == "version":
        item["version"]["text"] = "设计版本 v99"
    elif damage == "requirement":
        item["requirement_refs"][0] = {"entry_id": "main", "requirement_id": "missing", "revision": 1}
    elif damage == "decision":
        item["decision_refs"][0]["node_id"] = "missing"
    elif damage == "future":
        item["decision_refs"][0]["report_revision"] = 99
    elif damage == "no_choice":
        candidate["evolution"]["creates"][0]["report"]["choice"] = None
    elif damage == "duplicate":
        candidate["evolution"]["documents"].append(deepcopy(item))
    else:
        del candidate["evolution"]["overview"]
    with pytest.raises(TaskNoteError):
        merge(candidate)


def structure_document():
    case = STORY["structure_case"]
    report = initial()["evolution"]["creates"][0]["report"]
    nodes = [{**node, "reports": [{**deepcopy(report), "created_revision": 1,
              "status": "blocked" if node["id"] == "regression" else "awaiting",
              "return_to_node_id": "delivery" if node["kind"] == "branch" else None,
              "remaining_questions": [statement("原失败和安装体验仍待核对", "correct")]}]}
             for node in case["nodes"]]
    capture = capture_note_sources(STORY)
    return TaskNotesDocument.model_validate({
        "id": "structure-record", "run_id": STORY["run_id"], "revision": 1,
        "updated_at": capture.source_range.captured_at, "last_update_request_id": "first",
        "source_range": capture.source_range, "entries": [], "evolution": {
            "mainline": case["mainline"], "nodes": nodes, "summaries": [{
                "statement": statement("自动回归与安装体验仍待核对", "correct"),
                "source_range": capture.source_range, "created_revision": 1,
            }],
        },
    })


def structure_update(document):
    report = document.evolution.nodes[1].reports[-1].model_dump(exclude={"created_revision"})
    return {"updates": [], "creates": [], "evolution": {"updates": [{
        "node_id": "regression", "report": {**report, "return_to_node_id": None,
            "structure": deepcopy(STORY["structure_case"]["correction"])},
    }]}}


def test_structure_correction_projects_same_node_without_rewriting_history_or_old_snapshot():
    from src.task_notes import project_task_note_evolution

    original = structure_document()
    snapshot = original.model_copy(deep=True)
    before = original.model_dump_json()
    corrected = merge(structure_update(original), original)
    current = project_task_note_evolution(corrected.evolution)
    assert current.mainline == STORY["structure_case"]["expected_mainline"]
    assert current.nodes[1].kind == "stage" and current.nodes[1].origin_node_id is None
    assert current.nodes[1].reports[-1].status == "blocked"
    assert current.nodes[1].reports[-1].remaining_questions
    assert corrected.evolution.mainline == original.evolution.mainline
    assert corrected.evolution.nodes[1].kind == "branch"
    assert corrected.evolution.nodes[1].reports[0] == original.evolution.nodes[1].reports[0]
    assert original.model_dump_json() == before == snapshot.model_dump_json()

    ordinary = corrected.evolution.nodes[1].reports[-1].model_dump(exclude={"created_revision", "structure"})
    ordinary["summary"] = statement("继续核对安装体验，不恢复错误归属", "correct")
    updated = merge({"creates": [], "updates": [], "evolution": {"updates": [{
        "node_id": "regression", "report": ordinary,
    }]}}, corrected)
    assert project_task_note_evolution(updated.evolution).mainline == current.mainline
    assert updated.evolution.nodes[1].reports[-1].structure is None
    assert updated.evolution.nodes[1].reports[-2].structure == corrected.evolution.nodes[1].reports[-1].structure
    assert TaskNotesDocument.model_validate(updated.model_dump()).evolution == updated.evolution


def test_new_nodes_keep_old_correction_and_dependent_branch_requires_explicit_reparenting():
    from src.task_notes import project_task_note_evolution

    corrected = merge(structure_update(structure_document()), structure_document())
    report = corrected.evolution.nodes[1].reports[-1].model_dump(exclude={"created_revision", "structure"})
    continued = merge({"creates": [], "updates": [], "evolution": {
        "mainline": ["goal", "extra", "delivery"], "creates": [
            {"key": "extra", "kind": "stage", "title": "补充验证", "origin_node_id": None, "report": report},
            {"key": "child", "kind": "branch", "title": "回归的必要修复", "origin_node_id": "regression", "report": report},
        ],
    }}, corrected)
    extra, child = continued.evolution.nodes[-2:]
    assert project_task_note_evolution(continued.evolution).mainline == ["goal", "regression", extra.id, "delivery"]
    assert project_task_note_evolution(continued.evolution).nodes[-1].origin_node_id == "regression"
    reverse = {"previous": {"kind": "stage", "origin_node_id": None, "after_node_id": "goal", "before_node_id": extra.id},
               "corrected": STORY["structure_case"]["correction"]["previous"],
               "reason": statement("新依据要求将该段作为工作支线保留", "correct")}
    candidate = {"creates": [], "updates": [], "evolution": {"updates": [{
        "node_id": "regression", "report": {**report, "structure": reverse},
    }]}}
    before = continued.model_dump_json()
    with pytest.raises(TaskNoteError):
        merge(candidate, continued)
    assert continued.model_dump_json() == before
    candidate["evolution"]["updates"].append({"node_id": child.id, "report": {**report, "structure": {
        "previous": {"kind": "branch", "origin_node_id": "regression", "after_node_id": None, "before_node_id": None},
        "corrected": STORY["structure_case"]["correction"]["previous"],
        "reason": statement("明确将必要修复关联到目标阶段，仍未闭环", "correct"),
    }}})
    reversed_document = merge(candidate, continued)
    effective = project_task_note_evolution(reversed_document.evolution)
    assert effective.mainline == ["goal", extra.id, "delivery"]
    assert effective.nodes[1].origin_node_id == "goal" and effective.nodes[-1].origin_node_id == "goal"
    assert reversed_document.evolution.nodes[-1].origin_node_id == "regression"


def branch_and_progress_candidate(insert_before=False):
    raw = structure_document().model_dump()
    raw["evolution"]["nodes"] = [node for node in raw["evolution"]["nodes"] if node["id"] != "regression"]
    original = TaskNotesDocument.model_validate(raw)
    report = original.evolution.nodes[-1].reports[-1].model_dump(exclude={"created_revision"})
    candidate = {"creates": [], "updates": [], "evolution": {
        "creates": [{"key": "progress", "kind": "stage", "title": "继续核对主目标",
                     "origin_node_id": None, "report": report}],
        "updates": [{"node_id": "delivery", "report": {**report,
            "summary": statement("原阶段应作为支线保留，主目标已有后续进展", "structure"),
            "return_to_node_id": None if insert_before else "progress",
            "structure": {
                "previous": {"kind": "stage", "origin_node_id": None,
                             "after_node_id": "goal", "before_node_id": None},
                "corrected": {"kind": "branch", "origin_node_id": "goal",
                              "after_node_id": None, "before_node_id": None},
                "reason": statement("核对分出位置，保留原报告与待验证项", "structure"),
            },
        }}],
    }}
    if insert_before:
        candidate["evolution"]["mainline"] = ["goal", "progress", "delivery"]
    return original, candidate


@pytest.mark.parametrize("insert_before", [False, True])
@pytest.mark.parametrize("position_source", ["saved", "same_revision"])
def test_branch_correction_uses_saved_position_when_same_update_adds_progress(
    tmp_path, monkeypatch, insert_before, position_source,
):
    from src import task_notes_store as store
    from src.task_notes import project_task_note_evolution

    original, candidate = branch_and_progress_candidate(insert_before)
    before = original.model_dump_json()
    if position_source == "same_revision":
        # Legacy writer used the position after same-revision node creation.
        candidate["evolution"]["updates"][0]["report"]["structure"]["previous"][
            "after_node_id" if insert_before else "before_node_id"
        ] = "progress"
    updated = merge(candidate, original)
    added = updated.evolution.nodes[-1]
    effective = project_task_note_evolution(updated.evolution)
    assert effective.mainline == ["goal", added.id]
    branch = next(node for node in effective.nodes if node.id == "delivery")
    assert branch.kind == "branch" and branch.origin_node_id == "goal"
    assert branch.reports[-1].return_to_node_id == (None if insert_before else added.id)
    assert branch.reports[-1].status == "awaiting"
    assert branch.reports[-1].remaining_questions == original.evolution.nodes[-1].reports[-1].remaining_questions
    assert updated.evolution.nodes[1].kind == "stage"
    assert updated.evolution.nodes[1].reports[0] == original.evolution.nodes[1].reports[0]
    assert original.model_dump_json() == before
    monkeypatch.setattr(store, "sessions_data_dir", lambda: tmp_path)
    store.save(original, None, 0)
    store.save(updated, original.id, original.revision)
    loaded = store.load(original.run_id)
    assert loaded == updated
    assert project_task_note_evolution(loaded.evolution) == effective


def test_atomic_new_progress_does_not_allow_an_unrelated_previous_position():
    original, candidate = branch_and_progress_candidate()
    before = original.model_dump_json()
    candidate["evolution"]["updates"][0]["report"]["structure"]["previous"].update(
        after_node_id=None, before_node_id="goal",
    )
    with pytest.raises(TaskNoteError):
        merge(candidate, original)
    assert original.model_dump_json() == before


async def test_original_generation_saves_branch_correction_and_new_return_together():
    from src import task_notes_service as service, task_notes_store as store
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.task_notes import project_task_note_evolution

    original, candidate = branch_and_progress_candidate()
    candidate["evolution"]["overview"] = candidate["evolution"]["creates"][0]["report"]["summary"]
    store.save(original, None, 0)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        body = json.loads(kwargs["messages"][-1]["content"])
        assert body["current_evolution_structure"]["mainline"] == ["goal", "delivery"]
        assert all(node["id"] != "progress" for node in body["current_evolution_structure"]["nodes"])
        return json.dumps(candidate)

    router = LLMProviderRouter(_async_chat=response)
    router.register_model(ModelSpec(id="chosen", name="Chosen", provider_id="custom",
        api_model="glm-5.3", base_url="http://unused.invalid", context_window=32000, max_output_tokens=2048))
    router.set_api_key("custom", "test-only")
    request = TaskNoteUpdateRequest(request_id="atomic-correction-progress", document_id=original.id,
        expected_revision=original.revision, range=None, entry_ids=None, model_id="chosen")
    saved = await service.generate_note_update(STORY, request, router=router, model_id="chosen")
    loaded = store.load(saved.run_id)
    assert saved == loaded
    effective = project_task_note_evolution(loaded.evolution)
    assert effective.mainline == ["goal", saved.evolution.nodes[-1].id]
    assert effective.nodes[1].kind == "branch"
    assert effective.nodes[1].reports[-1].return_to_node_id == effective.mainline[-1]
    assert effective.nodes[1].reports[-1].status == "awaiting"
    assert await service.generate_note_update(STORY, request, router=router, model_id="chosen") == saved
    assert len(calls) == 1


def test_structure_correction_keeps_observation_response_and_store_snapshot(tmp_path):
    from src import task_notes_store as store
    from src.task_notes import project_task_note_evolution

    original = structure_document()
    observed = original.model_copy(deep=True)
    observed.revision = 2
    observed.entries.append(TaskNoteEntry(
        id="observation", title="这不是支线", origin="manual", created_revision=2, updated_revision=2,
        task_context={"text": STORY["messages"][-1]["text"], "basis": "manual", "sources": []},
        requirements=[], feedback=[], attempts=[], evidence=[], reviews=[], relations=[],
        evolution_target={"node_id": "regression", "report_revision": 1},
    ))
    observed = TaskNotesDocument.model_validate(observed.model_dump())
    candidate = structure_update(observed)
    report = candidate["evolution"]["updates"][0]["report"]
    report["observation_responses"] = [{"entry_id": "observation", "response": {
        "text": "已据更正修正归属，但执行仍需验证", "basis": "inference", "sources": [{
            "key": {"kind": "entry", "run_id": observed.run_id, "document_id": observed.id, "entry_id": "observation"},
            "excerpt": observed.entries[-1].task_context.text,
        }],
    }}]
    capture = capture_note_sources(STORY, document=observed, entry_ids={"observation"})
    request = TaskNoteUpdateRequest(request_id="observation-update", document_id=observed.id,
                                    expected_revision=observed.revision, range=None, entry_ids=None)
    corrected = merge_note_update(observed, candidate, capture, request, is_report_tool=lambda _: False)
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(store, "sessions_data_dir", lambda: tmp_path)
        # Use the original persistence owner; no alternate graph file is introduced.
        store.save(original, None, 0)
        store.save(observed, original.id, 1)
        store.save(corrected, observed.id, 2, update_request=request)
        loaded = store.load(corrected.run_id)
    assert loaded.evolution == corrected.evolution
    assert project_task_note_evolution(loaded.evolution).mainline == STORY["structure_case"]["expected_mainline"]
    assert loaded.entries[-1] == observed.entries[-1]
    assert loaded.evolution.nodes[1].reports[-1].observation_responses[0].entry_id == "observation"


def test_cyclic_neighbours_do_not_replace_the_stored_mainline():
    original = structure_document()
    candidate = {"creates": [], "updates": [], "evolution": {"updates": []}}
    for node_id, previous, after in [
        ("goal", {"kind": "goal", "origin_node_id": None, "after_node_id": None, "before_node_id": "delivery"}, "delivery"),
        ("delivery", {"kind": "stage", "origin_node_id": None, "after_node_id": "goal", "before_node_id": None}, "goal"),
    ]:
        report = next(node for node in original.evolution.nodes if node.id == node_id).reports[-1].model_dump(exclude={"created_revision"})
        candidate["evolution"]["updates"].append({"node_id": node_id, "report": {**report, "structure": {
            "previous": previous, "corrected": {**previous, "after_node_id": after, "before_node_id": after},
            "reason": statement("核对主线阶段的位置", "structure"),
        }}})
    raw = original.model_dump()
    raw["revision"] += 1
    for update in candidate["evolution"]["updates"]:
        node = next(node for node in raw["evolution"]["nodes"] if node["id"] == update["node_id"])
        node["reports"].append({**update["report"], "created_revision": raw["revision"]})
    with pytest.raises(ValidationError, match="循环"):
        TaskNotesDocument.model_validate(raw)
    with pytest.raises(TaskNoteError):
        merge(candidate, original)
    assert original.evolution.mainline == STORY["structure_case"]["mainline"]


async def test_generation_receives_effective_relationships_without_rewriting_originals():
    from src import task_notes_service as service, task_notes_store as store
    from src.llm.router import LLMProviderRouter, ModelSpec

    original = structure_document()
    corrected = merge(structure_update(original), original)
    store.save(original, None, 0)
    store.save(corrected, original.id, 1)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"updates": [], "creates": []})

    router = LLMProviderRouter()
    router.register_model(ModelSpec(id="chosen", name="Chosen", provider_id="custom",
        api_model="glm-5.3", base_url="http://unused.invalid", context_window=32000, max_output_tokens=2048))
    router.set_api_key("custom", "test-only")
    router._async_chat = response
    request = TaskNoteUpdateRequest(request_id="generate-corrected", document_id=corrected.id,
        expected_revision=corrected.revision, range=None, entry_ids=None, model_id="chosen")
    saved = await service.generate_note_update(STORY, request, router=router, model_id="chosen")
    body = json.loads(calls[0]["messages"][-1]["content"])
    assert body["existing_evolution"]["nodes"][1]["kind"] == "branch"
    assert body["current_evolution_structure"]["mainline"] == STORY["structure_case"]["expected_mainline"]
    assert body["current_evolution_structure"]["nodes"][1]["kind"] == "stage"
    assert saved.evolution == corrected.evolution
    assert store.load(saved.run_id) == saved
    assert await service.generate_note_update(STORY, request, router=router, model_id="chosen") == saved
    assert len(calls) == 1


@pytest.mark.parametrize("damage", ["stale_previous", "missing_anchor", "self_anchor", "self_origin", "wrong_gap", "no_reason", "local"])
def test_invalid_structure_correction_rejects_whole_candidate(damage):
    original = structure_document()
    before = original.model_dump_json()
    candidate = structure_update(original)
    candidate["creates"] = [{"title": "应随非法更正一起拒绝", "task_context": statement("保留原主线")}]
    correction = candidate["evolution"]["updates"][0]["report"]["structure"]
    scope = None
    if damage == "stale_previous":
        correction["previous"]["origin_node_id"] = "delivery"
    elif damage == "missing_anchor":
        correction["corrected"]["before_node_id"] = "missing"
    elif damage == "self_anchor":
        correction["corrected"]["after_node_id"] = "regression"
    elif damage == "self_origin":
        correction["corrected"] = {"kind": "branch", "origin_node_id": "regression", "after_node_id": None, "before_node_id": None}
    elif damage == "wrong_gap":
        correction["corrected"]["before_node_id"] = None
    elif damage == "no_reason":
        correction["reason"]["sources"] = []
    elif damage == "local":
        scope = {"first_message_id": "structure", "last_message_id": "structure"}
    capture = capture_note_sources(STORY)
    request = TaskNoteUpdateRequest(request_id="bad-correction", document_id=original.id,
                                    expected_revision=original.revision, range=scope, entry_ids=None)
    with pytest.raises(TaskNoteError):
        merge_note_update(original, candidate, capture, request, is_report_tool=lambda _: False)
    assert original.model_dump_json() == before


def test_service_owns_requirement_identity_and_resolves_complete_acceptance():
    candidate = initial()
    untouched = deepcopy(candidate)
    document = merge(candidate)
    entry = document.entries[0]
    assert len({item.id for item in entry.requirements}) == 5
    assert all(item.id not in {item["key"] for item in STORY["requirements"]} for item in entry.requirements)
    assert all(item.revision == 1 for item in entry.requirements)
    scope = document.evolution.summaries[-1].acceptance
    assert scope.requirement_refs[0].model_dump() == requirement_ref(entry, "自动回归")
    assert scope.goal_refs[0].model_dump() == requirement_ref(entry, "看懂任务主线")
    assert candidate == untouched
    # A repeated create cannot manufacture a new set of requirements.
    replay = merge({"updates": [], "creates": candidate["creates"]}, document)
    assert replay.entries == document.entries


def test_local_color_change_and_agent_claim_keep_goal_and_acceptance_history():
    original = merge(initial())
    before = original.model_dump_json()
    entry = original.entries[0]
    changed = merge({"updates": [{"entry_id": entry.id, "requirements": [{
        **statement("本阶段只调颜色", "color"), "key": "l1", "state": "confirmed", "purpose": "constraint",
        "applicability": {"kind": "stage", "detail": statement("本阶段", "color")},
    }], "evidence": [{**statement("声称全部完成", "claim"), "id": "claim", "kind": "agent_claim",
                      "scope": "整项任务", "outcome": "reported"}]}], "creates": [],
        "evolution": {"overview": statement("本阶段调整配色", "color")}}, original)
    assert changed.entries[0].requirements[:5] == entry.requirements
    assert changed.evolution.summaries[0].acceptance == original.evolution.summaries[0].acceptance
    assert changed.evolution.summaries[-1].acceptance is None
    assert original.model_dump_json() == before


@pytest.mark.parametrize("scope", ["stage", "condition", "unknown", None])
def test_local_or_unknown_scope_cannot_replace_the_task_goal(scope):
    original = merge(initial())
    before = original.model_dump_json()
    entry = original.entries[0]
    item = {
        **statement("本阶段只调颜色", "color"), "state": "confirmed", "purpose": "goal",
        "replaces": requirement_ref(entry, "看懂任务主线"),
        "change_reason": statement("本阶段先调整配色", "color"),
    }
    if scope:
        item["applicability"] = {
            "kind": scope,
            "detail": statement("本阶段", "color") if scope in {"stage", "condition"} else None,
        }
    with pytest.raises(TaskNoteError):
        merge({"creates": [], "updates": [{"entry_id": entry.id, "requirements": [item]}]}, original)
    assert original.model_dump_json() == before


def test_agent_cannot_confirm_or_cancel_a_requirement():
    original = merge(initial())
    for state in ["confirmed", "superseded"]:
        item = {**statement("改做安装", "claim"), "state": state, "purpose": "goal"}
        if state == "superseded":
            item["revises"] = requirement_ref(original.entries[0], "看懂任务主线")
            item["text"] = "看懂任务主线"
            item["change_reason"] = statement("助手决定放弃原目标", "claim")
        with pytest.raises(TaskNoteError):
            merge({"creates": [], "updates": [{"entry_id": original.entries[0].id, "requirements": [item]}]}, original)


def test_explicit_replacement_keeps_old_goal_and_other_constraints():
    original = merge(initial())
    entry = original.entries[0]
    updated = merge({"creates": [], "updates": [{"entry_id": entry.id, "requirements": [{
        **statement(STORY["replacement_goal"], "replace"), "key": "g2", "state": "confirmed", "purpose": "goal",
        "applicability": {"kind": "task", "detail": None}, "replaces": requirement_ref(entry, "看懂任务主线"),
        "change_reason": statement("用户明确替代原目标，验收重新核对", "replace"),
    }]}]}, original)
    assert updated.entries[0].requirements[:5] == entry.requirements
    assert updated.entries[0].requirements[-1].replaces.model_dump() == requirement_ref(entry, "看懂任务主线")
    assert updated.evolution == original.evolution


def test_legacy_document_keeps_exact_requirements_when_not_explicitly_identified():
    fixture = json.loads((Path(__file__).parents[3] / "packages/shared-types/fixtures/task-notes.json").read_text())
    original = TaskNotesDocument.model_validate(fixture["document"])
    assert original.entries[0].model_dump(mode="json") == fixture["document"]["entries"][0]


def test_exact_requirement_review_does_not_borrow_unrelated_success():
    original = merge(initial())
    entry = original.entries[0]
    tool = next(source for source in capture_note_sources(STORY).sources if source.key.kind == "tool")
    proof = {"text": "定向自动回归通过", "basis": "source", "sources": [
        {"key": tool.key.model_dump(), "excerpt": "定向自动回归通过"},
    ]}
    review = {**statement("自动回归通过，安装体验未验", "correct"),
              "sources": [*statement("自动回归")["sources"], *proof["sources"]],
              "requirement_ref": requirement_ref(entry, "自动回归"), "state": "resolved",
              "evidence_ids": ["regression"], "remaining_questions": [], "next_steps": []}
    candidate = {"creates": [], "updates": [{"entry_id": entry.id,
        "evidence": [{**proof, "id": "regression", "kind": "tool_result", "scope": "仅自动回归", "outcome": "passed"}],
        "reviews": [review]}]}
    updated = merge(candidate, original)
    assert updated.entries[0].reviews[-1].requirement_ref.model_dump() == requirement_ref(entry, "自动回归")
    assert updated.entries[0].requirements == entry.requirements
    assert len(updated.evolution.summaries[0].acceptance.requirement_refs) == 2
    broken = deepcopy(candidate)
    broken["updates"][0]["reviews"][0]["sources"] = statement("完成声明", "claim")["sources"]
    with pytest.raises(TaskNoteError):
        merge(broken, original)
    broken = deepcopy(candidate)
    broken["updates"][0]["reviews"][0]["requirement_ref"]["revision"] = 99
    with pytest.raises(TaskNoteError):
        merge(broken, original)


def test_state_revision_is_append_only_and_explicit_cancellation_requires_a_reason():
    original = merge(initial())
    original = merge({"creates": [], "updates": [{"entry_id": original.entries[0].id, "requirements": [{
        **statement("本阶段只调颜色", "color"), "state": "confirmed", "purpose": "constraint",
        "applicability": {"kind": "stage", "detail": statement("本阶段", "color")},
    }]}]}, original)
    entry = original.entries[0]
    ref = requirement_ref(entry, "本阶段只调颜色")
    revision = {**statement("本阶段只调颜色", "cancel"), "state": "superseded", "revises": ref,
                "change_reason": statement("用户确认本阶段配色调整已结束", "cancel")}
    updated = merge({"creates": [], "updates": [{"entry_id": entry.id, "requirements": [revision]}]}, original)
    assert updated.entries[0].requirements[:-1] == entry.requirements
    assert updated.entries[0].requirements[-1].id == ref["requirement_id"]
    assert updated.entries[0].requirements[-1].revision == 3
    assert updated.entries[0].requirements[-1].applicability == entry.requirements[-1].applicability
    local_request = TaskNoteUpdateRequest(request_id="cancel-local", document_id=original.id,
        expected_revision=original.revision, range={"first_message_id": "cancel", "last_message_id": "cancel"}, entry_ids=None)
    local = merge_note_update(original, {"creates": [], "updates": [{"entry_id": entry.id, "requirements": [revision]}]},
        capture_note_sources(STORY, local_request.range), local_request, is_report_tool=lambda _: False)
    assert local.entries == updated.entries
    for damage in ["missing_reason", "changed_body", "stale", "forged_identity"]:
        broken = deepcopy(revision)
        if damage == "missing_reason":
            broken.pop("change_reason")
        elif damage == "changed_body":
            broken["text"] = "自动持续整理"
        elif damage == "stale":
            broken["revises"]["revision"] = 99
        else:
            broken["id"] = "manufactured-by-model"
        with pytest.raises(TaskNoteError):
            merge({"creates": [], "updates": [{"entry_id": entry.id, "requirements": [broken]}]}, original)


def test_cycles_and_unknown_replacement_refs_reject_the_entire_candidate():
    original = merge(initial())
    before = original.model_dump_json()
    additions = [{**statement("新目标", "replace"), "key": key, "state": "confirmed", "purpose": "goal",
                  "applicability": {"kind": "task", "detail": None},
                  "change_reason": statement("替代", "replace"),
                  "replaces": {"entry_id": original.entries[0].id, "requirement_id": target}}
                 for key, target in [("x", "y"), ("y", "x")]]
    for requirements in [additions, [{**additions[0], "replaces": {"entry_id": "missing", "requirement_id": "missing", "revision": 1}}]]:
        with pytest.raises(TaskNoteError):
            merge({"creates": [], "updates": [{"entry_id": original.entries[0].id, "requirements": requirements}]}, original)
        assert original.model_dump_json() == before


def test_original_store_roundtrip_and_legacy_identification_preserve_facts():
    from src import task_notes_store as store
    original = merge(initial())
    store.save(original, None, 0)
    assert store.load(STORY["run_id"]) == original
    fixture = json.loads((Path(__file__).parents[3] / "packages/shared-types/fixtures/task-notes.json").read_text())
    legacy = TaskNotesDocument.model_validate(fixture["document"])
    store._write_payload(legacy.run_id, {"document": legacy.model_dump(mode="json"), "observation_requests": {}})
    old_requirement = legacy.entries[0].requirements[0].model_dump(mode="json")
    candidate = {"creates": [], "updates": [{"entry_id": legacy.entries[0].id,
        "requirements": [{**old_requirement, "legacy_index": 0, "key": "identified"}]}]}
    request = TaskNoteUpdateRequest(request_id="identify", document_id=legacy.id,
                                   expected_revision=legacy.revision, range=None, entry_ids=None)
    # Old source may be gone: exact identity assignment adds no assertion or scope.
    capture = capture_note_sources({"run_id": legacy.run_id, "messages": []})
    identified = merge_note_update(legacy, candidate, capture, request, is_report_tool=lambda _: False)
    new_requirement = identified.entries[0].requirements[0]
    assert new_requirement.id and new_requirement.revision == legacy.revision + 1
    assert new_requirement.model_dump(exclude={"id", "revision"}) == old_requirement
    assert new_requirement.applicability is None and new_requirement.purpose is None
    assert legacy.entries[0].requirements[0].id is None
    store.save(identified, legacy.id, legacy.revision)
    assert store.load(legacy.run_id) == identified


async def test_actual_generation_boundary_saves_agreements_and_reuses_the_same_receipt():
    from src import task_notes_service as service, task_notes_store as store
    from src.llm.router import LLMProviderRouter, ModelSpec

    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(initial())

    router = LLMProviderRouter()
    router.register_model(ModelSpec(id="chosen", name="Chosen", provider_id="custom",
        api_model="glm-5.3", base_url="http://unused.invalid",
        context_window=32000, max_output_tokens=2048))
    router.set_api_key("custom", "test-only")
    router._async_chat = response
    request = TaskNoteUpdateRequest(request_id="generate", document_id=None,
        expected_revision=0, range=None, entry_ids=None, model_id="chosen")
    saved = await service.generate_note_update(STORY, request, router=router, model_id="chosen")
    assert store.load(STORY["run_id"]) == saved
    assert saved.evolution.summaries[-1].acceptance is not None
    assert "RequirementAddition" in calls[0]["messages"][0]["content"]
    assert await service.generate_note_update(STORY, request, router=router, model_id="chosen") == saved
    assert len(calls) == 1
