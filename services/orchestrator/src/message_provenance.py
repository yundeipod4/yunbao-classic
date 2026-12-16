"""Single compatibility boundary for persisted chat-message provenance."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from src.chat_message_blocks import semantic_block_payload


def is_compaction_summary_message(message: Mapping[str, Any]) -> bool:
    if any(
        isinstance(block, Mapping) and block.get("kind") == "compaction"
        for block in message.get("contentBlocks") or ()
    ):
        return True
    metadata = message.get("metadata")
    origin = metadata.get("origin") if isinstance(metadata, Mapping) else None
    if isinstance(origin, Mapping) and origin.get("kind") == "compaction_summary":
        return True
    if str(message.get("agent") or "") != "System":
        return False
    message_id = str(message.get("id") or "")
    badge = str(message.get("badgeText") or message.get("badge_text") or "")
    return message_id.startswith("system_digest_") or any(
        token in badge for token in ("COMPACTION", "压缩")
    )


def is_legacy_operational_message(message: Mapping[str, Any]) -> bool:
    job = semantic_block_payload(message, kind="background-job")
    if not isinstance(job, Mapping):
        return False
    agent = str(message.get("agent") or "").strip().lower()
    if agent not in {"supervisor", "monitor"}:
        return False
    text = str(message.get("text") or "").strip().lower()
    return not text or text.startswith("[monitor] background job")


def is_failed_chat_message(message: Mapping[str, Any]) -> bool:
    if str(message.get("status") or "").upper() == "FAILED":
        return True
    badge = str(message.get("badgeText") or message.get("badge_text") or "").upper()
    return "FAILED" in badge or "NEEDS" in badge
