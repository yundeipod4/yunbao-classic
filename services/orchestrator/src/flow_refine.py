"""Flow pause → @agent hybrid refine → canonical workflow resume."""

from __future__ import annotations

import re
from typing import Any

from src.compiler.compiler import (
    CompilerState,
    WorkflowSession,
    compile_workflow,
    initial_compiler_state,
    is_awaiting_human_gate,
    workflow_run_config,
)
from src.preferences_storage import tr
from src.task_notes import TaskNoteError, normalize_task_note_materials
from src.terminal_logs import TAG_WORKFLOW, tagged
from src.workflow_runtime import WorkflowRecoveryError


_AT_MENTION_RE = re.compile(r"^@(\S+)\s*(.*)$", re.DOTALL)
_CONTINUE_RE = re.compile(r"^/(continue|resume)\b", re.I)
_FINAL_IMAGE_PROMPT_RE = re.compile(
    r'"final_image_prompt"\s*:\s*"((?:[^"\\]|\\.)*)"',
    re.DOTALL,
)


def workflow_mention_names(workflow: dict[str, Any] | None) -> list[str]:
    if not workflow:
        return []
    names: list[str] = []
    seen: set[str] = set()

    def add(name: str) -> None:
        token = name.strip()
        if token and token not in seen:
            seen.add(token)
            names.append(token)

    for node in ordered_agent_task_nodes(workflow):
        data = node.get("data") or {}
        add(str(data.get("label") or ""))
        agent_ref = str(data.get("agent") or "").strip()
        if agent_ref:
            from src.engine_router import find_agent

            record = find_agent(agent_ref)
            if record:
                add(str(record.get("name") or ""))
    return names


def parse_agent_mention(
    text: str,
    *,
    workflow: dict[str, Any] | None = None,
) -> tuple[str | None, str]:
    stripped = text.strip()
    if not stripped.startswith("@"):
        return None, stripped
    rest = stripped[1:].lstrip()
    for name in sorted(workflow_mention_names(workflow), key=len, reverse=True):
        if rest == name or rest.startswith(f"{name} "):
            return name, rest[len(name) :].strip()
    match = _AT_MENTION_RE.match(stripped)
    if not match:
        return None, stripped
    return match.group(1).strip(), match.group(2).strip()


def extract_final_image_prompt(text: str) -> str:
    body = text.strip()
    if not body:
        return ""
    try:
        import json

        data = json.loads(body)
        if isinstance(data, dict):
            prompt = str(data.get("final_image_prompt") or "").strip()
            if prompt:
                return prompt
    except json.JSONDecodeError:
        pass
    match = _FINAL_IMAGE_PROMPT_RE.search(body)
    if match:
        return match.group(1).replace("\\n", "\n").replace('\\"', '"').strip()
    return ""


def upstream_node_ids(workflow: dict[str, Any], node_id: str) -> list[str]:
    return [
        str(edge.get("source", ""))
        for edge in workflow.get("edges", [])
        if str(edge.get("target", "")) == node_id
    ]


def resolve_image_refine_prompt(
    *,
    session: WorkflowSession,
    refining_node_id: str,
    user_body: str,
    messages: list[dict[str, Any]],
) -> str:
    workflow = session.workflow
    outputs = dict(compiler_snapshot_values(session).get("node_outputs") or {})
    if not outputs:
        outputs = rebuild_node_outputs_from_messages(
            workflow, messages,
            start_message_id=str(compiler_snapshot_values(session).get("workflow_start_message_id") or ""),
        )

    upstreams = upstream_node_ids(workflow, refining_node_id)
    base_prompt = ""
    if len(upstreams) == 1:
        upstream_text = str(outputs.get(upstreams[0]) or "").strip()
        extracted = extract_final_image_prompt(upstream_text)
        # Match normal flow routing: pass full upstream output when no dedicated image key.
        base_prompt = extracted if extracted else upstream_text

    user_text = user_body.strip()
    if base_prompt and user_text:
        return f"{base_prompt}. {user_text}"
    if base_prompt:
        return base_prompt
    return user_text or "regenerate the image with the same scene"


