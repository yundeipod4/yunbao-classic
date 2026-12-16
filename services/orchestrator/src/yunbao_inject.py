"""Active-loop eligibility for the original persisted chat queue.

No payload lives here. Accepted steers stay in pending_chat_queue until the
Runner commits the User receipt. Polling is a read, not an acknowledgement.
All queue access is on the event loop; MCP workers marshal their poll there.
"""

from __future__ import annotations

import threading
from typing import Any, NotRequired, TypedDict

from src.chat_queue import get_backend_chat_queue
from src.llm.model_interrupt import ModelRequestInterrupt

class InjectedMessage(TypedDict):
    text: str
    client_message_id: str
    task_note_materials: NotRequired[list[dict[str, Any]]]
    source_prompts: NotRequired[list[dict[str, Any]]]

_lock = threading.Lock()
_active: dict[str, ModelRequestInterrupt | None] = {}


def mark_loop_active(
    run_id: str, active: bool, interrupt: ModelRequestInterrupt | None = None,
) -> None:
    """chat 的 mcp 循环启动/结束时登记——只有活跃循环才接受注入。"""
    if not run_id:
        return
    with _lock:
        if active:
            _active[run_id] = interrupt
        else:
            _active.pop(run_id, None)
            get_backend_chat_queue().release_steers(run_id)


def push_injected(
    run_id: str,
    text: str,
    *,
    client_message_id: str | None = None,
    task_note_materials: list[dict[str, Any]] | None = None,
) -> bool:
    """Offer input to a live loop; rejection must not silently become a send."""
    cleaned = (text or "").strip()
    if not cleaned:
        return False
    with _lock:
        if run_id not in _active:
            return False
        from src.chat_runtime_registry import get_chat_runner

        queue = get_backend_chat_queue()
        if client_message_id and queue.was_consumed(run_id, client_message_id):
            return True
        queue.enqueue(
            run_id, text=cleaned, client_message_id=client_message_id,
            task_note_materials=task_note_materials, steer=True,
            expert_snapshot=get_chat_runner().active_expert_snapshot(run_id),
        )
        if (interrupt := _active[run_id]) is not None:
            interrupt.offer()
        return True


def drain_injected(run_id: str) -> list[InjectedMessage]:
    """Read eligible FIFO entries; the consumption receipt owns removal."""
    with _lock:
        if run_id not in _active:
            return []
        if (interrupt := _active[run_id]) is not None:
            interrupt.polled()
        return [
            {
                "text": item.text,
                "client_message_id": item.client_message_id,
                **({"source_prompts": item.source_prompts} if item.source_prompts else {}),
                **({"task_note_materials": item.task_note_materials} if item.task_note_materials else {}),
            }
            for item in get_backend_chat_queue().snapshot(run_id)
            if item.steer
        ]
