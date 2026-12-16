"""Native records use the existing summary transaction, not a shadow transcript."""

import asyncio
import json

import pytest

from src import task_notes_store as store
from src.task_notes import TaskNoteError
from test_pragma_runtime_source import native_source
from test_task_notes_native_sources import native_page
from test_task_notes_service import organization_candidate, router_for


def update_body(**changes):
    return {"request_id": "native-update", "model_id": "chosen", "document_id": None,
            "expected_revision": 0, "range": None, "entry_ids": None, **changes}


def native_candidate(payload, *, confirmation="native_user", evidence_role="toolResult"):
    sources = payload["sources"]["sources"]
    user = next(row for row in sources if row["key"]["kind"] == confirmation)
    tool = next(row for row in sources if row["data"].get("message", {}).get("role") == evidence_role)
    statement = {"text": "核对结果，尚未验收", "basis": "source", "sources": [user["reference_id"]]}
    entry = {"title": "核对文件", "task_context": statement,
             "requirements": [{**statement, "state": "confirmed"}],
             "feedback": [], "attempts": [], "reviews": [], "relations": [],
             "evidence": [{"id": "file-read", "kind": "tool_result", "scope": "文件读取回执",
                           "outcome": "passed", "text": "文件已读取，不代表内容通过验收", "basis": "source",
                           "sources": [tool["reference_id"]]}]}
    return organization_candidate(entry)


@pytest.fixture
def native_notes(native_source, monkeypatch):
    from src.routes.task_notes import router
    from src import task_notes_native_sources as sources

    client, record, _ = native_source
    client.app.include_router(router)
    pages = []

    async def read(run_id, **query):
        assert run_id == record["run_id"]
        pages.append(query)
        return native_page(record)

    monkeypatch.setattr(sources, "read_runtime_source", read)
    return client, record, pages


def test_native_update_persists_and_restores_exact_evidence_without_classic_state(native_notes, monkeypatch):
    from src.run_state_store import load_run_state
    from src.task_notes_service import resume_note_updates

    client, record, pages = native_notes
    run_id = record["run_id"]
    base = f"/api/yunbao/task-notes/{run_id}"
    calls = []

    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        calls.append(payload)
        return json.dumps(native_candidate(payload))

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    result = client.post(base + "/update", json=update_body())
    assert result.status_code == 200, result.text
    saved = store.load(run_id)
    assert saved.revision == 1 and saved.entries[0].requirements[0].state == "confirmed"
    key = saved.entries[0].evidence[0].sources[0].key
    assert key.kind == "native_message" and key.execution_id == "old-execution" and key.sequence == 3
    assert load_run_state(run_id) is None
    assert "PRIVATE" not in json.dumps(calls) and "INJECTED_USER" not in json.dumps(calls)
    assert client.post(base + "/update", json=update_body()).status_code == 200
    assert len(calls) == 1 and len(pages) == 1, "Saved retry must not reread or rerun a model"
    resume_note_updates()  # transient operation state is not the durable record
    assert client.get(base).json()["document"] == saved.model_dump(mode="json")
    snapshot = store.snapshot_for_recovery(run_id)
    store.clear_active(run_id)
    store.restore_recovery(run_id, snapshot)
    assert client.get(base).json()["document"] == saved.model_dump(mode="json")
    source = client.post(base + "/source", json=key.model_dump(mode="json"))
    assert source.status_code == 200 and "真实文件内容" in source.json()["text"]
    assert len(calls) == 1 and "文件已读取" in store.progress_path(run_id).read_text()
    conflicting = {**snapshot, "document": {**snapshot["document"], "revision": 2}}
    with pytest.raises(TaskNoteError, match="不能覆盖恢复"):
        store.restore_recovery(run_id, conflicting)
    assert store.load(run_id) == saved


@pytest.mark.parametrize("changes", [{"confirmation": "native_interaction"}, {"evidence_role": "assistant"}])
def test_native_update_cannot_promote_approval_or_agent_claim_to_verification(native_notes, monkeypatch, changes):
    client, record, _ = native_notes

    async def response(**kwargs):
        return json.dumps(native_candidate(json.loads(kwargs["messages"][1]["content"]), **changes))

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    result = client.post(f"/api/yunbao/task-notes/{record['run_id']}/update", json=update_body())
    assert result.status_code == 422, result.text
    assert store.load(record["run_id"]) is None


def test_native_update_rejects_classic_range_without_reading_or_saving(native_notes):
    client, record, pages = native_notes
    result = client.post(f"/api/yunbao/task-notes/{record['run_id']}/update", json=update_body(
        range={"first_message_id": "fake", "last_message_id": "fake"}))
    assert result.status_code == 400 and result.json()["detail"]["code"] == "NATIVE_RANGE_UNSUPPORTED"
    assert not pages and store.load(record["run_id"]) is None


