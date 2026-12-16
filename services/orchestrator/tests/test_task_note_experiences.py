"""Experience candidates are not saved facts, rules or executable packages."""

import asyncio
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from src import task_notes_service as service, task_notes_store as store
from src.task_notes import TaskNoteError, TaskNoteExperience, TaskNoteSourceRef, TaskNoteUpdateRequest
from src.task_notes_sources import capture_note_sources
from test_task_notes_service import router_for


FIXTURES = Path(__file__).parents[3] / "packages/shared-types/fixtures"


def example():
    return json.loads((FIXTURES / "task-note-experience.json").read_text())


def generated_example(reference_id="source-1"):
    candidate = example()
    candidate["sources"] = [reference_id]
    return candidate


def setup_record():
    state = json.loads((FIXTURES / "task-note-agreements.json").read_text())
    ref = example()["sources"]
    statement = {"text": ref[0]["excerpt"], "sources": ref, "basis": "source"}
    document = service.merge_note_update(None, {"updates": [], "creates": [{
        "title": "保持验收边界", "task_context": statement,
        "requirements": [{**statement, "state": "confirmed", "purpose": "constraint"}],
        "feedback": [], "attempts": [], "evidence": [], "reviews": [], "relations": [],
    }]}, capture_note_sources(state), TaskNoteUpdateRequest(
        request_id="initial", document_id=None, expected_revision=0, range=None, entry_ids=None,
    ))
    store.save(document, None, 0)
    material = TaskNoteExperience(selection_id="chosen", origin="user_selection", text=statement["text"], sources=ref,
                                  context={"kind": "live", "run_id": state["run_id"], "document_id": document.id, "revision": document.revision})
    return state, document, material


def extract_request(document, material, **changes):
    from src.task_notes import TaskNoteExperienceExtractRequest

    return TaskNoteExperienceExtractRequest(request_id="extract", model_id="chosen", document_id=document.id,
                                            expected_revision=document.revision, experience=material, **changes)


async def test_extraction_selects_fixed_sources_without_regenerating_quotes_or_identity():
    state, document, material = setup_record()
    original = material.sources[0]
    # Identical words from another speaker must not be matched by text.
    state["messages"].insert(0, {"id": "other-speaker", "agent": "研究专家", "text": original.excerpt})
    next(message for message in state["messages"] if message["id"] == "correct")["text"] += "\n未选择的其余正文"
    other = TaskNoteSourceRef(key={"kind": "message", "run_id": state["run_id"], "message_id": "other-speaker"},
                              excerpt=original.excerpt)
    selected = material.model_copy(update={"sources": [original, other]})
    fixed_before = selected.model_dump(mode="json")
    calls = []
    candidate = example()
    candidate["sources"] = ["source-2"]
    candidate["content"]["result"] = {"text": "研究专家提出相同的验收边界。", "sources": ["source-1"], "basis": "source"}

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"candidates": [candidate], "reason": None})

    result = await service.generate_note_experiences(state, extract_request(document, selected), router=router_for(response))
    assert len(calls) == 1
    sent = json.loads(calls[0]["messages"][1]["content"])["experience"]["sources"]
    assert [(item["reference_id"], item["key"]["message_id"]) for item in sent] == [
        ("source-1", "other-speaker"), ("source-2", "correct"),
    ]
    assert result.candidates[0].sources == [original]
    assert result.candidates[0].content.result.sources == [other]
    assert result.candidates[0].sources[0].excerpt == original.excerpt
    assert "未选择的其余正文" not in result.model_dump_json()
    assert "reference_id" not in result.model_dump_json()
    assert selected.model_dump(mode="json") == fixed_before
    assert store.load(state["run_id"]) == document


@pytest.mark.parametrize("fenced", [False, True])
async def test_extraction_returns_concrete_candidate_without_saving_or_executing(fenced):
    state, document, material = setup_record()
    before = store.record_path(state["run_id"]).read_bytes()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        text = json.dumps({"candidates": [generated_example()], "reason": None})
        return f"```json\n{text}\n```" if fenced else text

    result = await service.generate_note_experiences(state, extract_request(document, material), router=router_for(response))
    assert len(calls) == 1
    assert calls[0]["prefer_json"] is True
    assert result.candidates[0].content.body.startswith("1. 保留原目标")
    assert result.candidates[0].sources == material.sources
    assert result.candidates[0].correction is None, "experience reuse is not an instruction to correct the source task"
    assert store.load(state["run_id"]) == document
    assert store.record_path(state["run_id"]).read_bytes() == before
    sent = json.loads(calls[0]["messages"][1]["content"])
    assert sent["experience"]["text"] == material.text
    assert sent["saved_requirements"]["items"], "selected experience must retain the saved constraints"
    assert "最多三项" in calls[0]["messages"][0]["content"]
    instructions = calls[0]["messages"][0]["content"]
    assert "输入、目的、允许动作、边界与交付形式" in instructions
    assert "具体场景或关键节点 → 必要动作 → 完成证据" in instructions
    assert "不要求重复规划或全量检查" in instructions
    assert "不加 Markdown 代码围栏" in instructions
    assert "字符串中的引号、换行和反斜杠必须按 JSON 转义" in instructions
    assert "先核对动作是否发生" in instructions
    assert "阶段结束不证明此前发生过约束外溢" in instructions


