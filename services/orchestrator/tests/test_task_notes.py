import json
from copy import deepcopy
from pathlib import Path

import pytest
from pydantic import TypeAdapter, ValidationError

from src.task_notes import (
    TaskNoteCollectRequest, TaskNoteError, TaskNoteMessageRange, TaskNoteSourceKey,
    TaskNotesDocument, TaskNoteEntry,
)
from src.task_notes_sources import capture_note_sources, resolve_note_source

FIXTURE = Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/task-notes.json"
SOURCE_KEY = TypeAdapter(TaskNoteSourceKey)


def test_update_receipt_preserves_normalized_provider_error_without_accepting_raw_body():
    from src.task_notes import TaskNoteRequestAttempt

    payload = {
        "number": 1, "transport": "stream", "startedAt": "2026-11-17T00:00:00Z",
        "elapsedMs": 10, "status": "failed", "httpStatus": 200, "usage": None,
        "providerResponseIds": ["response-original"],
        "providerResponseHeaders": {"x-request-id": "request-original"},
        "providerError": {"source": "stream", "category": "invalid_request",
                          "code": "invalid_argument", "reportedStatus": 400},
    }
    attempt = TaskNoteRequestAttempt.model_validate(payload)
    assert attempt.httpStatus == 200
    assert attempt.providerError.reportedStatus == 400
    assert attempt.providerResponseIds == ["response-original"]
    assert TaskNoteRequestAttempt.model_validate(attempt.model_dump()) == attempt
    payload["providerError"]["message"] = "unfiltered provider body"
    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        TaskNoteRequestAttempt.model_validate(payload)


@pytest.mark.parametrize("kind", ["question", "plan", "tool"])
def test_reused_provider_call_id_keeps_each_approval_receipt_source(kind):
    from src.chat_runner import _approval_pause_message, project_approval_decision

    messages = []
    for suffix in ["A", "B"]:
        pending = {
            "kind": kind, "tool_call_id": "call_auto_0", "step_id": f"step_{suffix}",
            "func_name": {"question": "ask_user_question", "plan": "propose_plan", "tool": "run_command"}[kind],
            "func_args": {"question": f"Question {suffix}", "title": f"Plan {suffix}",
                          "steps": [f"Inspect {suffix}"], "command": f"echo {suffix}"},
            "chat_messages": [],
        }
        message = _approval_pause_message(pending, "Assistant")
        assert message is not None
        messages.append(message)
        transition = project_approval_decision(messages, pending, decision="approve", instructions="yes")
        messages = transition.messages
    captured = capture_note_sources({"run_id": "receipt-run", "messages": messages})
    receipts = [source for source in captured.sources if source.key.kind == "interaction"]
    assert {source.key.interaction_id for source in receipts} == {"step_A", "step_B"}
    assert len(receipts) == 2
    for source in receipts:
        assert resolve_note_source(source.key, captured) == source


def test_experience_use_keeps_fixed_content_and_chosen_purpose_at_original_boundary():
    from src.attachment_context import with_task_note_materials
    from src.task_notes import (
        TaskNoteExperienceContent, normalize_task_note_materials,
        task_note_experience_text,
    )

    case = json.loads((FIXTURE.parent / "task-note-experience.json").read_text())
    content = TaskNoteExperienceContent.model_validate(case["content"])
    experience = {
        "selection_id": "purpose-material", "origin": "user_selection",
        "context": {"kind": "collection", "artifact_id": "museum"},
        "sources": case["sources"], "content": case["content"],
        "text": task_note_experience_text(content),
    }
    legacy = {"kind": "experience", "experience": experience}
    material = {
        **deepcopy(legacy),
        "use": {"purpose": "make", "text": "制作检查清单，不安装或启用。"},
    }
    original = deepcopy(material)
    assert normalize_task_note_materials([material]) == [original]
    assert normalize_task_note_materials([legacy]) == [legacy]
    prompt = with_task_note_materials("请核对适用条件", [material])
    assert material["use"]["text"] in prompt
    assert "本次选定的用途" in prompt
    assert "不是已采用或有效" in prompt
    assert material == original
    changed = deepcopy(material)
    changed["use"]["purpose"] = "reference"
    with pytest.raises(TaskNoteError, match="固定内容不一致"):
        normalize_task_note_materials([material, changed])
    for use in [
        {"purpose": "install", "text": "安装"},
        {"purpose": "make", "text": ""},
        {"purpose": "make", "text": " \n "},
        {"purpose": "make", "text": "长" * 2001},
    ]:
        with pytest.raises(TaskNoteError, match="结构"):
            normalize_task_note_materials([{**legacy, "use": use}])
    raw = deepcopy(legacy)
    raw["experience"].pop("content")
    with pytest.raises(TaskNoteError, match="结构"):
        normalize_task_note_materials([{**raw, "use": material["use"]}])


def test_experience_use_counts_toward_the_existing_total_material_limit():
    from src.task_notes import (
        TaskNoteExperienceContent, normalize_task_note_materials,
        task_note_experience_text,
    )

    case = json.loads((FIXTURE.parent / "task-note-experience.json").read_text())
    experience = {
        "selection_id": "purpose-material", "origin": "user_selection",
        "context": {"kind": "collection", "artifact_id": "museum"},
        "sources": case["sources"], "content": case["content"],
        "text": task_note_experience_text(
            TaskNoteExperienceContent.model_validate(case["content"])
        ),
    }
    material = {"kind": "experience", "experience": experience}
    other = {"kind": "experience", "experience": {
        "selection_id": "other", "origin": "user_selection",
        "context": experience["context"], "sources": [], "text": "长" * 38_000,
    }}
    assert normalize_task_note_materials([material, other]) == [material, other]
    material["use"] = {"purpose": "make", "text": "用" * 2000}
    with pytest.raises(TaskNoteError, match="40,000"):
        normalize_task_note_materials([material, other])


