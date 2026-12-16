"""Readable history is not the model's compacted request window."""

from copy import deepcopy
import json

import pytest

from src.compaction import compact_run_messages
from src.state import initial_state


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["network", "empty", "length", "cancelled"])
async def test_failed_summary_preserves_original_request_and_disk(monkeypatch, tmp_path, failure):
    import asyncio
    from types import SimpleNamespace
    from src.chat_history import history_for_llm
    from src.llm.http_complete import LLMOutputLimitError
    from src.run_state_store import load_run_state, save_run_state

    state = initial_state("failed-summary")
    state["messages"] = [
        {"id": f"m-{i}", "agent": "User" if i % 2 == 0 else "Assistant",
         "text": "可以，只处理当前 v4，不动归档。" if i == 2 else f"message {i}"}
        for i in range(8)
    ]
    before = deepcopy(state)
    save_run_state(state)
    persisted = load_run_state(state["run_id"])

    def summarize(*args, **kwargs):
        if failure == "cancelled":
            raise asyncio.CancelledError()
        if failure == "network":
            raise RuntimeError("synthetic network unavailable")
        if failure == "length":
            raise LLMOutputLimitError("synthetic length", has_tool_calls=False)
        return "   "

    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    monkeypatch.setattr("src.compaction.get_archive_dir", lambda _: tmp_path)
    expected_error = asyncio.CancelledError if failure == "cancelled" else RuntimeError
    with pytest.raises(expected_error):
        await compact_run_messages(state["run_id"], state)
    assert state == before
    assert load_run_state(state["run_id"]) == persisted
    assert history_for_llm(state["messages"]) == history_for_llm(before["messages"])


