"""Native record evidence keeps original identities and the root reading scope."""

from copy import deepcopy

import pytest
from pydantic import TypeAdapter, ValidationError

from src.task_notes import TaskNoteError, TaskNoteSourceKey
from test_pragma_runtime_source import fake_process, native_source


def native_page(record, execution="old-execution"):
    mission = record["runtime_ref"]["missionId"]
    turn = {
        "execution": {"executionId": execution, "rootInvocationId": "root"},
        "acceptedUsers": [{"messageId": "accepted", "text": "核对结果，尚未验收", "time": "2026-10-21T01:00:00Z"}],
        "invocations": [{"invocationId": "member", "prompt": "PRIVATE_INPUT", "terminalText": "PRIVATE_OUTPUT"}],
        "histories": [{"invocationId": "root", "contextId": "context", "messages": [
            {"sequence": 1, "message": {"role": "user", "content": "INJECTED_USER"}},
            {"sequence": 2, "runId": "model-run", "message": {"role": "assistant", "timestamp": 1000, "content": [
                {"type": "thinking", "thinking": "PRIVATE_THINKING"},
                {"type": "text", "text": "完成检查，仍需人工核验"},
                {"type": "toolCall", "id": "call", "name": "read_file", "arguments": {"path": "report.md"}},
            ]}},
            {"sequence": 3, "runId": "model-run", "message": {"role": "toolResult", "toolCallId": "call", "toolName": "read_file", "isError": False,
                "content": [{"type": "text", "text": "真实文件内容"}]}},
            {"sequence": 4, "source": {"parentSessionId": "member-session"}, "message": {"role": "assistant", "content": "PRIVATE_REPLAY"}},
            {"sequence": 5, "message": {"role": "custom", "display": False, "content": "HIDDEN_CUSTOM"}},
        ]}, {"invocationId": "member", "contextId": "private-context", "messages": [
            {"sequence": 2, "message": {"role": "assistant", "content": "PRIVATE_MEMBER"}},
        ]}],
        "interactionReceipts": [{"request": {"missionId": mission, "executionId": execution,
            "interactionId": "approval", "interaction": {"kind": "approval", "data": {"toolName": "apply_patch"}},
            "origin": {"invocationId": "member", "task": "PRIVATE_TASK"}},
            "response": {"decision": "approve"}, "sequence": 19, "time": "2026-10-21T01:01:00Z"}],
    }
    return {"runId": record["run_id"], "missionId": mission, "scope": {"kind": "root"},
        "historyPage": {"turns": [turn], "complete": True, "nextBeforeCursor": None}, "issues": []}


def message_key(record, **changes):
    return {"kind": "native_message", "run_id": record["run_id"], "mission_id": record["runtime_ref"]["missionId"],
        "execution_id": "old-execution", "invocation_id": "root", "context_id": "context", "sequence": 2, **changes}


def test_native_keys_require_full_original_locator(native_source):
    _, record, _ = native_source
    adapter = TypeAdapter(TaskNoteSourceKey)
    key = message_key(record)
    assert adapter.validate_python(key).model_dump() == key
    for field in ("mission_id", "execution_id", "invocation_id", "context_id", "sequence"):
        invalid = dict(key)
        invalid.pop(field)
        with pytest.raises(ValidationError):
            adapter.validate_python(invalid)
    for sequence in (True, -1, "2"):
        with pytest.raises(ValidationError):
            adapter.validate_python({**key, "sequence": sequence})


def test_capture_uses_only_public_root_evidence_and_real_users(native_source):
    from src.task_notes_native_sources import capture_native_note_page

    _, record, _ = native_source
    page = native_page(record)
    before = deepcopy(page)
    captured = capture_native_note_page(record["run_id"], page)
    assert page == before
    assert [source.key.kind for source in captured.sources] == ["native_user", "native_message", "native_message", "native_interaction"]
    assert captured.sources[1].key.model_dump() == message_key(record)
    assert captured.sources[0].data["agent"] == "User"
    assert captured.sources[-1].data.get("agent") != "User"  # approval is not acceptance of the task
    assert "真实文件内容" in captured.sources[2].text
    assert "read_file" in captured.sources[1].text
    assert captured.source_range.first_message_id is None
    assert captured.source_range.coverage == "retained_scope"
    serialized = captured.model_dump_json()
    for private in ("PRIVATE", "INJECTED_USER", "HIDDEN_CUSTOM"):
        assert private not in serialized


