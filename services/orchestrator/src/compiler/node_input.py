"""Resolve agent_task input from workflow graph state (D23)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class AgentTaskInput:
    instruction: str
    task_note_materials: list[dict[str, Any]]


def upstream_node_ids(workflow: dict[str, Any], node_id: str) -> list[str]:
    return [str(edge["source"]) for edge in workflow.get("edges", []) if str(edge["target"]) == node_id]


def resolve_agent_task_input(
    state: dict[str, Any],
    node: dict[str, Any],
    workflow: dict[str, Any],
) -> AgentTaskInput:
    """Keep the task/materials and the nearest upstream outputs on this branch."""
    data = node.get("data", {})
    if not isinstance(data, dict):
        data = {}
    node_instruction = str(data.get("instruction", "")).strip()
    user_instruction = str(state.get("current_instruction", "")).strip()
    outputs = state.get("node_outputs") or {}
    if not isinstance(outputs, dict):
        outputs = {}

    visited = {str(node["id"])}
    chunks: list[str] = []

    def visit(upstream: str) -> None:
        if upstream in visited or upstream == "start":
            return
        visited.add(upstream)
        output = str(outputs.get(upstream, "")).strip()
        if output:
            chunks.append(output)
            return
        # Checks/gates have no agent output; walk through them without loading
        # unrelated branches or every previous turn in the conversation.
        for parent in upstream_node_ids(workflow, upstream):
            visit(parent)

    for upstream in upstream_node_ids(workflow, str(node["id"])):
        visit(upstream)
    sections = [node_instruction, user_instruction]
    context = str(state.get("input_context") or "").strip()
    if context and context != user_instruction:
        sections.append(context)
    if chunks:
        sections.append("上游步骤结果：\n" + "\n\n".join(chunks))
    return AgentTaskInput("\n\n".join(section for section in sections if section),
                          state.get("task_note_materials", []))
