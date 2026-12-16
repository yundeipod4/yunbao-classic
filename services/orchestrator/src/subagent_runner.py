"""D10 — isolated nested subagent runs for delegate_subtask."""

from __future__ import annotations

import contextvars
import json
import uuid
from collections.abc import Callable
from typing import Any

_delegate_context: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "delegate_context", default=None
)


def get_delegate_context() -> dict[str, Any] | None:
    return _delegate_context.get()


def bind_delegate_context(ctx: dict[str, Any]) -> contextvars.Token[dict[str, Any] | None]:
    return _delegate_context.set(ctx)


def release_delegate_context(token: contextvars.Token[dict[str, Any] | None]) -> None:
    _delegate_context.reset(token)


# Nested loops are cheaper than the parent; explore often needs more list/read hops
# than implement. PM saw Agnes Flash burn 8× list_dir before summarizing (2026-07-25).
DEFAULT_EXPLORE_MAX_STEPS = 16
DEFAULT_IMPLEMENT_MAX_STEPS = 12
_PARTIAL_OUTPUT_MAX_CHARS = 32 * 1024


def default_subtask_max_steps(task_type: str) -> int:
    kind = (task_type or "explore").strip().lower()
    if kind == "implement":
        return DEFAULT_IMPLEMENT_MAX_STEPS
    return DEFAULT_EXPLORE_MAX_STEPS


_EXPLORE_SYSTEM = (
    "You are a read-only exploration subagent (D10). "
    "Use only read/list/search tools to investigate. "
    "Be efficient: list each directory at most once, prefer grep/search over "
    "repeated list_dir, read only the few most likely entry files, then answer. "
    "Stop as soon as you can summarize findings — do not exhaust the tool budget. "
    "Do NOT write files, run mutating shell commands, or call delegate_subtask."
)
_IMPLEMENT_SYSTEM = (
    "You are an implementation subagent (D10). "
    "Complete the scoped task with available tools. Do not call delegate_subtask."
)


def normalize_delegate_args(raw: dict[str, Any]) -> dict[str, Any]:
    task_type = str(raw.get("type") or "explore").strip().lower()
    if task_type not in {"explore", "implement"}:
        task_type = "explore"
    prompt = str(raw.get("prompt") or "").strip()
    if not prompt:
        raise ValueError("delegate_subtask requires a non-empty `prompt`")
    title = str(raw.get("title") or "").strip()
    if not title:
        title = prompt.splitlines()[0][:80] or ("Explore" if task_type == "explore" else "Implement")
    return {"type": task_type, "prompt": prompt, "title": title}


def initial_subtask_card(
    args: dict[str, Any],
    *,
    subtask_id: str | None = None,
    parent_tool_call_id: str | None = None,
) -> dict[str, Any]:
    card = {
        "id": subtask_id or f"sub_{uuid.uuid4().hex[:8]}",
        "type": args["type"],
        "title": args["title"],
        "summary": "",
        "status": "running",
        "toolSteps": [],
    }
    if parent_tool_call_id:
        card["parentToolCallId"] = parent_tool_call_id
    return card


def upsert_subtask(subtasks: list[dict[str, Any]], card: dict[str, Any]) -> list[dict[str, Any]]:
    sid = str(card.get("id") or "").strip()
    if not sid:
        return subtasks + [card]
    out = list(subtasks)
    for idx, item in enumerate(out):
        if str(item.get("id") or "") == sid:
            out[idx] = {**item, **card, "id": sid}
            return out
    out.append(card)
    return out


def _brief_tool_steps(steps: list[dict[str, Any]] | None) -> list[dict[str, str]]:
    brief: list[dict[str, str]] = []
    for step in steps or []:
        name = str(step.get("tool") or step.get("name") or "tool").strip()
        status = str(step.get("status") or "completed").strip()
        brief.append({"name": name, "status": status})
    return brief


