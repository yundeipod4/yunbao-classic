"""Task records are explicit product writes, never a second chat runner."""

import json
import asyncio
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.main import app
from src.run_state_store import load_run_state, save_run_state
from src.state import initial_state

client = TestClient(app)
BASE = "/api/yunbao/task-notes/run-a"


def update_body(**changes):
    return {"request_id": "update", "model_id": "chosen", "document_id": None,
            "expected_revision": 0, "range": None, "entry_ids": None, **changes}


def full_update_candidate():
    from test_task_notes_service import creation, organization_candidate, statement

    entry = creation()
    entry["task_context"] = statement("暂停以后还在执行", "m-feedback")
    entry["requirements"] = []
    return organization_candidate(entry)


@pytest.fixture
async def task_notes_http():
    """Original routes over a real local socket, isolated by conftest."""
    import socket
    import httpx
    import uvicorn

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(
            app, lifespan="off", log_level="critical", ws="websockets-sansio",
        ))
        serving = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(3):
                while not server.started:
                    await asyncio.sleep(0.01)
            async with httpx.AsyncClient(
                base_url=f"http://127.0.0.1:{listener.getsockname()[1]}",
                timeout=httpx.Timeout(2, read=0.3),
            ) as http:
                yield http
        finally:
            server.should_exit = True
            await asyncio.wait_for(serving, 3)


async def test_legacy_silent_wait_times_out_and_cancels_without_saving(monkeypatch, task_notes_http):
    import httpx
    from src import task_notes_service, task_notes_store
    from test_task_notes_service import router_for

    cancelled = asyncio.Event()
    calls = []

    async def slow_response(**kwargs):
        calls.append(kwargs)
        try:
            await asyncio.sleep(0.9)
            return '{"updates": [], "creates": []}'
        except asyncio.CancelledError:
            cancelled.set()
            raise

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(slow_response))
    with pytest.raises(httpx.ReadTimeout):
        await task_notes_http.post(BASE + "/update", json=update_body())
    await asyncio.wait_for(cancelled.wait(), 1)
    assert len(calls) == 1
    assert task_notes_service.note_operation("run-a") is None
    assert task_notes_store.load("run-a") is None


async def test_one_request_survives_read_idle_limit_until_validated_result(monkeypatch, task_notes_http):
    from src import task_notes_store
    from test_task_notes_service import router_for

    calls = []

    async def slow_response(**kwargs):
        calls.append(kwargs)
        await asyncio.sleep(0.9)
        return json.dumps(full_update_candidate())

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(slow_response))
    monkeypatch.setattr("src.routes.task_notes._NOTE_KEEPALIVE_SECONDS", 0.05, raising=False)
    before = deepcopy(load_run_state("run-a"))
    response = await task_notes_http.post(
        BASE + "/update", json=update_body(), headers={"Accept": "application/x-ndjson"},
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/x-ndjson")
    events = [json.loads(line) for line in response.text.splitlines() if line.strip()]
    assert len(events) == 1 and events[0]["type"] == "result"
    assert events[0]["data"]["document"]["revision"] == 1
    assert task_notes_store.load("run-a").revision == 1
    assert len(calls) == 1 and load_run_state("run-a") == before


async def test_stream_disconnect_cancels_original_model_without_late_save(monkeypatch, task_notes_http):
    from src import task_notes_service, task_notes_store
    from test_task_notes_service import router_for

    started, cancelled = asyncio.Event(), asyncio.Event()
    calls = []

    async def late_response(**kwargs):
        calls.append(kwargs)
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.set()
            return '{"updates": [], "creates": []}'

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(late_response))
    async with task_notes_http.stream(
        "POST", BASE + "/update", json=update_body(), headers={"Accept": "application/x-ndjson"},
    ) as response:
        async for chunk in response.aiter_bytes():
            assert chunk == b"\n"
            await asyncio.wait_for(started.wait(), 1)
            break
    await asyncio.wait_for(cancelled.wait(), 1)
    assert task_notes_service.note_operation("run-a") is None
    assert task_notes_store.load("run-a") is None
    assert len(calls) == 1


@pytest.mark.parametrize("phase", ["headers", "keepalive"])
async def test_stream_send_failure_releases_operation_even_before_iteration(monkeypatch, phase):
    from fastapi import Request
    from starlette.requests import ClientDisconnect
    from src.routes.task_notes import update_task_notes
    from src import task_notes_service, task_notes_store
    from src.task_notes import TaskNoteUpdateRequest
    from test_task_notes_service import router_for

    async def response(**kwargs):
        await asyncio.Event().wait()

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    scope = {"type": "http", "asgi": {"spec_version": "2.4"},
             "headers": [(b"accept", b"application/x-ndjson")]}
    streamed = await update_task_notes("run-a", TaskNoteUpdateRequest(**update_body()), Request(scope))

    async def receive():
        await asyncio.Event().wait()

    async def send(message):
        if phase == "headers" or message["type"] == "http.response.body":
            raise OSError("client closed connection")

    with pytest.raises(ClientDisconnect):
        await streamed(scope, receive, send)
    await asyncio.gather(streamed.operation, return_exceptions=True)
    assert task_notes_service.note_operation("run-a") is None
    assert task_notes_store.load("run-a") is None


@pytest.mark.parametrize("candidate", ['{"unrecognized": "not a valid result"}', '{"updates": [], "creates": []}'])
async def test_stream_validation_failure_is_one_error_not_saved_success(monkeypatch, task_notes_http, candidate):
    from src import task_notes_store
    from test_task_notes_service import router_for

    calls = []

    async def invalid_response(**kwargs):
        calls.append(kwargs)
        return candidate

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(invalid_response))
    response = await task_notes_http.post(
        BASE + "/update", json=update_body(), headers={"Accept": "application/x-ndjson"},
    )
    assert response.status_code == 200  # Headers only acknowledge the open stream.
    assert response.json()["type"] == "error"
    assert response.json()["status"] == 422
    assert response.json()["detail"]["code"] == "INVALID_SUMMARY"
    assert task_notes_store.load("run-a") is None and len(calls) == 1


@pytest.mark.parametrize("purpose", ["extract", "compare"])
async def test_stream_experience_candidates_return_without_saving(monkeypatch, task_notes_http, purpose):
    from src import task_notes_store
    from test_task_note_experiences import generated_example, extract_request, setup_record
    from test_task_note_experience_comparisons import setup_comparison
    from test_task_notes_service import router_for

    if purpose == "extract":
        state, document, material = setup_record()
        body = extract_request(document, material)
        candidate = {"candidates": [generated_example()], "reason": None}
    else:
        state, document, _, body, comparison = setup_comparison(monkeypatch)
        candidate = {"candidates": [comparison]}
    save_run_state(state)
    original_state = deepcopy(load_run_state(state["run_id"]))
    before = task_notes_store.record_path(state["run_id"]).read_bytes()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(candidate)

    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    result = await task_notes_http.post(
        f'/api/yunbao/task-notes/{state["run_id"]}/experiences/{purpose}',
        json=body.model_dump(mode="json"), headers={"Accept": "application/x-ndjson"},
    )
    assert result.status_code == 200
    assert result.json()["type"] == "result"
    assert len(result.json()["data"]["candidates"]) == 1
    assert task_notes_store.record_path(state["run_id"]).read_bytes() == before
    assert load_run_state(state["run_id"]) == original_state
    assert len(calls) == 1


@pytest.mark.parametrize("accept", ["application/json", "application/x-ndjson"])
async def test_update_http_concurrency_cancel_and_saved_receipt(monkeypatch, task_source, accept):
    import httpx
    from test_task_notes_service import router_for
    started, release = asyncio.Event(), asyncio.Event()
    calls = []
    async def response(**kwargs):
        calls.append(kwargs)
        started.set()
        await release.wait()
        return json.dumps(full_update_candidate())
    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    before = deepcopy(load_run_state("run-a"))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
        first = asyncio.create_task(http.post(BASE + "/update", json=update_body(), headers={"Accept": accept}))
        try:
            await asyncio.wait_for(started.wait(), 1)
            operation = (await http.get(BASE)).json()["operation"]
            assert operation == {"request_id": "update", "status": "generating", "started_at": operation["started_at"]}
            assert operation["started_at"]
            assert (await http.get(BASE)).json()["operation"] == operation
            duplicate = asyncio.create_task(http.post(BASE + "/update", json=update_body(), headers={"Accept": accept}))
            conflict = await http.post(BASE + "/update", json=update_body(model_id="different"))
            assert conflict.status_code == 409 and conflict.json()["detail"]["code"] == "REQUEST_CONFLICT"
            busy = await http.post(BASE + "/update", json=update_body(request_id="different"))
            assert busy.status_code == 409
            release.set()
            one, two = await asyncio.gather(first, duplicate)
            assert one.status_code == 200 and one.json() == two.json()
            saved = one.json()["data"] if accept == "application/x-ndjson" else one.json()
            assert (await http.post(BASE + "/update", json=update_body())).json() == saved
            cancelled = await http.post(BASE + "/cancel", json={"request_id": "update"})
            assert cancelled.json() == {"status": "saved", **saved}
            assert len(calls) == 1 and load_run_state("run-a") == before
        finally:
            release.set()
            await first


@pytest.mark.parametrize("accept", ["application/json", "application/x-ndjson"])
@pytest.mark.parametrize("target,status", [("run-missing", 404), ("run-a", 503)])
async def test_update_rejects_missing_task_or_model_before_router(target, status, accept):
    import httpx
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
        result = await http.post(f"/api/yunbao/task-notes/{target}/update", json=update_body(model_id=None), headers={"Accept": accept})
        assert result.status_code == status
        assert result.json()["detail"]["code"] == ("SOURCE_NOT_FOUND" if status == 404 else "MODEL_UNAVAILABLE")


