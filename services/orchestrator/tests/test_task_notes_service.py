"""Manual generation must append evidence, never replace the task's history."""

import asyncio
import json
from copy import deepcopy
from dataclasses import replace
from pathlib import Path

import pytest

from src import task_notes_store as store
from src.llm.router import LLMProviderRouter, ModelSpec
from src.task_notes import TaskNoteError, TaskNoteObservationRequest, TaskNoteUpdateRequest
from src.task_notes_merge import EntryCreate
from src.task_notes_sources import capture_note_sources


def service_module():
    from src import task_notes_service
    return task_notes_service


def statement(text="暂停仍需安装验证", message="m1", **changes):
    return {"text": text, "basis": "inference", "sources": [{
        "key": {"kind": "message", "run_id": "run-a", "message_id": message},
        "excerpt": text,
    }], **changes}


def state():
    return {"run_id": "run-a", "messages": [
        {"id": "m1", "agent": "User", "text": "暂停仍需安装验证"},
        {"id": "m2", "agent": "Assistant", "text": "修好了"},
        {"id": "m3", "agent": "User", "text": "暂停又失效了"},
    ]}


def creation():
    return {"title": "暂停问题", "task_context": statement(),
            "requirements": [{**statement(), "state": "confirmed"}],
            "feedback": [], "attempts": [], "evidence": [], "reviews": [], "relations": []}


def request(document=None, request_id="update-1", **changes):
    return TaskNoteUpdateRequest.model_validate({
        "request_id": request_id, "document_id": document.id if document else None,
        "expected_revision": document.revision if document else 0,
        "range": None, "entry_ids": None, **changes,
    })


def evolution_report(**changes):
    return {"summary": statement(), "instruction": statement(), "choice": None,
            "result": None, "status": "awaiting", "evidence_refs": [],
            "remaining_questions": [statement()], "return_to_node_id": None, **changes}


def evolution_candidate():
    return {"updates": [], "creates": [], "evolution": {
        "overview": statement(), "mainline": ["goal", "implementation"],
        "creates": [
            {"key": "goal", "kind": "goal", "title": "稳定暂停能力",
             "origin_node_id": None, "report": evolution_report()},
            {"key": "implementation", "kind": "stage", "title": "核查实现",
             "origin_node_id": None, "report": evolution_report()},
            {"key": "repair", "kind": "branch", "title": "暂停复现后的修复",
             "origin_node_id": "implementation", "report": evolution_report(status="blocked")},
        ], "updates": [],
    }}


def organization_candidate(entry=None):
    """A readable first full reply for transport/persistence tests."""
    entry = creation() if entry is None else entry
    overview = entry["task_context"]
    return {"updates": [], "creates": [entry], "evolution": {
        "overview": overview, "creates": [{
            "key": "goal", "kind": "goal", "title": entry["title"], "origin_node_id": None,
            "report": evolution_report(summary=overview, instruction=None, status="unknown", remaining_questions=[]),
        }],
    }}


def check_finding(target=None):
    def interpretation(text, excerpt="暂停仍需安装验证", message="m1"):
        return {**statement(excerpt, message), "text": text}

    return {
        "conclusion": interpretation("完成声明仍缺安装核验依据", "修好了", "m2"),
        "agreement": statement(),
        "change": interpretation("助手称已修好；本次覆盖范围未找到安装核验", "修好了", "m2"),
        "impact": interpretation("不能据此核销暂停问题的安装体验"),
        "next_step": {**interpretation("保留已有修复，补齐安装验证"), "kind": "execute"},
        "target": target,
    }


def check_candidate(target=None):
    return {"check": {
        "findings": [check_finding(target)], "unknowns": [],
    }}


def check_generation_candidate(target=None):
    candidate = check_candidate(target)
    for field, reference in {"conclusion": "source-2", "agreement": "source-1", "change": "source-2",
                             "impact": "source-1", "next_step": "source-1"}.items():
        candidate["check"]["findings"][0][field]["sources"] = [reference]
    return candidate


async def test_manual_check_uses_one_original_update_and_keeps_history_and_receipt():
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    target = {"node_id": original.evolution.nodes[1].id, "report_revision": 1}
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(check_candidate(target))

    service = service_module()
    body = request(original, purpose="check", focus=target, model_id="chosen")
    result = await service.generate_note_update(state(), body, router=router_for(response), model_id="chosen")
    assert len(calls) == 1
    assert calls[0]["prefer_json"] is True
    sent = json.loads(calls[0]["messages"][1]["content"])
    assert sent["purpose"] == "check" and sent["focus"] == target
    assert "本次覆盖范围内未找到" in calls[0]["messages"][0]["content"]
    assert result.evolution == original.evolution and result.entries == original.entries
    report = result.checks[-1]
    assert report.request_id == body.request_id and report.created_revision == 2
    assert report.source_range == result.source_range and report.focus.model_dump() == target
    assert report.findings[0].id and report.findings[0].target.model_dump() == target
    assert store.load("run-a") == result
    assert await service.generate_note_update(state(), body, router=router_for(response), model_id="chosen") == result
    assert len(calls) == 1, "a saved check retry must not start another model call"


@pytest.mark.parametrize("purpose", ["organize", "check"])
@pytest.mark.parametrize("fenced", [False, True])
async def test_generation_selects_fixed_sources_without_rewriting_original_quotes(purpose, fenced):
    calls = []
    current = state()
    current["messages"][0]["text"] = "暂停仍需安装验证\n保留原结果与未解项。"
    current["messages"][1]["agent"] = "核验专家"

    async def response(**kwargs):
        calls.append(kwargs)
        payload = json.loads(kwargs["messages"][1]["content"])
        sources = payload["sources"]["sources"]
        assert sources[0]["reference_id"] == "source-1"
        assert sources[0]["data"]["agent"] == "User"
        assert sources[1]["data"]["agent"] == "核验专家"
        entry = creation()
        entry["task_context"]["sources"] = ["source-1"]
        entry["requirements"][0]["sources"] = ["source-1"]
        if purpose == "check":
            candidate = {"check": {"findings": [], "unknowns": [{
                "text": "用户再次报告暂停失效，结果仍需核对", "basis": "inference",
                "sources": ["source-3"],
            }]}}
        else:
            candidate = organization_candidate(entry)
        text = json.dumps(candidate)
        return f"```json\n{text}\n```" if fenced else text

    result = await service_module().generate_note_update(
        current, request(purpose=purpose), router=router_for(response), model_id="chosen",
    )
    if purpose == "check":
        assert not result.entries and result.evolution is None
        assert result.checks[0].unknowns[0].sources[0].model_dump() == {
            "key": {"kind": "message", "run_id": "run-a", "message_id": "m3"},
            "excerpt": "暂停又失效了",
        }
    else:
        assert result.entries[0].task_context.sources[0].model_dump() == {
            "key": {"kind": "message", "run_id": "run-a", "message_id": "m1"},
            "excerpt": "暂停仍需安装验证\n保留原结果与未解项。",
        }
        assert result.entries[0].requirements[0].sources == result.entries[0].task_context.sources
    assert len(calls) == 1 and store.load("run-a") == result
    assert "reference_id" not in store.record_path("run-a").read_text()


@pytest.mark.parametrize("wrapper", [
    "说明\n```json\n%s\n```", "```json\n%s\n```\n说明",
    "```json\n%s", "```json\n%s\n```\n```json\n{}\n```",
    "```python\n%s\n```", "```json\n%s\nBROKEN\n```",
])
async def test_generation_does_not_repair_ambiguous_or_incomplete_json(wrapper):
    async def response(**kwargs):
        return wrapper % json.dumps(organization_candidate())

    with pytest.raises(TaskNoteError) as failure:
        await service_module().generate_note_update(
            state(), request(), router=router_for(response), model_id="chosen",
        )
    assert failure.value.detail["code"] == "INVALID_SUMMARY"
    assert store.load("run-a") is None


@pytest.mark.parametrize("reference", ["source-3", "source-99", ""])
async def test_generation_cannot_select_sources_outside_its_exact_input(reference):
    original = merge()
    store.save(original, None, 0)
    before = store.record_path("run-a").read_bytes()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"check": {
            "findings": [], "unknowns": [{"text": "仍需核对", "basis": "inference", "sources": [reference]}],
        }})

    with pytest.raises(TaskNoteError) as failure:
        await service_module().generate_note_update(
            state(), request(original, purpose="check", range={"first_message_id": "m1", "last_message_id": "m1"}),
            router=router_for(response), model_id="chosen",
        )
    assert failure.value.detail["code"] == "INVALID_SUMMARY"
    assert len(calls) == 1 and store.record_path("run-a").read_bytes() == before


@pytest.mark.parametrize("purpose", ["organize", "check"])
@pytest.mark.parametrize("owner", ["tool", "block", "legacy"])
async def test_generation_can_quote_retained_tool_body_without_treating_preview_as_full_read(purpose, owner):
    current = state()
    retained_text = "已读接续片段：模型整理仍未闭环；继续评论选区及来源下钻。"
    step = {
        "id": "read-plan", "kind": "tool", "tool": "shell", "status": "completed",
        "title": "读取任务接续", "arguments": {"command": "sed -n '1,40p' HANDOFF.md"},
        "detail": "# 当前接续：任务记录", "truncated": True,
        "result": {"status": "truncated", "text": retained_text},
    }
    current["messages"][1]["toolSteps"] = [step]
    if owner != "legacy":
        current["messages"][1]["turnId"] = "turn-read"
    if owner == "block":
        current["messages"][1]["contentBlocks"] = [
            {"id": "read-block", "kind": "tool", "toolStepId": "read-plan"},
        ]
    before = deepcopy(current)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        sources = json.loads(kwargs["messages"][1]["content"])["sources"]["sources"]
        kind = "message" if owner == "legacy" else owner
        selected = next(source for source in sources if source["key"]["kind"] == kind
                        and (kind != "message" or source["key"]["message_id"] == "m2"))
        assert retained_text in selected["text"], "generation lost retained read evidence beyond the preview"
        assert json.dumps(selected, ensure_ascii=False).count(retained_text) == 1, "one source must not repeat its tool body in text and data"
        tool = (selected["data"] if owner == "tool" else selected["data"]["tool"] if owner == "block"
                else selected["data"]["legacy_evidence"]["tools"][0])
        assert tool["result"] == {"status": "truncated"}
        assert tool["status"] == "completed" and tool["truncated"] is True
        assert tool["arguments"] == step["arguments"] and tool["detail"] == step["detail"]
        assert any("截断" in item or "保留上限" in item for item in selected["limitations"])
        assert not any("需按需读取" in item for item in selected["limitations"])
        if purpose == "organize":
            entry = creation()
            entry["task_context"] = {"text": "读取记录仍列模型整理缺口", "basis": "inference",
                                     "sources": [selected["reference_id"]]}
            return json.dumps(organization_candidate(entry))
        return json.dumps({"check": {
            "findings": [], "unknowns": [{
                "text": "已读片段仍列主干缺口，不能据此声称已经落实", "basis": "inference",
                "sources": [selected["reference_id"]],
            }],
        }})

    result = await service_module().generate_note_update(
        current, request(purpose=purpose), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1 and current == before
    assert store.load("run-a") == result
    from src.task_notes_sources import capture_note_source

    reference = (result.checks[0].unknowns[0].sources[0] if purpose == "check"
                 else result.entries[0].task_context.sources[0])
    source = capture_note_source(current, reference.key)
    assert retained_text in reference.excerpt and reference.excerpt in source.text


def test_check_keeps_tool_body_when_the_block_text_is_only_a_caption():
    current = state()
    current["messages"][1].update(turnId="turn-read", toolSteps=[{
        "id": "read-plan", "tool": "read_file", "status": "completed",
        "result": {"status": "retained", "text": "文档原文：保留来源，不把报告当作验收。"},
    }], contentBlocks=[{
        "id": "read-block", "kind": "tool", "toolStepId": "read-plan", "text": "读取计划完成",
    }])
    captured = capture_note_sources(current, include_tool_results=True)
    before = captured.model_dump(mode="json")
    _, body = service_module()._bounded_update_input(
        captured, None, [], request(purpose="check"), system="核对约定与行动", budget=32000,
    )
    block = next(item for item in json.loads(body)["sources"]["sources"] if item["key"]["kind"] == "block")
    assert block["text"] == "读取计划完成"
    assert block["data"]["tool"]["result"]["text"] == "文档原文：保留来源，不把报告当作验收。"
    assert captured.model_dump(mode="json") == before


@pytest.mark.parametrize("purpose", ["organize", "check"])
def test_repeated_tool_body_cannot_exhaust_the_generation_budget(purpose):
    current = state()
    current["messages"][1].update(turnId="turn-read", toolSteps=[{
        "id": "read-plan", "tool": "read_file", "status": "completed",
        "result": {"status": "retained", "text": "应对照目标检查后续行动。\n" * 300},
    }])
    captured = capture_note_sources(current, include_tool_results=True)
    before = captured.model_dump(mode="json")
    bounded, body = service_module()._bounded_update_input(
        captured, None, [], request(purpose=purpose, range={"first_message_id": "m1", "last_message_id": "m3"}),
        system="核对约定与行动", budget=8000,
    )
    from src.llm.context_usage import estimate_request_budget_tokens

    assert estimate_request_budget_tokens([
        {"role": "system", "content": "核对约定与行动"}, {"role": "user", "content": body},
    ], None) <= 8000
    assert bounded.model_dump(mode="json") == before == captured.model_dump(mode="json")


@pytest.mark.parametrize("purpose", ["organize", "check"])
@pytest.mark.parametrize("measurement_kind", ["http", "cli"])
async def test_check_receives_public_effort_once_at_its_original_message(purpose, measurement_kind):
    if measurement_kind == "http":
        fixture = Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/task-note-model-requests.json"
        measured = json.loads(fixture.read_text())
        measured["requests"][0]["inputComposition"] = {
            "measurement": "text_heuristic_v1", "unmeasuredBlocks": 1,
            "parts": [{"kind": "user", "items": 1, "characters": 4, "estimatedTokens": 4}],
        }
    else:
        measured = {"requests": [], "omitted": 0, "incomplete": 0, "cliOmitted": 1,
                    "cliTurns": [{"id": "shell-a", "engine": "codex", "scope": "cli_turn",
                                  "outcome": "reported_completed", "usage": {"inputTokens": 100}}]}
    private = deepcopy(measured)
    private["prompt"] = "PRIVATE_PROMPT"
    if measurement_kind == "http":
        private["requests"][0]["apiKey"] = "PRIVATE_KEY"
        private["requests"][0]["inputComposition"]["prompt"] = "PRIVATE_CONTEXT"
        private["requests"][0]["attempts"][1]["body"] = "PRIVATE_RESPONSE"
    else:
        private["cliTurns"][0]["command"] = "PRIVATE_COMMAND"
    current = state()
    for message in current["messages"][1:]:
        message.update(turnId="turn-a", modelRequests=private)
    current["pending_model_requests"] = {"requests": [], "omitted": 0, "incomplete": 1}
    before = deepcopy(current)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(check_generation_candidate() if purpose == "check" else organization_candidate())

    result = await service_module().generate_note_update(
        current, request(purpose=purpose), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1
    assert "PRIVATE" not in json.dumps(calls)
    captured = json.loads(calls[0]["messages"][1]["content"])["sources"]
    retained = [source for source in captured["sources"] if "modelRequests" in source["data"]]
    if purpose == "check":
        assert len(retained) == 1, "checks must receive saved effort without counting historical aliases twice"
        assert retained[0]["key"] == {"kind": "message", "run_id": "run-a", "message_id": "m3"}
        assert retained[0]["data"]["turnId"] == "turn-a"
        assert retained[0]["data"]["modelRequests"] == measured
        assert any("尚未封存" in text for text in captured["source_range"]["limitations"])
        source = result.checks[0].findings[0].conclusion.sources[0]
        assert source.key.message_id == "m2" and source.excerpt == "修好了"
    else:
        assert retained == [], "ordinary organization must not expand into request diagnostics"
    assert [source["text"] for source in captured["sources"]] == ["暂停仍需安装验证", "修好了", "暂停又失效了"]
    assert current == before
    assert store.load("run-a") == result


async def test_local_check_keeps_effort_in_scope_and_unknown_usage_unknown():
    current = state()
    current["messages"][1]["modelRequests"] = {
        "requests": [], "omitted": 0, "incomplete": 0, "cliOmitted": 0,
        "cliTurns": [{"id": "selected-turn", "engine": "codex", "scope": "cli_turn",
                      "outcome": "reported_completed", "usage": None}],
    }
    outside = {"requests": [], "omitted": 0, "incomplete": 1, "cliOmitted": 1,
               "cliTurns": [{"id": "outside-turn", "engine": "codex", "scope": "cli_turn",
                             "outcome": "reported_completed", "usage": {"inputTokens": 500}}]}
    current["messages"][2]["modelRequests"] = outside
    current["pending_model_requests"] = outside
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"check": {"findings": [], "unknowns": [{
            "text": "本段只有修复报告，缺少安装验证依据", "basis": "inference", "sources": ["source-1"],
        }]}})

    result = await service_module().generate_note_update(
        current, request(purpose="check", range={"first_message_id": "m2", "last_message_id": "m2"}),
        router=router_for(response), model_id="chosen",
    )
    captured = json.loads(calls[0]["messages"][1]["content"])["sources"]
    assert len(captured["sources"]) == 1
    assert captured["sources"][0]["data"].get("modelRequests") == current["messages"][1]["modelRequests"]
    assert "outside-turn" not in json.dumps(calls)
    assert not any("尚未封存" in text for text in captured["source_range"]["limitations"])
    assert result.checks[0].unknowns[0].sources[0].key.message_id == "m2"


async def test_generated_confirmation_keeps_the_saved_requirement_body_and_scope():
    from jsonschema import Draft202012Validator

    entry = creation()
    entry["requirements"][0].update(state="proposed", purpose="constraint", applicability={"kind": "task"})
    original = merge(candidate={"updates": [], "creates": [entry]})
    store.save(original, None, 0)
    old = original.entries[0].requirements[0]
    candidate = {"creates": [], "updates": [{"entry_id": original.entries[0].id, "requirements": [{
        "revises": {"requirement_id": old.id, "revision": old.revision},
        "state": "confirmed", "basis": "source", "sources": ["source-3"],
    }]}]}

    async def response(**kwargs):
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        Draft202012Validator(schema).validate(candidate)
        return json.dumps(candidate)

    current = state()
    current["messages"][2]["text"] = "确认沿用这项要求，不改变适用范围。"
    result = await service_module().generate_note_update(
        current, request(original, entry_ids=[original.entries[0].id]), router=router_for(response), model_id="chosen",
    )
    saved = result.entries[0].requirements
    assert saved[0] == old
    assert saved[-1].id == old.id and saved[-1].revision == 2
    assert saved[-1].text == "暂停仍需安装验证" and saved[-1].state == "confirmed"
    assert saved[-1].purpose == "constraint" and saved[-1].applicability == old.applicability
    assert saved[-1].sources[0].key.message_id == "m3"
    assert store.load("run-a") == result


async def test_new_entry_schema_does_not_offer_revision_of_an_unsaved_requirement():
    from jsonschema import Draft202012Validator, ValidationError

    entry = creation()
    entry["key"] = "brief"
    entry["requirements"][0]["key"] = "original-goal"
    candidate = organization_candidate(entry)

    def use_captured_sources(value):
        if isinstance(value, dict):
            return {key: ["source-1"] if key == "sources" else use_captured_sources(item)
                    for key, item in value.items()}
        if isinstance(value, list):
            return [use_captured_sources(item) for item in value]
        return value

    candidate = use_captured_sources(candidate)

    async def response(**kwargs):
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        validator = Draft202012Validator(schema)
        validator.validate(candidate)
        # Real DeepSeek response tried to revise a key being created in this
        # very request. The persistence contract only revises saved identities.
        impossible = deepcopy(candidate)
        impossible["creates"][0]["requirements"].append({
            "revises": {"requirement_id": "original-goal", "revision": 1},
            "state": "superseded", "basis": "source", "sources": ["source-3"],
            "change_reason": {"text": "用户改变目标", "basis": "source", "sources": ["source-3"]},
        })
        with pytest.raises(ValidationError):
            validator.validate(impossible)
        # An explicit replacement of a newly captured goal remains expressible.
        replacement = deepcopy(candidate)
        replacement["creates"][0]["requirements"].append({
            "key": "new-goal", "text": "按新目标交付", "basis": "source", "sources": ["source-3"],
            "state": "confirmed", "replaces": {"requirement_id": "original-goal"},
            "change_reason": {"text": "用户改变目标", "basis": "source", "sources": ["source-3"]},
        })
        validator.validate(replacement)
        return json.dumps(candidate)

    result = await service_module().generate_note_update(
        state(), request(), router=router_for(response), model_id="chosen",
    )
    assert store.load("run-a") == result


@pytest.mark.parametrize("already_recorded", [False, True])
async def test_user_accepts_an_assistant_proposal_without_losing_its_source(already_recorded):
    from jsonschema import Draft202012Validator

    current = state()
    current["messages"][0]["text"] = "帮我整理材料，给负责人做决策参考。"
    proposal = "建议形成两页有来源的比较简报，保留尚未核实的数据。"
    approval = "同意这个方案，就按这个目标做；先保留待确认项。"
    current["messages"][1]["text"] = proposal
    current["messages"][2]["text"] = approval
    goal = "形成两页有来源的比较简报，保留尚未核实的数据"
    proposed = {"text": goal, "basis": "inference", "sources": ["source-2"]}
    accepted = {"text": goal, "basis": "inference", "sources": ["source-3"]}
    entry = {
        "key": "brief", "title": "负责人决策简报", "task_context": proposed,
        "requirements": [{**(proposed if already_recorded else accepted),
                          "state": "proposed" if already_recorded else "confirmed",
                          "purpose": "goal", "applicability": {"kind": "task"}}],
        "feedback": [] if already_recorded else [{**accepted, "intent": "accept_plan"}],
    }
    first_reply = organization_candidate(entry)
    calls = []
    replies = [first_reply]

    async def response(**kwargs):
        calls.append(kwargs)
        candidate = replies.pop(0)
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        Draft202012Validator(schema).validate(candidate)
        return json.dumps(candidate)

    router = router_for(response)
    service = service_module()
    before_approval = {**current, "messages": current["messages"][:2]}
    first = await service.generate_note_update(
        before_approval if already_recorded else current, request(), router=router, model_id="chosen",
    )
    if already_recorded:
        old = first.entries[0].requirements[0]
        assert old.state == "proposed" and old.sources[0].excerpt == proposal
        replies.append({"creates": [], "updates": [{"entry_id": first.entries[0].id,
            "requirements": [{"revises": {"requirement_id": old.id, "revision": old.revision},
                              "state": "confirmed", "basis": "inference", "sources": ["source-3"]}],
            "feedback": [{**accepted, "intent": "accept_plan"}],
        }]})
        saved = await service.generate_note_update(
            current, request(first, request_id="accept-proposal"), router=router, model_id="chosen",
        )
        assert saved.entries[0].requirements[0] == old
        assert saved.entries[0].requirements[-1].id == old.id
        assert first.entries[0].requirements == [old]
    else:
        saved = first

    persisted = store.load("run-a")
    assert persisted == saved
    context = persisted.entries[0].task_context
    requirement = persisted.entries[0].requirements[-1]
    assert context.sources[0].key.message_id == "m2" and context.sources[0].excerpt == proposal
    assert requirement.state == "confirmed" and requirement.text == goal
    assert requirement.purpose == "goal" and requirement.applicability.kind == "task"
    assert requirement.sources[0].key.message_id == "m3" and requirement.sources[0].excerpt == approval
    assert persisted.entries[0].feedback[-1].intent == "accept_plan"
    assert not persisted.entries[0].evidence and not persisted.entries[0].reviews
    assert len(calls) == (2 if already_recorded else 1)