def test_native_check_saves_actual_sources_and_reuses_saved_receipt(native_notes, monkeypatch):
    client, record, pages = native_notes
    calls = []

    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        calls.append(payload)
        user = next(row for row in payload["sources"]["sources"] if row["key"]["kind"] == "native_user")
        return json.dumps({"check": {"findings": [], "unknowns": [{"text": "仍需用户核验", "basis": "inference", "sources": [user["reference_id"]]}]}})

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    base = f"/api/yunbao/task-notes/{record['run_id']}"
    result = client.post(base + "/update", json=update_body(purpose="check"))
    assert result.status_code == 200, result.text
    saved = store.load(record["run_id"])
    assert saved.checks[-1].unknowns[0].sources[0].key.kind == "native_user"
    assert client.post(base + "/update", json=update_body(purpose="check")).status_code == 200
    assert len(calls) == len(pages) == 1
    assert client.get(base + "/attention").status_code == 200


def test_native_diagnostics_and_exact_observation_do_not_generate_or_mirror_state(native_notes):
    from src.run_state_store import load_run_state

    client, record, _ = native_notes
    base = f"/api/yunbao/task-notes/{record['run_id']}"
    result = client.get(base + "/diagnostics")
    assert result.status_code == 200, result.text
    diagnostic = result.json()
    assert diagnostic["tool_statistics"]["total"] == 1
    assert diagnostic["tool_statistics"]["completed"] == 1
    assert diagnostic["availability"]["request_usage"] == "unavailable"
    assert "PRIVATE" not in json.dumps(diagnostic)
    source = diagnostic["sources"][2]
    body = {"request_id": "observe-native", "document_id": None, "expected_revision": 0,
            "text": "已读文件，尚待验收", "sources": [{"key": source["key"], "excerpt": "真实文件内容"}], "related_entry_ids": []}
    saved = client.post(base + "/observations", json=body)
    assert saved.status_code == 201, saved.text
    assert client.post(base + "/observations", json=body).status_code == 200
    assert load_run_state(record["run_id"]) is None
    assert client.post(base + "/source", json=source["key"]).status_code == 200
    entry = saved.json()["document"]["entries"][0]
    entry_key = {"kind": "entry", "run_id": record["run_id"], "document_id": saved.json()["document"]["id"], "entry_id": entry["id"]}
    assert client.post(base + "/source", json=entry_key).status_code == 200
    small = client.get(base + "/diagnostics?recent_messages=1").json()
    assert len(small["sources"]) == 1 and small["source_range"]["coverage"] == "partial"
    assert client.get(base + "/diagnostics?first_message_id=x&last_message_id=y").status_code == 400


def test_native_diagnostics_keep_execution_scope_and_unknown_tool_results(native_notes, monkeypatch):
    from src import task_notes_native_sources as sources
    client, record, _ = native_notes
    page = native_page(record)
    later = native_page(record, "later")["historyPage"]["turns"][0]
    later["histories"][0]["messages"][2]["message"].pop("isError")
    page["historyPage"]["turns"].append(later)

    async def read(*args, **kwargs):
        return page

    monkeypatch.setattr(sources, "read_runtime_source", read)
    base = f"/api/yunbao/task-notes/{record['run_id']}"
    stats = client.get(base + "/diagnostics").json()["tool_statistics"]
    assert stats["total"] == 2 and stats["completed"] == stats["unknown"] == 1
    page["missionId"] = "wrong-mission"
    assert client.get(base + "/diagnostics").status_code == 403
    page["missionId"] = record["runtime_ref"]["missionId"]
    page.pop("historyPage")
    assert client.get(base + "/diagnostics").status_code == 404


def test_native_diagnostics_count_reused_tool_ids_in_distinct_model_runs(native_notes, monkeypatch):
    from copy import deepcopy
    from src import task_notes_native_sources as sources

    client, record, _ = native_notes
    page = native_page(record)
    messages = page["historyPage"]["turns"][0]["histories"][0]["messages"]
    resumed = deepcopy(messages[1:3])
    for item in resumed:
        item["runId"] = "resumed-model-run"
        item["sequence"] += 10
    resumed[-1]["message"]["isError"] = True
    messages.extend(resumed)

    async def read(*args, **kwargs):
        return page

    monkeypatch.setattr(sources, "read_runtime_source", read)
    diagnostic = client.get(f"/api/yunbao/task-notes/{record['run_id']}/diagnostics").json()
    assert diagnostic["tool_statistics"]["total"] == 2
    assert diagnostic["tool_statistics"]["completed"] == 1
    assert diagnostic["tool_statistics"]["failed"] == 1
    assert diagnostic["tool_statistics"]["failure_rate"] == 0.5


