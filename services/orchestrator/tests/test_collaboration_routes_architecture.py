"""Yunbao collaboration capabilities have independent route ownership."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from fastapi import BackgroundTasks

from src.main import app
from src.routes.collaboration import router as collaboration_router
from src.routes.notes import router as notes_router


def _route_paths(router) -> set[str]:
    return {str(route.path) for route in router.routes}


def test_collaboration_and_note_apply_routes_live_outside_main() -> None:
    collaboration_paths = _route_paths(collaboration_router)
    assert "/api/yunbao/chat/inject" in collaboration_paths
    assert "/api/yunbao/chat/steer" in collaboration_paths
    assert "/api/yunbao/chat/queue/cancel" in collaboration_paths
    assert "/api/yunbao/chat/queue/reorder" in collaboration_paths
    assert "/api/yunbao/chat/queue/steer" in collaboration_paths
    assert "/api/yunbao/chat/undo" in collaboration_paths
    assert "/api/yunbao/chat/scratch/stream" in collaboration_paths
    assert "/api/yunbao/chat/scratch" not in collaboration_paths
    assert "/api/yunbao/annotations" in collaboration_paths
    assert "/api/yunbao/annotations/{annotation_id}/status" in collaboration_paths
    assert (
        "/api/yunbao/annotations/by-message/{run_id}/{message_id}"
        not in collaboration_paths
    )
    assert "/api/yunbao/notes/apply" in _route_paths(notes_router)

    source = Path(__file__).parents[1] / "src" / "main.py"
    text = source.read_text(encoding="utf-8")
    assert '@app.post("/api/yunbao/chat/inject")' not in text
    assert '@app.post("/api/yunbao/chat/steer")' not in text
    assert '@app.post("/api/yunbao/chat/queue/cancel")' not in text
    assert '@app.post("/api/yunbao/chat/queue/reorder")' not in text
    assert '@app.post("/api/yunbao/chat/queue/steer")' not in text
    assert '@app.post("/api/yunbao/chat/undo")' not in text
    assert '@app.post("/api/yunbao/chat/scratch")' not in text
    assert 'payload.get("action") == "delete_message"' not in text
    assert "yunbao_delete_message_annotations" not in text
    assert '@app.get("/api/yunbao/annotations")' not in text
    assert '@app.post("/api/yunbao/notes/apply")' not in text


def test_collaboration_routes_are_registered_on_the_live_app() -> None:
    client = TestClient(app)
    response = client.post(
        "/api/yunbao/chat/inject",
        json={"run_id": "inactive-run", "text": "later", "client_message_id": "m1"},
    )
    assert response.status_code == 200
    assert response.json() == {"injected": False}


@pytest.mark.parametrize("path", ["inject", "steer", "queue/steer"])
def test_material_crosses_actual_collaboration_route_without_changing_text(task_note_material, path):
    from src.chat_queue import get_backend_chat_queue
    from src.yunbao_inject import mark_loop_active, drain_injected

    run_id = "material-api"
    body = {"run_id": run_id, "text": "核对", "client_message_id": "m1", "task_note_materials": [task_note_material]}
    if path == "queue/steer":
        get_backend_chat_queue().enqueue(run_id, text="核对", client_message_id="m1", task_note_materials=[task_note_material])
        body = {"run_id": run_id, "client_message_id": "m1"}
    mark_loop_active(run_id, True)
    try:
        response = TestClient(app).post(f"/api/yunbao/chat/{path}", json=body)
        assert response.status_code == 200
        consumed = drain_injected(run_id)
        assert consumed == [{"text": "核对", "client_message_id": "m1", "task_note_materials": [task_note_material],
                             **({"source_prompts": [{"client_message_id": "m1", "text": "核对"}]} if path == "steer" else {})}]
    finally:
        mark_loop_active(run_id, False)


def test_material_steer_conflict_is_actionable_and_keeps_persisted_queue(task_note_material):
    from copy import deepcopy
    from src.chat_queue import get_backend_chat_queue
    queue = get_backend_chat_queue()
    queue.enqueue("conflict", text="old", client_message_id="m1", task_note_materials=[task_note_material])
    changed = deepcopy(task_note_material)
    changed["selection"]["entries"][0]["title"] = "changed"
    response = TestClient(app).post("/api/yunbao/chat/steer", json={"run_id": "conflict", "text": "new", "task_note_materials": [changed]})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "MATERIAL_CONFLICT"
    assert queue.snapshot("conflict")[0].task_note_materials == [task_note_material]


@pytest.mark.parametrize("path", ["inject", "steer"])
def test_invalid_material_is_rejected_before_loop_consumption(path):
    response = TestClient(app).post(f"/api/yunbao/chat/{path}", json={"run_id": "invalid", "text": "hello", "task_note_materials": [{"kind": "made_up"}]})
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_queue_cancel_broadcasts_authoritative_snapshot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.chat_queue import QueuedChatMessage, BackendChatQueue, SteerOutcome
    from src.routes import collaboration

    class Queue:
        def cancel(self, run_id: str, client_message_id: str) -> bool:
            assert (run_id, client_message_id) == ("run-shared", "m1")
            return True

        def snapshot(self, run_id: str):
            assert run_id == "run-shared"
            return [QueuedChatMessage(text="remaining", client_message_id="m2")]

    emitted: list[tuple[dict, str]] = []

    class Forwarder:
        def emit_state_patch(self, patch: dict, status: str) -> None:
            emitted.append((patch, status))

    monkeypatch.setattr(collaboration, "get_backend_chat_queue", lambda: Queue())
    monkeypatch.setattr(
        collaboration,
        "get_forwarder",
        lambda _run_id: Forwarder(),
        raising=False,
    )
    monkeypatch.setattr(
        collaboration,
        "get_or_create_run",
        lambda _run_id: {"status": "running"},
        raising=False,
    )

    result = await collaboration.yunbao_chat_queue_cancel(
        collaboration.ChatQueueCancelRequest(
            run_id="run-shared",
            client_message_id="m1",
        )
    )

    assert result == {"cancelled": True}
    assert emitted == [
        (
            {
                "pending_chat_queue": [
                    {
                        "text": "remaining",
                        "client_message_id": "m2",
                        "agent_id": None,
                        "model_id": None,
                        "scenario": None,
                        "continue_from": None,
                        "handoff_summary": None,
                        "goal_objective": None,
                        "task_note_materials": [],
                    }
                ]
            },
            "running",
        )
    ]


@pytest.mark.asyncio
async def test_queue_reorder_broadcasts_the_stable_id_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.chat_queue import QueuedChatMessage, BackendChatQueue, SteerOutcome
    from src.routes import collaboration

    class Queue:
        def reorder(self, run_id: str, client_message_ids: list[str]) -> bool:
            assert run_id == "run-shared"
            assert client_message_ids == ["m2", "m1"]
            return True

        def snapshot(self, run_id: str):
            assert run_id == "run-shared"
            return [
                QueuedChatMessage(text="second", client_message_id="m2"),
                QueuedChatMessage(text="first", client_message_id="m1"),
            ]

    emitted: list[tuple[dict, str]] = []

    class Forwarder:
        def emit_state_patch(self, patch: dict, status: str) -> None:
            emitted.append((patch, status))

    monkeypatch.setattr(collaboration, "get_backend_chat_queue", lambda: Queue())
    monkeypatch.setattr(collaboration, "get_forwarder", lambda _run_id: Forwarder())
    monkeypatch.setattr(
        collaboration,
        "get_or_create_run",
        lambda _run_id: {"status": "running"},
    )

    result = await collaboration.yunbao_chat_queue_reorder(
        collaboration.ChatQueueReorderRequest(
            run_id="run-shared",
            client_message_ids=["m2", "m1"],
        )
    )

    assert result == {"reordered": True}
    assert [
        item["client_message_id"] for item in emitted[0][0]["pending_chat_queue"]
    ] == ["m2", "m1"]
    assert emitted[0][1] == "running"


@pytest.mark.asyncio
async def test_queue_steer_keeps_item_after_acceptance_until_consumption(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.chat_queue import get_backend_chat_queue
    from src.routes import collaboration
    from src import yunbao_inject

    queue = get_backend_chat_queue()
    queue.enqueue("run-shared", text="first", client_message_id="m1")
    queue.enqueue("run-shared", text="second", client_message_id="m2")
    injected: list[tuple[str, str, str | None]] = []
    emitted: list[tuple[dict, str]] = []

    class Forwarder:
        def emit_state_patch(self, patch: dict, status: str) -> None:
            emitted.append((patch, status))

    def accept_injected(
        run_id: str,
        text: str,
        *,
        client_message_id: str | None = None,
        task_note_materials=None,
    ) -> bool:
        injected.append((run_id, text, client_message_id))
        return True

    monkeypatch.setattr(collaboration, "get_forwarder", lambda _run_id: Forwarder())
    collaboration.get_or_create_run("run-shared")["status"] = "running"
    monkeypatch.setattr(yunbao_inject, "push_injected", accept_injected)

    result = await collaboration.yunbao_chat_queue_steer(
        collaboration.ChatQueueSteerRequest(
            run_id="run-shared",
            client_message_id="m1",
        ), BackgroundTasks(),
    )

    assert result["injected"] is True
    assert result["status"] == "accepted"
    assert result["run_id"] == "run-shared"
    assert injected == [("run-shared", "first", "m1")]
    assert [
        item["client_message_id"] for item in emitted[0][0]["pending_chat_queue"]
    ] == ["m1", "m2"]


@pytest.mark.asyncio
async def test_queue_steer_preserves_the_queue_when_no_loop_accepts_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.chat_queue import QueuedChatMessage, BackendChatQueue, SteerOutcome
    from src.routes import collaboration
    from src import yunbao_inject

    class Queue(BackendChatQueue):
        def __init__(self):
            super().__init__(load_state=lambda _: {}, store_state=lambda *_: None)

        def snapshot(self, _run_id: str):
            return [QueuedChatMessage(text="first", client_message_id="m1")]

        def cancel(self, _run_id: str, _client_message_id: str) -> bool:
            raise AssertionError("an unaccepted queue item must not be removed")

    monkeypatch.setattr(collaboration, "get_backend_chat_queue", lambda: Queue())
    monkeypatch.setattr(yunbao_inject, "push_injected", lambda *_args, **_kwargs: False)

    result = await collaboration.yunbao_chat_queue_steer(
        collaboration.ChatQueueSteerRequest(
            run_id="run-shared",
            client_message_id="m1",
        ), BackgroundTasks(),
    )

    assert result["injected"] is False
    assert result["status"] == "queued"
    assert "reason" not in result


@pytest.mark.asyncio
async def test_composer_steer_merges_the_queue_and_broadcasts_one_snapshot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.chat_queue import get_backend_chat_queue
    from src.routes import collaboration
    from src import yunbao_inject

    queue = get_backend_chat_queue()
    queue.enqueue("run-shared", text="first", client_message_id="m1")
    queue.enqueue("run-shared", text="second", client_message_id="m2")

    emitted: list[tuple[dict, str]] = []
    injected: list[tuple[str, str, str | None]] = []

    class Forwarder:
        def emit_state_patch(self, patch: dict, status: str) -> None:
            emitted.append((patch, status))

    def accept_injected(
        run_id: str,
        text: str,
        *,
        client_message_id: str | None = None,
        task_note_materials=None,
    ) -> bool:
        injected.append((run_id, text, client_message_id))
        return True

    monkeypatch.setattr(collaboration, "get_forwarder", lambda _run_id: Forwarder())
    collaboration.get_or_create_run("run-shared")["status"] = "running"
    monkeypatch.setattr(yunbao_inject, "push_injected", accept_injected)

    result = await collaboration.yunbao_chat_steer(
        collaboration.ChatSteerRequest(
            run_id="run-shared",
            text="live",
            client_message_id="m-live",
        ), BackgroundTasks(),
    )

    assert result["injected"] is True
    assert result["status"] == "accepted"
    assert result["run_id"] == "run-shared"
    assert injected == [("run-shared", "first\n\nsecond\n\nlive", "m-live")]
    assert emitted == [({"pending_chat_queue": result["pending_chat_queue"]}, "running")]
    assert [item["client_message_id"] for item in result["pending_chat_queue"]] == ["m-live"]