@pytest.mark.parametrize("saved_story", [False, True])
async def test_organization_keeps_agreements_and_confirmation_in_the_original_owner(saved_story):
    from jsonschema import Draft202012Validator, ValidationError

    original = merge(candidate=evolution_candidate()) if saved_story else None
    if original:
        store.save(original, None, 0)
        assert original.entries == []
    goal = {"text": "暂停仍需安装验证", "basis": "source", "sources": ["source-1"],
            "state": "confirmed", "purpose": "goal", "applicability": {"kind": "task"}}
    entry = {"key": "pause-goal", "title": "暂停交付目标",
             "task_context": {key: goal[key] for key in ("text", "basis", "sources")},
             "requirements": [goal]}
    candidate = {"updates": [], "creates": [entry]} if saved_story else organization_candidate(entry)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        system = kwargs["messages"][0]["content"]
        assert "有效目标与约束保存在事项 requirements" in system
        assert "不能用 goal 节点或 overview 代替" in system
        assert "已保存走向而事项为空" in system
        schema = json.loads(system.split("输出 schema：\n", 1)[1])
        validator = Draft202012Validator(schema)
        validator.validate(candidate)
        mixed = deepcopy(candidate)
        mixed["creates"][0]["requirements"][0]["sources"] = ["source-1", "source-2"]
        with pytest.raises(ValidationError):
            validator.validate(mixed)
        return json.dumps(candidate)

    result = await service_module().generate_note_update(
        state(), request(original), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1
    saved = result.entries[0].requirements[0]
    assert saved.text == goal["text"] and saved.state == "confirmed"
    assert saved.purpose == "goal" and saved.applicability.kind == "task"
    assert saved.sources[0].key.message_id == "m1"
    assert saved.sources[0].excerpt == state()["messages"][0]["text"]
    assert saved.id and saved.revision == result.revision
    if original:
        assert result.evolution == original.evolution
    assert store.load("run-a") == result


@pytest.mark.parametrize("existing_requirement", [False, True])
async def test_generation_schema_keeps_confirmation_sources_separate_from_proposals(existing_requirement):
    from jsonschema import Draft202012Validator, ValidationError

    entry = creation()
    entry["requirements"][0]["state"] = "proposed"
    original = merge(candidate=organization_candidate(entry)) if existing_requirement else None
    if original:
        store.save(original, None, 0)
        old = original.entries[0].requirements[0]
        requirement = {"revises": {"requirement_id": old.id, "revision": old.revision},
                       "state": "confirmed", "basis": "inference", "sources": ["source-3"]}
        candidate = {"creates": [], "updates": [{"entry_id": original.entries[0].id,
                                                "requirements": [requirement]}]}
    else:
        entry["task_context"]["sources"] = ["source-1"]
        requirement = {"text": "暂停仍需安装验证", "state": "confirmed", "basis": "inference",
                       "sources": ["source-1"]}
        entry["requirements"] = [requirement]
        candidate = organization_candidate(entry)

    async def response(**kwargs):
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        validator = Draft202012Validator(schema)
        validator.validate(candidate)
        original_sources = requirement["sources"]
        for invalid_sources in [["source-2"], ["source-1", "source-2"], ["source-999"], []]:
            requirement["sources"] = invalid_sources
            with pytest.raises(ValidationError):
                validator.validate(candidate)
        # Proposal evidence stays usable; narrowing approval must not erase it.
        requirement.update(state="proposed", sources=["source-2"])
        validator.validate(candidate)
        requirement.update(state="confirmed", sources=original_sources)
        return json.dumps(candidate)

    await service_module().generate_note_update(
        state(), request(original), router=router_for(response), model_id="chosen",
    )


async def test_no_user_sources_allows_proposals_but_not_generated_confirmation():
    from jsonschema import Draft202012Validator, ValidationError

    current = state()
    current["messages"] = [current["messages"][1]]
    proposal = {"text": "修好了", "basis": "inference", "sources": ["source-1"]}
    entry = {"title": "助手提出的方案", "task_context": proposal,
             "requirements": [{**proposal, "state": "proposed"}]}
    candidate = organization_candidate(entry)

    async def response(**kwargs):
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema)
        validator.validate(candidate)
        entry["requirements"][0]["state"] = "confirmed"
        with pytest.raises(ValidationError):
            validator.validate(candidate)
        entry["requirements"][0]["state"] = "proposed"
        return json.dumps(candidate)

    saved = await service_module().generate_note_update(
        current, request(), router=router_for(response), model_id="chosen",
    )
    assert store.load("run-a") == saved
    assert saved.entries[0].requirements[0].state == "proposed"


@pytest.mark.parametrize("actor", ["User", "Assistant"])
async def test_generation_confirmation_uses_a_blocks_message_owner(actor):
    from jsonschema import Draft202012Validator, ValidationError

    current = state()
    current["messages"][0].update(agent=actor, contentBlocks=[{
        "id": "acceptance", "kind": "answer", "text": "暂停仍需安装验证",
    }])
    entry = creation()
    entry["task_context"]["sources"] = ["source-2"]
    entry["requirements"][0]["sources"] = ["source-2"]
    candidate = organization_candidate(entry)

    async def response(**kwargs):
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        validator = Draft202012Validator(schema)
        if actor == "Assistant":
            with pytest.raises(ValidationError):
                validator.validate(candidate)
            entry["requirements"][0]["state"] = "proposed"
        validator.validate(candidate)
        return json.dumps(candidate)

    saved = await service_module().generate_note_update(
        current, request(), router=router_for(response), model_id="chosen",
    )
    requirement = saved.entries[0].requirements[0]
    assert requirement.sources[0].key.kind == "block"
    assert requirement.state == ("confirmed" if actor == "User" else "proposed")


@pytest.mark.parametrize("damage", [
    "new_superseded", "verified_with_questions", "verified_without_result", "verified_without_evidence",
])
async def test_generation_schema_excludes_combinations_the_saved_record_rejects(damage):
    from jsonschema import Draft202012Validator, ValidationError

    entry = creation()
    entry["task_context"]["sources"] = ["source-1"]
    entry["requirements"][0]["sources"] = ["source-1"]
    candidate = organization_candidate(entry)

    async def response(**kwargs):
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema)
        validator.validate(candidate)
        invalid = deepcopy(candidate)
        if damage == "new_superseded":
            invalid["creates"][0]["requirements"][0].update(
                state="superseded", change_reason={
                    "text": "用户改变要求", "basis": "source", "sources": ["source-3"],
                },
            )
        else:
            report = invalid["evolution"]["creates"][0]["report"]
            report.update(status="verified", result=deepcopy(entry["task_context"]),
                          evidence_refs=[{"entry_id": "item", "evidence_id": "checked"}])
            validator.validate(invalid)  # Structure only; the merge owns evidence validity.
            if damage == "verified_with_questions":
                report["remaining_questions"] = [deepcopy(entry["task_context"])]
            elif damage == "verified_without_result":
                report["result"] = None
            else:
                report["evidence_refs"] = []
        with pytest.raises(ValidationError):
            validator.validate(invalid)

        # A historical identity claim and an explicit saved state change remain
        # legal request shapes; the original merge checks their exact identity.
        requirement = {**entry["requirements"][0], "state": "superseded", "change_reason": {
            "text": "用户改变要求", "basis": "source", "sources": ["source-3"],
        }}
        Draft202012Validator({"$defs": schema["$defs"], "$ref": "#/$defs/NewRequirement"}).validate({
            **requirement, "legacy_index": 0,
        })
        requirement.pop("text")
        Draft202012Validator({"$defs": schema["$defs"], "$ref": "#/$defs/RequirementStateChange"}).validate({
            **requirement, "revises": {"requirement_id": "saved-requirement", "revision": 1},
        })
        return json.dumps(candidate)

    saved = await service_module().generate_note_update(
        state(), request(), router=router_for(response), model_id="chosen",
    )
    assert store.load("run-a") == saved
    assert saved.entries[0].requirements[0].state == "confirmed"
    assert saved.evolution.nodes[0].reports[0].status == "unknown"


async def test_generated_local_requirement_links_use_the_containing_entry():
    from jsonschema import Draft202012Validator

    current = state()
    current["messages"][0]["text"] = "简报验收需能追溯出处。"
    current["messages"][2]["text"] = "验收再增加两页篇幅要求，保留出处可追溯的要求。"
    candidate = {"updates": [], "creates": [{"key": "brief", "title": "简报", "task_context": {
        "text": "简报验收", "sources": ["source-1"], "basis": "source",
    }, "requirements": [
        {"key": "source-check", "text": "简报出处可追溯", "sources": ["source-1"],
         "basis": "source", "state": "confirmed", "purpose": "acceptance"},
        {"key": "two-pages", "text": "简报两页且出处可追溯", "sources": ["source-3"],
         "basis": "source", "state": "confirmed", "purpose": "acceptance",
         "replaces": {"requirement_id": "source-check"},
         "change_reason": {"text": "用户调整篇幅", "sources": ["source-3"], "basis": "inference"}},
    ], "reviews": [{"text": "两页简报仍需核对", "sources": ["source-3"], "basis": "inference",
                    "state": "open", "evidence_ids": [], "remaining_questions": [], "next_steps": [],
                    "requirement_ref": {"requirement_id": "two-pages"}}]}]}

    overview = {"text": "简报按两页且出处可追溯验收", "sources": ["source-3"], "basis": "source"}
    candidate["evolution"] = {"overview": overview, "creates": [{
        "key": "brief-goal", "kind": "goal", "title": "简报验收", "origin_node_id": None,
        "report": evolution_report(summary=overview, instruction=overview, remaining_questions=[]),
    }]}

    async def response(**kwargs):
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        Draft202012Validator(schema).validate(candidate)
        return json.dumps(candidate)

    result = await service_module().generate_note_update(
        current, request(), router=router_for(response), model_id="chosen",
    )
    entry = result.entries[0]
    original, changed = entry.requirements
    assert changed.replaces.model_dump() == {"entry_id": entry.id, "requirement_id": original.id, "revision": 1}
    assert entry.reviews[0].requirement_ref.model_dump() == {
        "entry_id": entry.id, "requirement_id": changed.id, "revision": 1,
    }
    assert store.load("run-a") == result


@pytest.mark.parametrize("saved", [False, True])
async def test_full_organization_requests_the_missing_overview_and_mainline(saved):
    from jsonschema import Draft202012Validator

    original = merge() if saved else None
    if original:
        store.save(original, None, 0)
    candidate = evolution_candidate()
    candidate["evolution"].pop("mainline")
    candidate["evolution"]["overview"]["sources"] = ["source-1"]
    for node in candidate["evolution"]["creates"]:
        for field in ("summary", "instruction"):
            node["report"][field]["sources"] = ["source-1"]
        node["report"]["remaining_questions"][0]["sources"] = ["source-1"]

    async def response(**kwargs):
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        validator = Draft202012Validator(schema)
        validator.validate(candidate)
        assert not validator.is_valid({"updates": [], "creates": []}), "full organization must ask for a readable story"
        for missing in ("overview", "creates"):
            incomplete = deepcopy(candidate)
            incomplete["evolution"].pop(missing)
            assert not validator.is_valid(incomplete)
        return json.dumps(candidate)

    result = await service_module().generate_note_update(
        state(), request(original), router=router_for(response), model_id="chosen",
    )
    assert result.evolution.summaries[-1].statement.text == "暂停仍需安装验证"
    assert len(result.evolution.mainline) == 2
    if original:
        assert result.entries == original.entries


@pytest.mark.parametrize("saved", [False, True])
@pytest.mark.parametrize("missing", ["story", "overview", "nodes"])
async def test_first_full_organization_rejects_unreadable_success_without_saving(saved, missing):
    original = merge() if saved else None
    if original:
        store.save(original, None, 0)
    path = store.record_path("run-a")
    before = path.read_bytes() if path.exists() else None
    candidate = evolution_candidate()
    if missing == "story":
        candidate.pop("evolution")
    elif missing == "overview":
        candidate["evolution"].pop("overview")
    else:
        candidate["evolution"]["creates"] = []
        candidate["evolution"].pop("mainline", None)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(candidate)

    with pytest.raises(TaskNoteError) as failure:
        await service_module().generate_note_update(
            state(), request(original), router=router_for(response), model_id="chosen",
        )
    assert failure.value.detail["code"] == "INVALID_SUMMARY"
    assert len(calls) == 1
    assert (path.read_bytes() if path.exists() else None) == before
    assert store.load("run-a") == original


@pytest.mark.parametrize("mode", ["local", "selected", "existing_story", "check"])
async def test_no_change_still_valid_outside_first_full_organization(mode):
    original = merge(candidate=evolution_candidate()) if mode == "existing_story" else merge()
    store.save(original, None, 0)
    options = {}
    candidate = {"updates": [], "creates": []}
    if mode == "local":
        options["range"] = {"first_message_id": "m1", "last_message_id": "m1"}
    elif mode == "selected":
        options["entry_ids"] = [original.entries[0].id]
    elif mode == "check":
        options["purpose"] = "check"
        candidate = {"check": {"findings": [], "unknowns": []}}

    async def response(**kwargs):
        return json.dumps(candidate)

    result = await service_module().generate_note_update(
        state(), request(original, **options), router=router_for(response), model_id="chosen",
    )
    assert result.entries == original.entries
    assert result.evolution == original.evolution
    assert store.load("run-a") == result


@pytest.mark.parametrize("fresh_overview", [False, True])
async def test_full_update_cannot_save_new_progress_beside_an_old_overview(fresh_overview):
    """DeepSeek's retained turn-13 shape: report updated, turn-9 overview omitted."""
    from jsonschema import Draft202012Validator

    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    before = store.record_path("run-a").read_bytes()
    newest = statement("助手报告已修复；随后用户报告又失效", "m3")
    newest["sources"][0]["excerpt"] = "暂停又失效了"
    candidate = {"updates": [], "creates": [], "evolution": {"updates": [{
        "node_id": original.evolution.nodes[1].id,
        "report": evolution_report(summary=newest),
    }]}}
    if fresh_overview:
        candidate["evolution"]["overview"] = newest
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        proposed = deepcopy(candidate)
        for report in proposed["evolution"]["updates"]:
            for field in ("summary", "instruction"):
                report["report"][field]["sources"] = ["source-3"]
            report["report"]["remaining_questions"][0]["sources"] = ["source-1"]
        if fresh_overview:
            proposed["evolution"]["overview"]["sources"] = ["source-3"]
        assert Draft202012Validator(schema).is_valid(proposed) == fresh_overview
        return json.dumps(candidate)

    call = service_module().generate_note_update(
        state(), request(original), router=router_for(response), model_id="chosen",
    )
    if fresh_overview:
        result = await call
        assert result.evolution.summaries[:-1] == original.evolution.summaries
        assert result.evolution.summaries[-1].created_revision == result.revision
        assert result.evolution.summaries[-1].statement.text == newest["text"]
        assert store.load("run-a") == result
    else:
        with pytest.raises(TaskNoteError, match="概述"):
            await call
        assert store.record_path("run-a").read_bytes() == before
    assert len(calls) == 1


@pytest.mark.parametrize("damage", ["rewritten_text", "foreign_entry", "empty_entry", "stale_revision", "assistant_confirmation", "mixed_confirmation"])
async def test_generated_requirement_shorthand_cannot_repair_invalid_changes(damage):
    entry = creation()
    entry["requirements"][0]["state"] = "proposed"
    original = merge(candidate={"updates": [], "creates": [entry]})
    store.save(original, None, 0)
    before = store.record_path("run-a").read_bytes()
    old = original.entries[0].requirements[0]
    change = {"revises": {"requirement_id": old.id, "revision": old.revision},
              "state": "confirmed", "basis": "source", "sources": ["source-3"]}
    if damage == "rewritten_text":
        change["text"] = "修改了原约定的正文"
    elif damage in {"foreign_entry", "empty_entry"}:
        change["revises"]["entry_id"] = "another-entry" if damage == "foreign_entry" else ""
    elif damage == "stale_revision":
        change["revises"]["revision"] = 99
    elif damage == "assistant_confirmation":
        change["sources"] = ["source-2"]
    else:
        change["sources"] = ["source-2", "source-3"]

    async def response(**kwargs):
        return json.dumps({"creates": [], "updates": [{"entry_id": original.entries[0].id, "requirements": [change]}]})

    with pytest.raises(TaskNoteError):
        await service_module().generate_note_update(state(), request(original), router=router_for(response), model_id="chosen")
    assert store.record_path("run-a").read_bytes() == before


async def test_check_requests_only_findings_without_record_append_capabilities():
    from jsonschema import Draft202012Validator

    original = merge()
    store.save(original, None, 0)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(check_candidate())

    await service_module().generate_note_update(state(), request(original, purpose="check"),
                                               router=router_for(response), model_id="chosen")
    system = calls[0]["messages"][0]["content"]
    assert system.startswith("本次用途是检查")
    assert "检查对话任务的执行" in system
    assert "旧快照尚未更新本身不是任务偏离" in system
    assert "内部身份与修订只放在引用字段" in system
    assert "review.correction" not in system, "no correction material was admitted"
    schema = json.loads(system.split("输出 schema：\n", 1)[1])
    assert list(schema["properties"]) == ["check"]
    assert schema["required"] == ["check"]
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema)
    validator.validate(check_generation_candidate())
    assert "title" not in schema, "schema display names are not generation instructions"
    for field, value in {"updates": [], "creates": [], "evolution": None}.items():
        assert not validator.is_valid({**check_generation_candidate(), field: value})
    assert not {"EntryCreate", "EntryUpdate", "EvolutionCandidate", "ReviewAddition"} & schema["$defs"].keys()