def test_native_recent_sources_follow_actual_message_and_human_timing(native_notes, monkeypatch):
    from datetime import datetime
    from src import task_notes_native_sources as sources

    client, record, _ = native_notes
    page = native_page(record)
    turn = page["historyPage"]["turns"][0]
    turn["acceptedUsers"].append({"messageId": "follow-up", "text": "补充：核对原文件", "time": "2026-10-21T01:01:30Z"})
    messages = turn["histories"][0]["messages"]
    messages[1]["message"]["timestamp"] = datetime.fromisoformat("2026-10-21T01:00:30+00:00").timestamp() * 1000
    messages[2]["message"]["timestamp"] = datetime.fromisoformat("2026-10-21T01:02:00+00:00").timestamp() * 1000

    async def read(*args, **kwargs):
        return page

    monkeypatch.setattr(sources, "read_runtime_source", read)
    base = f"/api/yunbao/task-notes/{record['run_id']}/diagnostics"
    diagnostic = client.get(base).json()
    assert [row["key"]["kind"] for row in diagnostic["sources"]] == [
        "native_user", "native_message", "native_interaction", "native_user", "native_message",
    ]
    latest = client.get(base + "?recent_messages=1").json()
    assert latest["sources"][0]["key"]["sequence"] == 3
    assert latest["tool_statistics"]["completed"] == 1
    assert latest["source_range"]["coverage"] == "partial"


@pytest.mark.parametrize("change,expected", [("wrong-excerpt", 422), ("foreign", 403), ("freeze", 409)])
def test_native_observation_rechecks_original_evidence_and_save_admission(native_notes, monkeypatch, change, expected):
    from src import task_notes_native_sources as sources, run_history
    client, record, _ = native_notes
    base = f"/api/yunbao/task-notes/{record['run_id']}"
    source = client.get(base + "/diagnostics").json()["sources"][2]
    if change == "foreign":
        source["key"]["mission_id"] = "other-mission"
    if change == "freeze":
        original = sources.read_native_note_source
        async def freeze_after_read(*args):
            result = await original(*args)
            run_history.upsert_session({**record, "frozen": True})
            return result
        monkeypatch.setattr(sources, "read_native_note_source", freeze_after_read)
    body = {"request_id": "bad-observation", "document_id": None, "expected_revision": 0,
            "text": "人工观察", "sources": [{"key": source["key"], "excerpt": "不属于原文" if change == "wrong-excerpt" else "真实文件内容"}], "related_entry_ids": []}
    response = client.post(base + "/observations", json=body)
    assert response.status_code == expected, response.text
    assert store.load(record["run_id"]) is None


def test_native_check_reads_original_workspace_attachment_and_keeps_saved_document(native_notes, monkeypatch, tmp_path):
    from src import task_notes_native_sources as sources, run_history, workspace
    client, record, _ = native_notes
    original, current = tmp_path / "original", tmp_path / "current"
    original.mkdir()
    current.mkdir()
    original.joinpath("plan.md").write_text("原任务的方案依据")
    current.joinpath("plan.md").write_text("其他项目的同名文件")
    bound = workspace.add_workspace(str(original))
    record.update(workspace_id=bound["id"], runtime_ref={**record["runtime_ref"], "workspacePath": str(original)})
    run_history.upsert_session(record)
    workspace.add_workspace(str(current))
    page = native_page(record)
    page["historyPage"]["turns"][0]["acceptedUsers"][0]["attachments"] = [{"id": "plan", "kind": "file", "path": str(original / "plan.md"), "name": "plan.md"}]
    async def read(*args, **kwargs):
        return page
    async def response(**kwargs):
        payload = json.loads(kwargs["messages"][1]["content"])
        file = next(row for row in payload["sources"]["sources"] if row["key"]["kind"] == "file")
        assert "原任务的方案依据" in json.dumps(file, ensure_ascii=False)
        assert "其他项目的同名文件" not in json.dumps(payload, ensure_ascii=False)
        reference = file["data"]["document_read"]["segments"][0]["reference_id"]
        return json.dumps({"check": {"findings": [], "unknowns": [{"text": "文件内容尚需核验", "basis": "inference", "sources": [reference]}]}})
    monkeypatch.setattr(sources, "read_runtime_source", read)
    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    base = f"/api/yunbao/task-notes/{record['run_id']}"
    saved = client.post(base + "/update", json=update_body(purpose="check"))
    assert saved.status_code == 200, saved.text
    document = saved.json()["document"]
    read_key = document["checks"][0]["document_reads"][0]["key"]
    original.joinpath("plan.md").write_text("后来修改的文件")
    reread = client.post(base + "/source", json=read_key)
    assert reread.status_code == 200 and "原任务的方案依据" in reread.json()["text"]
    assert "后来修改" not in reread.json()["text"]
    observation = client.post(base + "/observations", json={"request_id": "file-observation", "document_id": document["id"], "expected_revision": document["revision"],
        "text": "依据当时读取的方案", "sources": [{"key": read_key, "excerpt": "原任务的方案依据"}], "related_entry_ids": []})
    assert observation.status_code == 201, observation.text


