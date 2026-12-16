"""Shared chat message builders for Sidecar events."""

from __future__ import annotations

import uuid
from typing import Any

from src.chat_message_blocks import (
    attach_semantic_message_blocks,
    build_semantic_payload_block,
)
from src.terminal_logs import china_chat_time


_TEXT_BINARY_PLACEHOLDER = "[该回复包含二进制附件内容，已自动阻断显示，请查看附件或重新生成可读文案。]"


def chat_time() -> str:
    return china_chat_time()


def _looks_like_binary_payload(text: str) -> bool:
    if not text:
        return False
    if text.startswith("PK\u0003\u0004"):
        return True
    if "\u0000" in text:
        return True

    sample = text[:4096]
    if not sample:
        return False
    suspicious = 0
    for ch in sample:
        code = ord(ch)
        if code in (9, 10, 13):
            continue
        printable = (
            0x20 <= code <= 0x7e
            or code >= 0xa0
            or code == 0x2026
            or 0x2000 <= code <= 0x2bff
            or 0x4e00 <= code <= 0x9fff
        )
        if not printable:
            suspicious += 1
    return suspicious > max(16, len(sample) * 0.15)


def _sanitize_chat_text(text: str) -> str:
    if not _looks_like_binary_payload(text):
        return text
    return _TEXT_BINARY_PLACEHOLDER


def chat_message(
    agent: str,
    text: str,
    *,
    status: str | None = None,
    msg_id: str | None = None,
    badge_text: str | None = None,
    runtime_engine: str | None = None,
    raw_output: str | None = None,
    output_events: list[dict[str, Any]] | None = None,
    bg_job: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "id": msg_id or f"msg_{uuid.uuid4().hex[:8]}",
        "agent": agent,
        "time": chat_time(),
        "text": _sanitize_chat_text(text),
    }
    if status:
        payload["status"] = status
    if badge_text:
        payload["badgeText"] = badge_text
    if runtime_engine:
        payload["runtimeEngine"] = runtime_engine
    if raw_output is not None:
        payload["rawOutput"] = raw_output
    if output_events is not None:
        payload["outputEvents"] = output_events
    content_blocks = []
    if payload["text"]:
        content_blocks.append(
            {
                "id": f"block:{payload['id']}:answer",
                "kind": "answer",
                "text": payload["text"],
            }
        )
    if bg_job is not None:
        content_blocks.append(
            build_semantic_payload_block(
                owner_id=str(payload["id"]),
                seq=len(content_blocks),
                suffix="background-job",
                kind="background-job",
                payload=bg_job,
                lifecycle="failed" if status == "FAILED" else "sealed",
            )
        )
    if content_blocks:
        payload["contentBlocks"] = content_blocks
    return attach_semantic_message_blocks(
        payload,
        lifecycle="failed" if status == "FAILED" else "sealed",
    )