async def test_check_generation_places_sourced_comparison_before_verdict_without_new_fields():
    from src.task_notes_merge import NoteCheckCandidate

    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(check_generation_candidate())

    result = await service_module().generate_note_update(
        state(), request(purpose="check"), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1
    schema = json.loads(calls[0]["messages"][0]["content"].split("输出 schema：\n", 1)[1])
    fields = schema["$defs"]["CheckFindingAddition"]["properties"]
    assert list(fields)[:5] == ["agreement", "change", "impact", "conclusion", "next_step"]
    original = NoteCheckCandidate.model_json_schema()["$defs"]
    assert fields.keys() == original["CheckFindingAddition"]["properties"].keys()
    assert fields["conclusion"]["type"] == "object"
    assert set(fields["conclusion"]["required"]) >= {"sources", "basis", "text"}
    for name in ("CheckStatement", "CheckInference", "CheckNextStep"):
        assert list(schema["$defs"][name]["properties"])[:3] == ["sources", "basis", "text"]
        assert schema["$defs"][name]["required"] == original[name]["required"]
    assert not result.entries and result.evolution is None
    assert result.checks[-1].findings[0].agreement.sources[0].excerpt == state()["messages"][0]["text"]


async def test_check_plain_verdict_is_not_given_invented_sources_or_retried():
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    before = store.record_path("run-a").read_bytes()
    candidate = check_generation_candidate()
    candidate["check"]["findings"][0]["conclusion"] = "文字初稿已交付，但来源仍需核对。"
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(candidate)

    with pytest.raises(TaskNoteError, match="第 1 条检查结论"):
        await service_module().generate_note_update(
            state(), request(original, purpose="check"), router=router_for(response), model_id="chosen",
        )
    assert store.record_path("run-a").read_bytes() == before
    assert len(calls) == 1


@pytest.mark.parametrize("purpose", ["organize", "check"])
@pytest.mark.parametrize("saved", ["scoped", "unknown_scope", "none"])
async def test_generation_distinguishes_saved_record_scope_from_current_sources(purpose, saved):
    service = service_module()
    original = None
    if saved != "none":
        old_source = {**state(), "messages": state()["messages"][:1]}
        captured = capture_note_sources(old_source)
        captured.source_range.captured_at = "2026-09-01T08:00:00+00:00"
        original = service.merge_note_update(
            None, {"updates": [], "creates": [creation()]}, captured, request(),
        )
        if saved == "unknown_scope":
            original.source_range = None
        store.save(original, None, 0)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(check_candidate() if purpose == "check" else evolution_candidate())

    result = await service.generate_note_update(
        state(), request(original, purpose=purpose), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1
    sent = json.loads(calls[0]["messages"][1]["content"])
    assert sent["existing_record"] == ({
        "document_id": original.id, "revision": original.revision,
        "source_range": original.source_range.model_dump(mode="json", exclude={"input_selection", "compactions"})
        if original.source_range else None,
    } if original else None)
    assert sent["sources"]["source_range"]["last_message_id"] == "m3"
    if saved == "scoped":
        assert sent["existing_record"]["source_range"]["last_message_id"] == "m1"
        assert sent["existing_record"]["source_range"]["captured_at"] != sent["sources"]["source_range"]["captured_at"]
    assert result.entries == (original.entries if original else [])
    assert store.load("run-a") == result


@pytest.mark.parametrize("saved", ["none", "entries", "evolution"])
async def test_first_story_uses_node_order_without_requesting_a_second_mainline(saved):
    from jsonschema import Draft202012Validator

    original = None if saved == "none" else merge(
        candidate=evolution_candidate() if saved == "evolution" else None,
    )
    if original:
        store.save(original, None, 0)
    candidate = evolution_candidate()
    candidate["evolution"].pop("mainline")
    candidate["evolution"]["overview"]["sources"] = ["source-1"]
    for node in candidate["evolution"]["creates"]:
        node["report"]["summary"]["sources"] = ["source-1"]
        node["report"]["instruction"]["sources"] = ["source-1"]
        node["report"]["remaining_questions"][0]["sources"] = ["source-1"]
    goal, stage, branch = candidate["evolution"]["creates"]
    branch["origin_node_id"] = "goal"
    candidate["evolution"]["creates"] = [goal, branch, stage]
    if saved == "evolution":
        candidate["evolution"] = {"mainline": original.evolution.mainline}
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        system = kwargs["messages"][0]["content"]
        schema = json.loads(system.split("输出 schema：\n", 1)[1])
        validator = Draft202012Validator(schema)
        validator.validate(candidate)
        explicit_mainline = deepcopy(candidate)
        explicit_mainline["evolution"]["mainline"] = ["goal", "implementation"]
        assert validator.is_valid(explicit_mainline) == (saved == "evolution"), (
            "only an existing story needs a separate mainline in the generation contract"
        )
        return json.dumps(candidate)

    result = await service_module().generate_note_update(
        state(), request(original), router=router_for(response), model_id="chosen",
    )
    if saved == "evolution":
        assert result.evolution == original.evolution
    else:
        nodes = {node.title: node for node in result.evolution.nodes}
        assert result.evolution.mainline == [nodes["稳定暂停能力"].id, nodes["核查实现"].id]
        assert nodes["暂停复现后的修复"].origin_node_id == nodes["稳定暂停能力"].id
        assert nodes["暂停复现后的修复"].reports[-1].status == "blocked"
    assert result.entries == (original.entries if original else [])
    assert store.load("run-a") == result
    assert len(calls) == 1


@pytest.mark.parametrize("spans_event", [False, True])
@pytest.mark.parametrize("model_marker", [False, True])
def test_new_compaction_uses_the_retained_stage_boundary(spans_event, model_marker):
    current = state()
    current["messages"].insert(2, {"id": "digest", "agent": "System",
        "metadata": {"origin": {"kind": "compaction_summary", "historyRetained": True}}})
    captured = capture_note_sources(current)
    event = next(s for s in captured.sources if getattr(s.key, "message_id", None) == "digest")
    story = evolution_candidate()
    graph = story["evolution"]
    instruction = statement("暂停又失效了", "m3")
    if spans_event:
        instruction["sources"].extend(statement()["sources"])
    graph["creates"][1]["report"]["instruction"] = instruction
    graph["creates"].append({"key": "digest", "kind": "compaction", "origin_node_id": None,
                             "title": "压缩", "report": evolution_report(summary=statement(event.text, "digest"))})
    graph["mainline"].append("digest")
    if not model_marker:
        graph["creates"].pop()
        graph["mainline"].pop()
    merged = service_module().merge_note_update(None, story, captured, request())
    placed = service_module().place_captured_compactions(merged, captured)
    assert service_module().place_captured_compactions(placed, captured) == placed
    result = placed.evolution
    kinds = {n.id: n.kind for n in result.nodes}
    assert [kinds[key] for key in result.mainline] == (
        (["goal", "stage", "compaction"] if model_marker else ["goal", "stage"]) if spans_event
        else ["goal", "compaction", "stage"])


async def test_check_keeps_compaction_positions_at_model_save_and_replay_boundaries():
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    source = state()
    source["messages"].insert(1, {"id": "first-compaction", "agent": "System",
        "text": "hidden generated digest", "metadata": {"origin": {"kind": "compaction_summary", "historyRetained": True}}})
    source["messages"].append({"id": "second-compaction", "agent": "System",
        "turnId": "actual-turn", "time": "2026-10-03T01:00:00Z",
        "metadata": {"origin": {"kind": "compaction_summary", "historyRetained": True}}})
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(check_candidate())

    service = service_module()
    body = request(original, purpose="check")
    result = await service.generate_note_update(source, body, router=router_for(response), model_id="chosen")
    sent = json.loads(calls[0]["messages"][1]["content"])
    events = sent["sources"]["source_range"]["compactions"]
    assert [event["key"]["message_id"] for event in events] == ["first-compaction", "second-compaction"]
    assert "不是全任务累计次数" in calls[0]["messages"][0]["content"]
    assert "hidden generated digest" not in str(calls)
    assert result.checks[-1].source_range.model_dump(mode="json")["compactions"] == events
    assert store.load("run-a") == result
    source["messages"].clear()
    assert await service.generate_note_update(source, body, router=router_for(response), model_id="chosen") == result
    assert len(calls) == 1
    local_source = state()
    following = await service.generate_note_update(local_source, request(result, "next-check", purpose="check"), router=router_for(response), model_id="chosen")
    assert following.checks[0] == result.checks[0]
    assert not following.checks[-1].source_range.compactions
    assert "compactions" not in json.loads(calls[-1]["messages"][1]["content"])["sources"]["source_range"]


async def test_check_output_schema_requires_sources_without_tightening_saved_manual_records():
    from jsonschema import Draft202012Validator
    from pydantic import ValidationError
    from src.task_notes import TaskNoteSourceRef, TaskNoteStatement
    from src.task_notes_merge import NoteCheckCandidate

    original = merge()
    store.save(original, None, 0)
    observed, _, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="manual-note", document_id=original.id, expected_revision=original.revision,
        text="这是我的观察", sources=[], related_entry_ids=[],
    ))
    calls = []
    valid = check_candidate()
    valid["check"]["unknowns"] = [statement()]
    generated = check_generation_candidate()
    generated["check"]["unknowns"] = [statement(sources=["source-1"])]
    merged = merge(observed, valid, purpose="check")
    assert type(merged).model_validate(merged.model_dump()) == merged

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(valid)

    checked = await service_module().generate_note_update(
        state(), request(observed, purpose="check"), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1 and checked.entries == observed.entries
    assert store.load("run-a") == checked
    schema = json.loads(calls[0]["messages"][0]["content"].split("输出 schema：\n", 1)[1])
    validator = Draft202012Validator(schema)
    validator.check_schema(schema)
    validator.validate(generated)
    assert validator.is_valid({"check": {"findings": [], "unknowns": []}})

    for field in ("conclusion", "agreement", "change", "impact", "next_step", "unknown"):
        for damage in ({"sources": []}, {"basis": "manual"}, {"text": ""}, {"text": " \n\t"}):
            invalid = deepcopy(valid)
            target = (invalid["check"]["unknowns"][0] if field == "unknown"
                      else invalid["check"]["findings"][0][field])
            target.update(damage)
            with pytest.raises(ValidationError):
                NoteCheckCandidate.model_validate(invalid)
            invalid_generated = deepcopy(generated)
            generated_target = (invalid_generated["check"]["unknowns"][0] if field == "unknown"
                                else invalid_generated["check"]["findings"][0][field])
            generated_target.update(damage)
            assert not validator.is_valid(invalid_generated), (field, damage)

        for excerpt in ("", " \n\t"):
            invalid = deepcopy(valid)
            target = (invalid["check"]["unknowns"][0] if field == "unknown"
                      else invalid["check"]["findings"][0][field])
            target["sources"][0]["excerpt"] = excerpt
            with pytest.raises(ValidationError):
                NoteCheckCandidate.model_validate(invalid)

    # A conclusion/impact is an interpretation even when its excerpt is exact.
    # The generated schema must not offer a value the saved-check parser rejects.
    for field in ("conclusion", "impact"):
        invalid = deepcopy(valid)
        invalid["check"]["findings"][0][field]["basis"] = "source"
        with pytest.raises(ValidationError):
            NoteCheckCandidate.model_validate(invalid)
        invalid_generated = deepcopy(generated)
        invalid_generated["check"]["findings"][0][field]["basis"] = "source"
        assert not validator.is_valid(invalid_generated), field

    sourced = deepcopy(valid)
    for field in ("agreement", "change"):
        sourced["check"]["findings"][0][field]["basis"] = "source"
    NoteCheckCandidate.model_validate(sourced)
    for field in ("agreement", "change"):
        generated["check"]["findings"][0][field]["basis"] = "source"
    validator.validate(generated)

    # Saved/manual statements and append/preserve paths are not generation-only.
    manual = {"text": "这是我的观察", "basis": "manual", "sources": []}
    assert TaskNoteStatement.model_validate(manual).model_dump() == manual
    Draft202012Validator(TaskNoteStatement.model_json_schema()).validate(manual)
    navigation_ref = {**statement()["sources"][0], "excerpt": ""}
    assert TaskNoteSourceRef.model_validate(navigation_ref).model_dump() == navigation_ref
    Draft202012Validator(TaskNoteSourceRef.model_json_schema()).validate(navigation_ref)


@pytest.mark.parametrize("alteration", ["missing_check", "foreign_source", "fabricated_excerpt", "missing_target", "future_target", "fact_judgment", "health_score", "singular_attempt", "empty_sources", "manual_basis", "unknown_without_sources"])
async def test_invalid_check_never_publishes_or_retries(alteration):
    original = merge(candidate={**evolution_candidate(), "creates": [creation()]})
    store.save(original, None, 0)
    target = {"node_id": original.evolution.nodes[1].id, "report_revision": 1}
    candidate = check_candidate(target)
    if alteration == "missing_check":
        candidate.pop("check")
    elif alteration == "foreign_source":
        candidate["check"]["findings"][0]["change"]["sources"][0]["key"]["run_id"] = "other"
    elif alteration == "fabricated_excerpt":
        candidate["check"]["findings"][0]["change"]["sources"][0]["excerpt"] = "安装已通过"
    elif alteration == "missing_target":
        candidate["check"]["findings"][0]["target"]["node_id"] = "not-a-node"
    elif alteration == "future_target":
        candidate["check"]["findings"][0]["target"]["report_revision"] = 2
    elif alteration == "fact_judgment":
        candidate["check"]["findings"][0]["conclusion"]["basis"] = "source"
    elif alteration == "singular_attempt":
        candidate["updates"] = [{"entry_id": original.entries[0].id, "attempt": None, "attempts": []}]
    elif alteration == "empty_sources":
        candidate["check"]["findings"][0]["next_step"]["sources"] = []
    elif alteration == "manual_basis":
        candidate["check"]["findings"][0]["agreement"]["basis"] = "manual"
    elif alteration == "unknown_without_sources":
        candidate["check"]["unknowns"] = [statement(sources=[])]
    else:
        candidate["check"]["health_score"] = 100
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(candidate)

    before = store.record_path("run-a").read_bytes()
    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(state(), request(original, purpose="check"), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "INVALID_SUMMARY"
    assert len(calls) == 1 and store.record_path("run-a").read_bytes() == before


async def test_check_does_not_clear_earlier_findings_on_cancel_or_ordinary_update():
    async def response(**kwargs):
        return json.dumps(check_candidate())

    service = service_module()
    original = await service.generate_note_update(state(), request(purpose="check"), router=router_for(response), model_id="chosen")
    started = asyncio.Event()
    released = asyncio.Event()

    async def pending(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            released.set()

    body = request(original, "check-2", purpose="check", model_id="chosen")
    task = service.start_note_update(state(), body, router_factory=lambda: router_for(pending), check_current=lambda: None)
    await asyncio.wait_for(started.wait(), 1)
    assert service.note_operation("run-a").purpose == "check"
    service.cancel_note_update("run-a", body.request_id)
    with pytest.raises(asyncio.CancelledError):
        await task
    assert released.is_set() and store.load("run-a") == original

    async def ordinary(**kwargs):
        assert "previous_check" not in json.loads(kwargs["messages"][1]["content"])
        return json.dumps(evolution_candidate())

    updated = await service.generate_note_update(state(), request(original, "organize-2"), router=router_for(ordinary), model_id="chosen")
    assert updated.checks == original.checks


async def test_local_check_does_not_replay_previous_global_findings_or_read_outside_range():
    async def response(**kwargs):
        return json.dumps(check_candidate())

    service = service_module()
    original = await service.generate_note_update(state(), request(purpose="check"), router=router_for(response), model_id="chosen")
    local = {"first_message_id": "m3", "last_message_id": "m3"}

    async def local_response(**kwargs):
        body = json.loads(kwargs["messages"][1]["content"])
        assert body["previous_check"] is None
        assert [item["key"]["message_id"] for item in body["sources"]["sources"]
                if item["key"]["kind"] == "message"] == ["m3"]
        finding = check_finding()
        for field in ("conclusion", "agreement", "change", "impact", "next_step"):
            finding[field]["sources"] = statement("暂停又失效了", "m3")["sources"]
        return json.dumps({"check": {"findings": [finding], "unknowns": []}})

    updated = await service.generate_note_update(state(), request(original, "local-check", purpose="check", range=local),
                                                router=router_for(local_response), model_id="chosen")
    assert updated.checks[:-1] == original.checks
    assert updated.checks[-1].range.model_dump() == local
    assert updated.checks[-1].source_range.first_message_id == updated.checks[-1].source_range.last_message_id == "m3"


async def test_next_check_keeps_explanation_referenced_by_previous_finding():
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    target = {"node_id": original.evolution.nodes[1].id, "report_revision": 1}

    async def response(**kwargs):
        return json.dumps(check_candidate(target))

    service = service_module()
    checked = await service.generate_note_update(state(), request(original, purpose="check"), router=router_for(response), model_id="chosen")
    updated = merge(checked, {"updates": [], "creates": [], "evolution": {"updates": [{
        "node_id": target["node_id"], "report": evolution_report(summary=statement("暂停又失效了", "m3")),
    }]}})
    store.save(updated, checked.id, checked.revision)

    async def recheck(**kwargs):
        body = json.loads(kwargs["messages"][1]["content"])
        assert body["previous_check"]["request_id"] == checked.checks[-1].request_id
        node = next(node for node in body["existing_evolution"]["nodes"] if node["id"] == target["node_id"])
        assert [report["created_revision"] for report in node["reports"]] == [1, 3]
        return json.dumps(check_candidate(target))

    result = await service.generate_note_update(state(), request(updated, "recheck", purpose="check"),
                                               router=router_for(recheck), model_id="chosen")
    assert result.checks[:-1] == checked.checks


@pytest.mark.parametrize("local_scope", ["range", "entries", "focus"])
async def test_global_recheck_continues_last_global_check_after_local_check(local_scope):
    candidate = evolution_candidate()
    candidate["creates"] = [creation()]
    original = merge(candidate=candidate)
    store.save(original, None, 0)
    target = {"node_id": original.evolution.nodes[1].id, "report_revision": 1}
    calls = []

    async def response(**kwargs):
        calls.append(json.loads(kwargs["messages"][1]["content"]))
        reply = check_candidate(target)
        reply["check"]["unknowns"] = [statement("暂停又失效了", "m3")]
        return json.dumps(reply)

    service = service_module()
    checked = await service.generate_note_update(state(), request(original, "global", purpose="check"),
                                                router=router_for(response), model_id="chosen")
    scope = {
        "range": {"range": {"first_message_id": "m3", "last_message_id": "m3"}},
        "entries": {"entry_ids": [original.entries[0].id]},
        "focus": {"focus": {"node_id": original.evolution.nodes[2].id, "report_revision": 1}},
    }[local_scope]

    async def local_response(**kwargs):
        calls.append(json.loads(kwargs["messages"][1]["content"]))
        assert calls[-1]["previous_check"] is None
        return json.dumps({"check": {"findings": [], "unknowns": []}})

    local = await service.generate_note_update(state(), request(checked, "local", purpose="check", **scope),
                                              router=router_for(local_response), model_id="chosen")
    updated = merge(local, {"updates": [], "creates": [], "evolution": {"updates": [{
        "node_id": target["node_id"], "report": evolution_report(summary=statement("暂停又失效了", "m3")),
    }]}})
    store.save(updated, local.id, local.revision)

    async def recheck(**kwargs):
        calls.append(json.loads(kwargs["messages"][1]["content"]))
        body = calls[-1]
        prior = body["previous_check"]
        assert prior is not None, "a local check must not break whole-task continuity"
        assert prior["request_id"] == "global"
        assert prior["unknowns"][0]["text"] == "暂停又失效了"
        assert "input_selection" not in prior["source_range"]
        node = next(node for node in body["existing_evolution"]["nodes"] if node["id"] == target["node_id"])
        assert [report["created_revision"] for report in node["reports"]] == [1, updated.revision]
        assert {item["key"]["message_id"] for item in body["sources"]["sources"]
                if item["key"]["kind"] == "message"} == {"m1", "m2", "m3"}
        return json.dumps(check_candidate(target))

    result = await service.generate_note_update(state(), request(updated, "recheck", purpose="check"),
                                               router=router_for(recheck), model_id="chosen")
    assert len(calls) == 3
    assert result.checks[:-1] == local.checks and store.load("run-a") == result


@pytest.mark.parametrize("empty_prior", [False, True])
async def test_focused_recheck_continues_same_stage_after_checking_another_stage(empty_prior):
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    target = {"node_id": original.evolution.nodes[1].id, "report_revision": 1}
    other = {"node_id": original.evolution.nodes[2].id, "report_revision": 1}
    service = service_module()

    async def response(**kwargs):
        return json.dumps(check_candidate(json.loads(kwargs["messages"][1]["content"])["focus"]))

    first = await service.generate_note_update(state(), request(original, "stage-a", purpose="check", focus=target),
                                              router=router_for(response), model_id="chosen")
    if empty_prior:
        async def empty_response(**kwargs):
            return json.dumps({"check": {"findings": [], "unknowns": []}})

        first = await service.generate_note_update(state(), request(first, "stage-a-newer", purpose="check", focus=target),
                                                  router=router_for(empty_response), model_id="chosen")
    second = await service.generate_note_update(state(), request(first, "stage-b", purpose="check", focus=other),
                                               router=router_for(response), model_id="chosen")

    async def recheck(**kwargs):
        prior = json.loads(kwargs["messages"][1]["content"])["previous_check"]
        assert prior is not None
        assert prior["request_id"] == ("stage-a-newer" if empty_prior else "stage-a")
        assert len(prior["findings"]) == (0 if empty_prior else 1)
        return json.dumps(check_candidate(target))

    result = await service.generate_note_update(state(), request(second, "stage-a-again", purpose="check", focus=target),
                                               router=router_for(recheck), model_id="chosen")
    assert result.checks[:-1] == second.checks


@pytest.mark.parametrize("newer_scope", ["global", "revised-stage"])
async def test_focused_recheck_does_not_revive_findings_superseded_by_newer_check(newer_scope):
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    target = {"node_id": original.evolution.nodes[1].id, "report_revision": 1}
    other = {"node_id": original.evolution.nodes[2].id, "report_revision": 1}
    service = service_module()

    async def response(**kwargs):
        return json.dumps(check_candidate(target))

    first = await service.generate_note_update(state(), request(original, "stage-a", purpose="check", focus=target),
                                              router=router_for(response), model_id="chosen")
    current = first
    scope = {}
    if newer_scope == "revised-stage":
        current = merge(first, {"updates": [], "creates": [], "evolution": {"updates": [{
            "node_id": target["node_id"], "report": evolution_report(summary=statement("暂停又失效了", "m3")),
        }]}})
        store.save(current, first.id, first.revision)
        scope = {"focus": {**target, "report_revision": current.revision}}

    async def empty_response(**kwargs):
        return json.dumps({"check": {"findings": [], "unknowns": []}})

    newer = await service.generate_note_update(state(), request(current, "newer", purpose="check", **scope),
                                              router=router_for(empty_response), model_id="chosen")
    unrelated = await service.generate_note_update(state(), request(newer, "stage-b", purpose="check", focus=other),
                                                  router=router_for(empty_response), model_id="chosen")

    async def recheck(**kwargs):
        assert json.loads(kwargs["messages"][1]["content"])["previous_check"] is None
        return json.dumps(check_candidate(target))

    result = await service.generate_note_update(state(), request(unrelated, "stage-a-again", purpose="check", focus=target),
                                               router=router_for(recheck), model_id="chosen")
    assert result.checks[:-1] == unrelated.checks


@pytest.mark.parametrize("field", ["updates", "creates", "evolution"])
async def test_check_rejects_record_changes_without_silently_discarding_them(field):
    original = merge(candidate={**evolution_candidate(), "creates": [creation()]})
    store.save(original, None, 0)
    before = store.record_path("run-a").read_bytes()
    changes = {
        "updates": [{"entry_id": original.entries[0].id, "requirements": [{
            **statement("暂停又失效了", "m3"), "state": "proposed",
        }]}],
        "creates": [creation()],
        "evolution": {"overview": statement("暂停又失效了", "m3")},
    }
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({**check_candidate(), field: changes[field]})

    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(
            state(), request(original, purpose="check"), router=router_for(response), model_id="chosen",
        )
    assert error.value.detail["code"] == "INVALID_SUMMARY"
    assert len(calls) == 1 and store.record_path("run-a").read_bytes() == before


async def test_check_without_records_is_readable_and_recovers_original_receipt():
    async def response(**kwargs):
        return json.dumps(check_candidate())

    service = service_module()
    body = request(purpose="check", model_id="chosen")
    document = await service.generate_note_update(state(), body, router=router_for(response), model_id="chosen")
    assert not document.entries and document.evolution is None
    assert document.checks[0].created_revision == document.revision == 1
    payload = store.snapshot_for_recovery("run-a")
    store.clear_active("run-a")
    store.restore_recovery("run-a", payload)
    assert store.load("run-a") == document and store.update_result("run-a", body) == document
    assert "checks" not in merge().model_dump(mode="json")
    assert "purpose" not in request().model_dump(mode="json")
    assert "focus" not in request().model_dump(mode="json")


@pytest.mark.parametrize("targeted", [True, False])
async def test_check_focus_validates_before_model_and_selected_entries_receive_only_focused_explanation(targeted):
    candidate = evolution_candidate()
    candidate["creates"] = [creation()]
    original = merge(candidate=candidate)
    store.save(original, None, 0)
    target = {"node_id": original.evolution.nodes[1].id, "report_revision": 1}
    calls = []

    async def response(**kwargs):
        body = json.loads(kwargs["messages"][1]["content"])
        calls.append(body)
        assert body["selected_entries_only"] and body["existing_evolution"] is None
        assert body["focused_explanation"]["title"] == original.evolution.nodes[1].title
        assert body["focused_explanation"]["report"]["created_revision"] == 1
        return json.dumps(check_candidate(target if targeted else None))

    service = service_module()
    with pytest.raises(TaskNoteError) as error:
        await service.generate_note_update(state(), request(original, purpose="check", focus={**target, "node_id": "missing"}),
                                           router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "INVALID_INPUT" and not calls
    result = await service.generate_note_update(state(), request(original, purpose="check", focus=target,
        entry_ids=[original.entries[0].id]), router=router_for(response), model_id="chosen")
    assert len(calls) == 1 and result.evolution == original.evolution
    assert result.checks[-1].entry_ids == [original.entries[0].id]
    assert result.checks[-1].focus.model_dump() == target
    finding_target = result.checks[-1].findings[0].target
    assert (finding_target.model_dump() if finding_target else None) == (target if targeted else None)
    assert store.load("run-a") == result


def test_evolution_assigns_identity_and_keeps_branch_return_separate_from_verification():
    candidate = evolution_candidate()
    candidate["evolution"]["creates"][2]["report"]["return_to_node_id"] = "implementation"
    before = deepcopy(candidate)
    document = merge(candidate=candidate)
    evolution = document.evolution
    goal, stage, branch = evolution.nodes
    assert evolution.mainline == [goal.id, stage.id]
    assert goal.id != "goal" and branch.id != "repair"
    assert branch.origin_node_id == stage.id
    assert branch.reports[-1].return_to_node_id == stage.id
    assert branch.reports[-1].status == "blocked"
    assert evolution.summaries[0].source_range == document.source_range
    assert candidate == before


def test_evolution_updates_append_history_and_observations_do_not_drop_it():
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    observed, _, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="observation", document_id=original.id, expected_revision=1,
        text="返回主线不代表修复已核验", sources=[], related_entry_ids=[],
    ))
    assert observed.evolution == original.evolution
    branch = original.evolution.nodes[-1]
    candidate = {"updates": [], "creates": [], "evolution": {
        "updates": [{"node_id": branch.id, "report": evolution_report(
            status="running", summary=statement("暂停又失效了", "m3"),
        )}],
    }}
    result = merge(observed, candidate)
    assert result.entries == observed.entries
    assert result.evolution.nodes[:2] == original.evolution.nodes[:2]
    assert result.evolution.nodes[-1].reports[0] == branch.reports[0]
    assert result.evolution.nodes[-1].reports[-1].created_revision == 3
    assert merge(result, candidate).evolution == result.evolution, "unchanged replay must not grow history"
    assert merge(result, {"updates": [], "creates": []}).evolution == result.evolution


def test_user_correction_stays_on_branch_and_later_response_preserves_history():
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    branch = original.evolution.nodes[-1]
    correction = TaskNoteObservationRequest.model_validate({
        "request_id": "correct-branch", "document_id": original.id, "expected_revision": 1,
        "text": "这是我追加的要求，不是助手自行扩展", "sources": [], "related_entry_ids": [],
        "evolution_target": {"node_id": branch.id, "report_revision": 1},
    })
    observed, entry_id, created = store.append_observation("run-a", correction)
    assert created and observed.entries[-1].evolution_target.node_id == branch.id
    assert observed.evolution == original.evolution
    assert store.append_observation("run-a", correction)[1:] == (entry_id, False)
    response = {"entry_id": entry_id, "response": {
        "text": "按用户追加要求理解这条支线；安装验证仍缺", "basis": "inference",
        "sources": [{"key": {"kind": "entry", "run_id": "run-a", "document_id": original.id,
                               "entry_id": entry_id}, "excerpt": correction.text}],
    }}
    candidate = {"updates": [], "creates": [], "evolution": {"updates": [{
        "node_id": branch.id, "report": evolution_report(observation_responses=[response]),
    }]}}
    updated = service_module().merge_note_update(
        observed, candidate, capture_note_sources(state(), document=observed), request(observed),
    )
    assert updated.entries == observed.entries
    assert updated.evolution.nodes[-1].reports[0] == branch.reports[0]
    assert updated.evolution.nodes[-1].reports[-1].observation_responses[0].entry_id == entry_id
    assert updated.evolution.nodes[-1].reports[-1].status == "awaiting"
    silent = {"updates": [], "creates": [], "evolution": {"updates": [{
        "node_id": branch.id, "report": evolution_report(summary=statement("暂停又失效了", "m3")),
    }]}}
    with pytest.raises(TaskNoteError, match="回应"):
        merge(observed, silent)
    # Ignoring an unrelated node is allowed; a second correction is not answered by the first.
    assert merge(observed, {"updates": [], "creates": []}).evolution == observed.evolution
    store.save(updated, original.id, observed.revision)
    revised, _, _ = store.append_observation("run-a", correction.model_copy(update={
        "request_id": "correct-again", "expected_revision": updated.revision,
        "text": "还需区分追加范围和实现方法",
    }))
    with pytest.raises(TaskNoteError, match="回应"):
        merge(revised, candidate)


@pytest.mark.parametrize("damage", ["missing_entry", "wrong_node", "wrong_source", "duplicate", "no_evolution"])
def test_invalid_correction_response_preserves_saved_document(damage):
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    branch = original.evolution.nodes[-1]
    observed, entry_id, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="correct", document_id=original.id, expected_revision=1,
        text="这是追加的要求", sources=[], related_entry_ids=[],
        evolution_target={"node_id": branch.id, "report_revision": 1},
    ))
    response = {"entry_id": entry_id, "response": statement("这是追加的要求", sources=[{
        "key": {"kind": "entry", "run_id": "run-a", "document_id": original.id, "entry_id": entry_id},
        "excerpt": "这是追加的要求",
    }])}
    raw = observed.model_dump(mode="json")
    raw["revision"] = 3
    node = raw["evolution"]["nodes"][-1 if damage != "wrong_node" else 0]
    if damage == "missing_entry":
        response["entry_id"] = "not-here"
    if damage == "wrong_source":
        response["response"]["sources"][0]["key"]["document_id"] = "other-document"
    node["reports"].append({**node["reports"][-1], "created_revision": 3,
                            "observation_responses": [response] * (2 if damage == "duplicate" else 1)})
    if damage == "no_evolution":
        raw["evolution"] = None
    with pytest.raises(ValueError):
        type(observed).model_validate(raw)
    assert store.load("run-a") == observed


