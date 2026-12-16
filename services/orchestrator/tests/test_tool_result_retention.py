"""Actual returned text stays on its original call, not in live transport."""

import asyncio
import json
from copy import deepcopy

import pytest

from src.mcp_react import _tool_step_payload
from src.chat_runner import _canonical_tool_step
from src.chat_ws_events import serialize_clutch_state, send_state_patch, send_message_event
from src.task_notes import ToolSourceKey
from src.task_notes_sources import capture_note_source, capture_note_sources


def result_step(text, *, status="completed", arguments=None):
    return _tool_step_payload(
        tool_call_id="call-1", name="test_tool", arguments=arguments or {},
        status=status, step_idx=1, detail=text,
    )


def state_for(step):
    return {"run_id": "run_result", "messages": [{
        "id": "message-1", "agent": "Assistant", "turnId": "turn-1",
        "text": "done", "toolSteps": [step], "contentBlocks": [{
            "id": "block-1", "seq": 0, "kind": "tool",
            "lifecycle": "sealed", "toolStepId": "call-1",
        }],
    }]}


@pytest.mark.parametrize("status", ["completed", "failed"])
def test_keeps_exact_returned_text_past_preview(status):
    raw = "  <html>" + "正文\n" * 800 + "TAIL </html>\r\n"
    step = result_step(raw, status=status)
    assert step["result"]["text"] == raw
    assert step["result"]["status"] == "complete"
    assert step["result"]["characters"] == len(raw)
    assert _canonical_tool_step(step)["result"] == step["result"]
    assert "TAIL" not in step["detail"]


def test_bounded_text_empty_result_and_no_fabricated_running_result():
    result = result_step("x" * 64001)["result"]
    assert result == {"status": "truncated", "characters": 64001,
                      "retainedCharacters": 64000, "text": "x" * 64000}
    assert result_step("")["result"]["text"] == ""
    assert "result" not in result_step("partial", status="running")


@pytest.mark.parametrize("arguments,text", [
    ({}, "x" * 2000 + " Authorization: Bearer fixture-secret"),
    ({"path": ".env"}, "DATABASE=fixture-secret"),
])
def test_sensitive_markers_do_not_retain_body(arguments, text):
    result = result_step(text, arguments=arguments)["result"]
    assert result["status"] == "withheld"
    assert result["retainedCharacters"] == 0
    assert "text" not in result


def test_withheld_tool_has_no_preview_or_mcp_copy_in_live_and_reopened_cards():
    step = result_step("Authorization: synthetic-private", arguments={"path": ".env"})
    # Older sessions can still carry the pre-retention preview alongside the marker.
    step.update(detail="Authorization: synthetic-private", title="Read .env",
                mcpResult={"structuredContent": {"value": "synthetic-private"}})
    state = state_for(step)
    state["pending_tool_steps"] = [deepcopy(step)]
    view = serialize_clutch_state(state)
    for card in (view["messages"][0]["toolSteps"][0], view["pending_tool_steps"][0]):
        assert card["id"] == step["id"] and card["status"] == "completed"
        assert card["result"]["status"] == "withheld"
        assert "synthetic-private" not in json.dumps(card)
        assert ".env" not in json.dumps(card)
    for captured in (capture_note_sources(state), capture_note_sources(state, include_tool_results=True)):
        assert "synthetic-private" not in captured.model_dump_json()
    assert step["detail"] == "Authorization: synthetic-private"


def test_request_evidence_preserves_positions_empty_arguments_and_missing_old_fields():
    from src.tool_result import tool_step_evidence_for_request

    steps = [
        {"id": "reused", "status": "failed", "arguments": {"path": "first.md"}},
        {"id": "reused", "status": "cancelled", "arguments": {}},
        {"id": "legacy", "status": "completed", "detail": "old preview"},
    ]
    original = deepcopy(steps)
    evidence = tool_step_evidence_for_request(steps)
    assert json.loads(evidence[0]["arguments"]["text"]) == {"path": "first.md"}
    assert json.loads(evidence[1]["arguments"]["text"]) == {}
    assert evidence[2] == {}
    assert all("result" not in item for item in evidence)
    assert steps == original


@pytest.mark.parametrize("marker", [".env", "PASSWORD=synthetic", "Authorization: synthetic"])
def test_arguments_privacy_is_checked_before_budget_truncation(marker):
    from src.tool_result import tool_step_evidence_for_request, tool_step_content_is_withheld

    step = {"id": "legacy", "title": "short preview", "detail": "private output",
            "arguments": {"command": "head" + "x" * 40000 + "/" + marker + " " + "x" * 40000 + "tail"}}
    assert tool_step_content_is_withheld(step)
    assert tool_step_evidence_for_request([step]) == [{}]


def test_live_and_sealed_transport_omit_result_body_without_mutating_owner():
    step = result_step("preview\n" + "x" * 2000 + "SECRET_TAIL")
    state = state_for(step)
    state["pending_tool_steps"] = [deepcopy(step)]
    original = deepcopy(state)
    payloads = []

    class Socket:
        async def send_text(self, text):
            payloads.append(json.loads(text))

    payloads.append(serialize_clutch_state(state))
    asyncio.run(send_state_patch(Socket(), "run_result", state))
    asyncio.run(send_message_event(Socket(), "run_result", state["messages"][0], "chat"))
    assert "SECRET_TAIL" not in json.dumps(payloads)
    assert all("result" in json.dumps(payload) for payload in payloads)
    assert state == original


