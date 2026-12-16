import datetime
import json
import logging
import os
import uuid
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import Any

from src.chat_message_blocks import (
    interaction_receipt_payload,
    message_has_semantic_evidence,
    semantic_block_payload,
)
from src.state import ClutchState
from src.preferences_storage import tr
from src.tool_result import tool_step_evidence_for_request, tool_step_content_is_withheld

logger = logging.getLogger("clutch.compaction")


class CompactionError(RuntimeError):
    """No new request boundary was committed; original history remains valid."""

    code = "context_compaction_failed"


_CRITICAL_STATUSES = {"approval_required", "awaiting_human", "error", "failed", "rejected"}
_CRITICAL_EVENT_TYPES = {
    "file_changed", "human_required", "tool", "tool_call", "tool_result", "validation_result"
}
_CRITICAL_TEXT_MARKERS = (
    "checks failed", "execution error", "human approval:", "requires your approval", "tool result",
    "人工审批：", "需要您批准", "检查未通过", "执行错误", "工具结果",
)


def archive_dir_for_workspace(workspace_path: str | None) -> Path:
    """Original archive layout, without selecting a project or creating paths."""
    if workspace_path:
        return Path(workspace_path) / "runs" / "archive"
    from src.session_paths import sessions_data_dir

    return sessions_data_dir() / "archive"


def get_archive_dir(run_id: str = "") -> Path:
    from src.workspace import get_workspace_for_run

    workspace = get_workspace_for_run(run_id)
    path = archive_dir_for_workspace((workspace or {}).get("workspace_path"))
    path.mkdir(parents=True, exist_ok=True)
    return path

def _is_critical_message(message: dict[str, Any]) -> bool:
    """Return whether a message contains trajectory details compaction must retain."""
    status = str(message.get("status") or "").strip().lower()
    event_type = str(
        message.get("event") or message.get("type") or message.get("kind") or ""
    ).strip().lower()
    badge = str(message.get("badgeText") or message.get("badge_text") or "").lower()
    output_events = message.get("outputEvents") or message.get("output_events") or []
    text = str(message.get("text") or "").lower()
    return bool(message.get("approvalKey") or message.get("approval_key")) or any((
        message_has_semantic_evidence(message),
        bool(message.get("toolSteps") or message.get("tool_steps")),
        status in _CRITICAL_STATUSES,
        event_type in _CRITICAL_EVENT_TYPES,
        any(marker in badge for marker in ("approval", "error", "fail", "validation", "审批", "失败")),
        isinstance(output_events, list) and any(
            isinstance(event, dict) and str(event.get("type") or "").lower() in {"tool", "stderr"}
            for event in output_events
        ),
        any(marker in text for marker in _CRITICAL_TEXT_MARKERS),
    ))


def _latest_plan_card(messages: list[dict[str, Any]]) -> dict[str, Any] | None:
    for message in reversed(messages):
        raw = interaction_receipt_payload(message, interaction="plan")
        if isinstance(raw, dict):
            return raw
    return None


def _build_task_state_context(
    state: ClutchState,
    messages: list[dict[str, Any]],
) -> str:
    """Render durable task state without relying on an LLM summary."""
    parts: list[str] = []
    goal = state.get("agent_goal")
    if isinstance(goal, dict) and str(goal.get("title") or "").strip():
        parts.append(
            "goal="
            + str(goal.get("title") or "").strip()[:300]
            + f"; goal_progress={int(goal.get('progress') or 0)}"
            + f"; goal_done={bool(goal.get('done'))}"
        )

    start_message_id = goal.get("startMessageId") if isinstance(goal, dict) else None
    if start_message_id:
        # The summarized middle excludes the first message and recent tail.
        # Resolve current-task scope against the same retained facts as the UI;
        # a missing (e.g. archived) boundary does not authorize reusing old plans.
        retained = state.get("messages") or []
        start = next(
            (
                index for index, message in enumerate(retained)
                if message.get("id") == start_message_id
            ),
            None,
        )
        plan = _latest_plan_card(retained[start:]) if start is not None else None
    else:
        plan = _latest_plan_card(messages)
    if plan:
        plan_bits = [f"plan={str(plan.get('title') or '').strip()[:300]}"]
        if plan.get("status"):
            plan_bits.append(f"plan_status={plan['status']}")
        steps = [
            " ".join(str(step).split())[:300]
            for step in plan.get("steps") or []
            if str(step).strip()
        ][:20]
        if steps:
            plan_bits.append("plan_steps=" + " | ".join(steps))
        parts.append("; ".join(plan_bits))

    todos = [item for item in state.get("agent_todos") or [] if isinstance(item, dict)]
    if todos:
        rendered = []
        for item in todos[:30]:
            content = " ".join(str(item.get("content") or "").split())[:300]
            if not content:
                continue
            rendered.append(f"{item.get('status') or 'pending'}:{content}")
        if rendered:
            parts.append("todos=" + " | ".join(rendered))

    return "[task_state] " + "; ".join(parts) if parts else ""