def test_optional_correction_does_not_change_legacy_frozen_material():
    raw = json.loads(FIXTURE.read_text())["document"]["entries"][0]
    assert TaskNoteEntry.model_validate(raw).model_dump(mode="json") == raw
    corrected = {**raw, "origin": "manual", "evolution_target": {"node_id": "branch", "report_revision": 1}}
    assert TaskNoteEntry.model_validate(corrected).model_dump(mode="json") == corrected


def test_current_reference_is_fixed_whitelisted_and_not_a_historical_source():
    case = json.loads(FIXTURE.read_text())["current_reference_case"]
    state = case["input"]
    original = deepcopy(state)
    captured = capture_note_sources(state)
    assert captured.current_reference == case["expected"]
    assert state == original
    assert [source.key.kind for source in captured.sources] == ["message"]
    assert captured.source_range.coverage == "partial"
    state["agent_todos"][0]["status"] = "pending"
    state["agent_goal"]["title"] = "另一目标"
    assert captured.current_reference == case["expected"]


def test_historical_range_excludes_current_goal_and_todos():
    case = json.loads(FIXTURE.read_text())["current_reference_case"]
    captured = capture_note_sources(case["input"], TaskNoteMessageRange(
        first_message_id="m1", last_message_id="m1",
    ))
    assert captured.current_reference is None
    assert captured.source_range.coverage == "retained_scope"


def test_current_reference_preserves_known_empty_and_does_not_invent_fields():
    assert capture_note_sources({"run_id": "run-a"}).current_reference is None
    assert capture_note_sources({
        "run_id": "run-a", "agent_goal": None, "agent_todos": [],
    }).current_reference == {"agent_goal": None, "agent_todos": []}
    assert capture_note_sources({
        "run_id": "run-a", "agent_goal": {"title": "未计量"},
        "agent_todos": [{"content": "尚无身份"}],
    }).current_reference == {
        "agent_goal": {"title": "未计量"}, "agent_todos": [{"content": "尚无身份"}],
    }


def test_current_todo_does_not_duplicate_or_rewrite_retained_evidence():
    from src.task_notes_sources import capture_note_diagnostics

    state = {"run_id": "run-a", "messages": [{
        "id": "m1", "agent": "Assistant", "turnId": "turn-1",
        "contentBlocks": [{
            "id": "receipt", "kind": "todo-receipt",
            "payload": [{"id": "todo-1", "content": "验证暂停", "status": "pending"}],
        }],
        "toolSteps": [{"id": "write-1", "tool": "todo_write", "status": "completed"}],
    }]}
    before = capture_note_sources(state)
    statistics = capture_note_diagnostics(state).tool_statistics
    state["agent_todos"] = [{"id": "todo-1", "content": "验证暂停", "status": "completed"}]
    captured = capture_note_sources(state)
    assert captured.sources == before.sources
    assert "pending" in next(source.text for source in captured.sources if source.key.kind == "block")
    diagnostics = capture_note_diagnostics(state)
    assert diagnostics.tool_statistics == statistics
    assert diagnostics.sources == before.sources
    assert "current_reference" not in diagnostics.model_dump()


def test_update_wire_preserves_explicit_session_model():
    from src.task_notes import TaskNoteUpdateRequest

    body = json.loads(FIXTURE.read_text())["update_request"]
    assert TaskNoteUpdateRequest.model_validate(body).model_dump(mode="json") == body


def test_material_transport_validates_frozen_body_limits_and_unicode(task_note_material):
    from src.task_notes import normalize_task_note_materials

    material = {"kind": "experience", "experience": {
        "selection_id": "unicode", "context": task_note_material["selection"]["source"],
        "text": "🧭" * 40_000, "sources": [], "origin": "user_selection",
    }}
    assert normalize_task_note_materials([material]) == [material]
    material["experience"]["sources"] = [{"key": {"kind": "message", "run_id": "run-a", "message_id": "m1"}, "excerpt": "多"}]
    with pytest.raises(TaskNoteError, match="40,000"):
        normalize_task_note_materials([material])
    many = []
    for index in range(51):
        item = deepcopy(task_note_material)
        item["selection"]["selection_id"] = f"s-{index}"
        many.append(item)
    with pytest.raises(TaskNoteError, match="50"):
        normalize_task_note_materials(many)
    with pytest.raises(TaskNoteError, match="结构"):
        normalize_task_note_materials([{"kind": "task_note_selection", "selection": "content"}])
    assert normalize_task_note_materials(None) == []


def test_trace_material_uses_original_transport_without_a_saved_document():
    from src.task_notes import normalize_task_note_materials, task_note_material_markdown

    material = {"kind": "experience", "experience": {
        "selection_id": "trace-picked", "origin": "user_selection",
        "context": {"kind": "trace", "run_id": "run-a", "captured_at": "2026-09-16T12:00:00Z"},
        "text": "工具原始返回，尚未核验", "sources": [{
            "key": {"kind": "tool", "run_id": "run-a", "turn_id": "turn-a", "tool_id": "same-id"},
            "excerpt": "exit: 1",
        }],
    }}
    assert normalize_task_note_materials([material, deepcopy(material)]) == [material]
    exported = task_note_material_markdown(material)
    assert "turn-a" in exported and "工具原始返回" in exported
    assert "document_id" not in exported


def test_trace_browser_fixture_is_the_existing_diagnostics_response(monkeypatch):
    from src.task_notes_sources import capture_note_diagnostics

    sample = json.loads(FIXTURE.read_text(encoding="utf-8"))
    expected = json.loads(
        FIXTURE.with_name("task-note-diagnostics.json").read_text(encoding="utf-8")
    )
    monkeypatch.setattr(
        "src.task_notes_sources.utc_now",
        lambda: expected["source_range"]["captured_at"],
    )
    before = deepcopy(sample["diagnostics"]["input"])
    actual = capture_note_diagnostics(before)
    assert actual.model_dump(mode="json") == expected
    assert before == sample["diagnostics"]["input"]