@pytest.mark.asyncio
async def test_exact_read_pages_original_history_never_selects_latest_or_member(native_source, monkeypatch):
    from src import task_notes_native_sources as sources

    _, record, _ = native_source
    latest = native_page(record, "latest-execution")
    latest["historyPage"]["nextBeforeCursor"] = "original-cursor"
    calls = []

    async def read(run_id, **query):
        calls.append((run_id, query))
        return native_page(record) if query.get("before_cursor") else latest

    monkeypatch.setattr(sources, "read_runtime_source", read)
    key = TypeAdapter(TaskNoteSourceKey).validate_python(message_key(record))
    result = await sources.read_native_note_source(record["run_id"], key)
    assert result.key == key
    assert calls == [(record["run_id"], {"page_limit": 20, "before_cursor": None}),
                     (record["run_id"], {"page_limit": 20, "before_cursor": "original-cursor"})]
    calls.clear()
    with pytest.raises(TaskNoteError) as error:
        await sources.read_native_note_source(record["run_id"], key.model_copy(update={"run_id": "other"}))
    assert error.value.status == 403 and not calls
    with pytest.raises(TaskNoteError) as error:
        await sources.read_native_note_source(record["run_id"], key.model_copy(update={"context_id": "other"}))
    assert error.value.status == 404
    with pytest.raises(TaskNoteError) as error:
        await sources.read_native_note_source(record["run_id"], key.model_copy(update={"invocation_id": "member"}))
    assert error.value.status == 404


def test_source_route_uses_original_reader_without_classic_state(native_source, monkeypatch, tmp_path):
    from src.routes import task_notes
    from src import run_history

    client, record, _ = native_source
    client.app.include_router(task_notes.router)
    page = native_page(record)
    transport, _ = fake_process(monkeypatch, record, reply={"source": page})
    monkeypatch.setattr(task_notes, "load_run_state", lambda *_: pytest.fail("Native source cannot require Classic State"))
    before = run_history._history_file().read_bytes()
    response = client.post(f"/api/yunbao/task-notes/{record['run_id']}/source", json=message_key(record))
    assert response.status_code == 200, response.text
    assert response.json()["key"] == message_key(record)
    assert transport["request"]["scope"] == {"kind": "root"}
    assert "PRIVATE" not in response.text
    assert run_history._history_file().read_bytes() == before
    assert not (tmp_path / "states/native-task.json").exists()
    # Saved record reads do not require a Classic state or start a Runtime.
    monkeypatch.setattr(task_notes, "load_run_state", lambda *_: None)
    assert client.get(f"/api/yunbao/task-notes/{record['run_id']}").status_code == 200


@pytest.mark.parametrize("change,code", [
    ({"missionId": "other"}, "SOURCE_OUT_OF_SCOPE"),
    ({"runId": "other"}, "SOURCE_OUT_OF_SCOPE"),
    ({"scope": {"kind": "invocation", "invocationId": "member"}}, "SOURCE_OUT_OF_SCOPE"),
])
def test_capture_rejects_foreign_or_private_scope(native_source, change, code):
    from src.task_notes_native_sources import capture_native_note_page

    _, record, _ = native_source
    page = {**native_page(record), **change}
    with pytest.raises(TaskNoteError) as error:
        capture_native_note_page(record["run_id"], page, mission_id=record["runtime_ref"]["missionId"])
    assert error.value.detail["code"] == code


