"""Canonical in-process access to persisted run state.

Application assembly, HTTP routes, headless execution, and background services
share this module instead of importing each other.  The exported dictionary is
kept stable so legacy callers that clear ``src.main._run_states`` continue to
clear the same store.
"""

from __future__ import annotations

import logging
from copy import deepcopy
from typing import Any

from src.state import ClutchState, initial_state

run_states: dict[str, ClutchState] = {}
logger = logging.getLogger(__name__)

_OPTIONAL_PATCH_KEYS = frozenset(
    {
        "selected_expert_id",
        "hybrid_executions",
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
        "worktree_isolation",
        "refining_node_id",
        "refine_draft_output",
        "refine_agent_id",
        "pending_model_requests",
        "human_checkpoint_id",
    }
)


def get_or_create_run(run_id: str) -> ClutchState:
    if run_id not in run_states:
        from src.run_state_store import load_run_state, save_run_state
        from src.session_paths import require_clutch_session

        require_clutch_session(run_id)
        persisted = load_run_state(run_id)
        if persisted and persisted.get("shell_session_status") == "queued_pool":
            # Only the canonical runtime's cold acquisition may revoke a disk
            # lease. Ordinary disk refreshes must not interrupt a live owner.
            from src.plain_chat_pool_queue import clear_pool_queue_state_patch

            unfinished = persisted.get("status") == "running" or bool(persisted.get("pending_chat_queue"))
            stream = {"last_seq": 0, "blocks": []}
            if turn_id := (persisted.get("assistant_stream") or {}).get("turn_id"):
                stream["turn_id"] = turn_id
            persisted.update(clear_pool_queue_state_patch())
            persisted.update(
                status="idle", shell_session_status="ready", awaiting_continue=unfinished,
                assistant_stream=stream, pending_tool_steps=[], pending_subtasks=[],
                pending_model_requests=None, chat_steer_available=False,
            )
            save_run_state(persisted)
        elif persisted and persisted.get("status") == "running" and not persisted.get("workflow_id"):
            from src.chat_runtime_registry import get_chat_runner

            persisted = get_chat_runner().recover_interrupted_run(persisted)
            save_run_state(persisted)
        run_states[run_id] = persisted if persisted else initial_state(run_id)
    return run_states[run_id]


def commit_run_state(run_id: str, state: ClutchState) -> ClutchState:
    from src.memory_db import mirror_run
    from src.run_state_store import save_run_state

    save_run_state(state)
    run_states[run_id] = state
    # Memory projection is fail-soft by contract; mirror_run owns its own error
    # boundary and must never become a second source of run truth.
    mirror_run(dict(state))
    return state


def checkpoint_run_state(run_id: str, state: ClutchState) -> ClutchState:
    """Persist reconnect-safe live state without reprojecting sealed history."""

    from src.run_state_store import save_run_state

    save_run_state(state)
    run_states[run_id] = state
    return state


def merge_run_patch(state: ClutchState, patch: dict[str, Any]) -> ClutchState:
    merged = dict(state)
    for key, value in patch.items():
        if key in merged or key in _OPTIONAL_PATCH_KEYS:
            merged[key] = value  # type: ignore[literal-required, index]
    # Copy the resulting paths, not obsolete values that the patch replaces.
    # Callers still mutate nested state directly; unmodified mutable paths must
    # remain detached until those callers have a copy-on-write contract.
    return deepcopy(merged)
