"""Experience reuse is bound to accepted User material, never transfer receipts."""

import json
from copy import deepcopy

import pytest

from src import task_notes_service as service, task_notes_store as store
from src.task_notes import TaskNoteError, TaskNoteExperienceContent, TaskNotesDocument, task_note_experience_text
from src.task_notes_sources import capture_note_sources
from test_task_note_experiences import example
from test_task_notes_service import check_candidate, creation, merge, organization_candidate, request, router_for, statement, state


def use_case(*, outcome="unknown"):
    item = creation()
    item["requirements"][0].update(purpose="acceptance")
    document = merge(candidate={"updates": [], "creates": [item]})
    content = example()["content"]
    material = {"kind": "experience", "use": {"purpose": "reference", "text": "采用安装核验清单"},
                "experience": {"selection_id": "use-a", "origin": "user_selection",
                               "context": {"kind": "collection", "artifact_id": "fixed-v1"},
                               "reference": {"run_id": "source-task", "document_id": "source-record",
                                             "experience_id": "lesson", "revision": 7},
                               "content": content, "text": task_note_experience_text(
                                   TaskNoteExperienceContent.model_validate(content)),
                               "sources": example()["sources"]}}
    original = {"material_id": "use-a", "message": {"kind": "message", "run_id": "run-a", "message_id": "sent-use"},
                "context": deepcopy(material["experience"]["context"]),
                "reference": deepcopy(material["experience"]["reference"]),
                "purpose": "reference", "title": content["title"]}
    source = state()
    source["messages"].extend([
        {"id": "sent-use", "agent": "User", "text": "参考清单，只补安装核验", "task_note_materials": [material]},
        {"id": "action", "agent": "Assistant", "turnId": "followup", "text": "准备核验",
         "toolSteps": [{"id": "check", "tool": "Bash", "status": "completed", "detail": "安装核验通过"}]},
        {"id": "condition", "agent": "User", "text": "在这次安装环境已核对"},
    ])
    proof_sources = [{"key": {"kind": "tool", "run_id": "run-a", "turn_id": "followup", "tool_id": "check"},
                      "excerpt": "安装核验通过"}]
    review = {**statement("这次用法仍待核对", "sent-use"), "state": "needs_check", "evidence_ids": [],
              "remaining_questions": [statement()], "next_steps": [], "experience_use": {
                  **original, "action": None, "conditions": None, "outcome": outcome}}
    review["sources"][0]["excerpt"] = "参考清单，只补安装核验"
    if outcome != "unknown":
        review["sources"].extend([*statement()["sources"], *proof_sources])
        review["evidence_ids"] = ["proof"]
        review["remaining_questions"] = []
        review["experience_use"]["action"] = statement("已执行安装核验", sources=proof_sources)
        review["experience_use"]["conditions"] = statement("本次安装核验条件", sources=proof_sources)
        if outcome == "effective":
            criterion = document.entries[0].requirements[0]
            review.update(state="resolved", requirement_ref={"entry_id": document.entries[0].id,
                          "requirement_id": criterion.id, "revision": criterion.revision})
    update = {"entry_id": document.entries[0].id, "reviews": [review]}
    if outcome != "unknown":
        update["evidence"] = [{**statement("安装核验通过", sources=proof_sources), "id": "proof", "kind": "tool_result",
                               "scope": "本次安装核验", "outcome": "passed"}]
    return document, source, material, {"updates": [update], "creates": []}


def apply(document, source, candidate):
    return service.merge_note_update(document, candidate, capture_note_sources(source), request(document))


def test_only_accepted_user_exposes_fixed_use_and_intent_to_original_summary():
    _, source, material, _ = use_case()
    captured = capture_note_sources(source)
    sent = next(item for item in captured.sources if item.key.kind == "message" and item.key.message_id == "sent-use")
    assert sent.data["task_note_experience_uses"][0]["reference"] == material["experience"]["reference"]
    assert material["use"]["text"] in sent.text and material["experience"]["content"]["body"] in sent.text
    source["messages"][3]["agent"] = "Assistant"
    assistant = next(item for item in capture_note_sources(source).sources if item.key.kind == "message" and item.key.message_id == "sent-use")
    assert "task_note_experience_uses" not in assistant.data
    source["messages"].pop(3)
    source["queued_inputs"] = [{"id": "queued", "task_note_materials": [material]}]
    assert not any(item.data.get("task_note_experience_uses") for item in capture_note_sources(source).sources)