def run_subagent(
    *,
    task_type: str,
    prompt: str,
    title: str | None = None,
    servers: list[dict[str, Any]],
    model_id: str | None = None,
    on_log: Callable[[str], None] | None = None,
    on_subtask_update: Callable[[dict[str, Any]], None] | None = None,
    max_steps: int | None = None,
    permission_mode: str = "auto_edit",
    pause_on_risky: bool = True,
    subtask_id: str | None = None,
    parent_tool_call_id: str | None = None,
    react_runner: Callable[..., Any] | None = None,
    callbacks_factory: Callable[..., Any] | None = None,
    workspace_path: str | None = None,
    check_cancelled: Callable[[], None] | None = None,
    get_skill_invocations: Callable[[], tuple[str, ...]] | None = None,
) -> dict[str, Any]:
    """Run an isolated nested ReAct loop; returns a subtask card dict."""
    args = normalize_delegate_args(
        {"type": task_type, "prompt": prompt, "title": title or ""}
    )
    steps_budget = (
        int(max_steps)
        if max_steps is not None
        else default_subtask_max_steps(args["type"])
    )
    card = initial_subtask_card(
        args,
        subtask_id=subtask_id,
        parent_tool_call_id=parent_tool_call_id,
    )

    def emit(card_patch: dict[str, Any]) -> None:
        nonlocal card
        card = {**card, **card_patch, "id": card["id"]}
        if on_subtask_update:
            on_subtask_update(dict(card))

    emit(card)
    system = _EXPLORE_SYSTEM if args["type"] == "explore" else _IMPLEMENT_SYSTEM
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": args["prompt"]},
    ]
    sub_permission = "plan" if args["type"] == "explore" else permission_mode
    collected_steps: list[dict[str, Any]] = []
    # Kimi runAgentTurn keeps public text for this invocation, excluding a
    # discarded request attempt. Reasoning never enters this result collector.
    sealed_text = ""
    current_text = ""
    sealed_truncated = False
    current_truncated = False

    def on_assistant_delta(delta: str) -> None:
        nonlocal current_text, current_truncated
        current_text += delta
        if len(current_text) > _PARTIAL_OUTPUT_MAX_CHARS:
            current_text = current_text[-_PARTIAL_OUTPUT_MAX_CHARS:]
            current_truncated = True

    def on_assistant_reset() -> None:
        nonlocal current_text, current_truncated
        current_text = ""
        current_truncated = False

    def on_assistant_seal(_kind: str) -> None:
        nonlocal sealed_text, sealed_truncated
        sealed_text = "\n\n".join(part for part in (sealed_text, current_text.strip()) if part)
        sealed_truncated |= current_truncated or len(sealed_text) > _PARTIAL_OUTPUT_MAX_CHARS
        sealed_text = sealed_text[-_PARTIAL_OUTPUT_MAX_CHARS:]
        on_assistant_reset()

    def partial_output() -> str:
        text = "\n\n".join(part for part in (sealed_text, current_text.strip()) if part)
        truncated = sealed_truncated or current_truncated or len(text) > _PARTIAL_OUTPUT_MAX_CHARS
        return ("[earlier text truncated]\n" if text and truncated else "") + text[-_PARTIAL_OUTPUT_MAX_CHARS:]

    def on_tool_step(step: dict[str, Any]) -> None:
        from src.tool_steps import upsert_tool_step

        collected_steps[:] = upsert_tool_step(collected_steps, step)
        emit({"toolSteps": _brief_tool_steps(collected_steps)})

    try:
        if react_runner is None or callbacks_factory is None:
            raise RuntimeError(
                "subagent runtime requires the parent ReAct runner dependency"
            )

        outcome = react_runner(
            messages=messages,
            servers=servers,
            log_prefix="SUBAGENT",
            max_steps=steps_budget,
            on_log=on_log,
            pause_on_risky=pause_on_risky,
            permission_mode=sub_permission,
            model_id=model_id,
            workspace_path=workspace_path,
            check_cancelled=check_cancelled,
            get_skill_invocations=get_skill_invocations,
            exclude_builtin_tools=frozenset({
                "delegate_subtask", "ask_user_question", "propose_plan",
            }),
            callbacks=callbacks_factory(
                on_tool_step=on_tool_step,
                on_assistant_delta=on_assistant_delta,
                on_assistant_seal=on_assistant_seal,
                on_assistant_reset=on_assistant_reset,
            ),
        )
    except Exception as exc:
        partial = partial_output()
        if partial:
            # Publish before cancellation propagates. The parent Runner seals
            # this still-running card with the actual interrupted lifecycle.
            emit({"summary": partial})
        # Cancellation belongs to the parent; never convert it into a normal
        # child result and let the parent schedule another tool.
        if check_cancelled is not None:
            check_cancelled()
        failed = {
            **card,
            "status": "failed",
            "summary": partial or str(exc),
            "error": str(exc),
        }
        emit(failed)
        return failed

    output = (outcome.output or "").strip()
    tool_steps = _brief_tool_steps(collected_steps)
    stop_reason = (outcome.run_stats or {}).get("stop_reason")
    if outcome.approval_required:
        stop_reason = "approval_required"
        output = "子任务需要主对话确认，尚未完成；请在主对话中处理确认后继续。"
    failed = bool(stop_reason) or output.startswith("Error executing tool") or output.startswith(
        "Agent task hit maximum"
    )
    if failed and not output:
        output = f"Subagent did not complete: {stop_reason or 'missing summary'}."
    status = "failed" if failed else "done"
    # A card's folded presentation must not truncate evidence delivered to the
    # parent. Request/retention limits remain owned by tool_result.py.
    summary = (partial_output() if failed else "") or output or ("Completed" if status == "done" else "Failed")
    result = {
        **card,
        "status": status,
        "summary": summary,
        "toolSteps": tool_steps,
    }
    if status == "failed":
        result["error"] = output
        result["stop_reason"] = stop_reason
    emit(result)
    return result


def delegate_result_json(card: dict[str, Any]) -> str:
    payload = {
        "id": card.get("id"),
        "parentToolCallId": card.get("parentToolCallId"),
        "type": card.get("type"),
        "title": card.get("title"),
        "status": card.get("status"),
        "summary": card.get("summary"),
        "tool_steps": card.get("toolSteps") or [],
        "error": card.get("error"),
        "stop_reason": card.get("stop_reason"),
    }
    return json.dumps(payload, ensure_ascii=False)
