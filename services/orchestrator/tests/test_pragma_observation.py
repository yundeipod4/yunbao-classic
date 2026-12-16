"""Task observation is a scoped transport, not a second task owner."""

from __future__ import annotations

import asyncio
import json
import socket
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.pragma_source import PragmaSourceError
from src.pragma_task_host import PragmaTaskHost, active_hosts
from src.run_history import register_pragma_task, upsert_session


@pytest.fixture
def task_identity(tmp_path):
    return register_pragma_task(
        "native-observed", mission_id=str(uuid4()), title="Original task",
        workspace={"id": "exact", "name": "Exact", "workspace_path": str(tmp_path)},
        active_clutch_ids=set(),
    )


@pytest.mark.parametrize("member", [False, True])
def test_watch_route_uses_saved_scope_and_separates_durable_and_live_events(task_identity, member):
    from src.routes.runtime_sources import router

    mission = task_identity["runtime_ref"]["missionId"]
    calls = []

    class Host:
        mission_id = mission
        ready = True

        async def open_observation(self, **kwargs):
            calls.append(kwargs)
            return "transport-handle"

        async def iter_observation(self, handle, *, idle_timeout=None):
            assert handle == "transport-handle"
            if member:
                yield {"kind": "source", "value": {"execution": {"executionId": "older-execution"},
                    "scope": {"kind": "invocation", "invocationId": "exact-member"}}}
            else:
                yield {"kind": "mission", "value": {"type": "watch.ready", "data": {"cursor": "native-cursor"}}}
            yield {"kind": "output", "value": {"sourceEventId": "native-output", "channel": "thought", "delta": "Thinking"}}
            yield {"kind": "done", "value": {"status": "completed", "observedStatus": "succeeded"} if member
                else {"status": "completed", "observedStatus": "input_required", "missionContinues": True}}

    active_hosts[task_identity["run_id"]] = Host()
    app = FastAPI()
    app.include_router(router)
    try:
        params = {"invocation_id": "exact-member", "execution_id": "older-execution"} if member else {"after": "native-cursor"}
        response = TestClient(app).get("/api/runs/native-observed/runtime/watch", params={**params, "mission_id": "override"})
        assert response.status_code == 200, response.text
        assert response.headers["content-type"].startswith("application/x-ndjson")
        assert response.headers["cache-control"] == "no-store"
        events = [json.loads(line) for line in response.text.splitlines()]
        assert [event["kind"] for event in events] == ["source" if member else "mission", "output", "done"]
        assert events[-1]["value"]["observedStatus"] == ("succeeded" if member else "input_required")
        assert calls == [{"after": None, "invocation_id": "exact-member", "execution_id": "older-execution"} if member
            else {"after": "native-cursor", "invocation_id": None, "execution_id": None}]
    finally:
        active_hosts.pop(task_identity["run_id"], None)


@pytest.mark.parametrize("kind,expected", [("missing", 404), ("clutch", 409), ("inactive", 409), ("wrong-host", 409)])
def test_watch_does_not_start_or_borrow_another_host(task_identity, kind, expected):
    from src.routes.runtime_sources import router

    if kind == "clutch":
        upsert_session({"run_id": "old-observed"})
    if kind == "wrong-host":
        active_hosts[task_identity["run_id"]] = SimpleNamespace(mission_id=str(uuid4()), ready=True)
    app = FastAPI()
    app.include_router(router)
    run_id = "missing" if kind == "missing" else "old-observed" if kind == "clutch" else task_identity["run_id"]
    try:
        response = TestClient(app).get(f"/api/runs/{run_id}/runtime/watch")
        assert response.status_code == expected, response.text
        assert response.json()["detail"]["code"] != "PRAGMA_SOURCE_READ_FAILED"
    finally:
        active_hosts.pop(task_identity["run_id"], None)