def is_continue_command(text: str) -> bool:
    stripped = text.strip()
    if _CONTINUE_RE.match(stripped):
        return True
    return stripped in {"继续", "继续执行", "继续工作流"}


def refine_reply_ready_to_commit(reply_text: str) -> bool:
    """True when refine output is worth committing and auto-continuing downstream."""
    text = reply_text.strip()
    if not text:
        return False
    return not text.lower().startswith("error")


def compiler_snapshot_values(session: WorkflowSession) -> dict[str, Any]:
    snapshot = session.compiled.get_state(session.config)
    values = snapshot.values
    return dict(values) if values else {}


def infer_refining_node_id(
    *,
    clutch_active_node_id: str,
    compiler_values: dict[str, Any],
) -> str:
    explicit = str(compiler_values.get("active_node_id") or "").strip()
    outputs = dict(compiler_values.get("node_outputs") or {})
    if explicit and explicit in outputs:
        return explicit
    if explicit and explicit not in {"start", "end", ""}:
        return explicit
    if clutch_active_node_id.strip():
        return clutch_active_node_id.strip()
    if outputs:
        return list(outputs.keys())[-1]
    return explicit or clutch_active_node_id


def node_output_for_refine(
    *,
    session: WorkflowSession,
    node_id: str,
    messages: list[dict[str, Any]],
) -> str:
    values = compiler_snapshot_values(session)
    outputs = dict(values.get("node_outputs") or {})
    if node_id in outputs:
        return str(outputs[node_id])
    retained = rebuild_node_outputs_from_messages(
        session.workflow, messages,
        start_message_id=str(values.get("workflow_start_message_id") or ""),
    )
    return retained.get(node_id, "")


def build_refine_system_appendix(
    *,
    node_id: str,
    node_label: str,
    node_output: str,
) -> str:
    label = node_label or node_id or "step"
    body = node_output.strip() or "(no prior output captured)"
    return tr(
        (
            f"\n\n[Flow refine] You are revising workflow step «{label}» (node `{node_id}`).\n"
            f"Current committed output:\n{body}\n\n"
            "Apply the supervisor's feedback and return the revised output for this step only."
        ),
        (
            f"\n\n[Flow 精修] 你正在修订工作流步骤「{label}」（节点 `{node_id}`）。\n"
            f"当前已提交输出：\n{body}\n\n"
            "请根据监督者的修改意见，仅返回该步骤的修订结果。"
        ),
    )


def workflow_node_label(session: WorkflowSession, node_id: str) -> str:
    for node in session.workflow.get("nodes", []):
        if str(node.get("id", "")) == node_id:
            data = node.get("data") or {}
            return str(data.get("label") or data.get("agent") or node_id)
    return node_id


def continue_workflow_after_refine(
    session: WorkflowSession,
    *,
    node_id: str,
    node_output: str,
    task_messages: list[dict[str, Any]] | None = None,
) -> CompilerState:
    """Commit refined output for `node_id` and resume downstream workflow steps."""
    snapshot = session.compiled.get_state(session.config)
    values = dict(snapshot.values or {})
    node_outputs = dict(values.get("node_outputs") or {})
    node_outputs[node_id] = node_output
    values["node_outputs"] = node_outputs
    if task_messages:
        from src.workflow_projection import merge_workflow_messages

        start_id = values.get("workflow_start_message_id")
        refined = [message for message in task_messages
                   if (message.get("metadata") or {}).get("workflow") == {
                       "nodeId": node_id, "startMessageId": start_id, "completed": True}]
        values["task_messages"] = merge_workflow_messages(
            list(values.get("task_messages") or []), refined,
        )
    values["status"] = "running"
    values["active_node_id"] = node_id
    session.compiled.update_state(session.config, values, as_node=node_id)
    result = session.compiled.invoke(None, session.config)
    if is_awaiting_human_gate(session.compiled, session.config, session.workflow):
        gate_id = next(iter(session.compiled.get_state(session.config).next))
        return {
            **result,
            "active_node_id": gate_id,
            "active_agent": "Supervisor",
            "status": "awaiting_human",
        }
    return result


