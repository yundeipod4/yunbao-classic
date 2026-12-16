"""Project LangGraph compiler state into ClutchState patches."""

from __future__ import annotations

from typing import Any

from src.compiler.compiler import CompilerState
from src.state import ClutchState
from src.terminal_logs import TAG_HUMAN, TAG_WORKFLOW, tagged


def _estimate_tokens(text: str) -> int:
    return max(1, len(text.split()))


def merge_workflow_messages(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Merge compiler messages once by stable ID across live and tail projection."""
    messages = list(existing)
    message_indices = {str(message["id"]): index for index, message in enumerate(messages)
                       if message.get("id")}
    for message in incoming:
        if not isinstance(message, dict):
            continue
        msg_id = str(message.get("id") or "")
        if msg_id and msg_id in message_indices:
            messages[message_indices[msg_id]] = message
            continue
        if not msg_id and message in messages:
            continue
        messages.append(message)
        if msg_id:
            message_indices[msg_id] = len(messages) - 1
    return messages


def token_patch_turn(state: ClutchState, *, user_text: str, assistant_text: str) -> dict[str, int | float]:
    input_tokens = state.get("token_input", 0) + _estimate_tokens(user_text)
    output_tokens = state.get("token_output", 0) + _estimate_tokens(assistant_text)
    total = input_tokens + output_tokens
    return {
        "token_input": input_tokens,
        "token_output": output_tokens,
        "session_tokens": total,
        "session_cost_usd": round(total * 0.00000015, 6),
    }


def project_graph_to_clutch(
    state: ClutchState,
    graph_result: CompilerState,
    *,
    workflow: dict[str, Any],
    instruction: str,
    prepend_logs: list[str] | None = None,
    include_logs: bool = True,
) -> dict[str, Any]:
    messages = list(state["messages"])
    logs = list(state["terminal_logs"])
    if include_logs:
        if prepend_logs:
            logs.extend(prepend_logs)
        messages = merge_workflow_messages(
            messages,
            list(graph_result.get("task_messages", [])),
        )
        logs.extend(graph_result.get("task_logs", []))
        logs.append(tagged(TAG_WORKFLOW, f"Active node → {graph_result['active_node_id']}"))
        if graph_result["status"] == "awaiting_human":
            logs.append(tagged(TAG_HUMAN, "Human gate reached — awaiting decision."))
    else:
        messages = merge_workflow_messages(
            messages,
            list(graph_result.get("task_messages", [])),
        )

    assistant_text = " ".join(
        str(message.get("text", ""))
        for message in graph_result.get("task_messages", [])
        if message.get("agent") != "User"
    )
    token_patch = (
        token_patch_turn(state, user_text=instruction, assistant_text=assistant_text)
        if instruction.strip() or assistant_text
        else {}
    )

    return {
        "workflow_id": workflow["id"],
        "current_instruction": graph_result["current_instruction"],
        "workflow_start_message_id": graph_result.get("workflow_start_message_id", ""),
        "messages": messages,
        "terminal_logs": logs,
        "active_node_id": graph_result["active_node_id"],
        "active_agent": graph_result["active_agent"],
        "status": graph_result["status"],
        "approval_required": graph_result.get("approval_required"),
        "human_checkpoint_id": graph_result.get("human_checkpoint_id", ""),
        **token_patch,
    }
