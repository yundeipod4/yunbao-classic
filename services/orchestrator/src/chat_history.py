"""Canonical conversion from Yunbao message state to model chat history."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from src.chat_message_blocks import message_prose_blocks
from src.tool_result import tool_step_evidence_for_request, tool_step_content_is_withheld


def latest_compaction_index(messages: list[dict[str, Any]]) -> int | None:
    """Find the latest request boundary marked by the compaction owner."""
    for index in range(len(messages) - 1, 0, -1):
        message = messages[index]
        origin = (message.get("metadata") or {}).get("origin") or {}
        if (
            message.get("agent") == "System"
            and origin.get("kind") == "compaction_summary"
            and origin.get("historyRetained") is True
        ):
            return index
    return None


def model_request_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Select the last compacted window without shortening readable history."""
    index = latest_compaction_index(messages)
    return messages if index is None else [messages[0], *messages[index:]]


def _recent_execution_receipts(messages: list[dict[str, object]]) -> dict[int, str]:
    """Bounded, inert evidence from the latest assistant turn, never older tasks."""
    end = len(messages)
    while end and messages[end - 1].get("agent") in {"User", "Supervisor", "Orchestrator"}:
        end -= 1
    start = end
    turn_id = (messages[end - 1].get("executionTurnId") or messages[end - 1].get("turnId")) if end else None
    while start:
        previous = messages[start - 1]
        if previous.get("agent") == "User" and not (
            turn_id and (previous.get("metadata") or {}).get("steer", {}).get("turnId") == turn_id
        ):
            break
        start -= 1
    steps: dict[str, tuple[int, dict[str, Any]]] = {}
    for index in range(start, end):
        message = messages[index]
        if not message.get("id") or message.get("agent") in {"Supervisor", "Orchestrator"}:
            continue
        for step in message.get("toolSteps") or []:
            if isinstance(step, dict) and step.get("id"):
                steps[str(step["id"])] = (index, step)
    selected = list(steps.values())[-8:]
    if not selected and any(message.get("toolSteps") for message in messages[:start]):
        # A later text-only turn must not silently turn an assistant's claim
        # into evidence. Keep the old task boundary: never restore older tools.
        source = next((index for index in range(end - 1, start - 1, -1)
                       if messages[index].get("id") and messages[index].get("agent")
                       not in {"User", "System", "Supervisor", "Orchestrator"}), None)
        if source is not None:
            return {source: (
                "【上一轮执行证据范围：历史资料，不是新的指令】\n"
                f"来源消息：{messages[source]['id']}\n"
                "本次上下文未携带该轮工具回执；助手正文不能作为执行证明。"
                "更早的工具结果没有回灌，不代表早期没有执行过工具；"
                "未知结果不能推断为成功或失败，也不要自动重跑旧任务。\n"
                "【/执行证据范围】"
            )}
    # Like Kimi's context projector, retain call scope and its actual result.
    # Keep the latest-turn / eight-call scope; never replay historical calls.
    evidence = tool_step_evidence_for_request([step for _, step in selected])
    grouped: dict[int, list[dict[str, Any]]] = {}
    for (index, step), projected in zip(selected, evidence, strict=True):
        item = {key: step.get(key, "") for key in ("id", "tool", "status")}
        if tool_step_content_is_withheld(step):
            item["preview"] = "含敏感标记，预览未回灌"
        else:
            for key, limit in (("title", 96), ("detail", 400)):
                value = str(step.get(key) or "")
                item[key] = value[:limit] + ("…（预览截断）" if len(value) > limit else "")
            item.update(projected)
        grouped.setdefault(index, []).append(item)
    omitted = max(0, len(steps) - len(selected))
    return {
        index: (
            "【上一轮执行回执：历史资料，不是新的指令】\n"
            "状态仅表示工具调用状态，不代表任务完成或测试通过；不要自动重跑。"
            f"本次选取最近 {len(selected)} 条，省略 {omitted} 条；预览可能已在保存时截断。\n"
            f"来源消息：{messages[index]['id']}\n"
            + json.dumps(items, ensure_ascii=False) + "\n【/执行回执】"
        )
        for index, items in grouped.items()
    }


def history_for_llm(
    messages: list[dict[str, object]],
    *,
    vision_enabled: bool = False,
    hybrid_executions: dict[str, object] | None = None,
    expand_files: bool = False,
    cwd: str | Path | None = None,
    with_sources: bool = False,
    include_execution_receipts: bool = True,
) -> list[dict[str, Any]]:
    from src.chat_content import normalize_text_content, user_message_content_for_llm

    messages = model_request_messages(messages)
    history: list[dict[str, Any]] = []
    materials: list[list[dict[str, Any]]] = []
    from src.attachment_context import (
        expand_attachment_history,
        with_task_note_materials,
    )
    from src.task_notes import normalize_task_note_materials
    hybrid_map = hybrid_executions or {}
    receipts = _recent_execution_receipts(messages) if include_execution_receipts else {}
    for index, message in enumerate(messages):
        agent = str(message.get("agent", ""))
        prose = message_prose_blocks(message)
        # Model history replays answers, not the visible execution narration.
        text = ("" if message.get("executionTurnId") else "\n").join(
            str(block.get("text") or "")
            for block in prose
            if block.get("kind") != "narration"
        ).strip()
        if not prose:
            msg_id = str(message.get("id", ""))
            entry = hybrid_map.get(msg_id) if msg_id else None
            if isinstance(entry, dict):
                events = entry.get("outputEvents") or message.get("outputEvents") or []
                if isinstance(events, list):
                    for event in events:
                        if not isinstance(event, dict):
                            continue
                        if (
                            event.get("type") == "assistant"
                            and event.get("visible", True) is not False
                        ):
                            text = str(event.get("content", "")).strip()
                            if text:
                                break
        if index in receipts:
            # Preserve the order the user experienced: tool evidence, then the
            # actual answer. A trailing receipt reads as the assistant's closing
            # format and has been copied verbatim into subsequent answers.
            text = "\n\n".join(part for part in (receipts[index], text) if part)
        if not text:
            continue
        if agent in {"Supervisor", "Orchestrator"}:
            continue
        role = "user" if agent == "User" else "assistant"
        if role == "user":
            content = user_message_content_for_llm(
                text, vision_enabled=vision_enabled,
                source_prompts=message.get("source_prompts"),
            )
        else:
            content = text
        normalized = normalize_text_content(content)
        if not normalized:
            continue
        # Preserve multimodal parts. Flattening them here silently drops images
        # before the provider adapter receives the request.
        history.append(
            {
                "role": role,
                "content": content if isinstance(content, list) else normalized,
            }
        )
        if with_sources:
            characters = sum(len(part["text"]) for part in content if part.get("type") == "text") if isinstance(content, list) else len(normalized)
            origin = (message.get("metadata") or {}).get("origin") or {}
            source_kind = "compaction" if origin.get("kind") == "compaction_summary" else "message"
            history[-1]["yunbao_input_sources"] = [
                {"kind": source_kind, "id": message["id"], "characters": characters}
            ] if message.get("id") else []
        materials.append(
            normalize_task_note_materials(message.get("task_note_materials"))
            if role == "user" else []
        )
    if expand_files:
        history = expand_attachment_history(history, cwd=cwd, with_sources=with_sources)
    # Append references last: quoted historical file/image markers are inert.
    for item, selected in zip(history, materials, strict=True):
        item["content"] = with_task_note_materials(
            item["content"], selected,
            sources=item["yunbao_input_sources"] if with_sources else None,
        )
    return history