async def test_extraction_keeps_record_identity_out_of_reuse_advice_input():
    from src.task_notes import TaskNoteExperienceReference

    state, document, material = setup_record()
    path = "docs/交付证据核对单.md"
    excerpt = f"复用现有 {path}，只补尚缺的验证。"
    message = next(item for item in state["messages"] if item["id"] == "correct")
    message["text"] += "\n" + excerpt
    selected = material.model_copy(update={
        "text": excerpt,
        "sources": [material.sources[0].model_copy(update={"excerpt": excerpt})],
        "reference": TaskNoteExperienceReference(
            run_id=state["run_id"], document_id=document.id,
            experience_id="saved-material", revision=1,
        ),
    })
    original = selected.model_dump(mode="json")
    candidate = generated_example()
    candidate["content"]["recommendation"]["location"] = path
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"candidates": [candidate], "reason": None})

    result = await service.generate_note_experiences(
        state, extract_request(document, selected), router=router_for(response),
    )
    sent = json.loads(calls[0]["messages"][1]["content"])
    assert not {"context", "selection_id", "reference"} & sent["experience"].keys()
    assert "document_id" not in sent["saved_requirements"]
    assert document.id not in calls[0]["messages"][1]["content"]
    assert sent["experience"]["text"] == excerpt
    assert sent["experience"]["sources"][0]["excerpt"] == excerpt
    assert sent["saved_requirements"]["revision"] == document.revision
    assert sent["saved_requirements"]["items"]
    assert result.candidates[0].content.recommendation.location == path
    assert result.candidates[0].context == selected.context
    assert result.candidates[0].sources == selected.sources
    assert selected.model_dump(mode="json") == original
    assert len(calls) == 1 and store.load(state["run_id"]) == document


async def test_extraction_labels_saved_requirements_without_overruling_later_selected_changes():
    from test_task_note_requirements import initial

    state = json.loads((FIXTURES / "task-note-agreements.json").read_text())
    first_state = {**state, "messages": state["messages"][:1]}
    document = service.merge_note_update(None, initial(), capture_note_sources(first_state), TaskNoteUpdateRequest(
        request_id="initial", document_id=None, expected_revision=0, range=None, entry_ids=None,
    ))
    store.save(document, None, 0)
    sources = [TaskNoteSourceRef.model_validate({
        "key": {"kind": "message", "run_id": state["run_id"], "message_id": message["id"]},
        "excerpt": message["text"],
    }) for message in state["messages"] if message.get("text")]
    material = TaskNoteExperience(selection_id="later-changes", origin="user_selection", text="核对目标变更与旧验收的适用范围",
                                  sources=sources, context={"kind": "live", "run_id": state["run_id"],
                                      "document_id": document.id, "revision": document.revision})
    calls = []
    before = store.record_path(state["run_id"]).read_bytes()

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"candidates": [], "reason": "旧验收是否适用于新目标仍需核对。"})

    await service.generate_note_experiences(state, extract_request(document, material), router=router_for(response))
    sent = json.loads(calls[0]["messages"][1]["content"])
    assert "effective_requirements" not in sent, "saved requirements are not a claim about the latest selected conversation"
    raw_saved = {**sent["saved_requirements"], "items": [
        {**item, "sources": [{field: ref[field] for field in ("key", "excerpt")} for ref in item["sources"]]}
        for item in sent["saved_requirements"]["items"]
    ]}
    assert raw_saved == {
        "revision": document.revision,
        "source_range": document.source_range.model_dump(mode="json", exclude={"input_selection", "compactions"}),
        "items": [item.model_dump(mode="json") for item in service._current_requirements(document.entries)],
    }
    assert [{field: item[field] for field in ("key", "excerpt")} for item in sent["experience"]["sources"]] == [
        source.model_dump(mode="json") for source in sources
    ]
    assert "source_context" not in sent, "actor and excerpt must be readable together, not joined by the model"
    replacement = next(item for item in sent["experience"]["sources"] if item["key"]["message_id"] == "replace")
    assert replacement["context"]["agent"] == "User"
    old_source = sent["saved_requirements"]["items"][0]["sources"][0]
    assert old_source["context"]["agent"] == "User"
    assert old_source["context"]["message_index"] < replacement["context"]["message_index"]
    assert len(calls) == 1 and store.record_path(state["run_id"]).read_bytes() == before