async def test_manual_update_can_cite_correction_without_recapturing_unrelated_entries():
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    branch = original.evolution.nodes[-1]
    observed, entry_id, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="correct", document_id=original.id, expected_revision=1,
        text="这是追加的要求", sources=[], related_entry_ids=[],
        evolution_target={"node_id": branch.id, "report_revision": 1},
    ))

    async def response(**kwargs):
        body = json.loads(kwargs["messages"][-1]["content"])
        entries = [item for item in body["sources"]["sources"] if item["key"]["kind"] == "entry"]
        assert [item["key"]["entry_id"] for item in entries] == [entry_id]
        return json.dumps({"updates": [], "creates": [], "evolution": {"overview": statement(), "updates": [{
            "node_id": branch.id, "report": evolution_report(observation_responses=[{
                "entry_id": entry_id, "response": statement("这是追加的要求", sources=[{
                    "key": entries[0]["key"], "excerpt": "这是追加的要求",
                }]),
            }]),
        }]}})

    updated = await service_module().generate_note_update(
        state(), request(observed), router=router_for(response), model_id="chosen",
    )
    assert updated.evolution.nodes[-1].reports[-1].observation_responses[0].entry_id == entry_id
    assert store.load("run-a") == updated


@pytest.mark.parametrize("damage", ["missing_node", "missing_report", "future_report"])
def test_correction_target_must_be_an_existing_explanation(damage):
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    target = {"node_id": original.evolution.nodes[-1].id, "report_revision": 1}
    if damage == "missing_node":
        target["node_id"] = "other-task-node"
    else:
        target["report_revision"] = 0 if damage == "missing_report" else 7
    with pytest.raises((TaskNoteError, ValueError)):
        store.append_observation("run-a", TaskNoteObservationRequest.model_validate({
            "request_id": "bad", "document_id": original.id, "expected_revision": 1,
            "text": "只更正当前节点", "sources": [], "related_entry_ids": [], "evolution_target": target,
        }))
    assert store.load("run-a") == original


@pytest.mark.parametrize("damage", ["source", "manual", "unknown_parent", "branch_parent", "return_backwards",
                                  "missing_mainline", "empty_mainline", "duplicate_key", "verified_claim"])
def test_invalid_evolution_rejects_whole_candidate(damage):
    candidate = evolution_candidate()
    evo = candidate["evolution"]
    branch = evo["creates"][-1]
    if damage == "source":
        evo["overview"]["sources"][0]["key"]["message_id"] = "fabricated"
    elif damage == "manual":
        branch["report"]["summary"]["basis"] = "manual"
    elif damage == "unknown_parent":
        branch["origin_node_id"] = "missing"
    elif damage == "branch_parent":
        branch["origin_node_id"] = "repair"
    elif damage == "return_backwards":
        branch["report"]["return_to_node_id"] = "goal"
    elif damage == "missing_mainline":
        evo["mainline"] = ["goal"]
    elif damage == "empty_mainline":
        evo["mainline"] = []
    elif damage == "duplicate_key":
        branch["key"] = "goal"
    elif damage == "verified_claim":
        branch["report"].update(status="verified", result=statement("修好了", "m2"), remaining_questions=[])
    with pytest.raises(TaskNoteError):
        merge(candidate=candidate)


def test_partial_update_preserves_overall_summary_and_requires_explicit_full_reordering():
    original = merge(candidate=evolution_candidate())
    candidate = {"updates": [], "creates": [], "evolution": {
        "updates": [{"node_id": original.evolution.nodes[-1].id,
                     "report": evolution_report(status="running", summary=statement("再次核查暂停", sources=statement()["sources"]))}],
    }}
    scope = {"first_message_id": "m1", "last_message_id": "m1"}
    result = service_module().merge_note_update(
        original, candidate, capture_note_sources(state(), request(original, range=scope).range),
        request(original, range=scope),
    )
    assert result.evolution.summaries == original.evolution.summaries
    for patch in ({"overview": statement()}, {"mainline": original.evolution.mainline[::-1]}):
        with pytest.raises(TaskNoteError):
            merge(original, {**candidate, "evolution": {**candidate["evolution"], **patch}}, range=scope)
    with pytest.raises(TaskNoteError):
        merge(original, candidate, entry_ids=[])


async def test_full_retained_update_extends_story_without_hiding_evidence_limits():
    source = {**state(), "agent_goal": {"title": "可靠停止", "progress": "", "done": False}}
    captured = capture_note_sources(source)
    assert captured.source_range.coverage == "partial"
    assert captured.source_range.limitations
    calls = []
    candidate = evolution_candidate()

    async def response(**kwargs):
        calls.append(json.loads(kwargs["messages"][-1]["content"]))
        return json.dumps(candidate)

    service = service_module()
    first = await service.generate_note_update(source, request(), router=router_for(response), model_id="chosen")
    candidate = {"updates": [], "creates": [], "evolution": {
        "overview": statement("再次失败，继续核查暂停", sources=statement("暂停又失效了", "m3")["sources"]),
        "mainline": [*first.evolution.mainline, "recheck"],
        "creates": [{"key": "recheck", "kind": "stage", "title": "再次核查暂停",
                     "origin_node_id": None, "report": evolution_report()}],
        "updates": [],
    }}
    second = await service.generate_note_update(source, request(first, "second"), router=router_for(response), model_id="chosen")
    assert [body["partial_update"] for body in calls] == [False, False]
    assert all(body["sources"]["source_range"]["coverage"] == "partial" for body in calls)
    assert second.evolution.nodes[:-1] == first.evolution.nodes
    assert second.evolution.mainline[:-1] == first.evolution.mainline
    assert second.evolution.summaries[:-1] == first.evolution.summaries
    assert second.evolution.summaries[-1].source_range == second.source_range
    assert second.source_range.coverage == "partial"
    assert second.source_range.limitations == first.source_range.limitations
    assert store.load("run-a") == second
    candidate = {"updates": [], "creates": []}
    local = await service.generate_note_update(source, request(second, "local", range={
        "first_message_id": "m1", "last_message_id": "m1",
    }), router=router_for(response), model_id="chosen")
    assert calls[-1]["partial_update"] is True
    assert local.evolution == second.evolution


async def test_evolution_saves_with_entries_and_returns_previous_story_to_same_request_owner():
    calls = []
    candidate = evolution_candidate()
    candidate["creates"] = [{**creation(), "key": "pause-issue", "evidence": [{
        **statement(), "id": "human-check", "kind": "human_check", "scope": "安装仍需核查",
        "outcome": "reported",
    }]}]
    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(candidate if len(calls) == 1 else {"updates": [], "creates": []})
    service = service_module()
    first = await service.generate_note_update(state(), request(), router=router_for(response), model_id="chosen")
    assert store.load("run-a") == first and first.entries and first.evolution
    await service.generate_note_update(state(), request(first, "second"), router=router_for(response), model_id="chosen")
    body = json.loads(calls[1]["messages"][-1]["content"])
    references = service._generation_source_choices(body["sources"]["sources"])
    assert service._expand_generation_sources(body["existing_evolution"], references) == first.evolution.model_dump(mode="json")
    assert body["current_evolution_structure"] == {"mainline": first.evolution.mainline, "nodes": [
        {"id": node.id, "kind": node.kind, "title": node.title, "origin_node_id": node.origin_node_id,
         "status": node.reports[-1].status, "return_to_node_id": node.reports[-1].return_to_node_id,
         "source_references": [next(source["reference_id"] for source in body["sources"]["sources"]
                                    if source["key"].get("message_id") == "m1")]}
        for node in first.evolution.nodes
    ]}
    assert store.load("run-a").evolution == first.evolution


def test_verified_evolution_resolves_new_entry_reference_and_rejects_wrong_evidence():
    source = state()
    source["messages"].append({"id": "checked", "agent": "User", "text": "安装实测暂停已生效"})
    checked = statement("安装实测暂停已生效", "checked")
    candidate = evolution_candidate()
    candidate["creates"] = [{**creation(), "key": "issue", "evidence": [{
        **checked, "id": "check", "kind": "human_check", "scope": "安装暂停",
        "outcome": "passed",
    }]}]
    candidate["evolution"]["creates"][-1]["report"] = evolution_report(
        result=checked, status="verified", remaining_questions=[],
        evidence_refs=[{"entry_id": "issue", "evidence_id": "check"}],
    )
    service = service_module()
    document = service.merge_note_update(None, candidate, capture_note_sources(source), request())
    ref = document.evolution.nodes[-1].reports[-1].evidence_refs[0]
    assert ref.entry_id == document.entries[0].id
    assert document.evolution.nodes[-1].reports[-1].status == "verified"
    assert document.evolution.nodes[-1].reports[-1].return_to_node_id is None
    for damage in ("missing", "claim", "scope_open", "unrelated_result"):
        broken = deepcopy(candidate)
        report = broken["evolution"]["creates"][-1]["report"]
        if damage == "missing":
            report["evidence_refs"][0]["evidence_id"] = "nonexistent"
        elif damage == "claim":
            broken["creates"][0]["evidence"][0].update(kind="agent_claim", outcome="reported")
        elif damage == "scope_open":
            report["remaining_questions"] = [statement()]
        else:
            report["result"] = statement("修好了", "m2")
        with pytest.raises(TaskNoteError):
            service.merge_note_update(None, broken, capture_note_sources(source), request())


def test_partial_update_can_add_anchored_branch_but_cannot_replace_mainline():
    original = merge(candidate=evolution_candidate())
    stage = original.evolution.nodes[1]
    partial_request = request(original, range={"first_message_id": "m3", "last_message_id": "m3"})
    candidate = {"updates": [], "creates": [], "evolution": {"creates": [{
        "key": "new-report", "kind": "branch", "title": "用户再次报告暂停问题",
        "origin_node_id": stage.id, "report": evolution_report(
            summary=statement("暂停又失效了", "m3"), instruction=None,
            remaining_questions=[], status="blocked",
        ),
    }]}}
    document = service_module().merge_note_update(
        original, candidate, capture_note_sources(state(), partial_request.range), partial_request,
    )
    assert document.evolution.mainline == original.evolution.mainline
    assert document.evolution.summaries == original.evolution.summaries
    assert document.evolution.nodes[-1].origin_node_id == stage.id
    assert document.evolution.nodes[:-1] == original.evolution.nodes


@pytest.mark.parametrize("kind", ["stage", "goal"])
@pytest.mark.parametrize("position", [1, 2])
async def test_local_organization_inserts_sourced_work_without_replacing_saved_story(kind, position):
    """A selected earlier segment and a new goal need not masquerade as branches."""
    from jsonschema import Draft202012Validator

    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    before = original.model_dump_json()
    current = state()
    current["messages"][2]["text"] = "改为先交付暂停诊断报告" if kind == "goal" else "继续核对暂停的安装体验"
    local = {"first_message_id": "m3", "last_message_id": "m3"}
    mainline = list(original.evolution.mainline)
    mainline.insert(position, "local-work")
    report = evolution_report(
        summary={"text": current["messages"][2]["text"], "basis": "source", "sources": ["source-1"]},
        instruction=None, remaining_questions=[], status="unknown",
    )
    candidate = {"updates": [], "creates": [], "evolution": {
        "mainline": mainline, "creates": [{
            "key": "local-work", "kind": kind, "title": current["messages"][2]["text"],
            "origin_node_id": None, "report": report,
        }],
    }}
    calls = []

    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        calls.append(payload)
        assert payload["partial_update"] is True
        messages = [row["key"]["message_id"] for row in payload["sources"]["sources"] if row["key"]["kind"] == "message"]
        assert messages == ["m3"]
        assert payload["existing_evolution"]["mainline"] == original.evolution.mainline
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        Draft202012Validator(schema).validate(candidate)
        return json.dumps(candidate)

    result = await service_module().generate_note_update(
        current, request(original, range=local), router=router_for(response), model_id="chosen",
    )
    node = result.evolution.nodes[-1]
    assert node.kind == kind and node.origin_node_id is None
    assert result.evolution.mainline[position] == node.id
    assert [key for key in result.evolution.mainline if key != node.id] == original.evolution.mainline
    assert result.evolution.summaries == original.evolution.summaries
    assert result.evolution.nodes[:-1] == original.evolution.nodes
    assert result.entries == original.entries and result.checks == original.checks
    assert result.source_range.first_message_id == result.source_range.last_message_id == "m3"
    assert result.source_range.coverage == "retained_scope"
    assert node.reports[0].summary.sources[0].key.message_id == "m3"
    assert node.reports[0].status == "unknown" and node.reports[0].return_to_node_id is None
    assert store.load("run-a") == result and len(calls) == 1
    assert original.model_dump_json() == before


@pytest.mark.parametrize("damage", ["no_position", "remove_old", "reorder_old", "overview", "documents", "outside_source"])
def test_local_work_cannot_rewrite_global_story_or_guess_placement(damage):
    original = merge(candidate=evolution_candidate())
    before = original.model_dump_json()
    local = request(original, range={"first_message_id": "m3", "last_message_id": "m3"})
    candidate = {"updates": [], "creates": [], "evolution": {
        "mainline": [*original.evolution.mainline, "work"], "creates": [{
            "key": "work", "kind": "stage", "title": "再次核查暂停",
            "origin_node_id": None, "report": evolution_report(
                summary=statement("暂停又失效了", "m3"), instruction=None,
                remaining_questions=[], status="unknown",
            ),
        }],
    }}
    story = candidate["evolution"]
    if damage == "no_position":
        story.pop("mainline")
    elif damage == "remove_old":
        story["mainline"].pop(0)
    elif damage == "reorder_old":
        story["mainline"] = [*reversed(original.evolution.mainline), "work"]
    elif damage == "overview":
        story["overview"] = statement("暂停又失效了", "m3")
    elif damage == "documents":
        story["documents"] = [{
            "title": "暂停记录", "location": "progress.md",
            "purpose": statement("暂停又失效了", "m3"),
        }]
    else:
        story["creates"][0]["report"]["summary"] = statement()
    with pytest.raises(TaskNoteError):
        service_module().merge_note_update(original, candidate, capture_note_sources(state(), local.range), local)
    assert original.model_dump_json() == before


@pytest.mark.parametrize("partial", [False, True])
@pytest.mark.parametrize("saved", [False, True])
async def test_organization_schema_exposes_only_the_selected_scopes_operations(partial, saved):
    """Do not invite global changes that the original local merge must reject."""
    from jsonschema import Draft202012Validator

    original = merge(candidate=evolution_candidate()) if saved else None
    if original:
        store.save(original, None, 0)
    current = state()
    local = {"first_message_id": "m3", "last_message_id": "m3"} if partial else None
    summary = {"text": "暂停又失效了" if partial else "暂停仍需安装验证",
               "basis": "source", "sources": ["source-1"]}
    candidate = {"updates": [], "creates": []}
    if not (saved and partial):
        candidate["evolution"] = {"overview": summary, "creates": [{
            "key": "work", "kind": "stage" if saved else "goal", "title": "继续核验暂停",
            "origin_node_id": None, "report": evolution_report(
                summary=summary, instruction=None, remaining_questions=[], status="unknown",
            ),
        }]}

    async def response(**kwargs):
        schema = json.loads(kwargs["messages"][0]["content"].split("输出 schema：\n", 1)[1])
        properties = schema["$defs"]["EvolutionCandidate"]["properties"]
        assert ("overview" in properties) == (not (saved and partial))
        for field in ("acceptance", "documents"):
            assert (field in properties) == (not partial)
        assert ("structure" in schema["$defs"]["TaskNoteEvolutionReport"]["properties"]) == (not partial)
        validator = Draft202012Validator(schema)
        validator.validate(candidate)
        if partial:
            assert not validator.is_valid({**candidate, "evolution": {"documents": []}})
        return json.dumps(candidate)

    result = await service_module().generate_note_update(
        current, request(original, range=local), router=router_for(response), model_id="chosen",
    )
    assert store.load("run-a") == result
    if saved and partial:
        assert result.evolution == original.evolution


def test_evolution_replay_conflict_legacy_compatibility_and_recovery():
    from src.task_notes import TaskNotesDocument
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    with pytest.raises(TaskNoteError):
        service_module().merge_note_update(original, evolution_candidate(), capture_note_sources(state()), request())
    saved = store.snapshot_for_recovery("run-a")
    store.clear_active("run-a")
    store.restore_recovery("run-a", saved)
    assert store.load("run-a") == original
    legacy = merge().model_dump(mode="json", exclude={"evolution"})
    assert TaskNotesDocument.model_validate(legacy).evolution is None
    stage = original.evolution.nodes[1]
    duplicate = {"updates": [], "creates": [], "evolution": {"creates": [{
        "key": "stage-again", "kind": stage.kind, "title": stage.title,
        "origin_node_id": None, "report": stage.reports[-1].model_dump(exclude={"created_revision"}),
    }]}}
    with pytest.raises(TaskNoteError, match="重复新增"):
        merge(original, duplicate)


def test_evolution_changed_judgment_requires_explanation_but_keeps_old_out_of_range_instruction():
    original = merge(candidate=evolution_candidate())
    branch = original.evolution.nodes[-1]
    candidate = {"updates": [], "creates": [], "evolution": {"updates": [{
        "node_id": branch.id, "report": evolution_report(status="running"),
    }]}}
    with pytest.raises(TaskNoteError, match="不能只改状态"):
        merge(original, candidate)
    candidate["evolution"]["updates"][0]["report"]["summary"] = statement("暂停又失效了", "m3")
    partial = request(original, range={"first_message_id": "m3", "last_message_id": "m3"})
    updated = service_module().merge_note_update(
        original, candidate, capture_note_sources(state(), partial.range), partial,
    )
    assert updated.evolution.nodes[-1].reports[-1].instruction == branch.reports[-1].instruction


async def test_invalid_evolution_does_not_partially_save_valid_entry_additions():
    service = service_module()
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    before = store.record_path("run-a").read_bytes()
    async def response(**kwargs):
        return json.dumps({"creates": [creation()], "updates": [], "evolution": {
            "updates": [{"node_id": "missing", "report": evolution_report()}],
        }})
    with pytest.raises(TaskNoteError):
        await service.generate_note_update(state(), request(original, "invalid"), router=router_for(response), model_id="chosen")
    assert store.record_path("run-a").read_bytes() == before


@pytest.mark.parametrize("purpose", ["organize", "check"])
async def test_operation_shares_request_rejects_changed_model_and_cancels_exact_identity(purpose):
    service = service_module()
    started, releasing, release = asyncio.Event(), asyncio.Event(), asyncio.Event()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            releasing.set()
            await release.wait()

    body = request(model_id="chosen", purpose=purpose)
    router = router_for(response)
    start = lambda body=body: service.start_note_update(
        state(), body, router_factory=lambda: router, check_current=lambda: None,
    )
    task = start()
    try:
        await asyncio.wait_for(started.wait(), 1)
        assert start() is task
        assert service.note_operation("run-a").purpose == purpose
        started_at = service.note_operation("run-a").started_at
        assert started_at and started_at.endswith("+00:00")
        assert service.note_operation("run-a").started_at == started_at
        for changed, code in [(request(request_id="other", model_id="chosen"), "UPDATE_IN_PROGRESS"),
                              (request(model_id="other", purpose=purpose), "REQUEST_CONFLICT"),
                              (request(model_id="chosen", purpose="organize" if purpose == "check" else "check"), "REQUEST_CONFLICT")]:
            with pytest.raises(TaskNoteError) as error:
                start(changed)
            assert error.value.detail["code"] == code
        assert service.cancel_note_update("run-a", "unrelated") == {"status": "cancelled"}
        assert not task.cancelling()
        assert service.cancel_note_update("run-a", body.request_id) == {"status": "cancelling"}
        await asyncio.wait_for(releasing.wait(), 1)
        assert service.note_operation("run-a").status == "cancelling"
        assert service.note_operation("run-a").started_at == started_at
        with pytest.raises(TaskNoteError):
            start(request(request_id="new", model_id="chosen"))
        assert service.cancel_note_update("run-a", body.request_id) == {"status": "cancelling"}
        assert not task.done(), "Repeated cancellation must not interrupt connection cleanup"
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert service.note_operation("run-a") is None
    assert len(calls) == 1 and store.load("run-a") is None


async def test_operation_saved_retry_uses_receipt_and_returns_saved_after_cancel():
    service = service_module()
    calls = []
    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(organization_candidate())
    body = request(model_id="chosen")
    kwargs = {"router_factory": lambda: router_for(response), "check_current": lambda: None}
    saved = await service.start_note_update(state(), body, **kwargs)
    assert await service.start_note_update(state(), body, **kwargs) == saved
    assert len(calls) == 1
    assert service.cancel_note_update("run-a", body.request_id) == {"status": "saved", "document": saved}
    with pytest.raises(TaskNoteError) as error:
        service.start_note_update(state(), request(model_id="changed"), **kwargs)
    assert error.value.detail["code"] == "REQUEST_CONFLICT"


async def test_operation_rechecks_guard_before_save_and_never_falls_back_model():
    service = service_module()
    allowed = True
    def guard():
        if not allowed:
            raise TaskNoteError("UPDATE_IN_PROGRESS", "stopping", 409)
    async def response(**kwargs):
        nonlocal allowed
        allowed = False
        return json.dumps(organization_candidate())
    kwargs = {"router_factory": lambda: router_for(response), "check_current": guard}
    with pytest.raises(TaskNoteError) as error:
        service.start_note_update(state(), request(), **kwargs)
    assert error.value.detail["code"] == "MODEL_UNAVAILABLE"
    with pytest.raises(TaskNoteError) as error:
        await service.start_note_update(state(), request(model_id="chosen"), **kwargs)
    assert error.value.detail["code"] == "UPDATE_IN_PROGRESS"
    assert store.load("run-a") is None and service.note_operation("run-a") is None


