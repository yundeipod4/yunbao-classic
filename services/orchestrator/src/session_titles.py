"""Shared session-title normalization for current and historical conversations."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from src.attachment_context import attachment_display_name
from src.chat_content import IMAGE_MARKER_RE, unwrap_prompt_context

_TITLE_FILE_MARKER_RE = re.compile(r"\[file:\s*([^\]]+)\]")
_TITLE_VIDEO_MARKER_RE = re.compile(r"\[video:\s*(?:https?://|/api/)[^\]]+\]\s*", re.IGNORECASE)
_TITLE_URL_RE = re.compile(r"https?://\S+")
_TITLE_BUILTIN_AGENT_PREFIX_RE = re.compile(
    r"^\s*@?云宝助手(?:\s*[:：,，-]\s*|\s+|$)"
)
_TITLE_EDGE_PUNCTUATION = (
    " \t\r\n.,!?;:'\"()[]{}<>，。！？；：、·—-_+=~`@#$%^&*|\\/…"
)


def meaningful_title(value: str) -> str:
    """Return a title only when the value contains meaningful letters or digits."""
    cleaned = value.strip().strip(_TITLE_EDGE_PUNCTUATION)
    return cleaned if any(char.isalnum() for char in cleaned) else ""




def clean_title_fragment(text: str, source_prompts: list[dict[str, Any]] | None = None) -> str:
    """Prefer the first meaningful line; fall back to an attached file or URL host."""
    parts = [unwrap_prompt_context(part["text"]) for part in source_prompts] if source_prompts else [unwrap_prompt_context(text)]
    text = "\n\n".join(visible for visible, _ in parts if visible)
    note_fallback = next((fallback for _, fallback in parts if fallback), "")
    fallback = ""
    visible_text = _TITLE_VIDEO_MARKER_RE.sub(" ", IMAGE_MARKER_RE.sub(" ", text))
    for raw_line in visible_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if not fallback:
            marker = _TITLE_FILE_MARKER_RE.search(line)
            if marker:
                fallback = attachment_display_name(Path(marker.group(1).strip()))
        cleaned = _TITLE_FILE_MARKER_RE.sub(" ", line)
        cleaned = _TITLE_BUILTIN_AGENT_PREFIX_RE.sub(" ", cleaned)
        if not fallback:
            url = _TITLE_URL_RE.search(cleaned)
            if url:
                fallback = url.group(0).split("//", 1)[-1].split("/", 1)[0]
        cleaned = " ".join(_TITLE_URL_RE.sub(" ", cleaned).split())
        if candidate := meaningful_title(cleaned):
            return candidate
    return meaningful_title(fallback) or meaningful_title(note_fallback)


def derive_title_from_messages(messages: Any, *, limit: int = 24) -> str:
    """Derive a stable title from the discussion, preferring a real user task."""
    if not isinstance(messages, list):
        return ""
    assistant_fallback = ""
    for message in messages:
        if not isinstance(message, dict):
            continue
        candidate = clean_title_fragment(str(message.get("text") or ""), message.get("source_prompts"))
        if not candidate:
            continue
        agent = str(message.get("agent") or "").strip().lower()
        if agent == "user":
            return candidate[:limit]
        if not assistant_fallback and agent in {"assistant", "ai"}:
            assistant_fallback = candidate
    return assistant_fallback[:limit]
