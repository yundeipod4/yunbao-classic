from __future__ import annotations

import ast
import json
from pathlib import Path

import pytest


class _RecordingSocket:
    def __init__(self) -> None:
        self.payloads: list[dict[str, object]] = []

    async def send_text(self, text: str) -> None:
        self.payloads.append(json.loads(text))


def test_http_and_reconnect_use_the_same_complete_message_window(monkeypatch):
    from fastapi.testclient import TestClient
    from src import chat_ws_events, main
    from src.state import initial_state

    monkeypatch.setattr(chat_ws_events, "CHAT_PAGE_BYTES", 600)
    monkeypatch.setattr("src.session_paths.require_clutch_session", lambda _: None)
    run_id = "window"
    messages = [
        {"id": str(i), "agent": "User" if i % 2 == 0 else "Assistant", "text": "示例" * 30}
        for i in range(6)
    ]
    # The newest exchange deliberately exceeds a normal page.
    messages[-1]["text"] *= 10
    main._commit_run_state(run_id, {**initial_state(run_id), "status": "passed", "messages": messages})
    client = TestClient(main.app)
    path = f"/api/runs/{run_id}"
    initial = client.get(path + "/state?message_page=1").json()["state"]
    assert [m["id"] for m in initial["messages"]] == ["4", "5"]
    assert initial["messages"][-1]["text"] == messages[-1]["text"]
    assert initial["message_page"] == {"start": 4}
    with client.websocket_connect(f"/ws/runs/{run_id}?message_page=1") as socket:
        live = socket.receive_json()["data"]["patch"]
        assert live["messages"] == initial["messages"] and live["message_page"] == initial["message_page"]
        assert "state" not in socket.receive_json()["data"]
    with client.websocket_connect(f"/ws/runs/{run_id}?message_page=1&message_from=2") as socket:
        reopened = socket.receive_json()["data"]["patch"]
        assert [m["id"] for m in reopened["messages"]] == ["2", "3", "4", "5"]
        assert reopened["message_page"]["start"] == 2
    earlier = client.get(path + "/messages?before=4").json()
    assert [m["id"] for m in earlier["messages"]] == ["2", "3"]
    assert earlier["message_page"] == {"start": 2}
    oldest = client.get(path + "/messages?before=2").json()
    assert [m["id"] for m in oldest["messages"]] == ["0", "1"]
    assert oldest["message_page"] is None
    assert client.get(path + "/messages?before=removed").status_code == 409
    assert client.get(path + "/state").json()["state"]["messages"] == messages


@pytest.mark.asyncio
async def test_reconnect_attention_is_metadata_not_an_extra_event_or_run_state() -> None:
    from src.chat_ws_events import send_state_patch

    websocket = _RecordingSocket()
    patch = {"status": "idle", "messages": []}
    for attention in ({"document_id": "doc", "request_id": "check", "finding_ids": ["f1"]}, None):
        await send_state_patch(websocket, "run_1", patch, task_notes={"attention": attention})
        assert websocket.payloads[-1]["data"]["task_notes"] == {"attention": attention}
        assert websocket.payloads[-1]["data"]["patch"] == patch
    assert len(websocket.payloads) == 2
    assert all(payload["event"] == "state_patch" for payload in websocket.payloads)
    assert "task_notes" not in patch


@pytest.mark.asyncio
async def test_chat_ws_events_emit_canonical_state_lifecycle() -> None:
    from src.chat_ws_events import notify_run_state

    websocket = _RecordingSocket()
    state = {"status": "passed", "messages": []}

    await notify_run_state(websocket, "run_1", state, {"status": "passed"})

    assert [payload["event"] for payload in websocket.payloads] == [
        "state_patch",
        "run_completed",
    ]
    assert websocket.payloads[0]["data"]["patch"] == {"status": "passed"}
    assert "transcript" not in websocket.payloads[0]["data"]
    assert websocket.payloads[1]["data"]["state"] == state


@pytest.mark.asyncio
async def test_chat_ws_events_emit_canonical_error_notice() -> None:
    from src.chat_ws_events import send_error_event

    websocket = _RecordingSocket()

    await send_error_event(
        websocket,
        "run_1",
        code="session_frozen",
        message="会话已冻结，请恢复后再继续。",
    )

    assert websocket.payloads == [
        {
            "event": "error",
            "data": {
                "run_id": "run_1",
                "code": "session_frozen",
                "message": "会话已冻结，请恢复后再继续。",
                "timestamp": websocket.payloads[0]["data"]["timestamp"],
            },
        }
    ]


