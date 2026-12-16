"""Deterministic live Todo and Plan prompt formatting."""

from __future__ import annotations

from typing import Any

from src.chat_message_blocks import interaction_receipt_payload


def latest_plan_card(messages: list[dict[str, Any]] | None) -> dict[str, Any] | None:
    latest: dict[str, Any] | None = None
    for message in messages or []:
        if not isinstance(message, dict):
            continue
        card = interaction_receipt_payload(message, interaction="plan")
        if not isinstance(card, dict) or not card:
            continue
        if str(card.get("status") or "").strip().lower() in {
            "cancelled",
            "canceled",
            "rejected",
        }:
            continue
        latest = card
    return latest


def format_task_state(
    *,
    agent_todos: list[dict[str, Any]] | None = None,
    plan_card: dict[str, Any] | None = None,
) -> str:
    lines: list[str] = []
    if isinstance(plan_card, dict) and plan_card:
        title = str(plan_card.get("title") or "Plan").strip() or "Plan"
        status = str(plan_card.get("status") or "").strip()
        lines.append(f"Plan: {title}" + (f" ({status})" if status else ""))
        for index, step in enumerate(plan_card.get("steps") or [], 1):
            text = str(step).strip()
            if text:
                lines.append(f"  {index}. {text}")

    todos = [item for item in agent_todos or [] if isinstance(item, dict)]
    if todos:
        lines.append("Todos:")
        for item in todos:
            content = str(item.get("content") or item.get("text") or "").strip()
            if not content:
                continue
            mark = {
                "completed": "x",
                "done": "x",
                "in_progress": "~",
                "pending": " ",
            }.get(str(item.get("status") or "pending").strip().lower(), " ")
            lines.append(f"  [{mark}] {content}")
    return "## Current conversation task state\n" + "\n".join(lines) if lines else ""
