"""Explicit page comparison advises reuse; it never changes a task or a lesson."""

import asyncio
import json
from dataclasses import replace

import pytest
from pydantic import ValidationError

from src import task_notes_service as service, task_notes_store as store
from src.task_notes import (
    TaskNoteCollection, TaskNoteError, TaskNoteExperienceCompareRequest,
    TaskNoteUpdateRequest,
)
from test_task_note_experiences import example, saved_request, setup_record
from test_task_notes_service import router_for


def setup_comparison(monkeypatch, workspace_id="source-project"):
    state, document, material = setup_record()
    collection = TaskNoteCollection(
        id="card-one", type="task-note", title="验收核对", room="", created_at="2026-10-02",
        project={"workspace_id": workspace_id, "name": "来源项目"} if workspace_id else None,
        content={"kind": "experience", "experience": saved_request(document, material).experience},
    )
    monkeypatch.setattr("src.yunbao_artifacts.read_task_note_collection", lambda _: collection)
    request = TaskNoteExperienceCompareRequest(
        request_id="compare", model_id="chosen", document_id=document.id,
        expected_revision=document.revision, artifact_ids=[collection.id], workspace_id=workspace_id,
    )
    ref = example()["sources"]
    fact = {"text": "当前纠偏明确保留原目标及验收范围", "sources": ref, "basis": "inference"}
    candidate = {
        "artifact_id": collection.id, "fit": "adapt", "reason": fact,
        "step": "沿用验收分开核对的步骤；先补安装体验依据，不直接宣布已通过。",
        "conditions": [
            {"field": "applicable_when", "index": 0, "state": "met", "target": fact, "suggestion": None},
            {"field": "applicable_when", "index": 1, "state": "unknown", "target": None, "suggestion": "先确认安装验证入口"},
            {"field": "not_applicable_when", "index": 0, "state": "unmet", "target": fact, "suggestion": None},
            {"field": "requirements", "index": 0, "state": "met", "target": fact, "suggestion": None},
        ],
    }
    return state, document, collection, request, candidate


@pytest.mark.parametrize("fenced", [False, True])
async def test_compare_current_page_keeps_originals_and_explains_conditions(monkeypatch, fenced):
    state, document, collection, request, candidate = setup_comparison(monkeypatch)
    before = store.record_path(state["run_id"]).read_bytes()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        text = json.dumps({"candidates": [candidate]})
        return f"```json\n{text}\n```" if fenced else text

    result = await service.generate_note_experience_comparisons(state, request, router=router_for(response))
    assert len(calls) == 1
    assert calls[0]["prefer_json"] is True
    assert result.run_id == state["run_id"] and result.revision == document.revision
    assert result.candidates[0].fit == "adapt"
    assert result.candidates[0].conditions[1].state == "unknown"
    assert store.record_path(state["run_id"]).read_bytes() == before
    sent = json.loads(calls[0]["messages"][1]["content"])
    assert sent["experiences"][0]["artifact_id"] == collection.id
    assert sent["saved_requirements"]["items"]
    assert sent["experiences"][0]["content"]["unknowns"] == collection.content.experience.content.unknowns
    assert "旧结果" in calls[0]["messages"][0]["content"]


async def test_comparison_keeps_saved_requirement_scope_separate_from_later_user_change(monkeypatch):
    state, document, collection, request, candidate = setup_comparison(monkeypatch)
    change = {
        "id": "later-goal-change", "agent": "User",
        "text": "改为整理调研简报；保留未解问题，旧代码验收是否适用需要重新核对。",
    }
    state["messages"].append(change)
    before = store.record_path(state["run_id"]).read_bytes()
    saved_card = collection.model_dump(mode="json")
    candidate.update(fit="unknown", reason=None, step=None)
    for condition in candidate["conditions"]:
        condition.update(state="unknown", target=None, suggestion=None)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        sent = json.loads(kwargs["messages"][1]["content"])
        assert "effective_requirements" not in sent, "saved requirements cannot assert the latest task scope"
        assert sent["saved_requirements"] == {
            "document_id": document.id, "revision": document.revision,
            "source_range": document.source_range.model_dump(mode="json", exclude={"input_selection", "compactions"}),
            "items": [item.model_dump(mode="json") for item in service._current_requirements(document.entries)],
        }
        assert sent["saved_requirements"]["source_range"]["last_message_id"] != change["id"]
        assert sent["sources"]["source_range"]["last_message_id"] == change["id"]
        selected_change = next(item for item in sent["sources"]["sources"]
                               if item["key"].get("message_id") == change["id"])
        assert selected_change["data"]["agent"] == "User"
        assert selected_change["text"] == change["text"]
        assert "不能当作最新有效结论" in kwargs["messages"][0]["content"]
        return json.dumps({"candidates": [candidate]})

    result = await service.generate_note_experience_comparisons(state, request, router=router_for(response))
    assert len(calls) == 1 and result.candidates[0].fit == "unknown"
    assert store.record_path(state["run_id"]).read_bytes() == before
    assert collection.model_dump(mode="json") == saved_card