async def test_capability_error_is_actionable_configuration_error_without_saving():
    from src.llm.model_request_policy import ModelCapabilityError
    async def response(**kwargs):
        raise ModelCapabilityError("当前连接不支持思考档位 high")
    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(state(), request(), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "MODEL_CONFIGURATION"
    assert store.load("run-a") is None


@pytest.mark.parametrize("invalid_response", [False, True])
async def test_output_limit_is_not_reported_as_unavailable_or_retried(invalid_response):
    from src.llm.http_complete import LLMOutputLimitError, LLMResponseError

    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        if invalid_response:
            raise LLMResponseError("malformed_stream: 模型流数据无效")
        raise LLMOutputLimitError("", has_tool_calls=False, reasoning_observed=True)

    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(state(), request(), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == ("MODEL_RESPONSE_INVALID" if invalid_response else "OUTPUT_LIMIT")
    assert error.value.status == (502 if invalid_response else 422)
    if not invalid_response:
        assert "尚未生成正文" in error.value.detail["message"]
    assert len(calls) == 1
    assert store.load("run-a") is None


@pytest.mark.parametrize("partial, usage, expected_reasoning_only", [
    ("", {"outputTokens": 8192, "reasoningTokens": 8191}, True),
    ("PRIVATE_PARTIAL_RESULT", {"outputTokens": 8192, "reasoningTokens": 4000}, False),
    ("", {}, False),
])
async def test_output_limit_diagnostic_retains_budget_and_usage_without_payload(
    tmp_path, partial, usage, expected_reasoning_only,
):
    import logging
    from src.chat_lifecycle_delivery import configure_delivery_diagnostics
    from src.llm.http_complete import LLMOutputLimitError

    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        raise LLMOutputLimitError(
            partial, has_tool_calls=False, usage=usage, requested_max_tokens=8192,
        )

    handler = configure_delivery_diagnostics(tmp_path / "logs")
    try:
        with pytest.raises(TaskNoteError) as error:
            await service_module().generate_note_update(
                state(), request(), router=router_for(response), model_id="chosen",
            )
        assert error.value.detail["code"] == "OUTPUT_LIMIT"
        assert len(calls) == 1 and store.load("run-a") is None
        diagnostic = json.loads((tmp_path / "logs/lifecycle.log").read_text().strip())
        assert diagnostic["output_limit"] == {
            "requested_max_tokens": 8192,
            "output_tokens": usage.get("outputTokens"),
            "reasoning_tokens": usage.get("reasoningTokens"),
            "reasoning_only": expected_reasoning_only,
        }
        assert "PRIVATE_" not in json.dumps(diagnostic)
    finally:
        logging.getLogger("yunbao.lifecycle").removeHandler(handler)
        handler.close()


@pytest.mark.parametrize("consumer", ["first", "organize", "check", "extract", "compare"])
@pytest.mark.parametrize("failure", ["timeout", "disconnect", "missing_end", "headers_timeout"])
async def test_interrupted_record_generation_is_not_a_saved_partial_result(
    monkeypatch, tmp_path, caplog, consumer, failure,
):
    import httpx
    from src.chat_lifecycle_delivery import configure_delivery_diagnostics
    from src.llm import http_complete
    from src.llm.context_usage import measure_model_request
    from src.llm.http_complete import _async_post_stream
    from test_task_note_experiences import extract_request, setup_record
    from test_task_note_experience_comparisons import setup_comparison

    service = service_module()
    if consumer == "first":
        current, original, body = state(), None, request(model_id="chosen")
    elif consumer == "compare":
        current, original, _, body, _ = setup_comparison(monkeypatch)
    else:
        current, original, material = setup_record()
        body = (extract_request(original, material) if consumer == "extract" else
                request(original, model_id="chosen", purpose=consumer))
    path = store.record_path(current["run_id"])
    before = path.read_bytes() if original else None
    calls = []

    class Interrupted(httpx.AsyncByteStream):
        async def __aiter__(self):
            part = {"choices": [{"delta": {"content": "PRIVATE_PARTIAL_RESULT"}}]}
            yield f"data: {json.dumps(part)}\n\n".encode()
            if failure != "missing_end":
                error_type = httpx.ReadTimeout if failure == "timeout" else httpx.RemoteProtocolError
                raise error_type("PRIVATE_GATEWAY_DETAIL")

    async def handle(incoming):
        calls.append(incoming)
        if failure == "headers_timeout":
            raise httpx.ReadTimeout("PRIVATE_GATEWAY_DETAIL")
        return httpx.Response(200, stream=Interrupted())

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    monkeypatch.setattr(http_complete, "_RETRY_DELAYS", ())

    async def response(**kwargs):
        with measure_model_request("custom", "test-model", messages=kwargs["messages"]):
            return await _async_post_stream(
                "https://fixture.invalid/private-gateway", {"Authorization": "Bearer PRIVATE_KEY"}, {},
                timeout_sec=1, anthropic=False, on_text_delta=None, on_reasoning_delta=None,
            )

    handler = configure_delivery_diagnostics(tmp_path / "logs")
    caplog.set_level("WARNING", logger="yunbao.lifecycle")
    try:
        with pytest.raises(TaskNoteError) as error:
            await service.start_note_update(
                current, body, router_factory=lambda: router_for(response), check_current=lambda: None,
            )
        assert error.value.detail["code"] == ("MODEL_UNAVAILABLE" if failure == "headers_timeout" else "MODEL_STREAM_INTERRUPTED")
        message = error.value.detail["message_zh"]
        assert "本次结果未保存" in message and "已有记录未改动" in message
        assert "已收到的内容保留" not in message and not message.endswith("。")
        assert ("超时" in message) == (failure in {"timeout", "headers_timeout"})
        assert len(calls) == 1 and service.note_operation(current["run_id"]) is None
        assert store.load(current["run_id"]) == original
        assert (path.read_bytes() if path.exists() else None) == before
        diagnostic = json.loads((tmp_path / "logs/lifecycle.log").read_text().strip())
        assert diagnostic["message"] == "task_record_generation_failed"
        assert diagnostic["run_id"] == current["run_id"] and diagnostic["request_id"] == body.request_id
        assert diagnostic["purpose"] == body.purpose and diagnostic["model_id"] == "chosen"
        attempt = diagnostic["model_requests"][0]["attempts"][0]
        assert attempt["elapsedMs"] >= 0 and attempt["status"] == "failed"
        assert attempt["failurePhase"] == {
            "timeout": "stream_read", "disconnect": "stream_read",
            "missing_end": "parse", "headers_timeout": "response_headers",
        }[failure]
        assert attempt["errorType"] == {
            "timeout": "ReadTimeout", "disconnect": "RemoteProtocolError",
            "missing_end": "LLMStreamInterruptedError", "headers_timeout": "ReadTimeout",
        }[failure]
        assert "PRIVATE_" not in json.dumps(diagnostic) and "fixture.invalid" not in json.dumps(diagnostic)
    finally:
        import logging
        logging.getLogger("yunbao.lifecycle").removeHandler(handler)
        handler.close()


async def test_shutdown_closes_current_operation_and_rejects_new_work():
    service = service_module()
    started, released = asyncio.Event(), asyncio.Event()
    async def response(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            released.set()
    kwargs = {"router_factory": lambda: router_for(response), "check_current": lambda: None}
    task = service.start_note_update(state(), request(model_id="chosen"), **kwargs)
    try:
        await asyncio.wait_for(started.wait(), 1)
        await service.shutdown_note_updates()
        assert released.is_set() and task.cancelled()
        with pytest.raises(TaskNoteError) as error:
            service.start_note_update(state(), request(model_id="chosen"), **kwargs)
        assert error.value.detail["code"] == "UPDATE_IN_PROGRESS"
        assert store.load("run-a") is None
    finally:
        service.resume_note_updates()


async def test_invalidation_wins_before_task_cancel_callback_is_delivered():
    service = service_module()
    async def response(**kwargs):
        service.cancel_note_update("run-a", "update-1")
        assert asyncio.current_task().cancelling() == 0
        return json.dumps(organization_candidate())
    task = service.start_note_update(
        state(), request(model_id="chosen"), router_factory=lambda: router_for(response),
        check_current=lambda: None,
    )
    with pytest.raises(asyncio.CancelledError):
        await task
    assert store.load("run-a") is None


def test_legacy_receipt_remains_readable_without_inventing_model_identity():
    document = merge()
    legacy_request = request().model_dump(mode="json", exclude={"model_id"})
    store._write_payload("run-a", {"document": document.model_dump(mode="json"),
                                  "observation_requests": {}, "last_update_request": legacy_request})
    assert store.update_result("run-a", request()) == document
    with pytest.raises(TaskNoteError) as error:
        store.update_result("run-a", request(model_id="chosen"))
    assert error.value.detail["code"] == "REQUEST_CONFLICT"


def merge(previous=None, candidate=None, **kwargs):
    return service_module().merge_note_update(
        previous, candidate or {"updates": [], "creates": [creation()]},
        capture_note_sources(state()), request(previous, **kwargs),
    )


def correction_case(*, scoped=False, persist=False):
    item = creation()
    if scoped:
        item["requirements"][0].update(purpose="acceptance", applicability={"kind": "task"})
    original = merge(candidate={**evolution_candidate(), "creates": [item]})
    target = {"node_id": original.evolution.nodes[1].id, "report_revision": 1}
    body = check_candidate(target)
    requirement = original.entries[0].requirements[0]
    refs = [{"entry_id": original.entries[0].id, "requirement_id": requirement.id,
             "revision": requirement.revision}] if scoped else []
    body["check"]["findings"][0]["requirement_refs"] = refs
    checked = merge(original, body, purpose="check")
    if persist:
        store.save(original, None, 0)
        store.save(checked, original.id, original.revision)
    context = {"target": target, "check": {"request_id": checked.checks[0].request_id,
               "finding_id": checked.checks[0].findings[0].id}, "requirement_refs": refs}
    material = {"kind": "experience", "experience": {
        "selection_id": "correction-a", "context": {"kind": "live", "run_id": "run-a",
        "document_id": checked.id, "revision": checked.revision}, "text": "保留修复，只补安装验证",
        "sources": statement()["sources"], "origin": "user_selection", "correction": context,
    }}
    source = state()
    source["messages"].append({"id": "correction-user", "agent": "User", "text": "请按纠偏继续",
                               "task_note_materials": [material]})
    source["messages"].append({"id": "response", "agent": "Assistant", "text": "会保留修复并补验证"})
    review = {**statement("安装仍需验证", sources=statement("请按纠偏继续", "correction-user")["sources"]),
              "state": "needs_check", "evidence_ids": [], "remaining_questions": [statement()], "next_steps": [],
              "correction": {**deepcopy(context), "material_id": "correction-a", "message": {
                  "kind": "message", "run_id": "run-a", "message_id": "correction-user"},
                  "response": statement("会保留修复并补验证", "response"), "action": None}}
    candidate = {"updates": [{"entry_id": checked.entries[0].id, "reviews": [review]}], "creates": []}
    return checked, source, material, candidate


def test_correction_material_survives_original_transport_and_only_actual_user_becomes_a_source():
    from src.task_notes import normalize_task_note_materials

    _, source, material, _ = correction_case()
    assert normalize_task_note_materials([material]) == [material]
    captured = capture_note_sources(source)
    sent = next(item for item in captured.sources if item.key.kind == "message" and item.key.message_id == "correction-user")
    assert sent.data["task_note_corrections"][0]["material_id"] == "correction-a"
    assert "保留修复，只补安装验证" in sent.text
    source["messages"][-2]["agent"] = "Assistant"
    assistant = next(item for item in capture_note_sources(source).sources
                     if item.key.kind == "message" and item.key.message_id == "correction-user")
    assert "task_note_corrections" not in assistant.data


def test_correction_followup_keeps_response_separate_from_action_and_verification():
    original, source, _, candidate = correction_case()
    updated = service_module().merge_note_update(original, candidate, capture_note_sources(source), request(original))
    followup = updated.entries[0].reviews[-1]
    assert followup.correction.message.message_id == "correction-user"
    assert followup.correction.response.text == "会保留修复并补验证"
    assert followup.correction.action is None and followup.state == "needs_check"
    assert updated.evolution == original.evolution and updated.checks == original.checks
    assert updated.entries[0].reviews[:-1] == original.entries[0].reviews


@pytest.mark.parametrize("status", ["completed", "failed", "cancelled"])
def test_correction_records_real_followup_action_without_promoting_it_to_success(status):
    original, source, _, candidate = correction_case()
    source["messages"][-1].update(turnId="followup-turn", toolSteps=[{
        "id": "installation-check", "tool": "Bash", "status": status, "detail": "实际安装核验结果",
    }])
    candidate["updates"][0]["reviews"][0]["correction"]["action"] = statement("已运行核验", sources=[{
        "key": {"kind": "tool", "run_id": "run-a", "turn_id": "followup-turn", "tool_id": "installation-check"},
        "excerpt": "实际安装核验结果",
    }])
    updated = service_module().merge_note_update(original, candidate, capture_note_sources(source), request(original))
    review = updated.entries[0].reviews[-1]
    assert review.correction.action is not None and review.state == "needs_check"
    assert review.evidence_ids == [] and review.remaining_questions


@pytest.mark.parametrize("damage", [None, "no_scope", "different_scope", "claim", "failed", "open_question", "old_proof"])
def test_correction_can_close_only_with_original_acceptance_and_matching_actual_proof(damage):
    original, source, _, candidate = correction_case(scoped=damage != "no_scope")
    source["messages"][-1].update(turnId="followup-turn", toolSteps=[{
        "id": "installation-check", "tool": "Bash", "status": "failed" if damage == "failed" else "completed",
        "detail": "实际安装核验结果",
    }])
    tool_refs = [{"key": {"kind": "tool", "run_id": "run-a", "turn_id": "followup-turn", "tool_id": "installation-check"},
                  "excerpt": "实际安装核验结果"}]
    review = candidate["updates"][0]["reviews"][0]
    review.update(state="resolved", evidence_ids=["same-scope-proof"], remaining_questions=[])
    if damage == "open_question":
        review["remaining_questions"] = [statement()]
    if damage != "no_scope":
        review["requirement_ref"] = deepcopy(review["correction"]["requirement_refs"][0])
    if damage == "different_scope":
        review["requirement_ref"]["requirement_id"] = "unrelated-acceptance"
    review["correction"]["action"] = statement("已运行核验", sources=tool_refs)
    review["sources"].extend([*statement()["sources"], *tool_refs])
    proof = {**statement("安装核验通过", sources=tool_refs), "id": "same-scope-proof", "kind": "tool_result",
             "scope": "仅暂停的安装核验", "outcome": "passed"}
    if damage == "claim":
        proof.update(kind="completion_claim", sources=statement("会保留修复并补验证", "response")["sources"])
    if damage == "old_proof":
        source["messages"][1].update(turnId="old-turn", toolSteps=[{
            "id": "old-test", "tool": "Bash", "status": "completed", "detail": "旧测试通过",
        }])
        old_refs = [{"key": {"kind": "tool", "run_id": "run-a", "turn_id": "old-turn", "tool_id": "old-test"},
                     "excerpt": "旧测试通过"}]
        proof["sources"] = old_refs
        review["sources"].extend(old_refs)
    candidate["updates"][0]["evidence"] = [proof]
    if damage:
        with pytest.raises(TaskNoteError) as error:
            service_module().merge_note_update(original, candidate, capture_note_sources(source), request(original))
        assert error.value.detail["code"] == "INVALID_SUMMARY"
        return
    updated = service_module().merge_note_update(original, candidate, capture_note_sources(source), request(original))
    assert updated.entries[0].reviews[-1].state == "resolved"
    correction = updated.entries[0].reviews[-1].correction
    assert correction.check.request_id == original.checks[0].request_id
    assert correction.check.finding_id == original.checks[0].findings[0].id
    assert correction.message.message_id == "correction-user"
    # An already saved post-send verification stays reusable without rerunning
    # its tool. This differs from proof produced before the correction.
    candidate["updates"][0].pop("evidence")
    review["text"] = "再次确认这一范围，保留原通过证据"
    reused = service_module().merge_note_update(updated, candidate, capture_note_sources(source), request(updated))
    assert reused.entries[0].reviews[-1].state == "resolved"
    assert reused.entries[0].reviews[-1].evidence_ids == ["same-scope-proof"]


async def test_update_input_preserves_fixed_correction_origin_without_rechecking_or_second_model_call():
    original, source, _, candidate = correction_case(persist=True)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(candidate)

    result = await service_module().generate_note_update(source, request(original, model_id="chosen"), router=router_for(response), model_id="chosen")
    assert len(calls) == 1
    body = json.loads(calls[0]["messages"][1]["content"])
    service = service_module()
    references = service._generation_source_choices(body["sources"]["sources"])
    assert service._expand_generation_sources(body["correction_origins"], references) == [
        original.checks[0].findings[0].model_dump(mode="json")]
    assert "保留修复，只补安装验证" in calls[0]["messages"][1]["content"]
    assert "TaskNoteCorrectionReview" in calls[0]["messages"][0]["content"]
    assert service_module()._CORRECTION_PROMPT in calls[0]["messages"][0]["content"]
    assert "previous_check" not in body and "checks" not in body
    assert result.checks == original.checks and result.entries[0].reviews[-1].correction.action is None


async def test_check_observes_new_correction_response_but_update_alone_records_followup():
    original, source, material, update_candidate = correction_case(persist=True)
    target = material["experience"]["correction"]["target"]
    calls = []
    service = service_module()

    async def response(**kwargs):
        calls.append(kwargs)
        payload = json.loads(kwargs["messages"][1]["content"])
        system = kwargs["messages"][0]["content"]
        if payload.get("purpose") == "check":
            assert any(item["data"].get("task_note_corrections") for item in payload["sources"]["sources"])
            assert "会保留修复并补验证" in kwargs["messages"][1]["content"]
            assert service._CORRECTION_PROMPT not in system
            assert service._ORGANIZE_PROMPT not in system
            return json.dumps(check_candidate(target))
        assert service._CORRECTION_PROMPT in system
        assert service._CHECK_PROMPT not in system
        return json.dumps(update_candidate)

    router = router_for(response)
    checked = await service.generate_note_update(source, request(original, "check-new-response", purpose="check"),
                                                 router=router, model_id="chosen")
    assert checked.entries == original.entries and checked.evolution == original.evolution
    assert checked.experiences == original.experiences
    assert len(checked.checks) == len(original.checks) + 1 and len(calls) == 1
    updated = await service.generate_note_update(source, request(checked, "record-response"), router=router, model_id="chosen")
    assert len(calls) == 2 and updated.checks == checked.checks
    followup = updated.entries[0].reviews[-1].correction
    assert followup.message.message_id == "correction-user" and followup.response is not None
    assert followup.action is None, "an assistant promise is not verified action"
    assert store.load("run-a") == updated


@pytest.mark.parametrize("damage", ["wrong_message", "wrong_material", "wrong_target", "wrong_finding", "old_check_context", "agent_action", "old_response", "old_action", "draft_only"])
def test_correction_followup_rejects_guessed_or_unaccepted_send_and_agent_action_claim(damage):
    original, source, _, candidate = correction_case()
    correction = candidate["updates"][0]["reviews"][0]["correction"]
    if damage == "wrong_message":
        correction["message"]["message_id"] = "m1"
    elif damage == "wrong_material":
        correction["material_id"] = "unrelated"
    elif damage == "wrong_target":
        correction["target"]["node_id"] = original.evolution.nodes[0].id
    elif damage == "wrong_finding":
        correction["check"]["finding_id"] = "unrelated"
    elif damage == "old_check_context":
        source["messages"][-2]["task_note_materials"][0]["experience"]["context"]["revision"] = 1
    elif damage == "agent_action":
        correction["action"] = statement("会保留修复并补验证", "response")
    elif damage == "old_response":
        correction["response"] = statement("修好了", "m2")
    elif damage == "old_action":
        source["messages"][1].update(turnId="old-turn", toolSteps=[{
            "id": "old-test", "tool": "bash", "status": "completed", "detail": "旧测试通过",
        }])
        correction["action"] = statement("执行测试", sources=[{
            "key": {"kind": "tool", "run_id": "run-a", "turn_id": "old-turn", "tool_id": "old-test"},
            "excerpt": "旧测试通过",
        }])
    else:
        source["pending_chat_queue"] = [{"text": "请按纠偏继续", "task_note_materials": source["messages"][-2]["task_note_materials"]}]
        source["messages"].pop(-2)
    with pytest.raises(TaskNoteError) as error:
        service_module().merge_note_update(original, candidate, capture_note_sources(source), request(original))
    assert error.value.detail["code"] == "INVALID_SUMMARY"


def test_creates_server_identity_and_never_mutates_input():
    candidate = {"updates": [], "creates": [creation()]}
    before = deepcopy(candidate)
    document = merge(candidate=candidate)
    assert document.entries[0].id and document.entries[0].origin == "machine"
    assert document.revision == 1
    assert document.entries[0].created_revision == 1
    assert document.entries[0].requirements[0].state == "confirmed"
    assert candidate == before


def test_append_preserves_old_confirmations_and_untouched_manual_entries():
    original = merge()
    store.save(original, None, 0)
    manual, manual_id, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="observe", document_id=original.id, expected_revision=1,
        text="这个反馈不要丢", sources=[], related_entry_ids=[],
    ))
    candidate = {"updates": [{"entry_id": original.entries[0].id, "feedback": [
        {**statement("暂停又失效了", "m3"), "intent": "issue"},
    ]}], "creates": []}
    updated = merge(manual, candidate)
    assert updated.id == manual.id and updated.revision == 3
    assert updated.entries[0].requirements == original.entries[0].requirements
    assert updated.entries[1] == manual.entries[1]
    assert updated.entries[1].id == manual_id
    assert updated.entries[0].updated_revision == 3
    replay = merge(updated, candidate)
    assert replay.entries == updated.entries  # no duplicate or DOM revision churn


def test_same_create_is_not_readded_and_explicit_selection_cannot_create():
    original = merge()
    assert merge(original).entries == original.entries
    with pytest.raises(TaskNoteError, match="INVALID_SUMMARY|新增"):
        merge(original, entry_ids=[original.entries[0].id])


@pytest.mark.parametrize("damage", [
    "invented_source", "fake_excerpt", "manual_basis", "empty_sources",
    "empty_excerpt", "delete", "client_id", "unknown_field", "empty_title",
])
def test_invalid_or_untraceable_candidate_is_rejected(damage):
    candidate = {"updates": [], "creates": [creation()]}
    entry = candidate["creates"][0]
    if damage == "invented_source":
        entry["task_context"]["sources"][0]["key"]["message_id"] = "missing"
    elif damage == "fake_excerpt":
        entry["task_context"]["sources"][0]["excerpt"] = "用户验收通过"
    elif damage == "manual_basis":
        entry["task_context"]["basis"] = "manual"
    elif damage == "empty_sources":
        entry["task_context"]["sources"] = []
    elif damage == "empty_excerpt":
        entry["task_context"]["sources"][0]["excerpt"] = ""
    elif damage == "delete":
        candidate["delete"] = ["issue"]
    elif damage == "client_id":
        entry["id"] = "chosen-by-model"
    elif damage == "empty_title":
        entry["title"] = " "
    else:
        entry["finished"] = True
    with pytest.raises(TaskNoteError) as error:
        merge(candidate=candidate)
    assert error.value.detail["code"] == "INVALID_SUMMARY"


def test_manual_and_unselected_items_cannot_be_updated():
    original = merge()
    candidate = {"updates": [{"entry_id": original.entries[0].id,
                              "feedback": [{**statement(), "intent": "issue"}]}], "creates": []}
    with pytest.raises(TaskNoteError):
        merge(original, candidate, entry_ids=[])
    original.entries[0].origin = "manual"
    with pytest.raises(TaskNoteError):
        merge(original, candidate)


def test_agent_claim_cannot_be_disguised_as_human_or_tool_evidence():
    for kind in ("human_check", "user_report", "tool_result", "agent_claim"):
        entry = creation()
        entry["evidence"] = [{**statement("修好了", "m2"), "id": "claim",
                              "kind": kind, "scope": "安装验收", "outcome": "passed"}]
        entry["reviews"] = [{**statement("修好了", "m2"), "state": "resolved",
                             "evidence_ids": ["claim"], "remaining_questions": [], "next_steps": []}]
        with pytest.raises(TaskNoteError):
            merge(candidate={"updates": [], "creates": [entry]})


def test_old_failed_attempt_and_review_cannot_be_rewritten_by_id():
    sample_path = Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/task-notes.json"
    from src.task_notes import TaskNotesDocument
    original = TaskNotesDocument.model_validate(json.loads(sample_path.read_text())["document"])
    entry = original.entries[0]
    candidate = {"updates": [{"entry_id": entry.id, "attempts": [
        {**entry.attempts[0].model_dump(), **statement(), "result": "全部成功"},
    ]}], "creates": []}
    with pytest.raises(TaskNoteError):
        merge(original, candidate)
    # An omitted old item remains intact, including unresolved reviews and failures.
    result = merge(original, {"updates": [], "creates": []})
    assert result.entries == original.entries


def router_for(response):
    router = LLMProviderRouter()
    router.register_model(ModelSpec(id="chosen", name="Chosen", provider_id="custom",
                                    api_model="glm-5.3", base_url="http://unused.invalid",
                                    context_window=32000, max_output_tokens=2048))
    router.set_api_key("custom", "test-only")
    router._async_chat = response
    return router


@pytest.mark.parametrize("api_model,effort,purpose,expected", [
    ("glm-5.3", "max", "organize", "low"),
    ("glm-5.3", "", "organize", "low"),
    ("glm-5.3", "high", "organize", "high"),
    ("glm-5.3", "max", "check", "max"),
    ("deepseek-v4.1-flash-1017", "max", "organize", "max"),
])
async def test_organize_glm_effort_is_scoped_to_record_generation(api_model, effort, purpose, expected):
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(check_candidate() if purpose == "check" else organization_candidate())

    router = router_for(response)
    spec = replace(router.resolve_for_model("chosen")[0], api_model=api_model, reasoning_effort=effort)
    router.register_model(spec)
    service = service_module()
    saved = await service.generate_note_update(
        state(), request(purpose=purpose), router=router, model_id="chosen",
    )
    assert saved.revision == 1
    assert calls[0].get("reasoning_effort") == expected
    assert router.resolve_for_model("chosen")[0] == spec
    # The operation-local snapshot must not leak to the next ordinary request.
    await router.chat_readonly_async([{"role": "user", "content": "ordinary chat"}], model_id="chosen")
    assert calls[-1].get("reasoning_effort", "") == effort


def test_organize_relation_index_exposes_existing_returns_and_exact_compaction_position():
    service = service_module()
    current = state()
    candidate = evolution_candidate()
    document = service.merge_note_update(None, candidate, capture_note_sources(current), request())
    current["messages"].insert(2, {
        "id": "compact", "agent": "System", "text": "private digest is not input",
        "metadata": {"origin": {"kind": "compaction_summary", "historyRetained": True}},
    })
    before = document.model_dump()
    operation = request(document, "next")
    captured = capture_note_sources(current, document=document)
    _, raw = service._bounded_update_input(captured, document, [], operation, system="", budget=100000)
    body = json.loads(raw)
    refs = {s["reference_id"]: s["key"] for s in body["sources"]["sources"]}
    branch = body["current_evolution_structure"]["nodes"][-1]
    assert branch["title"] == "暂停复现后的修复"
    assert branch["status"] == "blocked" and branch["return_to_node_id"] is None
    assert {refs[r]["message_id"] for r in branch["source_references"]} == {"m1"}
    position = body["compaction_positions"][0]
    assert refs[position["source"]]["message_id"] == "compact"
    assert refs[position["retained_before"]]["message_id"] == "m2"
    assert refs[position["retained_after"]]["message_id"] == "m3"
    assert document.model_dump() == before
    # Unknown return is never inferred from nearby work or the branch status.
    document.evolution.nodes[-1].reports[-1].return_to_node_id = document.evolution.mainline[-1]
    _, raw = service._bounded_update_input(captured, document, [], operation, system="", budget=100000)
    assert json.loads(raw)["current_evolution_structure"]["nodes"][-1]["return_to_node_id"] == document.evolution.mainline[-1]
    assert "creates.key" in service._ORGANIZE_PROMPT and "return_to_node_id" in service._ORGANIZE_PROMPT


@pytest.mark.parametrize("next_purpose", ["organize", "check"])
async def test_update_measurement_is_saved_once_without_becoming_summary_input(next_purpose):
    from src.llm.context_usage import measure_model_request, measure_transport_attempt

    calls = []
    async def response(**kwargs):
        calls.append(kwargs)
        with measure_model_request("custom", "glm-5.3", messages=[{"role": "user", "content": "固定来源"}]):
            with measure_transport_attempt("json") as attempt:
                if attempt is not None:
                    attempt["usage"] = {"format": "openai", "inputTokens": 123, "outputTokens": 0}
                    # Current HTTP adapters retain these even on successful
                    # responses. A valid record must still reach persistence.
                    attempt["httpStatus"] = 200
                    attempt["providerResponseIds"] = ["response-record-update"]
                    attempt["providerResponseHeaders"] = {"x-request-id": "request-record-update"}
                candidate = organization_candidate() if len(calls) == 1 else (
                    check_candidate() if next_purpose == "check" else {"updates": [], "creates": []}
                )
                return json.dumps(candidate)

    service = service_module()
    router = router_for(response)
    first_request = request(model_id="chosen")
    document = await service.generate_note_update(state(), first_request, router=router, model_id="chosen")
    payload = json.loads(store.record_path("run-a").read_text())
    measured = payload["last_update_measurement"]
    assert measured["request_id"] == first_request.request_id
    assert measured["document_id"] == document.id and measured["revision"] == 1
    logical = measured["measured"]["requests"]
    assert len(logical) == 1 and logical[0]["purpose"] == "task_record_update"
    assert logical[0]["attempts"][0]["usage"]["outputTokens"] == 0
    assert logical[0]["attempts"][0]["providerResponseIds"] == ["response-record-update"]
    assert logical[0]["attempts"][0]["providerResponseHeaders"] == {"x-request-id": "request-record-update"}
    assert logical[0]["inputComposition"]["parts"] == [
        {"kind": "user", "items": 1, "characters": 4, "estimatedTokens": 4},
    ]
    assert "content" not in json.dumps(measured)
    await service.generate_note_update(state(), first_request, router=router, model_id="chosen")
    assert len(calls) == 1
    observed, _, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="observation", document_id=document.id, expected_revision=1,
        text="安装未验证", sources=[], related_entry_ids=[],
    ))
    assert store.read_view("run-a")["last_update_measurement"] == measured
    await service.generate_note_update(
        state(), request(observed, "second", model_id="chosen", purpose=next_purpose), router=router, model_id="chosen",
    )
    assert len(calls) == 2
    assert "task_record_update" not in json.dumps(calls[1])
    assert "last_update_measurement" not in json.dumps(calls[1])
    latest = store.read_view("run-a")["last_update_measurement"]
    assert latest["request_id"] == "second" and latest["revision"] == 3
    assert len(latest["measured"]["requests"]) == 1


