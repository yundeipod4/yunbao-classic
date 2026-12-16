"""Canonical WebSocket event envelopes for Chat and Notes conversations.

This module is a presentation transport boundary only. It serializes events
from the canonical ``ClutchState`` but never mutates run state, owns a queue, or
decides which socket is current after a reconnect.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from fastapi import WebSocket
from src.chat_message_blocks import serialize_message_compatibility_aliases
from src.state import ClutchState
from src.terminal_logs import stamp_log_line

CHAT_PAGE_BYTES = 1024 * 1024


def read_chat_message_page(
    messages: list[dict[str, Any]], *, before: str | None = None, from_id: str | None = None,
) -> dict[str, Any]:
    """Page backward on the saved message ID, retaining complete exchanges."""
    end = len(messages) if before is None else next(
        (index for index, message in enumerate(messages) if message.get("id") == before), -1,
    )
    if end < 0:
        raise ValueError("History cursor is no longer present")
    # Re-read the window the client actually opened, including offline edits.
    # If its anchor disappeared, the latest canonical page replaces that window.
    anchor = next((i for i, msg in enumerate(messages) if msg.get("id") == from_id), end) if from_id else end
    start = end
    size = 0
    items = []
    while start:
        # Walk one exchange at a time. A single long exchange must stay readable.
        boundary = start - 1
        while boundary and (messages[boundary].get("agent") != "User"
                            or (messages[boundary].get("metadata") or {}).get("steer")):
            boundary -= 1
        exchange = [serialize_message_compatibility_aliases(message) for message in messages[boundary:start]]
        encoded = len(json.dumps(exchange, ensure_ascii=False).encode("utf-8"))
        if items and start <= anchor and size + encoded > CHAT_PAGE_BYTES:
            break
        items.append(exchange)
        start = boundary
        size += encoded
    page = None
    if start:
        page = {"start": start}
        # A steer can split one execution into several presentation segments.
        # Assign an ordinal only to a recorded execution, never to a message offset.
        ordinals: dict[str, int] = {}
        visible: dict[str, int] = {}
        for index, message in enumerate(messages[:end]):
            execution = message.get("executionTurnId") or message.get("turnId")
            if not execution or (message.get("agent") in {"User", "System"}
                                 and "executionSteps" not in message and not message.get("modelRequests")):
                continue
            ordinal = ordinals.setdefault(execution, len(ordinals) + 1)
            if index >= start:
                visible[execution] = ordinal
        if ordinals:
            page["executions"] = {"ordinals": visible, "count": len(ordinals)}
    return {
        "messages": [message for exchange in reversed(items) for message in exchange],
        "message_page": page,
    }


def uses_chat_message_pages(websocket: WebSocket) -> bool:
    params = getattr(websocket, "query_params", None)
    return params is not None and params.get("message_page") == "1"


def _iso_timestamp() -> str:
    return datetime.now(UTC).isoformat()


def is_terminal_status(status: str) -> bool:
    return status in {"passed", "failed"}


def _serialize_message_lists(payload: dict[str, Any]) -> dict[str, Any]:
    from src.tool_result import tool_step_for_transport

    serialized = dict(payload)
    if isinstance(payload.get("pending_tool_steps"), list):
        serialized["pending_tool_steps"] = [tool_step_for_transport(step) for step in payload["pending_tool_steps"]]
    for key in ("messages", "new_messages"):
        values = payload.get(key)
        if not isinstance(values, list):
            continue
        serialized[key] = [
            serialize_message_compatibility_aliases(item)
            if isinstance(item, dict)
            else item
            for item in values
        ]
    return serialized


def serialize_clutch_state(state: ClutchState, *, page_messages: bool = False, from_id: str | None = None) -> dict[str, Any]:
    """Serialize canonical state without putting compatibility aliases in storage."""

    patch = dict(state)
    if page_messages:
        messages = patch.pop("messages")
        return {**_serialize_message_lists(patch), **read_chat_message_page(messages, from_id=from_id)}
    return _serialize_message_lists(patch)


async def send_state_patch(
    websocket: WebSocket,
    run_id: str,
    patch: dict[str, Any],
    *,
    snapshot: bool = False,
    task_notes: dict[str, Any] | None = None,
) -> None:
    data: dict[str, Any] = {
        "run_id": run_id,
        "timestamp": _iso_timestamp(),
        "patch": (serialize_clutch_state(patch, page_messages=True, from_id=websocket.query_params.get("message_from"))
                  if snapshot and uses_chat_message_pages(websocket) else _serialize_message_lists(patch)),
    }
    if snapshot:
        data["snapshot"] = True
    if task_notes is not None:
        data["task_notes"] = task_notes
    await websocket.send_text(
        json.dumps(
            {
                "event": "state_patch",
                "data": data,
            },
            ensure_ascii=False,
        )
    )


async def send_run_completed(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
) -> None:
    await websocket.send_text(
        json.dumps(
            {
                "event": "run_completed",
                "data": {
                    "run_id": run_id,
                    "timestamp": _iso_timestamp(),
                    "status": state["status"],
                    **({} if uses_chat_message_pages(websocket) else {"state": serialize_clutch_state(state)}),
                },
            }
        )
    )


async def send_error_event(
    websocket: WebSocket,
    run_id: str,
    *,
    code: str,
    message: str,
    request_id: str | None = None,
) -> None:
    await websocket.send_text(
        json.dumps(
            {
                "event": "error",
                "data": {
                    "run_id": run_id,
                    "code": code,
                    "message": message,
                    "timestamp": _iso_timestamp(),
                    **({"request_id": request_id} if request_id else {}),
                },
            },
            ensure_ascii=False,
        )
    )


async def notify_run_state(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    patch: dict[str, Any],
) -> None:
    await send_state_patch(websocket, run_id, patch)
    if is_terminal_status(state["status"]):
        await send_run_completed(websocket, run_id, state)


async def send_message_event(
    websocket: WebSocket,
    run_id: str,
    message: dict[str, Any],
    node_id: str,
) -> None:
    await websocket.send_text(
        json.dumps(
            {
                "event": "message",
                "data": {
                    "run_id": run_id,
                    "node_id": node_id,
                    "source": "orchestrator",
                    "timestamp": _iso_timestamp(),
                    "message": serialize_message_compatibility_aliases(message),
                },
            }
        )
    )


async def send_hybrid_execution_event(
    websocket: WebSocket,
    run_id: str,
    *,
    message_id: str,
    raw_output: str | None,
    output_events: list[dict[str, Any]] | None,
) -> None:
    await websocket.send_text(
        json.dumps(
            {
                "event": "hybrid_execution",
                "data": {
                    "run_id": run_id,
                    "node_id": "",
                    "source": "orchestrator",
                    "timestamp": _iso_timestamp(),
                    "messageId": message_id,
                    "rawOutput": raw_output,
                    "outputEvents": output_events or [],
                },
            }
        )
    )


async def send_human_required(
    websocket: WebSocket,
    run_id: str,
    *,
    node_id: str,
    prompt: str,
) -> None:
    await websocket.send_text(
        json.dumps(
            {
                "event": "human_required",
                "data": {
                    "run_id": run_id,
                    "node_id": node_id,
                    "source": "orchestrator",
                    "level": "info",
                    "message": prompt,
                    "timestamp": _iso_timestamp(),
                },
            }
        )
    )


async def send_pty_output(
    websocket: WebSocket,
    run_id: str,
    chunk: str,
    *,
    node_id: str = "",
    lane_id: str = "",
) -> None:
    await websocket.send_text(
        json.dumps(
            {
                "event": "pty_output",
                "data": {
                    "run_id": run_id,
                    "lane_id": lane_id,
                    "node_id": node_id,
                    "source": "interactive_pty",
                    "level": "info",
                    "message": "pty output chunk",
                    "timestamp": _iso_timestamp(),
                    "chunk": chunk,
                    "encoding": "utf8",
                },
            }
        )
    )


async def send_pty_session_status(
    websocket: WebSocket,
    run_id: str,
    status: str,
    *,
    node_id: str = "",
    detail: str = "",
    lane_id: str = "",
) -> None:
    await websocket.send_text(
        json.dumps(
            {
                "event": "pty_session_status",
                "data": {
                    "run_id": run_id,
                    "lane_id": lane_id,
                    "node_id": node_id,
                    "source": "interactive_pty",
                    "level": "info",
                    "message": detail or f"pty session {status}",
                    "timestamp": _iso_timestamp(),
                    "status": status,
                },
            }
        )
    )


async def send_file_changed(
    websocket: WebSocket,
    run_id: str,
    *,
    node_id: str,
    path: str,
    diff_lines: list[dict[str, Any]] | None = None,
) -> None:
    data: dict[str, Any] = {
        "run_id": run_id,
        "node_id": node_id,
        "source": "orchestrator",
        "level": "info",
        "message": f"Workspace file changed: {path}",
        "path": path,
        "timestamp": _iso_timestamp(),
    }
    if diff_lines is not None:
        data["diff_lines"] = diff_lines
    await websocket.send_text(
        json.dumps(
            {
                "event": "file_changed",
                "data": data,
            }
        )
    )


async def send_validation_result(
    websocket: WebSocket,
    run_id: str,
    *,
    node_id: str,
    passed: bool,
    message: str,
) -> None:
    await websocket.send_text(
        json.dumps(
            {
                "event": "validation_result",
                "data": {
                    "run_id": run_id,
                    "node_id": node_id,
                    "source": "orchestrator",
                    "level": "error" if not passed else "info",
                    "passed": passed,
                    "message": message,
                    "timestamp": _iso_timestamp(),
                },
            }
        )
    )


async def send_log_event(
    websocket: WebSocket,
    run_id: str,
    line: str,
    *,
    node_id: str,
    level: str = "info",
) -> None:
    await websocket.send_text(
        json.dumps(
            {
                "event": "log",
                "data": {
                    "run_id": run_id,
                    "node_id": node_id,
                    "source": "orchestrator",
                    "level": level,
                    "message": stamp_log_line(line),
                    "timestamp": _iso_timestamp(),
                },
            }
        )
    )