def test_explicit_source_reads_body_but_automatic_capture_stays_preview():
    step = result_step("x" * 2000 + "TAIL_EVIDENCE")
    state = state_for(step)
    key = ToolSourceKey(kind="tool", run_id="run_result", turn_id="turn-1", tool_id="call-1")
    source = capture_note_source(state, key)
    assert source.data["result"]["text"].endswith("TAIL_EVIDENCE")
    assert "TAIL_EVIDENCE" in source.text
    assert not any("只" in item and "预览" in item for item in source.limitations)
    automatic = capture_note_sources(state)
    assert "TAIL_EVIDENCE" not in automatic.model_dump_json()
    assert any("按需" in item for source in automatic.sources for item in source.limitations)


def test_old_preview_is_not_invented_as_full_result():
    step = result_step("old")
    step.pop("result", None)
    source = capture_note_source(state_for(step), ToolSourceKey(
        kind="tool", run_id="run_result", turn_id="turn-1", tool_id="call-1",
    ))
    assert "result" not in source.data
    assert any("预览" in item for item in source.limitations)


def test_result_follows_cold_read_clear_and_original_recovery():
    from src.run_state_store import (
        save_run_state, load_run_state, archive_run_state_before_clear,
        read_clear_archive, delete_run_state,
    )
    from src.state import initial_state

    state = {**initial_state("run_result"), **state_for(result_step("x" * 2000 + "COLD_TAIL"))}
    save_run_state(state)
    cold = load_run_state("run_result")
    assert cold["messages"][0]["toolSteps"][0]["result"]["text"].endswith("COLD_TAIL")
    backup = archive_run_state_before_clear(cold)
    save_run_state({**cold, "messages": []})
    assert load_run_state("run_result")["messages"] == []
    recovered = read_clear_archive(backup)["state"]
    assert recovered["messages"] == cold["messages"]
    delete_run_state("run_result")
    assert load_run_state("run_result") is None
    assert read_clear_archive(backup)["state"]["messages"] == cold["messages"]


def test_scoped_source_api_and_manual_evidence_keep_tail_without_model_replay():
    from fastapi.testclient import TestClient
    from src.main import app
    from src.run_state_store import save_run_state
    from src.state import initial_state
    from src.chat_history import history_for_llm

    client = TestClient(app)
    state = {**initial_state("run_result"), **state_for(result_step("x" * 2000 + "TAIL_EVIDENCE"))}
    save_run_state(state)
    key = {"kind": "tool", "run_id": "run_result", "turn_id": "turn-1", "tool_id": "call-1"}
    response = client.post("/api/yunbao/task-notes/run_result/source", json=key)
    assert response.status_code == 200
    assert response.json()["data"]["result"]["text"].endswith("TAIL_EVIDENCE")
    bad = client.post("/api/yunbao/task-notes/run_result/source", json={**key, "turn_id": "other"})
    assert bad.status_code == 404
    wrong_run = client.post("/api/yunbao/task-notes/run_result/source", json={**key, "run_id": "run_other"})
    assert wrong_run.status_code == 403
    # The current turn's bounded retained result is model evidence, not just a
    # UI preview. Explicit source reads still enforce the exact run/turn key.
    assert "TAIL_EVIDENCE" in json.dumps(history_for_llm(state["messages"]))
    later = [*state['messages'], {'id': 'u-next', 'agent': 'User', 'text': '新任务'},
             {'id': 'a-next', 'agent': 'Assistant', 'text': '只回答新任务'}]
    assert "TAIL_EVIDENCE" not in json.dumps(history_for_llm(later))
    observed = client.post("/api/yunbao/task-notes/run_result/observations", json={
        "request_id": "observed-tail", "document_id": None, "expected_revision": 0,
        "text": "保留实际尾部证据", "sources": [{"key": key, "excerpt": "TAIL_EVIDENCE"}],
        "related_entry_ids": [],
    })
    assert observed.status_code == 201, observed.text


def test_storage_failure_is_not_reported_as_saved(monkeypatch):
    from pathlib import Path
    from src.run_state_store import save_run_state, load_run_state
    from src.state import initial_state

    state = {**initial_state("run_result"), **state_for(result_step("retained"))}
    monkeypatch.setattr(Path, "replace", lambda *_: (_ for _ in ()).throw(OSError("disk full")))
    with pytest.raises(OSError, match="disk full"):
        save_run_state(state)
    assert load_run_state("run_result") is None


def test_notes_tool_read_does_not_open_task_record_scope():
    from fastapi.testclient import TestClient
    from src.main import app
    from src.run_state_store import save_run_state
    from src.state import initial_state

    state = {**initial_state("run_result"), **state_for(result_step("notes result")),
             "conversation_scope": "note_companion"}
    save_run_state(state)
    client = TestClient(app)
    key = {"kind": "tool", "run_id": "run_result", "turn_id": "turn-1", "tool_id": "call-1"}
    assert client.post("/api/yunbao/task-notes/run_result/source", json=key).status_code == 403
    result = client.post("/api/runs/run_result/tool-result", json=key)
    assert result.status_code == 200
    assert result.json()["data"]["result"]["text"] == "notes result"
    assert client.post("/api/runs/run_result/tool-result", json={**key, "run_id": "run_other"}).status_code == 403