@pytest.mark.asyncio
async def test_detaching_one_observer_does_not_stop_host_or_second_observer():
    task = PragmaTaskHost({}, None, SimpleNamespace(request_id=uuid4()))
    task.mission_id = str(uuid4())
    calls = []

    async def request(method, value):
        calls.append((method, value))
        return {"missionId": task.mission_id}

    task.request = request
    first = await task.open_observation(after="native-watermark")
    second = await task.open_observation(invocation_id="member", execution_id="older-execution")
    task._publish_observation({"id": first, "runId": task.run_id, "missionId": task.mission_id,
                               "event": {"kind": "mission", "value": {"cursor": "next"}}})
    stream = task.iter_observation(first)
    assert (await anext(stream))["value"]["cursor"] == "next"
    await stream.aclose()
    assert first not in task.observations and second in task.observations
    assert not task.closing and task.failure is None
    assert [method for method, _ in calls] == ["observe", "observe", "unobserve"]
    assert calls[0][1]["after"] == "native-watermark"
    assert calls[1][1]["scope"] == {"kind": "invocation", "invocationId": "member"}
    assert calls[1][1]["executionId"] == "older-execution"
    assert "executionId" not in calls[0][1]
    assert all(value["missionId"] == task.mission_id for _, value in calls)
    await task.detach_observation(second)


@pytest.mark.parametrize("params", [{"invocation_id": "member"}, {"execution_id": "execution"}])
def test_watch_rejects_incomplete_member_identity_before_opening(task_identity, params):
    from src.routes.runtime_sources import router

    class Host:
        mission_id = task_identity["runtime_ref"]["missionId"]
        ready = True

        async def open_observation(self, **_kwargs):
            pytest.fail("Invalid member target must not open a subscription")

    active_hosts[task_identity["run_id"]] = Host()
    app = FastAPI()
    app.include_router(router)
    try:
        response = TestClient(app).get("/api/runs/native-observed/runtime/watch", params=params)
        assert response.status_code == 400
        assert response.json()["detail"]["code"] == "PRAGMA_MEMBER_TARGET_INVALID"
    finally:
        active_hosts.pop(task_identity["run_id"], None)


@pytest.mark.asyncio
async def test_failed_observe_request_cleans_transport_without_replaying_task():
    task = PragmaTaskHost({}, None, SimpleNamespace(request_id=uuid4()))
    task.mission_id = str(uuid4())
    calls = []

    async def request(method, value):
        calls.append(method)
        if method == "observe":
            raise PragmaSourceError(409, "CURSOR_INVALID", "Original cursor rejected")
        return None

    task.request = request
    with pytest.raises(PragmaSourceError, match="Original cursor rejected"):
        await task.open_observation(after="invalid")
    assert task.observations == {}
    assert calls == ["observe", "unobserve"]
    assert not task.closing


@pytest.mark.asyncio
async def test_slow_observer_fails_explicitly_without_blocking_resource_transport():
    task = PragmaTaskHost({}, None, SimpleNamespace(request_id=uuid4()))
    task.mission_id = str(uuid4())

    async def request(*_args):
        return {"missionId": task.mission_id}

    task.request = request
    handle = await task.open_observation()
    observation = task.observations[handle]
    for number in range(observation.queue.maxsize + 10):
        task._publish_observation({"id": handle, "runId": task.run_id, "missionId": task.mission_id,
                                   "event": {"kind": "output", "value": {"sourceEventId": str(number)}}})
    assert observation.queue.qsize() == 1
    stream = task.iter_observation(handle)
    failure = await anext(stream)
    assert failure["kind"] == "error"
    assert failure["error"]["code"] == "PRAGMA_OBSERVER_TOO_SLOW"
    with pytest.raises(StopAsyncIteration):
        await anext(stream)
    assert task.observations == {} and task.failure is None and not task.closing


@pytest.mark.asyncio
async def test_host_failure_wakes_waiting_observer_instead_of_hanging():
    task = PragmaTaskHost({}, None, SimpleNamespace(request_id=uuid4()))
    task.mission_id = str(uuid4())

    async def request(*_args):
        return {"missionId": task.mission_id}

    task.request = request
    handle = await task.open_observation()
    stream = task.iter_observation(handle)
    waiting = asyncio.create_task(anext(stream))
    await asyncio.sleep(0)
    task._fail(PragmaSourceError(502, "HOST_FAILED", "Original Host failed"))
    event = await asyncio.wait_for(waiting, 1)
    assert event == {"kind": "error", "error": {"code": "HOST_FAILED", "message": "Original Host failed"}}
    with pytest.raises(StopAsyncIteration):
        await anext(stream)


def test_watch_uses_existing_sidecar_auth(monkeypatch):
    from src.main import app

    monkeypatch.delenv("CLUTCH_E2E_SANDBOX", raising=False)
    monkeypatch.setenv("YUNBAO_SIDECAR_TOKEN", "anonymous-fixture-token")
    client = TestClient(app)
    assert client.get("/api/runs/missing/runtime/watch").status_code == 401
    assert client.get("/api/runs/missing/runtime/watch", headers={
        "Authorization": "Bearer anonymous-fixture-token",
    }).status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("finish", [False, True])