@pytest.mark.asyncio
async def test_actual_digest_input_keeps_approval_version_and_failed_receipt(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from src.chat_history import history_for_llm

    state = initial_state("synthetic-approval-compaction")
    state["messages"] = [
        {"id": "u0", "agent": "User", "text": "检查并优化 deck.pptx。"},
        {"id": "a0", "agent": "Assistant", "text": "是否开始？"},
        {"id": "u1", "agent": "User", "text": "可以，只处理当前 v4，不动归档。"},
        {"id": "a1", "agent": "Assistant", "text": "读取失败，尚未读取。", "toolSteps": [
            {"id": "read1", "tool": "read_file", "status": "failed", "title": "read deck.pptx",
             "detail": "permission_denied"},
        ]},
        {"id": "u2", "agent": "User", "text": "先分析这次失败，不要绕过权限。"},
        {"id": "a2", "agent": "Assistant", "text": "需要读取授权。"},
        {"id": "u3", "agent": "User", "text": "尚未授权，仅分析。"},
        {"id": "a3", "agent": "Assistant", "text": "给出原因分析。"},
    ]
    before = deepcopy(state["messages"])
    requests = []

    def summarize(messages, **kwargs):
        requests.append(deepcopy(messages))
        return "当前 v4，用户曾允许优化；读取被拒绝。当前仅分析，不能绕过权限。"

    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    monkeypatch.setattr("src.compaction.get_archive_dir", lambda _: tmp_path)
    await compact_run_messages(state["run_id"], state)
    assert len(requests) == 1
    actual = requests[0][-1]["content"]
    assert "可以，只处理当前 v4，不动归档。" in actual
    assert "permission_denied" in actual and "failed" in actual and "deck.pptx" in actual
    assert actual.index("Assistant: 是否开始？") < actual.index("User: 可以，只处理当前 v4")
    retained = history_for_llm(state["messages"])
    assert [m["content"] for m in retained[-4:]] == [m["text"] for m in before[-4:]]
    assert [m for m in state["messages"] if m["id"] in {v["id"] for v in before}] == before


@pytest.mark.asyncio
async def test_compaction_model_receives_retained_result_beyond_display_preview(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from src.chat_history import history_for_llm
    from src.mcp_react import _tool_step_payload

    payload = json.dumps({
        "packageEntries": [f"ppt/slides/_rels/relation-{i:03}.xml" for i in range(60)],
        "title": "山岚", "slideCount": 1, "openedInApp": False,
        "visualReviewPerformed": False,
    }, ensure_ascii=False)
    command = "inspect --fields title,body,slideCount /" + "long-directory/" * 40 + "exact-target-v4.pptx"
    step = _tool_step_payload(tool_call_id="inspect-1", name="run_terminal_cmd",
                              arguments={"command": command},
                              status="completed", step_idx=1, detail=payload)
    state = initial_state("compaction-retained-result")
    state["messages"] = [
        {"id": "u0", "agent": "User", "text": "检查 deck-v4.pptx。"},
        {"id": "a0", "agent": "Assistant", "text": "已取得检查结果。", "toolSteps": [step]},
        {"id": "u1", "agent": "User", "text": "只分析，不要再执行工具。"},
        {"id": "a1", "agent": "Assistant", "text": "可以依据已有结果分析。"},
        {"id": "u2", "agent": "User", "text": "哪些结论有证据？"},
        {"id": "a2", "agent": "Assistant", "text": "我会区分检查范围。"},
        {"id": "u3", "agent": "User", "text": "先整理已知事实。"},
        {"id": "a3", "agent": "Assistant", "text": "正在整理。"},
    ]
    before = deepcopy(state["messages"])
    requests = []

    def summarize(messages, **kwargs):
        requests.append(deepcopy(messages))
        return "已检查标题和页数，未打开或做视觉验收。"

    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    monkeypatch.setattr("src.compaction.get_archive_dir", lambda _: tmp_path)
    await compact_run_messages(state["run_id"], state)
    actual = requests[0][-1]["content"]
    assert "山岚" in actual
    assert '"slideCount": 1' in actual
    assert '"openedInApp": false' in actual
    assert '"visualReviewPerformed": false' in actual
    assert "inspect-1" in actual and "a0" in actual
    assert command in actual, "The summary needs the original call target and inspection scope"
    assert [m for m in state["messages"] if m["id"] in {v["id"] for v in before}] == before
    # Raw bodies inform the summary; they must not become an uncompressed
    # mandatory tail on every subsequent request.
    assert "relation-059.xml" not in str(history_for_llm(state["messages"]))
    assert command not in str(history_for_llm(state["messages"])), "Do not pin full call arguments into the digest tail"


@pytest.mark.asyncio
async def test_compaction_retained_results_share_one_bounded_request_budget(monkeypatch):
    from types import SimpleNamespace
    from src.compaction import _generate_llm_digest

    requests = []
    messages = [{
        "id": f"answer-{i}", "agent": "Assistant", "text": "已取得结果。",
        "toolSteps": [{"id": f"call-{i}", "tool": "read_file", "status": "completed",
                       "detail": "预览", "arguments": {"path": f"file-{i}", "content": "y" * 10000}, "result": {
                           "status": "complete", "text": f"HEAD-{i}:" + "x" * 10000 + f":TAIL-{i}",
                           "characters": 10020, "retainedCharacters": 10020,
                       }}],
    } for i in range(20)]
    before = deepcopy(messages)

    def summarize(messages, **kwargs):
        requests.append(deepcopy(messages))
        return "小摘要"

    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    digest = await _generate_llm_digest(messages)
    actual = requests[0][-1]["content"]
    for i in range(20):
        assert f"HEAD-{i}:" in actual and f":TAIL-{i}" in actual
    assert actual.count("x") + actual.count("y") <= 64000
    assert all(f"file-{i}" in actual for i in range(20))
    assert "middle omitted" in actual
    assert "HEAD-0:" not in digest
    assert messages == before


@pytest.mark.asyncio
async def test_compaction_withholds_legacy_sensitive_arguments(monkeypatch):
    from types import SimpleNamespace
    from src.compaction import _build_critical_context, _generate_llm_digest

    messages = [{"id": "a", "agent": "Assistant", "text": "", "toolSteps": [{
        "id": "legacy", "tool": "run_terminal_cmd", "status": "completed",
        "title": "Run", "detail": "SYNTHETIC_PRIVATE_OUTPUT",
        "arguments": {"command": "cat /workspace/" + "long/" * 100 + ".env"},
    }]}]
    requests = []
    def summarize(messages, **kwargs):
        requests.append(deepcopy(messages))
        return "摘要"
    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    critical = _build_critical_context(initial_state("legacy-sensitive"), messages)
    await _generate_llm_digest(messages, critical_context=critical)
    assert "withheld" in str(requests)
    assert "SYNTHETIC_PRIVATE_OUTPUT" not in str(requests)
    assert ".env" not in str(requests)


@pytest.mark.asyncio
async def test_compaction_preserves_call_positions_and_incomplete_legacy_scope(monkeypatch):
    from types import SimpleNamespace
    from src.compaction import _generate_llm_digest

    messages = [{"id": f"a-{i}", "agent": "Assistant", "text": "", "toolSteps": [{
        "id": "reused-id", "tool": "read_file", "status": status,
        "arguments": {"path": f"target-{i}.md", "offset": i + 1, "limit": 2},
    }]} for i, status in enumerate(("failed", "cancelled"))]
    requests = []
    def summarize(messages, **kwargs):
        requests.append(deepcopy(messages))
        return "范围仍在，不能作为成功证明。"
    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    await _generate_llm_digest(messages)
    text = requests[0][-1]["content"]
    assert text.index("target-0.md") < text.index("target-1.md")
    assert text.count("reused-id") == 2
    assert '"status": "failed"' in text and '"status": "cancelled"' in text
    assert "Tool result" not in text, "Do not manufacture a full result for legacy calls"


@pytest.mark.asyncio
@pytest.mark.parametrize("status,retained_status", [("failed", "complete"), ("cancelled", "complete"), ("completed", "truncated")])
async def test_compaction_call_status_is_not_overwritten_by_retention_status(monkeypatch, status, retained_status):
    from types import SimpleNamespace
    from src.compaction import _generate_llm_digest

    messages = [{"id": "a", "agent": "Assistant", "text": "", "toolSteps": [{
        "id": "call", "tool": "read_file", "status": status, "arguments": {"path": "note.md"},
        "result": {"status": retained_status, "text": "retained response", "characters": 17, "retainedCharacters": 17},
    }]}]
    requests = []
    def summarize(messages, **kwargs):
        requests.append(deepcopy(messages))
        return "摘要"
    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    await _generate_llm_digest(messages)
    headers = [json.loads(line.split(" ", 2)[2]) for line in requests[0][-1]["content"].splitlines() if line.startswith("Tool ")]
    assert len(headers) == 2
    assert all(header["status"] == status for header in headers)
    assert headers[1]["retained_status"] == retained_status


@pytest.mark.asyncio
@pytest.mark.parametrize("withheld", [True, False])
async def test_compaction_does_not_reintroduce_sensitive_tool_preview(monkeypatch, withheld):
    from types import SimpleNamespace
    from src.compaction import _build_critical_context, _generate_llm_digest

    sentinel = "SYNTHETIC_CREDENTIAL_NOT_FOR_MODEL"
    messages = [{
        "id": "sensitive-answer", "agent": "Assistant", "text": "受保护结果。",
        "toolSteps": [{"id": "sensitive-call", "tool": "read_file", "status": "completed",
                       "title": "read .env", "detail": f"password={sentinel}",
                       "result": {"status": "withheld" if withheld else "complete",
                                  **({} if withheld else {"text": f"password={sentinel}"})}}],
    }]
    critical = _build_critical_context(initial_state("sensitive-compaction"), messages)
    requests = []

    def summarize(messages, **kwargs):
        requests.append(deepcopy(messages))
        return "敏感正文不可用"

    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    digest = await _generate_llm_digest(messages, critical_context=critical)
    assert sentinel not in str(requests)
    assert sentinel not in digest
    assert "read_file" in digest and "completed" in digest


@pytest.fixture
def history(monkeypatch, tmp_path):
    state = initial_state("run-history-boundary")
    state.update(workspace_path=str(tmp_path), messages=[
        {"id": f"m-{i}", "agent": "User" if i % 2 == 0 else "Assistant",
         "text": f"Original message {i}"}
        for i in range(12)
    ])
    monkeypatch.setattr("src.compaction.get_archive_dir", lambda _: tmp_path)

    async def summarize(*args, **kwargs):
        return "Bounded summary"

    monkeypatch.setattr("src.compaction._generate_llm_digest", summarize)
    return state


@pytest.mark.asyncio
async def test_repeated_compaction_preserves_readable_ids_but_bounds_model_request(history):
    from src.chat_history import history_for_llm
    from src.run_state_store import load_run_state

    original = deepcopy(history["messages"])
    await compact_run_messages(history["run_id"], history)
    history["messages"].extend([
        {"id": "m-12", "agent": "User", "text": "Continue"},
        {"id": "m-13", "agent": "Assistant", "text": "New result"},
    ])
    await compact_run_messages(history["run_id"], history)
    messages = history["messages"]
    assert [m for m in messages if m["id"].startswith("m-")][:12] == original
    assert len(messages) == 16
    request = history_for_llm(messages, with_sources=True)
    assert len(request) == 6
    assert [m["yunbao_input_sources"][0]["id"] for m in request[2:]] == [
        "m-10", "m-11", "m-12", "m-13",
    ]
    assert load_run_state(history["run_id"])["messages"] == messages


@pytest.mark.asyncio
async def test_save_failure_does_not_mutate_live_history_or_usage(history, monkeypatch):
    before = deepcopy(history)

    def fail_save(_):
        raise OSError("disk full")

    monkeypatch.setattr("src.run_state_store.save_run_state", fail_save)
    with pytest.raises(OSError, match="disk full"):
        await compact_run_messages(history["run_id"], history)
    assert history == before


@pytest.mark.asyncio
async def test_changed_history_during_summary_is_not_overwritten(history, monkeypatch):
    async def append_during_summary(*args, **kwargs):
        history["messages"].append({"id": "new", "agent": "User", "text": "New request"})
        return "Stale summary"

    monkeypatch.setattr("src.compaction._generate_llm_digest", append_during_summary)
    await compact_run_messages(history["run_id"], history)
    assert len(history["messages"]) == 13
    assert history["messages"][-1]["id"] == "new"
    assert not any(m["id"].startswith("system_digest_") for m in history["messages"])


@pytest.mark.asyncio
async def test_compacted_history_forks_and_undoes_without_archive_dependency(history, monkeypatch):
    from src.chat_turn_edit import undo_latest_chat_turn
    from src.session_fork import fork_session
    from src.run_state_store import load_run_state
    from src.task_notes_sources import read_note_archive, _messages_with_archive

    await compact_run_messages(history["run_id"], history)
    monkeypatch.setattr("src.session_guard.require_task_session", lambda _: {"title": "Task"})
    branch = fork_session(history["run_id"], at_message_id="m-3")
    child = load_run_state(branch["run_id"])
    assert [m["id"] for m in child["messages"]] == [f"m-{i}" for i in range(4)]
    undone = undo_latest_chat_turn(history, expected_latest_user_message_id="m-10").state
    assert [m["id"] for m in _messages_with_archive(undone, read_note_archive(undone))] == [
        m["id"] for m in undone["messages"]
    ]
    assert not any(m["id"] in {"m-10", "m-11"} for m in undone["messages"])


@pytest.mark.parametrize("retained_end", [11, 12])
def test_legacy_archive_does_not_resurrect_undone_tail(tmp_path, retained_end):
    from src.task_notes_sources import read_note_archive, _messages_with_archive

    originals = [{"id": f"m-{i}", "agent": "User", "text": str(i)} for i in range(14)]
    first = {"id": "d-1", "agent": "System", "text": "Summary 1",
             "metadata": {"origin": {"kind": "compaction_summary"}}}
    second = {"id": "d-2", "agent": "System", "text": "Summary 2",
              "metadata": {"origin": {"kind": "compaction_summary"}}}
    # Snapshot before each of two legacy compactions.
    rows = originals[:12] + [originals[0], first, *originals[8:]]
    directory = tmp_path / "runs" / "archive"
    directory.mkdir(parents=True)
    (directory / "run-old.jsonl").write_text(
        "".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8",
    )
    # Original current tail was 10..13, then the last two user messages were undone.
    state = {"run_id": "run-old", "workspace_path": str(tmp_path),
             "messages": [originals[0], second, *originals[10:retained_end]]}
    restored = _messages_with_archive(state, read_note_archive(state))
    assert [m["id"] for m in restored] == [
        *[f"m-{i}" for i in range(8)], "d-1", "m-8", "m-9", "d-2",
        *[f"m-{i}" for i in range(10, retained_end)],
    ]
    state["messages"] = []
    assert _messages_with_archive(state, read_note_archive(state)) == []


def test_runner_keeps_inserted_boundary_and_independent_events_in_order():
    from src.chat_runner import ChatRunner

    root = {"id": "root", "text": "root"}
    tail = {"id": "tail", "text": "old"}
    event = {"id": "bg", "text": "background finished"}
    digest = {"id": "digest", "text": "summary"}
    merged = ChatRunner._merge_live_messages(
        [root, tail, event], [root, digest, {**tail, "text": "new"}],
    )
    assert [m["id"] for m in merged] == ["root", "digest", "tail", "bg"]
    assert merged[2]["text"] == "new"


@pytest.mark.asyncio
@pytest.mark.parametrize("new_message_count", [0, 1, 3])
async def test_handoff_after_auto_compaction_uses_new_summary_and_preserves_order(
    history, monkeypatch, new_message_count,
):
    from src import main
    from src.chat_history import history_for_llm, model_request_messages
    from src.run_state_store import load_run_state
    from src.task_notes_sources import capture_note_sources

    run_id = history["run_id"]
    originals = deepcopy(history["messages"])
    await compact_run_messages(run_id, history)
    first = history["messages"][-5]
    extra = [{"id": f"extra-{i}", "agent": "User", "text": "保留出处"}
             for i in range(new_message_count)]
    history["messages"].extend(extra)
    monkeypatch.setitem(main._run_states, run_id, history)
    monkeypatch.setattr(main, "_require_task_session", lambda _: None)
    result = await main.yunbao_handoff_compact(main.HandoffCompactRequest(
        run_id=run_id, summary="两页简报保留出处，等待负责人验收",
    ))

    saved = load_run_state(run_id)
    events = capture_note_sources(saved).source_range.compactions
    assert len(events) == 2 and events[0].key.message_id == first["id"]
    messages = saved["messages"]
    assert [m for m in messages if m["agent"] != "System"] == originals + extra
    window = model_request_messages(messages)
    assert window[1]["id"] == events[1].key.message_id
    assert "等待负责人验收" in str(history_for_llm(messages))
    assert window[2:] == (originals[-4:] + extra)[-6:]
    assert result["kept"] == len(window) - 2


@pytest.mark.asyncio
async def test_manual_handoff_compaction_keeps_originals_and_request_window(history, monkeypatch):
    from src import main
    from src.chat_history import history_for_llm

    monkeypatch.setattr(main, "_require_task_session", lambda _: None)
    main._run_states[history["run_id"]] = history
    originals = deepcopy(history["messages"])
    await main.yunbao_handoff_compact(main.HandoffCompactRequest(
        run_id=history["run_id"], summary="Manual handoff summary",
    ))
    updated = main._run_states[history["run_id"]]
    assert [m for m in updated["messages"] if m["id"].startswith("m-")] == originals
    request = history_for_llm(updated["messages"])
    assert len(request) == 8
    assert "Manual handoff summary" in request[1]["content"]
    assert [m["content"] for m in request[2:]] == [m["text"] for m in originals[-6:]]


@pytest.mark.asyncio
async def test_manual_handoff_refuses_to_change_an_active_turn(history, monkeypatch):
    from fastapi import HTTPException
    from src import main

    monkeypatch.setattr(main, "_require_task_session", lambda _: None)
    history["status"] = "running"
    main._run_states[history["run_id"]] = history
    with pytest.raises(HTTPException) as raised:
        await main.yunbao_handoff_compact(main.HandoffCompactRequest(
            run_id=history["run_id"], summary="Do not interrupt current execution",
        ))
    assert raised.value.status_code == 409


@pytest.mark.asyncio
async def test_manual_compaction_cannot_overwrite_a_turn_started_during_summary(history, monkeypatch):
    from fastapi import HTTPException
    from src import main
    from src.routes.chat_commands import compact_run
    from src.run_state_store import load_run_state, save_run_state

    main._run_states[history["run_id"]] = history
    started = deepcopy(history)
    started["status"] = "running"
    started["messages"].append({"id": "next-turn", "agent": "User", "text": "Next request"})

    async def start_next_turn(*args, **kwargs):
        main._run_states[history["run_id"]] = started
        save_run_state(started)
        return "Obsolete summary"

    monkeypatch.setattr("src.compaction._generate_llm_digest", start_next_turn)
    with pytest.raises(HTTPException) as raised:
        await compact_run(history["run_id"])
    assert raised.value.status_code == 409
    assert main._run_states[history["run_id"]] is started
    assert load_run_state(history["run_id"])["messages"][-1]["id"] == "next-turn"
