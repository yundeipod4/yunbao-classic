"""Runtime services for Terminal Orchestra dispatch state transitions."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Awaitable, Callable

from src.handoff_writer import write_handoff_markdown
from src.terminal_orchestra import transition_handoff_layout
from src.workspace import resolve_run_execution_workspace

logger = logging.getLogger(__name__)

StateLoader = Callable[[str], dict[str, Any]]
StatePatchApplier = Callable[[str, dict[str, Any]], dict[str, Any]]
StatePatchPublisher = Callable[
    [str, dict[str, Any], dict[str, Any]], Awaitable[None]
]
HandoffWriter = Callable[..., tuple[str, str]]


async def finalize_handoff_dispatch(
    *,
    run_id: str,
    workspace_path: str,
    sources: list[str],
    target: str,
    task: str,
    prompt: str,
    file_refs: list[str],
    dispatch_history: list[dict[str, object]],
    lane_transcripts: list[dict[str, object]],
    chat_messages: list[dict[str, object]],
    custom_file_name: str,
    entry_id: str,
    load_state: StateLoader,
    apply_state_patch: StatePatchApplier,
    publish_state_patch: StatePatchPublisher,
    writer: HandoffWriter | None = None,
) -> dict[str, Any]:
    """Replace the fallback handoff, then reveal its receiver using fresh state."""
    handoff_error = ""
    selected_writer = writer or write_handoff_markdown
    try:
        await asyncio.to_thread(
            selected_writer,
            workspace_path,
            sources=sources,
            target=target,
            task=task,
            prompt=prompt,
            file_refs=file_refs,
            dispatch_history=dispatch_history,
            lane_transcripts=lane_transcripts,
            chat_messages=chat_messages,
            skip_llm_summary=False,
            custom_file_name=custom_file_name,
        )
    except Exception as exc:  # fallback artifact remains valid
        handoff_error = str(exc).strip()[:400] or type(exc).__name__
        logger.warning(
            "Async handoff summary failed; retaining fallback run_id=%s: %s",
            run_id,
            handoff_error,
        )

    state = dict(load_state(run_id))
    dispatch_log = [dict(entry) for entry in state.get("dispatch_log") or []]
    matching_entry: dict[str, Any] | None = None
    for entry in dispatch_log:
        if str(entry.get("id") or "") == entry_id:
            matching_entry = entry
            break
    if matching_entry is None or matching_entry.get("step_status") != "generating_handoff":
        return {}

    if matching_entry.get("step_status") == "generating_handoff":
        matching_entry["step_status"] = "opening_terminal"
    if handoff_error:
        matching_entry["handoff_error"] = handoff_error
    else:
        matching_entry.pop("handoff_error", None)

    sessions = matching_entry.get("lane_sessions") or []
    target_lane_id = matching_entry.get("target_lane_id") or (sessions[-1].get("lane_id") if sessions else "")
    lanes = transition_handoff_layout(state, sources, target, target_lane_id=target_lane_id)
    focused_lane_id = next(
        (
            str(lane.get("lane_id") or "")
            for lane in lanes
            if lane.get("focused")
        ),
        str(state.get("focused_lane_id") or ""),
    )
    patch: dict[str, Any] = {
        "dispatch_log": dispatch_log,
        "pty_lanes": lanes,
        "focused_lane_id": focused_lane_id,
    }
    stored_state = apply_state_patch(run_id, patch)
    await publish_state_patch(run_id, stored_state, patch)
    return patch
