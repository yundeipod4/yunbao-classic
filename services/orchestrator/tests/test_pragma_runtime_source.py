"""The product task index selects the original SDK source, never Clutch state."""

from __future__ import annotations

import asyncio
import json
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src import run_history


@pytest.fixture
def native_source(tmp_path, monkeypatch):
    from src.routes.runtime_sources import router

    bundle = tmp_path / "runtime with spaces"
    for name in ("bin/node", "host/read-source.mjs"):
        path = bundle / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("fixture", encoding="utf-8")
    (bundle / "bin/node").chmod(0o755)
    monkeypatch.setenv("YUNBAO_PRAGMA_BUNDLE", str(bundle))
    monkeypatch.delenv("YUNBAO_PRAGMA_HOME", raising=False)
    record = run_history.register_pragma_task(
        "native-task", mission_id=str(uuid4()), title="Native task",
        workspace={"id": "original-project", "name": "Original", "workspace_path": str(tmp_path / "original")},
        active_clutch_ids=set(),
    )
    app = FastAPI()
    app.include_router(router)
    return TestClient(app), record, bundle


def test_operation_wait_is_an_explicit_original_receipt_read(native_source, monkeypatch):
    from src.routes.expert_teams import router

    client, record, _ = native_source
    client.app.include_router(router)
    request_id = str(uuid4())
    receipt = {"requestId": request_id, "kind": "interrupt", "state": "applied"}
    captured, _ = fake_process(monkeypatch, record, reply={"operation": receipt})
    path = f"/api/runs/{record['run_id']}/runtime/commands/{request_id}"
    response = client.get(path + "?wait=true")
    assert response.status_code == 200 and response.json() == receipt
    assert captured["request"]["operationRequestId"] == request_id
    assert captured["request"]["waitForOperation"] is True
    response = client.get(path)
    assert response.status_code == 200 and response.json() == receipt
    assert "waitForOperation" not in captured["request"]


def test_prepared_definition_reads_exact_request_without_accepting_candidate_override(native_source, monkeypatch):
    client, record, _ = native_source
    chunk = {"changeSetId": "original", "ref": "expert:one", "kind": "created",
             "source": {"content": "spec:", "offset": 0, "sizeChars": 5, "totalChars": 20, "complete": False, "nextOffset": 5}}
    captured, _ = fake_process(monkeypatch, record, reply={"definition": chunk})
    path = f"/api/runs/{record['run_id']}/runtime/prepared-definition"
    query = {"execution_id": "execution", "interaction_id": "approval", "ref": "expert:one", "offset": 5,
             "change_set_id": "caller-must-not-select", "mission_id": "foreign"}
    response = client.get(path, params=query)
    assert response.status_code == 200 and response.json() == chunk
    assert captured["request"]["record"]["runtime_ref"] == record["runtime_ref"]
    assert captured["request"]["preparedDefinition"] == {
        "executionId": "execution", "interactionId": "approval", "ref": "expert:one", "offset": 5, "limitChars": 20000,
    }
    for invalid in [{"offset": -1}, {"limit_chars": 100001}, {"execution_id": ""}, {"interaction_id": ""}]:
        assert client.get(path, params={**query, **invalid}).status_code == 422


def test_skill_source_only_transports_original_receipt_coordinates(native_source, monkeypatch):
    client, record, _ = native_source
    file = {"name": "references/workflows.md", "content": "ORIGINAL", "key": "exact/research",
            "nativeRevision": {"capabilityId": "method", "revision": 1, "contentHash": "original"}}
    captured, _ = fake_process(monkeypatch, record, reply={"file": file})
    path = f"/api/runs/{record['run_id']}/runtime/skill-source"
    query = {"execution_id": "old", "invocation_id": "member", "sequence": 6,
             "path": "/etc/passwd", "revision": 99, "mission_id": "foreign"}
    response = client.get(path, params=query)
    assert response.status_code == 200 and response.json() == file
    assert captured["request"]["skillSource"] == {"executionId": "old", "invocationId": "member", "sequence": 6}
    assert captured["request"]["record"]["runtime_ref"] == record["runtime_ref"]
    for invalid in [{"sequence": -1}, {"sequence": "1.2"}, {"execution_id": ""}, {"invocation_id": ""}]:
        assert client.get(path, params={**query, **invalid}).status_code == 422