@pytest.mark.parametrize("alteration", [
    "foreign_source", "empty_excerpt", "manual_reason", "missing_reason", "wrong_card",
    "missing_condition", "duplicate_condition", "wrong_index", "known_without_fact",
    "unknown_with_fact", "reference_with_unknown", "no_step", "empty_step",
])
async def test_bad_comparison_is_rejected_without_retry_or_writes(monkeypatch, alteration):
    state, document, _, request, candidate = setup_comparison(monkeypatch)
    if alteration == "foreign_source":
        candidate["reason"]["sources"][0]["key"]["run_id"] = "another-task"
    elif alteration == "empty_excerpt":
        candidate["reason"]["sources"][0]["excerpt"] = ""
    elif alteration == "manual_reason":
        candidate["reason"]["basis"] = "manual"
    elif alteration == "missing_reason":
        candidate["reason"]["sources"] = []
    elif alteration == "wrong_card":
        candidate["artifact_id"] = "not-selected"
    elif alteration == "missing_condition":
        candidate["conditions"].pop()
    elif alteration == "duplicate_condition":
        candidate["conditions"][1] = candidate["conditions"][0]
    elif alteration == "wrong_index":
        candidate["conditions"][0]["index"] = 10
    elif alteration == "known_without_fact":
        candidate["conditions"][0]["target"] = None
    elif alteration == "unknown_with_fact":
        candidate["conditions"][1]["target"] = candidate["reason"]
    elif alteration == "reference_with_unknown":
        candidate["fit"] = "reference"
    elif alteration == "no_step":
        candidate["step"] = None
    else:
        candidate["step"] = " "
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"candidates": [candidate]})

    with pytest.raises(TaskNoteError) as failure:
        await service.generate_note_experience_comparisons(state, request, router=router_for(response))
    assert failure.value.detail["code"] == "INVALID_SUMMARY"
    assert len(calls) == 1 and store.load(state["run_id"]) == document


@pytest.mark.parametrize("workspace_id", ["wrong-project", None])
async def test_source_scope_mismatch_fails_before_model(monkeypatch, workspace_id):
    state, _, _, request, _ = setup_comparison(monkeypatch)

    async def never(**kwargs):
        pytest.fail("source scope mismatch must not call the model")

    with pytest.raises(TaskNoteError) as failure:
        await service.generate_note_experience_comparisons(
            state, request.model_copy(update={"workspace_id": workspace_id}), router=router_for(never),
        )
    assert failure.value.detail["code"] == "SOURCE_OUT_OF_SCOPE"


def test_request_requires_a_small_explicit_page():
    values = dict(request_id="compare", model_id="chosen", document_id=None,
                  expected_revision=0, workspace_id=None)
    for ids in ([], ["a"] * 2, ["a", "b", "c", "d"]):
        with pytest.raises(ValidationError):
            TaskNoteExperienceCompareRequest(**values, artifact_ids=ids)


async def test_unknown_fit_is_visible_not_a_recommendation(monkeypatch):
    state, _, _, request, candidate = setup_comparison(monkeypatch, workspace_id=None)
    candidate.update(fit="unknown", reason=None, step=None)
    for condition in candidate["conditions"]:
        condition.update(state="unknown", target=None, suggestion=None)

    async def response(**kwargs):
        return json.dumps({"candidates": [candidate]})

    result = await service.generate_note_experience_comparisons(state, request, router=router_for(response))
    assert result.candidates[0].reason is None and result.candidates[0].fit == "unknown"


async def test_budget_and_version_fail_before_paid_request(monkeypatch):
    state, _, _, request, _ = setup_comparison(monkeypatch)

    async def never(**kwargs):
        pytest.fail("do not admit an invalid paid request")

    router = router_for(never)
    router.register_model(replace(router.resolve_for_model("chosen")[0], context_window=3000))
    with pytest.raises(TaskNoteError) as failure:
        await service.generate_note_experience_comparisons(state, request, router=router)
    assert failure.value.detail["code"] == "MATERIAL_TOO_LARGE"
    with pytest.raises(TaskNoteError) as failure:
        await service.generate_note_experience_comparisons(
            state, request.model_copy(update={"expected_revision": 0}), router=router_for(never),
        )
    assert failure.value.detail["code"] == "DOCUMENT_CHANGED"