@pytest.mark.parametrize("source_kind", ["task_record", "prompt_layer", "compaction"])
def test_request_history_is_public_once_and_does_not_mutate_original_sources(source_kind):
    from src.task_notes_sources import capture_note_diagnostics, capture_note_source

    measured = json.loads(FIXTURE.with_name("task-note-model-requests.json").read_text())
    measured["requests"][0]["attempts"][0].update({
        "errorType": "ReadTimeout", "failurePhase": "response_headers",
        "retryReason": "stream_transport_fallback",
    })
    measured["requests"][0]["inputComposition"] = {
        "measurement": "text_heuristic_v1", "unmeasuredBlocks": 1,
        "parts": [{"kind": "user", "items": 1, "characters": 4, "estimatedTokens": 4}],
        "sources": {"items": [{"kind": source_kind, "id": "selection-one", "characters": 4, "messageIndex": 0}],
                    "omitted": 0, "unattributedMessages": 1},
    }
    if source_kind == "prompt_layer":
        measured["requests"][0]["inputComposition"]["sources"]["items"][0]["role"] = {
            "expertId": "accepted-role", "executionAgentId": "original-executor", "definitionUpdatedAt": "",
        }
    private = deepcopy(measured)
    if source_kind == "prompt_layer":
        private["requests"][0]["inputComposition"]["sources"]["items"][0]["role"]["markdownDoc"] = "private role body"
    private["requests"][0]["inputComposition"]["prompt"] = "private text"
    private["requests"][0]["inputComposition"]["sources"]["items"][0]["body"] = "private source"
    private["requests"][0]["inputComposition"]["parts"][0]["content"] = "private part"
    private["prompt"] = "private prompt"
    private["requests"][0]["apiKey"] = "private key"
    private["requests"][0]["attempts"][1]["body"] = "private body"
    private["requests"][0]["attempts"][1]["usage"]["secret"] = "private usage"
    state = {"run_id": "run-a", "messages": [
        {"id": "old", "agent": "Assistant", "text": "未采集"},
        {"id": "alias", "agent": "Assistant", "turnId": "turn-a", "modelRequests": private},
        {"id": "anchor", "agent": "User", "turnId": "turn-a", "text": "停止",
         "modelRequests": private, "contentBlocks": [{"id": "b1", "kind": "text", "text": "停止"}]},
    ]}
    original = deepcopy(state)
    anchor = capture_note_source(state, SOURCE_KEY.validate_python({
        "kind": "message", "run_id": "run-a", "message_id": "anchor",
    }))
    assert anchor.data.get("modelRequests") == measured
    assert "private" not in anchor.model_dump_json()
    result = capture_note_diagnostics(state)
    assert "private" not in result.model_dump_json()
    assert all("modelRequests" not in s.data for s in result.sources if s.key.kind != "message")
    retained = [s.data["modelRequests"] for s in result.sources if "modelRequests" in s.data]
    assert retained == [measured]  # IDs, not text or the number of source aliases
    assert result.availability.request_usage == "partial"
    assert result.availability.context_composition == "partial"
    assert state == original
    assert result.source_range.coverage == "partial"


def test_request_history_keeps_unknown_usage_and_pending_coverage_explicit():
    from src.task_notes_sources import capture_note_diagnostics

    measured = json.loads(FIXTURE.with_name("task-note-model-requests.json").read_text())
    for request in measured["requests"]:
        for attempt in request["attempts"]:
            attempt["usage"] = None
    state = {"run_id": "run-a", "messages": [{
        "id": "stopped", "agent": "User", "modelRequests": measured,
    }], "pending_model_requests": measured}
    result = capture_note_diagnostics(state)
    assert result.sources[0].data.get("modelRequests") == measured
    assert result.availability.request_usage == "unavailable"
    assert result.availability.context_composition == "unavailable"
    assert any("尚未封存" in text for text in result.source_range.limitations)
    # A selected historical window must not claim live data belongs to it.
    ranged = capture_note_diagnostics(state, TaskNoteMessageRange(
        first_message_id="stopped", last_message_id="stopped",
    ))
    assert not any("尚未封存" in text for text in ranged.source_range.limitations)


def test_cli_usage_is_public_once_without_becoming_request_coverage():
    from src.task_notes_sources import capture_note_diagnostics

    measured = {"requests": [], "omitted": 0, "incomplete": 0, "cliOmitted": 1,
                "cliTurns": [{"id": "shell-a", "engine": "codex", "scope": "cli_turn",
                              "outcome": "reported_completed", "usage": {"inputTokens": 100}}]}
    private = deepcopy(measured)
    private["cliTurns"][0]["command"] = "PRIVATE"
    private["cliTurns"][0]["usage"]["body"] = "PRIVATE"
    state = {"run_id": "run-a", "messages": [
        {"id": "alias", "agent": "Assistant", "turnId": "t-a", "modelRequests": private},
        {"id": "sealed", "agent": "Assistant", "turnId": "t-a", "modelRequests": private},
    ]}
    before = deepcopy(state)
    result = capture_note_diagnostics(state)
    assert [s.data["modelRequests"] for s in result.sources if "modelRequests" in s.data] == [measured]
    assert result.availability.request_usage == "unavailable"
    assert "PRIVATE" not in result.model_dump_json()
    assert state == before
    assert "cliTurns" not in capture_note_sources(state).model_dump_json()


def test_reading_request_history_does_not_expand_the_manual_summary_prompt():
    measured = json.loads(FIXTURE.with_name("task-note-model-requests.json").read_text())
    state = {"run_id": "run-a", "messages": [{
        "id": "m-a", "agent": "Assistant", "text": "原正文", "modelRequests": measured,
    }]}
    captured = capture_note_sources(state)
    assert "modelRequests" not in captured.model_dump_json()
    assert captured.sources[0].text == "原正文"