@pytest.mark.parametrize("confirmation_retained", [True, False])
async def test_extraction_can_order_historical_question_and_later_saved_confirmation(confirmation_retained):
    state, document, material = setup_record()
    question = {"id": "z-historical-question", "agent": "User", "text": "首版是否手动触发？"}
    state["messages"].insert(0, question)
    confirmation = next(message for message in state["messages"] if message["id"] == "correct")
    confirmation.update(time="2026-09-08T06:20:00Z")
    confirmation["text"] += "\n未选择的后续讨论正文"
    selected = material.model_copy(update={"text": question["text"], "sources": [TaskNoteSourceRef(
        key={"kind": "message", "run_id": state["run_id"], "message_id": question["id"]}, excerpt=question["text"],
    )]})
    if not confirmation_retained:
        state["messages"].remove(confirmation)
    before = store.record_path(state["run_id"]).read_bytes()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"candidates": [generated_example("source-2" if confirmation_retained else "source-1")], "reason": None})

    result = await service.generate_note_experiences(state, extract_request(document, selected), router=router_for(response))
    sent = json.loads(calls[0]["messages"][1]["content"])
    saved_source = sent["saved_requirements"]["items"][0]["sources"][0]
    selected_source = sent["experience"]["sources"][0]
    assert selected_source["context"] == {"agent": "User", "message_index": 0}
    assert {field: saved_source[field] for field in ("key", "excerpt")} == material.sources[0].model_dump(mode="json")
    if confirmation_retained:
        assert result.candidates[0].sources == material.sources
        assert saved_source["reference_id"] == "source-2"
        assert saved_source["context"] == {"agent": "User", "time": "2026-09-08T06:20:00Z", "message_index": 4}
        assert saved_source["limitations"] == []
    else:
        assert "reference_id" not in saved_source
        assert saved_source["context"] is None
        assert saved_source["limitations"] == ["原来源当前不可定位，无法核对说话人和时序"]
    assert "未选择的后续讨论正文" not in calls[0]["messages"][1]["content"]
    schema = json.loads(calls[0]["messages"][0]["content"].split("输出 schema：\n", 1)[1])
    assert schema["$defs"]["_ExperienceCandidate"]["properties"]["sources"]["items"]["enum"] == (
        ["source-1", "source-2"] if confirmation_retained else ["source-1"]
    )
    assert len(calls) == 1 and store.record_path(state["run_id"]).read_bytes() == before


@pytest.mark.parametrize("include_tool", [False, True])
async def test_extraction_output_schema_only_offers_fixed_admitted_sources(include_tool):
    from jsonschema import Draft202012Validator

    state, document, material = setup_record()
    if include_tool:
        material = material.model_copy(update={"sources": [*material.sources, TaskNoteSourceRef.model_validate({
            "key": {"kind": "tool", "run_id": state["run_id"], "turn_id": "test-turn", "tool_id": "test-call"},
            "excerpt": "定向自动回归通过",
        })]})
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"candidates": [generated_example()], "reason": None})

    await service.generate_note_experiences(state, extract_request(document, material), router=router_for(response))
    schema = json.loads(calls[0]["messages"][0]["content"].split("输出 schema：\n", 1)[1])
    Draft202012Validator.check_schema(schema)
    Draft202012Validator(schema).validate({"candidates": [generated_example()], "reason": None})
    assert "title" not in schema
    assert schema["$defs"]["_ExperienceContent"]["properties"]["title"]["minLength"] == 1
    content = schema["$defs"]["_ExperienceContent"]["properties"]
    assert "择一" in content["when_to_use"].get("description", "")
    assert "每项都须满足" in content["applicable_when"].get("description", "")
    assert "when_to_use" in content["applicable_when"]["description"]
    assert "任一成立" in content["not_applicable_when"].get("description", "")
    assert "不是排除条件" in content["not_applicable_when"]["description"]
    choices = ["source-1", "source-2"] if include_tool else ["source-1"]
    for name in ("_ExperienceCandidate", "_ExperienceResult"):
        sources = schema["$defs"][name]["properties"]["sources"]
        assert sources["items"] == {"type": "string", "enum": choices}
        assert sources["minItems"] == 1
    assert "TaskNoteSourceRef" not in schema["$defs"]
    # Public/navigation references remain compatible, including no quote.
    assert TaskNoteSourceRef(key=material.sources[0].key, excerpt="").excerpt == ""


async def test_extraction_does_not_offer_a_saved_quote_that_no_longer_matches_its_source():
    state, document, material = setup_record()
    confirmation = next(message for message in state["messages"] if message["id"] == "correct")
    confirmation["text"] = "这条消息已被编辑，旧摘录不再可核对。"
    selected = material.model_copy(update={"sources": [material.sources[0].model_copy(update={"excerpt": confirmation["text"]})]})
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"candidates": [], "reason": "保留旧摘录的覆盖限制。"})

    await service.generate_note_experiences(state, extract_request(document, selected), router=router_for(response))
    sent = json.loads(calls[0]["messages"][1]["content"])
    saved = sent["saved_requirements"]["items"][0]["sources"][0]
    assert saved["excerpt"] == material.sources[0].excerpt
    assert "reference_id" not in saved
    assert "原摘录当前无法核对" in saved["limitations"][-1]
    schema = json.loads(calls[0]["messages"][0]["content"].split("输出 schema：\n", 1)[1])
    assert schema["$defs"]["_ExperienceCandidate"]["properties"]["sources"]["items"]["enum"] == ["source-1"]
    assert store.load(state["run_id"]) == document