def _build_critical_context(
    state: ClutchState,
    messages: list[dict[str, Any]],
) -> list[str]:
    """Build deterministic context lines that must survive LLM summarization."""
    lines: list[str] = []
    status = str(state.get("status") or "").strip()
    if status and status != "idle":
        state_parts = [f"status={status}"]
        state_parts.extend(
            f"{label}={value}" for label, value in (
                ("active_node", state.get("active_node_id")),
                ("active_agent", state.get("active_agent")),
            ) if value
        )
        lines.append("[workflow_state] " + "; ".join(state_parts))

    changed_files = list(dict.fromkeys(
        str(path).strip() for path in state.get("changed_files", []) if str(path).strip()
    ))
    if changed_files:
        lines.append("[files_changed] " + ", ".join(changed_files))

    task_state = _build_task_state_context(state, messages)
    if task_state:
        lines.append(task_state)

    for message in messages:
        if not _is_critical_message(message):
            continue
        details = [f"{key}={message[key]}" for key in ("id", "agent", "status") if message.get(key)]
        badge = str(message.get("badgeText") or message.get("badge_text") or "").strip()
        if badge:
            details.append(f"badge={badge}")
        text = " ".join(str(message.get("text") or "").split())
        if text:
            details.append(f"text={text[:1000]}")
        output_events = message.get("outputEvents") or message.get("output_events") or []
        if isinstance(output_events, list):
            details.extend(
                f"{event['type']}={' '.join(str(event.get('content') or '').split())[:500]}"
                for event in output_events if isinstance(event, dict) and event.get("type") in {"tool", "stderr"}
            )
        tool_steps = message.get("toolSteps") or message.get("tool_steps") or []
        if isinstance(tool_steps, list):
            for step in tool_steps[:30]:
                if not isinstance(step, dict):
                    continue
                tool = str(step.get("tool") or "").strip()
                title = " ".join(str(step.get("title") or "").split())[:300]
                detail = " ".join(str(step.get("detail") or "").split())[:500]
                tool_bits = [f"tool={tool or 'unknown'}"]
                if step.get("status"):
                    tool_bits.append(f"tool_status={step['status']}")
                if tool_step_content_is_withheld(step):
                    tool_bits.append("tool_content=withheld")
                else:
                    if title:
                        tool_bits.append(f"tool_title={title}")
                    if detail:
                        tool_bits.append(f"tool_detail={detail}")
                details.append("; ".join(tool_bits))
        verification = semantic_block_payload(message, kind="verification")
        if isinstance(verification, dict):
            details.append(f"verification={verification.get('conclusion') or 'unknown'}")
            if verification.get("title"):
                details.append(
                    "verification_title="
                    + " ".join(str(verification["title"]).split())[:300]
                )
        diff_summary = semantic_block_payload(message, kind="diff")
        if isinstance(diff_summary, dict):
            diff_files = [
                str(item.get("path") or "").strip()
                for item in diff_summary.get("files") or []
                if isinstance(item, dict) and str(item.get("path") or "").strip()
            ][:50]
            if diff_files:
                details.append("diff_files=" + ",".join(diff_files))
        if details:
            lines.append("[critical_message] " + "; ".join(details))

    return lines


def _current_context_tokens(state: ClutchState) -> int:
    """Reuse the last assembled prompt/catalog and retained canonical User IDs.

    Like Kimi's requestSize, count prompt, actual tools and the selected history
    together. This remains a heuristic, not provider usage: older/unattributed
    requests fall back to canonical text, never a fabricated 6k allowance.
    """
    from src.chat_history import history_for_llm
    from src.llm.context_usage import estimate_request_budget_tokens

    messages = list(state.get("messages") or [])
    requests = (messages[-1].get("modelRequests") or {}).get("requests", []) if messages else []
    request = max((item for item in requests if item.get("purpose") == "chat"
                   and item.get("inputComposition") is not None),
                  key=lambda item: item["sequence"], default=None)
    composition = request["inputComposition"] if request else {}
    overhead = sum(part["estimatedTokens"] for part in composition.get("parts", [])
                   if part["kind"] in {"system", "tool_definitions"})
    measured_users = {
        source["id"]: source["messageEstimatedTokens"]
        for source in (composition.get("sources") or {}).get("items", [])
        if source["kind"] == "message" and "messageEstimatedTokens" in source
    }
    history = history_for_llm(
        messages, with_sources=True,
        hybrid_executions=state.get("hybrid_executions"),
    )
    total = overhead
    for item in history:
        canonical = estimate_request_budget_tokens([item], None, conservative=False)
        ids = [source["id"] for source in item["yunbao_input_sources"] if source["kind"] == "message"]
        total += max(canonical, *(measured_users.get(key, 0) for key in ids)) if ids and item["role"] == "user" else canonical
    return total