async def test_compare_shares_original_mutex_and_cancel(monkeypatch):
    state, document, _, request, _ = setup_comparison(monkeypatch)
    started = asyncio.Event()

    async def response(**kwargs):
        started.set()
        await asyncio.Event().wait()

    operation = service.start_note_update(state, request, router_factory=lambda: router_for(response), check_current=lambda: None)
    await asyncio.wait_for(started.wait(), 1)
    assert service.note_operation(state["run_id"]).purpose == "compare"
    with pytest.raises(TaskNoteError) as failure:
        service.start_note_update(state, TaskNoteUpdateRequest(
            request_id="ordinary", model_id="chosen", document_id=document.id,
            expected_revision=1, range=None, entry_ids=None,
        ), router_factory=lambda: router_for(response), check_current=lambda: None)
    assert failure.value.detail["code"] == "UPDATE_IN_PROGRESS"
    service.cancel_note_update(state["run_id"], request.request_id)
    with pytest.raises(asyncio.CancelledError):
        await operation
    assert store.load(state["run_id"]) == document


async def test_provider_swallowing_cancel_cannot_return_a_late_fit(monkeypatch):
    state, document, _, request, candidate = setup_comparison(monkeypatch)
    started = asyncio.Event()

    async def response(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            return json.dumps({"candidates": [candidate]})

    operation = service.start_note_update(
        state, request, router_factory=lambda: router_for(response), check_current=lambda: None,
    )
    await asyncio.wait_for(started.wait(), 1)
    service.cancel_note_update(state["run_id"], request.request_id)
    with pytest.raises(asyncio.CancelledError):
        await operation
    assert store.load(state["run_id"]) == document


async def test_long_task_keeps_initial_goal_and_pinned_requirement_with_recent_sources(monkeypatch):
    state, _, _, request, candidate = setup_comparison(monkeypatch)
    state["messages"].extend({
        "id": f"ordinary-{index}", "agent": "Assistant", "text": f"普通进展 {index}",
    } for index in range(40))

    async def response(**kwargs):
        sent = json.loads(kwargs["messages"][1]["content"])
        sources = sent["sources"]
        included = {item["key"].get("message_id") for item in sources["sources"]}
        assert {"goal", "correct", "ordinary-39"} <= included
        assert "ordinary-0" not in included
        assert sources["source_range"]["coverage"] == "partial"
        assert sources["source_range"]["input_selection"]["omitted_source_count"] > 0
        assert sent["saved_requirements"]["items"], "recent chatter cannot displace saved constraints"
        return json.dumps({"candidates": [candidate]})

    await service.generate_note_experience_comparisons(state, request, router=router_for(response))


async def test_task_without_a_record_can_check_explicit_cards_without_creating_a_record(monkeypatch):
    state, _, _, request, candidate = setup_comparison(monkeypatch)
    state = {**state, "run_id": "new-task", "messages": []}
    request = request.model_copy(update={"document_id": None, "expected_revision": 0})
    candidate.update(fit="unknown", reason=None, step=None)
    for condition in candidate["conditions"]:
        condition.update(state="unknown", target=None, suggestion=None)

    async def response(**kwargs):
        sent = json.loads(kwargs["messages"][1]["content"])
        assert not sent["sources"]["sources"] and sent["saved_requirements"] is None
        return json.dumps({"candidates": [candidate]})

    result = await service.generate_note_experience_comparisons(state, request, router=router_for(response))
    assert result.document_id is None and result.candidates[0].fit == "unknown"
    assert store.load(state["run_id"]) is None


async def test_freeze_after_scheduling_rejects_before_model(monkeypatch):
    state, document, _, request, _ = setup_comparison(monkeypatch)
    is_frozen = False

    def frozen():
        if is_frozen:
            raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "任务已冻结", 403)

    async def never(**kwargs):
        pytest.fail("freeze recheck must run before issuing a paid model request")

    # Capturing local non-secret configuration is not a model request.
    operation = service.start_note_update(state, request, router_factory=lambda: router_for(never), check_current=frozen)
    is_frozen = True
    with pytest.raises(TaskNoteError) as failure:
        await operation
    assert failure.value.status == 403 and store.load(state["run_id"]) == document