def pause_log_line() -> str:
    return tagged(
        TAG_WORKFLOW,
        tr(
            "Workflow paused for refine — @ an agent with feedback; downstream runs automatically after refine. Use Stop to pause first.",
            "工作流已暂停精修 — @ Agent 并输入修改意见，精修完成后自动继续下游。不满意可先点停止再重新 @。",
        ),
    )


def is_workflow_refine_eligible(state: dict[str, Any]) -> bool:
    if not str(state.get("workflow_id") or "").strip():
        return False
    return str(state.get("status") or "") in {"refining", "passed", "failed"}


def refine_triggered_by_message(
    text: str,
    *,
    status: str,
    workflow: dict[str, Any] | None = None,
) -> bool:
    if status == "refining":
        return True
    if is_continue_command(text):
        return True
    mention, _body = parse_agent_mention(text, workflow=workflow)
    return bool(mention)


def ordered_agent_task_nodes(workflow: dict[str, Any]) -> list[dict[str, Any]]:
    agent_nodes = [node for node in workflow.get("nodes", []) if node.get("type") == "agent_task"]
    if not agent_nodes:
        return []
    node_by_id = {str(node.get("id", "")): node for node in agent_nodes}
    edges_by_source: dict[str, list[str]] = {}
    for edge in workflow.get("edges", []):
        source = str(edge.get("source", ""))
        target = str(edge.get("target", ""))
        edges_by_source.setdefault(source, []).append(target)

    ordered: list[dict[str, Any]] = []
    visited: set[str] = set()
    queue = ["start"]
    while queue:
        current = queue.pop(0)
        for target in edges_by_source.get(current, []):
            if target in visited or target == "end":
                continue
            visited.add(target)
            node = node_by_id.get(target)
            if node:
                ordered.append(node)
            queue.append(target)
    return ordered or agent_nodes


def rebuild_node_outputs_from_messages(
    workflow: dict[str, Any],
    messages: list[dict[str, Any]],
    *,
    start_message_id: str = "",
) -> dict[str, str]:
    """Read explicit execution provenance, never map display names to nodes."""
    if not start_message_id:
        return {}
    node_ids = {str(node["id"]) for node in ordered_agent_task_nodes(workflow)}
    outputs: dict[str, str] = {}
    for message in messages:
        provenance = (message.get("metadata") or {}).get("workflow") or {}
        node_id = provenance.get("nodeId")
        if (
            message.get("agent") == "User"
            or provenance.get("startMessageId") != start_message_id
            or node_id not in node_ids
        ):
            continue
        if provenance.get("completed") is True:
            outputs[node_id] = message["text"]
        else:
            outputs.pop(node_id, None)
    return outputs


def workflow_node_id_for_agent(workflow: dict[str, Any], agent_id: str) -> str:
    token = agent_id.strip()
    if not token:
        return ""
    matching = [node for node in ordered_agent_task_nodes(workflow)
                if str((node.get("data") or {}).get("agent", "")).strip() == token]
    return str(matching[0].get("id", "")) if len(matching) == 1 else ""