@pytest.mark.parametrize("failure", ["cancelled", "invalid", "transport", "storage"])
@pytest.mark.parametrize("purpose", ["organize", "check"])
async def test_unsaved_update_never_replaces_previous_measurement(failure, purpose, monkeypatch):
    from src.llm.context_usage import measure_model_request, measure_transport_attempt

    async def response(**kwargs):
        with measure_model_request("custom", "glm-5.3"):
            with measure_transport_attempt("json"):
                candidate = check_candidate() if purpose == "check" else organization_candidate()
                return json.dumps(candidate)
    service = service_module()
    doc = await service.generate_note_update(state(), request(purpose=purpose), router=router_for(response), model_id="chosen")
    original = store.record_path("run-a").read_bytes()
    assert "last_update_measurement" in json.loads(original)
    async def failing(**kwargs):
        with measure_model_request("custom", "glm-5.3"):
            with measure_transport_attempt("json"):
                if failure == "cancelled":
                    raise asyncio.CancelledError
                if failure == "transport":
                    raise RuntimeError("local failure")
                candidate = check_candidate() if purpose == "check" else {"updates": [], "creates": []}
                return "bad json" if failure == "invalid" else json.dumps(candidate)
    if failure == "storage":
        def fail_replace(*args):
            raise OSError("disk full")
        monkeypatch.setattr(Path, "replace", fail_replace)
    with pytest.raises(asyncio.CancelledError if failure == "cancelled" else TaskNoteError):
        await service.generate_note_update(state(), request(doc, "failed", purpose=purpose), router=router_for(failing), model_id="chosen")
    assert store.record_path("run-a").read_bytes() == original


async def test_generate_validates_saves_and_retries_without_another_model_call():
    calls = []
    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(organization_candidate(), ensure_ascii=False)
    router = router_for(response)
    service = service_module()
    original = state()
    document = await service.generate_note_update(original, request(), router=router, model_id="chosen")
    assert store.load("run-a") == document
    assert original == state()
    retry = await service.generate_note_update(original, request(), router=router, model_id="chosen")
    assert retry == document and len(calls) == 1
    assert calls[0]["api_model"] == "glm-5.3" and "tools" not in calls[0]
    with pytest.raises(TaskNoteError) as conflict:
        await service.generate_note_update(original, request(entry_ids=[]), router=router, model_id="chosen")
    assert conflict.value.detail["code"] == "REQUEST_CONFLICT"


async def test_generate_sends_current_reference_once_without_promoting_it_to_evidence():
    case = json.loads((Path(__file__).resolve().parents[3]
                       / "packages/shared-types/fixtures/task-notes.json").read_text())["current_reference_case"]
    original = case["input"]
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        original["agent_todos"][0]["status"] = "pending"
        return json.dumps(organization_candidate())

    document = await service_module().generate_note_update(
        original, request(), router=router_for(response), model_id="chosen",
    )
    body = json.loads(calls[0]["messages"][1]["content"])
    assert body["sources"]["current_reference"] == case["expected"]
    assert len(body["sources"]["sources"]) == 1
    assert "不得送模" not in json.dumps(calls, ensure_ascii=False)
    assert document.entries[0].evidence == []
    assert store.load("run-a") == document


async def test_current_reference_is_subject_to_existing_budget_and_range():
    original = state()
    original["agent_goal"] = {"title": "现状" * 100_000}
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"updates": [], "creates": [creation()]})

    router = router_for(response)
    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(original, request(), router=router, model_id="chosen")
    assert error.value.detail["code"] == "MATERIAL_TOO_LARGE"
    assert not calls and store.load("run-a") is None
    await service_module().generate_note_update(original, request(range={
        "first_message_id": "m1", "last_message_id": "m1",
    }), router=router, model_id="chosen")
    assert json.loads(calls[0]["messages"][1]["content"])["sources"]["current_reference"] is None


@pytest.mark.parametrize("message_id", ["todo-1", "m1"])
async def test_current_completion_cannot_be_cited_as_historical_evidence(message_id):
    original = state()
    original["agent_todos"] = [{"id": "todo-1", "content": "安装验收通过", "status": "completed"}]
    entry = creation()
    entry["task_context"] = statement("安装验收通过", message_id)

    async def response(**kwargs):
        return json.dumps({"updates": [], "creates": [entry]})

    with pytest.raises(TaskNoteError):
        await service_module().generate_note_update(
            original, request(), router=router_for(response), model_id="chosen",
        )
    assert store.load("run-a") is None


@pytest.mark.parametrize("result", ["not json", '{"updates": [], "creates": [{"id": "fake"}]}'])
async def test_bad_summary_never_retries_or_creates_a_document(result):
    calls = []
    async def response(**kwargs):
        calls.append(kwargs)
        return result
    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(state(), request(), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "INVALID_SUMMARY"
    assert len(calls) == 1 and store.load("run-a") is None


async def test_manual_edit_during_generation_wins_and_conflict_does_not_retry():
    async def response(**kwargs):
        store.append_observation("run-a", TaskNoteObservationRequest(
            request_id="human", document_id=None, expected_revision=0,
            text="这是我的最新观察", sources=[], related_entry_ids=[],
        ))
        return json.dumps(organization_candidate())
    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(state(), request(), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "DOCUMENT_CHANGED"
    saved = store.load("run-a")
    assert len(saved.entries) == 1 and saved.entries[0].origin == "manual"


async def test_cancellation_does_not_publish_a_record():
    started = asyncio.Event()
    released = asyncio.Event()
    async def response(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            released.set()
    job = asyncio.create_task(service_module().generate_note_update(
        state(), request(), router=router_for(response), model_id="chosen",
    ))
    await asyncio.wait_for(started.wait(), 1)
    job.cancel()
    with pytest.raises(asyncio.CancelledError):
        await job
    assert released.is_set() and store.load("run-a") is None


async def test_budget_is_checked_before_call_and_explicit_scope_excludes_large_old_record():
    calls = []
    async def response(**kwargs):
        calls.append(kwargs)
        return '{"updates": [], "creates": []}'
    router = router_for(response)
    # Use the ordinary 32K fixture: it fits the schema but not the old evidence.
    old = merge()
    old.entries[0].task_context.text = "长" * 20000
    store.save(old, None, 0)
    service = service_module()
    with pytest.raises(TaskNoteError) as error:
        await service.generate_note_update(state(), request(old), router=router, model_id="chosen")
    assert error.value.detail["code"] == "MATERIAL_TOO_LARGE"
    assert calls == [] and store.load("run-a") == old
    result = await service.generate_note_update(state(), request(old, entry_ids=[]), router=router, model_id="chosen")
    assert result.entries == old.entries
    assert len(calls) == 1 and "TaskNoteCorrectionReview" not in calls[0]["messages"][0]["content"]
    # Offered sources use short IDs; storage-only native key schemas must not
    # consume the ordinary conversation's generation budget.
    for unused in ("NativeMessageSourceKey", "NativeUserSourceKey", "NativeInteractionSourceKey"):
        assert unused not in calls[0]["messages"][0]["content"]


@pytest.mark.parametrize("purpose", ["organize", "check"])
async def test_saved_story_uses_exact_offered_references_without_repeating_quotes(purpose):
    service = service_module()
    current = state()
    quote = "用户要求保留目标，安装体验仍需验证。" * 80
    current["messages"][0]["text"] = quote
    candidate = evolution_candidate()
    ref = {"key": {"kind": "message", "run_id": "run-a", "message_id": "m1"}, "excerpt": quote}
    for node in candidate["evolution"]["creates"]:
        node["report"]["summary"]["sources"] = [ref]
        node["report"]["instruction"]["sources"] = [ref]
        node["report"]["remaining_questions"][0]["sources"] = [ref]
    candidate["evolution"]["overview"]["sources"] = [ref]
    original = service.merge_note_update(None, candidate, capture_note_sources(current), request())
    store.save(original, None, 0)
    original_bytes = store.record_path("run-a").read_bytes()
    expected_evolution = service._evolution_input(original, [])[0]
    calls = []

    async def response(**kwargs):
        sent = json.loads(kwargs["messages"][1]["content"])
        calls.append(sent)
        references = service._generation_source_choices(sent["sources"]["sources"])
        story = sent["existing_evolution"]
        assert story["nodes"][0]["reports"][0]["summary"]["sources"] == ["source-1"]
        assert service._expand_generation_sources(story, references) == expected_evolution
        assert len(json.dumps(story)) < len(json.dumps(expected_evolution)) / 2
        assert sent["sources"]["sources"][0]["text"] == quote
        assert sent["sources"]["sources"][0]["data"]["agent"] == "User"
        assert store.record_path("run-a").read_bytes() == original_bytes
        if purpose == "check":
            return json.dumps({"check": {"findings": [], "unknowns": []}})
        report = original.evolution.nodes[0].reports[-1].model_dump(mode="json", exclude={"created_revision"})
        report["summary"] = {"text": "继续保留目标与安装缺口", "basis": "inference", "sources": ["source-1"]}
        return json.dumps({"updates": [], "creates": [], "evolution": {"updates": [{
            "node_id": original.evolution.nodes[0].id, "report": report,
        }]}})

    result = await service.generate_note_update(current, request(original, purpose=purpose),
                                               router=router_for(response), model_id="chosen")
    assert len(calls) == 1 and store.load("run-a") == result
    assert original.evolution.nodes[0].reports[0] == result.evolution.nodes[0].reports[0]
    if purpose == "organize":
        assert result.evolution.nodes[0].reports[-1].summary.sources[0].model_dump() == ref
    else:
        assert result.evolution == original.evolution
    assert "reference_id" not in store.record_path("run-a").read_text()


def test_reference_compaction_is_lossless_and_never_matches_by_text_alone():
    service = service_module()
    key = {"kind": "message", "run_id": "run-a", "message_id": "m1"}
    other = {**key, "message_id": "m2"}
    file_key = {"kind": "file", "run_id": "run-a", "document_id": "notes", "request_id": "read-1", "path": "plan.md"}
    refs = {"source-1": {"key": key, "excerpt": "相同正文"},
            "source-2": {"key": other, "excerpt": "相同正文"},
            "source-3-1": {"key": file_key, "excerpt": "首段\n"},
            "source-3-2": {"key": file_key, "excerpt": "尾段\n"}}
    absent = {"key": {**key, "message_id": "removed"}, "excerpt": "相同正文"}
    partial = {"key": key, "excerpt": "相同"}
    whitespace = {"key": key, "excerpt": "相同正文 "}
    old_file = {"key": {**file_key, "request_id": "read-0"}, "excerpt": "首段\n"}
    unchanged = {"text": "旧判断仍是旧判断", "sources": [refs["source-1"], refs["source-2"],
                 refs["source-3-1"], refs["source-3-2"], absent, partial, whitespace, old_file]}
    before = deepcopy(unchanged)
    compacted = service._compact_generation_sources(unchanged, refs)
    assert compacted["sources"] == ["source-1", "source-2", "source-3-1", "source-3-2",
                                     absent, partial, whitespace, old_file]
    assert service._expand_generation_sources(compacted, refs) == before == unchanged


@pytest.mark.parametrize("purpose", ["organize", "check"])
async def test_generation_reuses_structured_entry_without_repeating_its_serialized_body(purpose):
    original = merge(candidate={**evolution_candidate(), "creates": [creation()]})
    store.save(original, None, 0)
    observed, observation_id, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="entry-context", document_id=original.id, expected_revision=original.revision,
        text="这是人工核对，安装仍需验证", sources=[], related_entry_ids=[],
        evolution_target={"node_id": original.evolution.nodes[1].id, "report_revision": 1},
    ))
    captured = capture_note_sources(state(), document=observed)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        candidate = check_candidate() if purpose == "check" else {"updates": [], "creates": []}
        if purpose == "check":
            candidate["check"]["findings"][0]["agreement"] = {
                "text": "人工观察仍待核对", "basis": "inference", "sources": [{
                    "key": {"kind": "entry", "run_id": "run-a", "document_id": observed.id,
                            "entry_id": observation_id},
                    "excerpt": "这是人工核对，安装仍需验证",
                }],
            }
        return json.dumps(candidate)

    result = await service_module().generate_note_update(
        state(), request(observed, purpose=purpose), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1
    sent = json.loads(calls[0]["messages"][1]["content"])
    references = service_module()._generation_source_choices(sent["sources"]["sources"])
    assert service_module()._expand_generation_sources(sent["existing_entries"], references) == [
        entry.model_dump(mode="json") for entry in observed.entries]
    entry_sources = [item for item in sent["sources"]["sources"] if item["key"]["kind"] == "entry"]
    assert observation_id in {item["key"]["entry_id"] for item in entry_sources}
    for item in entry_sources:
        original_source = next(source for source in captured.sources if source.key.model_dump(mode="json") == item["key"])
        assert item["text"] == "" and item["limitations"] == original_source.limitations
        assert item["reference_id"]
        assert not item["data"], "the complete structured entry is already in existing_entries"
    for item in sent["sources"]["sources"]:
        if item["key"]["kind"] == "message":
            original_source = next(source for source in captured.sources if source.key.model_dump(mode="json") == item["key"])
            assert item["data"] == original_source.data, "participant and origin metadata are not duplicates"
    assert result.entries == observed.entries and result.evolution == observed.evolution
    assert store.load("run-a") == result


@pytest.mark.parametrize("purpose", ["organize", "check"])
async def test_structured_entry_reference_restores_exact_original_quote(purpose):
    original = merge(candidate={**evolution_candidate(), "creates": [creation()]})
    store.save(original, None, 0)
    observed, observation_id, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="quote-observation", document_id=original.id, expected_revision=original.revision,
        text="这是人工更正：不要把继续当作安装验收。", sources=[], related_entry_ids=[],
        evolution_target={"node_id": original.evolution.nodes[1].id, "report_revision": 1},
    ))
    captured = capture_note_sources(state(), document=observed)
    source = next(item for item in captured.sources
                  if item.key.kind == "entry" and item.key.entry_id == observation_id)
    before = captured.model_dump(mode="json")

    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        item = next(item for item in payload["sources"]["sources"]
                    if item["key"] == source.key.model_dump(mode="json"))
        assert item["text"] == "" and not item["data"]
        assert source.text not in kwargs["messages"][1]["content"]
        statement = {"text": "人工更正保留，仍需安装验收", "basis": "inference",
                     "sources": [item["reference_id"]]}
        return json.dumps({"check": {"findings": [], "unknowns": [statement]}} if purpose == "check"
                          else {"updates": [{"entry_id": original.entries[0].id,
                                            "feedback": [{**statement, "intent": "correct"}]}],
                                "creates": []})

    result = await service_module().generate_note_update(
        state(), request(observed, purpose=purpose), router=router_for(response), model_id="chosen",
    )
    saved = (result.checks[-1].unknowns[0] if purpose == "check"
             else result.entries[0].feedback[-1])
    assert saved.sources[0].key == source.key and saved.sources[0].excerpt == source.text
    assert captured.model_dump(mode="json") == before
    assert store.load("run-a") == result


def test_entry_data_duplication_cannot_exhaust_the_check_input_budget():
    from src.llm.context_usage import estimate_context_tokens

    original = merge()
    store.save(original, None, 0)
    observed, _, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="long-observation", document_id=original.id, expected_revision=original.revision,
        text="保留原有失败证据，不要把声明当结果。" * 150,
        sources=[], related_entry_ids=[],
    ))
    captured = capture_note_sources(state(), document=observed)
    before = captured.model_dump(mode="json")
    bounded, body = service_module()._bounded_update_input(
        captured, observed, observed.entries, request(observed, purpose="check"),
        system="检查当前有效约定与行动", budget=8000,
    )
    assert estimate_context_tokens(["检查当前有效约定与行动", body]) <= 8000
    assert bounded.model_dump(mode="json") == before, "fitting evidence must not be discarded"
    assert captured.model_dump(mode="json") == before
    assert store.load("run-a") == observed


@pytest.mark.parametrize("selected", [False, True])
def test_entry_projection_preserves_data_not_duplicated_in_selected_entries(selected):
    original = merge()
    captured = capture_note_sources(state(), document=original)
    entry_source = next(source for source in captured.sources if source.key.kind == "entry")
    if selected:
        entry_source.data["source_note"] = "只存在于来源中的说明"
    before = captured.model_dump(mode="json")
    bounded, body = service_module()._bounded_update_input(
        captured, original, original.entries if selected else [],
        request(original, purpose="check", entry_ids=None if selected else []),
        system="检查当前有效约定与行动", budget=32000,
    )
    sent_source = next(item for item in json.loads(body)["sources"]["sources"] if item["key"]["kind"] == "entry")
    assert sent_source["data"] == entry_source.data
    assert sent_source["text"] == entry_source.text
    assert bounded.model_dump(mode="json") == before


@pytest.mark.parametrize("purpose", ["organize", "check"])
async def test_saved_story_uses_exact_offered_references_without_repeating_quotes(purpose):
    service = service_module()
    current = state()
    quote = "用户要求保留目标，安装体验仍需验证。" * 80
    current["messages"][0]["text"] = quote
    candidate = evolution_candidate()
    ref = {"key": {"kind": "message", "run_id": "run-a", "message_id": "m1"}, "excerpt": quote}
    for node in candidate["evolution"]["creates"]:
        node["report"]["summary"]["sources"] = [ref]
        node["report"]["instruction"]["sources"] = [ref]
        node["report"]["remaining_questions"][0]["sources"] = [ref]
    candidate["evolution"]["overview"]["sources"] = [ref]
    original = service.merge_note_update(None, candidate, capture_note_sources(current), request())
    store.save(original, None, 0)
    original_bytes = store.record_path("run-a").read_bytes()
    expected_evolution = service._evolution_input(original, [])[0]
    calls = []

    async def response(**kwargs):
        sent = json.loads(kwargs["messages"][1]["content"])
        calls.append(sent)
        references = service._generation_source_choices(sent["sources"]["sources"])
        story = sent["existing_evolution"]
        assert story["nodes"][0]["reports"][0]["summary"]["sources"] == ["source-1"]
        assert service._expand_generation_sources(story, references) == expected_evolution
        assert len(json.dumps(story)) < len(json.dumps(expected_evolution)) / 2
        assert sent["sources"]["sources"][0]["text"] == quote
        assert sent["sources"]["sources"][0]["data"]["agent"] == "User"
        assert store.record_path("run-a").read_bytes() == original_bytes
        if purpose == "check":
            return json.dumps({"check": {"findings": [], "unknowns": []}})
        report = original.evolution.nodes[0].reports[-1].model_dump(mode="json", exclude={"created_revision"})
        report["summary"] = {"text": "继续保留目标与安装缺口", "basis": "inference", "sources": ["source-1"]}
        return json.dumps({"updates": [], "creates": [], "evolution": {"overview": report["summary"], "updates": [{
            "node_id": original.evolution.nodes[0].id, "report": report,
        }]}})

    result = await service.generate_note_update(current, request(original, purpose=purpose),
                                               router=router_for(response), model_id="chosen")
    assert len(calls) == 1 and store.load("run-a") == result
    assert original.evolution.nodes[0].reports[0] == result.evolution.nodes[0].reports[0]
    if purpose == "organize":
        assert result.evolution.nodes[0].reports[-1].summary.sources[0].model_dump() == ref
    else:
        assert result.evolution == original.evolution
    assert "reference_id" not in store.record_path("run-a").read_text()


def test_reference_compaction_is_lossless_and_never_matches_by_text_alone():
    service = service_module()
    key = {"kind": "message", "run_id": "run-a", "message_id": "m1"}
    other = {**key, "message_id": "m2"}
    file_key = {"kind": "file", "run_id": "run-a", "document_id": "notes", "request_id": "read-1", "path": "plan.md"}
    refs = {"source-1": {"key": key, "excerpt": "相同正文"},
            "source-2": {"key": other, "excerpt": "相同正文"},
            "source-3-1": {"key": file_key, "excerpt": "首段\n"},
            "source-3-2": {"key": file_key, "excerpt": "尾段\n"}}
    absent = {"key": {**key, "message_id": "removed"}, "excerpt": "相同正文"}
    partial = {"key": key, "excerpt": "相同"}
    whitespace = {"key": key, "excerpt": "相同正文 "}
    old_file = {"key": {**file_key, "request_id": "read-0"}, "excerpt": "首段\n"}
    unchanged = {"text": "旧判断仍是旧判断", "sources": [refs["source-1"], refs["source-2"],
                 refs["source-3-1"], refs["source-3-2"], absent, partial, whitespace, old_file]}
    before = deepcopy(unchanged)
    compacted = service._compact_generation_sources(unchanged, refs)
    assert compacted["sources"] == ["source-1", "source-2", "source-3-1", "source-3-2",
                                     absent, partial, whitespace, old_file]
    assert service._expand_generation_sources(compacted, refs) == before == unchanged