@pytest.mark.asyncio
async def test_wire_compatibility_aliases_are_generated_without_mutating_state() -> None:
    from src.chat_ws_events import send_message_event, send_state_patch

    websocket = _RecordingSocket()
    message = {
        "id": "message-plan",
        "text": "",
        "contentBlocks": [
            {
                "id": "receipt-plan",
                "seq": 0,
                "kind": "interaction-receipt",
                "lifecycle": "awaiting",
                "payload": {
                    "title": "Plan",
                    "steps": ["One"],
                    "status": "pending",
                },
            }
        ],
    }

    await send_state_patch(websocket, "run_1", {"messages": [message]})
    await send_message_event(websocket, "run_1", message, "node_1")

    state_wire = websocket.payloads[0]["data"]["patch"]["messages"][0]
    message_wire = websocket.payloads[1]["data"]["message"]
    assert state_wire["planCard"]["status"] == "pending"
    assert message_wire["planCard"]["status"] == "pending"
    assert "planCard" not in message


@pytest.mark.asyncio
async def test_file_changed_event_does_not_fabricate_diff_evidence() -> None:
    from src.chat_ws_events import send_file_changed

    websocket = _RecordingSocket()

    await send_file_changed(
        websocket,
        "run_1",
        node_id="node_edit",
        path="src/app.ts",
    )

    assert len(websocket.payloads) == 1
    payload = websocket.payloads[0]
    assert payload["event"] == "file_changed"
    assert payload["data"]["path"] == "src/app.ts"
    assert "diff_lines" not in payload["data"]


def test_main_imports_websocket_events_instead_of_defining_them() -> None:
    source = Path(__file__).parents[1] / "src" / "main.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    imported_modules = {
        node.module
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom) and node.module
    }
    locally_defined = {
        node.name
        for node in tree.body
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
    }

    assert "src.chat_ws_events" in imported_modules
    assert not locally_defined.intersection(
        {
            "_serialize_clutch_state",
            "_send_state_patch",
            "_send_run_completed",
            "_notify_run_state",
            "_send_message_event",
            "_send_transcript_reset",
            "_send_hybrid_execution_event",
            "_send_human_required",
            "_send_pty_output",
            "_send_pty_session_status",
            "_send_file_changed",
            "_send_validation_result",
            "_send_log_event",
            "_send_error_event",
        }
    )


def test_assistant_stream_uses_runner_owned_state_patch_not_a_second_transport() -> None:
    source_root = Path(__file__).parents[1] / "src"
    runner_source = (source_root / "chat_runner.py").read_text(encoding="utf-8")
    main_source = (source_root / "main.py").read_text(encoding="utf-8")
    runner_tree = ast.parse(runner_source)
    classes = {
        node.name: node
        for node in runner_tree.body
        if isinstance(node, ast.ClassDef)
    }
    lifecycle_methods = {
        node.name
        for node in classes["RunnerLifecycleEvents"].body
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
    }
    transport_methods = {
        node.name
        for node in classes["ChatTransport"].body
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
    }

    assert {"assistant_delta", "seal_assistant_block", "reset_assistant_draft"} <= lifecycle_methods
    assert "assistant_stream" not in transport_methods
    assert '"assistant_stream"' not in main_source
    assert '"assistant_stream"' in runner_source
    assert '"turn_id": self._turn_id' in runner_source
    assert "reset_state_patch_for_state" in runner_source


def test_committed_state_barrier_precedes_same_transition_notifications() -> None:
    source = Path(__file__).parents[1] / "src" / "main.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    notifications = {
        "_send_error_event",
        "_send_human_required",
        "_send_log_event",
        "_send_message_event",
        "_send_validation_result",
    }
    violations: list[str] = []

    def awaited_name(statement: ast.stmt) -> str | None:
        if not isinstance(statement, ast.Expr) or not isinstance(statement.value, ast.Await):
            return None
        call = statement.value.value
        if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Name):
            return None
        return call.func.id

    def inspect_blocks(owner: str, node: ast.AST) -> None:
        for field in ("body", "orelse", "finalbody"):
            statements = getattr(node, field, None)
            if not isinstance(statements, list):
                continue
            direct = [
                (statement.lineno, name)
                for statement in statements
                if (name := awaited_name(statement)) is not None
            ]
            state_lines = [line for line, name in direct if name == "_notify_run_state"]
            evidence_lines = [line for line, name in direct if name in notifications]
            if state_lines and evidence_lines and min(evidence_lines) < min(state_lines):
                violations.append(
                    f"{owner}:{min(evidence_lines)} notification precedes "
                    f"state barrier at {min(state_lines)}"
                )
            for statement in statements:
                if isinstance(statement, ast.FunctionDef | ast.AsyncFunctionDef):
                    continue
                inspect_blocks(owner, statement)
        for handler in getattr(node, "handlers", []):
            inspect_blocks(owner, handler)

    for function in (
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
    ):
        inspect_blocks(function.name, function)

    assert violations == []