@pytest.fixture
def shared_case():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_shared_record_preserves_confirmations_failures_and_missing_evidence(shared_case):
    document = TaskNotesDocument.model_validate(shared_case["document"])
    assert document.evolution is None, "old records do not invent a task evolution"
    assert document.model_dump(mode="json", exclude={"evolution"}) == shared_case["document"]
    entry = document.entries[0]
    assert entry.requirements[0].state == "confirmed"
    assert entry.feedback[1].intent == "continue"
    assert len(entry.attempts) == 2
    assert entry.attempts[0].failure_reason is None
    assert entry.evidence[0].outcome == "reported"
    assert entry.reviews[-1].state == "needs_check"
    assert {step.kind for step in entry.reviews[-1].next_steps} == {"execute", "human_decision"}
    # Shape only: actual collection persistence/selection conflicts belong to T5.
    request = TypeAdapter(TaskNoteCollectRequest).validate_python(
        shared_case["selection_conflict"]["request"]
    )
    assert request.selected[0].revision < entry.updated_revision


@pytest.mark.parametrize("corruption", ["claim_passed", "claim_resolved", "missing_evidence", "duplicate_id", "future_revision"])
def test_false_resolution_and_broken_relations_are_rejected(shared_case, corruption):
    document = shared_case["document"]
    entry = document["entries"][0]
    if corruption == "claim_passed":
        entry["evidence"][0]["outcome"] = "passed"
    elif corruption == "claim_resolved":
        entry["reviews"][0].update(state="resolved", evidence_ids=["e-claim"], remaining_questions=[])
    elif corruption == "missing_evidence":
        entry["attempts"][0]["evidence_ids"] = ["other-entry-evidence"]
    elif corruption == "duplicate_id":
        document["entries"].append(deepcopy(entry))
    else:
        entry["updated_revision"] = 5
    with pytest.raises(ValidationError):
        TaskNotesDocument.model_validate(document)


def test_sources_keep_real_message_scope_and_tool_results_without_mutating(shared_case):
    state = shared_case["input"]
    before = deepcopy(state)
    captured = capture_note_sources(state)
    key = SOURCE_KEY.validate_python({
        "kind": "block", "run_id": "run-a", "message_id": "m-claim", "block_id": "block:0",
    })
    assert resolve_note_source(key, captured).text == "修好了"
    key = SOURCE_KEY.validate_python({
        "kind": "block", "run_id": "run-a", "message_id": "m-tool-b", "block_id": "block:0",
    })
    assert "5 passed" in resolve_note_source(key, captured).text
    assert captured.source_range.coverage == "partial"  # tool detail is only a preview
    assert state == before


def test_same_sequence_tool_enrichment_is_not_skipped(shared_case):
    state = shared_case["input"]
    first = capture_note_sources(state)
    step = state["messages"][-1]["toolSteps"][0]
    step["verificationReport"] = {"status": "passed", "summary": "新增验证结果"}
    second = capture_note_sources(state)
    key = SOURCE_KEY.validate_python({
        "kind": "tool", "run_id": "run-a", "turn_id": "turn-b", "tool_id": "tool-b",
    })
    assert "新增验证结果" not in resolve_note_source(key, first).text
    assert "新增验证结果" in resolve_note_source(key, second).text


def test_truncated_output_and_current_file_do_not_imply_historical_version(shared_case):
    message = shared_case["input"]["messages"][-1]
    message["toolSteps"][0].update(truncated=True, fileDiff={"path": "src/a.py", "diff": "-old\n+new"})
    message["filesChanged"] = ["src/a.py"]
    captured = capture_note_sources(shared_case["input"])
    assert captured.source_range.coverage == "partial"
    key = SOURCE_KEY.validate_python({
        "kind": "tool", "run_id": "run-a", "turn_id": "turn-b", "tool_id": "tool-b",
    })
    source = resolve_note_source(key, captured)
    assert source.limitations
    assert source.data["fileDiff"] == {"path": "src/a.py", "diff": "-old\n+new"}
    assert "file_content" not in source.data  # no file IO or fabricated old version


def test_source_reads_the_real_react_preview_without_reconstructing_full_output(shared_case):
    from src.mcp_react import _tool_step_payload
    from src.task_notes_sources import capture_note_source

    original = "command output\n" * 200 + "END-OF-ORIGINAL-OUTPUT"
    step = _tool_step_payload(
        tool_call_id="tool-b", name="run_terminal_cmd", arguments={"command": "test"},
        status="completed", step_idx=0, detail=original,
    )
    # Historical snapshots predate retained text; the reader cannot recover it.
    step.pop("result", None)
    state = shared_case["input"]
    state["messages"][-1]["toolSteps"] = [step]
    key = SOURCE_KEY.validate_python({
        "kind": "tool", "run_id": "run-a", "turn_id": "turn-b", "tool_id": "tool-b",
    })
    source = capture_note_source(state, key)
    assert source is not None
    assert source.data["detail"] == step["detail"]
    assert "END-OF-ORIGINAL-OUTPUT" not in source.text
    assert any("结果预览" in limitation for limitation in source.limitations)
    # The source reader does not truncate again when an engine actually retained
    # a longer result; its existing response bound is a refusal, not a preview.
    step["detail"] = original
    retained = capture_note_source(state, key)
    assert retained is not None
    assert retained.data["detail"] == original
    assert "END-OF-ORIGINAL-OUTPUT" in retained.text