async def test_idle_http_observation_keeps_connection_alive_without_cancelling_native_read(task_identity, monkeypatch, finish):
    from src.routes import runtime_sources

    monkeypatch.setattr(runtime_sources, "_OBSERVATION_KEEPALIVE_SECONDS", .01)
    task = PragmaTaskHost({}, None, run_id=task_identity["run_id"],
                          mission_id=task_identity["runtime_ref"]["missionId"])
    task.ready = True
    calls = []

    async def request(method, value):
        calls.append(method)
        return {"missionId": task.mission_id}

    monkeypatch.setattr(task, "request", request)
    active_hosts[task.run_id] = task
    try:
        response = await runtime_sources.watch_native_runtime_source(task.run_id, after=None, invocation_id=None, execution_id=None)
        body = response.body_iterator
        try:
            assert await asyncio.wait_for(anext(body), .1) == "\n"
            assert await asyncio.wait_for(anext(body), .1) == "\n"
            assert calls == ["observe"]
            assert len(task.observations) == 1
            if finish:
                key = next(iter(task.observations))
                task._publish_observation({"id": key, "runId": task.run_id, "missionId": task.mission_id,
                    "event": {"kind": "done", "value": {"status": "completed", "observedStatus": "succeeded"}}})
                assert json.loads(await anext(body))["kind"] == "done"
        finally:
            await body.aclose()
        assert task.observations == {}
        assert calls == (["observe"] if finish else ["observe", "unobserve"])
    finally:
        active_hosts.pop(task.run_id, None)


@pytest.mark.asyncio
async def test_closing_http_body_immediately_detaches_original_iterator(task_identity):
    from src.routes.runtime_sources import watch_native_runtime_source

    detached = asyncio.Event()

    class Host:
        mission_id = task_identity["runtime_ref"]["missionId"]
        ready = True

        async def open_observation(self, **_kwargs):
            return "http-handle"

        async def iter_observation(self, _handle, *, idle_timeout=None):
            try:
                yield {"kind": "output", "value": {"sourceEventId": "native"}}
                await asyncio.Event().wait()
            finally:
                detached.set()

    active_hosts[task_identity["run_id"]] = Host()
    try:
        response = await watch_native_runtime_source(task_identity["run_id"], after=None, invocation_id=None, execution_id=None)
        body = response.body_iterator
        assert json.loads(await anext(body))["kind"] == "output"
        await body.aclose()
        assert detached.is_set(), "HTTP close left the native iterator waiting until eventual GC"
    finally:
        active_hosts.pop(task_identity["run_id"], None)


@pytest.mark.asyncio
async def test_full_observation_transport_does_not_block_original_rpc_reply():
    task = PragmaTaskHost({}, None, SimpleNamespace(request_id=uuid4()))
    task.mission_id = str(uuid4())

    async def request(*_args):
        return {"missionId": task.mission_id}

    task.request = request
    handle = await task.open_observation()
    input_closed = asyncio.Event()

    class Input:
        def close(self):
            input_closed.set()

    class Process:
        stdin = Input()
        stdout = asyncio.StreamReader()
        returncode = None

        async def wait(self):
            await input_closed.wait()
            self.returncode = 0

    task.process = Process()
    future = asyncio.get_running_loop().create_future()
    task.pending["resource-reply"] = future
    for number in range(300):
        task.process.stdout.feed_data((json.dumps({
            "type": "observation", "id": handle, "runId": task.run_id, "missionId": task.mission_id,
            "event": {"kind": "output", "value": {"sourceEventId": str(number)}},
        }) + "\n").encode())
    task.process.stdout.feed_data(b'{"type":"reply","id":"resource-reply","value":"original-reply"}\n')
    reader = asyncio.create_task(task._read())
    try:
        assert await asyncio.wait_for(future, 1) == "original-reply"
        assert task.observations[handle].queue.qsize() == 1
        assert task.failure is None
    finally:
        task.process.stdout.feed_eof()
        await reader
        await task.detach_observation(handle)