def test_flow_refine_routes_provider_events_through_runner_lifecycle() -> None:
    source = Path(__file__).parents[1] / "src" / "main.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    handler = next(
        node
        for node in tree.body
        if isinstance(node, ast.AsyncFunctionDef)
        and node.name == "_handle_flow_refine_message"
    )
    reply_call = next(
        node
        for node in ast.walk(handler)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "_llm_chat_reply"
    )

    keywords = {keyword.arg for keyword in reply_call.keywords}
    assert "emit_lifecycle" in keywords


def test_flow_refine_routes_runtime_failures_through_one_notice_owner() -> None:
    source = Path(__file__).parents[1] / "src" / "main.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    handlers = {
        node.name: node
        for node in tree.body
        if isinstance(node, ast.AsyncFunctionDef)
        and node.name
        in {"_handle_flow_refine_message", "_handle_flow_refine_mcp_decision"}
    }

    assert set(handlers) == {
        "_handle_flow_refine_message",
        "_handle_flow_refine_mcp_decision",
    }
    for handler in handlers.values():
        called_names = {
            node.func.id
            for node in ast.walk(handler)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
        }
        caught_names = {
            node.type.id
            for node in ast.walk(handler)
            if isinstance(node, ast.ExceptHandler)
            and isinstance(node.type, ast.Name)
        }
        assert "ChatReplyRuntimeError" in caught_names
        assert "_apply_flow_refine_runtime_failure" in called_names


def test_flow_refine_uses_runner_owned_approval_card() -> None:
    source = Path(__file__).parents[1] / "src" / "main.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    handler = next(
        node
        for node in tree.body
        if isinstance(node, ast.AsyncFunctionDef)
        and node.name == "_handle_flow_refine_message"
    )
    pause_owner = next(
        node
        for node in tree.body
        if isinstance(node, ast.AsyncFunctionDef)
        and node.name == "_pause_flow_refine_approval"
    )
    called_names = {
        node.func.id
        for node in ast.walk(pause_owner)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
    }
    string_keys = {
        node.value
        for node in ast.walk(pause_owner)
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
    }
    handler_calls = {
        node.func.id
        for node in ast.walk(handler)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
    }

    assert "_approval_pause_message" in called_names
    assert "approval_required" in string_keys
    assert "_supervisor_gate_messages" not in called_names
    assert "_pause_flow_refine_approval" in handler_calls


def test_flow_refine_control_paths_do_not_fabricate_supervisor_chat() -> None:
    source = Path(__file__).parents[1] / "src" / "main.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    controlled = {
        "_commit_flow_refine_and_continue",
        "_handle_flow_refine_mcp_decision",
        "_handle_flow_refine_message",
    }

    for handler in (
        node
        for node in tree.body
        if isinstance(node, ast.AsyncFunctionDef) and node.name in controlled
    ):
        supervisor_calls = [
            node
            for node in ast.walk(handler)
            if isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "_chat_message"
            and node.args
            and isinstance(node.args[0], ast.Constant)
            and node.args[0].value == "Supervisor"
        ]
        assert supervisor_calls == [], handler.name


def test_flow_refine_pending_approval_has_a_dedicated_resume_route() -> None:
    source = Path(__file__).parents[1] / "src" / "main.py"
    text = source.read_text(encoding="utf-8")

    assert 'pending.source == "flow_refine"' in text
    assert "_handle_flow_refine_mcp_decision" in text


def test_reconnect_refreshes_opened_history_and_keeps_execution_ordinals(monkeypatch):
    from src import chat_ws_events

    monkeypatch.setattr(chat_ws_events, "CHAT_PAGE_BYTES", 1)
    messages = [
        {"id": f"m{i}", "agent": "User" if i % 2 == 0 else "Assistant", "text": str(i),
         **({"turnId": f"m{i-1}"} if i % 2 else {})}
        for i in range(30)
    ]
    # A steer and its response segment are still part of the fifteenth execution.
    messages.extend([
        {"id": "steer", "agent": "User", "text": "supplement", "metadata": {"steer": {"turnId": "m28"}}},
        {"id": "segment", "agent": "Assistant", "turnId": "steer", "executionTurnId": "m28", "text": "reply"},
    ])
    latest = chat_ws_events.read_chat_message_page(messages)
    assert [m["id"] for m in latest["messages"]] == ["m28", "m29", "steer", "segment"]
    assert latest["message_page"] == {"start": 28, "executions": {"count": 15, "ordinals": {"m28": 15}}}
    # Offline equal-size edit and undo both fall inside a previously opened page.
    messages[22] = {**messages[22], "text": "updated offline"}
    messages.pop(25)
    refreshed = chat_ws_events.read_chat_message_page(messages, from_id="m22")
    assert refreshed["messages"][0]["text"] == "updated offline"
    assert [m["id"] for m in refreshed["messages"]] == [m["id"] for m in messages[22:]]
    # Removing the old anchor cannot resurrect its page.
    shortened = chat_ws_events.read_chat_message_page(messages[-4:], from_id="m22")
    assert shortened["messages"] == messages[-4:] and shortened["message_page"] is None