def should_compact(state: ClutchState, threshold: int = 100_000) -> bool:
    from src.chat_history import model_request_messages

    messages = model_request_messages(state.get("messages", []))
    if len(messages) <= 5:
        return False

    # Read threshold from environment variable if present
    env_threshold = os.environ.get("CLUTCH_COMPACT_THRESHOLD")
    if env_threshold:
        try:
            threshold = int(env_threshold)
        except ValueError:
            pass
    window = state.get("context_window", 0)
    if window > 0:
        threshold = min(threshold, int(window * 0.8))
    return _current_context_tokens(state) > threshold


def retained_compaction_state(
    state: ClutchState, digest: dict[str, Any], *, keep_count: int,
) -> ClutchState:
    """One boundary for automatic and user-requested context compaction."""
    from src.chat_history import latest_compaction_index

    messages = list(state.get("messages") or [])
    # A wider tail on the next compaction must not put its summary before the old one.
    previous = latest_compaction_index(messages)
    cut = max(len(messages) - keep_count, 1 if previous is None else previous + 1)
    origin = digest["metadata"]["origin"]
    origin["historyRetained"] = True
    origin["tokensBefore"] = _current_context_tokens(state)
    updated = dict(state)
    updated["messages"] = [*messages[:cut], digest, *messages[cut:]]
    updated["context_used"] = _current_context_tokens(updated)
    origin["tokensAfter"] = updated["context_used"]
    return updated



async def compact_run_messages(
    run_id: str,
    state: ClutchState,
    model_id: str | None = None,
    *,
    still_current: Callable[[], bool] | None = None,
) -> ClutchState:
    from src.chat_history import model_request_messages

    readable_messages = deepcopy(state.get("messages", []))
    messages = model_request_messages(readable_messages)
    if len(messages) <= 5:
        return state

    # Step 1: Archive original messages to runs/archive/{run_id}.jsonl
    try:
        archive_dir = get_archive_dir(run_id)
        archive_file = archive_dir / f"{run_id}.jsonl"
        with open(archive_file, "a", encoding="utf-8") as f:
            for msg in messages:
                f.write(json.dumps(msg, ensure_ascii=False) + "\n")
        logger.info(f"Archived {len(messages)} messages to {archive_file}")
    except OSError as exc:
        raise CompactionError("历史归档失败，未压缩或删除原消息。") from exc

    # Step 2: Slice the message array
    intermediate_messages = messages[1:-4]

    # Step 3: Call LLM to summarize intermediate history
    critical_context = _build_critical_context(state, intermediate_messages)
    digest = await _generate_llm_digest(
        intermediate_messages,
        model_id=model_id,
        critical_context=critical_context,
        cwd=state.get("workspace_path") or None,
    )
    # Summarization awaits an external request. A clear, undo or new message
    # makes its cut point stale; do not replace the newer authoritative state.
    if state.get("messages", []) != readable_messages or (
        still_current and not still_current()
    ):
        logger.info("History changed during compaction; discarded stale summary")
        return state

    # Step 4: Create a compaction digest message
    now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    relative_archive_path = f"runs/archive/{run_id}.jsonl"

    text_en = (
        f"⚠️ [Context Compacted] Earlier messages remain readable. The model uses this summary and recent messages; the request window is archived at `{relative_archive_path}`.\n\n"
        f"**Summary of progress so far:**\n{digest}"
    )
    text_zh = (
        f"⚠️ [上下文已压缩] 原消息仍可阅读；模型请求使用摘要与最近消息。本次请求窗口已归档至 `{relative_archive_path}`。\n\n"
        f"**历史变更与进度摘要：**\n{digest}"
    )

    digest_msg = {
        "id": f"system_digest_{uuid.uuid4().hex[:8]}",
        "agent": "System",
        "text": tr(text_en, text_zh),
        "time": now_str,
        "status": "COMPLETED",
        "badgeText": tr("COMPACTION DIGEST", "上下文压缩摘要"),
        "badge_text": tr("COMPACTION DIGEST", "上下文压缩摘要"),
        "metadata": {
            "origin": {
                "kind": "compaction_summary",
                "trigger": "auto",
            }
        },
    }


    # Keep the one canonical transcript. Only history_for_llm applies the
    # request boundary; reconnects, copies, forks and undo still use real IDs.
    updated = retained_compaction_state(state, digest_msg, keep_count=4)

    # Context reduction is not a refund of the cumulative usage/cost ledger.
    total = updated["context_used"]

    # Save to disk
    from src.run_state_store import save_run_state
    save_run_state(updated)
    state.update(updated)

    logger.info(f"Compaction completed. Estimated retained context tokens: {total}")
    return state