def test_background_source_preserves_the_real_bounded_output_not_a_full_log(tmp_path):
    from src import bg_jobs
    from src.task_notes_sources import capture_note_source

    job = bg_jobs.BgJob("run-a", "job-a", "test", str(tmp_path))
    for index in range(bg_jobs._RING_LINES + 1):
        job.append_output(f"line-{index}\n")
    retained = job.to_dict()
    key = SOURCE_KEY.validate_python({
        "kind": "block", "run_id": "run-a", "message_id": "m-a", "block_id": "bg-a",
    })
    source = capture_note_source({"run_id": "run-a", "messages": [{
        "id": "m-a", "agent": "Assistant", "contentBlocks": [
            {"id": "bg-a", "kind": "background-job", "payload": retained},
        ],
    }]}, key)
    assert source is not None
    assert "line-0\n" not in retained["output"]
    assert f"line-{bg_jobs._RING_LINES}\n" in retained["output"]
    assert source.data["payload"]["output"] == retained["output"]


def test_source_does_not_claim_unkeyed_rewind_snapshot_as_this_tool_version(shared_case, tmp_path):
    from src.file_rewind import snapshot_before_write
    from src.task_notes_sources import capture_note_source
    from src.workspace import bind_effective_workspace_root, release_effective_workspace_root

    target = tmp_path / "src" / "a.py"
    target.parent.mkdir()
    target.write_text("PRE-WRITE-SNAPSHOT", encoding="utf-8")
    token = bind_effective_workspace_root(tmp_path)
    try:
        snapshot_before_write("run-a", "src/a.py")
    finally:
        release_effective_workspace_root(token)
    index = tmp_path / ".clutch" / "rewind" / "run-a" / "snapshots.json"
    snapshot_bytes = index.read_bytes()
    entry = json.loads(snapshot_bytes)["entries"][0]
    assert entry["content"] == "PRE-WRITE-SNAPSHOT"
    assert not {"tool_id", "turn_id", "message_id"}.intersection(entry)
    target.write_text("CURRENT-FILE", encoding="utf-8")
    state = shared_case["input"]
    state["workspace_path"] = str(tmp_path)
    state["messages"][-1]["toolSteps"][0]["fileDiff"] = {"path": "src/a.py", "patch": "-a\n+b"}
    key = SOURCE_KEY.validate_python({
        "kind": "tool", "run_id": "run-a", "turn_id": "turn-b", "tool_id": "tool-b",
    })
    source = capture_note_source(state, key)
    assert source is not None
    assert "PRE-WRITE-SNAPSHOT" not in source.model_dump_json()
    assert "CURRENT-FILE" not in source.model_dump_json()
    assert index.read_bytes() == snapshot_bytes
    assert target.read_text(encoding="utf-8") == "CURRENT-FILE"


def test_sources_do_not_leak_hidden_fields_or_invent_turn(shared_case):
    state = shared_case["input"]
    message = state["messages"][-1]
    del message["turnId"]
    message["toolSteps"][0]["credential"] = "do-not-copy"
    message["contentBlocks"].extend([
        {"id": "thought", "kind": "thinking", "text": "private-thought"},
        {"id": "system", "kind": "system", "text": "internal-prompt"},
    ])
    state["messages"].append({"id": "hidden", "agent": "Supervisor", "text": "hidden-context"})
    captured = capture_note_sources(state)
    serialized = captured.model_dump_json()
    for secret in ["do-not-copy", "private-thought", "internal-prompt", "hidden-context"]:
        assert secret not in serialized
    assert not any(source.key.kind == "tool" and source.key.tool_id == "tool-b" for source in captured.sources)
    assert any(source.key.kind == "block" and source.key.message_id == "m-tool-b" for source in captured.sources)


def test_range_missing_and_cross_run_never_fall_back_to_other_sources(shared_case):
    state = shared_case["input"]
    captured = capture_note_sources(state, TaskNoteMessageRange(first_message_id="m-claim", last_message_id="m-tool-a"))
    assert captured.source_range.first_message_id == "m-claim"
    with pytest.raises(TaskNoteError, match="顺序"):
        capture_note_sources(state, TaskNoteMessageRange(first_message_id="m-tool-a", last_message_id="m-claim"))
    key = SOURCE_KEY.validate_python({"kind": "message", "run_id": "run-a", "message_id": "m-feedback"})
    assert resolve_note_source(key, captured) is None
    key.run_id = "run-b"
    with pytest.raises(TaskNoteError) as error:
        resolve_note_source(key, captured)
    assert error.value.detail["code"] == "SOURCE_OUT_OF_SCOPE"


def test_live_tool_has_real_turn_key_without_inventing_message_id(shared_case):
    state = shared_case["input"]
    state["assistant_stream"] = {"turn_id": "turn-live", "last_seq": 1, "blocks": [{"block_id": "block:0", "kind": "tool", "tool_step_id": "live-tool"}]}
    state["pending_tool_steps"] = [{"id": "live-tool", "tool": "Bash", "status": "running", "title": "本次执行"}]
    captured = capture_note_sources(state)
    key = SOURCE_KEY.validate_python({"kind": "tool", "run_id": "run-a", "turn_id": "turn-live", "tool_id": "live-tool"})
    assert resolve_note_source(key, captured).data["status"] == "running"
    assert not any(source.key.kind == "message" and source.key.message_id == "turn-live" for source in captured.sources)
    # No sealed answer identity yet, so capture must state the limitation.
    assert captured.source_range.coverage == "partial"


