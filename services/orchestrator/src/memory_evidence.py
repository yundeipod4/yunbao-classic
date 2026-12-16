"""Select user-authored evidence that is legal to enter long-term memory."""

from __future__ import annotations

import re
from typing import Any

_CURRENT_TURN_CONTEXTS = (
    ("【云宝侧聊上下文】", "【/云宝侧聊上下文】"),
    ("【云宝评论上下文】", "【/云宝评论上下文】"),
    ("【云宝跨对话引用】", "【/云宝跨对话引用】"),
    ("【云宝整篇笔记上下文】", "【/云宝整篇笔记上下文】"),
    ("【云宝笔记材料】", "【/云宝笔记材料】"),
)
_ATTACHMENT_PREFIX_RE = re.compile(
    r"^\s*\[(?:file|image):\s*[^\]]+\]\s*",
    flags=re.IGNORECASE,
)


def visible_user_intent(text: str) -> str:
    """Remove context snapshots that were explicitly scoped to one turn."""

    visible = str(text or "").lstrip()
    changed = True
    while changed and visible:
        changed = False
        for start, end in _CURRENT_TURN_CONTEXTS:
            if not visible.startswith(start):
                continue
            if start == "【云宝笔记材料】":
                marker = visible.find("\n" + end, len(start))
                end_index = marker + 1 if marker >= 0 else -1
            else:
                end_index = visible.find(end, len(start))
            if end_index < 0:
                return ""
            visible = visible[end_index + len(end) :].lstrip()
            changed = True
            break

    while visible:
        without_attachment = _ATTACHMENT_PREFIX_RE.sub("", visible, count=1)
        if without_attachment == visible:
            break
        visible = without_attachment.lstrip()
    return visible.strip()


def long_term_memory_evidence(messages: list[dict[str, Any]]) -> list[str]:
    """Return only direct user intent, excluding quoted and attachment content."""

    evidence: list[str] = []
    for message in messages:
        if str(message.get("agent") or "") != "User":
            continue
        parts = message.get("source_prompts") or [{"text": str(message.get("text") or "")}]
        visible = "\n\n".join(filter(None, (visible_user_intent(part["text"]) for part in parts)))
        if visible:
            evidence.append(visible)
    return evidence[-20:]