def test_unknown_use_pins_original_revision_and_does_not_close_old_issue():
    document, source, _, candidate = use_case()
    before = document.model_dump_json()
    updated = apply(document, source, candidate)
    followup = updated.entries[0].reviews[-1].experience_use
    assert followup.reference.revision == 7 and followup.message.message_id == "sent-use"
    assert followup.action is None and followup.outcome == "unknown"
    assert document.model_dump_json() == before
    assert TaskNotesDocument.model_validate_json(updated.model_dump_json()) == updated
    assert "experience_use" not in document.entries[0].model_dump_json()


def test_effective_requires_target_criterion_post_send_action_and_condition_evidence():
    document, source, _, candidate = use_case(outcome="effective")
    updated = apply(document, source, candidate)
    assert updated.entries[0].reviews[-1].experience_use.outcome == "effective"
    # A later saved review survives compression without reading the source lesson again.
    saved = updated.model_dump_json()
    assert TaskNotesDocument.model_validate_json(saved).entries[0].reviews[-1].experience_use.reference.revision == 7
    candidate["updates"][0].pop("evidence")
    assert apply(updated, source, candidate).entries[0].reviews[-1].evidence_ids == ["proof"]


def test_failed_use_keeps_actual_failed_attempt_without_resolving_issue():
    document, source, _, candidate = use_case(outcome="failed")
    source["messages"][4]["toolSteps"][0]["status"] = "failed"
    candidate["updates"][0]["evidence"][0]["outcome"] = "failed"
    result = apply(document, source, candidate)
    assert result.entries[0].reviews[-1].state == "needs_check"
    assert result.entries[0].reviews[-1].experience_use.outcome == "failed"
    candidate["updates"][0]["reviews"][0]["experience_use"]["action"] = None
    with pytest.raises(TaskNoteError, match="实际行动"):
        apply(document, source, candidate)


def test_not_applicable_uses_target_condition_not_original_lesson_success():
    document, source, _, candidate = use_case(outcome="not_applicable")
    review = candidate["updates"][0]["reviews"][0]
    facts = statement("在这次安装环境已核对", "condition")["sources"]
    review["sources"].extend(facts)
    review["experience_use"].update(action=None, conditions=statement("本次条件不同", sources=facts))
    candidate["updates"][0]["evidence"][0].update(kind="user_report", outcome="reported", sources=facts)
    result = apply(document, source, candidate)
    assert result.entries[0].reviews[-1].experience_use.action is None
    assert result.entries[0].reviews[-1].state == "needs_check"
    review["state"] = "resolved"
    with pytest.raises(TaskNoteError):
        apply(document, source, candidate)


def test_unversioned_and_make_materials_keep_their_actual_identity():
    document, source, material, candidate = use_case()
    material["experience"].pop("reference")
    material["use"]["purpose"] = "make"
    use = candidate["updates"][0]["reviews"][0]["experience_use"]
    use.pop("reference")
    use["purpose"] = "make"
    result = apply(document, source, candidate)
    assert result.entries[0].reviews[-1].experience_use.reference is None
    assert "reference" not in result.entries[0].reviews[-1].experience_use.model_dump()
    stored = result.model_dump()
    stored["entries"][0]["reviews"][-1]["experience_use"]["message"]["run_id"] = "other-task"
    with pytest.raises(ValueError, match="实际用户消息"):
        TaskNotesDocument.model_validate(stored)