@pytest.mark.parametrize("earlier_segment_sealed", [True, False])
def test_live_supplement_sources_keep_location_and_execution_when_sealed(earlier_segment_sealed):
    from src.task_notes_service import _check_work_input
    from src.task_notes_sources import capture_note_source

    messages = [{"id": "A", "agent": "User", "text": "原任务"}]
    if earlier_segment_sealed:
        messages.append({"id": "F", "agent": "云宝", "turnId": "A",
                         "executionTurnId": "A", "text": "补充前的工作"})
    messages.append({"id": "B", "agent": "User", "text": "补充要求"})
    step = {"id": "after", "tool": "Read", "title": "读取计划", "status": "running"}
    state = {"run_id": "run", "messages": messages, "pending_tool_steps": [step],
             "assistant_stream": {"turn_id": "A", "segment_id": "B", "blocks": [
                 {"block_id": "block:1", "kind": "tool", "tool_step_id": "after"},
             ]}}
    original = deepcopy(state)
    key = SOURCE_KEY.validate_python({"kind": "tool", "run_id": "run",
                                      "turn_id": "B", "tool_id": "after"})
    live = capture_note_sources(state)
    source = resolve_note_source(key, live)
    assert source is not None
    assert source.data["executionTurnId"] == "A"
    assert capture_note_source(state, key).data["status"] == "running"
    assert capture_note_source(state, key.model_copy(update={"turn_id": "A"})) is None
    assert any("尚未封存" in item for item in live.source_range.limitations)
    assert state == original
    scoped = capture_note_sources(state, TaskNoteMessageRange(first_message_id="A", last_message_id="B"))
    assert not any(item.key.kind == "tool" for item in scoped.sources)

    sealed_state = {**state, "assistant_stream": None, "pending_tool_steps": [], "messages": [
        *messages, {"id": "G", "agent": "云宝", "turnId": "B", "executionTurnId": "A",
                    "text": "读取结束", "toolSteps": [{**step, "status": "completed"}]},
    ]}
    sealed = capture_note_sources(sealed_state)
    assert capture_note_source(sealed_state, key).data["status"] == "completed"
    for captured in (live, sealed):
        tools = [item for item in captured.sources if item.key.kind == "tool"]
        assert [item.key for item in tools] == [key]
        offered = [{**item.model_dump(mode="json"), "reference_id": str(i)}
                   for i, item in enumerate(captured.sources)]
        work = _check_work_input([{"target": {"node_id": "work", "report_revision": 1},
                                   "report_count": 1, "source_keys": [key]}], offered)
        assert work["captured_turn_count"] == 1
        assert work["items"][0]["known_turn_ids"] == ["A"]


def test_legacy_tool_and_receipt_without_turn_remain_message_scoped():
    state = {"run_id": "run-a", "messages": [{
        "id": "m-old", "agent": "Assistant", "text": "旧会话",
        "toolSteps": [{"id": "old-tool", "tool": "Bash", "detail": "old output"}],
        "todoList": [{"id": "todo-1", "content": "安装验证", "status": "pending"}],
        "planCard": {"steps": ["补验证"], "status": "approved", "toolCallId": "plan-call"},
    }]}
    captured = capture_note_sources(state)
    key = SOURCE_KEY.validate_python({"kind": "message", "run_id": "run-a", "message_id": "m-old"})
    source = resolve_note_source(key, captured)
    assert "old output" in source.text
    assert "安装验证" in source.text
    assert not any(item.key.kind == "tool" for item in captured.sources)
    key = SOURCE_KEY.validate_python({"kind": "interaction", "run_id": "run-a", "interaction_id": "plan-call"})
    assert resolve_note_source(key, captured).data["status"] == "approved"


@pytest.mark.parametrize("canonical", [True, False])
def test_question_source_uses_question_identity_not_plan_or_tool_alias(canonical):
    receipt = {
        "questionId": "question-old", "question": "先核验哪个问题？",
        "status": "answered", "answer": "停止按钮", "options": [],
        "toolCallId": "not-the-question-identity",
    }
    message = {"id": "m-question", "agent": "Assistant", "text": "已有反馈"}
    if canonical:
        message["contentBlocks"] = [{
            "id": "b-question", "kind": "interaction-receipt",
            "interaction": "question", "payload": receipt,
        }]
        message["questionCard"] = {**receipt, "questionId": "stale-alias", "answer": "旧别名"}
    else:
        message["questionCard"] = receipt
    state = {"run_id": "run-a", "messages": [message]}
    before = deepcopy(state)
    captured = capture_note_sources(state)
    key = SOURCE_KEY.validate_python({
        "kind": "interaction", "run_id": "run-a", "interaction_id": "question-old",
    })
    source = resolve_note_source(key, captured)
    assert source.data == receipt
    assert "停止按钮" in source.text
    assert [item.key.interaction_id for item in captured.sources if item.key.kind == "interaction"] == ["question-old"]
    assert state == before


def test_real_tool_preview_is_not_claimed_as_full_raw_output():
    from src.mcp_react import _tool_step_payload

    step = _tool_step_payload(
        tool_call_id="tool-long", name="run_terminal_cmd", arguments={"command": "tests"},
        status="completed", step_idx=1, detail="output line\n" * 500,
    )
    captured = capture_note_sources({"run_id": "run-a", "messages": [{
        "id": "m-tool", "agent": "Assistant", "turnId": "turn-tool",
        "toolSteps": [step], "contentBlocks": [{"id": "b-tool", "kind": "tool", "toolStepId": "tool-long"}],
    }]})
    key = SOURCE_KEY.validate_python({"kind": "tool", "run_id": "run-a", "turn_id": "turn-tool", "tool_id": "tool-long"})
    source = resolve_note_source(key, captured)
    assert source.data["detail"] == step["detail"]
    assert source.limitations  # existing owner stores a preview, not the raw log
    assert captured.source_range.coverage == "partial"


def test_message_file_changes_are_available_to_exact_source_references():
    from src.task_notes import TaskNoteSourceRef
    from src.task_notes_sources import validate_note_references

    key = {"kind": "message", "run_id": "run-a", "message_id": "m-file"}
    captured = capture_note_sources({"run_id": "run-a", "messages": [{
        "id": "m-file", "agent": "Assistant", "filesChanged": ["src/a.py"],
    }]})
    validate_note_references([
        TaskNoteSourceRef(key=key, excerpt="src/a.py"),
    ], captured)
    assert resolve_note_source(SOURCE_KEY.validate_python(key), captured).data[
        "filesChanged"
    ] == ["src/a.py"]


