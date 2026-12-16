"""Global plain-chat pool queue drain (cross-session)."""

from __future__ import annotations

import json
import time
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient

from src.main import app
from src.plain_chat_pool_queue import pool_queue_depth, reset_for_tests
from src.shell_session import get_shell_session_manager


def test_unreadable_blocker_does_not_break_another_runs_queue(monkeypatch, caplog):
    from collections import deque
    from src import plain_chat_pool_queue
    from src.plain_chat_pool_queue import PoolQueuedTurn, enqueue_turn, pool_queue_state_patch
    from src.run_state_store import _state_path
    path = _state_path("bad-blocker")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{broken")
    manager = MagicMock()
    manager.busy_shell_run_ids.return_value = ["bad-blocker"]
    monkeypatch.setattr("src.shell_session.get_shell_session_manager", lambda: manager)
    monkeypatch.setattr(plain_chat_pool_queue, "_queue", deque())
    monkeypatch.setattr("src.run_history.list_runs", lambda: [{"run_id": "bad-blocker", "title": "Original"}])
    enqueue_turn(PoolQueuedTurn("healthy-waiter", "user-1"))
    patch = pool_queue_state_patch("healthy-waiter")
    assert patch["shell_pool_queue_position"] == 1
    assert patch["shell_pool_queue_depth"] == 1
    assert patch["shell_pool_blockers"] == [{"run_id": "bad-blocker", "title": "Original", "agent_name": ""}]
    assert "bad-blocker" in caplog.text
    assert path.read_text() == "{broken"


def test_pool_resume_keeps_accepted_expert_snapshot(monkeypatch):
    import asyncio
    from src import main
    from src.plain_chat_pool_queue import PoolQueuedTurn

    captured = []

    async def handle(*args, **kwargs):
        captured.append(kwargs)

    monkeypatch.setattr(main, "_handle_plain_chat", handle)
    role = {"id": "a", "markdownDoc": "ACCEPTED"}
    from src.chat_runner import ChatTurnRequest
    main._get_chat_runner().retain_pool_request(ChatTurnRequest(
        run_id="pool-expert", text="work", client_message_id="u1", expert_snapshot=role))
    item = PoolQueuedTurn("pool-expert", "u1")
    asyncio.run(main._resume_pool_queued_turn(item, None))
    assert captured[0]["accepted_request"].expert_snapshot == role
    assert captured[0]["resume_after_pool_queue"] is True


@pytest.mark.asyncio
async def test_pool_resume_keeps_accepted_skill_invocations(monkeypatch):
    from src.main import _resume_pool_queued_turn
    from src.plain_chat_pool_queue import PoolQueuedTurn

    handler = AsyncMock()
    monkeypatch.setattr("src.main._handle_plain_chat", handler)
    from src.main import _get_chat_runner
    from src.chat_runner import ChatTurnRequest
    _get_chat_runner().retain_pool_request(ChatTurnRequest(
        run_id="skill-pool", text="核对", client_message_id="u1", skill_invocations=("accepted/evidence",)))
    await _resume_pool_queued_turn(PoolQueuedTurn("skill-pool", "u1"), None)
    assert handler.call_args.kwargs["accepted_request"].skill_invocations == ("accepted/evidence",)
    assert handler.call_args.kwargs["resume_after_pool_queue"] is True

client = TestClient(app)

AGENT_ID = "agent-e2e-hybrid"


@pytest.mark.asyncio
async def test_pool_resume_keeps_frozen_material_on_original_request(task_note_material, monkeypatch):
    from src.main import _resume_pool_queued_turn
    from src.plain_chat_pool_queue import PoolQueuedTurn
    handler = AsyncMock()
    monkeypatch.setattr("src.main._handle_plain_chat", handler)
    from src.main import _get_chat_runner
    from src.chat_runner import ChatTurnRequest
    _get_chat_runner().retain_pool_request(ChatTurnRequest(
        run_id="material-pool", text="核对", client_message_id="u1", task_note_materials=[task_note_material]))
    await _resume_pool_queued_turn(PoolQueuedTurn("material-pool", "u1"), None)
    assert handler.call_args.kwargs["accepted_request"].task_note_materials == [task_note_material]
    assert handler.call_args.kwargs["resume_after_pool_queue"] is True


def test_stale_socket_disconnect_does_not_unregister_replacement() -> None:
    from src.plain_chat_pool_queue import (
        get_plain_chat_ws,
        register_plain_chat_ws,
        unregister_plain_chat_ws,
    )

    reset_for_tests()
    old_socket = object()
    replacement_socket = object()
    register_plain_chat_ws("run-reconnect", old_socket)
    register_plain_chat_ws("run-reconnect", replacement_socket)

    unregister_plain_chat_ws("run-reconnect", old_socket)

    assert get_plain_chat_ws("run-reconnect") is replacement_socket
    unregister_plain_chat_ws("run-reconnect", replacement_socket)
    assert get_plain_chat_ws("run-reconnect") is None


@pytest.mark.asyncio
async def test_pool_queue_transition_does_not_restore_a_stale_socket(
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.main import _apply_pool_full_queue
    from src.plain_chat_pool_queue import (
        get_plain_chat_ws,
        register_plain_chat_ws,
    )
    from src.state import initial_state

    reset_for_tests()
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    monkeypatch.setenv("CLUTCH_RUNTIME_MODE", "hybrid")
    monkeypatch.setattr(
        "src.plain_chat_pool_queue.schedule_pool_drain",
        AsyncMock(),
    )
    stale_socket = MagicMock()
    stale_socket.send_text = AsyncMock()
    reopened_socket = MagicMock()
    register_plain_chat_ws("run-pool-reopened", reopened_socket)

    from src.chat_runner import ChatTurnRequest
    await _apply_pool_full_queue(
        stale_socket,
        "run-pool-reopened",
        initial_state("run-pool-reopened"),
        request=ChatTurnRequest(run_id="run-pool-reopened", text="queued", agent_id="agent", client_message_id="m1"),
    )

    assert get_plain_chat_ws("run-pool-reopened") is reopened_socket
    payloads = [json.loads(call.args[0]) for call in stale_socket.send_text.await_args_list]
    assert [payload["event"] for payload in payloads] == ["state_patch", "log"]
    reset_for_tests()


@pytest.fixture
def pool_queue_env(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    reset_for_tests()
    monkeypatch.setenv("CLUTCH_RUNTIME_MODE", "hybrid")
    monkeypatch.setenv("CLUTCH_E2E_FAKE_HYBRID", "1")
    monkeypatch.setenv("CLUTCH_E2E_FAKE_SHELL", "1")
    monkeypatch.setenv("CLUTCH_E2E_FAKE_HYBRID_DELAY", "0.35")
    monkeypatch.setenv("CLUTCH_SHELL_MAX_SESSIONS", "1")
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path / "sessions"))
    (tmp_path / "agents").mkdir()
    (tmp_path / "storage").mkdir()
    (tmp_path / "sessions").mkdir()

    from src.agent_storage import save_agents

    save_agents(
        [
            {
                "id": AGENT_ID,
                "name": "Claude E2E Hybrid",
                "agentType": "claude-cli",
                "aiEngine": "Claude Code (Local CLI)",
                "markdownDoc": "# E2E\n",
            }
        ]
    )
    monkeypatch.setattr("src.engine_router.tool_available_for_routing", lambda _tool: True)
    workspace = {"id": "ws-e2e", "name": "e2e", "workspace_path": str(tmp_path / "workspace")}
    (tmp_path / "workspace").mkdir()
    monkeypatch.setattr("src.workspace.get_workspace", lambda: workspace)
    monkeypatch.setattr("src.engine_router.get_workspace", lambda: workspace)
    monkeypatch.setattr("src.main._touch_session", lambda *_args, **_kwargs: None)
    yield
    manager = get_shell_session_manager()
    manager.release("run_pool_a")
    manager.release("run_pool_b")
    reset_for_tests()


def _run_state(run_id: str) -> dict[str, object]:
    response = client.get(f"/api/runs/{run_id}/state")
    assert response.status_code == 200
    return response.json()["state"]


def _wait_until(run_id: str, predicate, *, timeout_s: float = 20.0) -> dict[str, object]:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        state = _run_state(run_id)
        if predicate(state):
            return state
        time.sleep(0.05)
    raise TimeoutError(f"run {run_id} condition not met within {timeout_s}s")


@pytest.mark.real_route_engine
def test_pool_full_queues_second_session_then_drains(pool_queue_env: None, tmp_path) -> None:
    workspace_path = str(tmp_path / "workspace")
    manager = get_shell_session_manager()
    manager.get_or_create("run_pool_a", workspace_path=workspace_path)

    # Slot notifications run on the loop registered by this server's lifespan.
    # HTTP reads and the WebSocket must share that same live server.
    with client, client.websocket_connect("/ws/runs/run_pool_b") as ws:
        ws.receive_json()
        ws.send_json({"text": "queued-turn", "agent_id": AGENT_ID})

        queued_state = _wait_until(
            "run_pool_b",
            lambda state: state.get("shell_session_status") == "queued_pool"
            or any(
                "queued waiting for shell pool" in str(line)
                for line in (state.get("terminal_logs") or [])
            ),
            timeout_s=15.0,
        )
        manager.mark_idle("run_pool_a")
        idle_state = _wait_until(
            "run_pool_b",
            lambda state: state.get("status") == "idle",
            timeout_s=20.0,
        )

    log_blob = "\n".join(str(line) for line in queued_state.get("terminal_logs") or [])
    assert "queued waiting for shell pool" in log_blob or queued_state.get("shell_session_status") == "queued_pool"
    assert "rejected (pool_full)" not in log_blob
    messages = idle_state.get("messages") or []
    reply_blob = " ".join(
        str(message.get("text", ""))
        for message in messages
        if message.get("agent") not in {None, "User", "Supervisor"}
    )
    assert "queued-turn" in reply_blob
    assert pool_queue_depth() == 0