@pytest.mark.parametrize("kind", ["message", "block"])
@pytest.mark.parametrize("actor", ["Assistant", "研究专家"])
async def test_extraction_keeps_selected_source_actor_without_expanding_excerpts(kind, actor):
    state, document, material = setup_record()
    claim = next(message for message in state["messages"] if message["id"] == "claim")
    excerpt = claim["text"]
    claim.update(agent=actor, text=excerpt + "\n未选中的完整正文", time="2026-10-07T09:00:00Z", turnId="claim-turn")
    if kind == "block":
        claim["contentBlocks"] = [{"id": "claim-block", "kind": "text", "text": claim["text"]}]
    key = {"kind": kind, "run_id": state["run_id"], "message_id": claim["id"]}
    if kind == "block":
        key["block_id"] = "claim-block"
    # Selection order is not conversation order: the claim preceded correction.
    selected = material.model_copy(update={"sources": [*material.sources,
                                                       TaskNoteSourceRef.model_validate({"key": key, "excerpt": excerpt})]})
    original_selection = selected.model_dump(mode="json")
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"candidates": [generated_example("source-2")], "reason": None})

    await service.generate_note_experiences(state, extract_request(document, selected), router=router_for(response))
    sent = json.loads(calls[0]["messages"][1]["content"])
    assert sent["experience"]["sources"] == [
        {"key": key, "excerpt": excerpt, "reference_id": "source-1",
         "context": {"agent": actor, "time": "2026-10-07T09:00:00Z", "turnId": "claim-turn", "message_index": 2},
         "limitations": []},
        {**material.sources[0].model_dump(mode="json"), "reference_id": "source-2", "context": {"agent": "User", "message_index": 3}, "limitations": []},
    ]
    assert "source_context" not in sent
    assert selected.model_dump(mode="json") == original_selection, "prompt ordering must not rewrite the fixed selection"
    assert "未选中的完整正文" not in calls[0]["messages"][1]["content"]
    assert "定向自动回归通过" not in calls[0]["messages"][1]["content"], "unselected tool output is not admitted"
    schema = json.loads(calls[0]["messages"][0]["content"].split("输出 schema：\n", 1)[1])
    assert schema["$defs"]["_ExperienceCandidate"]["properties"]["sources"]["items"]["enum"] == ["source-1", "source-2"]
    assert len(calls) == 1 and store.load(state["run_id"]) == document


async def test_extraction_keeps_selected_tool_limitations_without_guessing_an_actor():
    state, document, material = setup_record()
    message = next(message for message in state["messages"] if message["id"] == "test")
    message["toolSteps"][0]["truncated"] = True
    key = {"kind": "tool", "run_id": state["run_id"], "turn_id": "test-turn", "tool_id": "test-call"}
    selected = material.model_copy(update={"sources": [TaskNoteSourceRef.model_validate({
        "key": key, "excerpt": "定向自动回归通过",
    })]})
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"candidates": [], "reason": "所选工具预览不足以形成可复用方法。"})

    await service.generate_note_experiences(state, extract_request(document, selected), router=router_for(response))
    sent = json.loads(calls[0]["messages"][1]["content"])
    assert sent["experience"]["sources"] == [{"key": key, "excerpt": "定向自动回归通过", "reference_id": "source-1",
                                               "context": {"tool": {"tool": "Bash", "status": "completed"}},
                                               "limitations": ["原工具输出已截断，只能查看实际保留部分"]}]
    assert "已经全部完成" not in calls[0]["messages"][1]["content"]
    assert len(calls) == 1 and store.load(state["run_id"]) == document


