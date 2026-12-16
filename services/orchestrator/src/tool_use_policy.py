"""Tool-use discipline shared by the plain-chat ReAct loop."""

from __future__ import annotations

NETWORK_SOFT_BUDGET = 3
NETWORK_HARD_BUDGET = 5

_NETWORK_TOOLS = frozenset({"web_search", "web_fetch", "internet_search", "search_web"})


def short_tool_name(name: str) -> str:
    return (name or "").split("__")[-1].lower().replace("-", "_").strip()


def is_network_tool(name: str) -> bool:
    return short_tool_name(name) in _NETWORK_TOOLS


def network_budget_stop_nudge(*, used: int, soft: int = NETWORK_SOFT_BUDGET) -> str:
    return (
        f"[System reminder — stop searching] {used} network calls already used "
        f"(soft budget {soft}). Stop searching and complete the requested result from "
        "the evidence already collected."
    )


def network_budget_exhausted_result(*, used: int, hard: int = NETWORK_HARD_BUDGET) -> str:
    return (
        f"Error: network tool budget exhausted ({used}/{hard}). "
        "Answer now from prior tool results; do not retry network tools this turn."
    )


def last_user_text(messages: list[dict]) -> str:
    for message in reversed(messages):
        if message.get("role") == "user":
            return str(message.get("content") or "").strip()
    return ""