def test_incomplete_archive_stays_partial_and_does_not_fabricate_messages(native_source):
    from src.task_notes_native_sources import capture_native_note_page

    _, record, _ = native_source
    page = native_page(record)
    page["historyPage"].update(complete=False, nextBeforeCursor="older")
    page["issues"] = [{"code": "PRAGMA_HISTORY_EXECUTION_MISSING", "message": "历史执行缺失"}]
    captured = capture_native_note_page(record["run_id"], page)
    assert captured.source_range.coverage == "partial"
    assert "历史执行缺失" in captured.source_range.limitations
    page.pop("historyPage")
    page.update(execution=None, acceptedUser={"messageId": "queued", "text": "not executed"})
    captured = capture_native_note_page(record["run_id"], page)
    assert not captured.sources
    assert captured.source_range.coverage == "partial"


def test_capture_skips_thinking_only_and_fails_on_unknown_or_oversized_evidence(native_source):
    from src import task_notes_native_sources as sources

    _, record, _ = native_source
    page = native_page(record)
    messages = page["historyPage"]["turns"][0]["histories"][0]["messages"]
    messages.append({"sequence": 6, "message": {"role": "assistant", "content": [
        {"type": "thinking", "thinking": "PRIVATE_THINKING_ONLY"},
    ]}})
    assert len(sources.capture_native_note_page(record["run_id"], page).sources) == 4
    messages[-1]["message"] = {"role": "new-sdk-role", "content": "Do not silently lose evidence"}
    with pytest.raises(TaskNoteError) as error:
        sources.capture_native_note_page(record["run_id"], page)
    assert error.value.detail["code"] == "SOURCE_INVALID"
    messages[-1]["message"] = {"role": "assistant", "content": "x" * sources.MAX_DIAGNOSTIC_CHARACTERS}
    with pytest.raises(TaskNoteError) as error:
        sources.capture_native_note_page(record["run_id"], page)
    assert error.value.status == 413


@pytest.mark.asyncio
async def test_read_one_source_is_not_blocked_by_an_unrelated_large_message(native_source, monkeypatch):
    from src import task_notes_native_sources as sources

    _, record, _ = native_source
    page = native_page(record)
    page["historyPage"]["turns"][0]["histories"][0]["messages"].append({
        "sequence": 99, "message": {"role": "assistant", "content": "x" * sources.MAX_DIAGNOSTIC_CHARACTERS},
    })

    async def read(*args, **kwargs):
        return page

    monkeypatch.setattr(sources, "read_runtime_source", read)
    key = TypeAdapter(TaskNoteSourceKey).validate_python(message_key(record))
    assert (await sources.read_native_note_source(record["run_id"], key)).key == key
    with pytest.raises(TaskNoteError) as error:
        await sources.read_native_note_source(record["run_id"], key.model_copy(update={"sequence": 99}))
    assert error.value.status == 413


@pytest.mark.asyncio
async def test_exact_read_surfaces_archive_error_and_stops_repeated_cursor(native_source, monkeypatch):
    from src import task_notes_native_sources as sources
    from src.pragma_source import PragmaSourceError

    _, record, _ = native_source
    key = TypeAdapter(TaskNoteSourceKey).validate_python(message_key(record))

    async def unavailable(*args, **kwargs):
        raise PragmaSourceError(503, "PRAGMA_SOURCE_UNAVAILABLE", "Original archive is unavailable")

    monkeypatch.setattr(sources, "read_runtime_source", unavailable)
    with pytest.raises(TaskNoteError) as error:
        await sources.read_native_note_source(record["run_id"], key)
    assert error.value.status == 503
    assert error.value.detail["code"] == "PRAGMA_SOURCE_UNAVAILABLE"
    calls = []

    async def repeated(run_id, **query):
        calls.append(query)
        page = native_page(record, "latest-execution")
        page["historyPage"]["nextBeforeCursor"] = "unchanged"
        return page

    monkeypatch.setattr(sources, "read_runtime_source", repeated)
    with pytest.raises(TaskNoteError) as error:
        await sources.read_native_note_source(record["run_id"], key)
    assert error.value.status == 502
    assert len(calls) == 2