@pytest.mark.parametrize("operation", ["read", "update", "cancel"])
def test_note_owner_rejects_invalid_run_id_as_input_error(native_notes, operation):
    from fastapi.testclient import TestClient

    original, _, _ = native_notes
    client = TestClient(original.app, raise_server_exceptions=False)
    base = "/api/yunbao/task-notes/bad!"
    result = client.get(base) if operation == "read" else client.post(
        base + "/" + operation, json=update_body() if operation == "update" else {"request_id": "native-update"})
    assert result.status_code == 422, result.text
    assert result.json()["detail"]["code"] == "INVALID_INPUT"


@pytest.mark.parametrize("change", [{"isError": None}, {"toolName": "submit_verification"}, {"isError": True}])
def test_native_unknown_report_and_failed_tool_cannot_become_passed(native_notes, monkeypatch, change):
    from src import task_notes_native_sources as sources

    client, record, _ = native_notes

    async def read(*args, **kwargs):
        page = native_page(record)
        page["historyPage"]["turns"][0]["histories"][0]["messages"][2]["message"].update(change)
        return page

    async def response(**kwargs):
        return json.dumps(native_candidate(json.loads(kwargs["messages"][1]["content"])))

    monkeypatch.setattr(sources, "read_runtime_source", read)
    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    result = client.post(f"/api/yunbao/task-notes/{record['run_id']}/update", json=update_body())
    assert result.status_code == 422, result.text
    assert store.load(record["run_id"]) is None


def test_native_freeze_during_model_request_prevents_late_save(native_notes, monkeypatch):
    from src.run_history import update_run_record

    client, record, _ = native_notes

    async def response(**kwargs):
        update_run_record(record["run_id"], {"frozen": True})
        return json.dumps(native_candidate(json.loads(kwargs["messages"][1]["content"])))

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    result = client.post(f"/api/yunbao/task-notes/{record['run_id']}/update", json=update_body())
    assert result.status_code == 409, result.text
    assert store.load(record["run_id"]) is None


@pytest.mark.parametrize("purpose", ["organize", "check"])
def test_native_budget_never_discards_failed_tool_receipt(native_source, purpose):
    from src.task_notes import TaskNoteUpdateRequest
    from src.task_notes_native_sources import capture_native_note_page
    from src.task_notes_service import _bounded_update_input

    _, record, _ = native_source
    page = native_page(record)
    tool = page["historyPage"]["turns"][0]["histories"][0]["messages"][2]["message"]
    tool.update(isError=True, content=[{"type": "text", "text": "FAILED_FACT " * 7000}])
    captured = capture_native_note_page(record["run_id"], page)
    with pytest.raises(TaskNoteError) as error:
        _bounded_update_input(captured, None, [], TaskNoteUpdateRequest.model_validate(update_body(purpose=purpose)),
                              system="", budget=3000)
    assert error.value.detail["code"] == "MATERIAL_TOO_LARGE"


async def test_native_cancel_during_capture_does_not_call_model_or_save(native_source, monkeypatch):
    import httpx
    from src.routes.task_notes import router
    from src import task_notes_native_sources as sources, task_notes_service as service

    client, record, _ = native_source
    client.app.include_router(router)
    entered, cancelled = asyncio.Event(), asyncio.Event()

    async def read(*args, **kwargs):
        entered.set()
        try:
            await asyncio.Future()
        finally:
            cancelled.set()

    async def response(**kwargs):
        pytest.fail("Cancelled capture must not call the model")

    monkeypatch.setattr(sources, "read_runtime_source", read)
    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    base = f"/api/yunbao/task-notes/{record['run_id']}"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=client.app), base_url="http://local") as http:
        updating = asyncio.create_task(http.post(base + "/update", json=update_body()))
        try:
            await asyncio.wait_for(entered.wait(), 2)
            response = await http.post(base + "/cancel", json={"request_id": "native-update"})
            assert response.status_code == 202
            await asyncio.wait_for(cancelled.wait(), 2)
            assert (await updating).status_code == 409
            assert store.load(record["run_id"]) is None and service.note_operation(record["run_id"]) is None
        finally:
            updating.cancel()
            await asyncio.gather(updating, return_exceptions=True)
