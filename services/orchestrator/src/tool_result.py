"""Bounded result values and request views; no execution, IO or state ownership."""

from __future__ import annotations

import json
import re
from typing import Any


# Existing history-replay protection, shared with retention (not a secret scanner).
_SENSITIVE_RECEIPT = re.compile(
    r"(?i)(?:api[_-]?key|access[_-]?key|secret[_-]?key|password|authorization|"
    r"bearer\s|\b(?:ak|sk)[\"']?\s*[:=]|-----BEGIN [\w ]*PRIVATE KEY|"
    r"\.ctyun[/\\]config|(?<!\w)\.env\b)"
)


def has_sensitive_receipt_marker(text: str) -> bool:
    return bool(_SENSITIVE_RECEIPT.search(text))


def tool_step_content_is_withheld(step: dict[str, Any]) -> bool:
    """Apply the same retained-result privacy boundary to every model consumer."""
    result = step.get("result") or {}
    preview = "\n".join(str(step.get(key) or "") for key in ("title", "detail"))
    return (
        result.get("status") == "withheld"
        or has_sensitive_receipt_marker(preview)
        or has_sensitive_receipt_marker(json.dumps(step.get("arguments"), ensure_ascii=False))
        or has_sensitive_receipt_marker(str(result.get("text") or ""))
    )


def retain_tool_result(result: str, arguments: dict[str, Any]) -> dict[str, Any]:
    """Retain what reached the runner, not proof of untruncated upstream output."""
    sensitive = has_sensitive_receipt_marker(result) or has_sensitive_receipt_marker(
        json.dumps(arguments, ensure_ascii=False)
    )
    kept = "" if sensitive else result[:64000]
    return {
        "status": "withheld" if sensitive else "truncated" if len(result) > len(kept) else "complete",
        "characters": len(result),
        "retainedCharacters": len(kept),
        **({} if sensitive else {"text": kept}),
    }


def tool_step_for_transport(step: dict[str, Any]) -> dict[str, Any]:
    """Project metadata only; never mutate the persisted result body."""
    if not isinstance(step.get("result"), dict):
        return step
    result = {key: value for key, value in step["result"].items() if key != "text"}
    if result.get("status") == "withheld":
        # Summaries, MCP material and legacy detail may duplicate either the input
        # or the output. Keep correlation and lifecycle, never reconstruct a preview.
        identity = {key: step[key] for key in (
            "id", "name", "tool", "kind", "status", "stepIndex", "step_index",
            "executionTiming", "afterBlockId", "after_block_id",
        ) if key in step}
        return {**identity, "title": step.get("tool") or "Tool", "result": result}
    return {**step, "result": result}


def tool_step_evidence_for_request(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Project call scope with its result, sharing the existing text budget.

    Positions preserve each caller's ordering/selection, including repeated IDs.
    Arguments stay inert JSON text, never executable protocol tool calls. Missing
    old arguments/results stay missing; display previews cannot reconstruct them.
    """
    texts = []
    for index, step in enumerate(steps):
        if tool_step_content_is_withheld(step):
            continue
        if isinstance(step.get("arguments"), dict):
            texts.append({"role": "tool", "content": json.dumps(step["arguments"], ensure_ascii=False),
                          "step_index": index, "evidence_kind": "arguments"})
        result = step.get("result") or {}
        if result.get("status") in {"complete", "truncated"} and isinstance(result.get("text"), str):
            texts.append({"role": "tool", "content": result["text"],
                          "step_index": index, "evidence_kind": "result"})
    projected: list[dict[str, Any]] = [{} for _ in steps]
    for original, bounded in zip(texts, tool_messages_for_request(texts), strict=True):
        index, kind = original["step_index"], original["evidence_kind"]
        metadata = steps[index]["result"] if kind == "result" else {"characters": len(original["content"])}
        projected[index][kind] = {**metadata, "text": bounded["content"],
                                  "requestTruncated": bounded["content"] != original["content"]}
    return projected


def tool_messages_for_request(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Bound tool text, not the transcript or overall model context window.

    Keep receipts below their dynamic allocation whole. Share the 64K-character
    budget (at most 32K each), preserving both ends and explicit omission.
    Calls, reasoning and message order remain intact; no deduplication or IO.
    """
    lengths = [
        len(message["content"]) for message in messages
        if message.get("role") == "tool" and isinstance(message.get("content"), str)
    ]
    lower, upper = 0, 32_000
    while lower < upper:
        candidate = (lower + upper + 1) // 2
        if sum(min(length, candidate) for length in lengths) <= 64_000:
            lower = candidate
        else:
            upper = candidate - 1
    cap = lower
    view = []
    for message in messages:
        text = message.get("content")
        if message.get("role") != "tool" or not isinstance(text, str) or len(text) <= cap:
            view.append(message)
            continue
        if message.get("evidence_kind") == "arguments":
            notice = f"\n[Tool arguments: {len(text)} characters; middle omitted from this request.]\n"
        else:
            notice = (
                f"\n[Tool output: {len(text)} characters; middle omitted from this request. "
                "This is not the complete result. Narrow the read/query to inspect the missing section.]\n"
            )
        kept = max(0, cap - len(notice))
        head = (kept + 1) // 2
        tail = kept - head
        excerpt = text[:head] + notice + (text[-tail:] if tail else "")
        # A very large batch can leave room only for a short omission marker.
        if kept == 0:
            excerpt = ("[Tool arguments omitted]" if message.get("evidence_kind") == "arguments"
                       else "[Tool output omitted]")[:cap]
        view.append({**message, "content": excerpt})
    return view