@pytest.mark.parametrize("purpose", ["organize", "check"])
async def test_generation_reuses_structured_entry_without_repeating_its_serialized_body(purpose):
    original = merge(candidate={**evolution_candidate(), "creates": [creation()]})
    store.save(original, None, 0)
    observed, observation_id, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="entry-context", document_id=original.id, expected_revision=original.revision,
        text="这是人工核对，安装仍需验证", sources=[], related_entry_ids=[],
        evolution_target={"node_id": original.evolution.nodes[1].id, "report_revision": 1},
    ))
    captured = capture_note_sources(state(), document=observed)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        candidate = check_candidate() if purpose == "check" else {"updates": [], "creates": []}
        if purpose == "check":
            candidate["check"]["findings"][0]["agreement"] = {
                "text": "人工观察仍待核对", "basis": "inference", "sources": [{
                    "key": {"kind": "entry", "run_id": "run-a", "document_id": observed.id,
                            "entry_id": observation_id},
                    "excerpt": "这是人工核对，安装仍需验证",
                }],
            }
        return json.dumps(candidate)

    result = await service_module().generate_note_update(
        state(), request(observed, purpose=purpose), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1
    sent = json.loads(calls[0]["messages"][1]["content"])
    references = service_module()._generation_source_choices(sent["sources"]["sources"])
    assert service_module()._expand_generation_sources(sent["existing_entries"], references) == [
        entry.model_dump(mode="json") for entry in observed.entries]
    entry_sources = [item for item in sent["sources"]["sources"] if item["key"]["kind"] == "entry"]
    assert observation_id in {item["key"]["entry_id"] for item in entry_sources}
    for item in entry_sources:
        original_source = next(source for source in captured.sources if source.key.model_dump(mode="json") == item["key"])
        assert item["text"] == "" and item["limitations"] == original_source.limitations
        assert item["reference_id"]
        assert not item["data"], "the complete structured entry is already in existing_entries"
    for item in sent["sources"]["sources"]:
        if item["key"]["kind"] == "message":
            original_source = next(source for source in captured.sources if source.key.model_dump(mode="json") == item["key"])
            assert item["data"] == original_source.data, "participant and origin metadata are not duplicates"
    assert result.entries == observed.entries and result.evolution == observed.evolution
    assert store.load("run-a") == result


@pytest.mark.parametrize("purpose", ["organize", "check"])
async def test_structured_entry_reference_restores_exact_original_quote(purpose):
    original = merge(candidate={**evolution_candidate(), "creates": [creation()]})
    store.save(original, None, 0)
    observed, observation_id, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="quote-observation", document_id=original.id, expected_revision=original.revision,
        text="这是人工更正：不要把继续当作安装验收。", sources=[], related_entry_ids=[],
        evolution_target={"node_id": original.evolution.nodes[1].id, "report_revision": 1},
    ))
    captured = capture_note_sources(state(), document=observed)
    source = next(item for item in captured.sources
                  if item.key.kind == "entry" and item.key.entry_id == observation_id)
    before = captured.model_dump(mode="json")

    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        item = next(item for item in payload["sources"]["sources"]
                    if item["key"] == source.key.model_dump(mode="json"))
        assert item["text"] == "" and not item["data"]
        assert source.text not in kwargs["messages"][1]["content"]
        statement = {"text": "人工更正保留，仍需安装验收", "basis": "inference",
                     "sources": [item["reference_id"]]}
        return json.dumps({"check": {"findings": [], "unknowns": [statement]}} if purpose == "check"
                          else {"updates": [{"entry_id": original.entries[0].id,
                                            "feedback": [{**statement, "intent": "correct"}]}],
                                "creates": []})

    result = await service_module().generate_note_update(
        state(), request(observed, purpose=purpose), router=router_for(response), model_id="chosen",
    )
    saved = (result.checks[-1].unknowns[0] if purpose == "check"
             else result.entries[0].feedback[-1])
    assert saved.sources[0].key == source.key and saved.sources[0].excerpt == source.text
    assert captured.model_dump(mode="json") == before
    assert store.load("run-a") == result


def test_entry_data_duplication_cannot_exhaust_the_check_input_budget():
    from src.llm.context_usage import estimate_request_budget_tokens

    original = merge()
    store.save(original, None, 0)
    observed, _, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="long-observation", document_id=original.id, expected_revision=original.revision,
        text="保留原有失败证据，不要把声明当结果。" * 150,
        sources=[], related_entry_ids=[],
    ))
    captured = capture_note_sources(state(), document=observed)
    before = captured.model_dump(mode="json")
    bounded, body = service_module()._bounded_update_input(
        captured, observed, observed.entries, request(observed, purpose="check"),
        system="检查当前有效约定与行动", budget=8000,
    )
    assert estimate_request_budget_tokens([
        {"role": "system", "content": "检查当前有效约定与行动"}, {"role": "user", "content": body},
    ], None) <= 8000
    assert bounded.model_dump(mode="json") == before, "fitting evidence must not be discarded"
    assert captured.model_dump(mode="json") == before
    assert store.load("run-a") == observed


@pytest.mark.parametrize("selected", [False, True])
def test_entry_projection_preserves_data_not_duplicated_in_selected_entries(selected):
    original = merge()
    captured = capture_note_sources(state(), document=original)
    entry_source = next(source for source in captured.sources if source.key.kind == "entry")
    if selected:
        entry_source.data["source_note"] = "只存在于来源中的说明"
    before = captured.model_dump(mode="json")
    bounded, body = service_module()._bounded_update_input(
        captured, original, original.entries if selected else [],
        request(original, purpose="check", entry_ids=None if selected else []),
        system="检查当前有效约定与行动", budget=32000,
    )
    sent_source = next(item for item in json.loads(body)["sources"]["sources"] if item["key"]["kind"] == "entry")
    assert sent_source["data"] == entry_source.data
    assert sent_source["text"] == entry_source.text
    assert bounded.model_dump(mode="json") == before


def long_update_case():
    """The agreed scenario, extended by routine work and repeated old judgments."""
    from src.task_notes import TaskNotesDocument

    story = json.loads((Path(__file__).resolve().parents[3]
                        / "packages/shared-types/fixtures/task-note-agreements.json").read_text())
    original = {"run_id": "run-a", "messages": [
        {"id": "m1", "agent": "User", "text": story["messages"][0]["text"]},
        {"id": "m2", "agent": "Assistant", "text": "初始实现仍缺安装验证"},
    ]}
    entry = creation()
    entry["task_context"] = statement("看懂任务主线")
    entry["requirements"] = [{**statement(item["text"]), "state": "confirmed", "purpose": item["purpose"],
                              "applicability": {"kind": "task", "detail": None}}
                             for item in story["requirements"]]
    candidate = evolution_candidate()
    candidate["creates"] = [entry]
    candidate["evolution"]["overview"] = statement("看懂任务主线")
    for node in candidate["evolution"]["creates"]:
        node["report"] = evolution_report(summary=statement("看懂任务主线"),
                                           instruction=statement("保留未解问题"),
                                           remaining_questions=[statement("安装体验")],
                                           status="blocked" if node["kind"] == "branch" else "awaiting")
    document = service_module().merge_note_update(None, candidate, capture_note_sources(original), request())
    data = document.model_dump(mode="json")
    data["revision"] = 201
    for node in data["evolution"]["nodes"]:
        first = node["reports"][0]
        node["reports"] += [{**deepcopy(first), "created_revision": revision,
                             "status": "awaiting"} for revision in range(2, 202)]
    first = data["evolution"]["summaries"][0]
    data["evolution"]["summaries"] += [{**deepcopy(first), "created_revision": revision}
                                        for revision in range(2, 202)]
    old = TaskNotesDocument.model_validate(data)
    store._write_payload("run-a", {"document": old.model_dump(mode="json"), "observation_requests": {}})
    corrected, correction_id, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="long-correction", document_id=old.id, expected_revision=old.revision,
        text="不要把安装验证当成自动回归；保留原目标", sources=[], related_entry_ids=[],
        evolution_target={"node_id": old.evolution.nodes[1].id, "report_revision": 2},
    ))
    current = deepcopy(original)
    current["messages"] += [{"id": f"routine-{index}", "agent": "Assistant", "text": "常规步骤已执行，继续定位。" * 40}
                            for index in range(120)]
    current["messages"] += [{**story["messages"][3], "id": "late-correct"}]
    return current, corrected, correction_id


def cumulative_work_case():
    from src.task_notes import TaskNotesDocument

    current = {"run_id": "run-a", "messages": [
        {"id": "m1", "agent": "User", "text": "暂停仍需安装验证"},
        {"id": "m2", "agent": "Assistant", "turnId": "work-1", "text": "首次核查失败"},
        {"id": "m3", "agent": "Assistant", "turnId": "work-2", "text": "局部修复成功，安装仍未核验"},
    ]}
    candidate = evolution_candidate()
    candidate["evolution"]["creates"] = candidate["evolution"]["creates"][:2]
    candidate["evolution"]["creates"][1]["report"] = evolution_report(
        summary=statement("首次核查失败", "m2"), status="running",
    )
    original = service_module().merge_note_update(None, candidate, capture_note_sources(current), request())
    data = original.model_dump(mode="json")
    data["revision"] = 2
    data["evolution"]["nodes"][1]["reports"].append({
        **evolution_report(summary=statement("局部修复成功，安装仍未核验", "m3")),
        "created_revision": 2,
    })
    return current, TaskNotesDocument.model_validate(data)


def work_check_input(current, document, **changes):
    service = service_module()
    operation = request(document, purpose="check", **changes)
    captured = capture_note_sources(current, document=document, message_range=operation.range,
                                    entry_ids=operation.entry_ids)
    selected = service._selected_entries(document, operation)
    _, body = service._bounded_update_input(captured, document, selected, operation,
                                            system="", budget=100000)
    return json.loads(body)


def test_check_work_keeps_cumulative_sources_while_old_explanations_stay_compact():
    current, document = cumulative_work_case()
    before = deepcopy((current, document.model_dump()))
    body = work_check_input(current, document)
    work = body["check_work"]["items"][1]
    assert [r["created_revision"] for r in body["existing_evolution"]["nodes"][1]["reports"]] == [2]
    assert work["target"] == {"node_id": document.evolution.nodes[1].id, "report_revision": 2}
    assert work["report_count"] == 2
    assert work["known_turn_ids"] == ["work-1", "work-2"]
    assert work["known_turn_count"] == 2
    references = {source["reference_id"]: source["key"] for source in body["sources"]["sources"]}
    assert {references[ref]["message_id"] for ref in work["source_references"]} == {"m1", "m2", "m3"}
    assert work["unavailable_source_keys"] == []
    assert body["check_work"]["captured_turn_count"] == 2
    assert (current, document.model_dump()) == before
    assert work_check_input(current, document)["check_work"] == body["check_work"]


def test_check_work_deduplicates_turns_not_equal_text_or_shared_work():
    current, document = cumulative_work_case()
    current["messages"][2]["turnId"] = "work-1"
    current["messages"].append({"id": "m4", "agent": "Assistant", "text": "首次核查失败", "turnId": "work-3"})
    document.evolution.nodes[1].reports[-1].summary.sources += [
        document.evolution.nodes[1].reports[0].summary.sources[0],
        document.evolution.nodes[1].reports[0].summary.sources[0].model_copy(update={
            "key": document.evolution.nodes[1].reports[0].summary.sources[0].key.model_copy(update={"message_id": "m4"}),
        }),
    ]
    shared = document.evolution.nodes[1].model_copy(deep=True, update={"id": "work-shared"})
    document.evolution.nodes.append(shared)
    body = work_check_input(current, document)
    first, second = body["check_work"]["items"][1:]
    assert first["known_turn_ids"] == second["known_turn_ids"] == ["work-1", "work-3"]
    assert body["check_work"]["captured_turn_count"] == 2, "shared work counts do not sum to a session total"
    assert len(first["source_references"]) == 4


@pytest.mark.parametrize("tools_only", [False, True])
@pytest.mark.parametrize("second_execution, expected", [
    ("execution-1", ["execution-1"]),
    ("execution-2", ["execution-1", "execution-2"]),
    (None, ["execution-1", "work-2"]),
])
def test_check_work_counts_execution_not_supplemented_display_segments(tools_only, second_execution, expected):
    from src.task_notes import TaskNoteSourceRef

    current, document = cumulative_work_case()
    for message in current["messages"][1:]:
        message.update(
            executionTurnId="execution-1",
            contentBlocks=[{"id": f"block-{message['id']}", "kind": "tool",
                            "toolStepId": "same-call-id", "seq": 0}],
            toolSteps=[{"id": "same-call-id", "tool": "Bash", "kind": "execute",
                        "title": "核对", "status": "completed", "detail": "结果已保留"}],
        )
    current["messages"][2]["executionTurnId"] = second_execution
    capture = capture_note_sources(current, include_tool_results=True)
    refs = [TaskNoteSourceRef(key=source.key, excerpt=source.text)
            for source in capture.sources if source.key.kind == "tool"]
    document.evolution.nodes[1].reports[-1].summary.sources += refs
    before = deepcopy((current, document.model_dump()))
    if tools_only:
        # Budget selection may keep only tools. Do not require an omitted parent
        # message or replace the exact display-segment source key.
        offered = [{"key": source.key.model_dump(mode="json"), "data": source.data,
                    "reference_id": f"s{index}"} for index, source in enumerate(capture.sources)
                   if source.key.kind == "tool"]
        history = service_module()._check_work_history(document, request(document, purpose="check"))
        work_input = service_module()._check_work_input(history, offered)
    else:
        body = work_check_input(current, document)
        offered = body["sources"]["sources"]
        work_input = body["check_work"]
    work = work_input["items"][1]
    assert work["known_turn_ids"] == expected
    assert work["known_turn_count"] == work_input["captured_turn_count"] == len(expected)
    assert {source["key"]["turn_id"] for source in offered if source["key"]["kind"] == "tool"} == {"work-1", "work-2"}
    assert (current, document.model_dump()) == before


def test_check_work_preserves_missing_history_and_unknown_turns_without_expanding_range():
    current, document = cumulative_work_case()
    del current["messages"][2]["turnId"]
    body = work_check_input(current, document, range={"first_message_id": "m3", "last_message_id": "m3"})
    work = body["check_work"]["items"][1]
    assert work["known_turn_count"] is None
    assert work["known_turn_ids"] == []
    assert {key["message_id"] for key in work["unavailable_source_keys"]} == {"m1", "m2"}
    assert [key["message_id"] for key in work["sources_without_turn"]] == ["m3"]
    assert {source["key"].get("message_id") for source in body["sources"]["sources"]} == {"m3"}


def test_check_work_focus_does_not_borrow_later_report_or_other_work():
    current, document = cumulative_work_case()
    focus = {"node_id": document.evolution.nodes[1].id, "report_revision": 1}
    body = work_check_input(current, document, focus=focus)
    assert len(body["check_work"]["items"]) == 1
    work = body["check_work"]["items"][0]
    assert work["target"] == focus
    assert work["report_count"] == 1
    assert work["known_turn_ids"] == ["work-1"]


def test_organize_does_not_add_check_work_or_change_its_source_selection():
    current, document = cumulative_work_case()
    service = service_module()
    operation = request(document)
    capture = capture_note_sources(current, document=document)
    _, body = service._bounded_update_input(capture, document, [], operation, system="", budget=100000)
    assert "check_work" not in json.loads(body)


def test_entry_only_check_does_not_import_global_work():
    current, document = cumulative_work_case()
    assert "check_work" not in work_check_input(current, document, entry_ids=[])


def test_check_work_uses_one_turn_for_message_block_and_tool_mirrors():
    current, document = cumulative_work_case()
    current["messages"][0]["turnId"] = "user-only-not-execution"
    current["messages"][1].update(
        contentBlocks=[{"id": "tool-block", "kind": "tool", "toolStepId": "test-call", "seq": 0}],
        toolSteps=[{"id": "test-call", "tool": "Bash", "kind": "execute", "title": "局部回归",
                    "status": "failed", "detail": "首次核查失败"}],
    )
    current["messages"][2]["turnId"] = "work-1"
    captured = capture_note_sources(current, include_tool_results=True)
    from src.task_notes import TaskNoteSourceRef
    document.evolution.nodes[1].reports[0].summary.sources += [
        TaskNoteSourceRef(key=source.key, excerpt=source.text)
        for source in captured.sources if source.key.kind in {"tool", "block"}
    ]
    body = work_check_input(current, document)
    work = body["check_work"]["items"][1]
    assert work["known_turn_ids"] == ["work-1"]
    assert work["known_turn_count"] == body["check_work"]["captured_turn_count"] == 1
    assert work["sources_without_turn"] == []
    assert len(work["source_references"]) == 5


@pytest.mark.parametrize("purpose", ["organize", "check"])
def test_dense_long_material_uses_request_budget_and_preserves_instructions(purpose):
    from src.llm.context_usage import estimate_request_budget_tokens

    current = state()
    current["messages"][2:2] = [
        {"id": f"work-{i}", "agent": "Assistant", "text": "a b c d 约定\n" * 240}
        for i in range(16)
    ]
    before = deepcopy(current)
    captured = capture_note_sources(current)
    selected, body = service_module()._bounded_update_input(
        captured, None, [], request(purpose=purpose), system="核对原目标", budget=18000,
    )
    assert estimate_request_budget_tokens([
        {"role": "system", "content": "核对原目标"}, {"role": "user", "content": body},
    ], None) <= 18000
    assert selected.source_range.input_selection.omitted_source_count > 0
    messages = {source.key.message_id: source.text for source in selected.sources if source.key.kind == "message"}
    assert messages["m1"] == current["messages"][0]["text"]
    assert messages["m3"] == current["messages"][-1]["text"]
    assert current == before


@pytest.mark.parametrize("purpose", ["organize", "check"])
async def test_explicit_dense_scope_is_rejected_before_model_and_storage(purpose):
    current = state()
    current["messages"][1]["text"] = "a b c d " * 7000

    async def response(**kwargs):
        pytest.fail("Dense explicit material must be bounded before a paid request")

    router = router_for(response)
    for model, window in [("larger", 1000000), ("smaller", 4000), ("invalid-budget", -1)]:
        router.register_model(ModelSpec(id=model, name=model, api_model="glm-5.3", provider_id="custom",
                                        base_url="http://unused.invalid", context_window=window))
    router.register_model(ModelSpec(id="unsupported", name="unsupported", api_model="gemini-2.5",
                                    provider_id="opencode", base_url="http://unused.invalid", context_window=1000000))
    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(
            current, request(purpose=purpose, range={"first_message_id": "m1", "last_message_id": "m3"}),
            router=router, model_id="chosen",
        )
    assert error.value.detail["code"] == "MATERIAL_TOO_LARGE"
    assert error.value.detail["alternative_model_ids"] == ["larger"]
    assert store.load("run-a") is None


def test_check_work_count_and_references_use_final_budget_selection():
    current, document = cumulative_work_case()
    current["messages"].extend({"id": f"routine-{i}", "agent": "Assistant", "text": "普通步骤。" * 200,
                                "turnId": f"routine-turn-{i}"} for i in range(30))
    service = service_module()
    captured = capture_note_sources(current, document=document)
    operation = request(document, purpose="check")
    selected, raw = service._bounded_update_input(captured, document, [], operation, system="", budget=7000)
    body = json.loads(raw)
    assert selected.source_range.input_selection.omitted_source_count > 0
    source_by_reference = {source["reference_id"]: source for source in body["sources"]["sources"]}
    work = body["check_work"]["items"][1]
    assert work["known_turn_ids"] == ["work-1", "work-2"]
    assert {source_by_reference[ref]["key"].get("message_id") for ref in work["source_references"]} == {"m1", "m2", "m3"}
    offered_turns = {source["data"]["turnId"] for source in body["sources"]["sources"]
                     if source["key"]["kind"] == "message" and source["data"].get("agent") == "Assistant"}
    assert body["check_work"]["captured_turn_count"] == len(offered_turns) < 32
    assert work["unavailable_source_keys"] == []


async def test_long_update_selects_bounded_evidence_and_preserves_full_history():
    from src.llm.context_usage import estimate_request_budget_tokens

    current, old, correction_id = long_update_case()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"updates": [], "creates": [], "evolution": {
            "overview": statement("保留原目标", "late-correct"), "updates": [{
            "node_id": old.evolution.nodes[1].id,
            "report": evolution_report(summary=statement("保留原目标", "late-correct"),
                instruction=statement("保留原目标", "late-correct"), remaining_questions=[statement("安装体验")],
                observation_responses=[{"entry_id": correction_id, "response": {
                    "text": "保留原目标并继续核对安装验证", "basis": "inference", "sources": [{
                        "key": {"kind": "entry", "run_id": "run-a", "document_id": old.id, "entry_id": correction_id},
                        "excerpt": old.entries[-1].task_context.text,
                    }],
                }}]),
        }]}})

    router = router_for(response)
    result = await service_module().generate_note_update(current, request(old), router=router, model_id="chosen")
    assert len(calls) == 1
    assert estimate_request_budget_tokens(calls[0]["messages"], None) + 2048 <= 32000
    body = json.loads(calls[0]["messages"][1]["content"])
    included = [item["key"] for item in body["sources"]["sources"]]
    assert {"kind": "message", "run_id": "run-a", "message_id": "m1"} in included
    assert {"kind": "message", "run_id": "run-a", "message_id": "late-correct"} in included
    assert {"kind": "entry", "run_id": "run-a", "document_id": old.id, "entry_id": correction_id} in included
    schema = json.loads(calls[0]["messages"][0]["content"].split("输出 schema：\n", 1)[1])
    confirmations = schema["$defs"]["UserConfirmationSources"]["items"]["enum"]
    expected = [item["reference_id"] for item in body["sources"]["sources"]
                if item["key"].get("message_id") in {"m1", "late-correct"}
                or item["key"].get("entry_id") == correction_id]
    assert confirmations == expected, "selected User and manual sources keep their final request-local IDs"
    late = next(item for item in body["sources"]["sources"] if item["key"].get("message_id") == "late-correct")
    assert late["reference_id"] != f"source-{len(current['messages'])}", "the bounded input renumbers sources"
    nodes = body["existing_evolution"]["nodes"]
    assert {report["created_revision"] for report in nodes[1]["reports"]} == {2, 201}
    assert nodes[2]["reports"][0]["status"] == "blocked", "old failed path remains relevant context"
    assert len(body["existing_evolution"]["summaries"]) == 1
    selection = result.source_range.model_dump(mode="json")["input_selection"]
    assert selection["included_sources"] == included
    assert selection["omitted_source_count"] > 0 and selection["omitted_report_count"] > 0
    assert result.source_range.coverage == "partial" and result.source_range.limitations
    assert result.entries == old.entries
    assert result.evolution.summaries[:-1] == old.evolution.summaries
    assert result.evolution.summaries[-1].source_range.coverage == "partial"
    assert result.evolution.nodes[1].reports[:-1] == old.evolution.nodes[1].reports
    assert result.evolution.nodes[1].reports[-1].observation_responses[0].entry_id == correction_id
    assert result.evolution.nodes[1].reports[-1].status == "awaiting"
    assert result.evolution.nodes[0] == old.evolution.nodes[0] and result.evolution.nodes[2] == old.evolution.nodes[2]
    assert store.load("run-a") == result


