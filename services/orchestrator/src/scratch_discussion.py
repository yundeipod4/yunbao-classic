"""Ephemeral side-discussion context and response normalization."""

from __future__ import annotations

import asyncio
import itertools
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass
from typing import Any, Protocol

from anyio import CancelScope

from src.chat_history import history_for_llm
from src.attachment_context import with_task_note_materials
from src.state import ClutchState


class _ScratchHistoryItem(Protocol):
    role: str
    content: str


class ScratchDiscussionInput(Protocol):
    text: str
    anchor: str
    source_message_id: str
    history: list[_ScratchHistoryItem]


@dataclass
class ScratchContext:
    messages: list[dict[str, str]]
    source_status: str | None
    optional_history: list[int]

    def for_window(self, window: int | None) -> list[dict[str, str]] | None:
        """Keep the question, quote, fixed material and side discussion intact."""
        from src.llm.context_usage import estimate_request_budget_tokens

        messages = self.messages
        if not window or estimate_request_budget_tokens(messages, None, conservative=False) < window:
            return messages
        excluded: set[int] = set()
        for index in self.optional_history:
            excluded.add(index)
            messages = [m for i, m in enumerate(self.messages) if i not in excluded]
            if estimate_request_budget_tokens(messages, None, conservative=False) < window:
                return messages
        return None


def scratch_discussion_messages(
    state: ClutchState,
    body: ScratchDiscussionInput,
) -> ScratchContext:
    """Build compact read-only context without creating a second conversation."""
    system = (
        "你是云宝工作台的临时讨论助手。这个窗口用于解释概念、澄清疑问和帮助用户思考，"
        "不属于主会话，不执行工具、不修改文件，也不要声称已经完成任何操作。"
        "回答应聚焦、清晰、简洁；必要时指出与主线任务的关联。"
    )
    stored = state.get("messages", [])
    source_id = body.source_message_id
    source_status = None
    if source_id:
        source_index = next((i for i, item in enumerate(stored) if item.get("id") == source_id), None)
        source_status = "missing"
        scope = []
        if source_index is not None:
            source = stored[source_index]
            scope = [source]
            if source.get("agent") != "User":
                execution_id = source.get("executionTurnId") or source.get("turnId")
                if execution_id:
                    segment_id = source.get("turnId")
                    for item in stored[:source_index]:
                        if item.get("agent") != "User":
                            continue
                        steer = (item.get("metadata") or {}).get("steer") or {}
                        if item.get("id") == execution_id or (
                            item.get("id") == segment_id and steer.get("turnId") == execution_id
                        ):
                            scope.insert(len(scope) - 1, item)
                else:
                    # Saved conversations predating execution IDs only identify the exchange by adjacency.
                    question = next((item for item in reversed(stored[:source_index]) if item.get("agent") == "User"), None)
                    if question:
                        scope.insert(0, question)
            source_status = "resolved"
    else:
        scope = stored
    history = history_for_llm(
        scope, vision_enabled=False, hybrid_executions=state.get("hybrid_executions"),
        include_execution_receipts=not bool(source_id),
    )
    messages = [{"role": "system", "content": system}]
    if source_id:
        messages.extend(item for item in history if item["content"] != body.anchor.strip())
        # The full source and its surrounding user inputs are automatic context.
        # Prefer the explicit selection, then its original question, when space is tight.
        optional_history = list(range(len(messages) - 1, 0, -1)) if body.anchor.strip() else []
    else:
        recent = []
        chars = 0
        for item in reversed(history[-16:]):
            content = str(item["content"]).strip()[:4000]
            if chars + len(content) > 12000:
                break
            recent.append({"role": item["role"], "content": content})
            chars += len(content)
        messages.extend(reversed(recent))
        optional_history = list(range(1, len(messages)))
    if body.anchor.strip():
        messages.append(
            {
                "role": "user",
                "content": (
                    "用户正在围绕以下片段进行临时讨论：\n"
                    f"{body.anchor.strip()}"
                ),
            }
        )
    for item in body.history[-12:]:
        role = item.role if item.role in {"user", "assistant"} else "user"
        content = item.content.strip()
        if content:
            messages.append({"role": role, "content": content})
    messages.append({"role": "user", "content": with_task_note_materials(
        body.text.strip(), getattr(body, "task_note_materials", []),
    )})
    return ScratchContext(messages, source_status, optional_history)