@pytest.mark.parametrize("kind", ["tool", "block"])
@pytest.mark.parametrize("tool_name,status", [
    ("Bash", "completed"), ("Bash", "failed"), ("Bash", "cancelled"),
    ("Bash", "running"), ("Bash", None),
    ("submit_verification", "completed"),
    ("mcp__clutch__verification_report", "completed"),
    ("submit_verification_report", "failed"),
])
async def test_extraction_keeps_tool_identity_and_actual_status_with_selected_excerpt(kind, tool_name, status):
    state, document, material = setup_record()
    message = next(item for item in state["messages"] if item["id"] == "test")
    message["agent"] = "研究专家"
    tool = message["toolSteps"][0]
    tool.update(tool=tool_name, arguments={"command": "未选参数"},
                detail="定向自动回归通过\n未选工具正文", title="未选工具标题")
    if status is None:
        del tool["status"]
    else:
        tool["status"] = status
    # The block is sealed, but that does not mean the original call succeeded.
    key = ({"kind": "tool", "run_id": state["run_id"], "turn_id": "test-turn", "tool_id": "test-call"}
           if kind == "tool" else {"kind": "block", "run_id": state["run_id"],
                                   "message_id": "test", "block_id": "test-block"})
    selected = material.model_copy(update={"sources": [TaskNoteSourceRef.model_validate({
        "key": key, "excerpt": "定向自动回归通过",
    })]})
    original = selected.model_dump(mode="json")
    before = store.record_path(state["run_id"]).read_bytes()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps({"candidates": [], "reason": "所选材料不足以形成可复用方法。"})

    await service.generate_note_experiences(state, extract_request(document, selected), router=router_for(response))
    body = calls[0]["messages"][1]["content"]
    sent = json.loads(body)["experience"]["sources"]
    context = sent[0]["context"]
    expected_tool = {"tool": tool_name}
    if status is not None:
        expected_tool["status"] = status
    if tool_name != "Bash":
        expected_tool["source"] = "model_report"
    assert context == {**({"agent": "研究专家", "turnId": "test-turn", "message_index": 4} if kind == "block" else {}),
                       "tool": expected_tool}
    assert sent[0]["key"] == key and sent[0]["excerpt"] == "定向自动回归通过"
    assert selected.model_dump(mode="json") == original
    assert all(value not in body for value in ("未选参数", "未选工具正文", "未选工具标题", "已经全部完成"))
    assert "source=model_report" in calls[0]["messages"][0]["content"]
    assert len(calls) == 1 and store.record_path(state["run_id"]).read_bytes() == before


@pytest.mark.parametrize("alteration", ["foreign_source", "unselected_source", "invented_excerpt", "too_many", "empty_body", "empty_reason", "unreferenced_result", "manual_result", "fenced_invalid_json", "unescaped_quote", "prose_prefix", "expression_key", "unknown_source", "empty_sources", "blank_source", "numeric_source", "unknown_result_source", "empty_result_text", "empty_selected_excerpt"])
async def test_invalid_extraction_preserves_record_and_never_retries(alteration):
    state, document, material = setup_record()
    candidate = (example() if alteration in {"foreign_source", "unselected_source", "invented_excerpt", "expression_key"}
                 else generated_example())
    payload = {"candidates": [candidate], "reason": None}
    if alteration == "foreign_source":
        candidate["sources"][0]["key"]["run_id"] = "another-task"
    elif alteration == "unselected_source":
        candidate["sources"][0] = {"key": {"kind": "message", "run_id": state["run_id"], "message_id": "claim"}, "excerpt": "已经全部完成"}
    elif alteration == "invented_excerpt":
        candidate["sources"][0]["excerpt"] = "安装体验已通过"
    elif alteration == "too_many":
        payload["candidates"] = [candidate] * 4
    elif alteration == "empty_body":
        candidate["content"]["body"] = " "
    elif alteration in {"unreferenced_result", "manual_result"}:
        candidate["content"]["result"] = {"text": "安装已通过", "sources": [] if alteration == "unreferenced_result" else candidate["sources"], "basis": "manual" if alteration == "manual_result" else "source"}
    elif alteration == "empty_reason":
        payload = {"candidates": [], "reason": None}
    elif alteration == "unknown_source":
        candidate["sources"] = ["source-999"]
    elif alteration == "empty_sources":
        candidate["sources"] = []
    elif alteration == "blank_source":
        candidate["sources"] = [" source-1 "]
    elif alteration == "numeric_source":
        candidate["sources"] = [1]
    elif alteration in {"unknown_result_source", "empty_result_text"}:
        candidate["content"]["result"] = {"text": " " if alteration == "empty_result_text" else "用户保留验收边界。",
                                             "sources": ["source-999" if alteration == "unknown_result_source" else "source-1"],
                                             "basis": "source"}
    elif alteration == "empty_selected_excerpt":
        material = material.model_copy(update={"sources": [material.sources[0].model_copy(update={"excerpt": ""})]})
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        text = json.dumps(payload)
        if alteration == "fenced_invalid_json":
            return f"```json\n{text[:-1]}\n```"
        if alteration == "unescaped_quote":
            return '{"candidates": [{"content": {"body": "核对 "已完成" 声明"}}], "reason": null}'
        if alteration == "prose_prefix":
            return "以下是提炼结果：\n" + text
        if alteration == "expression_key":
            # Reduced from the rejected 5.3 response; never evaluate/repair it.
            return text.replace('"run_id": "agreement-task"', '"agreement-task" == null ? "" : "agreement-task"', 1)
        return text

    with pytest.raises(TaskNoteError) as failure:
        await service.generate_note_experiences(state, extract_request(document, material), router=router_for(response))
    assert failure.value.detail["code"] == ("INVALID_INPUT" if alteration == "empty_selected_excerpt" else "INVALID_SUMMARY")
    assert len(calls) == (0 if alteration == "empty_selected_excerpt" else 1)
    assert store.load(state["run_id"]) == document