async def test_long_update_cannot_cite_a_readable_but_unselected_source():
    current, old, _ = long_update_case()

    async def response(**kwargs):
        body = json.loads(kwargs["messages"][1]["content"])
        included = {item["key"].get("message_id") for item in body["sources"]["sources"]}
        missing = next(message for message in current["messages"] if message["id"] not in included)
        return json.dumps({"updates": [{"entry_id": old.entries[0].id, "feedback": [{
            **statement(missing["text"], missing["id"]), "intent": "unclear",
        }]}], "creates": []})

    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(current, request(old), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "INVALID_SUMMARY"
    assert error.value.__cause__.detail["code"] == "SOURCE_NOT_FOUND"
    assert store.load("run-a") == old


async def test_long_check_records_exact_included_sources_and_rejects_omitted_evidence():
    from src.llm.context_usage import estimate_request_budget_tokens

    current, old, _ = long_update_case()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        assert estimate_request_budget_tokens(kwargs["messages"], None) + 2048 <= 32000
        body = json.loads(kwargs["messages"][1]["content"])
        included = {item["key"].get("message_id") for item in body["sources"]["sources"]}
        missing = next(message for message in current["messages"] if message["id"] not in included)
        candidate = check_candidate()
        for field in ("conclusion", "agreement", "change", "impact", "next_step"):
            candidate["check"]["findings"][0][field]["sources"] = statement("安装体验", "m1")["sources"]
        candidate["check"]["findings"][0]["change"]["sources"] = statement(missing["text"], missing["id"])["sources"]
        return json.dumps(candidate)

    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(current, request(old, purpose="check"), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "INVALID_SUMMARY"
    assert error.value.__cause__.detail["code"] == "SOURCE_NOT_FOUND"
    selection = json.loads(calls[0]["messages"][1]["content"])["sources"]["source_range"]["input_selection"]
    assert len(calls) == 1 and selection["omitted_source_count"] > 0
    assert store.load("run-a") == old


async def test_required_long_input_over_budget_does_not_call_or_save():
    current, old, _ = long_update_case()
    current["messages"][-1]["text"] *= 2000
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return '{"updates": [], "creates": []}'

    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(current, request(old), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "MATERIAL_TOO_LARGE"
    assert calls == [] and store.load("run-a") == old


async def test_bounded_local_update_reads_only_chosen_range_and_cannot_rewrite_overview():
    current, old, _ = long_update_case()
    original = deepcopy(current)
    calls = []

    async def response(**kwargs):
        calls.append(json.loads(kwargs["messages"][1]["content"]))
        return '{"updates": [], "creates": []}'

    local = {"first_message_id": "late-correct", "last_message_id": "late-correct"}
    result = await service_module().generate_note_update(
        current, request(old, range=local), router=router_for(response), model_id="chosen",
    )
    body = calls[0]
    messages = [item["key"]["message_id"] for item in body["sources"]["sources"] if item["key"]["kind"] == "message"]
    assert messages == ["late-correct"]
    assert body["sources"]["current_reference"] is None
    assert body["partial_update"] is True
    assert result.source_range.input_selection.requested_range.model_dump() == local
    assert result.evolution == old.evolution and current == original

    async def global_response(**kwargs):
        return json.dumps({"updates": [], "creates": [], "evolution": {
            "overview": statement("保留原目标", "late-correct"),
        }})

    with pytest.raises(TaskNoteError, match="局部"):
        await service_module().generate_note_update(
            current, request(result, request_id="local-global", range=local),
            router=router_for(global_response), model_id="chosen",
        )
    assert store.load("run-a") == result


async def test_bounded_sources_preserve_distinct_feedback_and_failed_tool_evidence():
    current, old, _ = long_update_case()
    failed = {"id": "failed-message", "agent": "Assistant", "text": "", "turnId": "fail-turn",
              "toolSteps": [{"id": "fail-call", "tool": "Bash", "kind": "execute",
                             "status": "failed", "detail": "旧修复路径失败"}]}
    current["messages"].insert(2, failed)
    current["messages"].insert(3, {**current["messages"][-1], "id": "prior-correct"})
    calls = []

    async def response(**kwargs):
        calls.append(json.loads(kwargs["messages"][1]["content"]))
        return '{"updates": [], "creates": []}'

    await service_module().generate_note_update(current, request(old), router=router_for(response), model_id="chosen")
    keys = [source["key"] for source in calls[0]["sources"]["sources"]]
    assert {"kind": "message", "run_id": "run-a", "message_id": "prior-correct"} in keys
    assert {"kind": "message", "run_id": "run-a", "message_id": "late-correct"} in keys
    assert {"kind": "tool", "run_id": "run-a", "turn_id": "fail-turn", "tool_id": "fail-call"} in keys


@pytest.mark.parametrize("layout", ["turn", "legacy", "block"])
async def test_bounded_check_preserves_execution_evidence_with_its_context(layout):
    """A short completion report cannot outlive the actual qualified result."""
    current = state()
    result_text = "原始检查明细\n" * 700 + "中段反证：仅局部通过，安装未核验。\n" + "保留范围说明\n" * 700
    step = {"id": "observed-call", "tool": "Bash", "kind": "execute", "status": "completed",
            "arguments": {"command": "verify"}, "result": {"status": "full", "text": result_text}}
    work = {"id": "observed-message", "agent": "Assistant", "text": "已完成本段检查", "toolSteps": [step]}
    if layout == "turn":
        work["turnId"] = "observed-turn"
    if layout == "block":
        work["contentBlocks"] = [{"id": "observed-block", "kind": "tool", "toolStepId": step["id"],
                                  "text": "检查已返回"}]
    current["messages"].insert(1, work)
    current["messages"][2:2] = [{"id": f"noise-{i}", "agent": "Assistant", "text": "常规过程。" * 300}
                               for i in range(24)]
    before = deepcopy(current)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        body = json.loads(kwargs["messages"][1]["content"])
        sources = body["sources"]["sources"]
        evidence = next((source for source in sources if
                         source["key"].get("tool_id") == "observed-call" or
                         source["key"].get("block_id") == "observed-block" or
                         (layout == "legacy" and source["key"].get("message_id") == "observed-message")), None)
        assert evidence is not None, "completed tools can contain counterevidence and are not routine prose"
        offered_text = (evidence["data"]["tool"]["result"]["text"] if layout == "block" else evidence["text"])
        assert result_text in offered_text
        assert any(source["key"].get("message_id") == "observed-message" for source in sources)
        assert all(any(source["key"].get("message_id") == key for source in sources) for key in ("m1", "m3"))
        assert body["sources"]["source_range"]["input_selection"]["omitted_source_count"] > 0
        return json.dumps({"check": {"findings": [], "unknowns": []}})

    result = await service_module().generate_note_update(
        current, request(purpose="check"), router=router_for(response), model_id="chosen",
    )
    assert len(calls) == 1 and current == before
    assert result.checks[-1].source_range.coverage == "partial"
    assert store.load("run-a") == result


async def test_full_check_keeps_proposal_context_when_model_window_fits():
    # Real-history counterexample: keeping "其他的同意" is not enough if the
    # earlier proposal is removed merely because it is an assistant message.
    current = state()
    current["messages"][1:2] = [
        {"id": "proposal", "agent": "Assistant", "text": "消费者可并行验证，但不能据此宣称自动整理可用。" * 400},
        {"id": "agreement", "agent": "User", "text": "其他的同意，现在开始。"},
        *[{"id": f"work-{index}", "agent": "Assistant", "text": "常规阅读过程。" * 180}
          for index in range(30)],
    ]
    calls = []

    async def response(**kwargs):
        body = json.loads(kwargs["messages"][1]["content"])
        calls.append(body)
        ids = {row["key"].get("message_id") for row in body["sources"]["sources"]}
        assert {"proposal", "agreement"} <= ids, "the approval's object must remain readable"
        return json.dumps({"check": {"findings": [], "unknowns": []}})

    router = router_for(response)
    router.register_model(replace(router.resolve_for_model("chosen")[0], context_window=128000))
    await service_module().generate_note_update(current, request(purpose="check"), router=router, model_id="chosen")
    assert len(calls) == 1


async def test_bounded_check_selects_all_parts_of_a_referenced_turn():
    current, old, _ = long_update_case()
    # The saved report references m2; its other parts must not be silently lost.
    old.entries[0].task_context = type(old.entries[0].task_context).model_validate(statement("初始实现仍缺安装验证", "m2"))
    store._write_payload("run-a", {"document": old.model_dump(mode="json"), "observation_requests": {}})
    current["messages"][1]["turnId"] = "same-work"
    current["messages"].insert(2, {"id": "scope-of-work", "agent": "Assistant", "turnId": "same-work",
                                  "text": "限定：所称完成只是一次本地读取，未做安装验证。" * 150})
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        sources = json.loads(kwargs["messages"][1]["content"])["sources"]["sources"]
        ids = {source["key"].get("message_id") for source in sources}
        assert {"m2", "scope-of-work"} <= ids
        return json.dumps({"check": {"findings": [], "unknowns": []}})

    await service_module().generate_note_update(current, request(old, purpose="check"),
                                               router=router_for(response), model_id="chosen")
    assert len(calls) == 1


async def test_check_cannot_drop_oversized_execution_result_to_report_success():
    old = merge()
    store.save(old, None, 0)
    before = store.record_path("run-a").read_bytes()
    current = state()
    current["messages"].insert(1, {
        "id": "large-result", "agent": "Assistant", "turnId": "large-work", "text": "已完成检查",
        "toolSteps": [{"id": "large-call", "tool": "Bash", "status": "completed",
                       "result": {"status": "full", "text": "仍有待核对项。" * 6000}}],
    })
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"check": {"findings": [], "unknowns": []}})

    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(
            current, request(old, purpose="check"), router=router_for(response), model_id="chosen",
        )
    assert error.value.detail["code"] == "MATERIAL_TOO_LARGE"
    assert not calls and store.record_path("run-a").read_bytes() == before
    # Explicitly checking another range must not pull excluded execution back in.
    result = await service_module().generate_note_update(
        current, request(old, purpose="check", range={"first_message_id": "m3", "last_message_id": "m3"}),
        router=router_for(response), model_id="chosen",
    )
    sent = json.loads(calls[0]["messages"][1]["content"])["sources"]["sources"]
    assert not any(source["key"]["kind"] == "tool" for source in sent)
    assert result.entries == old.entries and len(calls) == 1


@pytest.mark.parametrize("purpose", ["organize", "check"])
async def test_input_deduplicates_tool_mirrors_by_identity_not_by_text(purpose):
    current = state()
    for index, detail in enumerate(["旧结果", "最终失败结果"]):
        current["messages"].append({"id": f"tool-mirror-{index}", "agent": "Assistant", "text": "",
            "turnId": "same-turn", "toolSteps": [{"id": "same-call", "tool": "Bash", "kind": "execute",
                                                   "status": "failed", "detail": detail}]})
    calls = []

    async def response(**kwargs):
        calls.append(json.loads(kwargs["messages"][1]["content"]))
        return json.dumps(organization_candidate() if purpose == "organize" else {"check": {"findings": [], "unknowns": []}})

    result = await service_module().generate_note_update(current, request(purpose=purpose), router=router_for(response), model_id="chosen")
    tools = [source for source in calls[0]["sources"]["sources"] if source["key"]["kind"] == "tool"]
    assert len(tools) == 1 and tools[0]["data"]["detail"] == "最终失败结果"
    assert len(result.source_range.input_selection.included_sources) == len(calls[0]["sources"]["sources"])


async def test_explicit_long_range_is_not_silently_cut_down_to_fit():
    current, old, _ = long_update_case()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return '{"updates": [], "creates": []}'

    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(current, request(old, range={
            "first_message_id": "m1", "last_message_id": "late-correct",
        }), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "MATERIAL_TOO_LARGE"
    assert calls == [] and store.load("run-a") == old


async def test_late_response_after_cancellation_cannot_save():
    started = asyncio.Event()
    async def response(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            return json.dumps({"updates": [], "creates": [creation()]})
    job = asyncio.create_task(service_module().generate_note_update(
        state(), request(), router=router_for(response), model_id="chosen",
    ))
    await asyncio.wait_for(started.wait(), 1)
    job.cancel()
    with pytest.raises(asyncio.CancelledError):
        await job
    assert store.load("run-a") is None


async def test_saved_request_survives_observation_backup_and_restore():
    calls = []
    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(organization_candidate())
    router = router_for(response)
    service = service_module()
    saved = await service.generate_note_update(state(), request(), router=router, model_id="chosen")
    current, _, _ = store.append_observation("run-a", TaskNoteObservationRequest(
        request_id="manual", document_id=saved.id, expected_revision=saved.revision,
        text="人验仍缺", sources=[], related_entry_ids=[],
    ))
    archive = store.snapshot_for_recovery("run-a")
    store.clear_active("run-a")
    store.restore_recovery("run-a", archive)
    assert await service.generate_note_update(state(), request(), router=router, model_id="chosen") == current
    assert len(calls) == 1


async def test_failed_disk_replace_keeps_previous_bytes_and_request_receipt(monkeypatch):
    old = merge(candidate=organization_candidate())
    store.save(old, None, 0)
    original_bytes = store.record_path("run-a").read_bytes()
    async def response(**kwargs):
        return '{"updates": [], "creates": []}'
    def fail(*args):
        raise OSError("disk full")
    monkeypatch.setattr(Path, "replace", fail)
    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(state(), request(old, "second"), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "STORAGE_FAILED"
    assert store.record_path("run-a").read_bytes() == original_bytes
    assert store.update_result("run-a", request(old, "second")) is None


@pytest.mark.parametrize("model_id", ["", "not-configured"])
async def test_missing_model_never_uses_default(model_id):
    async def response(**kwargs):
        pytest.fail("must not call the fallback model")
    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(state(), request(), router=router_for(response), model_id=model_id)
    assert error.value.detail["code"] == "MODEL_UNAVAILABLE"
    assert store.load("run-a") is None


async def test_capture_is_fixed_and_does_not_accept_facts_arriving_during_generation():
    original = state()
    async def response(**kwargs):
        original["messages"].append({"id": "late", "agent": "User", "text": "人验通过"})
        entry = creation()
        entry["feedback"] = [{**statement("人验通过", "late"), "intent": "confirm_result"}]
        return json.dumps({"updates": [], "creates": [entry]})
    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(original, request(), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "INVALID_SUMMARY"
    assert store.load("run-a") is None


def test_report_publication_is_not_a_passed_execution():
    source = state()
    source["messages"].append({
        "id": "report", "agent": "Assistant", "turnId": "turn-report",
        "text": "", "toolSteps": [{"id": "report-tool", "tool": "submit_verification",
        "status": "completed", "detail": "all passed"}],
    })
    entry = creation()
    entry["evidence"] = [{"id": "fake-check", "text": "测试通过", "basis": "inference",
        "kind": "tool_result", "scope": "安装测试", "outcome": "passed", "sources": [{
            "key": {"kind": "tool", "run_id": "run-a", "turn_id": "turn-report", "tool_id": "report-tool"},
            "excerpt": "all passed",
        }]}]
    with pytest.raises(TaskNoteError):
        service_module().merge_note_update(None, {"updates": [], "creates": [entry]}, capture_note_sources(source), request())


def test_conflicting_new_attempt_ids_are_rejected():
    entry = creation()
    attempt = {**statement(), "id": "attempt", "result": "失败", "failure_reason": None, "evidence_ids": []}
    entry["attempts"] = [attempt, {**attempt, "result": "成功"}]
    with pytest.raises(TaskNoteError):
        merge(candidate={"updates": [], "creates": [entry]})


def test_feedback_action_evidence_story_keeps_failures_and_reopens_in_place():
    from src.task_notes import TaskNotesDocument
    sample_path = Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/task-notes.json"
    sample = json.loads(sample_path.read_text())
    previous = TaskNotesDocument.model_validate(sample["document"])
    sources = sample["input"]
    sources["messages"].append({"id": "reopened", "agent": "User", "text": "安装后暂停仍停不下来"})
    feedback = {**statement("安装后暂停仍停不下来", "reopened"), "intent": "issue"}
    evidence = {**statement("安装后暂停仍停不下来", "reopened"), "id": "user-recheck",
                "kind": "user_report", "scope": "安装应用暂停", "outcome": "failed"}
    review = {**statement("安装后暂停仍停不下来", "reopened"), "state": "reopened",
              "evidence_ids": ["user-recheck"], "remaining_questions": [statement("安装后暂停仍停不下来", "reopened")],
              "next_steps": [{**statement("安装后暂停仍停不下来", "reopened"), "kind": "execute"}]}
    candidate = {"updates": [{"entry_id": "issue-stop", "feedback": [feedback],
                              "evidence": [evidence], "reviews": [review]}], "creates": []}
    updated = service_module().merge_note_update(previous, candidate, capture_note_sources(sources), request(previous))
    old, new = previous.entries[0], updated.entries[0]
    assert new.id == old.id and new.requirements == old.requirements
    assert new.attempts == old.attempts  # failed A and successful B both survive
    assert new.evidence[:-1] == old.evidence
    assert new.reviews[:-1] == old.reviews and new.reviews[-1].state == "reopened"


async def test_continuous_updates_keep_feedback_scope_and_verification_history():
    """Deterministic candidates test persistence, not a model's interpretation."""
    fixture = Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/task-notes.json"
    sample = json.loads(fixture.read_text())
    source = sample["input"]
    source["messages"].append({
        "id": "mixed", "agent": "User", "text": "配色方案可以，暂停还是不行，先只补安装验证",
    })
    entry = {key: value for key, value in sample["document"]["entries"][0].items()
             if key in EntryCreate.model_fields}
    entry["feedback"].extend([
        {**statement("配色方案可以", "mixed"), "intent": "accept_plan"},
        {**statement("暂停还是不行", "mixed"), "intent": "issue"},
    ])
    entry["reviews"] = [{
        **statement("先只补安装验证", "mixed"), "state": "needs_check",
        "evidence_ids": ["e-pass"],
        "remaining_questions": [statement("暂停还是不行", "mixed")],
        "next_steps": [{**statement("先只补安装验证", "mixed"), "kind": "execute"}],
    }]
    candidate = organization_candidate(entry)
    inputs = []

    async def response(**kwargs):
        inputs.append(json.loads(kwargs["messages"][1]["content"]))
        return json.dumps(candidate, ensure_ascii=False)

    router = router_for(response)
    service = service_module()
    original = await service.generate_note_update(source, request(), router=router, model_id="chosen")
    saved = store.load("run-a")
    assert saved == original
    first = saved.entries[0]
    assert [item.intent for item in first.feedback[-2:]] == ["accept_plan", "issue"]
    assert first.reviews[-1].state == "needs_check"
    assert first.attempts[0].failure_reason is None
    assert [item.outcome for item in first.evidence] == ["reported", "failed", "passed"]

    # Neither schema nor persistence may turn the Assistant's claim into human proof.
    candidate = {"updates": [{"entry_id": first.id, "evidence": [{
        **statement("修好了", "m-claim"), "id": "fake-human",
        "kind": "human_check", "scope": "安装暂停", "outcome": "passed",
    }]}], "creates": []}
    with pytest.raises(TaskNoteError) as error:
        await service.generate_note_update(source, request(saved, "bad-claim"), router=router, model_id="chosen")
    assert error.value.detail["code"] == "INVALID_SUMMARY"
    assert store.load("run-a") == saved
    assert len(inputs) == 2  # no hidden repair/retry call

    for index, (message_id, text, kind, outcome, review_state) in enumerate([
        ("checked", "我在安装应用核验了，暂停确实停止了", "human_check", "passed", "resolved"),
        ("recurred", "重启后暂停又停不下来，请检查恢复路径", "user_report", "failed", "reopened"),
    ], start=2):
        source["messages"].append({"id": message_id, "agent": "User", "text": text})
        review = {**statement(text, message_id), "state": review_state,
                  "evidence_ids": [message_id], "remaining_questions": [], "next_steps": []}
        if review_state == "reopened":
            review["remaining_questions"] = [statement("重启后暂停又停不下来", message_id)]
            review["next_steps"] = [{**statement("请检查恢复路径", message_id), "kind": "execute"}]
        candidate = {"updates": [{"entry_id": first.id,
            "feedback": [{**statement(text, message_id), "intent": "confirm_result" if outcome == "passed" else "issue"}],
            "evidence": [{**statement(text, message_id), "id": message_id, "kind": kind,
                          "scope": "安装应用暂停", "outcome": outcome}],
            "reviews": [review],
        }], "creates": []}
        previous = saved
        scoped_request = request(saved, f"update-{index}", range={
            "first_message_id": message_id, "last_message_id": message_id,
        })
        saved = await service.generate_note_update(source, scoped_request, router=router, model_id="chosen")
        assert store.load("run-a") == saved
        assert saved.entries[0].id == first.id
        assert saved.entries[0].requirements == first.requirements
        assert saved.entries[0].attempts == first.attempts
        assert saved.entries[0].evidence[:-1] == previous.entries[0].evidence
        assert saved.entries[0].reviews[:-1] == previous.entries[0].reviews
        assert saved.entries[0].reviews[-1].state == review_state
        assert inputs[-1]["existing_entries"] == [previous.entries[0].model_dump(mode="json")]
        assert inputs[-1]["sources"]["source_range"]["first_message_id"] == message_id
    assert [review.state for review in saved.entries[0].reviews] == ["needs_check", "resolved", "reopened"]
    assert saved.revision == 3 and len(inputs) == 4


async def test_wallet_budget_rejection_keeps_403_and_is_not_retryable():
    calls = []
    async def response(**kwargs):
        calls.append(kwargs)
        raise RuntimeError("LLM API error 403: 预扣额度超过当前 API 钱包；这不是 API Key 失效。")
    with pytest.raises(TaskNoteError) as error:
        await service_module().generate_note_update(state(), request(), router=router_for(response), model_id="chosen")
    assert error.value.detail["code"] == "BUDGET_LIMITED"
    assert error.value.status == 403 and error.value.detail["retryable"] is False
    assert len(calls) == 1 and store.load("run-a") is None


@pytest.mark.parametrize("change", ["replace", "move", "delete"])
async def test_note_update_pins_model_before_scheduled_execution(change):
    service = service_module()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(organization_candidate())

    router = router_for(response)
    accepted = router._models["chosen"]
    task = service.start_note_update(
        state(), request(model_id="chosen"),
        router_factory=lambda: router, check_current=lambda: None,
    )
    # No await: the operation is accepted, but its coroutine has not started.
    if change in {"replace", "move"}:
        router.register_model(replace(
            accepted, api_model="gpt-4o", base_url="https://replacement.invalid" if change == "move" else accepted.base_url,
            context_window=64000, max_output_tokens=4096,
        ))
    else:
        router._models.pop("chosen")
    router.set_api_key("custom", "rotated-test-only")
    if change == "move":
        with pytest.raises(TaskNoteError, match="模型服务地址") as failure:
            await task
        assert failure.value.status == 409 and failure.value.detail["retryable"] is False
        assert calls == [] and store.load("run-a") == None
        return
    saved = await task
    assert len(calls) == 1
    assert calls[0]["api_model"] == accepted.api_model
    assert calls[0]["base_url"] == accepted.base_url
    assert calls[0]["context_window"] == accepted.context_window
    assert calls[0]["max_tokens"] == accepted.max_output_tokens
    assert calls[0]["api_key"] == "rotated-test-only"
    assert store.load("run-a") == saved


@pytest.mark.parametrize("change", ["replace", "move", "delete"])
async def test_note_check_keeps_preflight_model_across_document_capture(change, monkeypatch):
    from threading import Event

    service = service_module()
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(check_candidate())

    router = router_for(response)
    accepted = router._models["chosen"]
    entered, release = Event(), Event()
    capture = service.capture_check_documents

    def capture_after_release(*args, **kwargs):
        entered.set()
        assert release.wait(3), "The test must release document capture"
        return capture(*args, **kwargs)

    monkeypatch.setattr(service, "capture_check_documents", capture_after_release)
    task = asyncio.create_task(service.generate_note_update(
        state(), request(original, model_id="chosen", purpose="check"),
        router=router, model_id="chosen",
    ))
    try:
        assert await asyncio.to_thread(entered.wait, 1)
        if change in {"replace", "move"}:
            router.register_model(replace(
                accepted, api_model="gpt-4o", base_url="https://replacement.invalid" if change == "move" else accepted.base_url,
                context_window=64000, max_output_tokens=4096,
            ))
        else:
            router._models.pop("chosen")
        router.set_api_key("custom", "rotated-test-only")
    finally:
        release.set()
    if change == "move":
        with pytest.raises(TaskNoteError, match="模型服务地址") as failure:
            await task
        assert failure.value.status == 409 and failure.value.detail["retryable"] is False
        assert calls == [] and store.load("run-a") == original
        return
    saved = await task
    assert len(calls) == 1
    assert calls[0]["api_model"] == accepted.api_model
    assert calls[0]["base_url"] == accepted.base_url
    assert calls[0]["context_window"] == accepted.context_window
    assert calls[0]["max_tokens"] == accepted.max_output_tokens
    assert calls[0]["api_key"] == "rotated-test-only"
    assert store.load("run-a") == saved
