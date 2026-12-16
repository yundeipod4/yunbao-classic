"""Sole-owner lifecycle for chat turns and cancellable workflow refinement.

The runner owns canonical state transitions.  Model/CLI routing is injected as
an execution dependency and Yunbao product projections are fail-soft hooks.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any, Literal, Protocol

from src.chat_message_blocks import (
    BlockLifecycle,
    attach_semantic_message_blocks,
    build_semantic_message_blocks,
    build_semantic_payload_block,
    interaction_receipt_payload,
    replace_interaction_receipt,
    strip_message_compatibility_aliases,
)
from src.chat_queue import QueuedChatMessage
from src.compaction import CompactionError
from src.hybrid_concurrency import HybridPlainChatRejected
from src.session_titles import clean_title_fragment

State = dict[str, Any]
logger = logging.getLogger(__name__)


class ExpertSelectionError(ValueError):
    """A new submission cannot use the requested role; no User was persisted."""


class ContinuationUnavailableError(ValueError):
    """Continue cannot bypass an active turn, human gate, or changed queue."""


_TOOL_STEP_KINDS = {"read", "fetch", "search", "list", "edit", "execute", "other"}
_TOOL_STEP_STATUSES = {"running", "completed", "failed", "awaiting", "cancelled"}


@contextmanager
def _bind_run_shell_context(request: "ChatTurnRequest"):
    """Bind command ownership to the run before adapters enter worker threads."""
    from pathlib import Path

    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.foreground_shell import (
        bind_foreground_context,
        release_foreground_context,
    )
    from src.workspace import (
        bind_effective_workspace_root,
        release_effective_workspace_root,
    )

    context = {
        "run_id": request.run_id,
        "workspace_id": request.workspace_id,
        "workspace_path": request.workspace_path,
    }
    bg_token = bind_bg_job_context(context)
    foreground_token = bind_foreground_context(context)
    workspace_token = bind_effective_workspace_root(
        Path(request.workspace_path) if request.workspace_path else None
    )
    try:
        yield
    finally:
        release_effective_workspace_root(workspace_token)
        release_foreground_context(foreground_token)
        release_bg_job_context(bg_token)


def _tool_step_kind(tool_name: str) -> str:
    normalized = tool_name.rsplit("__", 1)[-1].replace("-", "_").lower()
    if any(token in normalized for token in ("read", "open", "view")):
        return "read"
    if any(token in normalized for token in ("fetch", "browser", "web")):
        return "fetch"
    if any(token in normalized for token in ("search", "find")):
        return "search"
    if "list" in normalized:
        return "list"
    if any(
        token in normalized
        for token in ("write", "edit", "patch", "apply", "create", "delete")
    ):
        return "edit"
    if any(
        token in normalized for token in ("run", "shell", "command", "terminal", "exec")
    ):
        return "execute"
    return "other"


def _companion_progress(state: State, turn_id: str) -> State:
    """Derive a privacy-safe display snapshot from committed runner fields."""
    phase = state.get("chat_delivery_phase")
    if phase not in ("model", "tools", "settling"):
        phase = "executing"
    steps = state.get("pending_tool_steps")
    for step in reversed(steps if isinstance(steps, list) else []):
        if not isinstance(step, dict):
            continue
        if step.get("status") == "awaiting":
            phase = "waiting"
            break
        if step.get("status") == "running":
            kind = step.get("kind")
            phase = kind if isinstance(kind, str) and kind in _TOOL_STEP_KINDS and kind != "other" else "tools"
            break
    result: State = {"phase": phase}
    todos = state.get("agent_todos")
    writers = state.get("agent_todo_turn_ids")
    # Match the Dock's completed/total ratio. Hide an entirely historical
    # list until the current execution actually writes to it.
    if isinstance(writers, dict) and isinstance(todos, list) and todos:
        rows = [item for item in todos if isinstance(item, dict)]
        if any(isinstance(item.get("id"), str) and writers.get(item["id"]) == turn_id for item in rows):
            result.update(completed=sum(item.get("status") == "completed" for item in rows), total=len(rows))
    return result


def _canonical_tool_step(step: State) -> State:
    """Normalize runtime and legacy ToolStep payloads at the Runner boundary."""
    tool = str(step.get("tool") or step.get("name") or "tool")
    raw_kind = str(step.get("kind") or "")
    raw_status = str(step.get("status") or "running")
    canonical: State = {
        "id": str(step.get("id") or f"tool_{uuid.uuid4().hex[:10]}"),
        "kind": raw_kind if raw_kind in _TOOL_STEP_KINDS else _tool_step_kind(tool),
        "tool": tool,
        "status": raw_status if raw_status in _TOOL_STEP_STATUSES else "running",
        "title": str(step.get("title") or tool),
    }
    arguments = step.get("arguments")
    if isinstance(arguments, dict):
        canonical["arguments"] = dict(arguments)
    step_index = step.get("stepIndex", step.get("step_index"))
    if isinstance(step_index, int):
        canonical["stepIndex"] = step_index
    detail = str(step.get("detail") or "").strip()
    if detail:
        canonical["detail"] = detail
    if isinstance(step.get("fileDiff"), dict):
        canonical["fileDiff"] = dict(step["fileDiff"])
    if isinstance(step.get("verificationReport"), dict):
        canonical["verificationReport"] = dict(step["verificationReport"])
    if isinstance(step.get("diffSummary"), dict):
        canonical["diffSummary"] = dict(step["diffSummary"])
    if isinstance(step.get("executionTiming"), dict):
        canonical["executionTiming"] = dict(step["executionTiming"])
    if isinstance(step.get("skillRead"), dict):
        canonical["skillRead"] = dict(step["skillRead"])
    if isinstance(step.get("mcpResult"), dict):
        canonical["mcpResult"] = dict(step["mcpResult"])
    if isinstance(step.get("result"), dict):
        canonical["result"] = dict(step["result"])
    after_block_id = str(
        step.get("afterBlockId") or step.get("after_block_id") or ""
    ).strip()
    if after_block_id:
        canonical["afterBlockId"] = after_block_id
    return canonical


def _worktree_status_patch(state: State) -> State:
    info = state.get("worktree_isolation")
    base_path = str(state.get("workspace_path") or "").strip()
    if not isinstance(info, dict) or not info.get("enabled") or not base_path:
        return {}
    try:
        from pathlib import Path

        from src.worktree_isolation import describe_worktree

        return {"worktree_isolation": describe_worktree(dict(info), Path(base_path))}
    except Exception:
        # A status refresh must not replace an otherwise valid model result.
        return {}


class ChatTransport(Protocol):
    async def state_patch(self, patch: State) -> None: ...

    async def message(self, message: State) -> None: ...

    async def log(self, line: str) -> None: ...

    async def human_required(self, payload: State) -> None: ...

    async def error(self, *, code: str, message: str) -> None: ...


class ChatHooks(Protocol):
    def commit(self, run_id: str, state: State, **kwargs: Any) -> None: ...

    def start_activity(self, **kwargs: Any) -> None: ...

    def progress_activity(self, **kwargs: Any) -> None: ...

    def finish_activity(self, **kwargs: Any) -> None: ...

    def finish(self, run_id: str, **kwargs: Any) -> None: ...


@dataclass(frozen=True, slots=True)
class ChatTurnRequest:
    run_id: str
    text: str
    agent_id: str | None = None
    model_id: str | None = None
    model_snapshot: State | None = None
    client_message_id: str | None = None
    scenario: str | None = None
    continue_from: str | None = None
    handoff_summary: str | None = None
    goal_objective: str | None = None
    task_note_materials: list[State] = field(default_factory=list)
    source_client_message_ids: list[str] = field(default_factory=list)
    source_prompts: list[State] = field(default_factory=list)
    workspace_id: str = ""
    workspace_path: str = ""
    persist_user: bool = True
    pool_resume: bool = False
    approval_resume: State | None = None
    activity_model: str | None = None
    activity_engine: str | None = None
    expert_snapshot: State | None = None
    skill_invocations: tuple[str, ...] = ()
    queued_message_id: str | None = None
    automatic_queue: bool = False

    @classmethod
    def from_queued(cls, run_id: str, item: QueuedChatMessage) -> "ChatTurnRequest":
        return cls(
            run_id=run_id,
            text=item.text,
            agent_id=item.agent_id,
            expert_snapshot=item.expert_snapshot,
            skill_invocations=item.skill_invocations,
            model_id=item.model_id,
            model_snapshot=deepcopy(item.model_snapshot),
            client_message_id=item.client_message_id,
            queued_message_id=item.client_message_id,
            persist_user=item.persist_user,
            scenario=item.scenario,
            continue_from=item.continue_from,
            handoff_summary=item.handoff_summary,
            goal_objective=item.goal_objective,
            task_note_materials=item.task_note_materials,
            source_client_message_ids=item.source_client_message_ids,
            source_prompts=item.source_prompts,
        )


class PoolAdmissionRequired(HybridPlainChatRejected):
    """Carry the actually rejected turn across recursive FIFO draining."""

    def __init__(self, request: ChatTurnRequest, message: str) -> None:
        super().__init__("pool_full", message)
        self.request = request


@dataclass(frozen=True, slots=True)
class ChatExecutionResult:
    reply_text: str
    agent_label: str
    runtime_engine: str = ""
    logs: tuple[str, ...] = ()
    files_changed: tuple[str, ...] = ()
    approval_required: State | None = None
    raw_output: str | None = None
    output_events: tuple[State, ...] = ()
    cli_session_id: str | None = None
    shell_recovered: bool = False
    state_patch: State | None = None
    assistant_fields: State | None = None
    assistant_blocks: tuple[State, ...] = ()


ExecuteTurn = Callable[
    [ChatTurnRequest, State, "RunnerLifecycleEvents"],
    Awaitable[ChatExecutionResult],
]


@dataclass(frozen=True, slots=True)
class ChatRunnerDependencies:
    load_state: Callable[[str], State]
    store_state: Callable[[str, State], None]
    execute: ExecuteTurn
    hooks: ChatHooks
    resolve_workspace: Callable[[str], State]
    conversation_scope: Callable[[str], str] = lambda _run_id: "task"
    finalize_state: Callable[[str, State, str | None], Awaitable[State]] | None = None
    interrupt: Callable[[str], Awaitable[None]] | None = None
    capture_model: Callable[[ChatTurnRequest], State | None] | None = None
    checkpoint_progress: Callable[[str, State], Any] | None = None
    before_turn: Callable[[str], None] | None = None
    after_turn: Callable[[str, State], None] | None = None


def _message(agent: str, text: str, *, message_id: str | None = None) -> State:
    return {
        "id": message_id or f"msg_{uuid.uuid4().hex[:10]}",
        "agent": agent,
        "text": text,
        "timestamp": datetime.now(UTC).isoformat(),
    }


def _visible_agent_label(state: State) -> str:
    """Resolve the provider-authored message owner, never a control-plane role."""
    hidden_roles = {"User", "System", "Supervisor", "Orchestrator", "Evaluator"}
    active = str(state.get("active_agent") or "").strip()
    if active and active not in hidden_roles:
        return active
    for raw in reversed(list(state.get("messages") or [])):
        if not isinstance(raw, dict):
            continue
        candidate = str(raw.get("agent") or "").strip()
        if candidate and candidate not in hidden_roles:
            return candidate
    return "云宝助手"


def _interaction_message(
    agent_label: str,
    payload: State,
    *,
    interaction: str,
    lifecycle: BlockLifecycle,
) -> State:
    message = _message(agent_label, "")
    message["contentBlocks"] = [
        build_semantic_payload_block(
            owner_id=str(message["id"]),
            seq=0,
            suffix=interaction,
            kind="interaction-receipt",
            payload=payload,
            lifecycle=lifecycle,
            interaction=("question" if interaction == "question" else "plan"),
        )
    ]
    return attach_semantic_message_blocks(message, lifecycle=lifecycle)


def _approval_kind(approval: State) -> str:
    explicit = str(approval.get("kind") or "").strip().lower()
    if explicit in {"plan", "question"}:
        return explicit
    from src.builtin_tools import (
        is_ask_user_question_tool,
        is_propose_plan_tool,
    )

    tool_name = str(approval.get("func_name") or "")
    if is_propose_plan_tool(tool_name):
        return "plan"
    if is_ask_user_question_tool(tool_name):
        return "question"
    return "tool"


def _approval_pause_message(approval: State, agent_label: str) -> State | None:
    kind = _approval_kind(approval)
    arguments = dict(approval.get("func_args") or {})
    if kind == "plan":
        from src.builtin_tools import normalize_plan_args

        plan = normalize_plan_args(arguments)
        card: State = {
            "title": plan["title"],
            "steps": plan["steps"],
            "kind": "plan_review",
            "status": "pending",
            "toolCallId": str(approval.get("step_id") or approval.get("tool_call_id") or ""),
        }
        if plan["summary"]:
            card["summary"] = plan["summary"]
        return _interaction_message(
            agent_label,
            card,
            interaction="plan",
            lifecycle="awaiting",
        )
    if kind == "question":
        from src.builtin_tools import normalize_question_args

        question = normalize_question_args(arguments)
        questions = []
        for item in question["questions"]:
            card_item = {
                "id": item["id"],
                "question": item["question"],
                "options": item["options"],
                "multiSelect": item["multi_select"],
                "allowOther": item["allow_other"],
            }
            if item.get("header"):
                card_item["header"] = item["header"]
            if item.get("body"):
                card_item["body"] = item["body"]
            if item.get("other_label"):
                card_item["otherLabel"] = item["other_label"]
            questions.append(card_item)
        return _interaction_message(
            agent_label,
            {
                "questionId": str(approval.get("step_id") or approval.get("tool_call_id") or ""),
                "question": question["question"],
                "options": question["options"],
                "questions": questions,
                "status": "pending",
                "allowCustom": question["allow_custom"],
            },
            interaction="question",
            lifecycle="awaiting",
        )
    from src.approval_cards import tool_approval_card

    card = tool_approval_card(approval)
    return (
        _interaction_message(
            agent_label,
            card,
            interaction="plan",
            lifecycle="awaiting",
        )
        if card
        else None
    )


def _find_pending_approval_receipt(
    messages: list[State], approval: State, kind: str,
) -> tuple[int, State, State] | None:
    interaction = "plan" if kind in {"plan", "tool"} else "question"
    identity_key = "toolCallId" if interaction == "plan" else "questionId"
    step_id = str(approval.get("step_id") or "")
    expected = step_id or str(approval.get("tool_call_id") or "")
    legacy = None
    count = 0
    for index in range(len(messages) - 1, -1, -1):
        candidate = messages[index]
        card = interaction_receipt_payload(candidate, interaction=interaction)
        if not isinstance(card, dict) or card.get("status") != "pending":
            continue
        identity = str(card.get(identity_key) or "")
        count += 1
        if step_id and identity == step_id:
            return index, candidate, card
        if identity and (step_id or identity != expected):
            continue
        if interaction == "plan" and (kind == "plan") != (card.get("kind", "plan_review") == "plan_review"):
            continue
        # Older paused workflows saved a single pending card without a step ID.
        if count == 1:
            legacy = index, candidate, card
    return legacy if count == 1 else None


def _patch_pending_approval_card(
    messages: list[State],
    approval: State,
    *,
    kind: str,
    status: str,
    note: str | None = None,
    step_comments: list[str] | None = None,
    selected: State | None = None,
) -> list[State]:
    receipt = _find_pending_approval_receipt(messages, approval, kind)
    if receipt is None:
        return messages
    index, candidate, card = receipt
    candidate = attach_semantic_message_blocks(dict(candidate), lifecycle="awaiting")
    interaction = "question" if kind == "question" else "plan"
    next_card = {**card, "status": status}
    if note:
        next_card["note"] = note
    if step_comments is not None:
        next_card["stepComments"] = list(step_comments)
    if selected:
        if isinstance(selected.get("answers"), dict):
            next_card["answers"] = dict(selected["answers"])
        else:
            next_card["selectedId"] = str(selected.get("id") or "")
            next_card["selectedLabel"] = str(selected.get("label") or "")
    next_message = {
        **candidate,
        "contentBlocks": replace_interaction_receipt(
            candidate["contentBlocks"], interaction=interaction, payload=next_card,
            lifecycle="cancelled" if status == "cancelled" else "sealed",
        ),
    }
    updated = list(messages)
    updated[index] = next_message
    return updated


@dataclass(frozen=True, slots=True)
class ApprovalDecisionTransition:
    action: str
    kind: str
    messages: list[State]
    chat_messages: list[State]
    func_args: State
    approve_for_session: bool = False
    rejection_reason: str = ""


def project_approval_decision(
    messages: list[State],
    pending: State,
    *,
    decision: str,
    instructions: str,
) -> ApprovalDecisionTransition:
    """Project Plan/Question/tool decisions once for every conversation entry path."""
    kind = _approval_kind(pending)
    normalized = (decision or "").strip().lower()
    approve_for_session = normalized in {"approve", "approve_session"}
    if normalized in {"approve_once", "approve_session"}:
        normalized = "approve"
    if normalized == "retry":
        normalized = "revise"
    if kind == "question" and normalized == "revise":
        normalized = "approve"

    projected_messages = list(messages)
    chat_messages = [
        dict(item)
        for item in pending.get("chat_messages") or []
        if isinstance(item, dict)
    ]
    func_args = dict(pending.get("func_args") or {})

    if kind == "plan" and normalized == "revise":
        from src.plan_revise import (
            align_step_comments,
            format_plan_feedback,
            parse_plan_revise_instructions,
        )

        note, annotations = parse_plan_revise_instructions(instructions)
        receipt = _find_pending_approval_receipt(projected_messages, pending, "plan")
        pending_card = receipt[2] if receipt is not None else func_args
        steps = [str(item) for item in pending_card.get("steps") or []]
        step_comments = align_step_comments(steps, annotations)
        feedback = format_plan_feedback(note, annotations) or "(no comments)"
        projected_messages = _patch_pending_approval_card(
            projected_messages,
            pending,
            kind="plan",
            status="revised",
            note=feedback,
            step_comments=step_comments,
        )
        chat_messages.append(
            {
                "role": "tool",
                "tool_call_id": str(pending.get("tool_call_id") or ""),
                "content": (
                    "User requested changes to the plan before approval.\n"
                    f"Feedback:\n{feedback}\n"
                    "Call propose_plan again with a revised title and steps. "
                    "Do not edit files until the new plan is approved."
                ),
            }
        )
        # The user replaced the plan, so the rest of that original batch must
        # not execute. Still close every declared call before the next request.
        answered = set()
        for message in reversed(chat_messages):
            if message.get("role") == "tool":
                answered.add(message.get("tool_call_id"))
            elif message.get("role") == "assistant":
                for call in message.get("tool_calls") or []:
                    if call.get("id") not in answered:
                        chat_messages.append({
                            "role": "tool", "tool_call_id": call["id"],
                            "content": "Cancelled; not executed because the user requested a revised plan.",
                        })
                break
        return ApprovalDecisionTransition(
            action="resume_revision",
            kind=kind,
            messages=projected_messages,
            chat_messages=chat_messages,
            func_args=func_args,
        )

    if normalized != "approve":
        feedback_note = (
            instructions.strip()
            if kind == "tool" and normalized == "revise"
            else ""
        )
        if kind in {"plan", "question", "tool"}:
            projected_messages = _patch_pending_approval_card(
                projected_messages,
                pending,
                kind=kind,
                status="cancelled",
                note=feedback_note or None,
            )
        reason = (
            "Plan cancelled by supervisor."
            if kind == "plan"
            else (
                "Question cancelled by supervisor."
                if kind == "question"
                else (
                    "MCP tool call rejected by supervisor. "
                    f"Feedback: {feedback_note}"
                    if feedback_note
                    else "MCP tool call rejected by supervisor."
                )
            )
        )
        return ApprovalDecisionTransition(
            action="reject",
            kind=kind,
            messages=projected_messages,
            chat_messages=chat_messages,
            func_args=func_args,
            rejection_reason=reason,
        )

    if kind == "question":
        from src.builtin_tools import parse_question_selection

        selected = parse_question_selection(instructions, func_args)
        func_args["selected"] = selected
        projected_messages = _patch_pending_approval_card(
            projected_messages,
            pending,
            kind="question",
            status="answered",
            selected=selected,
        )
    elif kind == "plan":
        projected_messages = _patch_pending_approval_card(
            projected_messages,
            pending,
            kind="plan",
            status="approved",
        )
    else:
        projected_messages = _patch_pending_approval_card(
            projected_messages,
            pending,
            kind="tool",
            status="approved",
        )

    return ApprovalDecisionTransition(
        action="resume_approved",
        kind=kind,
        messages=projected_messages,
        chat_messages=chat_messages,
        func_args=func_args,
        approve_for_session=approve_for_session,
    )


class EngineLifecycleProjector:
    """Translate provider callbacks into the canonical Runner lifecycle order."""

    def __init__(
        self,
        emit_lifecycle: Callable[[str, Any], Awaitable[None]],
    ) -> None:
        self._emit_lifecycle = emit_lifecycle
        self._reasoning_draft = ""
        self._saw_text_delta = False
        self._text_since_tool = False
        self._tool_ids: set[str] = set()
        self._lock = asyncio.Lock()

    async def reasoning_delta(self, delta: str) -> None:
        if not delta:
            return
        async with self._lock:
            self._reasoning_draft += delta
            await self._emit_lifecycle("reasoning", self._reasoning_draft)

    async def text_delta(self, delta: str) -> None:
        if not delta:
            return
        async with self._lock:
            self._saw_text_delta = True
            self._text_since_tool = True
            await self._emit_lifecycle("assistant_delta", delta)

    async def text_reset(self) -> None:
        async with self._lock:
            self._reasoning_draft = ""
            self._saw_text_delta = False
            self._text_since_tool = False
            self._tool_ids.clear()
            await self._emit_lifecycle("hybrid_projection_reset", None)

    async def tool_step(self, step: State) -> None:
        async with self._lock:
            step_id = str(step.get("id") or "").strip()
            is_new = bool(step_id) and step_id not in self._tool_ids
            if is_new and self._text_since_tool:
                await self._emit_lifecycle("assistant_seal", "narration")
            if is_new:
                self._tool_ids.add(step_id)
                self._reasoning_draft = ""
                self._text_since_tool = False
            await self._emit_lifecycle("tool_step", dict(step))

    async def finish(self) -> None:
        async with self._lock:
            if self._saw_text_delta:
                await self._emit_lifecycle("assistant_seal", "answer")


class RunnerLifecycleEvents:
    """Typed callbacks that project ReAct events into the current run state."""

    _STREAM_LIFECYCLES = {
        "started",
        "delta",
        "awaiting",
        "sealed",
        "failed",
        "cancelled",
    }

    @classmethod
    def _normalize_stream_blocks(cls, blocks: list[State]) -> list[State]:
        """Keep cumulative live blocks on the same identity/lifecycle contract as seal."""

        normalized: list[State] = []
        for seq, raw in enumerate(blocks):
            block = dict(raw)
            block["seq"] = seq
            candidate = str(block.get("lifecycle") or "")
            if block.get("kind") == "tool":
                lifecycle = (
                    candidate
                    if candidate in cls._STREAM_LIFECYCLES
                    else ("sealed" if bool(block.get("sealed")) else "started")
                )
            elif bool(block.get("sealed")):
                lifecycle = (
                    candidate if candidate in {"failed", "cancelled"} else "sealed"
                )
            else:
                lifecycle = (
                    candidate
                    if candidate in {"started", "delta", "awaiting"}
                    else "delta"
                )
            block["lifecycle"] = lifecycle
            normalized.append(block)
        return normalized

    @staticmethod
    def _tool_stream_lifecycle(step: State) -> BlockLifecycle:
        status = str(step.get("status") or "running").strip().lower()
        if status == "awaiting":
            return "awaiting"
        if status == "failed":
            return "failed"
        if status == "cancelled":
            return "cancelled"
        if status == "completed":
            return "sealed"
        return "started"

    def __init__(
        self,
        apply_patch: Callable[[State], Awaitable[bool | None]],
        *,
        workspace_path: str = "",
        assistant_stream: State | None = None,
        tool_steps: list[State] | None = None,
        turn_id: str = "",
        sealed_tool_ids: frozenset[str] = frozenset(),
    ) -> None:
        self._apply_patch = apply_patch
        self._sealed_tool_ids = set(sealed_tool_ids)
        self._workspace_path = workspace_path
        self._changed_paths: list[str] = []
        self._todo_changed = False
        self._question_changed = False
        self.stop_reason: str | None = None
        self.stop_message: str | None = None
        initial_blocks = self._normalize_stream_blocks(
            [
                dict(item)
                for item in (assistant_stream or {}).get("blocks") or []
                if isinstance(item, dict)
            ]
        )
        initial_tool_steps = [
            dict(item) for item in tool_steps or [] if isinstance(item, dict)
        ]
        self._hybrid_stream_checkpoint = [dict(item) for item in initial_blocks]
        self._hybrid_tool_steps_checkpoint = [
            dict(item) for item in initial_tool_steps
        ]
        self._turn_id = str(
            (assistant_stream or {}).get("turn_id") or turn_id
        ).strip() or f"turn_{uuid.uuid4().hex[:12]}"
        self._assistant_stream: State = {
            "turn_id": self._turn_id,
            "last_seq": int((assistant_stream or {}).get("last_seq") or 0),
            "blocks": initial_blocks,
            **({"segment_id": assistant_stream["segment_id"]}
               if assistant_stream and assistant_stream.get("segment_id") else {}),
            "block_offset": int((assistant_stream or {}).get("block_offset") or 0),
        }
        if (assistant_stream or {}).get("execution_steps") is not None:
            self._assistant_stream["execution_steps"] = assistant_stream["execution_steps"]
        active_block = (
            initial_blocks[-1]
            if (
                initial_blocks
                and initial_blocks[-1].get("kind") != "tool"
                and not bool(initial_blocks[-1].get("sealed"))
            )
            else None
        )
        self._active_assistant_block_id = str(
            (active_block or {}).get("block_id") or ""
        )
        self._tool_anchor_block_id = next(
            (
                str(block.get("block_id") or "")
                for block in reversed(initial_blocks)
                if block.get("kind") in {"narration", "thinking"}
                and str(block.get("block_id") or "")
            ),
            "",
        )
        self._tool_anchors = {
            str(step.get("id")): str(step.get("afterBlockId"))
            for step in initial_tool_steps
            if str(step.get("id") or "") and str(step.get("afterBlockId") or "")
        }
        self._last_tool_step_id = next(
            (
                str(step.get("id") or "")
                for step in reversed(initial_tool_steps)
                if str(step.get("id") or "")
            ),
            "",
        )
        self._assistant_stream_lock = asyncio.Lock()

    @classmethod
    def from_state(
        cls,
        apply_patch: Callable[[State], Awaitable[bool | None]],
        state: State,
        *,
        workspace_path: str = "",
    ) -> "RunnerLifecycleEvents":
        """Create the canonical lifecycle projection from a persisted run snapshot."""
        stream = state.get("assistant_stream")
        return cls(
            apply_patch,
            workspace_path=workspace_path
            or str(state.get("workspace_path") or "").strip(),
            assistant_stream=dict(stream) if isinstance(stream, dict) else None,
            tool_steps=[
                dict(item)
                for item in state.get("pending_tool_steps") or []
                if isinstance(item, dict)
            ],
        )

    @staticmethod
    def reset_state_patch(turn_id: str = "") -> State:
        """Reset only ephemeral per-turn projection state, never persisted history."""
        stream: State = {"last_seq": 0, "blocks": []}
        if turn_id.strip():
            stream["turn_id"] = turn_id.strip()
        return {
            "pending_tool_steps": [],
            "chat_steer_available": False,
            "chat_delivery_phase": None,
            "pending_model_requests": None,
            "pending_subtasks": [],
            "assistant_stream": stream,
        }

    @staticmethod
    def reset_state_patch_for_state(state: State) -> State:
        """Preserve the active turn barrier without leaking stream ownership."""
        stream = state.get("assistant_stream")
        turn_id = (
            str(stream.get("turn_id") or "")
            if isinstance(stream, dict)
            else ""
        )
        return RunnerLifecycleEvents.reset_state_patch(turn_id)

    @property
    def turn_id(self) -> str:
        return self._turn_id

    @property
    def segment_id(self) -> str:
        return str(self._assistant_stream.get("segment_id") or self.turn_id)

    @property
    def changed_paths(self) -> tuple[str, ...]:
        return tuple(self._changed_paths)

    @property
    def todo_changed(self) -> bool:
        return self._todo_changed

    @property
    def question_changed(self) -> bool:
        return self._question_changed

    async def emit(self, kind: str, payload: Any) -> None:
        """Single typed dispatcher shared by every product message entry path."""
        if kind == "reasoning":
            await self.reasoning(str(payload or ""))
        elif kind == "assistant_delta":
            await self.assistant_delta(str(payload or ""))
        elif kind == "assistant_seal":
            await self.seal_assistant_block(str(payload or "answer"))
        elif kind == "assistant_reset":
            await self.reset_assistant_draft()
        elif kind == "loop_step":
            await self.loop_step(payload)
        elif kind == "hybrid_projection_reset":
            await self.reset_hybrid_projection()
        elif kind == "tool_step" and isinstance(payload, dict):
            await self.tool_step(payload)
        elif kind == "files_changed":
            await self.files_changed([str(item) for item in payload or []])
        elif kind == "todo" and isinstance(payload, dict):
            items = payload.get("todos") or payload.get("items") or [payload]
            await self.todo(
                [dict(item) for item in items if isinstance(item, dict)],
                merge=bool(payload.get("merge")),
            )
        elif kind == "goal" and isinstance(payload, dict):
            await self.goal(payload)
        elif kind == "question" and isinstance(payload, dict):
            await self.question(payload)
        elif kind == "verification" and isinstance(payload, dict):
            await self.verification(payload)
        elif kind == "diff" and isinstance(payload, dict):
            await self.diff(payload)
        elif kind == "diagnostics" and isinstance(payload, dict):
            await self.diagnostics(payload)
        elif kind == "run_stats" and isinstance(payload, dict):
            await self.run_stats(payload)
        elif kind == "chat_steer_available" and isinstance(payload, bool):
            await self._apply_patch({"chat_steer_available": payload})
        elif kind == "chat_delivery_phase" and payload in (None, "executing", "model", "tools", "settling"):
            await self._apply_patch({"chat_delivery_phase": payload})
        elif kind == "subtask" and isinstance(payload, dict):
            await self.subtask(payload)
        elif kind == "background_job" and isinstance(payload, dict):
            await self.background_job(payload)

    def _next_assistant_block_id(self, blocks: list[State]) -> str:
        sequence = (int(self._assistant_stream.get("block_offset") or 0)
                    + sum(1 for block in blocks if block.get("kind") != "tool") + 1)
        return f"assistant-block-{sequence}"

    async def reasoning(self, text: str) -> None:
        async with self._assistant_stream_lock:
            previous = self._assistant_stream["blocks"]
            if (self._active_assistant_block_id and previous
                    and previous[-1].get("kind") == "thinking"
                    and previous[-1].get("text") == text):
                return
            blocks = [dict(item) for item in self._assistant_stream["blocks"]]
            active = blocks[-1] if self._active_assistant_block_id and blocks else None
            if active is not None and active.get("kind") == "thinking":
                active["text"] = text
            else:
                if active is not None:
                    active["kind"] = "narration"
                    active["sealed"] = True
                self._active_assistant_block_id = self._next_assistant_block_id(blocks)
                blocks.append(
                    {
                        "block_id": self._active_assistant_block_id,
                        "kind": "thinking",
                        "text": text,
                        "sealed": False,
                    }
                )
            await self._publish_assistant_stream(blocks)

    async def assistant_delta(self, text: str) -> None:
        """Append a real provider delta to the one canonical ordered stream."""
        if not text:
            return
        async with self._assistant_stream_lock:
            blocks = [dict(item) for item in self._assistant_stream["blocks"]]
            if (
                self._active_assistant_block_id
                and blocks
                and blocks[-1].get("kind") == "thinking"
            ):
                blocks[-1]["sealed"] = True
                self._active_assistant_block_id = ""
            if not self._active_assistant_block_id:
                self._active_assistant_block_id = self._next_assistant_block_id(blocks)
                blocks.append(
                    {
                        "block_id": self._active_assistant_block_id,
                        "kind": "provisional",
                        "text": "",
                        "sealed": False,
                    }
                )
            blocks[-1]["text"] = str(blocks[-1].get("text") or "") + text
            await self._publish_assistant_stream(blocks)

    async def _publish_assistant_stream(
        self,
        blocks: list[State],
        *,
        extra_patch: State | None = None,
    ) -> None:
        blocks = self._normalize_stream_blocks(blocks)
        sequence = int(self._assistant_stream.get("last_seq") or 0) + 1
        self._assistant_stream = {
            **self._assistant_stream,
            "turn_id": self._turn_id,
            "last_seq": sequence,
            "blocks": blocks,
        }
        patch: State = {
            "assistant_stream": {
                **self._assistant_stream,
                "blocks": [dict(item) for item in blocks],
            },
        }
        if extra_patch:
            patch.update(extra_patch)
        await self._apply_patch(patch)

    async def loop_step(self, step: int) -> None:
        """Publish the executor's current one-based loop position, not tool count."""
        async with self._assistant_stream_lock:
            self._assistant_stream["execution_steps"] = step
            await self._publish_assistant_stream(self._assistant_stream["blocks"])

    async def seal_assistant_block(self, kind: str) -> None:
        async with self._assistant_stream_lock:
            if not self._active_assistant_block_id:
                return
            blocks = [dict(item) for item in self._assistant_stream["blocks"]]
            blocks[-1]["kind"] = "answer" if kind == "answer_fragment" else kind
            if kind == "answer_fragment":
                blocks[-1]["continues"] = True
            blocks[-1]["sealed"] = True
            await self._publish_assistant_stream(blocks)
            self._tool_anchor_block_id = (
                self._active_assistant_block_id if kind == "narration" else ""
            )
            self._active_assistant_block_id = ""

    async def reset_assistant_draft(self) -> None:
        """Discard an empty/invalid model pass without disturbing sealed blocks."""
        async with self._assistant_stream_lock:
            blocks = [dict(item) for item in self._assistant_stream["blocks"]]
            if self._active_assistant_block_id and blocks:
                blocks.pop()
            self._active_assistant_block_id = ""
            await self._publish_assistant_stream(blocks)

    async def reset_hybrid_projection(self) -> None:
        """Restore the pre-attempt stream/tool checkpoint before legacy fallback."""
        async with self._assistant_stream_lock:
            blocks = [dict(item) for item in self._hybrid_stream_checkpoint]
            tool_steps = [dict(item) for item in self._hybrid_tool_steps_checkpoint]
            active_block = (
                blocks[-1]
                if (
                    blocks
                    and blocks[-1].get("kind") != "tool"
                    and not bool(blocks[-1].get("sealed"))
                )
                else None
            )
            self._active_assistant_block_id = str(
                (active_block or {}).get("block_id") or ""
            )
            self._tool_anchor_block_id = next(
                (
                    str(block.get("block_id") or "")
                    for block in reversed(blocks)
                    if block.get("kind") in {"narration", "thinking"}
                    and str(block.get("block_id") or "")
                ),
                "",
            )
            self._tool_anchors = {
                str(step.get("id")): str(step.get("afterBlockId"))
                for step in tool_steps
                if str(step.get("id") or "")
                and str(step.get("afterBlockId") or "")
            }
            self._last_tool_step_id = next(
                (
                    str(step.get("id") or "")
                    for step in reversed(tool_steps)
                    if str(step.get("id") or "")
                ),
                "",
            )
            await self._publish_assistant_stream(
                blocks,
                extra_patch={"pending_tool_steps": tool_steps},
            )

    async def active_agent(self, name: str) -> None:
        await self._apply_patch({"active_agent": name})

    async def tool_step(self, step: State) -> None:
        async with self._assistant_stream_lock:
            blocks = [dict(item) for item in self._assistant_stream["blocks"]]
            sealed_thinking = False
            if (
                self._active_assistant_block_id
                and blocks
                and blocks[-1].get("kind") == "thinking"
            ):
                blocks[-1]["sealed"] = True
                self._tool_anchor_block_id = self._active_assistant_block_id
                self._active_assistant_block_id = ""
                sealed_thinking = True
            projected = dict(step)
            if isinstance(projected.get("result"), dict):
                projected["result"] = {
                    **projected["result"], "turnId": self._assistant_stream["turn_id"],
                }
            step_id = str(projected.get("id") or "").strip()
            if step_id:
                self._last_tool_step_id = step_id
            if step_id in self._sealed_tool_ids:
                await self._apply_patch({"__tool_step__": projected})
                return
            explicit_anchor = str(
                projected.get("afterBlockId")
                or projected.get("after_block_id")
                or ""
            ).strip()
            anchor = explicit_anchor or self._tool_anchors.get(step_id, "")
            if not anchor:
                anchor = self._tool_anchor_block_id
            if anchor:
                projected["afterBlockId"] = anchor
                if step_id:
                    self._tool_anchors[step_id] = anchor
            has_ordered_block = bool(step_id) and any(
                block.get("kind") == "tool"
                and str(block.get("tool_step_id") or "") == step_id
                for block in blocks
            )
            tool_lifecycle = self._tool_stream_lifecycle(projected)
            if has_ordered_block:
                for block in blocks:
                    if (
                        block.get("kind") == "tool"
                        and str(block.get("tool_step_id") or "") == step_id
                    ):
                        block["lifecycle"] = tool_lifecycle
                        block["sealed"] = tool_lifecycle in {
                            "sealed",
                            "failed",
                            "cancelled",
                        }
                        break
                await self._publish_assistant_stream(
                    blocks,
                    extra_patch={"__tool_step__": projected},
                )
                return
            if step_id and not has_ordered_block:
                blocks.append(
                    {
                        "block_id": f"tool-block:{step_id}",
                        "kind": "tool",
                        "tool_step_id": step_id,
                        "lifecycle": tool_lifecycle,
                        "sealed": tool_lifecycle
                        in {"sealed", "failed", "cancelled"},
                    }
                )
                await self._publish_assistant_stream(
                    blocks,
                    extra_patch={"__tool_step__": projected},
                )
                return
        await self._apply_patch({"__tool_step__": projected})

    def sealed_content_blocks(
        self,
        reply_text: str | None,
        tool_steps: list[State],
    ) -> list[State]:
        """Materialize source order; None preserves partial answers on interruption."""
        stream_blocks = [
            dict(item)
            for item in self._assistant_stream.get("blocks") or []
            if isinstance(item, dict)
        ]
        anchored: dict[str, list[State]] = {}
        unanchored: list[State] = []
        stream_ids = {
            str(block.get("block_id") or "").strip()
            for block in stream_blocks
            if str(block.get("block_id") or "").strip()
        }
        direct_tool_ids = {
            str(block.get("tool_step_id") or "").strip()
            for block in stream_blocks
            if block.get("kind") == "tool"
            and str(block.get("tool_step_id") or "").strip()
        }
        steps_by_id: dict[str, State] = {}
        for raw_step in tool_steps:
            step = _canonical_tool_step(dict(raw_step))
            step_id = str(step["id"])
            steps_by_id[step_id] = step
            if step_id in direct_tool_ids:
                continue
            anchor = str(step.get("afterBlockId") or "").strip()
            if anchor and anchor in stream_ids:
                anchored.setdefault(anchor, []).append(step)
            else:
                unanchored.append(step)

        def tool_block(step: State, *, block_id: str = "") -> State:
            step_id = str(step["id"])
            return {
                "id": block_id or f"block:tool:{step_id}",
                "kind": "tool",
                "toolStepId": step_id,
                **({"lifecycle": self._tool_stream_lifecycle(step)}
                   if reply_text is None else {}),
            }

        content_blocks: list[State] = []
        final_block_id = ""
        inserted_unanchored = False
        for block in stream_blocks:
            block_id = str(block.get("block_id") or "").strip()
            kind = str(block.get("kind") or "")
            text = str(block.get("text") or "")
            # An interruption ends unfinished blocks, not already completed facts.
            settled = (
                {"lifecycle": block["lifecycle"]}
                if reply_text is None
                and block.get("lifecycle") in {"sealed", "failed", "cancelled"}
                else {}
            )
            if kind == "tool":
                step = steps_by_id.get(str(block.get("tool_step_id") or ""))
                if step is not None:
                    content_blocks.append(tool_block(step, block_id=block_id))
                continue
            if kind == "thinking":
                if text:
                    content_blocks.append(
                        {"id": block_id, "kind": "thinking", "text": text, **settled}
                    )
                content_blocks.extend(
                    tool_block(step) for step in anchored.pop(block_id, [])
                )
                continue
            if kind == "narration":
                if text:
                    content_blocks.append(
                        {"id": block_id, "kind": "narration", "text": text, **settled}
                    )
                content_blocks.extend(
                    tool_block(step) for step in anchored.pop(block_id, [])
                )
                continue
            if kind in {"answer", "summary", "provisional"}:
                if not inserted_unanchored:
                    content_blocks.extend(tool_block(step) for step in unanchored)
                    inserted_unanchored = True
                final_block_id = block_id or final_block_id
                if text:
                    content_blocks.append({
                        "id": block_id, "kind": "answer", "text": text, **settled,
                        **({"continues": True} if block.get("continues") else {}),
                    })

        for steps in anchored.values():
            content_blocks.extend(tool_block(step) for step in steps)
        if not inserted_unanchored:
            content_blocks.extend(tool_block(step) for step in unanchored)
        if reply_text is not None and reply_text.strip() and not any(
            block.get("kind") in {"answer", "summary", "provisional"}
            for block in stream_blocks
        ) and not self._assistant_stream.get("segment_id"):
            content_blocks.append(
                {
                    "id": final_block_id or "block:answer",
                    "kind": "answer",
                    "text": reply_text,
                }
            )
        return content_blocks

    def sealed_message_fields(
        self,
        state: State,
        reply_text: str | None,
        *,
        files_changed: tuple[str, ...] | list[str] = (),
        lifecycle: BlockLifecycle = "sealed",
    ) -> State:
        """Seal live lifecycle state into the one persisted message projection."""
        turn_changed_files = ChatRunner._turn_files_changed(
            state,
            [*self.changed_paths, *files_changed],
        )
        fields = ChatRunner._sealed_fields(
            state,
            files_changed=turn_changed_files,
        )
        content_blocks = self.sealed_content_blocks(
            reply_text,
            [
                dict(item)
                for item in fields.get("toolSteps") or []
                if isinstance(item, dict)
            ],
        )
        owner_id = self.turn_id
        if self.todo_changed and state.get("agent_todos"):
            content_blocks.append(
                build_semantic_payload_block(
                    owner_id=owner_id,
                    seq=len(content_blocks),
                    suffix="todo",
                    kind="todo-receipt",
                    payload=state["agent_todos"],
                    lifecycle=lifecycle,
                )
            )
        if self.question_changed and state.get("question_card"):
            content_blocks.append(
                build_semantic_payload_block(
                    owner_id=owner_id,
                    seq=len(content_blocks),
                    suffix="question",
                    kind="interaction-receipt",
                    payload=state["question_card"],
                    lifecycle=lifecycle,
                    interaction="question",
                )
            )
        if state.get("pending_subtasks"):
            content_blocks.append(
                build_semantic_payload_block(
                    owner_id=owner_id,
                    seq=len(content_blocks),
                    suffix="subtasks",
                    kind="subtask",
                    payload=state["pending_subtasks"],
                    lifecycle=lifecycle,
                )
            )
        if content_blocks:
            fields["contentBlocks"] = build_semantic_message_blocks(
                message_id=owner_id,
                content_blocks=content_blocks,
                lifecycle=lifecycle,
            )
            fields["text"] = "".join(
                str(block.get("text") or "") for block in content_blocks
                if block.get("kind") == "answer"
            )
        if state.get("pending_model_requests") and (fields or reply_text):
            fields["modelRequests"] = state["pending_model_requests"]
        if self._assistant_stream.get("execution_steps") is not None and (fields or reply_text):
            fields["executionSteps"] = self._assistant_stream["execution_steps"]
        if fields:
            fields["turnId"] = self.segment_id
            fields["executionTurnId"] = self.turn_id
        return fields

    def supplement_boundary(self, state: State, message_id: str) -> State:
        """Seal prior output at consumption, retaining any in-flight tool tail."""
        blocks = self._assistant_stream["blocks"]
        # Consumption is itself a text boundary. A producer need not have sent
        # a separate seal event (for example a reasoning-only model pass).
        # Moving that text into the new segment would reverse its provenance.
        # An in-flight tool still owns its original live receipt until settled.
        cut = next((i for i, block in enumerate(blocks)
                    if block.get("kind") == "tool" and not block.get("sealed")), len(blocks))
        prefix = blocks[:cut]
        tool_ids = {b.get("tool_step_id") for b in prefix if b.get("kind") == "tool"}
        steps = [step for step in state.get("pending_tool_steps") or [] if step.get("id") in tool_ids]
        # Render only the completed prefix through the same canonical block owner.
        current = self._assistant_stream
        self._assistant_stream = {**current, "blocks": prefix}
        try:
            content = self.sealed_content_blocks(None, steps)
        finally:
            self._assistant_stream = current
        messages = list(state.get("messages") or [])
        if content:
            segment = {
                **_message(_visible_agent_label(state), "".join(
                    str(b.get("text") or "") for b in content
                    if b.get("kind") == "answer"
                )),
                "turnId": current.get("segment_id") or self.turn_id,
                "executionTurnId": self.turn_id,
                "contentBlocks": build_semantic_message_blocks(
                    message_id=self.turn_id, content_blocks=content, lifecycle="sealed",
                ),
                **({"toolSteps": steps} if steps else {}),
            }
            messages.append(segment)
        return {
            "messages": messages,
            "pending_tool_steps": [s for s in state.get("pending_tool_steps") or [] if s.get("id") not in tool_ids],
            "assistant_stream": {
                **current,
                "segment_id": message_id,
                "last_seq": int(current.get("last_seq") or 0) + 1,
                "block_offset": int(current.get("block_offset") or 0)
                    + sum(1 for b in prefix if b.get("kind") != "tool"),
                "blocks": blocks[cut:],
            },
        }

    def accept_supplement_boundary(self, stream: State) -> None:
        remaining_ids = {b.get("tool_step_id") for b in stream["blocks"] if b.get("kind") == "tool"}
        self._sealed_tool_ids.update(
            b["tool_step_id"] for b in self._assistant_stream["blocks"]
            if b.get("kind") == "tool" and b["tool_step_id"] not in remaining_ids
        )
        self._assistant_stream = stream
        remaining = {b.get("block_id") for b in stream["blocks"]}
        if self._active_assistant_block_id not in remaining:
            self._active_assistant_block_id = ""
        if self._tool_anchor_block_id not in remaining:
            self._tool_anchor_block_id = ""
        self._hybrid_stream_checkpoint = [dict(b) for b in stream["blocks"]]
        self._hybrid_tool_steps_checkpoint = []

    def interrupted_message_fields(
        self, state: State, reason: str, *,
        lifecycle: Literal["failed", "cancelled"],
        code: str = "run_failed",
        files_changed: tuple[str, ...] | list[str] = (),
        error: BaseException | None = None,
    ) -> State:
        """Preserve real evidence and apply the actual interruption to unfinished tools."""
        interrupted_steps: list[State] = []
        for item in state.get("pending_tool_steps") or []:
            if not isinstance(item, dict):
                continue
            step = dict(item)
            if step.get("status") in {"running", "awaiting"}:
                step["status"] = lifecycle
                if reason:
                    step["detail"] = reason
            interrupted_steps.append(step)
        fields = self.sealed_message_fields(
            {**state, "pending_tool_steps": interrupted_steps,
             "pending_subtasks": [
                 {**card, "status": lifecycle,
                  "toolSteps": [
                      {**step, "status": lifecycle}
                      if step.get("status") in {"running", "awaiting"} else step
                      for step in card.get("toolSteps") or []
                  ]}
                 if card.get("status") in {"running", "queued", "waiting"} else card
                 for card in state.get("pending_subtasks") or []
             ]},
            None,
            lifecycle=lifecycle,
            files_changed=files_changed,
        )
        if lifecycle == "failed" and reason:
            from src.llm.http_complete import response_failure_details

            blocks = list(fields.get("contentBlocks") or [])
            blocks.append(build_semantic_payload_block(
                owner_id=self.turn_id, seq=len(blocks), suffix="error", kind="error",
                payload={"message": reason, "code": code, **response_failure_details(error)}, lifecycle="failed",
            ))
            fields.update({"turnId": self.segment_id, "executionTurnId": self.turn_id, "contentBlocks": blocks})
            if self._assistant_stream.get("execution_steps") is not None:
                fields["executionSteps"] = self._assistant_stream["execution_steps"]
            if state.get("pending_model_requests"):
                fields["modelRequests"] = state["pending_model_requests"]
        if (
            not fields and lifecycle == "cancelled"
            and state.get("workflow_id")
            and (state.get("pending_model_requests") or self._assistant_stream.get("execution_steps") is not None)
            and not any(
                message.get("id") == self.turn_id or message.get("turnId") == self.turn_id
                for message in state.get("messages") or []
            )
        ):
            # Independent graph steps have no per-step User message to annotate.
            # Seal their metadata through the existing Stop message, without a
            # synthetic answer/block (the Timeline excludes metadata-only rows).
            fields = {"turnId": self.turn_id}
            if state.get("pending_model_requests"):
                fields["modelRequests"] = state["pending_model_requests"]
            if self._assistant_stream.get("execution_steps") is not None:
                fields["executionSteps"] = self._assistant_stream["execution_steps"]
        if fields and state.get("workflow_id") and lifecycle == "cancelled":
            fields["metadata"] = {"workflow": {
                "startMessageId": state.get("workflow_start_message_id", ""),
                "nodeId": state.get("active_node_id", ""), "completed": False,
            }}
        return fields

    async def files_changed(self, files: list[str]) -> None:
        from src.workspace_changes import filter_workspace_change_paths

        self._changed_paths = filter_workspace_change_paths(
            [*self._changed_paths, *files],
            workspace_path=self._workspace_path or None,
        )
        await self._apply_patch({"__files_changed__": list(self._changed_paths)})

    async def todo(self, items: list[State], *, merge: bool = False) -> None:
        self._todo_changed = True
        # A consumed supplement changes the display segment, not the execution
        # that wrote this list. Publish the owner even for identical rewrites.
        await self._apply_patch(
            {"__todo__": {"items": list(items), "merge": bool(merge), "turn_id": self.turn_id}}
        )

    async def goal(self, goal: State | None) -> None:
        await self._apply_patch({"agent_goal": dict(goal) if goal else None})

    async def question(self, question: State) -> None:
        self._question_changed = True
        await self._apply_patch({"question_card": dict(question)})

    async def verification(self, report: State) -> None:
        payload = dict(report)
        paths = [
            str(item).strip()
            for item in [
                *(payload.get("changedFiles") or []),
                *self._changed_paths,
            ]
            if str(item).strip()
        ]
        if paths:
            from src.workspace_changes import filter_workspace_change_paths

            payload["changedFiles"] = filter_workspace_change_paths(
                paths,
                workspace_path=self._workspace_path or None,
            )
        patch: State = {"verification_report": payload}
        if self._last_tool_step_id:
            patch["__tool_step_enrichment__"] = {
                "id": self._last_tool_step_id,
                "verificationReport": payload,
            }
        await self._apply_patch(patch)

    async def diff(self, summary: State) -> None:
        payload = dict(summary)
        patch: State = {"diff_summary": payload}
        if self._last_tool_step_id:
            patch["__tool_step_enrichment__"] = {
                "id": self._last_tool_step_id,
                "diffSummary": payload,
            }
        await self._apply_patch(patch)

    async def diagnostics(self, payload: State) -> None:
        issues = payload.get("issues") if isinstance(payload, dict) else []
        await self._apply_patch(
            {
                "chat_diagnostics": [
                    dict(item) for item in issues or [] if isinstance(item, dict)
                ],
                "__diagnostics_scope__": payload.get("scope", "code"),
            }
        )

    async def run_stats(self, stats: State) -> None:
        self.stop_reason = stats.get("stop_reason")
        self.stop_message = stats.get("stop_message")
        await self._apply_patch({"run_stats": {k: v for k, v in stats.items() if k != "stop_message"}})

    async def subtask(self, card: State) -> None:
        await self._apply_patch({"__subtask__": dict(card)})

    async def background_job(self, job: State) -> None:
        await self._apply_patch({"__background_job__": dict(job)})

    async def injected(
        self,
        text: str,
        client_message_id: str | None,
        task_note_materials: list[State] | None = None,
        *,
        require_queued: bool = False,
    ) -> bool:
        async with self._assistant_stream_lock:
            result = await self._apply_patch(
                {
                    "__require_queued_injection__": require_queued,
                    "__injected__": {
                        "id": (client_message_id or "").strip()
                        or f"user_{uuid.uuid4().hex[:10]}",
                        "agent": "User",
                        "text": text,
                        **(
                            {"task_note_materials": task_note_materials}
                            if task_note_materials else {}
                        ),
                    },
                }
            )
        return result is not False