def test_unscoped_runtime_values_and_legacy_tool_preview_have_explicit_limits():
    captured = capture_note_sources({
        "run_id": "run-a", "agent_goal": {"text": "目标只留在当前状态"},
        "agent_todos": [{"content": "后端待办", "status": "pending"}],
        "messages": [{
            "id": "m-old", "agent": "Assistant", "toolSteps": [{
                "id": "old-tool", "tool": "Bash", "detail": "旧预览",
                "status": "completed",
            }],
        }],
    })
    assert captured.source_range.coverage == "partial"
    assert any("当前状态" in item for item in captured.source_range.limitations)
    key = SOURCE_KEY.validate_python({
        "kind": "message", "run_id": "run-a", "message_id": "m-old",
    })
    assert resolve_note_source(key, captured).limitations


def test_public_compaction_metadata_survives_without_opening_system_text():
    state = {"run_id": "run-a", "messages": [
        {"id": "m-hidden", "agent": "System", "text": "hidden prompt"},
        {"id": "m-compact", "agent": "System", "time": "2026-09-09 14:00:00",
         "text": "generated digest must not become original evidence",
         "metadata": {"secret": "private metadata", "origin": {
             "kind": "compaction_summary", "trigger": "auto",
             "tokensBefore": 900, "tokensAfter": 400, "prompt": "private prompt",
         }}},
    ]}
    before = deepcopy(state)
    captured = capture_note_sources(state)
    key = SOURCE_KEY.validate_python({
        "kind": "message", "run_id": "run-a", "message_id": "m-compact",
    })
    source = resolve_note_source(key, captured)
    assert source is not None
    assert source.data["time"] == "2026-09-09 14:00:00"
    assert source.data["metadata"] == {"origin": {
        "kind": "compaction_summary", "trigger": "auto",
        "tokensBefore": 900, "tokensAfter": 400,
    }}
    assert any("估算" in item for item in source.limitations)
    assert any("归档" in item for item in captured.source_range.limitations)
    assert captured.source_range.coverage == "partial"
    for hidden in ("hidden prompt", "generated digest", "private metadata", "private prompt"):
        assert hidden not in captured.model_dump_json()
    assert state == before


def test_compaction_positions_keep_real_identity_time_and_known_turn_only():
    from src.task_notes_sources import NoteSourceArchive

    first = {"id": "compressed-first", "agent": "System", "time": "2026-10-01T02:00:00Z",
             "text": "hidden digest", "turnId": "real-turn",
             "metadata": {"origin": {"kind": "compaction_summary"}}}
    second = {"id": "compressed-second", "agent": "System", "text": "hidden later digest",
              "metadata": {"origin": {"kind": "compaction_summary"}}}
    source = {"run_id": "run-a", "messages": [first, second, deepcopy(second)]}
    before = deepcopy(source)
    captured = capture_note_sources(source, archive=NoteSourceArchive(messages=[first, deepcopy(first)]))
    events = captured.source_range.model_dump(mode="json")["compactions"]
    assert events == [
        {"key": {"kind": "message", "run_id": "run-a", "message_id": "compressed-first"},
         "time": "2026-10-01T02:00:00Z", "turn_id": "real-turn"},
        {"key": {"kind": "message", "run_id": "run-a", "message_id": "compressed-second"},
         "time": None, "turn_id": None},
    ]
    assert capture_note_sources(source, archive=NoteSourceArchive()).source_range.compactions == captured.source_range.compactions
    assert "hidden" not in captured.model_dump_json()
    assert source == before


def test_compaction_positions_respect_selected_scope_and_missing_history():
    source = {"run_id": "run-a", "messages": [
        {"id": "compressed", "agent": "System", "metadata": {"origin": {"kind": "compaction_summary"}}},
        {"id": "tail", "agent": "Assistant", "text": "按现行要求推进"},
    ]}
    partial = capture_note_sources(source)
    assert len(partial.source_range.compactions) == 1
    assert partial.source_range.coverage == "partial"
    local = capture_note_sources(source, TaskNoteMessageRange(first_message_id="tail", last_message_id="tail"))
    assert not local.source_range.compactions
    assert "compactions" not in local.source_range.model_dump(mode="json")
    assert "compactions" not in TaskNotesDocument.model_validate(
        json.loads(FIXTURE.read_text())["document"]
    ).source_range.model_dump(mode="json")


@pytest.mark.parametrize("invalid", ["duplicate", "foreign"])
def test_compaction_positions_validate_recovered_scope_identity(invalid):
    raw = json.loads(FIXTURE.read_text())["document"]
    event = {"key": {"kind": "message", "run_id": raw["run_id"], "message_id": "compressed"},
             "time": None, "turn_id": None}
    raw["source_range"]["compactions"] = [event]
    assert len(TaskNotesDocument.model_validate(raw).source_range.compactions) == 1
    if invalid == "duplicate":
        raw["source_range"]["compactions"].append(deepcopy(event))
    else:
        event["key"]["run_id"] = "another-run"
    with pytest.raises(ValidationError, match="压缩位置"):
        TaskNotesDocument.model_validate(raw)