def workflow_refine_target(
    workflow: dict[str, Any],
    state: dict[str, Any],
    text: str,
    agent_id: str | None,
    *,
    with_materials: bool = False,
) -> tuple[str, str, str]:
    """Resolve the existing node, not the first node sharing an Agent label."""
    from src.agent_storage import get_agent_by_id
    from src.engine_router import find_agent

    error_code = "MATERIAL_TARGET_UNSUPPORTED" if with_materials else "WORKFLOW_REFINE_TARGET_INVALID"
    not_submitted = "材料未提交。" if with_materials else "修改意见未提交。"
    mention, body = parse_agent_mention(text, workflow=workflow)
    nodes = ordered_agent_task_nodes(workflow)
    if mention:
        candidates = [
            node for node in nodes if node.get("data", {}).get("label") == mention
        ]
        if not candidates:
            agent = find_agent(mention)
            if agent and mention.casefold() not in {
                str(agent.get("id") or "").casefold(),
                str(agent.get("name") or "").casefold(),
            }:
                agent = None
            resolved = str(agent.get("id") or "") if agent else ""
            references = {resolved.casefold(), str(agent.get("name") or "").casefold()} if agent else set()
            candidates = [
                node for node in nodes
                if resolved and str(node.get("data", {}).get("agent") or "").casefold() in references
            ]
    else:
        candidates = [
            node for node in nodes if node["id"] == state.get("refining_node_id")
        ]
    if len(candidates) != 1:
        raise TaskNoteError(
            error_code, f"请用 @工作流步骤名称 明确唯一精修目标；{not_submitted}"
        )
    node = candidates[0]
    reference = str(node.get("data", {}).get("agent") or "clutch-agent").strip()
    agent = (get_agent_by_id(reference) or find_agent(reference)) if reference else None
    if agent and agent.get("profileKind") == "expert":
        raise TaskNoteError(
            error_code, f"专家不是工作流执行配置，请改选 AI 智能体；{not_submitted}"
        )
    resolved_id = str(agent.get("id") or "") if agent else ""
    exact_reference = bool(agent) and reference.casefold() in {
        resolved_id.casefold(), str((agent or {}).get("name") or "").casefold(),
    }
    if not body or not resolved_id or not exact_reference:
        raise TaskNoteError(
            error_code, f"请指定可用 Agent 并填写本次修改目的；{not_submitted}"
        )
    if agent_id and agent_id != resolved_id:
        raise TaskNoteError(
            error_code, f"精修步骤与所选 Agent 不一致，请重新核对；{not_submitted}"
        )
    return str(node["id"]), resolved_id, body


def ensure_workflow_session_for_refine(
    run_id: str,
    state: dict[str, Any],
    *,
    sessions: dict[str, WorkflowSession],
) -> WorkflowSession | None:
    existing = sessions.get(run_id)
    if existing is not None:
        return existing

    workflow_id = str(state.get("workflow_id") or "").strip()
    if not workflow_id:
        return None

    if state.get("status") == "awaiting_human":
        raise WorkflowRecoveryError("工作流审核检查点已丢失，不能用历史消息重建批准或重试。待审核状态与历史已保留。")

    start_message_id = str(state.get("workflow_start_message_id") or "")
    messages = list(state.get("messages") or [])
    start_message = next(
        (message for message in messages
         if message.get("id") == start_message_id and message.get("agent") == "User"),
        None,
    ) if start_message_id else None
    if start_message is None:
        raise WorkflowRecoveryError("缺少原工作流启动消息的明确关联，无法安全恢复精修输入。历史内容已保留，请先核对原任务与材料。")

    from src.workflow_storage import resolve_workflow

    workflow, _source = resolve_workflow(workflow_id)
    node_outputs = rebuild_node_outputs_from_messages(
        workflow, messages, start_message_id=start_message_id,
    )
    if not node_outputs:
        raise WorkflowRecoveryError("缺少可关联到本次工作流节点的已完成结果，无法安全恢复精修。历史内容已保留，不会自动重跑工具。")

    compiled = compile_workflow(workflow)
    config = workflow_run_config(run_id)
    session = WorkflowSession(compiled=compiled, config=config, workflow=workflow)

    refining_node_id = str(state.get("refining_node_id") or "") or infer_refining_node_id(
        clutch_active_node_id=str(state.get("active_node_id") or ""),
        compiler_values={
            "node_outputs": node_outputs,
            "active_node_id": str(state.get("active_node_id") or ""),
        },
    )
    if refining_node_id not in {str(node["id"]) for node in workflow["nodes"]}:
        raise WorkflowRecoveryError("原精修节点已不在当前工作流中，无法安全恢复；历史结果已保留。")
    compiler_state = initial_compiler_state(
        run_id,
        instruction=str(state.get("current_instruction") or ""),
        task_note_materials=normalize_task_note_materials(start_message.get("task_note_materials")),
        workflow_start_message_id=start_message_id,
    )
    compiler_state = {
        **compiler_state,
        "execution_context": (start_message.get("metadata") or {}).get("workflow", {}).get("executionContext", {}),
        "node_outputs": node_outputs,
        "active_node_id": refining_node_id,
        "status": "passed",
    }
    session.compiled.update_state(session.config, compiler_state, as_node=refining_node_id)
    sessions[run_id] = session
    return session