async def _generate_llm_digest(
    intermediate_messages: list[dict[str, Any]],
    model_id: str | None = None,
    critical_context: list[str] | None = None,
    cwd: str | Path | None = None,
) -> str:
    import asyncio
    from src.chat_content import normalize_text_content
    from src.chat_history import history_for_llm
    from src.attachment_context import AttachmentContextError, expand_attachment_history
    from src.models_config import get_router
    router = get_router()

    # Kimi compaction retains call scope and results, not UI previews. Share
    # one text budget; do not pin complete arguments/bodies in the digest tail.
    selected = [(index, step) for index, msg in enumerate(intermediate_messages)
                for step in msg.get("toolSteps") or msg.get("tool_steps") or []
                if isinstance(step, dict)]
    evidence = tool_step_evidence_for_request([step for _, step in selected])
    retained: dict[int, list[tuple[dict[str, Any], dict[str, Any]]]] = {}
    for (index, step), projected in zip(selected, evidence, strict=True):
        if projected:
            retained.setdefault(index, []).append((step, projected))

    # The same bounded attachment assembly as the normal request, across the
    # entire summary input. Missing local material cannot silently turn
    # into a path-only summary that claims to preserve its content.
    entries = [(index, item) for index, msg in enumerate(intermediate_messages)
               for item in history_for_llm([msg], include_execution_receipts=False)]
    try:
        expanded = await asyncio.to_thread(
            expand_attachment_history, [item for _, item in entries], cwd=cwd,
        )
    except AttachmentContextError as exc:
        raise CompactionError(f"摘要附件未能读取，原对话已保留：{exc}") from exc
    texts: dict[int, list[str]] = {}
    for (index, _), item in zip(entries, expanded, strict=True):
        texts.setdefault(index, []).append(normalize_text_content(item["content"]))
    lines: list[str] = []
    for index, msg in enumerate(intermediate_messages):
        agent = str(msg.get("agent", ""))
        text = "\n".join(texts.get(index, []))
        if text:
            lines.append(f"{agent}: {text}")
        for step, projected in retained.get(index, []):
            source = {"source_message_id": msg.get("id"), "tool_call_id": step.get("id"),
                      "tool": step.get("tool"), "status": step.get("status")}
            for kind, value in projected.items():
                metadata = {"retained_status" if key == "status" else key: item
                            for key, item in value.items() if key != "text"}
                lines.append("Tool " + kind + " " + json.dumps({**source, **metadata}, ensure_ascii=False)
                             + "\n" + value["text"])
    formatted_history = "\n\n".join(lines)
    protected_context = "\n".join(f"- {line}" for line in critical_context or [])

    system_prompt = (
        "You are a system assistant. Summarize the following AI agent conversation history of a software workflow. "
        "Focus on:\n"
        "1. The user's main goal.\n"
        "2. What changes were made to files/code.\n"
        "3. What tools were executed and what tests passed/failed.\n"
        "4. The current state/status.\n"
        "5. Human approvals, rejections, and retry instructions.\n\n"
        "Be extremely concise, clear, and bulleted. Do not include introductory chatter. Just return the summary digest. "
        "Respond in the same language as the conversation (English or Chinese)."
    )

    user_content = formatted_history if not protected_context else (
        f"Critical trajectory records that must remain recoverable:\n{protected_context}\n\n"
        f"Conversation history:\n{formatted_history}"
    )

    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_content}
    ]

    try:
        from src.llm.router import extract_content

        response = await asyncio.to_thread(router.chat, messages, model_id=model_id)
        summary = extract_content(response)
        if not summary:
            raise RuntimeError("Model returned no summary content.")
    except Exception as exc:
        logger.error(f"Failed to generate compaction digest via LLM: {exc}")
        # Like Kimi full compaction, only a valid summary can replace the
        # request window. A count/agent list is not a summary of its evidence.
        raise CompactionError(tr(
            "Context compaction failed; original conversation and generated replies were preserved. Retry compaction before continuing.",
            "上下文压缩失败，原始对话和已生成回复已保留。请重试压缩后继续。",
        )) from exc
    if protected_context:
        summary += f"\n\nCritical trajectory records:\n{protected_context}"
    return summary
