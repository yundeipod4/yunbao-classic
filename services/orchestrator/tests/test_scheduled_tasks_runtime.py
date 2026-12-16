from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient


@pytest.fixture(autouse=True)
def _reset_scheduler() -> None:
    try:
        import src.scheduled_tasks as scheduler
    except ImportError:
        yield
        return
    scheduler.reset_scheduled_tasks_for_tests()
    yield
    scheduler.reset_scheduled_tasks_for_tests()


def test_enabled_task_requires_explicit_confirmation() -> None:
    from src.main import app

    client = TestClient(app)
    denied = client.post(
        "/api/scheduled-tasks",
        json={
            "title": "review",
            "prompt": "review changes",
            "interval_sec": 60,
            "enabled": True,
            "confirm": False,
        },
    )
    assert denied.status_code == 400

    created = client.post(
        "/api/scheduled-tasks",
        json={
            "title": "review",
            "prompt": "review changes",
            "interval_sec": 60,
            "enabled": True,
            "confirm": True,
        },
    )
    assert created.status_code == 200
    assert created.json()["task"]["enabled"] is True


def test_due_agent_task_runs_headless_and_persists_visible_result(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.headless_agent import HeadlessRunResult
    from src.scheduled_tasks import (
        create_scheduled_task,
        get_scheduled_task,
        list_scheduled_task_events,
        tick_scheduled_tasks,
    )
    import src.scheduled_tasks as scheduler

    workspace = tmp_path / "workspace"
    workspace.mkdir()
    calls: list[dict[str, str]] = []

    def fake_headless(**kwargs):
        calls.append(kwargs)
        return HeadlessRunResult(
            exit_code=0,
            output="scheduled done",
            run_id="headless-1",
            logs=[],
        )

    monkeypatch.setattr("src.headless_agent.run_headless_agent_sync", fake_headless)
    task = create_scheduled_task(
        title="nightly",
        prompt="run checks",
        interval_sec=30,
        enabled=True,
        confirmed=True,
        run_agent_turn=True,
        workspace_path=str(workspace),
    )
    scheduler._tasks[task["id"]]["next_fire_at"] = time.time() - 1

    fired = tick_scheduled_tasks()

    assert len(fired) == 1
    assert calls == [{
        "prompt": "run checks",
        "workspace_path": str(workspace),
        "agent_id": "",
    }]
    updated = get_scheduled_task(task["id"])
    assert updated and updated["last_status"] == "completed"
    assert updated["last_output"] == "scheduled done"
    assert updated["last_run_id"] == "headless-1"
    events = list_scheduled_task_events()
    assert events[-1]["task_id"] == task["id"]
    assert events[-1]["status"] == "completed"


def test_notification_task_fires_without_agent_turn() -> None:
    from src.scheduled_tasks import (
        create_scheduled_task,
        list_scheduled_task_events,
        tick_scheduled_tasks,
    )
    import src.scheduled_tasks as scheduler

    task = create_scheduled_task(
        title="reminder",
        prompt="stand up",
        interval_sec=30,
        enabled=True,
        confirmed=True,
        run_agent_turn=False,
    )
    scheduler._tasks[task["id"]]["next_fire_at"] = time.time() - 1
    tick_scheduled_tasks()

    assert list_scheduled_task_events()[-1]["status"] == "notified"


@pytest.mark.parametrize("change", ["disable", "delete", "re-enable"])
def test_scheduled_completion_preserves_control_during_a_run(monkeypatch, change):
    from src import scheduled_tasks as scheduler
    from src.headless_agent import HeadlessRunResult
    from src.main import app

    entered, release = Event(), Event()

    def run(**_kwargs):
        entered.set()
        assert release.wait(5)
        return HeadlessRunResult(exit_code=7, output="partial answer", run_id="fixture", logs=[],
                                 error={"code": "provider_error", "message": "fixture failed"})

    monkeypatch.setattr("src.headless_agent.run_headless_agent_sync", run)
    with TestClient(app) as client, ThreadPoolExecutor(max_workers=1) as pool:
        task = scheduler.create_scheduled_task(
            title="fixture", prompt="fixture", interval_sec=60, enabled=True,
            confirmed=True, run_agent_turn=True,
        )
        task_id = task["id"]
        url = f"/api/scheduled-tasks/{task_id}"
        scheduler._tasks[task_id]["next_fire_at"] = time.time() - 1
        future = pool.submit(scheduler.tick_scheduled_tasks)
        try:
            assert entered.wait(5)
            if change == "delete":
                client.delete(url).raise_for_status()
            else:
                disabled = client.post(f"{url}/disable")
                disabled.raise_for_status()
                assert disabled.json()["task"]["enabled"] is False
                if change == "re-enable":
                    # Distinguish the new scheduling time from the old execution's claim.
                    monkeypatch.setattr(scheduler, "time", SimpleNamespace(time=lambda: 10_000))
                    enabled = client.post(f"{url}/enable", json={"confirm": True})
                    enabled.raise_for_status()
                    new_next_fire = enabled.json()["task"]["next_fire_at"]
        finally:
            release.set()
        assert len(future.result(timeout=5)) == 1
        current = scheduler.get_scheduled_task(task_id)
        if change == "delete":
            assert current is None
        elif change == "disable":
            assert current["enabled"] is False
            assert current["next_fire_at"] is None
        else:
            assert current["enabled"] is True
            assert current["next_fire_at"] == new_next_fire
        assert scheduler.list_scheduled_task_events()[-1]["run_id"] == "fixture"
        assert scheduler.list_scheduled_task_events()[-1]["status"] == "failed"
        scheduler.reset_scheduled_tasks_for_tests()
        restored = scheduler.get_scheduled_task(task_id)
        assert restored == current


def test_scheduled_tick_neither_repeats_active_task_nor_starts_a_later_disabled_task(monkeypatch):
    from src import scheduled_tasks as scheduler
    from src.headless_agent import HeadlessRunResult

    current_time = [100.0]
    monkeypatch.setattr(scheduler, "time", SimpleNamespace(time=lambda: current_time[0]))
    entered, release = Event(), Event()
    calls = []

    def run(**kwargs):
        calls.append(kwargs["prompt"])
        if len(calls) == 1:
            entered.set()
            assert release.wait(5)
        return HeadlessRunResult(exit_code=0, output="fixture done", run_id="fixture", logs=[])

    monkeypatch.setattr("src.headless_agent.run_headless_agent_sync", run)
    for name in ("first", "second"):
        scheduler.create_scheduled_task(
            title=name, prompt=name, interval_sec=30, enabled=True,
            confirmed=True, run_agent_turn=True,
        )
    try:
        first, second = scheduler.list_scheduled_tasks()
        with ThreadPoolExecutor(max_workers=1) as pool:
            current_time[0] = 131
            future = pool.submit(scheduler.tick_scheduled_tasks)
            try:
                assert entered.wait(5)
                scheduler.set_scheduled_task_enabled(second["id"], enabled=False)
                current_time[0] = 162
                assert scheduler.tick_scheduled_tasks() == []
            finally:
                release.set()
            assert len(future.result(timeout=5)) == 1
    finally:
        release.set()
    assert calls == ["first"]
    assert scheduler.get_scheduled_task(first["id"])["last_status"] == "completed"
    assert scheduler.get_scheduled_task(second["id"])["enabled"] is False


def test_scheduled_claim_survives_service_restart_without_replaying_occurrence(monkeypatch):
    from src import scheduled_tasks as scheduler

    clock = [100.0]
    monkeypatch.setattr(scheduler, "time", SimpleNamespace(time=lambda: clock[0]))
    task = scheduler.create_scheduled_task(
        title="fixture", prompt="fixture", interval_sec=60,
        enabled=True, confirmed=True, run_agent_turn=True,
    )
    finished = scheduler._tasks[task["id"]]
    finished.update(last_status="running", next_fire_at=220.0)
    scheduler._persist()
    clock[0] = 170.0
    scheduler.reset_scheduled_tasks_for_tests()
    restored = scheduler.get_scheduled_task(task["id"])
    assert restored["last_status"] == "interrupted"
    assert restored["next_fire_at"] == 220.0
    assert scheduler.tick_scheduled_tasks() == []


@pytest.mark.parametrize("stored", ['{"tasks": [', '{"tasks": null, "events": []}', '{"tasks": [{"id": "saved"}, null], "events": []}'])
def test_unreadable_schedule_cannot_be_replaced_by_a_new_reminder(stored):
    from src import scheduled_tasks as scheduler
    from src.main import app

    path = scheduler._storage_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(stored)
    client = TestClient(app, raise_server_exceptions=False)
    request = {"title": "new", "prompt": "example", "interval_sec": 60}
    for response in (client.get("/api/scheduled-tasks"), client.post("/api/scheduled-tasks", json=request)):
        assert response.status_code == 409
        assert "计划任务" in response.json()["detail"]
    assert path.read_text() == stored
    # A repaired store must become readable without restarting the service.
    path.write_text('[{"id": "saved", "title": "retained"}]')
    assert [row["id"] for row in client.get("/api/scheduled-tasks").json()["tasks"]] == ["saved"]
    assert client.post("/api/scheduled-tasks", json=request).status_code == 200