async def test_revision_change_during_model_does_not_return_stale_fit(monkeypatch):
    from src.task_notes import TaskNoteObservationRequest

    state, document, _, request, candidate = setup_comparison(monkeypatch)

    async def response(**kwargs):
        store.append_observation(state["run_id"], TaskNoteObservationRequest(
            request_id="new-fact", document_id=document.id, expected_revision=document.revision,
            text="验收范围已调整", sources=[], related_entry_ids=[],
        ))
        return json.dumps({"candidates": [candidate]})

    with pytest.raises(TaskNoteError) as failure:
        await service.generate_note_experience_comparisons(state, request, router=router_for(response))
    assert failure.value.detail["code"] == "DOCUMENT_CHANGED"


async def test_compare_route_uses_original_admission_and_is_read_only(monkeypatch):
    import httpx
    from src.main import app

    state, document, _, request, candidate = setup_comparison(monkeypatch)
    monkeypatch.setattr("src.routes.task_notes._task_state", lambda _: state)
    monkeypatch.setattr("src.routes.task_notes._require_update_allowed", lambda _: None)

    async def response(**kwargs):
        return json.dumps({"candidates": [candidate]})

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        result = await client.post(f"/api/yunbao/task-notes/{state['run_id']}/experiences/compare", json=request.model_dump(mode="json"))
    assert result.status_code == 200 and result.json()["candidates"][0]["fit"] == "adapt"
    assert store.load(state["run_id"]) == document


async def test_comparison_keeps_saved_requirement_scope_separate_from_later_user_change(monkeypatch):
    state, document, collection, request, candidate = setup_comparison(monkeypatch)
    change = {
        "id": "later-goal-change", "agent": "User",
        "text": "改为整理调研简报；保留未解问题，旧代码验收是否适用需要重新核对。",
    }
    state["messages"].append(change)
    before = store.record_path(state["run_id"]).read_bytes()
    saved_card = collection.model_dump(mode="json")
    candidate.update(fit="unknown", reason=None, step=None)
    for condition in candidate["conditions"]:
        condition.update(state="unknown", target=None, suggestion=None)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        sent = json.loads(kwargs["messages"][1]["content"])
        assert "effective_requirements" not in sent, "saved requirements cannot assert the latest task scope"
        assert sent["saved_requirements"] == {
            "document_id": document.id, "revision": document.revision,
            "source_range": document.source_range.model_dump(mode="json", exclude={"input_selection", "compactions"}),
            "items": [item.model_dump(mode="json") for item in service._current_requirements(document.entries)],
        }
        assert sent["saved_requirements"]["source_range"]["last_message_id"] != change["id"]
        assert sent["sources"]["source_range"]["last_message_id"] == change["id"]
        selected_change = next(item for item in sent["sources"]["sources"]
                               if item["key"].get("message_id") == change["id"])
        assert selected_change["data"]["agent"] == "User"
        assert selected_change["text"] == change["text"]
        assert "不能当作最新有效结论" in kwargs["messages"][0]["content"]
        return json.dumps({"candidates": [candidate]})

    result = await service.generate_note_experience_comparisons(state, request, router=router_for(response))
    assert len(calls) == 1 and result.candidates[0].fit == "unknown"
    assert store.record_path(state["run_id"]).read_bytes() == before
    assert collection.model_dump(mode="json") == saved_card


@pytest.mark.parametrize("consumer", ["extract", "compare"])
@pytest.mark.parametrize("invalid_response", [False, True])
async def test_received_model_failure_keeps_cause_and_original_record(monkeypatch, consumer, invalid_response):
    from src.llm.http_complete import LLMOutputLimitError, LLMResponseError
    from test_task_note_experiences import extract_request

    if consumer == "compare":
        state, document, _, request, _ = setup_comparison(monkeypatch)
        generate = service.generate_note_experience_comparisons
    else:
        state, document, material = setup_record()
        request = extract_request(document, material)
        generate = service.generate_note_experiences
    before = store.record_path(state["run_id"]).read_bytes()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        if invalid_response:
            raise LLMResponseError("malformed_stream: 模型流数据无效")
        raise LLMOutputLimitError("", has_tool_calls=False, reasoning_observed=True)

    with pytest.raises(TaskNoteError) as error:
        await generate(state, request, router=router_for(response))
    assert error.value.detail["code"] == ("MODEL_RESPONSE_INVALID" if invalid_response else "OUTPUT_LIMIT")
    assert error.value.status == (502 if invalid_response else 422)
    assert len(calls) == 1 and calls[0]["prefer_json"] is True
    assert store.record_path(state["run_id"]).read_bytes() == before