@pytest.mark.asyncio
async def test_buffered_replay_yields_to_ready_observer_without_losing_events(monkeypatch):
    """A buffered stdio burst must not starve a ready HTTP consumer."""
    task = PragmaTaskHost({}, None, SimpleNamespace(request_id=uuid4()))
    task.mission_id = str(uuid4())

    async def request(*_args):
        return {"missionId": task.mission_id}

    async def reap():
        pass

    monkeypatch.setattr(task, "request", request)
    monkeypatch.setattr(task, "_reap", reap)
    handle = await task.open_observation()
    stdout = asyncio.StreamReader()
    task.process = SimpleNamespace(stdout=stdout)
    expected = [{"kind": "output", "value": {"sourceEventId": str(number)}}
                for number in range(600)]
    expected.append({"kind": "done", "value": {"status": "completed"}})
    for event in expected:
        stdout.feed_data((json.dumps({"type": "observation", "id": handle,
            "runId": task.run_id, "missionId": task.mission_id, "event": event}) + "\n").encode())
    stdout.feed_eof()

    async def collect():
        return [event async for event in task.iter_observation(handle)]

    consumer = asyncio.create_task(collect())
    await asyncio.sleep(0)
    await task._read()
    received = await asyncio.wait_for(consumer, 1)
    assert received == expected
    assert task.observations == {}


@pytest.mark.asyncio
@pytest.mark.parametrize("detach", [False, True])
async def test_buffered_replay_reaches_real_http_consumer(task_identity, monkeypatch, detach):
    """Exercise stdio -> Host -> StreamingResponse -> TCP -> NDJSON reader."""
    import httpx
    import uvicorn
    from src.main import app

    monkeypatch.delenv("CLUTCH_E2E_SANDBOX", raising=False)
    monkeypatch.setenv("YUNBAO_SIDECAR_TOKEN", "observation-test-token")
    task = PragmaTaskHost({}, None, run_id=task_identity["run_id"],
                          mission_id=task_identity["runtime_ref"]["missionId"])
    task.ready = True
    stdout = asyncio.StreamReader(limit=4 * 1024 * 1024)
    expected = [{"kind": "source", "value": {"history": "x" * 200000}}]
    expected.extend({"kind": "output", "value": {"sourceEventId": str(i), "delta": "x" * 100}}
                    for i in range(2000))
    if not detach:
        expected.append({"kind": "done", "value": {"status": "completed"}})

    async def request(method, value):
        if method == "observe":
            for event in expected:
                stdout.feed_data((json.dumps({"type": "observation", "id": value["id"],
                    "runId": task.run_id, "missionId": task.mission_id, "event": event}) + "\n").encode())
        return {"missionId": task.mission_id}

    async def reap():
        pass

    monkeypatch.setattr(task, "request", request)
    monkeypatch.setattr(task, "_reap", reap)
    task.process = SimpleNamespace(stdout=stdout)
    reader = asyncio.create_task(task._read())
    active_hosts[task.run_id] = task
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(app, lifespan="off", log_level="critical", ws="none"))
        serving = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(3):
                while not server.started:
                    await asyncio.sleep(.01)
            async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{listener.getsockname()[1]}",
                                         trust_env=False, timeout=5) as client:
                for headers, params in [({}, {}), ({"Authorization": "Bearer wrong"}, {}),
                                        ({}, {"token": "observation-test-token"})]:
                    denied = await client.get(f"/api/runs/{task.run_id}/runtime/watch",
                                              headers=headers, params=params)
                    assert denied.status_code == 401
                    assert task.observations == {}
                async with client.stream("GET", f"/api/runs/{task.run_id}/runtime/watch",
                                         headers={"Authorization": "Bearer observation-test-token"},
                                         params={"invocation_id": "member", "execution_id": "execution"}) as response:
                    assert response.status_code == 200
                    received = []
                    async for line in response.aiter_lines():
                        received.append(json.loads(line))
                        if detach and len(received) == 100:
                            break
            assert received == (expected[:100] if detach else expected)
            async with asyncio.timeout(3):
                while task.observations:
                    await asyncio.sleep(.01)
            assert task.observations == {}
            # Closing the HTTP reader must not stop the shared Host RPC lane.
            future = asyncio.get_running_loop().create_future()
            task.pending["after-watch"] = future
            stdout.feed_data(b'{"type":"reply","id":"after-watch","value":"still-running"}\n')
            assert await asyncio.wait_for(future, 1) == "still-running"
            assert task.failure is None
        finally:
            server.should_exit = True
            await asyncio.wait_for(serving, 3)
            stdout.feed_eof()
            await reader
            active_hosts.pop(task.run_id, None)