async def test_no_valuable_experience_is_a_reason_not_three_placeholder_cards():
    state, document, material = setup_record()

    async def response(**kwargs):
        return json.dumps({"candidates": [], "reason": "这段只有继续授权，没有可复用方法。"})

    result = await service.generate_note_experiences(state, extract_request(document, material), router=router_for(response))
    assert not result.candidates and "没有可复用方法" in result.reason
    assert store.load(state["run_id"]) == document


async def test_extraction_uses_original_operation_mutex_and_cancellation():
    state, document, material = setup_record()
    started, ended = asyncio.Event(), asyncio.Event()

    async def response(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            ended.set()

    request = extract_request(document, material)
    operation = service.start_note_update(state, request, router_factory=lambda: router_for(response), check_current=lambda: None)
    await asyncio.wait_for(started.wait(), 1)
    assert service.note_operation(state["run_id"]).purpose == "extract"
    with pytest.raises(TaskNoteError) as failure:
        service.start_note_update(state, TaskNoteUpdateRequest(request_id="other", model_id="chosen", document_id=document.id,
                                                              expected_revision=1, range=None, entry_ids=None),
                                  router_factory=lambda: router_for(response), check_current=lambda: None)
    assert failure.value.detail["code"] == "UPDATE_IN_PROGRESS"
    service.cancel_note_update(state["run_id"], request.request_id)
    with pytest.raises(asyncio.CancelledError):
        await operation
    assert ended.is_set() and store.load(state["run_id"]) == document


async def test_extraction_budget_and_starting_revision_fail_before_model_admission():
    from dataclasses import replace

    state, document, material = setup_record()

    async def never(**kwargs):
        pytest.fail("invalid or over-budget material must not start a paid request")

    router = router_for(never)
    router.register_model(replace(router.resolve_for_model("chosen")[0], context_window=3000))
    with pytest.raises(TaskNoteError) as failure:
        await service.generate_note_experiences(state, extract_request(document, material), router=router)
    assert failure.value.detail["code"] == "MATERIAL_TOO_LARGE"
    with pytest.raises(TaskNoteError) as failure:
        await service.generate_note_experiences(state, extract_request(document, material).model_copy(update={"expected_revision": 0}), router=router_for(never))
    assert failure.value.detail["code"] == "DOCUMENT_CHANGED"


def saved_request(document, material):
    from src.task_notes import TaskNoteExperienceContent, TaskNoteExperienceSaveRequest, task_note_experience_text

    content = TaskNoteExperienceContent.model_validate(example()["content"])
    structured = material.model_copy(update={"content": content, "text": task_note_experience_text(content)})
    return TaskNoteExperienceSaveRequest(request_id="save-one", document_id=document.id, expected_revision=document.revision,
                                          experience=structured)


def test_explicit_save_is_idempotent_preserves_history_and_recovers_as_one_document():
    from src.task_notes import TaskNoteObservationRequest

    state, original, material = setup_record()
    request = saved_request(original, material)
    saved, experience_id, created = store.append_experience(state["run_id"], request)
    assert created and saved.entries == original.entries and len(saved.experiences) == 1
    assert saved.last_update_request_id == original.last_update_request_id
    assert saved.experiences[0].id == experience_id and saved.experiences[0].revisions[0].created_revision == saved.revision
    retry, same_id, created = store.append_experience(state["run_id"], request)
    assert retry == saved and same_id == experience_id and not created
    observed, _, _ = store.append_observation(state["run_id"], TaskNoteObservationRequest(
        request_id="later", document_id=saved.id, expected_revision=saved.revision,
        text="仍需安装验证", sources=[], related_entry_ids=[],
    ))
    assert observed.experiences == saved.experiences
    recovery = store.snapshot_for_recovery(state["run_id"])
    store.clear_active(state["run_id"])
    store.restore_recovery(state["run_id"], recovery)
    assert store.load(state["run_id"]) == observed
    assert store.append_experience(state["run_id"], request) == (observed, experience_id, False)


def test_save_conflicts_and_failed_disk_preserve_original_and_draft(monkeypatch):
    state, document, material = setup_record()
    request = saved_request(document, material)
    saved, _, _ = store.append_experience(state["run_id"], request)
    with pytest.raises(TaskNoteError) as failure:
        store.append_experience(state["run_id"], request.model_copy(update={"request_id": "second"}))
    assert failure.value.detail["code"] == "DOCUMENT_CHANGED"
    with pytest.raises(TaskNoteError) as failure:
        store.append_experience(state["run_id"], request.model_copy(update={"experience": material}))
    assert failure.value.detail["code"] in {"INVALID_INPUT", "REQUEST_CONFLICT"}
    request = request.model_copy(update={"request_id": "next", "expected_revision": saved.revision})
    before = store.record_path(state["run_id"]).read_bytes()

    def fail(*args):
        raise OSError("disk full")

    monkeypatch.setattr(Path, "replace", fail)
    with pytest.raises(TaskNoteError) as failure:
        store.append_experience(state["run_id"], request)
    assert failure.value.detail["code"] == "STORAGE_FAILED"
    assert store.record_path(state["run_id"]).read_bytes() == before


def test_structured_transport_has_one_body_and_old_text_stays_compatible():
    from src.task_notes import TaskNoteExperienceContent, task_note_experience_text

    _, _, material = setup_record()
    assert "content" not in material.model_dump(mode="json")
    content = TaskNoteExperienceContent.model_validate(example()["content"])
    raw = material.model_dump(mode="json")
    raw.update(content=content.model_dump(mode="json"), text="a competing body")
    with pytest.raises(ValidationError):
        TaskNoteExperience.model_validate(raw)
    raw["text"] = task_note_experience_text(content)
    assert TaskNoteExperience.model_validate(raw).content == content


def test_collection_saves_structured_material_without_writing_live_experience():
    from src.task_notes import TaskNoteCollectExperienceRequest
    from src.yunbao_artifacts import collect_task_notes, read_task_note_collection

    state, document, material = setup_record()
    request = saved_request(document, material)
    body = TaskNoteCollectExperienceRequest(request_id="collect-only", title=example()["content"]["title"], room="", kind="experience",
                                           experience=request.experience)
    artifact, created = collect_task_notes(body)
    assert created and read_task_note_collection(artifact.id) == artifact
    assert artifact.content.experience.content == request.experience.content
    assert not store.load(state["run_id"]).experiences
    assert collect_task_notes(body) == (artifact, False)
    store.clear_active(state["run_id"])
    assert read_task_note_collection(artifact.id) == artifact


async def test_http_extraction_and_explicit_save_are_separate(monkeypatch):
    import httpx
    from src.main import app
    state, document, material = setup_record()
    monkeypatch.setattr("src.routes.task_notes._task_state", lambda _: state)
    monkeypatch.setattr("src.routes.task_notes._require_update_allowed", lambda _: None)

    async def response(**kwargs):
        return json.dumps({"candidates": [generated_example()], "reason": None})

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    base = f"/api/yunbao/task-notes/{state['run_id']}/experiences"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
        extracted = await http.post(base + "/extract", json=extract_request(document, material).model_dump(mode="json"))
        assert extracted.status_code == 200
        assert store.load(state["run_id"]) == document
        request = saved_request(document, material).model_dump(mode="json")
        request["experience"] = extracted.json()["candidates"][0]
        saved = await http.post(base, json=request)
        assert saved.status_code == 201 and saved.json()["document"]["experiences"]
        assert (await http.post(base, json=request)).status_code == 200


def test_saved_experience_revision_and_ordinary_update_keep_previous_versions():
    state, document, material = setup_record()
    request = saved_request(document, material)
    saved, experience_id, _ = store.append_experience(state["run_id"], request)
    revised, _, _ = store.append_experience(state["run_id"], request.model_copy(update={
        "request_id": "revise", "expected_revision": saved.revision, "experience_id": experience_id,
    }))
    assert revised.experiences[0].revisions[0] == saved.experiences[0].revisions[0]
    assert len(revised.experiences[0].revisions) == 2
    updated = service.merge_note_update(revised, {"updates": [], "creates": []}, capture_note_sources(state),
        TaskNoteUpdateRequest(request_id="later-update", document_id=revised.id, expected_revision=revised.revision, range=None, entry_ids=None))
    assert updated.experiences == revised.experiences


def test_content_revision_keeps_fixed_collection_and_retry_after_recovery():
    from src.task_notes import (
        TaskNoteCollectExperienceRequest, TaskNoteExperienceContent,
        task_note_experience_text,
    )
    from src.yunbao_artifacts import collect_task_notes, read_task_note_collection

    state, document, material = setup_record()
    saved, experience_id, _ = store.append_experience(
        state["run_id"], saved_request(document, material),
    )
    original = saved.experiences[0].revisions[0]
    collection, _ = collect_task_notes(TaskNoteCollectExperienceRequest(
        request_id="fixed-old-version", title=original.experience.content.title,
        room="", kind="experience", experience=original.experience,
    ))
    content = TaskNoteExperienceContent.model_validate({
        **original.experience.content.model_dump(mode="json"),
        "body": "保留已通过的回归，只补缺少的安装验证。", "result": None,
    })
    changed = TaskNoteExperience.model_validate({
        **original.experience.model_dump(mode="json", exclude={"reference"}),
        "selection_id": "explicit-new-content", "content": content,
        "text": task_note_experience_text(content),
    })
    request = saved_request(saved, material).model_copy(update={
        "request_id": "explicit-revision", "experience_id": experience_id,
        "experience": changed,
    })
    revised, same_id, created = store.append_experience(state["run_id"], request)
    assert created and same_id == experience_id and len(revised.experiences) == 1
    assert revised.experiences[0].revisions[0] == original
    assert revised.experiences[0].revisions[1].experience.content == content
    assert revised.experiences[0].revisions[1].experience.reference.revision == revised.revision
    assert read_task_note_collection(collection.id) == collection
    recovery = store.snapshot_for_recovery(state["run_id"])
    store.clear_active(state["run_id"])
    store.restore_recovery(state["run_id"], recovery)
    assert store.append_experience(state["run_id"], request) == (revised, experience_id, False)
    assert read_task_note_collection(collection.id) == collection


@pytest.mark.parametrize("kind,carrier,body", [
    ("checklist", "document", "1. 保留验收范围。\n2. 核对自动回归。\n3. 单独验证安装体验。\n4. 缺证据继续待核对。"),
    ("workflow", "workflow", "在原验收流程的自动回归之后增加安装体验核验；不改变已有通过步骤，缺安装回执不能关闭。"),
    ("script", "document", "脚本制作前先补安装路径、启动命令、应用身份与预期观察；当前缺这些输入，先保留人工核验清单，不输出伪可运行代码。"),
    ("prompt", "dialogue", "请沿原目标继续，复用同范围已通过的回归；单独补安装体验，逐项给出实际结果，缺结果不要宣称全部完成。"),
    ("expert_method", "expert", "给已有验收专家补一条方法：先区分源码回归与安装体验，再分别核对实际证据。专家原能力不替换。"),
    ("decision", "document", "决策草稿：本次继续沿已通过回归补安装核验，不重新开发。好处是保留有效成果；边界是回归不背书安装体验。"),
    ("rule", "agents", "原规则文件补充草稿：自动回归通过不能替代安装体验；尚缺结果保持待核验。须确认长期适用性后才写入，当前不生效。"),
    ("test", "test", "增加原验收反例：回归通过但安装结果缺失时仍待核验；只有同范围安装结果真实通过才能关闭该要求。"),
    ("pitfall", "document", "不要把自动回归结果扩为安装已通过。先按范围分开列出证据，再补缺失核验。"),
    ("prerequisite", "document", "准备安装核验前确认应用身份、路径与原验收范围；缺少环境信息时不要从测试回执推断应用体验。"),
    ("periodic", "document", "准备交付或关闭纠偏问题时检查一次验收范围与证据；当前仅为检查时机建议，不启动定时任务。"),
    ("content", "document", "用户要求保留原目标，并区分自动回归与安装体验。这次要保留的是验收范围方法；安装结果仍缺。"),
    ("project_memory", "project_memory", "原项目记忆补充稿：本次自动回归与安装核验分开；已确认原目标保留，安装未验。补原验收段，不再新建并行台账。"),
])
async def test_practical_output_forms_use_the_same_candidate_boundary(kind, carrier, body):
    state, document, material = setup_record()
    candidate = generated_example()
    candidate["content"].update(kind=kind, body=body)
    candidate["content"]["recommendation"]["carrier"] = carrier

    async def response(**kwargs):
        return json.dumps({"candidates": [candidate], "reason": None})

    result = await service.generate_note_experiences(state, extract_request(document, material), router=router_for(response))
    assert result.candidates[0].content.body == body
    assert body in result.candidates[0].text
    assert store.load(state["run_id"]) == document


async def test_late_generation_after_cancel_or_revision_change_never_publishes():
    state, document, material = setup_record()
    started = asyncio.Event()

    async def ignores_cancel(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            return json.dumps({"candidates": [generated_example()], "reason": None})

    request = extract_request(document, material)
    task = service.start_note_update(state, request, router_factory=lambda: router_for(ignores_cancel), check_current=lambda: None)
    await started.wait()
    service.cancel_note_update(state["run_id"], request.request_id)
    with pytest.raises(asyncio.CancelledError):
        await task
    assert store.load(state["run_id"]) == document

    async def changed(**kwargs):
        from src.task_notes import TaskNoteObservationRequest
        store.append_observation(state["run_id"], TaskNoteObservationRequest(request_id="concurrent", document_id=document.id, expected_revision=1,
                                                                           text="保留新增意见", sources=[], related_entry_ids=[]))
        return json.dumps({"candidates": [generated_example()], "reason": None})

    with pytest.raises(TaskNoteError) as failure:
        await service.generate_note_experiences(state, request, router=router_for(changed))
    assert failure.value.detail["code"] == "DOCUMENT_CHANGED"
    assert store.load(state["run_id"]).entries[-1].task_context.text == "保留新增意见"
    assert not store.load(state["run_id"]).experiences