def test_existing_time_engine_turn_and_explicit_skill_are_not_lost():
    activation = {"id": "s-a", "name": "skill-a", "source": "user-slash", "args": "check"}
    captured = capture_note_sources({"run_id": "run-a", "messages": [
        {"id": "m-skill", "agent": "User", "time": "14:01", "text": "check",
         "skillActivation": {**activation, "body": "hidden expansion"}},
        {"id": "m-tool", "agent": "Assistant", "turnId": "turn-a",
         "timestamp": "2026-09-09T06:02:00Z", "runtimeEngine": "Clutch",
         "metadata": {"origin": {"kind": "restored"}, "secret": "hidden metadata"},
         "toolSteps": [{"id": "tool-a", "tool": "read_skill", "status": "failed"}],
         "contentBlocks": [{"id": "block:0", "kind": "tool", "toolStepId": "tool-a"}]},
        {"id": "m-no-time", "agent": "User", "text": "no time"},
    ]})
    messages = {item.key.message_id: item for item in captured.sources if item.key.kind == "message"}
    assert messages["m-skill"].data["legacy_evidence"]["skill"] == activation
    assert messages["m-tool"].data["timestamp"] == "2026-09-09T06:02:00Z"
    assert messages["m-tool"].data["runtimeEngine"] == "Clutch"
    assert messages["m-tool"].data["metadata"] == {"origin": {"kind": "restored"}}
    block = next(item for item in captured.sources if item.key.kind == "block")
    assert block.data["turnId"] == "turn-a"
    assert "time" not in messages["m-no-time"].data
    assert "timestamp" not in messages["m-no-time"].data
    assert "duration" not in block.data
    assert "hidden expansion" not in captured.model_dump_json()
    assert "hidden metadata" not in captured.model_dump_json()


def test_canonical_skill_activation_does_not_duplicate_legacy_or_copy_expansion():
    activation = {"id": "s-a", "name": "skill-a", "source": "user-slash"}
    captured = capture_note_sources({"run_id": "run-a", "messages": [{
        "id": "m-skill", "agent": "User", "skillActivation": activation,
        "contentBlocks": [{"id": "skill:0", "kind": "skill", "activation": {
            **activation, "body": "private expansion",
        }}],
    }]})
    message = next(item for item in captured.sources if item.key.kind == "message")
    block = next(item for item in captured.sources if item.key.kind == "block")
    assert "skill" not in message.data["legacy_evidence"]
    assert block.data["activation"] == activation


def test_legacy_tools_not_covered_by_canonical_blocks_are_still_captured():
    captured = capture_note_sources({"run_id": "run-a", "messages": [{
        "id": "m-old", "agent": "Assistant", "toolSteps": [
            {"id": "linked", "tool": "Read", "status": "completed"},
            {"id": "unlinked", "tool": "Read", "status": "failed"},
        ],
        "contentBlocks": [{"id": "block:0", "kind": "tool", "toolStepId": "linked"}],
    }]})
    message = next(item for item in captured.sources if item.key.kind == "message")
    assert [step["id"] for step in message.data["legacy_evidence"]["tools"]] == ["unlinked"]


def test_diagnostics_counts_same_turn_once_and_same_id_in_other_turn_separately(shared_case):
    from src.task_notes_sources import capture_note_diagnostics

    case = shared_case["diagnostics"]
    state = deepcopy(case["input"])
    assert capture_note_diagnostics(state).tool_statistics.model_dump() == case["tool_statistics"]
    # Sealing that same live call must not add a second call, and the stale
    # pending copy must not override the completed backend result.
    state["messages"].append({
        "id": "m-sealed", "agent": "Assistant", "turnId": "turn-live",
        "toolSteps": [{"id": "tool-live", "tool": "Bash", "status": "completed"}],
        "contentBlocks": [{"id": "block:0", "kind": "tool", "toolStepId": "tool-live"}],
    })
    result = capture_note_diagnostics(state)
    assert result.tool_statistics.total == 6
    assert result.tool_statistics.completed == 3
    assert result.tool_statistics.awaiting == 0
    assert result.tool_statistics.failed == 1  # Todo/grep success did not erase failure
    assert result.tool_statistics.failure_rate == 0.25
    assert "recovered" not in result.model_dump_json()
    assert "wasted" not in result.model_dump_json()


def test_missing_tool_identity_is_not_counted_as_known_coverage():
    captured = capture_note_sources({"run_id": "run-a", "messages": [{
        "id": "m-old", "agent": "Assistant",
        "toolSteps": [{"tool": "Read", "status": "completed"}],
    }]})
    assert captured.source_range.coverage == "partial"
    assert any("工具 ID" in reason for reason in captured.source_range.limitations)


def test_missing_tool_result_is_explicit_even_when_the_disclosure_is_sealed():
    captured = capture_note_sources({"run_id": "run-a", "messages": [{
        "id": "m-sealed", "agent": "Assistant", "turnId": "turn-a",
        "contentBlocks": [{
            "id": "b-tool", "kind": "tool", "toolStepId": "missing",
            "lifecycle": "sealed",
        }],
    }]})
    block = next(item for item in captured.sources if item.key.kind == "block")
    assert block.limitations
    assert captured.source_range.coverage == "partial"


def test_diagnostic_statistics_follow_tool_outcome_not_similarity_or_report_body():
    from src.task_notes_sources import capture_note_diagnostics

    state = {"run_id": "run-a", "messages": [{
        "id": "m-tools", "agent": "Assistant", "turnId": "turn-a",
        "toolSteps": [
            {"id": "read-1", "tool": "Read", "arguments": {"path": "a"}, "status": "completed"},
            {"id": "edit", "tool": "Edit", "arguments": {"path": "a"}, "status": "completed"},
            {"id": "read-2", "tool": "Read", "arguments": {"path": "a"}, "status": "completed"},
            {"id": "test", "tool": "Bash", "detail": "4 passed, 1 failed", "status": "failed"},
            {"id": "report", "tool": "submit_verification", "status": "completed",
             "verificationReport": {"status": "passed"}},
        ],
    }]}
    result = capture_note_diagnostics(state)
    assert result.tool_statistics.total == 5
    assert result.tool_statistics.failed == 1
    assert result.tool_statistics.failure_rate == 0.2
    assert "wasted" not in result.model_dump_json()
    assert "recovered" not in result.model_dump_json()