def fake_process(monkeypatch, record, *, reply=None, returncode=0):
    from src import pragma_source

    captured = {}
    source = {"runId": record["run_id"], "missionId": record["runtime_ref"]["missionId"],
              "scope": {"kind": "root"}, "execution": None, "histories": [], "invocations": [],
              "pendingInteraction": None, "issues": []}

    class Process:
        killed = False

        async def communicate(self, payload):
            captured["request"] = json.loads(payload)
            self.returncode = returncode
            return json.dumps(reply if reply is not None else {"source": source}).encode(), b"native diagnostic"

        def kill(self):
            self.killed = True

        async def wait(self):
            captured["waited"] = True
            self.returncode = -9

    process = Process()
    process.returncode = None

    async def spawn(*args, **kwargs):
        captured.update(args=args, kwargs=kwargs, process=process)
        return process

    monkeypatch.setattr(pragma_source.asyncio, "create_subprocess_exec", spawn)
    return captured, source


def test_formal_api_reads_saved_identity_and_explicit_bundle(native_source, monkeypatch, tmp_path):
    client, record, bundle = native_source
    captured, source = fake_process(monkeypatch, record)
    monkeypatch.setenv("NODE_OPTIONS", "--unselected-extension")
    monkeypatch.setenv("NODE_PATH", "/unselected/modules")
    monkeypatch.setenv("CLUTCH_CUSTOM_API_KEY", "UNSELECTED_TEST_CREDENTIAL")
    before = run_history._history_file().read_bytes()
    response = client.get("/api/runs/native-task/runtime/source?mission_id=caller-override")
    assert response.status_code == 200 and response.json() == source
    assert captured["args"] == (str(bundle / "bin/node"), str(bundle / "host/read-source.mjs"))
    assert captured["request"]["record"] == {"run_id": record["run_id"], "runtime_ref": record["runtime_ref"]}
    assert captured["request"]["pragmaHome"] == str(tmp_path / "pragma")
    assert captured["kwargs"]["env"]["PATH"] == ""
    assert "NODE_OPTIONS" not in captured["kwargs"]["env"]
    assert "NODE_PATH" not in captured["kwargs"]["env"]
    inherited_credential = "CLUTCH_CUSTOM_API_KEY" in captured["kwargs"]["env"]
    assert not inherited_credential
    assert run_history._history_file().read_bytes() == before
    assert not (tmp_path / "states/native-task.json").exists()
    assert not (tmp_path / "pragma").exists()


@pytest.mark.parametrize("failure", [
    (502, "SOURCE_FAILED", "Original Host read failed"),
    (502, "PRAGMA_HOST_TRANSPORT_FAILED", "Original Host transport failed"),
    (409, "PRAGMA_HOST_FAILED", "Original Host operation failed"),
    (400, "PRAGMA_HISTORY_CURSOR_INVALID", "Member cursor belongs to another invocation"),
])
def test_active_source_reuses_original_host_reader_without_cold_runtime(native_source, monkeypatch, failure):
    from src.pragma_source import PragmaSourceError
    from src.pragma_task_host import active_hosts

    client, record, _bundle = native_source
    captured, source = fake_process(monkeypatch, record)
    cursor = json.dumps([record["runtime_ref"]["missionId"], "older-execution", "member", 17])
    source.update(
        scope={"kind": "invocation", "invocationId": "member"},
        execution={"executionId": "older-execution"},
        memberPage={"nextBeforeCursor": None, "complete": True},
    )
    received = []

    class Host:
        mission_id = record["runtime_ref"]["missionId"]
        fail = False
        ready = True

        async def request(self, method, value):
            received.append((method, value))
            if self.fail:
                raise PragmaSourceError(*failure)
            return source

    host = Host()
    active_hosts[record["run_id"]] = host
    try:
        params = {
            "invocation_id": "member", "execution_id": "older-execution", "page_limit": 3,
            "before_cursor": cursor,
        }
        response = client.get("/api/runs/native-task/runtime/source", params=params)
        assert response.status_code == 200 and response.json() == source
        assert received == [("source", {"runId": record["run_id"], "missionId": host.mission_id,
            "scope": {"kind": "invocation", "invocationId": "member"},
            "executionId": "older-execution", "pageLimit": 3, "beforeCursor": cursor})]
        host.fail = True
        response = client.get("/api/runs/native-task/runtime/source", params=params)
        assert response.status_code == failure[0]
        assert response.json()["detail"] == {"code": failure[1], "message": failure[2]}
        assert received[1] == received[0]
        assert not captured  # No silent second reader or model recovery on a live read failure.
    finally:
        active_hosts.pop(record["run_id"], None)


