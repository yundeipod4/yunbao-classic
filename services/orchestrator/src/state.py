"""ClutchState — LangGraph SSOT contract (aligned with packages/shared-types)."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, NotRequired, TypedDict

ClutchRunStatus = Literal[
    "idle", "running", "failed", "passed", "awaiting_human", "refining"
]


class ClutchState(TypedDict):
    run_id: str
    workflow_id: str
    workflow_start_message_id: NotRequired[str]
    current_instruction: str
    active_node_id: str
    active_agent: str
    status: ClutchRunStatus
    messages: list[dict[str, object]]
    terminal_logs: list[str]
    changed_files: list[str]
    pending_tool_steps: NotRequired[list[dict[str, object]]]
    pending_model_requests: NotRequired[dict[str, Any] | None]
    approval_required: NotRequired[dict[str, object] | None]
    human_checkpoint_id: NotRequired[str]
    live_reasoning: NotRequired[str]
    live_response: NotRequired[str]
    assistant_stream: NotRequired[dict[str, object]]
    agent_todos: NotRequired[list[dict[str, object]]]
    agent_todo_turn_ids: NotRequired[dict[str, str]]
    agent_goal: NotRequired[dict[str, object] | None]
    question_card: NotRequired[dict[str, object] | None]
    pending_subtasks: NotRequired[list[dict[str, object]]]
    bg_jobs: NotRequired[list[dict[str, object]]]
    legacy_shell_history: NotRequired[list[dict[str, object]]]
    foreground_shell: NotRequired[dict[str, object] | None]
    verification_report: NotRequired[dict[str, object] | None]
    diff_summary: NotRequired[dict[str, object] | None]
    chat_diagnostics: NotRequired[list[dict[str, object]]]
    run_stats: NotRequired[dict[str, object]]
    awaiting_continue: NotRequired[bool]
    chat_steer_available: NotRequired[bool]
    chat_delivery_phase: NotRequired[Literal["executing", "model", "tools", "settling"] | None]
    pending_chat_queue: NotRequired[list[dict[str, object]]]
    selected_expert_id: NotRequired[str | None]
    workspace_id: NotRequired[str]
    workspace_path: NotRequired[str]
    conversation_scope: NotRequired[Literal["task", "note_companion"]]
    worktree_isolation: NotRequired[dict[str, object] | None]
    session_tokens: int
    session_cost_usd: float
    token_input: int
    token_output: int
    cli_session_id: str
    cli_session_agent_id: str
    context_used: NotRequired[
        int
    ]  # 当前上下文占用 token（逐轮覆盖，对齐云宝 Context 4K/1.0M 的分子）
    context_window: NotRequired[int]  # 当前模型上下文窗口上限（分母）
    hybrid_executions: NotRequired[dict[str, dict[str, object]]]
    shell_session_status: NotRequired[str]
    shell_pool_blocker_run_ids: NotRequired[list[str]]
    shell_pool_blockers: NotRequired[list[dict[str, str]]]
    shell_pool_queue_position: NotRequired[int]
    shell_pool_queue_depth: NotRequired[int]
    refining_node_id: NotRequired[str]
    refine_draft_output: NotRequired[str]
    refine_agent_id: NotRequired[str]


def read_cli_session_id(state: Mapping[str, Any]) -> str:
    """Read CLI session id; accepts legacy `claude_session_id` from older state files."""
    return str(
        state.get("cli_session_id") or state.get("claude_session_id", "")
    ).strip()


def read_cli_session_agent_id(state: Mapping[str, Any]) -> str:
    """Read owning agent id; accepts legacy `claude_session_agent_id`."""
    return str(
        state.get("cli_session_agent_id") or state.get("claude_session_agent_id", "")
    ).strip()


def cli_session_patch(session_id: str | None, agent_id: str) -> dict[str, str]:
    if session_id:
        return {"cli_session_id": session_id, "cli_session_agent_id": agent_id}
    return {"cli_session_id": "", "cli_session_agent_id": ""}


def release_steer_inputs(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Release live offers back to their original FIFO entries, including legacy offers."""
    result = []
    for item in items:
        if item.get("steer"):
            result.extend(item.get("return_inputs") or [{**item, "steer": False}])
        else:
            result.append(item)
    return result


def initial_state(run_id: str, workflow_id: str = "") -> ClutchState:
    return ClutchState(
        run_id=run_id,
        workflow_id=workflow_id,
        workflow_start_message_id="",
        current_instruction="",
        active_node_id="",
        active_agent="",
        status="idle",
        messages=[],
        terminal_logs=[],
        changed_files=[],
        pending_tool_steps=[],
        approval_required=None,
        live_reasoning="",
        live_response="",
        assistant_stream={"last_seq": 0, "blocks": []},
        agent_todos=[],
        agent_goal=None,
        question_card=None,
        pending_subtasks=[],
        bg_jobs=[],
        foreground_shell=None,
        verification_report=None,
        diff_summary=None,
        chat_diagnostics=[],
        run_stats={"tool_steps": 0, "max_steps": 0},
        awaiting_continue=False,
        chat_steer_available=False,
        chat_delivery_phase=None,
        pending_chat_queue=[],
        workspace_id="",
        workspace_path="",
        conversation_scope="task",
        worktree_isolation=None,
        session_tokens=0,
        session_cost_usd=0.0,
        token_input=0,
        token_output=0,
        cli_session_id="",
        cli_session_agent_id="",
    )