@dataclass(frozen=True, slots=True)
class _RunOperation:
    task: asyncio.Task[State]
    kind: Literal["turn", "refine", "stop"] = "turn"
    expert_snapshot: State | None = None
    skill_invocations: list[str] = field(default_factory=list)
    model_snapshot: State | None = None


class ChatRunner:
    """Canonical owner of one chat request lifecycle per run."""

    _EXTERNAL_LIVE_FIELDS = (
        "selected_expert_id",
        "foreground_shell",
        "shell_session_status",
        "shell_pool_blocker_run_ids",
        "shell_pool_blockers",
        "shell_pool_queue_position",
        "shell_pool_queue_depth",
        "pty_lanes",
        "dispatch_log",
        "dispatch_edges",
        "pending_handoff_drafts",
        "pending_pty_inject",
        "focused_lane_id",
    )

    def __init__(self, dependencies: ChatRunnerDependencies) -> None:
        from src.chat_queue import BackendChatQueue

        self._deps = dependencies
        self._active: dict[str, _RunOperation] = {}
        self._latest_transport: dict[str, ChatTransport] = {}
        self._queue = BackendChatQueue(
            load_state=lambda run_id: dict(self._deps.load_state(run_id)),
            store_state=self._store_queue_state,
        )

    def _store_queue_state(self, run_id: str, state: State) -> None:
        """Commit a queue mutation whose pending snapshot is authoritative."""
        self._deps.hooks.commit(run_id, state)
        self._deps.store_state(run_id, state)

    def active_expert_snapshot(self, run_id: str) -> State | None:
        """Steer belongs to the running role, not the next-send selection."""
        operation = self._active.get(run_id)
        return deepcopy(operation.expert_snapshot) if operation is not None else None

    def active_model_snapshot(self, run_id: str) -> State | None:
        operation = self._active.get(run_id)
        return deepcopy(operation.model_snapshot) if operation is not None else None

    def active_skill_invocations(self, run_id: str) -> tuple[str, ...] | None:
        """Only consumed user commands belong to the running turn."""
        operation = self._active.get(run_id)
        return tuple(operation.skill_invocations) if operation is not None else None

    def accept_user_skill_invocations(
        self, request: ChatTurnRequest, keys: object,
    ) -> ChatTurnRequest:
        """Lost receipts retain the accepted queue facts, not a new selection."""
        if self._queue.was_consumed(request.run_id, request.client_message_id):
            return request
        queued = next((
            item for item in self._queue.snapshot(request.run_id)
            if item.owns_message_id(request.client_message_id or "")
        ), None)
        if queued is not None:
            return replace(ChatTurnRequest.from_queued(request.run_id, queued),
                           automatic_queue=request.automatic_queue)
        from src.agent_skills import resolve_user_skill_invocations

        return replace(request, skill_invocations=resolve_user_skill_invocations(keys))

    def accept_expert_role(
        self, request: ChatTurnRequest, selection: State, *, for_active_turn: bool = False,
    ) -> ChatTurnRequest:
        """Capture new input only; retries retain the FIFO's original role."""
        from src.agent_storage import BUILTIN_AGENT_ID, get_agent_by_id, resolve_expert_snapshot
        from src.agent_type import is_clutch_agent, resolve_model_for_agent

        run_id = request.run_id
        if self._queue.was_consumed(run_id, request.client_message_id):
            return request
        queued = next((item for item in self._queue.snapshot(run_id)
                       if request.client_message_id and item.owns_message_id(request.client_message_id)), None)
        if queued is not None:
            return ChatTurnRequest.from_queued(run_id, queued)
        operation = self._active.get(run_id)
        if for_active_turn and operation is not None and operation.kind == "turn" and not operation.task.done():
            # An active default role (None) is still a captured role. Never
            # revalidate or substitute the next-send selection for this input.
            return replace(request, expert_snapshot=deepcopy(operation.expert_snapshot))
        state = self._deps.load_state(run_id)
        try:
            execution = get_agent_by_id(request.agent_id or BUILTIN_AGENT_ID)
            if execution and execution.get("profileKind") == "expert":
                raise ValueError("专家是角色，请通过 expert_id 选择，不是执行配置")
            # A saved native choice is dormant in CLI; an explicit unsupported choice still fails.
            if execution is not None and not is_clutch_agent(execution) and "expert_id" not in selection:
                return request
            if "expert_id" not in selection and "selected_expert_id" not in state:
                return request
            if self._deps.conversation_scope(run_id) == "note_companion":
                raise ValueError("笔记陪写暂不支持召唤任务专家")
            if state.get("workflow_id"):
                raise ValueError("工作流会话暂不支持召唤专家")
            if execution is None:
                raise ValueError("执行配置不存在")
            snapshot = resolve_expert_snapshot(
                selection["expert_id"] if "expert_id" in selection else state["selected_expert_id"],
                execution_agent=execution,
            )
            if snapshot.get("profileKind") == "expert":
                from src.models_config import get_router

                model, _ = resolve_model_for_agent(
                    get_router(), execution, session_model_id=request.model_id,
                )
                if model.model_kind != "chat":
                    raise ValueError("当前模型不是对话模型，不能执行专家角色；请切换对话模型或退出专家。")
        except ValueError as exc:
            raise ExpertSelectionError(str(exc)) from exc
        return replace(request, expert_snapshot=snapshot)

    @staticmethod
    def recover_interrupted_run(state: State) -> State:
        """Seal a cold plain-chat turn using the same interruption projection.

        Only the canonical cold acquisition calls this; a disk refresh of a
        live owner must not turn into a stop or an automatic continuation.
        """
        async def no_live_patch(_patch: State) -> None:
            pass  # Recovery projects existing evidence; it emits no live events.

        events = RunnerLifecycleEvents.from_state(no_live_patch, state)
        fields = events.interrupted_message_fields(
            state, "应用重新启动，上一回合已中断。输入与执行记录已保留，请确认后继续。",
            lifecycle="failed", code="runtime_restarted",
        )
        evidence = attach_semantic_message_blocks({
            **_message(_visible_agent_label(state), ""), **fields,
        }, lifecycle="failed")
        return {
            **state, "messages": [*state.get("messages", []), evidence],
            "status": "idle", "awaiting_continue": True,
            "foreground_shell": None, "shell_session_status": "ready",
            **RunnerLifecycleEvents.reset_state_patch_for_state(state),
        }

    @staticmethod
    def _retain_requests_without_bubble(messages: list[State], state: State, turn_id: str) -> None:
        """A metadata-only interruption annotates its existing turn anchor."""
        measured = state.get("pending_model_requests")
        steps = (state.get("assistant_stream") or {}).get("execution_steps")
        metadata = {"modelRequests": measured} if measured else {}
        if steps is not None:
            metadata["executionSteps"] = steps
        if metadata:
            for index, message in enumerate(messages):
                if message.get("id") == turn_id or message.get("turnId") == turn_id:
                    # Keep the original User's display identity. Its execution
                    # metadata is bound explicitly without remounting the bubble.
                    messages[index] = {**message, **metadata, "executionTurnId": turn_id}
                    break

    @staticmethod
    def _merge_live_messages(latest: list[Any], owned: list[Any]) -> list[State]:
        """Merge independently emitted messages without text-based deduplication."""
        merged = [dict(item) for item in latest if isinstance(item, dict)]
        by_id = {
            str(item.get("id")): index
            for index, item in enumerate(merged)
            if str(item.get("id") or "")
        }
        before: dict[str, list[State]] = {}
        pending: list[State] = []
        pending_by_id: dict[str, State] = {}
        for raw in owned:
            if not isinstance(raw, dict):
                continue
            item = dict(raw)
            message_id = str(item.get("id") or "")
            if message_id and message_id in by_id:
                if pending:
                    before.setdefault(message_id, []).extend(pending)
                    pending = []
                index = by_id[message_id]
                combined = {**merged[index], **item}
                merged[index] = (
                    strip_message_compatibility_aliases(combined)
                    if item.get("contentBlocks") is not None
                    else combined
                )
                continue
            if message_id and message_id in pending_by_id:
                previous = pending_by_id[message_id]
                combined = {**previous, **item}
                previous.clear()
                previous.update(
                    strip_message_compatibility_aliases(combined)
                    if item.get("contentBlocks") is not None else combined
                )
                continue
            if not message_id and any(existing == item for existing in [*merged, *pending]):
                continue
            if item.get("contentBlocks") is not None:
                item = strip_message_compatibility_aliases(item)
            if message_id:
                pending_by_id[message_id] = item
            pending.append(item)
        # New owner messages (e.g. compaction boundaries) precede their next
        # known anchor. Independently emitted background rows keep their order.
        result: list[State] = []
        for item in merged:
            result.extend(before.get(str(item.get("id") or ""), []))
            result.append(item)
        return [*result, *pending]

    @staticmethod
    def _merge_live_lines(latest: list[Any], owned: list[Any]) -> list[str]:
        merged = [str(item) for item in latest]
        for raw in owned:
            line = str(raw)
            if line not in merged:
                merged.append(line)
        return merged

    @staticmethod
    def _merge_live_records(latest: list[Any], owned: list[Any]) -> list[State]:
        """Merge ID-addressable live records, preferring the latest event value."""
        merged = [dict(item) for item in owned if isinstance(item, dict)]
        by_id = {
            str(item.get("id")): index
            for index, item in enumerate(merged)
            if str(item.get("id") or "")
        }
        for raw in latest:
            if not isinstance(raw, dict):
                continue
            item = dict(raw)
            record_id = str(item.get("id") or "")
            if record_id and record_id in by_id:
                merged[by_id[record_id]] = {**merged[by_id[record_id]], **item}
            elif not record_id and item in merged:
                continue
            else:
                if record_id:
                    by_id[record_id] = len(merged)
                merged.append(item)
        return merged

    def _store(
        self,
        run_id: str,
        state: State,
        *,
        title: str | None = None,
        stream_checkpoint: bool = False,
        consumed_queue_ids: frozenset[str] = frozenset(),
        accepted_user: State | None = None,
        owned_external_fields: frozenset[str] = frozenset(),
    ) -> None:
        # Queue, command monitors and terminal lanes can emit while the active
        # turn still holds an older local state. Reconcile those independent
        # event streams before committing the Runner-owned snapshot.
        latest = dict(self._deps.load_state(run_id))
        stored = dict(state)
        stored["messages"] = self._merge_live_messages(
            list(latest.get("messages") or []),
            list(state.get("messages") or []),
        )
        stored["terminal_logs"] = self._merge_live_lines(
            list(latest.get("terminal_logs") or []),
            list(state.get("terminal_logs") or []),
        )
        stored["bg_jobs"] = self._merge_live_records(
            list(latest.get("bg_jobs") or []),
            list(state.get("bg_jobs") or []),
        )
        stored["pending_chat_queue"] = [
            item for item in latest.get("pending_chat_queue") or []
            if item.get("client_message_id") not in consumed_queue_ids
        ]
        from src.workspace_changes import filter_workspace_change_paths

        stored["changed_files"] = filter_workspace_change_paths(
            [
                *(latest.get("changed_files") or []),
                *(state.get("changed_files") or []),
            ],
            workspace_path=str(stored.get("workspace_path") or "").strip() or None,
        )
        for field in self._EXTERNAL_LIVE_FIELDS:
            if field in latest and field not in owned_external_fields:
                stored[field] = latest[field]
        commit_stream = getattr(self._deps.hooks, "commit_stream", None)
        from src.chat_lifecycle_delivery import log_delivery_diagnostic

        started = time.monotonic()
        turn_id = str((stored.get("assistant_stream") or {}).get("turn_id") or "")
        try:
            if stream_checkpoint and callable(commit_stream):
                commit_stream(run_id, stored)
            else:
                self._deps.hooks.commit(run_id, stored, title=title, **({"accepted_user": accepted_user} if accepted_user is not None else {}))
            self._deps.store_state(run_id, stored)
        except Exception as error:
            log_delivery_diagnostic("state_commit_failed", run_id=run_id, turn_id=turn_id,
                                    level=logging.ERROR, error_type=type(error).__name__)
            raise
        elapsed = time.monotonic() - started
        if elapsed >= 120:
            log_delivery_diagnostic("state_commit_slow", run_id=run_id, turn_id=turn_id,
                                    elapsed_ms=round(elapsed * 1000))
        state.clear()
        state.update(stored)

    async def _checkpoint_progress(self, run_id: str, state: State, transport: ChatTransport | None) -> None:
        """The original state is committed first; projection failure is not execution failure."""
        from src.task_notes import TaskNoteError

        if self._deps.checkpoint_progress is None:
            return
        try:
            self._deps.checkpoint_progress(run_id, state)
        except TaskNoteError as exc:
            if transport is not None:
                await transport.error(code=exc.detail["code"], message=exc.detail["message_zh"])
            else:
                logger.error("Task progress refresh failed run_id=%s source=chat_runner: %s", run_id, exc.detail)

    @staticmethod
    def _queue_payload(items: list[Any]) -> list[State]:
        from src.chat_queue import queue_snapshot_payload

        return queue_snapshot_payload(items)

    def _enqueue_request(self, request: ChatTurnRequest, *, prepend: bool = False) -> QueuedChatMessage:
        return self._queue.enqueue(
            request.run_id,
            text=request.text,
            client_message_id=request.client_message_id,
            agent_id=request.agent_id,
            expert_snapshot=request.expert_snapshot,
            skill_invocations=request.skill_invocations,
            model_id=request.model_id,
            model_snapshot=request.model_snapshot,
            scenario=request.scenario,
            continue_from=request.continue_from,
            handoff_summary=request.handoff_summary,
            goal_objective=request.goal_objective,
            task_note_materials=request.task_note_materials,
            source_client_message_ids=request.source_client_message_ids,
            source_prompts=request.source_prompts,
            persist_user=request.persist_user,
            prepend=prepend,
        )

    async def _enqueue_active_turn(
        self,
        request: ChatTurnRequest,
        transport: ChatTransport,
    ) -> State:
        self._enqueue_request(request)
        state = dict(self._deps.load_state(request.run_id))
        patch = {
            "status": str(state.get("status") or "running"),
            "pending_chat_queue": self._queue_payload(
                self._queue.snapshot(request.run_id)
            ),
        }
        await transport.state_patch(patch)
        return state

    @staticmethod
    def _queue_can_drain(state: State) -> bool:
        return str(state.get("status") or "idle") not in {
            "running",
            "awaiting_human",
            "refining",
            "failed",
            "frozen",
        } and not bool(state.get("awaiting_continue"))

    def retain_pool_request(self, request: ChatTurnRequest) -> QueuedChatMessage:
        # This input already has a User receipt, but has not acquired execution
        # capacity. Preserve its accepted configuration ahead of later input.
        state = self._deps.load_state(request.run_id)
        receipt_id = request.client_message_id or (state.get("assistant_stream") or {}).get("turn_id")
        return self._enqueue_request(
            replace(request, client_message_id=receipt_id, persist_user=False), prepend=True,
        )

    def pool_resume_request(self, run_id: str, message_id: str) -> ChatTurnRequest | None:
        item = next((item for item in self._queue.snapshot(run_id)
                     if item.client_message_id == message_id), None)
        return replace(ChatTurnRequest.from_queued(run_id, item), pool_resume=True) if item else None

    def _park_pool_request(self, request: ChatTurnRequest) -> State:
        self.retain_pool_request(request)
        state = dict(self._deps.load_state(request.run_id))
        state["awaiting_continue"] = True
        self._store(request.run_id, state)
        return state

    def next_queued_request(self, run_id: str) -> ChatTurnRequest | None:
        """Pick from current facts; a stale idle checkpoint cannot undo Stop."""
        state = self._deps.load_state(run_id)
        active = self._active.get(run_id)
        if not self._queue_can_drain(state) or (
            active is not None and (active.kind == "stop" or not active.task.done())
        ):
            return None
        items = self._queue.snapshot(run_id)
        return replace(ChatTurnRequest.from_queued(run_id, items[0]), automatic_queue=True) if items else None

    async def _drain_next_queued_turn(self, run_id: str, state: State) -> State:
        request = self.next_queued_request(run_id)
        if request is None:
            return dict(self._deps.load_state(run_id))
        transport = self._latest_transport.get(run_id)
        if transport is None:
            return state
        return await self.run_turn(request, transport)

    def accept_model(self, request: ChatTurnRequest, *, for_active_turn: bool = False) -> ChatTurnRequest:
        """Accept non-secret configuration with the same input/queue identity."""
        if request.model_snapshot is not None:
            return request
        queued = next((item for item in self._queue.snapshot(request.run_id)
                       if request.client_message_id and item.owns_message_id(request.client_message_id)), None)
        if queued is not None and queued.model_snapshot is not None:
            return replace(request, model_id=queued.model_id, model_snapshot=deepcopy(queued.model_snapshot))
        active = self._active.get(request.run_id)
        if for_active_turn and active is not None and active.kind == "turn" and not active.task.done():
            snapshot = deepcopy(active.model_snapshot)
            return replace(request, model_id=snapshot["id"] if snapshot else request.model_id, model_snapshot=snapshot)
        if self._deps.capture_model is None:
            return request
        snapshot = self._deps.capture_model(request)
        if snapshot is None:  # CLI executions keep their original model owner.
            return request
        return replace(request, model_id=snapshot["id"], model_snapshot=snapshot, activity_model=snapshot["name"])

    async def run_turn(
        self,
        request: ChatTurnRequest,
        transport: ChatTransport,
    ) -> State:
        """Submit one turn to the per-run sole owner or its persisted FIFO."""
        run_id = request.run_id
        self._latest_transport[run_id] = transport
        if request.persist_user and self._queue.was_consumed(
            run_id, request.client_message_id,
        ):
            state = dict(self._deps.load_state(run_id))
            # A reconnect may have lost the original receipt. Re-publish the
            # canonical input without executing it or inventing a new ID.
            await transport.state_patch({
                "messages": state.get("messages", []),
                "pending_chat_queue": state.get("pending_chat_queue", []),
            })
            return state
        if request.persist_user and request.client_message_id:
            queued = next(
                (
                    item for item in self._queue.snapshot(run_id)
                    if item.owns_message_id(request.client_message_id)
                ),
                None,
            )
            if queued is not None:
                # A lost Steer response may be retried with only the sender's
                # original text. The persisted merged input remains canonical.
                request = replace(ChatTurnRequest.from_queued(run_id, queued),
                                  automatic_queue=request.automatic_queue)
        active = self._active.get(run_id)
        request = self.accept_model(request)
        if active is not None and (active.kind == "stop" or not active.task.done()):
            if request.pool_resume:
                return self._park_pool_request(request)
            return await self._enqueue_active_turn(request, transport)

        from src.plain_chat_pool_queue import queue_position_for

        if not request.pool_resume and queue_position_for(run_id) is not None:
            # Admission is still owned by the original turn, even though it
            # released its execution task while waiting for a pool slot.
            # Later inputs belong in the same persisted FIFO, not in another
            # User receipt that replaces the waiting turn's stream identity.
            return await self._enqueue_active_turn(request, transport)

        if self._deps.before_turn:
            self._deps.before_turn(run_id)
        task = asyncio.create_task(self._run_turn_owned(request, transport))
        operation = _RunOperation(
            task, expert_snapshot=request.expert_snapshot,
            skill_invocations=list(request.skill_invocations),
            model_snapshot=deepcopy(request.model_snapshot),
        )
        self._active[run_id] = operation
        try:
            state = await task
        finally:
            if self._active.get(run_id) is operation:
                self._active.pop(run_id, None)
        # A stable boundary is after releasing this owner, not the persisted
        # checkpoint inside it. Do not queue observation ahead of accepted input.
        if self._deps.after_turn and self.can_observe(run_id):
            self._deps.after_turn(run_id, state)
        return await self._drain_next_queued_turn(run_id, state)

    async def run_refinement(
        self, run_id: str, execute: Callable[[], Awaitable[State]], transport: ChatTransport,
    ) -> State:
        """Own the existing refine handler so HTTP Stop can cancel its await.

        Workflow routing and persistence stay in the handler; refinements never
        enter the plain-chat FIFO or acquire another operation registry.
        """
        from src.workflow_cancel import clear_workflow_cancel
        from src.workflow_runtime import WorkflowBusyError

        active = self._active.get(run_id)
        if active is not None and (active.kind == "stop" or not active.task.done()):
            raise WorkflowBusyError("当前请求或停止尚未结束，请稍后重试；本次精修未提交。")
        clear_workflow_cancel(run_id)
        self._latest_transport[run_id] = transport
        task = asyncio.create_task(execute())
        operation = _RunOperation(task, "refine")
        self._active[run_id] = operation
        try:
            return await task
        except asyncio.CancelledError:
            # Stop cancels the child, not the socket receiving future commands.
            if asyncio.current_task().cancelling():
                raise
            return dict(self._deps.load_state(run_id))
        finally:
            if self._active.get(run_id) is operation:
                self._active.pop(run_id, None)

    @staticmethod
    def _merge_event_patch(state: State, patch: State) -> tuple[State, State]:
        projected = dict(patch)
        projected.pop("__require_queued_injection__", None)
        next_state = dict(state)
        diagnostic_scope = projected.pop("__diagnostics_scope__", None)
        if diagnostic_scope is not None:
            projected["chat_diagnostics"] = [
                item for item in state.get("chat_diagnostics") or []
                if item.get("source", "code") != diagnostic_scope
            ] + projected["chat_diagnostics"]
        injected = projected.pop("__injected__", None)
        if isinstance(injected, dict):
            messages = list(projected.get("messages", state.get("messages")) or [])
            injected_id = str(injected.get("id") or "")
            if not any(str(item.get("id") or "") == injected_id for item in messages):
                messages.append(injected)
            projected["messages"] = messages
        changed_paths = projected.pop("__files_changed__", None)
        if isinstance(changed_paths, list):
            from src.workspace_changes import filter_workspace_change_paths

            projected["changed_files"] = list(
                filter_workspace_change_paths(
                    [*(state.get("changed_files") or []), *changed_paths],
                    workspace_path=str(state.get("workspace_path") or "").strip()
                    or None,
                )
            )
        todo_update = projected.pop("__todo__", None)
        if isinstance(todo_update, dict):
            from src.builtin_tools import merge_todo_items, normalize_todo_items

            changed = normalize_todo_items(todo_update["items"])
            existing = state.get("agent_todos") if todo_update["merge"] else None
            # A partial merge can retain an in_progress row from a cancelled
            # turn. Only claim the rows this write actually supplied.
            previous = state.get("agent_todo_turn_ids") or {}
            owners = {
                item["id"]: previous[item["id"]]
                for item in existing or []
                if isinstance(item, dict) and item.get("id") in previous
            }
            owners.update({item["id"]: todo_update["turn_id"] for item in changed})
            projected["agent_todo_turn_ids"] = owners
            projected["agent_todos"] = merge_todo_items(existing, changed) if existing else changed
        goal_update = projected.get("agent_goal")
        previous_goal = state.get("agent_goal")
        if isinstance(goal_update, dict) and isinstance(previous_goal, dict):
            # Tool progress updates do not create a new user goal boundary.
            if previous_goal.get("startMessageId"):
                projected["agent_goal"] = {
                    **goal_update, "startMessageId": previous_goal["startMessageId"],
                }
        tool_step = projected.pop("__tool_step__", None)
        tool_enrichment = projected.pop("__tool_step_enrichment__", None)
        tool_update = tool_step or tool_enrichment
        if isinstance(tool_update, dict):
            # A late update belongs to the already sealed tool, not a new
            # pending step on the other side of a consumed User boundary.
            for message_index, message in reversed(list(enumerate(state.get("messages") or []))):
                owned_steps = message.get("toolSteps") or []
                owned_index = next((i for i, step in enumerate(owned_steps)
                                    if step.get("id") == tool_update.get("id")), None)
                if owned_index is None:
                    continue
                owned_steps = [dict(step) for step in owned_steps]
                owned_steps[owned_index].update(tool_update)
                messages = list(projected.get("messages", state["messages"]))
                messages[message_index] = {**message, "toolSteps": owned_steps}
                projected["messages"] = messages
                tool_step = tool_enrichment = None
                break
        if isinstance(tool_step, dict):
            steps = [
                _canonical_tool_step(dict(item))
                for item in state.get("pending_tool_steps") or []
                if isinstance(item, dict)
            ]
            tool_step = _canonical_tool_step(tool_step)
            step_id = str(tool_step["id"])
            index = next(
                (
                    i
                    for i, item in enumerate(steps)
                    if str(item.get("id") or "") == step_id
                ),
                None,
            )
            if index is None:
                steps.append(tool_step)
            else:
                steps[index] = {**steps[index], **tool_step}
            projected["pending_tool_steps"] = steps
            stats = dict(state.get("run_stats") or {})
            stats["tool_steps"] = max(
                int(stats.get("tool_steps") or 0),
                len(steps),
            )
            projected["run_stats"] = stats
        if isinstance(tool_enrichment, dict):
            enrichment_id = str(tool_enrichment.get("id") or "")
            steps = [
                _canonical_tool_step(dict(item))
                for item in state.get("pending_tool_steps") or []
                if isinstance(item, dict)
            ]
            index = next(
                (
                    i
                    for i, item in enumerate(steps)
                    if str(item.get("id") or "") == enrichment_id
                ),
                None,
            )
            if index is not None:
                steps[index] = {
                    **steps[index],
                    **{
                        key: value
                        for key, value in tool_enrichment.items()
                        if key != "id"
                    },
                }
                projected["pending_tool_steps"] = steps
        subtask = projected.pop("__subtask__", None)
        if isinstance(subtask, dict):
            from src.subagent_runner import upsert_subtask

            cards = upsert_subtask(
                [
                    dict(item)
                    for item in state.get("pending_subtasks") or []
                    if isinstance(item, dict)
                ],
                subtask,
            )
            projected["pending_subtasks"] = cards
        background = projected.pop("__background_job__", None)
        if isinstance(background, dict):
            from src.bg_jobs import list_jobs

            # A list tool covers this process, not persisted history, and may
            # arrive after another job starts. It cannot delete either set.
            jobs = {job["id"]: dict(job) for job in state.get("bg_jobs") or []}
            snapshot = background.get("jobs")
            if background.get("replace") and isinstance(snapshot, list):
                incoming = [item for item in snapshot if isinstance(item, dict)]
            else:
                incoming = [background]
            # The tool result was captured before this queued event arrived.
            # The process owner may already have completed the job meanwhile.
            for job in [*incoming, *list_jobs(str(state["run_id"]))]:
                job_id = job["id"]
                jobs[job_id] = {**jobs.get(job_id, {}), **job}
            projected["bg_jobs"] = list(jobs.values())
        next_state.update(projected)
        return next_state, projected

    @staticmethod
    def _turn_files_changed(
        state: State,
        explicit_paths: tuple[str, ...] | list[str],
    ) -> list[str]:
        paths = [str(item).strip() for item in explicit_paths if str(item).strip()]
        for item in state.get("pending_tool_steps") or []:
            if not isinstance(item, dict):
                continue
            file_diff = item.get("fileDiff")
            if not isinstance(file_diff, dict):
                continue
            path = str(file_diff.get("path") or "").strip()
            if path:
                paths.append(path)
        from src.workspace_changes import filter_workspace_change_paths

        return filter_workspace_change_paths(
            paths,
            workspace_path=str(state.get("workspace_path") or "").strip() or None,
        )

    @staticmethod
    def _sealed_fields(
        state: State,
        *,
        files_changed: list[str],
    ) -> State:
        fields: State = {}
        from src.tool_steps import complete_running_steps

        steps = complete_running_steps(
            [
                _canonical_tool_step(dict(item))
                for item in state.get("pending_tool_steps") or []
                if isinstance(item, dict)
            ]
        )
        if steps:
            fields["toolSteps"] = steps
        if files_changed:
            fields["filesChanged"] = list(files_changed)
        # Verification and Diff seal as their own mid-turn messages. Persisted
        # report state is task memory, not evidence for every later reply.
        return fields

    async def _run_turn_owned(
        self,
        request: ChatTurnRequest,
        transport: ChatTransport,
    ) -> State:
        run_id = request.run_id
        from src.session_guard import session_is_frozen

        frozen = session_is_frozen(run_id)
        if request.automatic_queue and not self._queue_can_drain(self._deps.load_state(run_id)):
            return dict(self._deps.load_state(run_id))
        if request.pool_resume:
            if self._deps.load_state(run_id).get("awaiting_continue") or frozen:
                return self._park_pool_request(request)
        if frozen:
            # The child starts after run_turn yields. A freeze accepted in
            # between must win before a User receipt or FIFO consumption.
            raise ContinuationUnavailableError("会话已冻结，请在交接关系中恢复后再继续；队列已保留。")
        if request.queued_message_id:
            queued = self._queue.snapshot(run_id)
            if not queued or queued[0].client_message_id != request.queued_message_id:
                if request.automatic_queue:
                    # Cancellation/reordering won before the child started.
                    # Release this owner so the existing drain can pick the
                    # current FIFO head, still subject to Stop/pause checks.
                    return dict(self._deps.load_state(run_id))
                raise ContinuationUnavailableError(
                    "队列已变化，请核对下一条消息后再发送；本次未发送其他内容。"
                )
            # This child starts after run_turn yields. Re-read the original
            # queue immediately before the synchronous User receipt commit:
            # a successful cancellation or reorder must win over an old pick.
            request = ChatTurnRequest.from_queued(run_id, queued[0])
        state = dict(self._deps.load_state(run_id))
        previous_changed_files = [
            str(item).strip()
            for item in state.get("changed_files") or []
            if str(item).strip()
        ]
        workspace_id = str(state.get("workspace_id") or "").strip()
        workspace_path = str(state.get("workspace_path") or "").strip()
        if not workspace_id or not workspace_path:
            resolved = self._deps.resolve_workspace(run_id) or {}
            workspace_id = workspace_id or str(
                resolved.get("workspace_id") or resolved.get("id") or ""
            )
            workspace_path = workspace_path or str(
                resolved.get("workspace_path") or resolved.get("path") or ""
            )
        base_workspace_path = workspace_path
        worktree_info = state.get("worktree_isolation")
        if isinstance(worktree_info, dict) and worktree_info.get("enabled"):
            from pathlib import Path

            from src.worktree_isolation import resolve_worktree_workspace

            workspace_path = str(
                resolve_worktree_workspace(Path(base_workspace_path), worktree_info)
            )
        request = replace(
            request,
            workspace_id=workspace_id,
            workspace_path=workspace_path,
        )
        scope = self._deps.conversation_scope(run_id)
        user_message_notification: State | None = None

        if request.persist_user:
            from src.terminal_logs import stamp_log_line

            client_id = (request.client_message_id or "").strip()
            user = _message("User", request.text, message_id=client_id or None)
            if request.task_note_materials:
                user["task_note_materials"] = request.task_note_materials
            if request.skill_invocations:
                user["skill_invocations"] = list(request.skill_invocations)
            if request.source_client_message_ids:
                user["source_client_message_ids"] = request.source_client_message_ids
            if request.source_prompts:
                user["source_prompts"] = request.source_prompts
            messages = list(state.get("messages") or [])
            if not client_id or not any(
                str(item.get("id") or "") == client_id for item in messages
            ):
                messages.append(user)
                user_message_notification = user
            start_patch: State = {
                "messages": messages,
                "status": "running",
                "approval_required": None,
                "awaiting_continue": False,
                "pending_tool_steps": [],
                "pending_model_requests": None,
                "pending_subtasks": [],
                "assistant_stream": {
                    "turn_id": str(user["id"]),
                    "last_seq": 0,
                    "blocks": [],
                },
                "terminal_logs": [
                    *list(state.get("terminal_logs") or []),
                    stamp_log_line(
                        f"[CHAT] Starting: {request.text.strip()[:240] or 'Continue'}"
                    ),
                ],
                "workspace_id": workspace_id,
                "workspace_path": base_workspace_path,
                "conversation_scope": scope,
            }
        else:
            continuation_stream = dict(
                state.get("assistant_stream")
                or {"last_seq": 0, "blocks": []}
            )
            accepted_turn_id = request.client_message_id if (
                request.pool_resume or request.queued_message_id
            ) else None
            if accepted_turn_id and continuation_stream.get("turn_id") != accepted_turn_id:
                # A parked admission can resume after reordering or a newer
                # message. Its accepted User identity is not the last stream.
                continuation_stream = {
                    "turn_id": accepted_turn_id, "last_seq": 0, "blocks": [],
                }
            if not str(continuation_stream.get("turn_id") or "").strip():
                continuation_stream["turn_id"] = f"turn_{uuid.uuid4().hex[:12]}"
            start_patch = {
                "status": "running",
                "approval_required": None,
                "awaiting_continue": False,
                # Approval/plan revisions retain their ordered live blocks;
                # parked admissions retain only their own accepted identity.
                "assistant_stream": continuation_stream,
                "workspace_id": workspace_id,
                "workspace_path": workspace_path,
                "conversation_scope": scope,
            }
        start_patch["chat_steer_available"] = False
        start_patch["chat_delivery_phase"] = None
        goal_objective = (request.goal_objective or "").strip()
        if goal_objective and request.persist_user:
            # Publish the explicit new goal and its current Todo reset together;
            # ordinary input / approval resume must preserve both. History stays.
            start_patch.update({
                "agent_goal": {
                    "title": goal_objective, "progress": 0, "done": False,
                    "startMessageId": str(user["id"]),
                },
                "agent_todos": [],
                "agent_todo_turn_ids": {},
            })
        state.update(start_patch)
        self._store(
            run_id, state, title=clean_title_fragment(request.text, request.source_prompts)[:80] or None,
            accepted_user=user_message_notification,
            consumed_queue_ids=(
                frozenset({request.queued_message_id}) if request.queued_message_id
                else frozenset({str(user["id"])}) if request.persist_user else frozenset()
            ),
        )
        start_patch["pending_chat_queue"] = state["pending_chat_queue"]
        await transport.state_patch(start_patch)
        if user_message_notification is not None:
            await transport.message(user_message_notification)
        activity_turn = str(state["assistant_stream"]["turn_id"])
        last_progress = _companion_progress(state, activity_turn)
        self._deps.hooks.start_activity(
            run_id=run_id,
            turn_id=activity_turn,
            model=request.activity_model or request.model_id,
            engine=request.activity_engine or request.agent_id,
            progress=last_progress,
        )

        accepting_events = True

        async def apply_event(patch: State) -> bool:
            nonlocal state, last_progress
            # A stopped/completed producer has no authority over this run,
            # even if its worker scheduled a callback before cancellation.
            if not accepting_events:
                return False
            consumed_ids: frozenset[str] = frozenset()
            injected = patch.get("__injected__")
            if isinstance(injected, dict):
                item = next(
                    (
                        item for item in self._queue.snapshot(run_id)
                        if item.client_message_id == injected["id"]
                    ),
                    None,
                )
                if patch.get("__require_queued_injection__") and (
                    item is None or not item.steer
                    or item.text != injected["text"]
                    or item.task_note_materials != (
                        injected.get("task_note_materials") or []
                    )
                ):
                    return False
                if item is not None:
                    consumed_ids = frozenset({item.client_message_id})
                    if item.source_prompts:
                        injected = {**injected, "source_prompts": item.source_prompts}
                    if item.skill_invocations:
                        injected = {
                            **injected, "skill_invocations": list(item.skill_invocations),
                        }
                        patch = {**patch, "__injected__": injected}
                    if item.source_client_message_ids:
                        injected = {
                            **injected,
                            "source_client_message_ids": item.source_client_message_ids,
                        }
                        patch = {**patch, "__injected__": injected}
                # This is the actual boundary receipt, not enqueue/HTTP ACK.
                # Keep it on the canonical User so reconnect and history retain
                # its provenance without a second receipt store.
                injected = {
                    **injected,
                    "timestamp": datetime.now(UTC).isoformat(),
                    "metadata": {"steer": {"turnId": state["assistant_stream"]["turn_id"]}},
                }
                patch = {**patch, "__injected__": injected}
                patch.update(events.supplement_boundary(state, str(injected["id"])))
            next_state, visible = self._merge_event_patch(state, patch)
            stream_checkpoint = "assistant_stream" in patch and set(patch) <= {
                "assistant_stream",
            }
            self._store(
                run_id, next_state, stream_checkpoint=stream_checkpoint,
                consumed_queue_ids=consumed_ids,
                accepted_user=injected if isinstance(injected, dict) else None,
            )
            state = next_state
            if visible.keys() & {"pending_tool_steps", "agent_todos", "chat_delivery_phase"}:
                progress = _companion_progress(state, activity_turn)
                if progress != last_progress:
                    self._deps.hooks.progress_activity(
                        run_id=run_id, turn_id=activity_turn,
                        model=request.activity_model or request.model_id,
                        engine=request.activity_engine or request.agent_id,
                        progress=progress,
                    )
                    last_progress = progress
            if isinstance(injected, dict):
                events.accept_supplement_boundary(state["assistant_stream"])
            if consumed_ids:
                operation = self._active.get(run_id)
                if operation is not None and item is not None:
                    operation.skill_invocations.extend(
                        key for key in item.skill_invocations
                        if key not in operation.skill_invocations
                    )
                visible["pending_chat_queue"] = state["pending_chat_queue"]
            if "chat_steer_available" in patch:
                # Closing the execution lease releases offered inputs in the
                # queue owner. Publish that same rebased queue with capability.
                visible["pending_chat_queue"] = state["pending_chat_queue"]
            await transport.state_patch(visible)
            return True

        events = RunnerLifecycleEvents(
            apply_event,
            sealed_tool_ids=frozenset(
                str(step["id"]) for message in state.get("messages") or []
                if message.get("executionTurnId") == state["assistant_stream"]["turn_id"]
                for step in message.get("toolSteps") or []
            ),
            workspace_path=workspace_path,
            assistant_stream=(
                dict(state.get("assistant_stream"))
                if isinstance(state.get("assistant_stream"), dict)
                else None
            ),
            tool_steps=[
                dict(item)
                for item in state.get("pending_tool_steps") or []
                if isinstance(item, dict)
            ],
        )
        activity_outcome = "failed"
        try:
            from src.llm.context_usage import capture_model_requests

            measured = None
            try:
                with capture_model_requests(
                    purpose="chat", previous=state.get("pending_model_requests"),
                ) as measured:
                    from src.llm.router import model_execution_scope

                    with _bind_run_shell_context(request), model_execution_scope(request.model_id or "", request.model_snapshot):
                        result = await self._deps.execute(request, state, events)
            finally:
                # The capture is closed before commit: late workers cannot
                # mutate persisted metadata. Stop can now seal completed calls.
                if measured and (measured["requests"] or measured["omitted"] or measured["incomplete"]
                                 or measured.get("cliTurns") or measured.get("cliOmitted")):
                    latest = dict(self._deps.load_state(run_id))
                    latest["pending_model_requests"] = measured
                    state["pending_model_requests"] = measured
                    self._store(run_id, latest)
            if result.approval_required:
                approval = dict(result.approval_required)
                approval["kind"] = _approval_kind(approval)
                pause_message = _approval_pause_message(approval, result.agent_label)
                if pause_message is not None:
                    pause_message["turnId"] = events.segment_id
                    pause_message["executionTurnId"] = events.turn_id
                pause_patch = {
                    **dict(result.state_patch or {}),
                    **_worktree_status_patch(state),
                    "status": "awaiting_human",
                    "approval_required": approval,
                    "chat_steer_available": False,
                    "chat_delivery_phase": None,
                }
                if pause_message is not None:
                    pause_patch["messages"] = list(state.get("messages") or []) + [
                        pause_message
                    ]
                state.update(pause_patch)
                self._store(run_id, state)
                pause_patch["pending_chat_queue"] = state["pending_chat_queue"]
                await transport.state_patch(pause_patch)
                if pause_message is not None:
                    await transport.message(pause_message)
                await transport.human_required(approval)
                activity_outcome = "awaiting_human"
                return state

            turn_changed_files = self._turn_files_changed(
                state,
                [*events.changed_paths, *result.files_changed],
            )
            runtime_fault = events.stop_reason in {
                "tool_failure_fuse", "runtime_resource_missing",
                "output_limit", "summary_failed",
            }
            if runtime_fault:
                sealed_fields = events.interrupted_message_fields(
                    state, events.stop_message or result.reply_text, lifecycle="failed", code=events.stop_reason,
                    files_changed=turn_changed_files,
                )
            else:
                sealed_fields = events.sealed_message_fields(
                    state,
                    result.reply_text,
                    files_changed=turn_changed_files,
                )
            reply = {
                **_message(result.agent_label, result.reply_text),
                **sealed_fields,
                **dict(result.assistant_fields or {}),
            }
            if result.assistant_blocks:
                content_blocks = [
                    dict(item)
                    for item in reply.get("contentBlocks") or []
                    if isinstance(item, dict)
                ]
                for entity in result.assistant_blocks:
                    kind = str(entity.get("kind") or "system")
                    interaction = str(entity.get("interaction") or "")
                    content_blocks.append(
                        build_semantic_payload_block(
                            owner_id=str(reply["id"]),
                            seq=len(content_blocks),
                            suffix=str(entity.get("suffix") or kind),
                            kind=kind,  # type: ignore[arg-type]
                            payload=entity.get("payload"),
                            lifecycle="sealed",
                            interaction=(
                                interaction
                                if interaction in {"plan", "question"}
                                else None
                            ),  # type: ignore[arg-type]
                        )
                    )
                reply["contentBlocks"] = content_blocks
            reply = attach_semantic_message_blocks(reply, lifecycle="sealed")
            if result.runtime_engine:
                reply["runtimeEngine"] = result.runtime_engine
            if result.raw_output is not None:
                reply["rawOutput"] = result.raw_output
            if result.output_events:
                reply["outputEvents"] = list(result.output_events)
            messages = list(state.get("messages") or []) + [reply]
            final_patch: State = {
                "messages": messages,
                "status": "failed" if events.stop_reason == "runtime_resource_missing" else "idle",
                "approval_required": None,
                "pending_tool_steps": [],
                "pending_model_requests": None,
                "pending_subtasks": [],
                "assistant_stream": RunnerLifecycleEvents.reset_state_patch(
                    events.turn_id
                )["assistant_stream"],
                "foreground_shell": None,
                "awaiting_continue": False,
                **_worktree_status_patch(state),
                **dict(result.state_patch or {}),
            }
            # Engine adapters may return legacy cleanup fields. The Runner's
            # turn-scoped reset is the sole authoritative stream barrier.
            final_patch["assistant_stream"] = RunnerLifecycleEvents.reset_state_patch(
                events.turn_id
            )["assistant_stream"]
            final_patch["chat_steer_available"] = False
            final_patch["chat_delivery_phase"] = None
            if events.stop_reason in {
                "iteration_limit", "summary_failed", "tool_failure_fuse",
                "output_limit",
            }:
                final_patch["awaiting_continue"] = True
            if turn_changed_files:
                final_patch["changed_files"] = list(
                    dict.fromkeys([*previous_changed_files, *turn_changed_files])
                )
            if "hybrid" in result.runtime_engine.lower():
                hybrid = dict(state.get("hybrid_executions") or {})
                hybrid[str(reply["id"])] = {
                    "rawOutput": result.raw_output,
                    "outputEvents": list(result.output_events),
                }
                final_patch["hybrid_executions"] = hybrid
            state.update(final_patch)
            compaction_error: CompactionError | None = None
            if self._deps.finalize_state is not None:
                try:
                    with model_execution_scope(request.model_id or "", request.model_snapshot):
                        state = await self._deps.finalize_state(run_id, state, request.model_id)
                except CompactionError as exc:
                    # The answer is already sealed. Preserve it exactly once;
                    # this is failed context maintenance, not failed execution.
                    # Park queued work until the user resolves the failure.
                    compaction_error = exc
                    state["status"] = "failed"
                    state["awaiting_continue"] = False
                    blocks = list(reply.get("contentBlocks") or [])
                    blocks.append(build_semantic_payload_block(
                        owner_id=str(reply["id"]), seq=len(blocks),
                        suffix="compaction-error", kind="error",
                        payload={"message": str(exc), "code": exc.code},
                        lifecycle="failed",
                    ))
                    # Persist the reason with the existing reply so reconnect
                    # can explain why the queue is parked without a WS notice.
                    reply["contentBlocks"] = blocks
            self._store(
                run_id, state, title=clean_title_fragment(request.text, request.source_prompts)[:80] or None,
                owned_external_fields=frozenset(result.state_patch or {}),
            )
            if self._deps.finalize_state is not None:
                final_patch = dict(state)
            final_patch["pending_chat_queue"] = state["pending_chat_queue"]
            # Commit the sealed message and clear the provider draft in one
            # authoritative state barrier. The following events are idempotent
            # notifications and must never expose a message/stream overlap.
            await transport.state_patch(final_patch)
            for line in result.logs:
                await transport.log(line)
            await transport.message(reply)
            if compaction_error is not None:
                await transport.error(
                    code=compaction_error.code, message=str(compaction_error),
                )
            hybrid_emit = getattr(transport, "hybrid_execution", None)
            if callable(hybrid_emit) and "hybrid" in result.runtime_engine.lower():
                await hybrid_emit(
                    str(reply["id"]),
                    result.raw_output,
                    list(result.output_events),
                )
            files_emit = getattr(transport, "files_changed", None)
            if callable(files_emit) and result.files_changed:
                await files_emit(list(result.files_changed))
            self._deps.hooks.finish(run_id, messages=list(messages))
            await self._checkpoint_progress(run_id, state, transport)
            activity_outcome = (
                "completed" if state.get("status") == "idle"
                and not events.stop_reason
                and not state.get("awaiting_continue") else "incomplete"
            )
            return state
        except asyncio.CancelledError:
            activity_outcome = "cancelled"
            return dict(self._deps.load_state(run_id))
        except Exception as exc:
            if str(getattr(exc, "code", "")) in {"pool_full", "session_busy"}:
                await apply_event({
                    "chat_steer_available": False,
                    "chat_delivery_phase": None,
                })
            if str(getattr(exc, "code", "")) == "pool_full":
                raise PoolAdmissionRequired(request, str(exc)) from exc
            if str(getattr(exc, "code", "")) == "session_busy":
                raise
            sealed_fields = events.interrupted_message_fields(
                state, str(exc), lifecycle="failed",
                code=str(getattr(exc, "code", "") or "run_failed"),
                error=exc,
            )
            messages = list(state.get("messages") or [])
            reply: State | None = None
            if sealed_fields:
                reply = {
                    **_message(_visible_agent_label(state), ""),
                    "status": "FAILED",
                    **sealed_fields,
                }
                reply = attach_semantic_message_blocks(reply, lifecycle="failed")
                messages.append(reply)
            failure_patch: State = {
                "messages": messages,
                "status": "failed",
                "chat_steer_available": False,
                "chat_delivery_phase": None,
                "awaiting_continue": getattr(exc, "code", "") == "output_limit",
                "approval_required": None,
                "pending_tool_steps": [],
                "pending_model_requests": None,
                "pending_subtasks": [],
                "assistant_stream": RunnerLifecycleEvents.reset_state_patch(
                    events.turn_id
                )["assistant_stream"],
                "foreground_shell": None,
                **_worktree_status_patch(state),
            }
            state.update(failure_patch)
            self._store(run_id, state)
            failure_patch["pending_chat_queue"] = state["pending_chat_queue"]
            await self._checkpoint_progress(run_id, state, transport)
            await transport.state_patch(failure_patch)
            if reply is not None:
                await transport.message(reply)
            await transport.error(
                code=str(getattr(exc, "code", "") or "run_failed"),
                message=str(exc),
            )
            return state
        finally:
            accepting_events = False
            self._deps.hooks.finish_activity(
                run_id=run_id,
                turn_id=events.turn_id,
                outcome=activity_outcome,
                model=request.activity_model or request.model_id,
                engine=request.activity_engine or request.agent_id,
                # Derive presentation from the existing live owner, not persisted
                # stale status or a second native task registry. A stopped producer
                # awaiting cleanup and a delivered approval are no longer working.
                other_running=self._other_turn_running(run_id),
            )

    def _other_turn_running(self, run_id: str) -> bool:
        return any(
            other_id != run_id
            and operation.kind == "turn"
            and not operation.task.done()
            and self._deps.load_state(other_id).get("status") == "running"
            for other_id, operation in self._active.items()
        )

    def _release_paused_activity(self, run_id: str, turn_id: str) -> None:
        # Approval pauses have already left the execution coroutine. Declining
        # or stopping them won't run its finally block again.
        self._deps.hooks.finish_activity(
            run_id=run_id, turn_id=turn_id, outcome="cancelled", model=None,
            engine=None, other_running=self._other_turn_running(run_id),
        )

    def is_stopping(self, run_id: str) -> bool:
        """Includes failed cleanup until the original Stop retry succeeds."""
        active = self._active.get(run_id)
        return active is not None and active.kind == "stop"

    def can_observe(self, run_id: str) -> bool:
        state = self._deps.load_state(run_id)
        return (run_id not in self._active and not self._queue.snapshot(run_id)
                and state.get("status") == "idle" and not state.get("awaiting_continue")
                and not state.get("workflow_id") and self._deps.conversation_scope(run_id) == "task")

    async def stop(
        self,
        run_id: str,
        transport: ChatTransport | None = None,
        *,
        log_line: str | None = None,
    ) -> State:
        transport = transport or self._latest_transport.get(run_id)
        active = self._active.get(run_id)
        if active is not None and active.kind == "stop" and not active.task.done():
            return await asyncio.shield(active.task)
        task = asyncio.create_task(self._stop_owned(
            run_id, transport, previous=active.task if active else None, log_line=log_line,
        ))
        operation = _RunOperation(task, "stop")
        self._active[run_id] = operation

        def release(_task: asyncio.Task[State]) -> None:
            # A failed cleanup still owns a possibly live command. Keep new
            # work in the FIFO until an explicit Stop retry cleans it up.
            succeeded = not _task.cancelled() and _task.exception() is None
            if succeeded and self._active.get(run_id) is operation:
                self._active.pop(run_id, None)

        task.add_done_callback(release)
        # Client disconnects do not release ownership before process cleanup
        # and the final commit. Concurrent Stop calls share this same task.
        return await asyncio.shield(task)

    async def _stop_owned(
        self,
        run_id: str,
        transport: ChatTransport | None,
        *,
        previous: asyncio.Task[State] | None,
        log_line: str | None,
    ) -> State:
        state = dict(self._deps.load_state(run_id))
        # Prevent the existing FIFO from draining during cancellation. Preserve
        # live facts until the producer has stopped, then seal/reset atomically.
        state["awaiting_continue"] = True
        state["chat_steer_available"] = False
        state["chat_delivery_phase"] = None
        self._store(run_id, state)
        from src.plain_chat_pool_queue import clear_pool_queue_state_patch, withdraw_turn

        withdraw_turn(run_id)  # Request is already durable in the canonical FIFO.
        if previous is not None and not previous.done():
            previous.cancel()
            try:
                await previous
            except asyncio.CancelledError:
                pass
        from src.mcp_pending import pop_pending

        pop_pending(run_id)
        if self._deps.interrupt is not None:
            # Async cancellation ends the producer; owned command cleanup must
            # also succeed before publishing idle. A retry reaches this even
            # when the previous producer has already exited.
            await self._deps.interrupt(run_id)
        self._queue.on_stop(run_id)
        state = dict(self._deps.load_state(run_id))

        async def apply_patch(event_patch: State) -> None:
            nonlocal state
            state, visible = self._merge_event_patch(state, event_patch)
            self._store(run_id, state)
            if transport is not None:
                await transport.state_patch(visible)

        paused = state.get("status") == "awaiting_human"
        events = RunnerLifecycleEvents.from_state(apply_patch, state)
        sealed_fields = events.interrupted_message_fields(state, "", lifecycle="cancelled")
        reply: State | None = None
        messages = list(state.get("messages") or [])
        if sealed_fields:
            reply = attach_semantic_message_blocks({
                **_message(_visible_agent_label(state), ""), **sealed_fields,
            }, lifecycle="cancelled")
            messages.append(reply)
        else:
            self._retain_requests_without_bubble(messages, state, events.turn_id)
        patch = {
            "messages": messages,
            "status": "refining" if state.get("workflow_id") else "idle",
            "approval_required": None,
            "awaiting_continue": not bool(state.get("workflow_id")),
            "pending_tool_steps": [],
            "pending_subtasks": [],
            **RunnerLifecycleEvents.reset_state_patch_for_state(state),
            "foreground_shell": None,
            **clear_pool_queue_state_patch(),
        }
        if state.get("shell_session_status") == "queued_pool":
            patch["shell_session_status"] = "ready"
        if log_line:
            patch["terminal_logs"] = list(state.get("terminal_logs") or []) + [log_line]
        state.update(patch)
        self._store(run_id, state, owned_external_fields=frozenset({
            *clear_pool_queue_state_patch(),
            *( ["shell_session_status"] if "shell_session_status" in patch else [] ),
        }))
        if paused:
            self._release_paused_activity(run_id, events.turn_id)
        patch["pending_chat_queue"] = state["pending_chat_queue"]
        await self._checkpoint_progress(run_id, state, transport)
        if transport is not None:
            await transport.state_patch(patch)
            if reply is not None:
                await transport.message(reply)
            if log_line:
                await transport.log(log_line)
        return state

    def prepare_continuation(
        self, request: ChatTurnRequest, queued_message_id: str | None = None,
    ) -> ChatTurnRequest | None:
        """Resume the persisted FIFO before falling back to a generic prompt.

        Selection and run_turn's ownership claim execute without an intervening
        await. Never dequeue here: only the existing User receipt consumes input.
        A retry of an explicit queue item must not advance a different item.
        """
        run_id = request.run_id
        from src.session_guard import session_is_frozen

        if session_is_frozen(run_id):
            raise ContinuationUnavailableError("会话已冻结，请在交接关系中恢复后再继续；队列已保留。")
        queued = self._queue.snapshot(run_id)
        if queued_message_id and self._queue.was_consumed(run_id, queued_message_id):
            if not any(item.owns_message_id(queued_message_id) and not item.persist_user for item in queued):
                return None
        state = self._deps.load_state(run_id)
        active = self._active.get(run_id)
        if state.get("workflow_id") or state.get("status") == "awaiting_human" or state.get("approval_required"):
            raise ContinuationUnavailableError("等待你回答问题或确认操作，请先处理当前确认卡；队列已保留。")
        if state.get("status") in {"running", "refining"} or (
            active is not None and (active.kind == "stop" or not active.task.done())
        ):
            raise ContinuationUnavailableError("当前回合仍在运行或停止中，请等待停止完成；队列已保留。")
        if queued_message_id and (not queued or not queued[0].owns_message_id(queued_message_id)):
            raise ContinuationUnavailableError("队列已变化，请核对下一条消息后再发送；本次未发送其他内容。")
        return ChatTurnRequest.from_queued(run_id, queued[0]) if queued else request

    async def resolve_approval(
        self,
        run_id: str,
        transport: ChatTransport,
        *,
        decision: str,
        instructions: str,
        pending: State,
        consume_pending: Callable[[], Any] | None = None,
    ) -> State:
        """Apply the upstream Plan/Question/tool gate state machine, then resume."""
        active = self._active.get(run_id)
        if consume_pending is not None and active is not None and (active.kind == "stop" or not active.task.done()):
            from src.workflow_runtime import WorkflowBusyError

            raise WorkflowBusyError("当前回合仍在收尾，确认事项已保留，请稍后重试。")
        if active is not None and active.kind == "stop":
            # A stale decision is not a second Stop caller. In particular it
            # must not route a cleanup failure into ordinary turn recovery.
            return dict(self._deps.load_state(run_id))
        state = dict(self._deps.load_state(run_id))
        transition = project_approval_decision(
            [
                dict(item)
                for item in state.get("messages") or []
                if isinstance(item, dict)
            ],
            pending,
            decision=decision,
            instructions=instructions,
        )
        if consume_pending is not None:
            consume_pending()
        self._latest_transport[run_id] = transport
        task = asyncio.create_task(self._resolve_approval_owned(
            run_id, transport, state=state, pending=pending, transition=transition,
        ))
        operation = _RunOperation(
            task, expert_snapshot=pending.get("expert_snapshot"),
            skill_invocations=list(pending.get("skill_invocations") or []),
            model_snapshot=deepcopy(pending.get("model_snapshot")),
        )
        self._active[run_id] = operation
        try:
            state = await task
        finally:
            if self._active.get(run_id) is operation:
                self._active.pop(run_id, None)
        if transition.action == "reject":
            return state
        return await self._drain_next_queued_turn(run_id, state)

    async def _resolve_approval_owned(
        self,
        run_id: str,
        transport: ChatTransport,
        *,
        state: State,
        pending: State,
        transition: ApprovalDecisionTransition,
    ) -> State:
        # Receipt delivery and the resumed provider share the same active task.
        # Stop can cancel either phase without an unowned startup window.

        if transition.action == "resume_revision":
            state.update(
                {
                    "messages": transition.messages,
                    "status": "running",
                    "approval_required": None,
                }
            )
            self._store(run_id, state)
            await transport.state_patch(
                {
                    "messages": transition.messages,
                    "status": "running",
                    "approval_required": None,
                }
            )
            return await self._run_turn_owned(
                ChatTurnRequest(
                    run_id=run_id,
                    text="",
                    agent_id=str(pending.get("agent_id") or "") or None,
                    model_id=pending.get("model_id"),
                    model_snapshot=deepcopy(pending.get("model_snapshot")),
                    expert_snapshot=pending.get("expert_snapshot"),
                    skill_invocations=tuple(pending.get("skill_invocations") or ()),
                    persist_user=False,
                    approval_resume={
                        "mcp_resume": {
                            "chat_messages": transition.chat_messages,
                            "servers": list(pending.get("servers") or []),
                            "answer_prefix": str(pending.get("answer_prefix", "")),
                            "output_limit_recoveries": int(pending.get("output_limit_recoveries", 0)),
                        }
                    },
                ),
                transport,
            )

        if transition.action == "reject":
            state["messages"] = transition.messages
            self._store(run_id, state)
            return await self.reject_approval(
                run_id,
                transport,
                reason=transition.rejection_reason,
            )

        if transition.kind == "tool" and transition.approve_for_session:
            from src.mcp_pending import record_mcp_approval

            record_mcp_approval(
                run_id,
                str(pending.get("func_name") or ""),
                transition.func_args,
            )

        state.update(
            {
                "messages": transition.messages,
                "status": "running",
                "approval_required": None,
            }
        )
        self._store(run_id, state)
        await transport.state_patch(
            {
                "messages": transition.messages,
                "status": "running",
                "approval_required": None,
            }
        )
        return await self._run_turn_owned(
            ChatTurnRequest(
                run_id=run_id,
                text="",
                agent_id=str(pending.get("agent_id") or "") or None,
                model_id=pending.get("model_id"),
                model_snapshot=deepcopy(pending.get("model_snapshot")),
                expert_snapshot=pending.get("expert_snapshot"),
                skill_invocations=tuple(pending.get("skill_invocations") or ()),
                persist_user=False,
                approval_resume={
                    "approved_tool": {
                        "tool_call_id": str(pending.get("tool_call_id") or ""),
                        "func_name": str(pending.get("func_name") or ""),
                        "func_args": transition.func_args,
                        "step_idx": int(pending.get("step_idx") or 0),
                        "step_id": str(pending.get("step_id") or ""),
                        "files_changed": list(pending.get("files_changed") or []),
                        "html_wrapup_nudged": bool(pending.get("html_wrapup_nudged")),
                        "answer_prefix": str(pending.get("answer_prefix", "")),
                        "output_limit_recoveries": int(pending.get("output_limit_recoveries", 0)),
                    },
                    "mcp_resume": {
                        "chat_messages": transition.chat_messages,
                        "servers": list(pending.get("servers") or []),
                        "answer_prefix": str(pending.get("answer_prefix", "")),
                        "output_limit_recoveries": int(pending.get("output_limit_recoveries", 0)),
                    },
                },
            ),
            transport,
        )

    async def reject_approval(
        self,
        run_id: str,
        transport: ChatTransport,
        *,
        reason: str,
    ) -> State:
        state = dict(self._deps.load_state(run_id))
        sealed_steps: list[State] = []
        for item in state.get("pending_tool_steps") or []:
            step = dict(item)
            if step.get("status") == "awaiting":
                step["status"] = "failed"
                step["detail"] = reason
            sealed_steps.append(step)
        stream = (
            dict(state.get("assistant_stream"))
            if isinstance(state.get("assistant_stream"), dict)
            else None
        )
        lifecycle = RunnerLifecycleEvents(
            transport.state_patch,
            assistant_stream=stream,
            tool_steps=sealed_steps,
        )
        content_blocks = lifecycle.sealed_content_blocks(None, sealed_steps)
        evidence: State | None = None
        if sealed_steps or content_blocks:
            evidence = {
                **_message(_visible_agent_label(state), ""),
                "turnId": lifecycle.segment_id,
                "executionTurnId": lifecycle.turn_id,
                "text": "".join(str(b.get("text") or "") for b in content_blocks if b.get("kind") == "answer"),
                **({"toolSteps": sealed_steps} if sealed_steps else {}),
                **({"contentBlocks": content_blocks} if content_blocks else {}),
                **({"modelRequests": state["pending_model_requests"]}
                   if state.get("pending_model_requests") else {}),
                **({"executionSteps": stream["execution_steps"]}
                   if stream and stream.get("execution_steps") is not None else {}),
            }
            evidence = attach_semantic_message_blocks(evidence, lifecycle="failed")
        messages = list(state.get("messages") or [])
        if evidence is not None:
            messages.append(evidence)
        else:
            self._retain_requests_without_bubble(messages, state, lifecycle.turn_id)
        patch: State = {
            "messages": messages,
            "status": "idle",
            "awaiting_continue": True,
            "chat_steer_available": False,
            "chat_delivery_phase": None,
            "pending_tool_steps": [],
            "pending_model_requests": None,
            "pending_subtasks": [],
            "assistant_stream": RunnerLifecycleEvents.reset_state_patch(
                lifecycle.turn_id
            )["assistant_stream"],
            "approval_required": None,
        }
        state.update(patch)
        self._store(run_id, state)
        self._release_paused_activity(run_id, lifecycle.turn_id)
        await transport.state_patch(patch)
        if evidence is not None:
            await transport.message(evidence)
        return state