def test_member_read_uses_exact_invocation_without_changing_mission(native_source, monkeypatch):
    client, record, _bundle = native_source
    captured, source = fake_process(monkeypatch, record)
    cursor = json.dumps([record["runtime_ref"]["missionId"], "older-execution", "member-one", 17])
    source.update(
        scope={"kind": "invocation", "invocationId": "member-one"},
        execution={"executionId": "older-execution"},
        memberPage={"nextBeforeCursor": "original-next-page", "complete": False},
    )
    response = client.get("/api/runs/native-task/runtime/source", params={
        "invocation_id": "member-one", "execution_id": "older-execution",
        "before_cursor": cursor, "page_limit": 2,
    })
    assert response.status_code == 200 and response.json() == source
    assert captured["request"]["scope"] == {"kind": "invocation", "invocationId": "member-one"}
    assert captured["request"]["executionId"] == "older-execution"
    assert captured["request"]["beforeCursor"] == cursor
    assert captured["request"]["pageLimit"] == 2
    assert captured["request"]["record"]["runtime_ref"] == record["runtime_ref"]


@pytest.mark.asyncio
@pytest.mark.parametrize("exit_code", [0, 1])
async def test_source_on_closing_pipe_waits_for_confirmed_original_exit(native_source, monkeypatch, exit_code):
    from unittest.mock import Mock

    from src import pragma_task_host
    from src.pragma_source import PragmaSourceError
    from src.pragma_task_host import PragmaTaskHost, active_hosts, read_runtime_source

    _, record, _ = native_source
    captured, source = fake_process(monkeypatch, record)
    closed = asyncio.Event()
    checked = asyncio.Event()
    identity = pragma_task_host._native_identity

    async def lookup(run_id):
        result = await identity(run_id)
        checked.set()
        return result

    monkeypatch.setattr(pragma_task_host, "_native_identity", lookup)

    class Process:
        returncode = None
        stdout = asyncio.StreamReader()
        stdin = Mock()
        stdin.close.side_effect = closed.set
        stdin.write.side_effect = BrokenPipeError("the original Host has closed its input")

        async def wait(self):
            await checked.wait()
            self.returncode = exit_code
            return self.returncode

    run = record["run_id"]
    task = PragmaTaskHost({}, None, run_id=run, mission_id=source["missionId"])
    task.process = Process()
    task.ready = True
    active_hosts[run] = task
    task.reader = asyncio.create_task(task._read())
    task.process.stdout.feed_eof()
    try:
        await asyncio.wait_for(closed.wait(), 2)
        if exit_code:
            with pytest.raises(PragmaSourceError) as failed:
                await read_runtime_source(run)
            assert failed.value.status == 502 and not captured
        else:
            assert await read_runtime_source(run, page_limit=12) == source
            assert captured["request"]["pageLimit"] == 12
            assert captured["request"]["record"]["runtime_ref"] == record["runtime_ref"]
        task.process.stdin.write.assert_not_called()
    finally:
        checked.set()
        await task.reader
        active_hosts.pop(run, None)