async def test_failed_stop_keeps_admission_closed_until_original_stop_retry(monkeypatch, task_source):
    import httpx
    from src import main
    from test_task_notes_service import router_for

    def failed_interrupt(run_id):
        raise OSError("owned Shell still alive")

    async def response(**kwargs):
        return json.dumps(full_update_candidate())

    monkeypatch.setattr(main, "_chat_runner", None)
    monkeypatch.setattr(main, "_interrupt_plain_chat_shell", failed_interrupt)
    main._run_states["run-a"] = deepcopy(task_source)
    with pytest.raises(main.HTTPException):
        await main.stop_run("run-a")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
        denied = await http.post(BASE + "/update", json=update_body())
        assert denied.status_code == 409 and denied.json()["detail"]["code"] == "UPDATE_IN_PROGRESS"
        monkeypatch.setattr(main, "_interrupt_plain_chat_shell", lambda _: None)
        await main.stop_run("run-a")
        monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
        assert (await http.post(BASE + "/update", json=update_body())).status_code == 200
    assert main._run_states["run-a"]["messages"] == task_source["messages"]


@pytest.mark.parametrize("accept", ["application/json", "application/x-ndjson"])
@pytest.mark.parametrize("action", ["cancel", "clear", "delete", "freeze"])
async def test_record_lifecycle_invalidates_inflight_response(monkeypatch, task_source, action, accept):
    import httpx
    from src import main, task_notes_store
    from src.run_history import upsert_session
    from test_task_notes_service import router_for
    started, released = asyncio.Event(), asyncio.Event()
    async def response(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            # Even a misbehaving upstream cannot write back after invalidation.
            return '{"updates": [], "creates": []}'
        finally:
            released.set()
    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    upsert_session({"run_id": "run-a", "status": "idle"})
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
        first = asyncio.create_task(http.post(BASE + "/update", json=update_body(), headers={"Accept": accept}))
        try:
            await asyncio.wait_for(started.wait(), 1)
            if action == "cancel":
                result = await http.post(BASE + "/cancel", json={"request_id": "update"})
                assert result.status_code == 202
            elif action == "clear":
                await asyncio.to_thread(main._clear_chat_with_recovery, task_source, None)
            elif action == "delete":
                assert (await http.delete("/api/runs/run-a")).status_code == 200
            else:
                assert (await http.post("/api/sessions/freeze", json={"run_id": "run-a", "frozen": True})).status_code == 200
                assert (await http.post(BASE + "/update", json=update_body(request_id="other"))).status_code == 409
            stopped = await asyncio.wait_for(first, 2)
            if accept == "application/x-ndjson":
                assert stopped.status_code == 200 and stopped.json()["type"] == "error"
                assert stopped.json()["status"] == 409
            else:
                assert stopped.status_code == 409
            assert stopped.json()["detail"]["code"] == "UPDATE_CANCELLED"
            assert released.is_set() and task_notes_store.load("run-a") is None
        finally:
            if not first.done():
                first.cancel()
            await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("accept", ["application/json", "application/x-ndjson"])
async def test_stop_blocks_record_admission_through_original_shell_cleanup(monkeypatch, task_source, accept):
    import httpx
    import threading
    from src import main, task_notes_store
    from test_task_notes_service import router_for
    started, released = asyncio.Event(), asyncio.Event()
    shell_started, shell_release = threading.Event(), threading.Event()
    async def response(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            released.set()
    def interrupt(run_id):
        assert run_id == "run-a"
        shell_started.set()
        assert shell_release.wait(3)
    monkeypatch.setattr(main, "_chat_runner", None)
    monkeypatch.setattr(main, "_interrupt_plain_chat_shell", interrupt)
    monkeypatch.setattr("src.models_config.get_router", lambda: router_for(response))
    main._run_states["run-a"] = deepcopy(task_source)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
        first = asyncio.create_task(http.post(BASE + "/update", json=update_body(), headers={"Accept": accept}))
        stop = None
        try:
            await asyncio.wait_for(started.wait(), 1)
            stop = asyncio.create_task(main.stop_run("run-a"))
            assert await asyncio.to_thread(shell_started.wait, 2)
            await asyncio.wait_for(released.wait(), 1)
            assert not stop.done()
            denied = await http.post(BASE + "/update", json=update_body(request_id="during-stop"))
            assert denied.status_code == 409 and denied.json()["detail"]["code"] == "UPDATE_IN_PROGRESS"
            assert (await first).json()["detail"]["code"] == "UPDATE_CANCELLED"
        finally:
            shell_release.set()
            if stop is not None:
                await stop
            if not first.done():
                first.cancel()
            await asyncio.gather(first, return_exceptions=True)
        assert main._run_states["run-a"]["messages"] == task_source["messages"]
        assert task_notes_store.load("run-a") is None


@pytest.fixture(autouse=True)
def task_source(monkeypatch):
    state = initial_state("run-a")
    state["workspace_path"] = "/project/a"
    state["messages"] = [{
        "id": "m-feedback", "agent": "User", "text": "暂停以后还在执行",
    }]
    save_run_state(state)

    def no_model(*args, **kwargs):
        pytest.fail("Task record reading/manual observation must not call a model")

    monkeypatch.setattr("src.models_config.get_router", no_model)
    return state


def observation(**changes):
    return {
        "request_id": "observation-1", "document_id": None,
        "expected_revision": 0, "text": "自动回归已过，安装还没有验。",
        "sources": [{"key": {
            "kind": "message", "run_id": "run-a", "message_id": "m-feedback",
        }, "excerpt": "暂停以后还在执行"}],
        "related_entry_ids": [], **changes,
    }


def test_get_is_read_only_and_does_not_create_empty_record(tmp_path):
    before = deepcopy(load_run_state("run-a"))
    for _ in range(2):
        response = client.get(BASE)
        assert response.status_code == 200
        assert response.json() == {"document": None, "operation": None}
    assert not (tmp_path / "task-notes").exists()
    assert load_run_state("run-a") == before


def test_watch_configuration_is_explicit_and_reading_or_disabling_does_not_resolve_model(monkeypatch):
    from src import task_notes_service, task_notes_store
    from test_task_notes_service import evolution_candidate, merge, router_for

    original = merge(candidate=evolution_candidate())
    task_notes_store.save(original, None, 0)
    assert client.post(BASE + "/watch", json={"enabled": False}).json() == {"watch": None}
    router = router_for(None)
    with monkeypatch.context() as patch:
        patch.setattr("src.models_config.get_router", lambda: router)
        limits = client.get(BASE + "/watch-options", params={"model_id": "chosen"}).json()
        enabled = client.post(BASE + "/watch", json={"enabled": True, "model_id": "chosen", "limits": limits})
        assert enabled.status_code == 200 and enabled.json()["watch"]["remaining"] == 4
        assert client.post(BASE + "/watch", json={"enabled": True, "model_id": "chosen", "limits": limits}).status_code == 409
    assert client.get(BASE).json()["watch"]["enabled"] is True
    assert task_notes_service.note_operation("run-a") is None
    assert client.post(BASE + "/watch", json={"enabled": False}).json()["watch"]["enabled"] is False
    assert task_notes_store.load("run-a") == original


async def test_real_turn_owner_observes_after_completion_without_an_open_reader(monkeypatch, task_notes_http):
    from src import main, task_notes_store
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from test_chat_runner import _Transport
    from test_task_notes_service import check_candidate, evolution_candidate, merge, router_for, state

    original = merge(candidate=evolution_candidate())
    task_notes_store.save(original, None, 0)
    current = {**initial_state("run-a"), **state()}
    current["workspace_path"] = "/project/a"
    save_run_state(current)
    main._run_states["run-a"] = current
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        if json.loads(kwargs["messages"][1]["content"]).get("purpose", "organize") == "organize":
            return json.dumps({"updates": [], "creates": [], "evolution": {
                "overview": evolution_candidate()["evolution"]["overview"],
                "mainline": original.evolution.mainline, "creates": [], "updates": [],
            }})
        return json.dumps(check_candidate())

    async def execute(request, state, events):
        return ChatExecutionResult(reply_text="保留已有结果，继续安装验证。", agent_label="Test")

    router = router_for(response)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    monkeypatch.setattr(main, "_chat_runner", main._create_chat_runner())
    limits = (await task_notes_http.get(BASE + "/watch-options", params={"model_id": "chosen"})).json()
    result = await task_notes_http.post(BASE + "/watch", json={"enabled": True, "model_id": "chosen", "limits": limits})
    assert result.status_code == 200 and not calls
    runner = main._get_chat_runner()
    # No waiting record POST/reader. The original ChatRunner event owns startup.
    for number in range(13):
        await runner.run_turn(ChatTurnRequest(run_id="run-a", text=f"继续核对 {number}", client_message_id=f"u-{number}"), _Transport())
        from src.task_notes_service import _updates
        operation = _updates.get("run-a")
        if operation:
            async with asyncio.timeout(2):
                await operation.task
    view = (await task_notes_http.get(BASE)).json()
    assert len(calls) == 4 and len(view["document"]["checks"]) == 2
    assert [json.loads(call["messages"][1]["content"]).get("purpose", "organize") for call in calls] == ["check", "organize", "check", "organize"]
    assert view["watch"]["enabled"] is False and view["watch"]["remaining"] == 0
    assert view["document"]["evolution"]["nodes"] == original.evolution.model_dump(mode="json")["nodes"]
    assert len(view["document"]["evolution"]["summaries"]) == 3
    assert view["document"]["evolution"]["summaries"][0] == original.evolution.model_dump(mode="json")["summaries"][0]
    attention = (await task_notes_http.get(BASE + "/attention")).json()["attention"]
    assert attention["request_id"] == view["document"]["checks"][-1]["request_id"]
    wrong = await task_notes_http.post(BASE + "/attention/read", json={"request_id": "old-check"})
    assert wrong.json()["attention"] == attention
    read = await task_notes_http.post(BASE + "/attention/read", json={"request_id": attention["request_id"]})
    assert read.json() == {"attention": None}
    assert (await task_notes_http.get(BASE)).json()["document"] == view["document"]
    assert len(calls) == 4, "reading/acknowledging must never generate"


@pytest.mark.parametrize("disconnect_before_save", [False, True])
async def test_watch_reaches_original_socket_after_reader_disconnect_and_reconnect(
    monkeypatch, task_notes_http, disconnect_before_save,
):
    from websockets.asyncio.client import connect

    from src import main, task_notes_service, task_notes_store
    from src.chat_runner import ChatExecutionResult
    from test_task_notes_service import (
        check_candidate, evolution_candidate, merge, router_for, state,
    )

    original = merge(candidate=evolution_candidate())
    task_notes_store.save(original, None, 0)
    current = {
        **initial_state("run-a"), **state(),
        "workspace_path": "/project/a", "status": "idle",
    }
    save_run_state(current)
    main._run_states["run-a"] = current
    started, release = asyncio.Event(), asyncio.Event()
    calls = []
    target = {"node_id": original.evolution.nodes[1].id, "report_revision": 1}
    candidate = check_candidate(target)

    async def response(**kwargs):
        calls.append(kwargs)
        if json.loads(kwargs["messages"][1]["content"]).get("purpose", "organize") == "organize":
            return json.dumps({"updates": [], "creates": []})
        started.set()
        await release.wait()
        return json.dumps(candidate)

    async def execute(request, state, events):
        return ChatExecutionResult(
            reply_text="已有局部修复，安装体验仍待核对。", agent_label="Test",
        )

    router = router_for(response)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    monkeypatch.setattr(main, "_chat_runner", main._create_chat_runner())
    url = str(task_notes_http.base_url).replace("http://", "ws://") + "/ws/runs/run-a"
    limits = (await task_notes_http.get(
        BASE + "/watch-options", params={"model_id": "chosen"},
    )).json()
    async with connect(url) as socket:
        first = json.loads(await asyncio.wait_for(socket.recv(), 5))
        assert first["data"]["task_notes"] == {"attention": None}
        result = await task_notes_http.post(BASE + "/watch", json={
            "enabled": True, "model_id": "chosen", "limits": limits,
        })
        assert result.status_code == 200 and not calls
        # No record update/check POST: the real main socket/Runner starts it.
        await socket.send(json.dumps({
            "text": "继续核对安装体验", "client_message_id": "watch-user",
        }))
        async with asyncio.timeout(5):
            await started.wait()
        assert task_notes_service.note_attention("run-a") is None
        assert task_notes_service.note_operation("run-a").origin == "automatic"
        before_check = deepcopy(load_run_state("run-a"))
        assert before_check["status"] == "idle"
        if not disconnect_before_save:
            release.set()
            async with asyncio.timeout(5):
                while True:
                    event = json.loads(await socket.recv())
                    if event["event"] == "task_note_attention":
                        assert event["data"]["run_id"] == "run-a"
                        assert event["data"]["attention"]["document_id"] == original.id
                        break

    # Closing the reading connection is not Stop. Save and notify through the
    # existing owner; reopening reads that same report rather than generating.
    try:
        if disconnect_before_save:
            operation = task_notes_service._updates["run-a"].task
            release.set()
            await asyncio.wait_for(asyncio.shield(operation), 5)
        async with asyncio.timeout(5):
            while task_notes_service.note_attention("run-a") is None:
                await asyncio.sleep(0)
        saved = task_notes_store.load("run-a")
        attention = task_notes_service.note_attention("run-a").model_dump(mode="json")
        assert len(calls) == 1 and len(saved.checks) == 1
        assert saved.checks[0].findings[0].target.model_dump() == target
        assert saved.evolution == original.evolution and saved.entries == original.entries
        assert load_run_state("run-a") == before_check, \
            "observation must not rewrite main execution"
        assert not task_notes_store.progress_path("run-a").exists()

        async with connect(url) as socket:
            reopened = json.loads(await asyncio.wait_for(socket.recv(), 5))
            assert reopened["data"]["task_notes"] == {"attention": attention}
            view = (await task_notes_http.get(BASE)).json()
            assert view["watch"]["remaining"] == 3
            assert view["document"]["checks"][-1]["request_id"] == attention["request_id"]
            finding = saved.checks[-1].findings[0]
            source = await task_notes_http.post(
                BASE + "/source",
                json=finding.conclusion.sources[0].key.model_dump(mode="json"),
            )
            assert source.status_code == 200 and source.json()["text"] == "修好了"

            # Updating the trajectory is not reading/replacing its saved check.
            organized = await task_notes_http.post(BASE + "/update", json=update_body(
                request_id="manual-organize", document_id=saved.id,
                expected_revision=saved.revision, purpose="organize",
            ))
            assert organized.status_code == 200
            after_organize = task_notes_store.load("run-a")
            assert after_organize.checks == saved.checks
            assert len(calls) == 2
            assert (await task_notes_http.get(BASE)).json()["watch"]["remaining"] == 3
            assert (await task_notes_http.get(BASE + "/attention")).json()["attention"] == attention
            wrong = await task_notes_http.post(
                BASE + "/attention/read", json={"request_id": "manual-organize"},
            )
            assert wrong.json()["attention"] == attention
            read = await task_notes_http.post(
                BASE + "/attention/read", json={"request_id": attention["request_id"]},
            )
            assert read.json() == {"attention": None}
            async with asyncio.timeout(5):
                while True:
                    event = json.loads(await socket.recv())
                    if event["event"] == "task_note_attention":
                        assert event["data"]["run_id"] == "run-a"
                        assert event["data"]["attention"] is None
                        break
            assert task_notes_store.load("run-a") == after_organize and len(calls) == 2
            assert load_run_state("run-a") == before_check
            disabled = await task_notes_http.post(BASE + "/watch", json={"enabled": False})
            assert not disabled.json()["watch"]["enabled"]
    finally:
        release.set()
        task_notes_service.cancel_note_update("run-a")


@pytest.mark.parametrize("action", ["stop", "freeze"])
async def test_original_stop_or_freeze_revokes_background_watch_and_late_save(monkeypatch, task_notes_http, action):
    from src import main, task_notes_service, task_notes_store
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.run_history import upsert_session
    from test_chat_runner import _Transport
    from test_task_notes_service import check_candidate, evolution_candidate, merge, router_for, state

    original = merge(candidate=evolution_candidate())
    task_notes_store.save(original, None, 0)
    current = {**initial_state("run-a"), **state(), "workspace_path": "/project/a"}
    save_run_state(current)
    main._run_states["run-a"] = current
    upsert_session({"run_id": "run-a", "status": "idle"})
    started = asyncio.Event()
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            return json.dumps(check_candidate())

    async def execute(request, state, events):
        return ChatExecutionResult(reply_text="安装尚待核验。", agent_label="Test")

    router = router_for(response)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    monkeypatch.setattr(main, "_interrupt_plain_chat_shell", lambda _: None)
    monkeypatch.setattr(main, "_chat_runner", main._create_chat_runner())
    limits = (await task_notes_http.get(BASE + "/watch-options", params={"model_id": "chosen"})).json()
    assert (await task_notes_http.post(BASE + "/watch", json={"enabled": True, "model_id": "chosen", "limits": limits})).status_code == 200
    await main._get_chat_runner().run_turn(ChatTurnRequest(run_id="run-a", text="核对安装", client_message_id="u-1"), _Transport())
    await asyncio.wait_for(started.wait(), 1)
    pending = task_notes_service._updates["run-a"].task
    if action == "stop":
        await main.stop_run("run-a")
    else:
        assert (await task_notes_http.post("/api/sessions/freeze", json={"run_id": "run-a", "frozen": True})).status_code == 200
    with pytest.raises(asyncio.CancelledError):
        await pending
    assert len(calls) == 1 and task_notes_store.load("run-a") == original
    assert not task_notes_service.note_watch("run-a").enabled


def test_range_options_page_original_messages_without_private_content(task_source):
    state = deepcopy(task_source)
    state["messages"] = [
        {"id": f"m-{i}", "agent": "User", "text": f"任务消息 {i}", "time": "09:30"}
        for i in range(57)
    ] + [
        {"id": "private", "agent": "System", "text": "do not expose"},
        {"agent": "User", "text": "no identity"},
        {"id": "canonical", "agent": "Assistant", "text": "stale text",
         "contentBlocks": [{"id": "answer", "kind": "answer", "text": "真实回答"},
                           {"id": "think", "kind": "thinking", "text": "private thinking"}]},
    ]
    save_run_state(state)
    before = deepcopy(load_run_state("run-a"))
    response = client.get(BASE + "/range-options")
    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 58 and len(body["items"]) == 50
    assert body["items"][0]["message_id"] == "m-8"
    assert body["items"][0]["time"] == "09:30"
    assert body["items"][-1]["preview"] == "真实回答"
    assert body["limitations"]
    assert all(value not in response.text for value in ("do not expose", "private thinking", "stale text"))
    earlier = client.get(BASE + "/range-options", params={"before_message_id": body["before_message_id"]}).json()
    assert [item["message_id"] for item in earlier["items"]] == [f"m-{i}" for i in range(8)]
    assert earlier["before_message_id"] is None
    assert load_run_state("run-a") == before


def test_compaction_labels_keep_their_order_across_pages(task_source):
    state = deepcopy(task_source)
    def digest(identifier):
        return {"id": identifier, "agent": "System", "metadata": {"origin": {"kind": "compaction_summary"}}}

    state["messages"] = [digest("first"), digest("second")] + [
        {"id": f"user-{i}", "agent": "User", "text": "继续"} for i in range(49)
    ]
    save_run_state(state)
    latest = client.get(BASE + "/range-options").json()
    assert latest["items"][0]["preview"] == "第 2 次压缩"
    earlier = client.get(BASE + "/range-options", params={"before_message_id": "second"}).json()
    assert earlier["items"][0]["preview"] == "第 1 次压缩"


def test_range_options_reject_missing_task_cursor_and_non_task():
    assert client.get(BASE.replace("run-a", "missing") + "/range-options").status_code == 404
    result = client.get(BASE + "/range-options", params={"before_message_id": "removed"})
    assert result.status_code == 404 and result.json()["detail"]["code"] == "SOURCE_NOT_FOUND"
    state = initial_state("companion-a")
    state["conversation_scope"] = "note_companion"
    save_run_state(state)
    assert client.get(BASE.replace("run-a", "companion-a") + "/range-options").status_code == 403
    assert client.get(BASE + "/range-options", params={"before_message_id": ""}).status_code == 422


def test_range_options_archive_is_explicit_bounded_and_not_a_second_transcript(compacted_task):
    _, _, state = compacted_task
    retained = client.get(BASE + "/range-options").json()
    assert retained["has_archive"] and not retained["include_archive"]
    assert "old-a" not in [item["message_id"] for item in retained["items"]]
    archived = client.get(BASE + "/range-options", params={"include_archive": True}).json()
    assert "old-a" in [item["message_id"] for item in archived["items"]]
    assert next(item for item in archived["items"] if item["role"] == "System")["preview"] == "第 1 次压缩"
    assert load_run_state("run-a")["messages"] == state["messages"]


def test_range_options_missing_archive_reports_limit_and_corruption_is_not_empty(compacted_task):
    archive, _, _ = compacted_task
    archive.write_text("not json\n", encoding="utf-8")
    assert client.get(BASE + "/range-options").status_code == 200
    response = client.get(BASE + "/range-options", params={"include_archive": True})
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "STORAGE_FAILED"
    archive.unlink()
    response = client.get(BASE + "/range-options", params={"include_archive": True})
    assert response.status_code == 200 and response.json()["limitations"]


def test_range_options_preview_is_bounded_and_empty_time_not_invented(task_source):
    from src import task_notes_store
    state = deepcopy(task_source)
    state["messages"] = [
        {"id": "long", "agent": "User", "text": "文" * 10000},
        {"id": "tool", "agent": "Assistant", "toolSteps": [{"id": "t", "detail": "huge output" * 10000}]},
    ]
    save_run_state(state)
    response = client.get(BASE + "/range-options")
    assert response.status_code == 200
    items = response.json()["items"]
    assert len(items[0]["preview"]) == 240 and items[0]["time"] is None
    assert "无正文预览" in items[1]["preview"] and "huge output" not in response.text
    assert task_notes_store.load("run-a") is None


def test_product_source_reads_exact_entry_and_global_collection_without_archive(monkeypatch):
    from src import yunbao_artifacts

    monkeypatch.setattr("src.routes.task_notes.read_note_archive", lambda *_: pytest.fail("Product reads must not scan Runtime archives"))
    saved = client.post(BASE + "/observations", json=observation()).json()
    document = saved["document"]
    key = {"kind": "entry", "run_id": "run-a", "document_id": document["id"], "entry_id": saved["entry_id"]}
    before = deepcopy(load_run_state("run-a"))
    response = client.post(BASE + "/source", json=key)
    assert response.status_code == 200, response.text
    assert response.json()["data"]["entry"] == document["entries"][0]
    assert response.json()["key"] == key
    assert response.json()["data"]["revision"] == document["revision"]
    for changes, status in [({"run_id": "other"}, 403), ({"document_id": "wrong"}, 404), ({"entry_id": "wrong"}, 404)]:
        assert client.post(BASE + "/source", json={**key, **changes}).status_code == status
    artifact, _ = yunbao_artifacts.collect_task_notes({
        "request_id": "source-collect", "title": "固定选材", "room": "", "kind": "entries",
        "run_id": "run-a", "document_id": document["id"],
        "selected": [{"entry_id": saved["entry_id"], "revision": 1}],
    })
    target = initial_state("run-target")
    target["workspace_path"] = "/project/other"
    save_run_state(target)
    artifact_key = {"kind": "artifact", "artifact_id": artifact.id, "content_id": saved["entry_id"]}
    result = client.post("/api/yunbao/task-notes/run-target/source", json=artifact_key)
    assert result.status_code == 200, result.text
    assert result.json()["data"]["entry"] == document["entries"][0]
    assert result.json()["data"]["source_location"] == "artifact"
    # A collection can read its own retained item without a source task. This
    # must not grant access to an unselected item or another collection.
    endpoint = f"/api/yunbao/artifact/task-notes/{artifact.id}/source"
    with monkeypatch.context() as frozen_read:
        frozen_read.setattr("src.routes.task_notes._task_state", lambda *_: pytest.fail("Fixed item reads must not require a live task"))
        own = client.post(endpoint, json=artifact_key)
    assert own.status_code == 200, own.text
    assert own.json()["data"]["entry"] == document["entries"][0]
    assert client.post(endpoint, json={**artifact_key, "content_id": "not-selected"}).status_code == 403
    assert client.post(endpoint, json={**artifact_key, "artifact_id": "other"}).status_code == 403
    assert client.post(BASE + "/source", json={**artifact_key, "content_id": "wrong"}).status_code == 404
    assert load_run_state("run-a") == before
    assert client.get(BASE).json()["document"] == document
    assert yunbao_artifacts.delete_ws_artifact(None, artifact_id=artifact.id)
    assert client.post(BASE + "/source", json=artifact_key).status_code == 404


def test_museum_source_reads_saved_reference_without_current_task_and_rejects_unlisted():
    from src import yunbao_artifacts

    saved = client.post(BASE + "/observations", json=observation()).json()
    artifact, _ = yunbao_artifacts.collect_task_notes({
        "request_id": "museum-source", "title": "原记录", "room": "", "kind": "entries",
        "run_id": "run-a", "document_id": saved["document"]["id"],
        "selected": [{"entry_id": saved["entry_id"], "revision": 1}],
    })
    endpoint = f"/api/yunbao/artifact/task-notes/{artifact.id}/source"
    key = observation()["sources"][0]["key"]
    before = deepcopy(load_run_state("run-a"))
    response = client.post(endpoint, json=key)
    assert response.status_code == 200, response.text
    assert "暂停以后还在执行" in response.json()["text"]
    denied = client.post(endpoint, json={**key, "message_id": "unlisted"})
    assert denied.status_code == 403 and denied.json()["detail"]["code"] == "SOURCE_OUT_OF_SCOPE"
    assert load_run_state("run-a") == before
    assert yunbao_artifacts.read_task_note_collection(artifact.id) == artifact
    assert yunbao_artifacts.delete_ws_artifact(None, artifact_id=artifact.id)
    assert client.post(endpoint, json=key).status_code == 404


@pytest.mark.parametrize("source_type", ["message", "artifact"])
def test_museum_comment_source_keeps_scope_and_missing_excerpt(source_type):
    from src import yunbao_artifacts
    from src.annotation_store import create_annotation, delete_annotation

    identity = ({"run_id": "run-a", "message_id": "m-feedback"} if source_type == "message"
                else {"artifact_id": "old-artifact", "content_id": "old-content"})
    annotation = create_annotation(workspace="/project/a", source_type=source_type,
                                   quote="原引用", comment="尚缺证据", **identity)
    key = {"kind": "annotation", "annotation_id": annotation["id"]}
    artifact, _ = yunbao_artifacts.collect_task_notes({
        "request_id": "museum-comment", "title": "评论经验", "room": "", "kind": "experience",
        "experience": {"selection_id": "content", "origin": "user_selection",
                       "context": {"kind": "collection", "artifact_id": "deleted-origin"},
                       "text": "保留的固定经验", "sources": [{"key": key, "excerpt": "尚缺证据"}]},
    })
    endpoint = f"/api/yunbao/artifact/task-notes/{artifact.id}/source"
    result = client.post(endpoint, json=key)
    assert result.status_code == 200, result.text
    assert result.json()["data"]["comment"] == "尚缺证据"
    assert delete_annotation(workspace=annotation["workspace"], annotation_id=annotation["id"])
    missing = client.post(endpoint, json=key)
    assert missing.status_code == 404
    assert "删除或过期" in missing.json()["detail"]["message"]
    assert yunbao_artifacts.read_task_note_collection(artifact.id) == artifact


def test_product_source_reads_fixed_experience_without_origin_task():
    from src import yunbao_artifacts

    experience = {"selection_id": "content", "origin": "user_selection",
                  "context": {"kind": "collection", "artifact_id": "deleted-origin"},
                  "text": "未经核验的经验", "sources": []}
    artifact, _ = yunbao_artifacts.collect_task_notes({
        "request_id": "experience", "title": "经验", "room": "", "kind": "experience", "experience": experience,
    })
    response = client.post(BASE + "/source", json={"kind": "artifact", "artifact_id": artifact.id, "content_id": "content"})
    assert response.status_code == 200, response.text
    assert response.json()["data"]["experience"] == experience


def test_trace_collection_and_source_recovery_do_not_require_a_task_record(task_source):
    from src import yunbao_artifacts, task_notes_store

    key = {"kind": "message", "run_id": "run-a", "message_id": "m-feedback"}
    body = {"request_id": "trace-fixed", "title": "轨迹反馈", "room": "", "kind": "experience",
            "experience": {"selection_id": "trace-fixed", "origin": "user_selection",
                           "context": {"kind": "trace", "run_id": "run-a", "captured_at": "2026-09-16T12:00:00Z"},
                           "text": "暂停以后还在执行", "sources": [{"key": key, "excerpt": "暂停以后还在执行"}]}}
    artifact, created = yunbao_artifacts.collect_task_notes(body)
    assert created and task_notes_store.load("run-a") is None
    assert yunbao_artifacts.collect_task_notes(body) == (artifact, False)
    restored = yunbao_artifacts.read_task_note_collection(artifact.id)
    assert restored.content.experience.model_dump(mode="json") == body["experience"]
    endpoint = f"/api/yunbao/artifact/task-notes/{artifact.id}/source"
    result = client.post(endpoint, json=key)
    assert result.status_code == 200, result.text
    assert result.json()["text"] == "暂停以后还在执行"
    task_source["messages"] = []
    save_run_state(task_source)
    assert client.post(endpoint, json=key).status_code == 404
    assert yunbao_artifacts.read_task_note_collection(artifact.id) == restored
    assert task_notes_store.load("run-a") is None


def test_product_source_respects_existing_response_size_limit(monkeypatch):
    saved = client.post(BASE + "/observations", json=observation()).json()
    monkeypatch.setattr("src.task_notes_sources.MAX_DIAGNOSTIC_CHARACTERS", 10)
    response = client.post(BASE + "/source", json={
        "kind": "entry", "run_id": "run-a", "document_id": saved["document"]["id"], "entry_id": saved["entry_id"],
    })
    assert response.status_code == 413
    assert response.json()["detail"]["code"] == "MATERIAL_TOO_LARGE"


@pytest.mark.parametrize("source_type", ["message", "task_note", "artifact"])
def test_product_source_reads_scoped_comment_without_writing(source_type):
    from src.annotation_store import create_annotation, delete_annotation

    identity = {"message": {"run_id": "run-a", "message_id": "deleted-message"},
                "task_note": {"run_id": "run-a", "document_id": "old-document", "entry_id": "old-entry"},
                "artifact": {"artifact_id": "artifact", "content_id": "content"}}[source_type]
    comment = create_annotation(workspace="/project/a", source_type=source_type, quote="原引用", comment="需人工检查", **identity)
    key = {"kind": "annotation", "annotation_id": comment["id"]}
    response = client.post(BASE + "/source", json=key)
    assert response.status_code == 200, response.text
    assert response.json()["data"]["comment"] == "需人工检查"
    assert response.json()["data"]["quote"] == "原引用"
    assert "workspace" not in response.json()["data"]
    target = initial_state("run-other")
    target["workspace_path"] = "/project/a"
    save_run_state(target)
    assert client.post("/api/yunbao/task-notes/run-other/source", json=key).status_code == (200 if source_type == "artifact" else 403)
    assert delete_annotation(workspace=comment["workspace"], annotation_id=comment["id"])
    assert client.post(BASE + "/source", json=key).status_code == 404


@pytest.mark.parametrize("kind", ["experience", "entries"])
def test_collection_observation_keeps_exact_content_provenance(kind):
    from src import yunbao_artifacts

    if kind == "experience":
        request = {"kind": kind, "experience": {
            "selection_id": "original-content", "origin": "user_selection",
            "context": {"kind": "collection", "artifact_id": "old-source"},
            "text": "历史经验，原任务已删除", "sources": [],
        }}
        content_id, excerpt = "original-content", "历史经验"
    else:
        original = client.post(BASE + "/observations", json=observation()).json()
        document = original["document"]
        content_id, excerpt = original["entry_id"], observation()["text"]
        request = {"kind": kind, "run_id": "run-a", "document_id": document["id"],
                   "selected": [{"entry_id": content_id, "revision": 1}]}
    artifact, _ = yunbao_artifacts.collect_task_notes({
        "request_id": "collect", "title": "原收藏", "room": "", **request,
    })
    # A collection is global, but the destination must be an existing task.
    target = initial_state("run-target")
    target["workspace_path"] = "/project/target"
    save_run_state(target)
    url = "/api/yunbao/task-notes/run-target"
    ref = {"key": {"kind": "artifact", "artifact_id": artifact.id,
                   "content_id": content_id}, "excerpt": excerpt}
    body = observation(sources=[ref])
    response = client.post(url + "/observations", json=body)
    assert response.status_code == 201, response.text
    entry = response.json()["document"]["entries"][0]
    assert entry["origin"] == "manual"
    assert entry["task_context"]["sources"] == [ref]
    assert load_run_state("run-target") == target
    assert client.post(url + "/observations", json=body).json() == response.json()
    assert yunbao_artifacts.delete_ws_artifact(None, artifact_id=artifact.id)
    assert client.get(url).json()["document"] == response.json()["document"]
    # Retrying an already committed observation is not a fresh source read.
    assert client.post(url + "/observations", json=body).json() == response.json()
    stale = client.post(url + "/observations", json={
        **body, "request_id": "new", "document_id": response.json()["document"]["id"],
        "expected_revision": 1,
    })
    assert stale.status_code == 404


@pytest.mark.parametrize("content_id,excerpt,status", [
    ("wrong-content", "历史经验", 404),
    ("content", "伪造摘录", 422),
])
def test_collection_observation_rejects_wrong_content_without_writing(content_id, excerpt, status):
    from src import yunbao_artifacts

    artifact, _ = yunbao_artifacts.collect_task_notes({
        "request_id": "collect", "title": "原收藏", "room": "", "kind": "experience",
        "experience": {"selection_id": "content", "origin": "user_selection",
                       "context": {"kind": "collection", "artifact_id": "old"},
                       "text": "历史经验", "sources": []},
    })
    response = client.post(BASE + "/observations", json=observation(sources=[{
        "key": {"kind": "artifact", "artifact_id": artifact.id, "content_id": content_id},
        "excerpt": excerpt,
    }]))
    assert response.status_code == status
    assert client.get(BASE).json()["document"] is None


def test_manual_observation_autosaves_without_claiming_resolution(task_source):
    response = client.post(BASE + "/observations", json=observation())
    assert response.status_code == 201
    document = response.json()["document"]
    entry = document["entries"][0]
    assert document["revision"] == 1
    assert document["source_range"] is None  # not a generated coverage claim
    assert entry["origin"] == "manual"
    assert entry["task_context"]["text"] == observation()["text"]
    assert entry["task_context"]["basis"] == "manual"
    assert entry["reviews"] == []
    assert entry["feedback"] == []  # no keyword-based intent guessing
    assert client.get(BASE).json()["document"] == document
    assert load_run_state("run-a") == task_source


@pytest.mark.parametrize("corrupt", [False, True])
def test_closed_empty_session_with_manual_record_remains_findable(corrupt):
    from src import run_history, task_notes_store

    state = initial_state("run-a")
    save_run_state(state)
    run_history.upsert_session({
        "run_id": "run-a", "title": "New session", "status": "idle",
        "open": True,
    })
    response = client.post(BASE + "/observations", json=observation(sources=[]))
    assert response.status_code == 201
    if corrupt:
        task_notes_store.record_path("run-a").write_text("{broken", encoding="utf-8")
    run_history.update_run_record("run-a", {"open": False})

    assert any(row["run_id"] == "run-a" for row in run_history.list_runs())
    assert client.get(BASE).status_code == (503 if corrupt else 200)


def test_identical_retry_is_idempotent_but_same_id_other_body_is_conflict():
    first = client.post(BASE + "/observations", json=observation())
    assert first.status_code == 201
    retry = client.post(BASE + "/observations", json=observation())
    assert retry.status_code == 200
    assert retry.json() == first.json()
    conflict = client.post(
        BASE + "/observations", json=observation(text="另一段观察")
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "REQUEST_CONFLICT"
    assert client.get(BASE).json()["document"] == first.json()["document"]


def test_document_version_and_identity_are_checked():
    first = client.post(BASE + "/observations", json=observation())
    assert first.status_code == 201
    document = first.json()["document"]
    for document_id, revision in [(document["id"], 0), ("old-document", 1)]:
        stale = observation(
            request_id="observation-2", document_id=document_id,
            expected_revision=revision,
        )
        response = client.post(BASE + "/observations", json=stale)
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "DOCUMENT_CHANGED"
    valid = observation(
        request_id="observation-2", document_id=document["id"],
        expected_revision=1, related_entry_ids=[document["entries"][0]["id"]],
    )
    response = client.post(BASE + "/observations", json=valid)
    assert response.status_code == 201
    assert response.json()["document"]["entries"][0] == document["entries"][0]
    assert response.json()["document"]["entries"][1]["relations"] == [{
        "kind": "responds_to", "entry_id": document["entries"][0]["id"],
    }]


@pytest.mark.parametrize("key,excerpt,code,status", [
    ({"kind": "message", "run_id": "run-b", "message_id": "m-feedback"},
     "暂停以后还在执行", "SOURCE_OUT_OF_SCOPE", 403),
    ({"kind": "message", "run_id": "run-a", "message_id": "missing"},
     "不存在", "SOURCE_NOT_FOUND", 404),
    ({"kind": "message", "run_id": "run-a", "message_id": "m-feedback"},
     "并没有说过的内容", "INVALID_INPUT", 422),
])
def test_source_validation_does_not_create_record(key, excerpt, code, status):
    response = client.post(BASE + "/observations", json=observation(
        sources=[{"key": key, "excerpt": excerpt}],
    ))
    assert response.status_code == status
    assert response.json()["detail"]["code"] == code
    assert client.get(BASE).json()["document"] is None


def test_missing_run_and_note_companion_cannot_create_task_records():
    response = client.post(
        "/api/yunbao/task-notes/missing/observations", json=observation(sources=[])
    )
    assert response.status_code == 404
    state = load_run_state("run-a")
    state["conversation_scope"] = "note_companion"
    save_run_state(state)
    response = client.post(BASE + "/observations", json=observation(sources=[]))
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "SOURCE_OUT_OF_SCOPE"


def test_corrupt_record_is_not_recreated_or_overwritten(tmp_path):
    path = tmp_path / "task-notes" / "run-a.json"
    path.parent.mkdir()
    path.write_text("{broken", encoding="utf-8")
    for response in [client.get(BASE), client.post(
        BASE + "/observations", json=observation(),
    )]:
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "STORAGE_FAILED"
    assert path.read_text(encoding="utf-8") == "{broken"


def test_saved_retry_stays_saved_even_if_original_source_was_edited():
    first = client.post(BASE + "/observations", json=observation())
    assert first.status_code == 201
    state = load_run_state("run-a")
    state["messages"][0]["text"] = "后续明确更正"
    save_run_state(state)
    retry = client.post(BASE + "/observations", json=observation())
    assert retry.status_code == 200
    assert retry.json() == first.json()


def test_entry_and_annotation_sources_use_existing_scoped_owners():
    from src.annotation_store import create_annotation

    first = client.post(BASE + "/observations", json=observation(sources=[])).json()
    document = first["document"]
    annotation = create_annotation(
        workspace="/project/a", source_type="message", run_id="run-a",
        message_id="m-feedback", quote="暂停以后还在执行", comment="需要核查",
    )
    body = observation(
        request_id="observation-2", document_id=document["id"], expected_revision=1,
        sources=[
            {"key": {"kind": "entry", "run_id": "run-a", "document_id": document["id"], "entry_id": first["entry_id"]}, "excerpt": observation()["text"]},
            {"key": {"kind": "annotation", "annotation_id": annotation["id"]}, "excerpt": "需要核查"},
        ],
    )
    response = client.post(BASE + "/observations", json=body)
    assert response.status_code == 201
    assert response.json()["document"]["entries"][1]["task_context"]["sources"] == body["sources"]


@pytest.mark.parametrize("source_kind", ["annotation", "artifact"])
def test_expired_comment_keeps_saved_observation_collection_and_request_identity(monkeypatch, source_kind):
    from src import annotation_store, task_notes_store, yunbao_artifacts

    seed = client.post(BASE + "/observations", json=observation(
        request_id="seed", text="原有人工观察", sources=[],
    )).json()["document"]
    original_state = deepcopy(load_run_state("run-a"))
    comment = annotation_store.create_annotation(
        workspace="/project/a", source_type="message", run_id="run-a",
        message_id="m-feedback", quote="暂停以后还在执行", comment="尚缺安装证据",
    )
    comment_ref = {"key": {"kind": "annotation", "annotation_id": comment["id"]},
                   "excerpt": comment["comment"]}
    assert client.get(BASE).json()["document"] == seed
    assert yunbao_artifacts.list_ws_artifacts() == []

    collection, _ = yunbao_artifacts.collect_task_notes({
        "request_id": "fixed-comment", "title": "人工反馈", "room": "", "kind": "experience",
        "experience": {"selection_id": "fixed-feedback", "origin": "user_selection",
                       "context": {"kind": "live", "run_id": "run-a",
                                   "document_id": seed["id"], "revision": seed["revision"]},
                       "text": "尚缺安装证据，不能宣布问题已解决。", "sources": [comment_ref]},
    })
    assert client.get(BASE).json()["document"] == seed  # Collecting is not observing.
    ref = comment_ref if source_kind == "annotation" else {
        "key": {"kind": "artifact", "artifact_id": collection.id, "content_id": "fixed-feedback"},
        "excerpt": "尚缺安装证据",
    }
    body = observation(document_id=seed["id"], expected_revision=seed["revision"], sources=[ref])
    saved = client.post(BASE + "/observations", json=body)
    assert saved.status_code == 201, saved.text
    document = saved.json()["document"]
    entry = document["entries"][-1]
    assert entry["origin"] == "manual" and entry["task_context"]["sources"] == [ref]
    assert entry["evidence"] == [] and entry["reviews"] == []
    record_bytes = task_notes_store.record_path("run-a").read_bytes()
    assert len(yunbao_artifacts.list_ws_artifacts()) == 1  # Observing is not collecting.

    later = datetime.now(UTC) + timedelta(days=4)

    class RetentionClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return later.astimezone(tz) if tz else later.replace(tzinfo=None)

    monkeypatch.setattr(annotation_store, "datetime", RetentionClock)
    # Exercise the original read and persisted retention cleanup, not manual deletion.
    assert annotation_store.read_annotation(comment["id"]) is None
    assert annotation_store.list_annotations(workspace="/project/a") == []
    assert client.post(BASE + "/source", json=comment_ref["key"]).status_code == 404
    assert client.post(f"/api/yunbao/artifact/task-notes/{collection.id}/source",
                       json=comment_ref["key"]).status_code == 404
    assert client.get(BASE).json()["document"] == document
    assert yunbao_artifacts.read_task_note_collection(collection.id) == collection
    replay = client.post(BASE + "/observations", json=body)
    assert replay.status_code == 200 and replay.json() == saved.json()
    assert task_notes_store.record_path("run-a").read_bytes() == record_bytes

    new_request = client.post(BASE + "/observations", json={
        **body, "request_id": "explicit-new", "expected_revision": document["revision"],
    })
    if source_kind == "annotation":
        assert new_request.status_code == 404  # New writes cannot reuse expired evidence.
        assert task_notes_store.record_path("run-a").read_bytes() == record_bytes
    else:
        assert new_request.status_code == 201  # The fixed collection remains a valid source.
        assert new_request.json()["document"]["entries"][:-1] == document["entries"]
    assert load_run_state("run-a") == original_state  # No queue, message or execution change.
    assert yunbao_artifacts.read_task_note_collection(collection.id) == collection


def test_foreign_annotation_is_not_reused_in_current_record():
    from src.annotation_store import create_annotation

    annotation = create_annotation(
        workspace="/project/b", source_type="message", run_id="run-b",
        message_id="m-feedback", quote="其他任务", comment="不能读取",
    )
    response = client.post(BASE + "/observations", json=observation(sources=[{
        "key": {"kind": "annotation", "annotation_id": annotation["id"]},
        "excerpt": "不能读取",
    }]))
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "SOURCE_OUT_OF_SCOPE"


@pytest.mark.parametrize("changes", [{"text": " "}, {"expected_revision": True}, {"sources": [{"key": {"kind": "block", "block_id": "block:0"}, "excerpt": "bad"}]}])
def test_invalid_request_uses_product_error_without_writing(changes):
    response = client.post(BASE + "/observations", json=observation(**changes))
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "INVALID_INPUT"


def test_unlinked_manual_observation_does_not_rescan_long_history(monkeypatch):
    def unexpected_capture(*args, **kwargs):
        pytest.fail("A manual observation without references needs no transcript capture")
    monkeypatch.setattr("src.routes.task_notes.capture_note_sources", unexpected_capture)
    assert client.post(BASE + "/observations", json=observation(sources=[])).status_code == 201


def test_frozen_task_stays_readable_but_rejects_new_observation():
    from src.run_history import upsert_session

    first = client.post(BASE + "/observations", json=observation()).json()["document"]
    upsert_session({"run_id": "run-a", "title": "Task", "frozen": True})
    assert client.get(BASE).json()["document"] == first
    response = client.post(BASE + "/observations", json=observation(
        request_id="new", document_id=first["id"], expected_revision=1, sources=[],
    ))
    assert response.status_code == 409
    assert client.get(BASE).json()["document"] == first


def test_diagnostics_read_shared_facts_once_without_model_or_product_write(tmp_path):
    fixture = Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/task-notes.json"
    case = json.loads(fixture.read_text(encoding="utf-8"))["diagnostics"]
    state = initial_state("run-diagnostic")
    state.update(case["input"])
    save_run_state(state)
    before = deepcopy(load_run_state(state["run_id"]))
    files = {str(path): path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()}
    response = client.get("/api/yunbao/task-notes/run-diagnostic/diagnostics")
    assert response.status_code == 200
    body = response.json()
    assert body["tool_statistics"] == case["tool_statistics"]
    assert body["availability"] == case["availability"]
    assert body["source_range"]["coverage"] == "partial"
    assert body["run_id"] == "run-diagnostic"
    assert any(source["data"].get("metadata", {}).get("origin", {}).get("kind") == "compaction_summary" for source in body["sources"])
    assert load_run_state(state["run_id"]) == before
    assert files == {str(path): path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()}


@pytest.mark.parametrize("params,status,code", [
    ({"first_message_id": "m-feedback"}, 422, "INVALID_INPUT"),
    ({"first_message_id": "missing", "last_message_id": "m-feedback"}, 404, "SOURCE_NOT_FOUND"),
    ({"first_message_id": "m-feedback", "last_message_id": "foreign-message"}, 404, "SOURCE_NOT_FOUND"),
])
def test_diagnostic_range_must_exist_in_the_requested_task(params, status, code):
    other = initial_state("run-b")
    other["messages"] = [{"id": "foreign-message", "agent": "User", "text": "private"}]
    save_run_state(other)
    response = client.get(BASE + "/diagnostics", params=params)
    assert response.status_code == status
    assert response.json()["detail"]["code"] == code
    assert "private" not in response.text


def test_diagnostics_excludes_note_companion_and_does_not_create_missing_run():
    assert client.get("/api/yunbao/task-notes/missing/diagnostics").status_code == 404
    state = load_run_state("run-a")
    state["conversation_scope"] = "note_companion"
    save_run_state(state)
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "SOURCE_OUT_OF_SCOPE"


def test_plain_document_get_does_not_capture_diagnostics(monkeypatch):
    def no_capture(*args, **kwargs):
        pytest.fail("Opening the reader must not scan the transcript")

    monkeypatch.setattr("src.routes.task_notes.capture_note_sources", no_capture)
    monkeypatch.setattr("src.routes.task_notes.capture_note_diagnostics", no_capture)
    assert client.get(BASE).json() == {"document": None, "operation": None}


def test_diagnostics_unknown_outcomes_never_become_zero_failure_or_success():
    state = load_run_state("run-a")
    state["messages"] = [{
        "id": "m-wait", "agent": "Assistant", "turnId": "turn-a", "text": "Tests passed",
        "toolSteps": [{"id": status, "status": status, "tool": "Bash"}
                      for status in ("awaiting", "running", "rejected", "cancelled", "unexpected")],
    }]
    save_run_state(state)
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 200
    assert response.json()["tool_statistics"] == {
        "total": 5, "completed": 0, "failed": 0, "cancelled": 1,
        "awaiting": 1, "running": 1, "rejected": 1, "unknown": 1,
        "failure_rate": None,
    }


def test_diagnostics_can_read_a_smaller_recent_window_without_cutting_evidence():
    state = load_run_state("run-a")
    messages = [{"id": f"m-{i}", "agent": "User", "text": "证据" * 5000} for i in range(30)]
    state["messages"] = messages
    save_run_state(state)
    assert client.get(BASE + "/diagnostics").status_code == 413
    response = client.get(BASE + "/diagnostics", params={"recent_messages": 10})
    assert response.status_code == 200
    result = response.json()
    assert result["source_range"]["first_message_id"] == "m-20"
    assert result["source_range"]["last_message_id"] == "m-29"
    assert result["source_range"]["coverage"] == "partial"
    assert any("最近 10 条" in value for value in result["source_range"]["limitations"])
    assert [source["text"] for source in result["sources"]] == [message["text"] for message in messages[-10:]]
    assert load_run_state("run-a")["messages"] == messages
    for invalid in [0, -1, 101, "not-a-count"]:
        assert client.get(BASE + "/diagnostics", params={"recent_messages": invalid}).status_code == 422
    assert client.get(BASE + "/diagnostics", params={
        "recent_messages": 10, "first_message_id": "m-0", "last_message_id": "m-1",
    }).status_code == 422
    messages[-1]["text"] = "大" * 200001
    state["messages"] = messages
    save_run_state(state)
    assert client.get(BASE + "/diagnostics", params={"recent_messages": 1}).status_code == 413


def test_diagnostics_is_bounded_and_honors_explicit_old_range():
    state = load_run_state("run-a")
    state["messages"] = [{"id": f"m-{i}", "agent": "User", "text": str(i)} for i in range(130)]
    state["assistant_stream"] = {
        "turn_id": "live", "blocks": [{"kind": "answer", "text": "范围外的运行中回答"}],
    }
    state["pending_tool_steps"] = [{"id": "t-live", "tool": "Read", "status": "running"}]
    save_run_state(state)
    default = client.get(BASE + "/diagnostics").json()
    assert default["source_range"]["first_message_id"] == "m-30"
    assert default["source_range"]["last_message_id"] == "m-129"
    assert default["source_range"]["coverage"] == "partial"
    assert default["tool_statistics"]["running"] == 1
    explicit = client.get(BASE + "/diagnostics", params={
        "first_message_id": "m-0", "last_message_id": "m-4",
    }).json()
    assert len(explicit["sources"]) == 5
    assert explicit["tool_statistics"]["total"] == 0
    assert explicit["tool_statistics"]["failure_rate"] is None
    assert explicit["source_range"]["first_message_id"] == "m-0"
    assert explicit["source_range"]["coverage"] == "retained_scope"
    assert "范围外的运行中回答" not in json.dumps(explicit, ensure_ascii=False)
    too_large = client.get(BASE + "/diagnostics", params={
        "first_message_id": "m-0", "last_message_id": "m-129",
    })
    assert too_large.status_code == 413
    assert too_large.json()["detail"]["code"] == "MATERIAL_TOO_LARGE"
    reversed_range = client.get(BASE + "/diagnostics", params={
        "first_message_id": "m-4", "last_message_id": "m-0",
    })
    assert reversed_range.status_code == 422


@pytest.mark.parametrize("messages", [
    [{"id": "m-big", "agent": "User", "text": "证据" * 100001}],
    [{"id": "m-many", "agent": "Assistant", "contentBlocks": [
        {"id": f"b-{i}", "kind": "answer", "text": "证据"} for i in range(1001)
    ]}],
])
def test_oversized_diagnostics_report_limit_instead_of_silently_truncating(messages):
    state = load_run_state("run-a")
    state["messages"] = messages
    save_run_state(state)
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 413
    assert response.json()["detail"]["code"] == "MATERIAL_TOO_LARGE"
    assert load_run_state("run-a")["messages"] == messages


@pytest.fixture
def compacted_task(tmp_path):
    """The original writer appends overlapping snapshots, not a new journal."""
    from src import run_history, workspace

    project = tmp_path / "project-a"
    project.mkdir()
    entry = workspace.add_workspace(str(project))
    run_history.upsert_session({
        "run_id": "run-a", "title": "Archived evidence",
        "workspace_id": entry["id"], "workspace_path": str(project),
    })
    root = {"id": "root-a", "agent": "User", "text": "最初确认的要求"}
    old = {
        "id": "old-a", "agent": "Assistant", "turnId": "turn-old",
        "text": "失败后仍需安装验证", "contentBlocks": [
            {"id": "block:0", "kind": "tool", "toolStepId": "call-1"},
        ], "toolSteps": [{
            "id": "call-1", "tool": "bash", "status": "failed", "detail": "exit 1",
        }],
    }
    tail = {
        "id": "tail-a", "agent": "Assistant", "turnId": "turn-tail",
        "text": "后续行动", "toolSteps": [{
            "id": "call-1", "tool": "read_file", "status": "running",
        }],
    }
    digest = {
        "id": "digest-a", "agent": "System", "text": "摘要不能当原话",
        "metadata": {"origin": {"kind": "compaction_summary", "tokensBefore": 900}},
    }
    archive = project / "runs" / "archive" / "run-a.jsonl"
    archive.parent.mkdir(parents=True)
    # An earlier clear cycle must never be imported into this task's new cycle.
    previous = {"id": "before-clear", "agent": "User", "text": "已清空的内容"}
    rows = [previous, root, old, tail, root, old, digest, tail]
    archive.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    state = initial_state("run-a")
    state.update(workspace_id=entry["id"], workspace_path=str(project))
    tail = deepcopy(tail)
    tail["toolSteps"][0]["status"] = "completed"
    state["messages"] = [root, digest, tail]
    save_run_state(state)
    return archive, rows, state


def test_diagnostics_reads_original_archive_once_with_current_facts_authoritative(
    compacted_task, tmp_path,
):
    from src import workspace

    archive, _, state = compacted_task
    other = tmp_path / "project-b"
    other.mkdir()
    workspace.add_workspace(str(other))
    before = {str(p): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 200
    body = response.json()
    messages = [s for s in body["sources"] if s["key"]["kind"] == "message"]
    assert [s["key"]["message_id"] for s in messages] == ["root-a", "old-a", "digest-a", "tail-a"]
    assert next(s for s in messages if s["key"]["message_id"] == "old-a")["data"]["source_location"] == "compaction_archive"
    assert body["tool_statistics"]["total"] == 2
    assert body["tool_statistics"]["failed"] == 1
    assert body["tool_statistics"]["completed"] == 1
    assert body["tool_statistics"]["failure_rate"] == 0.5
    assert "已清空的内容" not in json.dumps(body, ensure_ascii=False)
    assert "摘要不能当原话" not in json.dumps(body, ensure_ascii=False)
    assert not any("尚未读取" in s for s in body["source_range"]["limitations"])
    assert load_run_state("run-a")["messages"] == state["messages"]
    assert before == {str(p): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    assert not (other / "runs").exists()
    assert archive.exists()


def test_archived_range_and_observation_keep_exact_original_scope(compacted_task):
    response = client.get(BASE + "/diagnostics", params={
        "first_message_id": "old-a", "last_message_id": "old-a",
    })
    assert response.status_code == 200
    body = response.json()
    assert body["source_range"]["first_message_id"] == "old-a"
    assert body["source_range"]["last_message_id"] == "old-a"
    assert body["tool_statistics"]["total"] == 1
    ref = {"key": {
        "kind": "tool", "run_id": "run-a", "turn_id": "turn-old", "tool_id": "call-1",
    }, "excerpt": "exit 1"}
    created = client.post(BASE + "/observations", json=observation(sources=[ref]))
    assert created.status_code == 201
    assert created.json()["document"]["entries"][0]["task_context"]["sources"] == [ref]
    wrong = deepcopy(ref)
    wrong["key"]["turn_id"] = "turn-tail"
    rejected = client.post(BASE + "/observations", json=observation(
        request_id="wrong-scope", sources=[wrong],
    ))
    assert rejected.status_code == 422
    assert rejected.json()["detail"]["code"] == "INVALID_INPUT"


def test_archive_cannot_restore_a_cleared_or_unrelated_message_cycle(compacted_task):
    archive, _, state = compacted_task
    state["messages"] = [{"id": "new-root", "agent": "User", "text": "新的开始"}]
    save_run_state(state)
    result = client.get(BASE + "/diagnostics").json()
    assert [s["key"].get("message_id") for s in result["sources"]] == ["new-root"]
    # A later compaction in this cycle still must not recover the prior cycle.
    state["messages"].append({
        "id": "new-digest", "agent": "System",
        "metadata": {"origin": {"kind": "compaction_summary"}},
    })
    save_run_state(state)
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 200
    assert "old-a" not in response.text
    assert any("连续" in s for s in response.json()["source_range"]["limitations"])
    assert archive.exists()
    missing = client.get(BASE + "/diagnostics", params={
        "first_message_id": "old-a", "last_message_id": "old-a",
    })
    assert missing.status_code == 404


def test_missing_archive_is_explicit_and_creates_no_directory(compacted_task):
    archive, _, _ = compacted_task
    archive.unlink()
    archive.parent.rmdir()
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 200
    assert any("归档缺失" in s for s in response.json()["source_range"]["limitations"])
    assert not archive.parent.exists()


@pytest.mark.parametrize("target", ["file", "directory"])
def test_archive_symlinks_cannot_cross_task_scope(compacted_task, tmp_path, target):
    archive, _, _ = compacted_task
    outside = tmp_path / "other-task.jsonl"
    outside.write_bytes(archive.read_bytes())
    archive.unlink()
    if target == "file":
        archive.symlink_to(outside)
    else:
        archive.parent.rmdir()
        elsewhere = tmp_path / "elsewhere"
        elsewhere.mkdir()
        (elsewhere / archive.name).write_bytes(outside.read_bytes())
        archive.parent.symlink_to(elsewhere, target_is_directory=True)
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "SOURCE_OUT_OF_SCOPE"
    assert "exit 1" not in response.text


@pytest.mark.parametrize("invalid", [b'{broken\n', b'[]\n', b'{}', b'\xff\n'])
def test_corrupt_archive_is_not_a_successful_empty_capture(compacted_task, invalid):
    archive, _, _ = compacted_task
    archive.write_bytes(invalid)
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "STORAGE_FAILED"
    assert archive.read_bytes() == invalid
    # A selected retained range remains readable without scanning the archive.
    retained = client.get(BASE + "/diagnostics", params={
        "first_message_id": "tail-a", "last_message_id": "tail-a",
    })
    assert retained.status_code == 200
    assert retained.json()["tool_statistics"]["completed"] == 1


def test_archive_read_has_an_io_bound_not_only_a_render_bound(compacted_task, monkeypatch):
    from src import task_notes_sources

    archive, _, _ = compacted_task
    monkeypatch.setattr(task_notes_sources, "MAX_NOTE_ARCHIVE_BYTES", 64, raising=False)
    assert archive.stat().st_size > 64
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 413
    assert response.json()["detail"]["code"] == "MATERIAL_TOO_LARGE"


def test_range_crossing_compaction_includes_archived_middle(compacted_task):
    response = client.get(BASE + "/diagnostics", params={
        "first_message_id": "root-a", "last_message_id": "tail-a",
    })
    assert response.status_code == 200
    assert response.json()["tool_statistics"]["failed"] == 1
    assert response.json()["tool_statistics"]["completed"] == 1


def test_restored_cycle_does_not_include_later_cleared_cycle(compacted_task):
    archive, rows, _ = compacted_task
    rows += [
        {"id": "later-root", "agent": "User", "text": "清空后的另一次任务"},
        {"id": "later-answer", "agent": "Assistant", "text": "不能串入原恢复任务"},
    ]
    archive.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 200
    assert "later-root" not in response.text
    assert "later-answer" not in response.text
    assert response.json()["tool_statistics"]["total"] == 2


def test_bound_workspace_without_path_does_not_fall_back_to_another_archive(compacted_task, tmp_path):
    archive, _, state = compacted_task
    fallback = tmp_path / "archive" / archive.name
    fallback.parent.mkdir()
    fallback.write_bytes(archive.read_bytes())
    state["workspace_path"] = None
    save_run_state(state)
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 200
    assert "old-a" not in response.text
    assert any("项目" in s for s in response.json()["source_range"]["limitations"])


def test_unbound_run_uses_original_sessions_archive_not_active_project(compacted_task, tmp_path):
    archive, _, state = compacted_task
    fallback = tmp_path / "archive" / archive.name
    fallback.parent.mkdir()
    fallback.write_bytes(archive.read_bytes())
    state["workspace_id"] = None
    state["workspace_path"] = None
    save_run_state(state)
    archive.write_bytes(b"broken in active project\n")
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 200
    assert response.json()["tool_statistics"]["total"] == 2


def test_archive_explicit_other_run_is_rejected(compacted_task):
    archive, rows, _ = compacted_task
    rows[2]["run_id"] = "another-run"
    archive.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "SOURCE_OUT_OF_SCOPE"


def test_archive_missing_identity_reports_incomplete_coverage(compacted_task):
    archive, rows, _ = compacted_task
    rows.insert(3, {"agent": "User", "text": "没有 ID 的旧消息"})
    archive.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 200
    assert any("ID" in s for s in response.json()["source_range"]["limitations"])


@pytest.mark.parametrize("broken", [
    {"id": ["invalid"]}, {"metadata": {"origin": "invalid"}},
    {"contentBlocks": "invalid"}, {"toolSteps": ["invalid"]},
    {"id": "x" * 129}, {"contentBlocks": [{"id": "block:0", "kind": []}]},
    {"toolSteps": [{"id": "call-1", "status": []}]},
])
def test_archive_malformed_message_is_an_explicit_storage_error(compacted_task, broken):
    archive, rows, _ = compacted_task
    rows[2].update(broken)
    archive.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "STORAGE_FAILED"


def test_many_small_archive_records_are_bounded_before_json_decoding(compacted_task, monkeypatch):
    from src import task_notes_sources

    monkeypatch.setattr(task_notes_sources, "MAX_NOTE_ARCHIVE_RECORDS", 2, raising=False)
    response = client.get(BASE + "/diagnostics")
    assert response.status_code == 413
    assert response.json()["detail"]["code"] == "MATERIAL_TOO_LARGE"


def test_old_archive_cannot_resurrect_a_block_removed_from_retained_message(compacted_task):
    _, rows, state = compacted_task
    current = deepcopy(rows[2])
    current["contentBlocks"] = []
    current["toolSteps"] = []
    state["messages"].insert(2, current)
    save_run_state(state)
    ref = {"key": {
        "kind": "block", "run_id": "run-a", "message_id": "old-a", "block_id": "block:0",
    }, "excerpt": "exit 1"}
    response = client.post(BASE + "/observations", json=observation(sources=[ref]))
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "SOURCE_NOT_FOUND"


def test_stale_entry_does_not_scan_an_unrelated_archive(compacted_task, monkeypatch):
    def unexpected_archive(*args, **kwargs):
        pytest.fail("Product entry lookup must not scan the message archive")

    monkeypatch.setattr("src.routes.task_notes.read_note_archive", unexpected_archive)
    ref = {"key": {
        "kind": "entry", "run_id": "run-a", "document_id": "gone", "entry_id": "gone",
    }, "excerpt": "之前的观察"}
    response = client.post(BASE + "/observations", json=observation(sources=[ref]))
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "SOURCE_NOT_FOUND"


@pytest.mark.parametrize("key", [
    {"kind": "message", "message_id": "old-a"},
    {"kind": "block", "message_id": "old-a", "block_id": "block:0"},
    {"kind": "tool", "turn_id": "turn-old", "tool_id": "call-1"},
])
def test_exact_source_read_returns_only_requested_archive_evidence(compacted_task, key):
    from src import task_notes_store

    archive, _, state = compacted_task
    before = archive.read_bytes()
    key = {**key, "run_id": "run-a"}
    response = client.post(BASE + "/source", json=key)
    assert response.status_code == 200
    source = response.json()
    assert source["key"] == key
    assert source["data"]["source_location"] == "compaction_archive"
    assert "后续行动" not in source["text"]
    if key["kind"] == "tool":
        assert source["data"]["status"] == "failed"
        assert any("预览" in item for item in source["limitations"])
    assert archive.read_bytes() == before
    assert load_run_state("run-a") == state
    assert not task_notes_store.record_path("run-a").exists()


def test_current_exact_source_does_not_read_archive_and_keeps_current_result(compacted_task, monkeypatch):
    def unexpected_archive(*args, **kwargs):
        pytest.fail("A current source must not read an unrelated archive")

    monkeypatch.setattr("src.routes.task_notes.read_note_archive", unexpected_archive)
    response = client.post(BASE + "/source", json={
        "kind": "tool", "run_id": "run-a", "turn_id": "turn-tail", "tool_id": "call-1",
    })
    assert response.status_code == 200
    assert response.json()["data"]["status"] == "completed"
    assert "source_location" not in response.json()["data"]


@pytest.mark.parametrize("key,status,code", [
    ({"kind": "tool", "run_id": "run-b", "turn_id": "turn-old", "tool_id": "call-1"}, 403, "SOURCE_OUT_OF_SCOPE"),
    ({"kind": "block", "run_id": "run-a", "message_id": "old-a", "block_id": "missing"}, 404, "SOURCE_NOT_FOUND"),
    ({"kind": "tool", "run_id": "run-a", "turn_id": "missing", "tool_id": "call-1"}, 404, "SOURCE_NOT_FOUND"),
    ({"kind": "message", "run_id": "run-a", "message_id": "before-clear"}, 404, "SOURCE_NOT_FOUND"),
    ({"kind": "artifact", "artifact_id": "other", "content_id": "missing"}, 404, "SOURCE_NOT_FOUND"),
    ({"kind": "tool", "run_id": "run-a", "tool_id": "call-1"}, 422, "INVALID_INPUT"),
])
def test_exact_source_read_rejects_wrong_scope_or_missing_identity(compacted_task, key, status, code):
    response = client.post(BASE + "/source", json=key)
    assert response.status_code == status
    assert response.json()["detail"]["code"] == code
    assert "exit 1" not in response.text


def test_exact_source_read_reports_missing_corrupt_and_oversized_source(compacted_task, monkeypatch):
    from src import task_notes_sources

    archive, _, _ = compacted_task
    key = {"kind": "tool", "run_id": "run-a", "turn_id": "turn-old", "tool_id": "call-1"}
    monkeypatch.setattr(task_notes_sources, "MAX_DIAGNOSTIC_CHARACTERS", 10)
    response = client.post(BASE + "/source", json=key)
    assert response.status_code == 413
    assert response.json()["detail"]["code"] == "MATERIAL_TOO_LARGE"
    archive.write_bytes(b"broken\n")
    assert client.post(BASE + "/source", json=key).status_code == 503
    archive.unlink()
    response = client.post(BASE + "/source", json=key)
    assert response.status_code == 404
    assert "归档缺失" in response.json()["detail"]["message"]


def test_exact_source_read_excludes_missing_runs_and_note_companions():
    key = {"kind": "message", "run_id": "missing", "message_id": "m-feedback"}
    assert client.post("/api/yunbao/task-notes/missing/source", json=key).status_code == 404
    state = initial_state("companion-a")
    state["conversation_scope"] = "note_companion"
    save_run_state(state)
    key["run_id"] = "companion-a"
    assert client.post("/api/yunbao/task-notes/companion-a/source", json=key).status_code == 403


@pytest.mark.parametrize("interaction, identity_field", [("plan", "toolCallId"), ("question", "questionId")])
def test_exact_source_reads_old_interaction_and_current_public_boundary(compacted_task, interaction, identity_field):
    archive, rows, _ = compacted_task
    for row in rows:
        if row.get("id") == "old-a":
            row["contentBlocks"].append({
                "id": "receipt", "kind": "interaction-receipt", "interaction": interaction,
                "payload": {identity_field: "receipt-old", "title": "原回执", "status": "approved", "steps": ["待验证"]}
                if interaction == "plan" else {identity_field: "receipt-old", "question": "核验什么？", "status": "answered", "answer": "待验证", "options": []},
            })
    archive.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    response = client.post(BASE + "/source", json={
        "kind": "interaction", "run_id": "run-a", "interaction_id": "receipt-old",
    })
    assert response.status_code == 200
    assert response.json()["data"]["source_location"] == "compaction_archive"
    assert response.json()["data"]["status"] == ("approved" if interaction == "plan" else "answered")
    assert "待验证" in response.json()["text"]
    boundary = client.post(BASE + "/source", json={
        "kind": "message", "run_id": "run-a", "message_id": "digest-a",
    })
    assert boundary.status_code == 200
    assert "上下文压缩" in boundary.json()["text"]
    assert "摘要不能当原话" not in boundary.text


def test_exact_source_is_not_limited_to_diagnostic_window_and_frozen_read_is_allowed():
    from src import run_history

    state = load_run_state("run-a")
    state["messages"] += [{"id": f"m-{i}", "agent": "User", "text": "other"} for i in range(150)]
    state["messages"].append({"id": "large", "agent": "User", "text": "x" * 200001})
    save_run_state(state)
    run_history.upsert_session({"run_id": "run-a", "frozen": True})
    response = client.post(BASE + "/source", json={
        "kind": "message", "run_id": "run-a", "message_id": "m-feedback",
    })
    assert response.status_code == 200
    assert response.json()["text"] == "暂停以后还在执行"
    assert load_run_state("run-a") == state


def test_source_read_does_not_resurrect_deleted_block_or_private_thinking(compacted_task):
    _, _, state = compacted_task
    state["messages"].append({
        "id": "old-a", "agent": "Assistant", "text": "已修改", "turnId": "turn-old",
        "contentBlocks": [{"id": "thinking", "kind": "thinking", "text": "private"}],
    })
    save_run_state(state)
    for block_id in ("block:0", "thinking"):
        response = client.post(BASE + "/source", json={
            "kind": "block", "run_id": "run-a", "message_id": "old-a", "block_id": block_id,
        })
        assert response.status_code == 404
        assert "private" not in response.text
