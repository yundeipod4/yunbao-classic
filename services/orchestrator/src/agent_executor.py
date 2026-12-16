"""Execute workflow agent_task nodes via configured LLM (M3 agent leg)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, cast

from src.attachment_context import with_task_note_materials
from src.chat_events import chat_message
from src.chat_message_blocks import (
    attach_semantic_message_blocks,
    message_has_semantic_evidence,
)
from src.terminal_logs import agent_line, resolve_agent_tag, with_agent_prefix


@dataclass(frozen=True)
class AgentTaskResult:
    agent: str
    output: str
    logs: list[str]
    message: dict[str, Any] | None
    state_patch: dict[str, Any] | None = None
    failed: bool = False
    approval_required: dict[str, Any] | None = None


def _agent_display_name(agent_dict: dict[str, Any] | None, fallback: str) -> str:
    if agent_dict and str(agent_dict.get("name", "")).strip():
        return str(agent_dict["name"]).strip()
    return fallback


def _explicit_workflow_tool_type(tool: str) -> str:
    aliases = {
        "agy": "antigravity-cli",
        "agy-cli": "antigravity-cli",
        "codex": "codex-cli",
        "opencode": "opencode-cli",
        "mimo": "mimo-cli",
        "codebuddy": "codebuddy-cli",
        "cbc": "codebuddy-cli",
        "ollama": "ollama-cli",
    }
    key = tool.strip().lower()
    if not key or key == "llm":
        return ""
    return aliases.get(key, key)


def _agent_id_for_session(agent_dict: dict[str, Any] | None, agent_ref: str) -> str:
    if agent_dict and str(agent_dict.get("id", "")).strip():
        return str(agent_dict["id"]).strip()
    return agent_ref


def _read_flow_cli_session_id(run_id: str, agent_id: str) -> str | None:
    from src.run_state_store import load_run_state
    from src.state import read_cli_session_agent_id, read_cli_session_id

    state = load_run_state(run_id)
    if state is None:
        return None
    stored_agent = read_cli_session_agent_id(state)
    if stored_agent and stored_agent != agent_id:
        return None
    sid = read_cli_session_id(state)
    return sid if sid else None


def _persist_flow_cli_session(
    run_id: str,
    agent_id: str,
    cli_session_id: str | None,
) -> None:
    if not run_id or not cli_session_id:
        return
    from src.state import cli_session_patch
    from src.workflow_runtime import emit_workflow_agent_step

    patch = cli_session_patch(cli_session_id, agent_id)
    emit_workflow_agent_step(run_id, patch)


def _create_workflow_lifecycle(run_id: str, workspace_path: str = ""):
    if not run_id:
        return None
    from src.chat_runner import SynchronousRunnerLifecycle
    from src.run_state_store import load_run_state
    from src.state import initial_state
    from src.workflow_runtime import emit_workflow_agent_step

    return SynchronousRunnerLifecycle(
        load_run_state(run_id) or initial_state(run_id),
        lambda patch: emit_workflow_agent_step(run_id, patch),
        workspace_path=workspace_path,
    )


def _emit_workflow_runtime_error(
    run_id: str,
    *,
    node_id: str,
    message: str,
) -> None:
    if not run_id:
        return
    from src.run_log_forwarder import get_forwarder

    get_forwarder(run_id).emit_error(
        code="workflow_agent_failed",
        message=message,
    )


def _seal_workflow_failure(
    lifecycle: Any,
    *,
    display_name: str,
    reason: str,
    error: BaseException | None = None,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    if lifecycle is None:
        return None, None
    fields = lifecycle.fail_message_fields(reason, error=error)
    state_patch = lifecycle.reset_state_patch()
    if not fields:
        return None, state_patch
    message = chat_message(display_name, "", status="FAILED")
    message.update(fields)
    return attach_semantic_message_blocks(message, lifecycle="failed"), state_patch


def _pause_workflow_agent(lifecycle, approval, *, agent, logs) -> AgentTaskResult:
    from src.chat_runner import _approval_pause_message

    message = _approval_pause_message(approval, agent)
    state_patch = None
    if lifecycle:
        fields = lifecycle.finish_message_fields(None)
        if message:
            message = {**message, **fields, "contentBlocks": [
                *(fields.get("contentBlocks") or []),
                *(message.get("contentBlocks") or []),
            ]}
        elif fields:
            message = {**chat_message(agent, ""), **fields}
        state_patch = lifecycle.reset_state_patch()
    return AgentTaskResult(agent, "", logs, message, state_patch,
                           approval_required=approval)


def _run_clutch_chat_task(
    *,
    agent_dict: dict[str, Any],
    task_instruction: str,
    model_input: str,
    agent_ref: str,
    label: str,
    run_id: str,
    node_id: str,
    stream_log,
    lifecycle=None,
    execution_context: dict[str, Any] | None = None,
    approval_resume: dict[str, Any] | None = None,
) -> tuple[str, list[str], dict[str, Any] | None, list[str]]:
    from src.agent_mcp import resolve_agent_mcp_servers
    from src.agent_prompt import compose_agent_system_prompt
    from src.agent_type import resolve_model_for_agent
    from src.adapters.ollama_adapter import model_supports_vision
    from src.chat_content import user_message_content_for_llm
    from src.image_router import is_image_model
    from src.video_router import is_video_model
    from src.models_config import get_router
    from src.mcp_react import run_mcp_react_loop
    from src.preferences_storage import load_permission_mode

    router = get_router()
    context = execution_context or {}
    spec, model_id = resolve_model_for_agent(
        router, agent_dict,
        session_model_id=context.get("model_id") if agent_dict.get("builtin") else None,
        resume_model_id=(approval_resume or {}).get("model_id"),
    )
    if is_image_model(spec) or is_video_model(spec):
        raise RuntimeError("media model should be handled before clutch chat")

    workspace_path = str(context.get("workspace_path") or "")
    mcp_servers = (
        resolve_agent_mcp_servers(agent_dict, workspace={"workspace_path": workspace_path})
        if workspace_path else resolve_agent_mcp_servers(agent_dict)
    )
    permission_mode = context.get("permission_mode") or load_permission_mode()
    system_prompt = compose_agent_system_prompt(
        agent_dict,
        model_name=spec.name,
        model_api=spec.api_model,
        mcp_servers_bound=bool(mcp_servers),
        run_id=run_id,
        permission_mode=permission_mode,
        user_turn_text=task_instruction,
    )
    vision_enabled = (
        model_supports_vision(spec, api_key=router.get_api_key(spec.provider_id) or "")
        if spec.provider_id == "anthropic" else model_supports_vision(spec)
    )
    chat_messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_message_content_for_llm(model_input, vision_enabled=vision_enabled)},
    ]
    extra_logs: list[str] = []
    from src.mcp_pending import get_approved_mcp_keys
    from src.workflow_cancel import WorkflowCancelled, is_workflow_cancelled

    def check_cancelled():
        if is_workflow_cancelled(run_id):
            raise WorkflowCancelled(f"Workflow {run_id} stopped by supervisor")

    if mcp_servers:
        outcome = run_mcp_react_loop(
            messages=approval_resume["chat_messages"] if approval_resume else chat_messages,
            servers=mcp_servers,
            log_prefix=resolve_agent_tag(agent_ref, label=label),
            on_log=stream_log if run_id else None,
            model_id=model_id,
            permission_mode=permission_mode,
            workspace_path=workspace_path or None,
            vision_enabled=vision_enabled,
            callbacks=lifecycle.react_callbacks() if lifecycle else None,
            approved_tool=approval_resume.get("approved_tool") if approval_resume else None,
            resume_state=approval_resume,
            approved_keys=get_approved_mcp_keys(run_id),
            check_cancelled=check_cancelled,
        )
        extra_logs.extend(outcome.logs)
        if outcome.approval_required is not None:
            return outcome.output, extra_logs, {**outcome.approval_required, "model_id": model_id}, list(outcome.files_changed or [])
        if stop_reason := (outcome.run_stats or {}).get("stop_reason"):
            raise RuntimeError(f"{stop_reason}: {outcome.stop_message or outcome.output}")
        return outcome.output, extra_logs, None, list(outcome.files_changed or [])

    from src.llm.router import extract_content

    stream_callbacks: dict[str, Any] = {}
    if lifecycle:
        stream_callbacks = {
            "on_text_delta": lifecycle.on_text_delta,
            "on_reasoning_delta": lifecycle.on_reasoning_delta,
        }
    response = router.chat(
        chat_messages,
        model_id=model_id,
        **stream_callbacks,
    )
    content = extract_content(response)
    if not content:
        raise RuntimeError("Model returned no user-visible content.")
    return content, extra_logs, None, []


def execute_agent_task(
    node_data: dict[str, Any],
    *,
    instruction: str = "",
    run_id: str = "",
    node_id: str = "",
    task_note_materials: list[dict[str, Any]] | None = None,
    execution_context: dict[str, Any] | None = None,
    approval_resume: dict[str, Any] | None = None,
) -> AgentTaskResult:
    from src.workflow_cancel import WorkflowCancelled, is_workflow_cancelled
    from src.agent_storage import BUILTIN_AGENT_ID
    agent_ref = str(node_data.get("agent", "")).strip() or BUILTIN_AGENT_ID
    context = execution_context or {}
    task_instruction = instruction.strip() or str(node_data.get("instruction", "")).strip()
    model_input = cast(str, with_task_note_materials(task_instruction, task_note_materials or []))
    tool = str(node_data.get("tool", "llm") or "llm")
    label = str(node_data.get("label", "")).strip()
    agent = agent_ref or label or "Agent"

    def stream_log(line: str) -> None:
        if not run_id:
            return
        from src.run_log_forwarder import get_forwarder

        get_forwarder(run_id).emit(
            with_agent_prefix(agent_ref, line, label=label),
            node_id=node_id,
        )

    logs = [
        agent_line(
            agent_ref,
            f"Starting: {label or task_instruction[:120] or 'agent task'}",
            label=label,
        )
    ]
    if run_id:
        stream_log(logs[0])

    if not task_instruction:
        output = "No task instruction was provided for this agent step."
        logs.append(agent_line(agent_ref, "Skipped — empty instruction", label=label))
        _emit_workflow_runtime_error(
            run_id,
            node_id=node_id,
            message=output,
        )
        return AgentTaskResult(
            agent=agent,
            output=output,
            logs=logs,
            message=None,
            failed=True,
        )

    from src.agent_type import is_clutch_agent
    from src.engine_router import find_agent

    agent_dict = find_agent(agent_ref or agent)
    if agent_dict and agent_ref.casefold() not in {
        str(agent_dict.get("id") or "").casefold(),
        str(agent_dict.get("name") or "").casefold(),
    }:
        agent_dict = None
    display_name = _agent_display_name(agent_dict, agent)
    if agent_dict is None and tool in {"llm", ""}:
        output = f"工作流执行配置不存在：{agent_ref}；请重新绑定云宝助手或有效执行配置。"
        _emit_workflow_runtime_error(run_id, node_id=node_id, message=output)
        return AgentTaskResult(agent=display_name, output=output, logs=logs, message=None, failed=True)
    if agent_dict and agent_dict.get("profileKind") == "expert":
        output = "专家是对话角色，不能作为工作流执行配置；请改选 AI 智能体。"
        logs.append(agent_line(agent_ref, output, label=label))
        if run_id:
            stream_log(logs[-1])
        _emit_workflow_runtime_error(run_id, node_id=node_id, message=output)
        return AgentTaskResult(agent=display_name, output=output, logs=logs, message=None, failed=True)
    output = ""
    state_patch: dict[str, Any] | None = None
    result_message: dict[str, Any] | None = None
    task_failed = False

    if tool in {"claude-cli", "agy-cli", "agy", "antigravity-cli", "codex-cli", "codex", "aider-cli", "opencode-cli", "opencode", "mimo-cli", "mimo", "codebuddy-cli", "codebuddy", "cbc", "llm", "ollama", "ollama-cli", ""}:
        from src.agent_type import resolve_model_for_agent
        from src.engine_router import route_engine
        from src.image_router import format_image_reply, generate_image_for_model, is_image_model
        from src.video_router import format_video_reply, generate_video_for_model, is_video_model
        from src.models_config import get_router
        from src.workspace import get_workspace

        workspace = get_workspace()
        cwd = str(context.get("workspace_path") or "") or (workspace.get("workspace_path") if workspace else None)

        if agent_dict and is_clutch_agent(agent_dict):
            router = get_router()
            spec, model_id = resolve_model_for_agent(
                router, agent_dict,
                session_model_id=context.get("model_id") if agent_dict.get("builtin") else None,
                resume_model_id=(approval_resume or {}).get("model_id"),
            )
            if is_video_model(spec):
                api_key = router.resolve_for_model(model_id)[1]
                try:
                    result = generate_video_for_model(
                        spec,
                        model_input,
                        api_key=router.require_api_key(spec.provider_id, api_key),
                        on_log=stream_log if run_id else None,
                    )
                    output = format_video_reply(result)
                    logs.append(
                        agent_line(agent_ref, f"Video generated via {spec.name}", label=label)
                    )
                    if run_id:
                        stream_log(logs[-1])
                    logs.append(agent_line(agent_ref, f"Output: {len(output)} chars", label=label))
                    if run_id:
                        stream_log(logs[-1])
                    return AgentTaskResult(
                        agent=display_name,
                        output=output,
                        logs=logs,
                        message=chat_message(display_name, output),
                    )
                except Exception as exc:
                    output = f"Video generation failed: {exc}"
                    logs.append(agent_line(agent_ref, f"ERROR: {exc}", label=label))
                    if run_id:
                        stream_log(logs[-1])
                    _emit_workflow_runtime_error(
                        run_id,
                        node_id=node_id,
                        message=output,
                    )
                    return AgentTaskResult(
                        agent=display_name,
                        output=output,
                        logs=logs,
                        message=None,
                        failed=True,
                    )
            if is_image_model(spec):
                api_key = router.resolve_for_model(model_id)[1]
                try:
                    result = generate_image_for_model(
                        spec,
                        model_input,
                        api_key=router.require_api_key(spec.provider_id, api_key),
                        on_log=stream_log if run_id else None,
                    )
                    output = format_image_reply(result)
                    logs.append(
                        agent_line(agent_ref, f"Image generated via {spec.name}", label=label)
                    )
                    if run_id:
                        stream_log(logs[-1])
                    logs.append(agent_line(agent_ref, f"Output: {len(output)} chars", label=label))
                    if run_id:
                        stream_log(logs[-1])
                    return AgentTaskResult(
                        agent=display_name,
                        output=output,
                        logs=logs,
                        message=chat_message(display_name, output),
                    )
                except Exception as exc:
                    output = f"Image generation failed: {exc}"
                    logs.append(agent_line(agent_ref, f"ERROR: {exc}", label=label))
                    if run_id:
                        stream_log(logs[-1])
                    _emit_workflow_runtime_error(
                        run_id,
                        node_id=node_id,
                        message=output,
                    )
                    return AgentTaskResult(
                        agent=display_name,
                        output=output,
                        logs=logs,
                        message=None,
                        failed=True,
                    )

            clutch_lifecycle = _create_workflow_lifecycle(
                run_id,
                workspace_path=str(cwd or ""),
            )
            try:
                output, clutch_logs, approval, files_changed = _run_clutch_chat_task(
                    agent_dict=agent_dict,
                    task_instruction=task_instruction,
                    model_input=model_input,
                    agent_ref=agent_ref,
                    label=label,
                    run_id=run_id,
                    node_id=node_id,
                    stream_log=stream_log,
                    lifecycle=clutch_lifecycle,
                    execution_context=context,
                    approval_resume=approval_resume,
                )
                for log_line in clutch_logs:
                    logs.append(with_agent_prefix(agent_ref, log_line, label=label))
                if approval is not None:
                    return _pause_workflow_agent(clutch_lifecycle, approval,
                                                agent=display_name, logs=logs)
            except WorkflowCancelled:
                if clutch_lifecycle:
                    clutch_lifecycle.close()
                raise
            except Exception as exc:
                output = f"Could not run Yunbao task with {display_name}. ({exc})"
                logs.append(agent_line(agent_ref, f"ERROR: {exc}", label=label))
                message, state_patch = _seal_workflow_failure(
                    clutch_lifecycle,
                    display_name=display_name,
                    reason=output, error=exc,
                )
                _emit_workflow_runtime_error(
                    run_id,
                    node_id=node_id,
                    message=output,
                )
                return AgentTaskResult(
                    agent=display_name,
                    output=output,
                    logs=logs,
                    message=message,
                    state_patch=state_patch,
                    failed=True,
                )
            logs.append(agent_line(agent_ref, f"Output: {len(output)} chars", label=label))
            if run_id:
                stream_log(logs[-1])
            # Keep the full result for downstream nodes; the prefix is already
            # visible in the persisted approval message, not this new segment.
            display_output = (
                output.removeprefix(str(approval_resume.get("answer_prefix", "")))
                if clutch_lifecycle and approval_resume else output
            )
            message = chat_message(display_name, display_output)
            if clutch_lifecycle:
                message.update(clutch_lifecycle.finish_message_fields(display_output, files_changed=files_changed))
                message = attach_semantic_message_blocks(
                    message,
                    lifecycle="sealed",
                )
                state_patch = clutch_lifecycle.reset_state_patch()
            return AgentTaskResult(
                agent=display_name,
                output=output,
                logs=logs,
                message=message,
                state_patch=state_patch,
            )

        prompt = model_input
        system_prompt: str | None = None
        if agent_dict:
            from src.agent_prompt import compose_agent_system_prompt
            from src.agent_type import resolve_model_for_agent
            from src.preferences_storage import load_permission_mode

            router = get_router()
            spec, _model_id = resolve_model_for_agent(router, agent_dict)
            system_prompt = compose_agent_system_prompt(
                agent_dict,
                model_name=spec.name,
                model_api=spec.api_model,
                mcp_servers_bound=False,
                clutch_mcp_path=False,
                run_id=run_id,
                permission_mode=context.get("permission_mode") or load_permission_mode(),
                user_turn_text=task_instruction,
            )
        agent_id_for_session = _agent_id_for_session(agent_dict, agent_ref or agent)
        from src.agent_type import agent_type_from_record

        resolved_agent_type = agent_type_from_record(agent_dict) if agent_dict else ""
        explicit_tool_type = _explicit_workflow_tool_type(tool)
        if (
            explicit_tool_type
            and resolved_agent_type
            and explicit_tool_type != resolved_agent_type
        ):
            mismatch_log = agent_line(
                agent_ref,
                (
                    "WARNING: workflow tool "
                    f"{explicit_tool_type!r} does not match bound agent type "
                    f"{resolved_agent_type!r}; using the bound agent type."
                ),
                label=label,
            )
            logs.append(mismatch_log)
            if run_id:
                stream_log(mismatch_log)
        cli_session_id: str | None = None
        if resolved_agent_type in {"claude-cli", "antigravity-cli", "codex-cli", "aider-cli"} and run_id:
            from src.runtime_config import hybrid_eligible

            if hybrid_eligible(source="flow", agent_type=resolved_agent_type):
                cli_session_id = _read_flow_cli_session_id(run_id, agent_id_for_session)
        workflow_lifecycle = _create_workflow_lifecycle(
            run_id,
            workspace_path=str(cwd or ""),
        )
        try:
            result = route_engine(
                agent_name=agent_ref or agent,
                prompt=prompt,
                system_prompt=system_prompt,
                cwd=cwd,
                fallback_tool=tool,
                cli_session_id=cli_session_id,
                on_log=stream_log if run_id else None,
                on_text_delta=(
                    workflow_lifecycle.on_text_delta if workflow_lifecycle else None
                ),
                on_reasoning_delta=(
                    workflow_lifecycle.on_reasoning_delta
                    if workflow_lifecycle
                    else None
                ),
                on_tool_step=(
                    workflow_lifecycle.on_tool_step if workflow_lifecycle else None
                ),
                on_text_reset=(
                    workflow_lifecycle.on_text_reset if workflow_lifecycle else None
                ),
                run_id=run_id,
                source="flow",
            )
            output = result.output
            if not str(output or "").strip():
                probe = str(result.raw_output or "").strip()
                if probe:
                    from src.claude_hybrid_output_parser import extract_tty_cli_output

                    output = extract_tty_cli_output(probe) or probe
            if resolved_agent_type:
                from src.adapters.cli_adapter import (
                    format_cli_login_retry_message,
                    is_cli_auth_issue,
                    is_formatted_login_retry_message,
                )
                from src.claude_hybrid_output_parser import extract_cli_issue_message

                auth_probe = result.raw_output or output
                if is_cli_auth_issue(auth_probe) and not is_formatted_login_retry_message(
                    output
                ):
                    issue = extract_cli_issue_message(auth_probe) or ""
                    output = format_cli_login_retry_message(
                        resolved_agent_type,
                        raw_message=issue,
                    )
                    auth_log = agent_line(
                        agent_ref,
                        "CLI sign-in required — complete auth in Terminal, then retry",
                        label=label,
                    )
                    logs.append(auth_log)
                    if run_id:
                        stream_log(auth_log)
            for log_line in result.logs:
                logs.append(with_agent_prefix(agent_ref, log_line, label=label))
            message = chat_message(display_name, output)
            if workflow_lifecycle:
                from src.adapters.cli_adapter import is_agent_task_failure

                returned_failure = is_agent_task_failure(output)
                if returned_failure:
                    message["text"] = ""
                    message.update(workflow_lifecycle.fail_message_fields(output))
                else:
                    message.update(workflow_lifecycle.finish_message_fields(output))
                message = attach_semantic_message_blocks(
                    message,
                    lifecycle="failed" if returned_failure else "sealed",
                )
                state_patch = workflow_lifecycle.reset_state_patch()
            else:
                state_patch = None
            if result.engine and "Hybrid" in result.engine:
                message["runtimeEngine"] = result.engine
                if result.raw_output:
                    message["rawOutput"] = result.raw_output
                if result.output_events:
                    events = [dict(event) for event in result.output_events]
                    for event in events:
                        if (
                            event.get("type") == "assistant"
                            and event.get("visible", True) is not False
                        ):
                            event["content"] = output
                    message["outputEvents"] = events
                state_patch = {
                    **(state_patch or {}),
                    "hybrid_executions": {
                        str(message["id"]): {
                            "rawOutput": result.raw_output,
                            "outputEvents": message.get("outputEvents") or [],
                        }
                    }
                }
            if (
                resolved_agent_type in {"claude-cli", "antigravity-cli", "codex-cli", "aider-cli"}
                and run_id
                and result.cli_session_id
            ):
                _persist_flow_cli_session(
                    run_id,
                    agent_id_for_session,
                    result.cli_session_id,
                )
            result_message = message
        except Exception as exc:
            from src.adapters.cli_adapter import (
                format_cli_login_retry_message,
                format_flow_cli_failure,
                is_cli_auth_issue,
            )

            if resolved_agent_type and is_cli_auth_issue(str(exc)):
                output = format_cli_login_retry_message(
                    resolved_agent_type,
                    raw_message=str(exc),
                )
                logs.append(
                    agent_line(
                        agent_ref,
                        "CLI sign-in required — complete auth in Terminal, then retry",
                        label=label,
                    )
                )
                if run_id:
                    stream_log(logs[-1])
            else:
                output = format_flow_cli_failure(display_name, resolved_agent_type, exc)
                logs.append(agent_line(agent_ref, f"ERROR: {exc}", label=label))
            result_message, state_patch = _seal_workflow_failure(
                workflow_lifecycle,
                display_name=display_name,
                reason=output, error=exc,
            )
            _emit_workflow_runtime_error(
                run_id,
                node_id=node_id,
                message=output,
            )
            task_failed = True
    else:
        from src.mcp_storage import load_servers
        from src.workspace import get_workspace

        workspace = {"workspace_path": context["workspace_path"]} if context.get("workspace_path") else get_workspace()
        mcp_endpoint = None
        mcp_name = None
        mcp_env = None

        if tool in {"local-fs", "Local Filesystem MCP Server"}:
            from src.agent_mcp import resolve_local_fs_server

            mcp_name = "Local Filesystem"
            server = resolve_local_fs_server(workspace)
            if server is None:
                raise RuntimeError("Authorize a workspace before using Local Filesystem MCP")
            mcp_endpoint = server["endpoint"]
        else:
            for s in load_servers():
                if s.get("enabled", True) and (s.get("id") == tool or s.get("name") == tool):
                    mcp_name = s.get("name")
                    mcp_endpoint = s.get("endpoint")
                    mcp_env = s.get("env")
                    break

        if mcp_endpoint:
            servers = [
                {
                    "id": tool if tool not in {"local-fs", "Local Filesystem MCP Server"} else "local-fs",
                    "name": mcp_name or "mcp",
                    "endpoint": mcp_endpoint,
                }
            ]
            if mcp_env:
                servers[0]["env"] = mcp_env
            if tool in {"local-fs", "Local Filesystem MCP Server"}:
                from src.builtin_tools import resolve_clutch_tools_server

                clutch_tools = resolve_clutch_tools_server(workspace)
                if clutch_tools:
                    servers.append(clutch_tools)

            from src.mcp_react import run_mcp_react_loop
            from src.mcp_pending import get_approved_mcp_keys
            from src.models_config import get_router
            from src.agent_type import resolve_model_for_agent
            from src.adapters.ollama_adapter import model_supports_vision
            from src.chat_content import user_message_content_for_llm

            tool_lifecycle = _create_workflow_lifecycle(
                run_id,
                workspace_path=str((workspace or {}).get("workspace_path") or ""),
            )
            def check_cancelled():
                if is_workflow_cancelled(run_id):
                    raise WorkflowCancelled(f"Workflow {run_id} stopped by supervisor")
            try:
                router = get_router()
                spec, model_id = resolve_model_for_agent(
                    router, agent_dict,
                    session_model_id=context.get("model_id") if not agent_dict or agent_dict.get("builtin") else None,
                    resume_model_id=(approval_resume or {}).get("model_id"),
                )
                vision_enabled = (
                    model_supports_vision(spec, api_key=router.get_api_key(spec.provider_id) or "")
                    if spec.provider_id == "anthropic" else model_supports_vision(spec)
                )
                messages = [
                    {"role": "system", "content": (
                        f"You are the {display_name} agent in a supervised software workflow.\n"
                        f"You have access to MCP tools from {mcp_name}.\n"
                        "Solve the task by using tools when needed. Reply concisely."
                    )},
                    {"role": "user", "content": user_message_content_for_llm(model_input, vision_enabled=vision_enabled)},
                ]
                outcome = run_mcp_react_loop(
                    messages=approval_resume["chat_messages"] if approval_resume else messages,
                    servers=servers,
                    log_prefix=resolve_agent_tag(agent_ref, label=label),
                    model_id=model_id,
                    vision_enabled=vision_enabled,
                    permission_mode=context.get("permission_mode") or "ask",
                    on_log=stream_log if run_id else None,
                    workspace_path=str(
                        (workspace or {}).get("workspace_path") or ""
                    )
                    or None,
                    callbacks=(
                        tool_lifecycle.react_callbacks()
                        if tool_lifecycle
                        else None
                    ),
                    approved_tool=approval_resume.get("approved_tool") if approval_resume else None,
                    resume_state=approval_resume,
                    approved_keys=get_approved_mcp_keys(run_id),
                    check_cancelled=check_cancelled,
                )
                output = outcome.output
                for log_line in outcome.logs:
                    logs.append(with_agent_prefix(agent_ref, log_line, label=label))
                if outcome.approval_required is not None:
                    return _pause_workflow_agent(tool_lifecycle, {**outcome.approval_required, "model_id": model_id},
                                                agent=display_name, logs=logs)
                if stop_reason := (outcome.run_stats or {}).get("stop_reason"):
                    raise RuntimeError(f"{stop_reason}: {outcome.stop_message or output}")
                display_output = (
                    output.removeprefix(str(approval_resume.get("answer_prefix", "")))
                    if tool_lifecycle and approval_resume else output
                )
                result_message = chat_message(display_name, display_output)
                if tool_lifecycle:
                    result_message.update(
                        tool_lifecycle.finish_message_fields(
                            display_output,
                            files_changed=list(outcome.files_changed or []),
                        )
                    )
                    result_message = attach_semantic_message_blocks(
                        result_message,
                        lifecycle="sealed",
                    )
                    state_patch = tool_lifecycle.reset_state_patch()
            except WorkflowCancelled:
                if tool_lifecycle:
                    tool_lifecycle.close()
                raise
            except Exception as exc:
                output = f"Execution error: {exc}"
                logs.append(agent_line(agent_ref, f"ERROR: {exc}", label=label))
                result_message, state_patch = _seal_workflow_failure(
                    tool_lifecycle,
                    display_name=display_name,
                    reason=output, error=exc,
                )
                _emit_workflow_runtime_error(
                    run_id,
                    node_id=node_id,
                    message=output,
                )
                task_failed = True
        else:
            output = f"Tool {tool!r} is not wired yet for agent tasks."
            logs.append(agent_line(agent_ref, output, label=label))
            _emit_workflow_runtime_error(
                run_id,
                node_id=node_id,
                message=output,
            )
            task_failed = True

    logs.append(agent_line(agent_ref, f"Output: {len(output)} chars", label=label))
    if run_id:
        stream_log(logs[-1])

    from src.adapters.cli_adapter import is_agent_task_failure

    failed = task_failed or is_agent_task_failure(output)
    if failed and result_message and not result_message.get("status"):
        result_message = {**result_message, "status": "FAILED"}
    if failed and not task_failed:
        _emit_workflow_runtime_error(
            run_id,
            node_id=node_id,
            message=output,
        )
        # A returned engine diagnostic is a runtime notice, not an assistant
        # final block. Preserve only separately projected structured evidence.
        if result_message and not (
            any(result_message.get(key) for key in ("toolSteps", "filesChanged"))
            or message_has_semantic_evidence(result_message)
        ):
            result_message = None

    return AgentTaskResult(
        agent=display_name,
        output=output,
        logs=logs,
        message=(
            result_message
            if failed
            else result_message or chat_message(display_name, output)
        ),
        state_patch=state_patch,
        failed=failed,
    )