@pytest.mark.parametrize("code", ["PRAGMA_HOST_SETTLING", "PRAGMA_HOST_EXITED", "PRAGMA_HOST_UNAVAILABLE"])
def test_source_read_crosses_normal_host_exit_using_the_same_original_archive(native_source, monkeypatch, code):
    from src.pragma_source import PragmaSourceError
    from src.pragma_task_host import active_hosts

    client, record, _ = native_source
    captured, source = fake_process(monkeypatch, record)
    cursor = json.dumps([record["runtime_ref"]["missionId"], "execution", "member", 7])

    class Host:
        mission_id = record["runtime_ref"]["missionId"]
        ready = True

        async def request(self, method, _value):
            assert method == "source"
            raise PragmaSourceError(409, code, "The original Host is closing.")

    active_hosts[record["run_id"]] = Host()
    try:
        response = client.get("/api/runs/native-task/runtime/source", params={
            "invocation_id": "member", "execution_id": "execution", "before_cursor": cursor, "page_limit": 2,
        })
        assert response.status_code == 200 and response.json() == source
        assert captured["request"]["scope"] == {"kind": "invocation", "invocationId": "member"}
        assert captured["request"]["executionId"] == "execution"
        assert captured["request"]["beforeCursor"] == cursor
        assert captured["request"]["pageLimit"] == 2
        assert captured["request"]["record"]["runtime_ref"] == record["runtime_ref"]
        assert "prepareContinuation" not in captured["request"]
    finally:
        active_hosts.pop(record["run_id"], None)


def test_member_page_cold_reader_preserves_native_cursor_error(native_source, monkeypatch):
    client, record, _bundle = native_source
    error = {
        "code": "PRAGMA_HISTORY_CURSOR_INVALID", "status": 400,
        "message": "Member cursor belongs to another execution",
    }
    captured, _ = fake_process(monkeypatch, record, returncode=1, reply={"error": error})
    cursor = json.dumps([record["runtime_ref"]["missionId"], "different-execution", "member-one", 17])
    response = client.get("/api/runs/native-task/runtime/source", params={
        "invocation_id": "member-one", "execution_id": "older-execution",
        "before_cursor": cursor, "page_limit": 2,
    })
    assert response.status_code == error["status"]
    assert response.json()["detail"] == {"code": error["code"], "message": error["message"]}
    assert captured["request"]["beforeCursor"] == cursor
    assert captured["request"]["executionId"] == "older-execution"


@pytest.mark.parametrize("params", [{"invocation_id": "member"}, {"execution_id": "execution"}])
def test_incomplete_member_target_is_rejected_before_any_reader(native_source, monkeypatch, params):
    client, record, _bundle = native_source
    captured, _ = fake_process(monkeypatch, record)
    response = client.get("/api/runs/native-task/runtime/source", params=params)
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "PRAGMA_MEMBER_TARGET_INVALID"
    assert not captured


def test_history_page_forwards_opaque_execution_cursor_without_changing_saved_identity(native_source, monkeypatch):
    client, record, _bundle = native_source
    captured, _ = fake_process(monkeypatch, record)
    cursor = json.dumps([record["runtime_ref"]["missionId"], "earliest-read-execution"])
    response = client.get("/api/runs/native-task/runtime/source", params={"before_cursor": cursor, "page_limit": 3})
    assert response.status_code == 200
    assert captured["request"]["beforeCursor"] == cursor
    assert captured["request"]["pageLimit"] == 3
    assert captured["request"]["record"]["runtime_ref"] == record["runtime_ref"]
    assert "after" not in captured["request"]


@pytest.mark.parametrize("page_limit", [0, 21, "invalid"])
@pytest.mark.parametrize("target", [
    {}, {"invocation_id": "member-one", "execution_id": "older-execution"},
])
def test_history_page_rejects_invalid_limits_before_spawning(native_source, monkeypatch, page_limit, target):
    client, record, _bundle = native_source
    captured, _ = fake_process(monkeypatch, record)
    response = client.get("/api/runs/native-task/runtime/source", params={**target, "page_limit": page_limit})
    assert response.status_code == 422
    assert not captured


def test_command_read_survives_host_exit_and_uses_original_operation(native_source, monkeypatch):
    from src.routes.expert_teams import router

    client, record, _bundle = native_source
    client.app.include_router(router)
    command = str(uuid4())
    operation = {"requestId": command, "state": "applied", "missionId": record["runtime_ref"]["missionId"]}
    captured, _ = fake_process(monkeypatch, record, reply={"operation": operation})
    response = client.get(f"/api/runs/native-task/runtime/commands/{command}?mission_id=wrong")
    assert response.status_code == 200
    assert response.json() == operation
    assert captured["request"]["operationRequestId"] == command
    assert captured["request"]["record"]["runtime_ref"] == record["runtime_ref"]
    assert "scope" not in captured["request"]


