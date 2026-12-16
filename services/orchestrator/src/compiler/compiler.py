"""Compile validated workflow JSON into an executable LangGraph."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import Any, Callable, NotRequired, TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command

from src.agent_executor import execute_agent_task
from src.compiler.node_input import resolve_agent_task_input
from src.orchestrator.routing import route_next
from src.terminal_logs import TAG_CHECK, TAG_WORKFLOW, tagged
from src.workflow_runtime import emit_workflow_agent_step


def _stream_compiler_log(state: CompilerState, line: str, *, node_id: str | None = None) -> None:
    run_id = str(state.get("run_id", "")).strip()
    if not run_id:
        return
    from src.run_log_forwarder import get_forwarder

    get_forwarder(run_id).emit(line, node_id=node_id or str(state.get("active_node_id", "")))


class CompilerState(TypedDict):
    """Runtime state passed through compiled LangGraph nodes."""

    run_id: str
    active_node_id: str
    active_agent: str
    status: str
    check_result: str
    human_decision: str
    current_instruction: str
    workflow_start_message_id: NotRequired[str]
    task_note_materials: NotRequired[list[dict[str, Any]]]
    input_context: NotRequired[str]
    execution_context: NotRequired[dict[str, Any]]
    approval_required: NotRequired[dict[str, Any] | None]
    human_checkpoint_id: NotRequired[str]
    approval_resume: NotRequired[dict[str, Any] | None]
    node_outputs: dict[str, str]
    task_logs: list[str]
    task_messages: list[dict[str, Any]]


NodeHandler = Callable[[CompilerState, dict[str, Any], dict[str, Any]], CompilerState]


@dataclass(frozen=True)
class NodeMeta:
    id: str
    type: str


@dataclass(frozen=True)
class EdgeMeta:
    id: str
    source: str
    target: str
    when: str | None = None


def _handle_start(state: CompilerState, _node: dict[str, Any], _workflow: dict[str, Any]) -> CompilerState:
    task_logs = list(state.get("task_logs", []))
    line = tagged(TAG_WORKFLOW, "Workflow graph entered")
    task_logs.append(line)
    _stream_compiler_log(state, line, node_id="start")
    return {
        **state,
        "active_node_id": "start",
        "active_agent": "Orchestrator",
        "status": "running",
        "task_logs": task_logs,
    }


def _handle_agent_task(
    state: CompilerState,
    node: dict[str, Any],
    workflow: dict[str, Any],
) -> CompilerState:
    from src.workflow_cancel import WorkflowCancelled, is_workflow_cancelled

    run_id = str(state.get("run_id", ""))
    if is_workflow_cancelled(run_id):
        raise WorkflowCancelled(f"Workflow {run_id} stopped by supervisor")
    node_id = str(node.get("id", ""))
    node_data = node.get("data", {}) or {}
    agent_ref = str(node_data.get("agent", "")).strip()
    label = str(node_data.get("label", "")).strip()
    from src.engine_router import find_agent

    agent_dict = find_agent(agent_ref) if agent_ref else None
    if agent_dict and str(agent_dict.get("name", "")).strip():
        pending_agent = str(agent_dict["name"]).strip()
    else:
        pending_agent = label or agent_ref or "Agent"
    emit_workflow_agent_step(
        run_id,
        {
            "active_node_id": node_id,
            "active_agent": pending_agent,
            "status": "running",
        },
    )
    task_input = resolve_agent_task_input(state, node, workflow)
    from src.agent_type import is_clutch_agent, resolve_model_for_agent
    from src.llm.router import capture_execution_model, model_execution_scope
    from src.models_config import get_router

    context = state.get("execution_context") or {}
    resumed = state.get("approval_resume") or {}
    accepted = resumed.get("model_snapshot")
    if accepted is None and agent_dict and is_clutch_agent(agent_dict) and agent_dict.get("profileKind") != "expert":
        spec, _ = resolve_model_for_agent(get_router(), agent_dict,
                                         session_model_id=context.get("model_id") if agent_dict.get("builtin") else None,
                                         resume_model_id=resumed.get("model_id"))
        accepted = capture_execution_model(spec)
    with model_execution_scope(accepted["id"] if accepted else "", accepted):
        result = execute_agent_task(
            node_data,
            instruction=task_input.instruction,
            run_id=run_id,
            node_id=node_id,
            **({"task_note_materials": task_input.task_note_materials} if task_input.task_note_materials else {}),
            **({"execution_context": state["execution_context"]} if state.get("execution_context") else {}),
            **({"approval_resume": state["approval_resume"]} if state.get("approval_resume") else {}),
        )
    task_logs = list(state.get("task_logs", []))
    task_messages = list(state.get("task_messages", []))
    task_logs.extend(result.logs)
    result_message = result.message
    if result_message is not None:
        result_message = {
            **result_message,
            "metadata": {
                **(result_message.get("metadata") or {}),
                "workflow": {
                    "startMessageId": state.get("workflow_start_message_id", ""),
                    "nodeId": node_id,
                    "completed": not result.failed and result.approval_required is None,
                },
            },
        }
        task_messages.append(result_message)
    node_outputs = dict(state.get("node_outputs") or {})
    if result.approval_required is None:
        node_outputs[node_id] = result.output
    approval = ({**result.approval_required, "node_id": node_id}
                if result.approval_required is not None else None)
    if result.failed:
        from src.preferences_storage import tr
        from src.workflow_cancel import WorkflowStepFailed

        stop_line = tagged(
            TAG_WORKFLOW,
            tr(
                f"Workflow stopped: step «{label or pending_agent}» failed — downstream steps skipped.",
                f"工作流已停止：步骤「{label or pending_agent}」失败，后续步骤已跳过。",
            ),
        )
        task_logs.append(stop_line)
        _stream_compiler_log(state, stop_line, node_id=node_id)
        emit_workflow_agent_step(
            run_id,
            {
                "new_messages": (
                    [result_message] if result_message is not None else []
                ),
                "active_node_id": node_id,
                "active_agent": result.agent,
                "status": "failed",
                **(result.state_patch or {}),
            },
        )
        raise WorkflowStepFailed(
            run_id=run_id,
            node_id=node_id,
            agent=result.agent,
            message=result.output,
        )
    emit_workflow_agent_step(
        run_id,
        {
            "new_messages": (
                [result_message] if result_message is not None else []
            ),
            "active_node_id": node_id,
            "active_agent": result.agent,
            "status": "awaiting_human" if approval else "running",
            "approval_required": approval,
            **(result.state_patch or {}),
        },
    )
    if is_workflow_cancelled(run_id):
        raise WorkflowCancelled(f"Workflow {run_id} stopped by supervisor")
    return {
        **state,
        "active_node_id": node_id,
        "active_agent": result.agent,
        "status": "awaiting_human" if approval else "running",
        "approval_required": approval,
        "approval_resume": None,
        "node_outputs": node_outputs,
        "task_logs": task_logs,
        "task_messages": task_messages,
    }


def _handle_check(state: CompilerState, node: dict[str, Any], _workflow: dict[str, Any]) -> CompilerState:
    from pathlib import Path
    from src.evaluator import evaluate_node_data
    from src.workspace import (WorkspaceError, bind_effective_workspace_root,
                               release_effective_workspace_root, resolve_allowed_path)

    root = str((state.get("execution_context") or {}).get("workspace_path") or "")
    token = bind_effective_workspace_root(Path(root)) if root else None
    try:
        if not node.get("data", {}).get("checks"):
            raise WorkspaceError("检查节点未声明有效检查，不能视为验证通过。")
        for check in node.get("data", {}).get("checks", []):
            producer = check.get("produced_by")
            if check.get("type") != "file_exists" or not producer:
                continue
            target = resolve_allowed_path(check["path"])
            matching_messages = [message for message in state.get("task_messages", [])
                                 if (message.get("metadata") or {}).get("workflow") == {
                                     "nodeId": producer,
                                     "startMessageId": state.get("workflow_start_message_id", ""),
                                     "completed": True}]
            produced_paths = [resolve_allowed_path(path) for message in matching_messages
                              for path in message.get("filesChanged", [])]
            if target not in produced_paths:
                raise WorkspaceError(f"步骤 {producer} 尚无本次执行的产物证据：{check['path']}")
        result, eval_logs = evaluate_node_data(node.get("data", {}))
    except WorkspaceError as exc:
        result, eval_logs = "failed", [tagged(TAG_CHECK, str(exc))]
    finally:
        if token is not None:
            release_effective_workspace_root(token)

    task_logs = list(state.get("task_logs", []))
    task_logs.extend(eval_logs)
    for line in eval_logs:
        _stream_compiler_log(state, line, node_id=node["id"])
    task_messages = list(state.get("task_messages", []))

    return {
        **state,
        "active_node_id": node["id"],
        "active_agent": "Evaluator",
        "status": "running",
        "check_result": result,
        "task_logs": task_logs,
        "task_messages": task_messages,
    }


def _handle_human_gate(state: CompilerState, node: dict[str, Any], _workflow: dict[str, Any]) -> CompilerState:
    decision = state.get("human_decision") or ""
    if not decision:
        return {
            **state,
            "active_node_id": node["id"],
            "active_agent": "Supervisor",
            "status": "awaiting_human",
        }
    # Keep human_decision for routing_signal; clear check_result so a bypassed
    # failed check cannot short-circuit a later re-entry (#52).
    return {
        **state,
        "active_node_id": node["id"],
        "active_agent": "Supervisor",
        "status": "running",
        "human_decision": decision,
        "check_result": "",
    }


def _handle_end(state: CompilerState, node: dict[str, Any], _workflow: dict[str, Any]) -> CompilerState:
    return {
        **state,
        "active_node_id": node["id"],
        "active_agent": "Orchestrator",
        "status": "failed" if state.get("check_result") == "failed" or state.get("human_decision") == "reject" else "passed",
    }


NODE_HANDLERS: dict[str, NodeHandler] = {
    "start": _handle_start,
    "agent_task": _handle_agent_task,
    "check": _handle_check,
    "human_gate": _handle_human_gate,
    "end": _handle_end,
}


class WorkflowCompiler:
    """Compile workflow JSON (post schema validation) into LangGraph."""

    NODE_HANDLERS = NODE_HANDLERS

    def __init__(self) -> None:
        self._node_metas: list[NodeMeta] = []
        self._edge_metas: list[EdgeMeta] = []
        self._workflow: dict[str, Any] = {}

    @property
    def node_metas(self) -> list[NodeMeta]:
        return list(self._node_metas)

    @property
    def edge_metas(self) -> list[EdgeMeta]:
        return list(self._edge_metas)

    def compile(self, workflow: dict[str, Any]):
        self._workflow = workflow
        self._node_metas = []
        self._edge_metas = []

        nodes_by_id = {node["id"]: node for node in workflow["nodes"]}
        edges = workflow["edges"]

        graph: StateGraph = StateGraph(CompilerState)

        graph.add_node("start", self._wrap_handler({"id": "start", "type": "start", "data": {}}))
        self._node_metas.append(NodeMeta(id="start", type="start"))

        for node in workflow["nodes"]:
            graph.add_node(node["id"], self._wrap_handler(node))
            self._node_metas.append(NodeMeta(id=node["id"], type=node["type"]))

        for edge in edges:
            when = edge.get("data", {}).get("when")
            self._edge_metas.append(
                EdgeMeta(id=edge["id"], source=edge["source"], target=edge["target"], when=when)
            )

        edges_by_source: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for edge in edges:
            edges_by_source[edge["source"]].append(edge)

        graph.add_edge(START, "start")

        for source, outgoing in edges_by_source.items():
            if source not in {"start", *nodes_by_id.keys()}:
                raise ValueError(f"Unknown edge source: {source}")

            conditional = [edge for edge in outgoing if edge.get("data", {}).get("when")]
            unconditional = [edge for edge in outgoing if not edge.get("data", {}).get("when")]

            if conditional and unconditional:
                raise ValueError(f"Node {source} mixes conditional and unconditional edges")

            if conditional:
                path_map = {edge["data"]["when"]: edge["target"] for edge in conditional}
                if nodes_by_id.get(source, {}).get("type") == "agent_task":
                    path_map["awaiting_human"] = END

                def _route(
                    state: CompilerState,
                    _workflow: dict[str, Any] = workflow,
                    _source: str = source,
                    _path_map: dict[str, str] = path_map,
                ) -> str:
                    if state.get("approval_required"):
                        return "awaiting_human"
                    branch, _method = route_next(_workflow, _source, state)
                    if branch not in _path_map:
                        raise ValueError(f"Branch {branch!r} not in path map for {_source!r}")
                    return branch

                graph.add_conditional_edges(source, _route, path_map)
            elif len(unconditional) == 1:
                target = unconditional[0]["target"]
                if nodes_by_id.get(source, {}).get("type") == "agent_task":
                    graph.add_conditional_edges(source,
                        lambda state: "awaiting_human" if state.get("approval_required") else "continue",
                        {"awaiting_human": END, "continue": target})
                else:
                    graph.add_edge(source, target)
            elif len(unconditional) > 1:
                raise ValueError(f"Node {source} has multiple unconditional edges")

        if "end" in nodes_by_id:
            graph.add_edge("end", END)

        human_gate_ids = [node["id"] for node in workflow["nodes"] if node["type"] == "human_gate"]
        checkpointer = MemorySaver()
        return graph.compile(checkpointer=checkpointer, interrupt_before=human_gate_ids)

    def _wrap_handler(self, node: dict[str, Any]) -> Callable[[CompilerState], CompilerState]:
        node_type = node["type"]
        handler = self.NODE_HANDLERS.get(node_type)
        if handler is None:
            raise ValueError(f"No handler registered for node type: {node_type}")
        workflow = self._workflow

        def _run(state: CompilerState) -> CompilerState:
            from pathlib import Path
            from src.llm.router import model_execution_scope
            from src.workspace import bind_effective_workspace_root, release_effective_workspace_root

            context = state.get("execution_context") or {}
            root = str(context.get("workspace_path") or "")
            token = bind_effective_workspace_root(Path(root)) if root else None
            try:
                with model_execution_scope(context.get("model_id", ""), context.get("model_snapshot", context.get("model_reasoning"))):
                    return handler(state, node, workflow)
            finally:
                if token is not None:
                    release_effective_workspace_root(token)

        return _run


def compile_workflow(workflow: dict[str, Any]):
    """Convenience helper: compile workflow dict to runnable LangGraph."""
    return WorkflowCompiler().compile(workflow)


def human_gate_node_ids(workflow: dict[str, Any]) -> list[str]:
    return [node["id"] for node in workflow["nodes"] if node["type"] == "human_gate"]


def workflow_run_config(run_id: str) -> dict[str, dict[str, str]]:
    return {"configurable": {"thread_id": run_id}}


def is_awaiting_human_gate(compiled: Any, config: dict[str, Any], workflow: dict[str, Any]) -> bool:
    snapshot = compiled.get_state(config)
    if snapshot.values.get("status") == "awaiting_human" and snapshot.values.get("approval_required"):
        return True
    if not snapshot.next:
        return False
    gate_ids = set(human_gate_node_ids(workflow))
    return any(node in gate_ids for node in snapshot.next)


def initial_compiler_state(
    run_id: str, *, instruction: str = "",
    task_note_materials: list[dict[str, Any]] | None = None,
    workflow_start_message_id: str = "",
) -> CompilerState:
    return CompilerState(
        run_id=run_id,
        active_node_id="start",
        active_agent="Orchestrator",
        status="running",
        check_result="",
        human_decision="",
        current_instruction=instruction,
        workflow_start_message_id=workflow_start_message_id,
        task_note_materials=task_note_materials or [],
        node_outputs={},
        task_logs=[],
        task_messages=[],
    )


def run_workflow(workflow: dict[str, Any], run_id: str) -> CompilerState:
    """Compile and invoke workflow; pause at human_gate interrupts when needed."""
    _session, result = begin_workflow(workflow, run_id)
    return result


@dataclass(frozen=True)
class WorkflowSession:
    compiled: Any
    config: dict[str, Any]
    workflow: dict[str, Any]


def begin_workflow(
    workflow: dict[str, Any],
    run_id: str,
    *,
    initial_state: CompilerState | None = None,
    instruction: str = "",
) -> tuple[WorkflowSession, CompilerState]:
    compiled = compile_workflow(workflow)
    config = workflow_run_config(run_id)
    state = initial_state or initial_compiler_state(run_id, instruction=instruction)
    if instruction and not state.get("current_instruction"):
        state = {**state, "current_instruction": instruction}
    result = compiled.invoke(state, config)
    session = WorkflowSession(compiled=compiled, config=config, workflow=workflow)
    if is_awaiting_human_gate(compiled, config, workflow):
        if result.get("approval_required"):
            return session, result
        gate_id = next(iter(compiled.get_state(config).next))
        return session, {
            **result,
            "active_node_id": gate_id,
            "active_agent": "Supervisor",
            "status": "awaiting_human",
        }
    return session, result


def resume_workflow(
    session: WorkflowSession,
    run_id: str,
    decision: str,
    *,
    instruction: str = "",
) -> CompilerState:
    """Resume a paused workflow after supervisor human_decision."""
    snapshot = session.compiled.get_state(session.config)
    pending = snapshot.values.get("approval_required")
    if pending:
        from pathlib import Path
        from src.agent_type import resolve_model_for_agent
        from src.chat_runner import project_approval_decision
        from src.llm.router import model_execution_scope
        from src.mcp_pending import record_mcp_approval
        from src.models_config import get_router
        from src.workspace import bind_effective_workspace_root, release_effective_workspace_root

        if decision != "reject" and pending.get("model_id"):
            with model_execution_scope(pending["model_id"], pending.get("model_snapshot")):
                resolve_model_for_agent(get_router(), None, resume_model_id=pending["model_id"])
        state = dict(snapshot.values)
        transition = project_approval_decision(state.get("task_messages", []), pending,
                                               decision=decision, instructions=instruction)
        state["task_messages"] = transition.messages
        state["approval_required"] = None
        node_id = pending["node_id"]
        if transition.action == "reject":
            state["status"] = "failed"
            session.compiled.update_state(session.config, state, as_node=node_id)
            return state
        if transition.approve_for_session and transition.kind == "tool":
            record_mcp_approval(run_id, pending["func_name"], transition.func_args)
        emit_workflow_agent_step(run_id, {
            "new_messages": transition.messages,
            "approval_required": None,
            "active_node_id": node_id,
            "status": "running",
        })
        state["approval_resume"] = {
            "model_id": pending.get("model_id"),
            "model_snapshot": pending.get("model_snapshot"),
            "chat_messages": transition.chat_messages,
            "answer_prefix": pending.get("answer_prefix", ""),
            "output_limit_recoveries": pending.get("output_limit_recoveries", 0),
            "approved_tool": ({**pending, "func_args": transition.func_args}
                              if transition.action == "resume_approved" else None),
        }
        node = next(node for node in session.workflow["nodes"] if node["id"] == node_id)
        context = state.get("execution_context") or {}
        root = context.get("workspace_path")
        token = bind_effective_workspace_root(Path(root)) if root else None
        try:
            with model_execution_scope(context.get("model_id", ""), context.get("model_snapshot", context.get("model_reasoning"))):
                result = _handle_agent_task(state, node, session.workflow)
        finally:
            if token is not None:
                release_effective_workspace_root(token)
        session.compiled.update_state(session.config, result, as_node=node_id)
        result = session.compiled.invoke(None, session.config)
        if result.get("approval_required"):
            return result
        if is_awaiting_human_gate(session.compiled, session.config, session.workflow):
            return {**result, "active_node_id": session.compiled.get_state(session.config).next[0],
                    "active_agent": "Supervisor", "status": "awaiting_human"}
        return result
    update: dict[str, str] = {"human_decision": decision}
    if instruction.strip():
        update["current_instruction"] = instruction.strip()
    # Clear stale check_result on approve/retry so preset "failed" cannot
    # short-circuit a later check node (#52 / #53 follow-on).
    if decision in {"approve", "retry"}:
        update["check_result"] = ""
    # Apply the decision to the paused tasks, not via update_state on the last
    # check node: clearing check_result there reroutes "passed" straight to END.
    result = session.compiled.invoke(Command(update=update, resume=decision), session.config)
    if not result.get("human_decision"):
        result = {**result, "human_decision": decision}
    if is_awaiting_human_gate(session.compiled, session.config, session.workflow):
        if result.get("approval_required"):
            return result
        gate_id = next(iter(session.compiled.get_state(session.config).next))
        return {
            **result,
            "active_node_id": gate_id,
            "active_agent": "Supervisor",
            "status": "awaiting_human",
        }
    # Consume the decision in the checkpoint so a later gate is not auto-approved.
    try:
        session.compiled.update_state(session.config, {"human_decision": ""})
    except Exception:
        pass
    return result