def scratch_reply_text(raw: object) -> str:
    if isinstance(raw, str):
        return raw.strip()
    if not isinstance(raw, dict):
        return str(raw).strip()
    content = raw.get("content")
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = [
            str(item.get("text", "")).strip()
            for item in content
            if isinstance(item, dict) and str(item.get("text", "")).strip()
        ]
        if parts:
            return "\n".join(parts)
    choices = raw.get("choices")
    if isinstance(choices, list) and choices and isinstance(choices[0], dict):
        message = choices[0].get("message")
        if isinstance(message, dict) and isinstance(message.get("content"), str):
            return str(message["content"]).strip()
    return str(raw).strip()


async def scratch_discussion_event_stream(
    messages: list[dict[str, str]],
    *,
    request_id: str,
    source_status: str | None = None,
    chat: Callable[..., Awaitable[object]],
) -> AsyncIterator[dict[str, Any]]:
    """Project one ephemeral model call into stable side-channel lifecycle events.

    The original HTTP owner supplies cancellable streaming. The request owns
    its worker and closes it with the consumer; no detached model thread or
    second persisted run, transcript, or presentation store is created.
    """

    normalized_request_id = request_id.strip()
    if not normalized_request_id:
        raise ValueError("scratch request_id cannot be empty")
    turn_id = f"scratch-turn:{normalized_request_id}"
    message_id = f"scratch-assistant:{normalized_request_id}"
    sequence = itertools.count(1)
    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

    def event(
        *,
        seq: int,
        kind: str,
        lifecycle: str,
        **payload: object,
    ) -> dict[str, Any]:
        return {
            "request_id": normalized_request_id,
            "turn_id": turn_id,
            "message_id": message_id,
            "seq": seq,
            "kind": kind,
            "lifecycle": lifecycle,
            **payload,
        }

    def emit(kind: str, lifecycle: str, **payload: object) -> None:
        queue.put_nowait(
            event(
                seq=next(sequence),
                kind=kind,
                lifecycle=lifecycle,
                **payload,
            )
        )

    async def run_model() -> None:
        try:
            raw = await chat(
                messages,
                on_text_delta=lambda delta: (
                    emit("text_delta", "delta", delta=str(delta))
                    if str(delta)
                    else None
                ),
                on_reasoning_delta=lambda delta: (
                    emit("reasoning_delta", "delta", delta=str(delta))
                    if str(delta)
                    else None
                ),
            )
            reply = scratch_reply_text(raw)
            if not reply:
                raise RuntimeError("临时讨论没有收到有效回复")
            emit("completed", "sealed", reply=reply)
        except Exception as exc:  # Provider failures become a terminal stream event.
            emit("error", "failed", message=str(exc) or "临时讨论请求失败")

    yield event(seq=0, kind="started", lifecycle="started", **({"source_status": source_status} if source_status else {}))
    worker = asyncio.create_task(run_model())
    try:
        while True:
            next_event = await queue.get()
            yield next_event
            if next_event["lifecycle"] in {"sealed", "failed"}:
                break
    finally:
        if not worker.done():
            worker.cancel()
        # StreamingResponse cancels its enclosing AnyIO scope on disconnect.
        # Cancel the model immediately, then let its socket/finalizers close;
        # repeated outer cancellation must not interrupt this owned cleanup.
        with CancelScope(shield=True):
            with suppress(asyncio.CancelledError):
                await worker