@pytest.mark.parametrize("kind,status", [("unknown", 404), ("clutch", 409), ("unsupported", 409)])
def test_wrong_sources_do_not_spawn_or_fall_back(native_source, monkeypatch, kind, status):
    client, record, _bundle = native_source
    if kind == "clutch":
        run_history.upsert_session({"run_id": kind})
    elif kind == "unsupported":
        run_history.upsert_session({"run_id": kind, "runtime_ref": {"runtime": "future"}})
    captured, _ = fake_process(monkeypatch, record)
    assert client.get(f"/api/runs/{kind}/runtime/source").status_code == status
    assert not captured


@pytest.mark.parametrize("setting", ["missing-bundle", "relative-bundle", "missing-node", "missing-reader", "relative-home"])
def test_incomplete_resources_are_explicitly_unavailable(native_source, monkeypatch, setting):
    client, record, bundle = native_source
    if setting == "missing-bundle":
        monkeypatch.delenv("YUNBAO_PRAGMA_BUNDLE")
    elif setting == "relative-bundle":
        monkeypatch.setenv("YUNBAO_PRAGMA_BUNDLE", "relative")
    elif setting == "relative-home":
        monkeypatch.setenv("YUNBAO_PRAGMA_HOME", "relative")
    else:
        (bundle / ("bin/node" if setting == "missing-node" else "host/read-source.mjs")).unlink()
    captured, _ = fake_process(monkeypatch, record)
    response = client.get("/api/runs/native-task/runtime/source")
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "PRAGMA_SOURCE_UNAVAILABLE"
    assert not captured


def test_native_domain_error_survives_without_a_success_or_clutch_placeholder(native_source, monkeypatch):
    client, record, _bundle = native_source
    fake_process(monkeypatch, record, returncode=1, reply={"error": {
        "code": "MISSION_NOT_FOUND", "message": "Original Mission missing", "status": 404,
    }})
    response = client.get("/api/runs/native-task/runtime/source")
    assert response.status_code == 404
    assert response.json()["detail"] == {"code": "MISSION_NOT_FOUND", "message": "Original Mission missing"}


@pytest.mark.parametrize("reply", [None, [], {"error": {}}, {"error": {
    "code": "bad", "message": "invalid status", "status": 200,
}}, {"source": []}])
def test_malformed_reader_response_is_a_transport_error(native_source, monkeypatch, reply):
    client, record, _bundle = native_source
    # An empty object exercises a missing source; None is the helper's default.
    fake_process(monkeypatch, record, reply={} if reply is None else reply)
    response = client.get("/api/runs/native-task/runtime/source")
    assert response.status_code == 502
    assert response.json()["detail"]["code"] == "PRAGMA_SOURCE_TRANSPORT_FAILED"


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [TimeoutError, asyncio.CancelledError])
async def test_read_timeout_or_cancellation_reaps_only_its_reader(native_source, monkeypatch, failure):
    from src import pragma_source

    _client, record, _bundle = native_source
    captured, _ = fake_process(monkeypatch, record)

    async def interrupted(_payload):
        raise failure()

    # asyncio.wait_for creates/awaits this coroutine just like the real reader.
    async def spawn(*args, **kwargs):
        captured.update(args=args, kwargs=kwargs)
        captured["process"].communicate = interrupted
        return captured["process"]

    # Obtain the fixture process without starting any actual executable.
    process = await pragma_source.asyncio.create_subprocess_exec()
    captured["process"] = process
    monkeypatch.setattr(pragma_source.asyncio, "create_subprocess_exec", spawn)
    expected = pragma_source.PragmaSourceError if failure is TimeoutError else asyncio.CancelledError
    with pytest.raises(expected):
        await pragma_source.read_current_source(record["run_id"])
    assert process.killed and captured["waited"]