@pytest.mark.parametrize("damage", ["message", "material", "revision", "context", "purpose", "title", "assistant", "no_action", "claim_action", "old_action", "no_conditions", "condition_without_proof", "no_criterion", "claim_proof", "old_proof", "open_question"])
def test_invalid_effect_does_not_save_or_rewrite_source(damage):
    document, source, _, candidate = use_case(outcome="effective")
    update = candidate["updates"][0]
    review = update["reviews"][0]
    use = review["experience_use"]
    if damage == "message":
        use["message"]["message_id"] = "m1"
    elif damage == "material":
        use["material_id"] = "different"
    elif damage == "revision":
        use["reference"]["revision"] = 8
    elif damage == "context":
        use["context"]["artifact_id"] = "fixed-v2"
    elif damage in {"purpose", "title"}:
        use[damage] = "make" if damage == "purpose" else "different title"
    elif damage == "assistant":
        source["messages"][3]["agent"] = "Assistant"
    elif damage == "no_action":
        use["action"] = None
    elif damage == "claim_action":
        use["action"] = statement("准备核验", "action")
    elif damage in {"old_action", "old_proof"}:
        source["messages"][1].update(turnId="old", toolSteps=[{"id": "test", "tool": "Bash", "status": "completed", "detail": "旧测试通过"}])
        refs = [{"key": {"kind": "tool", "run_id": "run-a", "turn_id": "old", "tool_id": "test"}, "excerpt": "旧测试通过"}]
        if damage == "old_action":
            use["action"] = statement("旧测试", sources=refs)
        else:
            update["evidence"][0]["sources"] = refs
            review["sources"].extend(refs)
            use["conditions"] = statement("旧条件", sources=refs)
    elif damage == "no_conditions":
        use["conditions"] = None
    elif damage == "condition_without_proof":
        use["conditions"] = statement("在这次安装环境已核对", "condition")
    elif damage == "no_criterion":
        review.pop("requirement_ref")
    elif damage == "claim_proof":
        update["evidence"][0].update(kind="agent_claim", outcome="reported", sources=statement("准备核验", "action")["sources"])
    else:
        review["remaining_questions"] = [statement()]
    before = document.model_dump_json()
    with pytest.raises(TaskNoteError) as failure:
        apply(document, source, candidate)
    assert failure.value.detail["code"] == "INVALID_SUMMARY"
    assert document.model_dump_json() == before


async def test_manual_update_uses_one_existing_request_and_persists_target_reviews_only():
    document, source, _, candidate = use_case()
    store.save(document, None, 0)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(candidate)

    result = await service.generate_note_update(source, request(document, model_id="chosen", entry_ids=[document.entries[0].id]),
                                               router=router_for(response), model_id="chosen")
    assert len(calls) == 1 and store.load("run-a") == result
    assert result.entries[0].reviews[-1].experience_use.outcome == "unknown"
    assert "task_note_experience_uses" in calls[0]["messages"][1]["content"]
    assert "experience_use" in calls[0]["messages"][0]["content"]


async def test_check_can_read_experience_use_without_appending_use_outcome():
    document, source, _, _ = use_case()
    store.save(document, None, 0)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        assert "task_note_experience_uses" in kwargs["messages"][1]["content"]
        assert service._EXPERIENCE_USE_PROMPT not in kwargs["messages"][0]["content"]
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n")[1])
        assert "TaskNoteExperienceReview" not in schema["$defs"]
        return json.dumps(check_candidate())

    result = await service.generate_note_update(source, request(document, purpose="check"),
                                               router=router_for(response), model_id="chosen")
    assert len(calls) == 1 and len(result.checks) == 1
    assert result.entries == document.entries and result.experiences == document.experiences
    assert store.load("run-a") == result


async def test_ordinary_update_omits_unavailable_use_schema():
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(organization_candidate())

    await service.generate_note_update(state(), request(model_id="chosen"), router=router_for(response), model_id="chosen")
    schema = json.loads(calls[0]["messages"][0]["content"].split("输出 schema：\n")[1])
    assert "experience_use" not in schema["$defs"]["ReviewAddition"]["properties"]
    assert "TaskNoteExperienceReview" not in schema["$defs"]