class SynchronousRunnerLifecycle:
    """Use the canonical async Runner projection from synchronous workflow nodes."""

    def __init__(
        self,
        state: State,
        emit_patch: Callable[[State], None],
        *,
        workspace_path: str = "",
    ) -> None:
        self.state = dict(state)
        self._emit_patch = emit_patch
        self._loop = asyncio.new_event_loop()
        reset = RunnerLifecycleEvents.reset_state_patch(
            f"workflow-turn_{uuid.uuid4().hex[:12]}"
        )
        self.state.update(reset)
        self._emit_patch(dict(reset))

        async def apply_patch(patch: State) -> None:
            self.state, visible = ChatRunner._merge_event_patch(self.state, patch)
            self._emit_patch(visible)

        self.events = RunnerLifecycleEvents.from_state(
            apply_patch,
            self.state,
            workspace_path=workspace_path,
        )
        self._provider = EngineLifecycleProjector(self.events.emit)
        self._closed = False
        from src.llm.context_usage import capture_model_requests

        self._capture = capture_model_requests(
            purpose="workflow",
            on_update=lambda measured: self._emit_patch({"pending_model_requests": measured}),
        )
        self._measured = self._capture.__enter__()

    def _run(self, operation: Awaitable[None]) -> None:
        if self._closed:
            return
        self._loop.run_until_complete(operation)

    def on_text_delta(self, delta: str) -> None:
        self._run(self._provider.text_delta(delta))

    def on_reasoning_delta(self, delta: str) -> None:
        self._run(self._provider.reasoning_delta(delta))

    def on_tool_step(self, step: dict[str, object]) -> None:
        self._run(self._provider.tool_step(dict(step)))

    def on_text_reset(self) -> None:
        self._run(self._provider.text_reset())

    def emit(self, kind: str, payload: Any) -> None:
        """Project an already-typed ReAct lifecycle event without reinterpreting it."""
        self._run(self.events.emit(kind, payload))

    def react_callbacks(self):
        """Expose the Runner projection through the ReAct loop's typed callbacks."""
        from src.mcp_react import ReActLifecycleCallbacks

        return ReActLifecycleCallbacks(
            on_reasoning=lambda payload: self.emit("reasoning", payload),
            on_assistant_delta=lambda payload: self.emit(
                "assistant_delta", payload
            ),
            on_assistant_seal=lambda payload: self.emit("assistant_seal", payload),
            on_assistant_reset=lambda: self.emit("assistant_reset", None),
            on_tool_step=lambda payload: self.emit("tool_step", payload),
            on_files_changed=lambda payload: self.emit("files_changed", payload),
            on_todo=lambda payload: self.emit("todo", payload),
            on_goal=lambda payload: self.emit("goal", payload),
            on_question=lambda payload: self.emit("question", payload),
            on_verification=lambda payload: self.emit("verification", payload),
            on_diff=lambda payload: self.emit("diff", payload),
            on_diagnostics=lambda payload: self.emit("diagnostics", payload),
            on_run_stats=lambda payload: self.emit("run_stats", payload),
            on_loop_step=lambda payload: self.emit("loop_step", payload),
            on_subtask=lambda payload: self.emit("subtask", payload),
            on_background_job=lambda payload: self.emit("background_job", payload),
        )

    def finish_message_fields(
        self,
        reply_text: str | None,
        *,
        files_changed: tuple[str, ...] | list[str] = (),
    ) -> State:
        self._run(self._provider.finish())
        self._close_capture()
        fields = self.events.sealed_message_fields(
            self.state,
            reply_text,
            files_changed=files_changed,
        )
        self.close()
        return fields

    def fail_message_fields(self, reason: str, *, error: BaseException | None = None) -> State:
        self._run(self._provider.finish())
        self._close_capture()
        fields = self.events.interrupted_message_fields(self.state, reason, lifecycle="failed", error=error)
        self.close()
        return fields

    def reset_state_patch(self) -> State:
        return RunnerLifecycleEvents.reset_state_patch(self.events.turn_id)

    def _close_capture(self) -> None:
        if self._capture is None:
            return
        self._capture.__exit__(None, None, None)
        self._capture = None
        if any(self._measured.get(key) for key in (
            "requests", "omitted", "incomplete", "cliTurns", "cliOmitted",
        )):
            self.state["pending_model_requests"] = self._measured

    def close(self) -> None:
        if self._closed:
            return
        self._close_capture()
        self._closed = True
        self._loop.close()
