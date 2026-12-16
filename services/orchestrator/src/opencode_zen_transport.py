"""Dependency-neutral OpenCode Zen endpoint and transport classification."""

from __future__ import annotations

from typing import Literal


ZEN_BASE_URL = "https://opencode.ai/zen/v1"
TransportKind = Literal["chat_completions", "anthropic_messages", "unsupported"]


def resolve_transport(api_model: str) -> TransportKind:
    model = api_model.lower()
    if model.startswith(("gpt-", "gemini-")):
        return "unsupported"
    if model.startswith(("claude-", "qwen")):
        return "anthropic_messages"
    return "chat_completions"
