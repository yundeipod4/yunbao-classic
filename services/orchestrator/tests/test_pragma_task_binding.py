"""Exact product task identity without a second Mission or message store."""

from __future__ import annotations

import json

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from src import run_history, run_state_runtime, run_state_store
from src.main import app
from src.state import initial_state


@pytest.fixture(autouse=True)
def isolated_tasks(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path / "sessions"))
    run_state_runtime.run_states.clear()
    yield
    run_state_runtime.run_states.clear()


def register(run_id="product-task", mission_id="native-mission", path="/original/project"):
    return run_history.register_pragma_task(
        run_id, mission_id=mission_id,
        workspace={"id": "ws-original", "name": "原项目", "workspace_path": path},
        title="New session",
        active_clutch_ids=run_state_runtime.run_states.keys(),
    )


def test_native_task_is_durable_in_the_original_index_without_clutch_state():
    record = register()
    assert record["run_id"] == "product-task"
    assert record["runtime_ref"] == {
        "runtime": "pragma", "missionId": "native-mission", "workspacePath": "/original/project",
    }
    before = run_history._history_file().read_bytes()
    assert run_history.list_runs(workspace_id="ws-original") == [record]
    assert run_history._history_file().read_bytes() == before
    assert not run_state_store._state_path("product-task").exists()
    assert run_history.get_run_runtime("product-task")["runtime_ref"] == record["runtime_ref"]


def test_same_binding_replay_preserves_later_user_metadata():
    register()
    run_history.update_run_record("product-task", {"title": "用户改名", "frozen": True})
    before = run_history._history_file().read_bytes()
    replay = register()
    assert replay["title"] == "用户改名" and replay["frozen"] is True
    assert run_history._history_file().read_bytes() == before


@pytest.mark.parametrize("changes", [
    {"mission_id": "another-mission"}, {"path": "/another/project"},
    {"run_id": "another-product-task"},
])
def test_a_native_binding_cannot_be_reassigned_or_aliased(changes):
    register()
    before = run_history._history_file().read_bytes()
    with pytest.raises(ValueError):
        register(**changes)
    assert run_history._history_file().read_bytes() == before


@pytest.mark.parametrize("kind", ["old-record", "orphan-state", "live-draft"])
def test_existing_clutch_identity_is_never_converted(kind):
    if kind == "old-record":
        run_history.upsert_session({"run_id": "product-task", "title": "旧会话"})
    elif kind == "orphan-state":
        run_state_store.save_run_state(initial_state("product-task"))
    else:
        run_state_runtime.get_or_create_run("product-task")
    with pytest.raises(ValueError):
        register()
    assert not (run_history.get_run_record("product-task") or {}).get("runtime_ref")


def test_native_task_cannot_be_created_or_written_as_a_clutch_state():
    register()
    with pytest.raises(HTTPException) as denied:
        run_state_runtime.get_or_create_run("product-task")
    assert denied.value.status_code == 409
    with pytest.raises(HTTPException):
        run_state_store.save_run_state(initial_state("product-task"))
    assert "product-task" not in run_state_runtime.run_states
    assert not run_state_store._state_path("product-task").exists()


def test_runtime_http_read_keeps_exact_identity_and_does_not_default_unknowns():
    record = register()
    client = TestClient(app)
    response = client.get("/api/runs/product-task/runtime")
    assert response.status_code == 200
    assert response.json() == {"run_id": "product-task", "runtime": "pragma", "runtime_ref": record["runtime_ref"]}
    assert client.get("/api/runs/missing/runtime").status_code == 404
    run_history.upsert_session({"run_id": "legacy", "title": "旧任务"})
    assert client.get("/api/runs/legacy/runtime").json() == {
        "run_id": "legacy", "runtime": "clutch", "runtime_ref": None,
    }
    run_history.upsert_session({"run_id": "future", "runtime_ref": {"runtime": "future"}})
    assert client.get("/api/runs/future/runtime").status_code == 409
    with pytest.raises(HTTPException):
        run_state_runtime.get_or_create_run("future")


def test_identity_query_and_listing_do_not_load_a_native_transcript(monkeypatch):
    record = register()
    def wrong_owner(*_args):
        raise AssertionError("Native task must not load Clutch conversation state")
    monkeypatch.setattr(run_state_store, "load_run_state", wrong_owner)
    assert run_history.list_runs() == [record]
    assert run_history.get_run_runtime("product-task")["runtime"] == "pragma"
    assert json.loads(run_history._history_file().read_text())[0] == record
