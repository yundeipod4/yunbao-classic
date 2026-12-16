"""MCP + LLM ReAct loop shared by workflow nodes and plain chat (P2-15 / P2-16)."""

from __future__ import annotations

import json
import re
import time
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import wraps
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from src.workspace import WorkspaceSnapshot
    from src.llm.model_interrupt import ModelRequestInterrupt

from src.mcp_client import McpClient
from src.tool_result import tool_messages_for_request
from src.mcp_risk import (
    extract_mcp_file_path,
    is_risky_mcp_tool,
    mcp_approval_key,
    move_file_delete_workaround_message,
)

# Tools that auto-approve in auto_edit mode (safe file writes within workspace)
_AUTO_EDIT_APPROVED_TOOLS = frozenset(
    {
        "write_file",
        "edit_file",
        "apply_patch",
        "create_file",
        "patch_file",
        "search_replace",
    }
)

_READ_ONLY_PERMISSION_MODES = frozenset({"ask", "plan", "explore"})

# Tools that are ALWAYS hard-blocked in plan mode
_PLAN_MODE_BLOCKED_TOKENS = (
    "write",
    "edit",
    "create",
    "patch",
    "delete",
    "remove",
    "move",
    "rename",
    "run",
    "execute",
    "shell",
    "command",
)

_INVALID_TOOL_NAME_CHARS = re.compile(r"[^a-zA-Z0-9_-]")


@dataclass(frozen=True)
class McpRunOutcome:
    output: str
    logs: list[str]
    engine_label: str
    approval_required: dict[str, Any] | None = None
    files_changed: list[str] | None = None
    context_tokens: int | None = None
    run_stats: dict[str, Any] | None = None
    stop_message: str | None = None


LifecycleCallback = Callable[[dict[str, Any]], None]


@dataclass(frozen=True)
class ReActLifecycleCallbacks:
    """Typed projections emitted by the tool loop without owning run state."""

    on_reasoning: Callable[[str], None] | None = None
    on_assistant_delta: Callable[[str], None] | None = None
    on_assistant_seal: Callable[[str], None] | None = None
    on_assistant_reset: Callable[[], None] | None = None
    on_tool_step: LifecycleCallback | None = None
    on_files_changed: Callable[[list[str]], None] | None = None
    on_todo: LifecycleCallback | None = None
    on_goal: LifecycleCallback | None = None
    on_question: LifecycleCallback | None = None
    on_verification: LifecycleCallback | None = None
    on_diff: LifecycleCallback | None = None
    on_diagnostics: LifecycleCallback | None = None
    on_run_stats: LifecycleCallback | None = None
    on_loop_step: Callable[[int], None] | None = None
    on_delivery_phase: Callable[[str], None] | None = None
    on_subtask: LifecycleCallback | None = None
    on_background_job: LifecycleCallback | None = None


def _notify(callback: Callable[[Any], None] | None, payload: Any) -> None:
    if callback is not None:
        callback(payload)


def _tool_step_payload(
    *,
    tool_call_id: str,
    name: str,
    arguments: dict[str, Any],
    status: str,
    step_idx: int,
    detail: str | None = None,
    execution_timing: dict[str, Any] | None = None,
    skill_read: dict[str, Any] | None = None,
    mcp_result: dict[str, Any] | None = None,
) -> dict[str, Any]:
    from src.tool_steps import append_tool_result_detail, make_tool_step
    from src.tool_result import retain_tool_result

    payload = make_tool_step(
        tool_alias=name,
        func_args=arguments,
        status=status,  # type: ignore[arg-type]
        step_idx=step_idx,
        step_id=tool_call_id,
    )
    # `tool` is the v1.3 canonical field. Keep `name` at the ReAct callback
    # boundary for existing workflow/diagnostic consumers during migration.
    payload["name"] = name
    payload["arguments"] = dict(arguments)
    payload["step_index"] = step_idx
    if execution_timing:
        payload["executionTiming"] = dict(execution_timing)
    if skill_read:
        payload["skillRead"] = dict(skill_read)
    if mcp_result:
        payload["mcpResult"] = dict(mcp_result)
    if detail is not None and status in {"completed", "failed"}:
        payload["result"] = retain_tool_result(detail, arguments)
    if detail and status in {"completed", "failed"}:
        payload = append_tool_result_detail(
            payload,
            name,
            detail,
            max_len=1200,
            failed=status == "failed",
        )
    elif detail:
        payload["detail"] = detail[:2000]
    return payload


def _emit_semantic_tool_callback(
    callbacks: ReActLifecycleCallbacks,
    *,
    tool_name: str,
    arguments: dict[str, Any],
    result: str,
    existing_todos: list[dict[str, Any]] | None = None,
) -> None:
    if tool_name == "todo_write":
        from src.builtin_tools import normalize_todo_items

        _notify(
            callbacks.on_todo,
            {
                "todos": normalize_todo_items(arguments),
                "merge": bool(arguments.get("merge")),
            },
        )
        return
    if tool_name == "goal_write":
        from src.builtin_tools import normalize_goal_args

        _notify(callbacks.on_goal, normalize_goal_args(arguments))
        return
    if tool_name in {
        "submit_verification",
        "verification_report",
        "submit_verification_report",
    }:
        from src.structured_tools import normalize_verification_report

        _notify(
            callbacks.on_verification,
            normalize_verification_report(
                arguments,
                existing_todos=existing_todos,
            ),
        )
        return
    if tool_name in {
        "submit_diff_summary",
        "diff_summary",
        "propose_diff_review",
    }:
        from src.structured_tools import normalize_diff_summary

        _notify(callbacks.on_diff, normalize_diff_summary(arguments, enrich=True))
        return
    if tool_name == "diagnostics":
        try:
            payload = json.loads(result)
        except (json.JSONDecodeError, TypeError):
            payload = {"count": 0, "issues": []}
        if isinstance(payload, dict):
            _notify(callbacks.on_diagnostics, payload)
        return
    callback = {
        "delegate_subtask": callbacks.on_subtask,
        "list_background_jobs": callbacks.on_background_job,
        "kill_background_job": callbacks.on_background_job,
        "run_terminal_cmd": callbacks.on_background_job,
    }.get(tool_name)
    if callback is None:
        return
    try:
        parsed = json.loads(result)
    except (json.JSONDecodeError, TypeError):
        parsed = None
    if tool_name == "list_background_jobs" and isinstance(parsed, list):
        jobs = [dict(item) for item in parsed if isinstance(item, dict)]
        _notify(callback, {"jobs": jobs, "replace": True})
        return
    if tool_name != "delegate_subtask" and (
        not isinstance(parsed, dict)
        or not (parsed.get("id") or parsed.get("job_id"))
    ):
        # Foreground output and failed job operations remain tool receipts,
        # not anonymous BackgroundJobs that break the process notifier.
        return
    payload = parsed if isinstance(parsed, dict) else dict(arguments)
    if tool_name == "run_terminal_cmd" and payload.get("job_id"):
        payload = {**payload, "id": str(payload["job_id"])}
        payload.pop("job_id", None)
    if result:
        payload = {**payload, "result": result[:4000]}
    _notify(callback, payload)


def _sanitize_tool_part(value: str) -> str:
    cleaned = _INVALID_TOOL_NAME_CHARS.sub("_", value.strip())
    return cleaned or "tool"


def _tool_alias(server_id: str, tool_name: str) -> str:
    """OpenAI-compatible tool name (^[a-zA-Z0-9_-]+$)."""
    return f"{_sanitize_tool_part(server_id)}__{_sanitize_tool_part(tool_name)}"


def _emit(logs: list[str], on_log: Callable[[str], None] | None, line: str) -> None:
    logs.append(line)
    if on_log:
        on_log(line)


def _record_file_change(
    files_changed: list[str],
    *,
    tool_name: str,
    func_args: dict[str, Any],
    result_str: str,
    workspace_path: str | None = None,
    shell_before: WorkspaceSnapshot | None = None,
) -> None:
    short_name = tool_name.split("__")[-1].lower().replace("-", "_")
    if short_name in {"run_terminal_cmd", "run_command"}:
        # Shell stdout is arbitrary text, not a structured file-write receipt.
        # A snapshot reports workspace observations, never process authorship.
        if shell_before is not None:
            from src.workspace import diff_workspace_snapshots, snapshot_workspace_mtimes

            after = snapshot_workspace_mtimes(workspace_path=workspace_path)
            for relative in diff_workspace_snapshots(shell_before, after):
                if relative and relative not in files_changed:
                    files_changed.append(relative)
        return
    try:
        parsed_result = json.loads(result_str)
    except (json.JSONDecodeError, TypeError):
        parsed_result = None
    if isinstance(parsed_result, dict):
        result_paths = list(parsed_result.get("changed_paths") or [])
        local_media_path = str(parsed_result.get("local_media_path") or "").strip()
        if local_media_path:
            result_paths.append(local_media_path)
        for raw in result_paths:
            relative = str(raw).strip()
            if relative and relative not in files_changed:
                files_changed.append(relative)
    from src.run_control import is_tool_failure_result

    if is_tool_failure_result(result_str, builtin_tool_name=tool_name):
        return
    if tool_name == "apply_patch":
        if isinstance(parsed_result, dict):
            return
    raw_path = extract_mcp_file_path(tool_name, func_args)
    if not raw_path:
        return
    try:
        from src.workspace import to_workspace_relative

        rel = to_workspace_relative(raw_path, workspace_path=workspace_path)
    except Exception:
        rel = raw_path
    if rel and rel not in files_changed:
        files_changed.append(rel)


@contextmanager
def _measure_tool_execution(timing: dict[str, Any] | None) -> Iterator[None]:
    """Measure only the executor call, never approval or UI lifetime.

    Returning a background handle measures launch, not the background job. A
    terminal payload is still subject to the caller's cancellation guard.
    """
    started_at = datetime.now(timezone.utc).isoformat()
    started = time.perf_counter()
    try:
        yield
    finally:
        elapsed_ms = (time.perf_counter() - started) * 1000
        if timing is not None:
            timing.update(
                startedAt=started_at,
                finishedAt=datetime.now(timezone.utc).isoformat(),
                elapsedMs=round(elapsed_ms, 3),
                measurement="executor_wall",
            )


def _project_mcp_result(
    result: dict[str, Any],
    retained: dict[str, Any],
    workspace_path: str | None,
) -> str:
    """Text model input and bounded ToolStep material share the original call.

    Never put binary data in a text prompt/snapshot. Supported images use the
    existing workspace attachment cache (not a permanent result archive).
    Remote resource URIs are descriptions, not authority to fetch them.
    """
    parts: list[str] = []
    text_parts: list[str] = []
    content: list[dict[str, Any]] = []
    notices: list[str] = []
    omitted_content = 0
    encoded_image_budget = 24 * 1024 * 1024
    for index, item in enumerate(result.get("content") or []):
        kind = item.get("type", "unknown")
        if kind == "text":
            text = str(item.get("text") or "")
            parts.append(text)
            text_parts.append(text)
            continue
        if len(content) >= 64:
            omitted_content += 1
            continue
        entry: dict[str, Any] = {"type": kind, "index": index}
        source = item.get("resource", {}) if kind == "resource" else item
        for key in ("uri", "name", "mimeType"):
            if isinstance(source.get(key), str):
                entry[key] = source[key][:4096]
                if len(source[key]) > 4096:
                    notices.append(f"MCP {key} 超过 4096 字符，仅保留前缀。")
        if kind == "image":
            data = item.get("data", "")
            mime = item.get("mimeType", "")
            if mime not in {"image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/bmp"}:
                entry["notice"] = "此 MCP 图片类型暂不支持，二进制未保留。"
            elif not workspace_path:
                entry["notice"] = "未绑定执行工作区，图片未保存；未使用其他会话目录。"
            elif len(data) > min(12 * 1024 * 1024, encoded_image_budget):
                entry["notice"] = "MCP 图片超过附件接收上限，二进制未保留。"
            else:
                from src.workspace import WorkspaceError
                from src.workspace_attachments import save_attachment_data_url

                encoded_image_budget -= len(data)
                try:
                    saved = save_attachment_data_url(
                        f"data:{mime};base64,{data}", analyze=False,
                        workspace_path=workspace_path,
                    )
                    entry["path"] = saved["path"]
                    entry["notice"] = "图片已存入工作区附件缓存；本次工具文本未向模型传入图片内容。"
                except (WorkspaceError, OSError) as exc:
                    entry["notice"] = f"MCP 图片保存失败：{exc}"
        elif kind == "resource" and isinstance(source.get("text"), str):
            entry["text"] = source["text"][:16_000]
            if len(source["text"]) > 16_000:
                entry["notice"] = "资源正文仅保留前 16000 字符，不是完整输出。"
        elif kind == "resource_link":
            entry["notice"] = "仅保留服务器资源引用，未自动读取资源。"
        else:
            entry["notice"] = f"MCP {kind} 内容暂不支持，二进制及未知载荷未保留。"
        content.append(entry)
        parts.append(json.dumps(entry, ensure_ascii=False))
    if omitted_content:
        notices.append(f"MCP 附加内容超过 64 项，另有 {omitted_content} 项未保留；文字不受此限制。")
    if content:
        retained["content"] = content
    if "structuredContent" in result:
        encoded = json.dumps(result["structuredContent"], ensure_ascii=False)
        if len(encoded) <= 64_000:
            retained["structuredContent"] = result["structuredContent"]
        else:
            retained["structuredPreview"] = encoded[:64_000]
            notices.append("MCP structuredContent 超过 64000 字符，仅保留前缀预览。")
        parts.append("MCP structuredContent: " + encoded[:64_000])
    if notices:
        retained["notices"] = notices
        parts.extend(notices)
    if retained:
        text = "\n".join(text_parts)
        retained["textPreview"] = text[:1200] + ("…" if len(text) > 1200 else "")
    return "\n".join(parts) or "MCP returned no content."


def _execute_tool_call(
    *,
    func_name: str,
    func_args: dict[str, Any],
    tool_routes: dict[str, tuple[str, str]],
    clients: dict[str, McpClient],
    builtin_servers: set[str],
    log_prefix: str,
    logs: list[str],
    on_log: Callable[[str], None] | None,
    step_idx: int,
    permission_mode: str,
    files_changed: list[str] | None = None,
    workspace_path: str | None = None,
    check_cancelled: Callable[[], None] | None = None,
    execution_timing: dict[str, Any] | None = None,
    skill_read: dict[str, Any] | None = None,
    mcp_result: dict[str, Any] | None = None,
    skill_keys: tuple[str, ...] | None = None,
    skill_invocations: tuple[str, ...] = (),
    explicit_skill_keys: tuple[str, ...] = (),
    approval_confirmed: bool = True,
    classic_tool_step_id: str | None = None,
) -> str:
    route = tool_routes.get(func_name)
    _emit(
        logs,
        on_log,
        f"[{log_prefix}] Step {step_idx + 1}: {func_name} "
        f"args={json.dumps(func_args, ensure_ascii=False)[:240]}",
    )
    if route is None:
        return f"Unknown tool alias: {func_name}"
    server_id, tool_name = route
    from src.permission_rules import resolve_tool_gate

    gate = resolve_tool_gate(
        tool_name=tool_name,
        func_args=func_args,
        permission_mode=permission_mode,
    )
    if gate == "deny":
        result_str = "Error executing tool: blocked by permission rule"
        _emit(logs, on_log, f"[{log_prefix}] Permission rule denied {func_name}")
        return result_str
    # The classic loop checks approval before entering this executor. Other
    # hosts must not inherit that assumption without their own human receipt.
    if gate == "ask" and not approval_confirmed:
        return "Error executing tool: explicit approval required before execution"
    from src.tool_hooks import evaluate_pretool, format_hook_denial_message

    pretool = evaluate_pretool(tool_name, func_args)
    if not pretool.allowed:
        result_str = (
            f"Error executing tool: {format_hook_denial_message(pretool, tool_name)}"
        )
        _emit(
            logs,
            on_log,
            f"[{log_prefix}] {format_hook_denial_message(pretool, tool_name)}",
        )
        return result_str
    workaround = move_file_delete_workaround_message(tool_name, func_args)
    if workaround:
        result_str = f"Error executing tool: {workaround}"
        _emit(logs, on_log, f"[{log_prefix}] Blocked move_file delete workaround")
        return result_str
    if server_id in builtin_servers:
        from src.builtin_tools import execute_builtin_tool, is_read_skill_tool
        from src.foreground_shell import bind_shell_tool_step
        from src.workspace import WorkspaceError

        shell_before: WorkspaceSnapshot | None = None
        shell_observation_error: str | None = None
        if (
            files_changed is not None
            and tool_name.split("__")[-1].lower().replace("-", "_")
            in {"run_terminal_cmd", "run_command"}
        ):
            try:
                from src.workspace import snapshot_workspace_mtimes

                shell_before = snapshot_workspace_mtimes(workspace_path=workspace_path)
            except (OSError, WorkspaceError) as exc:
                shell_observation_error = str(exc)
        try:
            if check_cancelled is not None:
                check_cancelled()
            with _measure_tool_execution(execution_timing), bind_shell_tool_step(classic_tool_step_id):
                result_str = execute_builtin_tool(
                    tool_name,
                    func_args,
                    workspace_path=workspace_path,
                    **({"check_cancelled": check_cancelled} if check_cancelled is not None else {}),
                    **({"skill_read": skill_read, "skill_invocations": skill_invocations}
                       if is_read_skill_tool(tool_name) else {}),
                    **({"skill_keys": skill_keys,
                        "explicit_skill_keys": explicit_skill_keys}
                       if skill_keys is not None else {}),
                )
            _emit(
                logs,
                on_log,
                f"[{log_prefix}] Builtin tool response length: {len(result_str)} chars",
            )
            if files_changed is not None:
                try:
                    _record_file_change(
                        files_changed,
                        tool_name=tool_name,
                        func_args=func_args,
                        result_str=result_str,
                        workspace_path=workspace_path,
                        shell_before=shell_before,
                    )
                except (OSError, WorkspaceError) as exc:
                    shell_observation_error = str(exc)
                if shell_observation_error is not None:
                    # A scan failure is not command failure and must not erase
                    # stdout/exit evidence or imply that no files changed.
                    result_str += f"\n\n文件变化核对未完成：{shell_observation_error}"
            from src.tool_hooks import evaluate_posttool

            posttool = evaluate_posttool(tool_name, func_args, result_str)
            if not posttool.allowed:
                denial = format_hook_denial_message(posttool, tool_name)
                _emit(logs, on_log, f"[{log_prefix}] {denial}")
                return f"Error executing tool: {denial}"
            return result_str
        except Exception as exc:
            if check_cancelled is not None:
                check_cancelled()
            _emit(logs, on_log, f"[{log_prefix}] Builtin tool error: {exc}")
            return f"Error executing tool: {exc}"
    client = clients.get(server_id)
    if client is None:
        return f"MCP server not connected: {server_id}"
    try:
        if check_cancelled is not None:
            check_cancelled()
        with _measure_tool_execution(execution_timing):
            tool_res = client.call_tool(tool_name, func_args)
        result_str = _project_mcp_result(
            tool_res, mcp_result if mcp_result is not None else {}, workspace_path,
        )
        # MCP reports execution failure independently of its content type/text.
        # Preserve that fact at the shared string-result boundary before any
        # success-only file or semantic projection can consume the response.
        if tool_res.get("isError") is True:
            return f"Error executing tool (MCP isError): {result_str}"
        _emit(
            logs,
            on_log,
            f"[{log_prefix}] Tool response length: {len(result_str)} chars",
        )
        if files_changed is not None:
            _record_file_change(
                files_changed,
                tool_name=tool_name,
                func_args=func_args,
                result_str=result_str,
                workspace_path=workspace_path,
            )
        from src.tool_hooks import evaluate_posttool

        posttool = evaluate_posttool(tool_name, func_args, result_str)
        if not posttool.allowed:
            denial = format_hook_denial_message(posttool, tool_name)
            _emit(logs, on_log, f"[{log_prefix}] {denial}")
            return f"Error executing tool: {denial}"
        return result_str
    except Exception as exc:
        if check_cancelled is not None:
            check_cancelled()
        _emit(logs, on_log, f"[{log_prefix}] Tool error: {exc}")
        return f"Error executing tool: {exc}"


def _tools_unsupported_error(exc: BaseException) -> bool:
    from src.llm.http_complete import LLMProviderError, LLMResponseError

    if isinstance(exc, LLMProviderError):
        return exc.tools_unsupported
    if isinstance(exc, LLMResponseError):
        return False
    return "does not support tools" in str(exc).lower()


def _request_tool_messages(
    chat_messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None,
    unavailable_servers: list[dict[str, str]] | None = None,
) -> list[dict[str, Any]]:
    """One request catalog drives callable guidance, including text-only fallback.

    Adapt Kimi 2.1.1's request-scoped tool declarations to the original ReAct
    messages. Never mutate retained history or keep a stale second tool catalog.
    """
    messages = tool_messages_for_request(chat_messages)
    guidance = (
        "# Callable tool names\nUse the exact function.name from the current "
        "tool definitions. Short names in instructions describe operations; "
        "do not call a short name or replace hyphens with underscores. "
        "Undeclared calls are not executed. Available names:\n"
        + "\n".join(tool["function"]["name"] for tool in tools)
    ) if tools else (
        "# Current tool availability\nNo MCP tools are bound for this model request. "
        "Tools mentioned earlier are not callable here. Do not claim a new file "
        "operation, command or verification was executed. Historical results remain "
        "historical evidence, not new actions."
    )
    if unavailable_servers:
        guidance += "\n\nMCP services unavailable for this turn (their tools are excluded):\n" + "\n".join(
            issue["message"] for issue in unavailable_servers
        )
    system_index = next((index for index, message in enumerate(messages)
                         if message.get("role") == "system" and isinstance(message.get("content"), str)), None)
    source = {"kind": "prompt_layer", "id": "request_tools", "characters": len(guidance)}
    if system_index is None:
        return [{"role": "system", "content": guidance, "yunbao_input_sources": [source]}, *messages]
    original = messages[system_index]
    source["characters"] += 2  # The separator is part of the actual model input.
    messages[system_index] = {
        **original, "content": original["content"] + "\n\n" + guidance,
        "yunbao_input_sources": [*(original.get("yunbao_input_sources") or []), source],
    }
    return messages


def _router_chat(
    router: Any,
    chat_messages: list[dict[str, Any]],
    *,
    openai_tools: list[dict[str, Any]],
    use_tools: bool,
    model_id: str | None,
    logs: list[str],
    log_prefix: str,
    on_log: Callable[[str], None] | None,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
    unavailable_servers: list[dict[str, str]] | None = None,
    model_interrupt: ModelRequestInterrupt | None = None,
    allow_steer: bool = False,
) -> tuple[Any, bool]:
    """Call router.chat; fall back to text-only when the model rejects tools."""
    tools_arg = openai_tools if use_tools else None
    request_messages = _request_tool_messages(chat_messages, tools_arg, unavailable_servers)

    kwargs: dict[str, Any] = {"tools": tools_arg, "model_id": model_id}
    if on_text_delta is not None:
        kwargs["on_text_delta"] = on_text_delta
    if on_reasoning_delta is not None:
        kwargs["on_reasoning_delta"] = on_reasoning_delta
    if model_interrupt is not None:
        kwargs.update(model_interrupt=model_interrupt, allow_steer=allow_steer)
    try:
        return router.chat(request_messages, **kwargs), use_tools
    except RuntimeError as exc:
        if use_tools and _tools_unsupported_error(exc):
            _emit(
                logs,
                on_log,
                f"[{log_prefix}] Model does not support tool calling — retrying text-only",
            )
            kwargs["tools"] = None
            return router.chat(_request_tool_messages(chat_messages, None, unavailable_servers), **kwargs), False
        raise


def _bind_react_model(execute):
    """Keep the accepted model across waits and release it on every exit."""
    @wraps(execute)
    def run(**kwargs):
        from src.models_config import get_router
        from src.llm.router import capture_execution_model, model_execution_scope

        snapshot = ((kwargs.get("resume_state") or {}).get("model_snapshot")
                    or (kwargs.get("approved_tool") or {}).get("model_snapshot"))
        if snapshot is None:
            spec, _ = get_router().resolve_for_model(kwargs.get("model_id"))
            snapshot = capture_execution_model(spec)
        with model_execution_scope(snapshot["id"], snapshot):
            return execute(**kwargs)
    return run


@_bind_react_model
def run_mcp_react_loop(
    *,
    messages: list[dict[str, Any]],
    servers: list[dict[str, Any]],
    log_prefix: str = "MCP",
    max_steps: int = 30,
    on_log: Callable[[str], None] | None = None,
    on_narration: Callable[[str], None] | None = None,
    # 云宝定制（#60 步骤2）：任务中用户新消息的注入通道——每轮 LLM 调用前 drain，
    # 模型在工具循环中途接住合并处理；on_injected 用于把接住的消息补进对话流/推前端。
    poll_injected: Callable[[], list[str | dict[str, Any]]] | None = None,
    on_injected: Callable[[str, str | None, list[dict[str, Any]]], bool | None] | None = None,
    on_steer_ready: Callable[[], None] | None = None,
    on_steer_closed: Callable[[], None] | None = None,
    model_interrupt: ModelRequestInterrupt | None = None,
    pause_on_risky: bool = False,
    permission_mode: str = "ask",
    approved_tool: dict[str, Any] | None = None,
    resume_state: dict[str, Any] | None = None,
    approved_keys: set[str] | None = None,
    model_id: str | None = None,
    workspace_path: str | None = None,
    vision_enabled: bool = False,
    callbacks: ReActLifecycleCallbacks | None = None,
    existing_todos: list[dict[str, Any]] | None = None,
    exclude_builtin_tools: frozenset[str] | None = None,
    check_cancelled: Callable[[], None] | None = None,
    get_skill_invocations: Callable[[], tuple[str, ...]] | None = None,
) -> McpRunOutcome:
    """Run tool-augmented chat against one or more MCP servers."""
    from src.llm.context_usage import take_context_tokens
    from src.llm.http_complete import LLMOutputLimitError, LLMResponseError
    from src.llm.router import capture_execution_model
    from src.llm.model_interrupt import ModelRequestSteered

    take_context_tokens()
    if not servers:
        raise ValueError("At least one MCP server is required")

    def check_active() -> None:
        if check_cancelled is not None:
            check_cancelled()

    check_active()
    from src.adapters.ollama_adapter import model_supports_tool_calling
    from src.builtin_tools import is_virtual_server, list_builtin_tools
    from src.models_config import get_router, supports_model_interrupt
    from src.run_control import UNCHANGED_READ_TOOLS, UnchangedReadReminder

    router = get_router()
    if model_interrupt is not None and not supports_model_interrupt(router):
        model_interrupt = None
    read_reminder = UnchangedReadReminder(messages)
    lifecycle = callbacks or ReActLifecycleCallbacks()
    spec, _resolved_id = router.resolve_for_model(model_id)
    logs: list[str] = []
    stop_reason: str | None = None
    stop_message: str | None = None

    def append_media_result(text: str) -> None:
        _notify(lifecycle.on_assistant_delta, text)
        _notify(lifecycle.on_assistant_seal, "answer")

    def reasoning_delta_projection() -> Callable[[str], None] | None:
        """Adapt provider deltas to the cumulative reasoning snapshot contract."""

        if lifecycle.on_reasoning is None:
            return None
        accumulated = ""

        def project(delta: str) -> None:
            nonlocal accumulated
            accumulated += delta
            _notify(lifecycle.on_reasoning, accumulated)

        return project

    tool_capability = (
        model_supports_tool_calling(spec, api_key=router.get_api_key(spec.provider_id) or "")
        if spec.provider_id == "anthropic" else model_supports_tool_calling(spec)
    )
    if tool_capability is None:
        raise RuntimeError(
            f"{spec.name} 当前连接的工具调用能力未确认；请在模型设置中声明工具能力后继续。"
        )
    if approved_tool and not tool_capability:
        raise RuntimeError(
            f"Model {spec.name!r} does not support tool calling; cannot resume an MCP tool step."
        )

    if not tool_capability and not approved_tool:
        engine_label = f"{spec.name} · no tools"
        _emit(
            logs,
            on_log,
            f"[{log_prefix}] Model does not support tool calling — chat without MCP tools",
        )
        no_tool_kwargs: dict[str, Any] = {
            "tools": None,
            "model_id": model_id,
        }
        no_tool_streamed = False

        def project_no_tool_text(text: str) -> None:
            nonlocal no_tool_streamed
            no_tool_streamed = no_tool_streamed or bool(text)
            _notify(lifecycle.on_assistant_delta, text)

        if lifecycle.on_assistant_delta is not None:
            no_tool_kwargs["on_text_delta"] = project_no_tool_text
        reasoning_delta = reasoning_delta_projection()
        if reasoning_delta is not None:
            no_tool_kwargs["on_reasoning_delta"] = reasoning_delta
        from src.llm.router import extract_content

        try:
            output = extract_content(router.chat(_request_tool_messages(messages, None), **no_tool_kwargs))
        except LLMResponseError as exc:
            check_active()
            if exc.partial_text and not no_tool_streamed:
                _notify(lifecycle.on_assistant_delta, exc.partial_text)
            raise
        check_active()
        if output and not no_tool_streamed:
            _notify(lifecycle.on_assistant_delta, output)
        if output:
            _notify(lifecycle.on_assistant_seal, "answer")
        from src.media_deliverable import finalize_media_deliverables
        from src.tool_use_policy import last_user_text

        no_tool_files: list[str] = []
        output = finalize_media_deliverables(
            output=output,
            user_text=last_user_text(list(messages)),
            chat_messages=list(messages),
            files_changed=no_tool_files,
            logs=logs,
            log_prefix=log_prefix,
            on_log=on_log,
            check_cancelled=check_active,
            on_append=append_media_result,
        )
        if not output.strip() and not no_tool_files:
            raise RuntimeError("empty_response: 模型没有返回可显示的正文，本回合未完成。")
        if no_tool_files:
            _notify(lifecycle.on_files_changed, list(no_tool_files))
        _emit(logs, on_log, f"[{log_prefix}] Turn ended via {spec.name}")
        return McpRunOutcome(
            output=output,
            logs=logs,
            engine_label=engine_label,
            approval_required=None,
            files_changed=no_tool_files or None,
        )

    clients: dict[str, McpClient] = {}
    user_turn_token = None
    try:
        builtin_servers: set[str] = set()
        tool_routes: dict[str, tuple[str, str]] = {}
        openai_tools: list[dict[str, Any]] = []
        builtin_openai_tools: list[dict[str, Any]] = []
        external_catalog: dict[str, dict[str, Any]] = {}
        unavailable_servers: list[dict[str, str]] = []
        _emit(
            logs, on_log, f"[{log_prefix}] Starting MCP ReAct with {len(servers)} server(s)"
        )

        def install_catalog(server_id: str, name: str, tools: list[dict[str, Any]]) -> None:
            for tool in tools:
                tool_name = str(tool.get("name", "")).strip()
                if not tool_name:
                    continue
                alias = _tool_alias(server_id, tool_name)
                tool_routes[alias] = (server_id, tool_name)
                openai_definition = {
                    "type": "function",
                    "function": {
                        "name": alias,
                        "description": tool.get("description", "")
                        or f"{name}: {tool_name}",
                        "parameters": tool.get(
                            "inputSchema",
                            {"type": "object", "properties": {}},
                        ),
                    },
                }
                if server_id in builtin_servers:
                    builtin_openai_tools.append(openai_definition)
                else:
                    external_catalog[alias] = {
                        "openai": openai_definition,
                        "tool_name": tool_name,
                        "description": str(tool.get("description") or ""),
                        "server_id": server_id,
                    }


        for server in servers:
            check_active()
            server_id = str(server.get("id", "mcp"))
            name = str(server.get("name", server_id))
            if is_virtual_server(server):
                builtin_servers.add(server_id)
                _emit(logs, on_log, f"[{log_prefix}] Registered builtin server: {name}")
                excluded = {
                    str(name).strip() for name in (exclude_builtin_tools or frozenset())
                }
                tools = [
                    tool
                    for tool in list_builtin_tools()
                    if str(tool.get("name") or "") not in excluded
                ]
            else:
                endpoint = str(server.get("endpoint", ""))
                env = server.get("env") if isinstance(server.get("env"), dict) else None
                client = McpClient(name, endpoint, env=env)
                clients[server_id] = client
                client.check_cancelled = check_active
                phase = "start MCP server"
                try:
                    if not client.start():
                        raise RuntimeError(client.last_error or "Connection unavailable")
                    phase = "list MCP tools"
                    tools = client.list_tools()
                except (RuntimeError, OSError, ValueError) as exc:
                    # Transport/catalog failure is local to this server. Parent
                    # cancellation still wins, including cancellation in start().
                    check_active()
                    reason = str(exc).strip()
                    for value in (env or {}).values():
                        if isinstance(value, str) and value:
                            reason = reason.replace(value, "[redacted]")
                    message = f"Failed to {phase}: {name}"
                    if reason:
                        message += f" — {reason[:1000]}"
                    _emit(logs, on_log, f"[{log_prefix}] {message}")
                    unavailable_servers.append({"source": "mcp", "serverId": server_id, "tool": name,
                                                "path": "", "line": "", "message": message})
                    continue
                check_active()
                _emit(logs, on_log, f"[{log_prefix}] Connected MCP server: {name}")

            install_catalog(server_id, name, tools)

        _notify(lifecycle.on_diagnostics, {"scope": "mcp", "issues": list(unavailable_servers)})
        if unavailable_servers and not tool_routes:
            raise RuntimeError("\n".join(issue["message"] for issue in unavailable_servers))

        from src.mcp_tool_discovery import (
            DISCOVERY_THRESHOLD,
            build_external_openai_tools,
            discovered_aliases_from_history,
            initial_enabled_aliases,
        )

        discovery_mode = len(external_catalog) > DISCOVERY_THRESHOLD
        enabled_external_aliases = (
            initial_enabled_aliases(external_catalog)
            if discovery_mode
            else set(external_catalog)
        )
        enabled_external_aliases.update(discovered_aliases_from_history(messages) & external_catalog.keys())
        openai_tools.extend(builtin_openai_tools)
        from jsonschema import Draft202012Validator

        builtin_validators = {
            tool["function"]["name"]: Draft202012Validator(tool["function"]["parameters"])
            for tool in builtin_openai_tools
        }
        openai_tools.extend(
            build_external_openai_tools(
                catalog=external_catalog,
                enabled=enabled_external_aliases,
                discovery_mode=discovery_mode,
            )
        )

        connection_versions = {
            sid: (getattr(client, "connection_generation", 0), getattr(client, "connection_state", "connected"))
            for sid, client in clients.items()
        }
        server_names = {str(server.get("id", "mcp")): str(server.get("name", server.get("id", "mcp"))) for server in servers}
        from src.mcp_storage import load_servers

        managed_servers = {str(server["id"]): server for server in load_servers() if str(server["id"]) in clients} if clients else {}

        def refresh_recovered_catalogs() -> None:
            nonlocal discovery_mode
            changed = False
            if managed_servers:
                configured = {str(server["id"]): server for server in load_servers()}
                for sid, original in managed_servers.items():
                    current = configured.get(sid)
                    client = clients[sid]
                    state = "removed" if current is None else "disabled" if not current.get("enabled", True) else None
                    if state is None and any(current.get(key) != original.get(key) for key in ("endpoint", "env")):
                        state = "failed"
                    if state is not None and getattr(client, "connection_state", None) != state:
                        client.close()
                        client.connection_state = state
                        client.last_error = f"MCP configuration {state}; no further tools executed on the old connection"
            for sid, client in clients.items():
                version = (getattr(client, "connection_generation", 0), getattr(client, "connection_state", "connected"))
                if connection_versions[sid] == version:
                    continue
                check_active()
                changed = True
                # Replace the old server's entries, never append stale aliases.
                for alias in [key for key, value in external_catalog.items() if value["server_id"] == sid]:
                    external_catalog.pop(alias)
                    tool_routes.pop(alias, None)
                unavailable_servers[:] = [issue for issue in unavailable_servers if issue.get("serverId") != sid]
                try:
                    if version[1] != "connected":
                        raise RuntimeError(client.last_error or f"MCP connection {version[1]}")
                    install_catalog(sid, server_names[sid], client.list_tools())
                except (RuntimeError, OSError, ValueError) as exc:
                    check_active()
                    reason = str(exc)
                    for value in (getattr(client, "env", None) or {}).values():
                        if isinstance(value, str) and value:
                            reason = reason.replace(value, "[redacted]")
                    unavailable_servers.append({"source": "mcp", "serverId": sid, "tool": server_names[sid],
                        "path": "", "line": "", "message": f"MCP catalog unavailable: {reason[:1000]}"})
                connection_versions[sid] = (getattr(client, "connection_generation", 0), getattr(client, "connection_state", "connected"))
            if changed:
                discovery_mode = len(external_catalog) > DISCOVERY_THRESHOLD
                enabled_external_aliases.intersection_update(external_catalog)
                enabled_external_aliases.update(initial_enabled_aliases(external_catalog) if discovery_mode else external_catalog)
                openai_tools[:] = [*builtin_openai_tools, *build_external_openai_tools(
                    catalog=external_catalog, enabled=enabled_external_aliases, discovery_mode=discovery_mode,
                )]
                _notify(lifecycle.on_diagnostics, {"scope": "mcp", "issues": list(unavailable_servers)})

        _emit(logs, on_log, f"[{log_prefix}] Discovered {len(openai_tools)} tool(s)")
        engine_label = f"{spec.name} · MCP ({len(openai_tools)} tools)"
        output = ""
        files_changed: list[str] = list((approved_tool or {}).get("files_changed") or [])
        latest_todos = [
            dict(item) for item in (existing_todos or []) if isinstance(item, dict)
        ]
        session_approved = set(approved_keys or ())
        use_tools = bool(openai_tools)
        network_calls = 0
        network_stop_nudged = False
        consecutive_failures = 0
        rejected_batches = 0
        fuse_triggered = False
        tool_steps_used = 0
        continuation = resume_state if resume_state is not None else (approved_tool or {})
        output_limit_recoveries = int(continuation.get("output_limit_recoveries", 0))
        answer_prefix = str(continuation.get("answer_prefix", ""))
        from src.run_control import max_consecutive_failures

        failure_limit = max_consecutive_failures()

        def bind_delegate_context_if_needed(
            tool_name: str,
            func_args: dict[str, Any],
            tool_call_id: str,
        ) -> Any:
            from src.builtin_tools import is_delegate_subtask_tool

            if not is_delegate_subtask_tool(tool_name):
                return None
            from src.subagent_runner import (
                bind_delegate_context,
                initial_subtask_card,
                normalize_delegate_args,
            )

            try:
                normalized = normalize_delegate_args(func_args)
            except ValueError:
                return None
            subtask_id = f"sub_{uuid.uuid4().hex[:8]}"

            def publish(card: dict[str, Any]) -> None:
                _notify(lifecycle.on_subtask, dict(card))

            publish(
                initial_subtask_card(
                    normalized,
                    subtask_id=subtask_id,
                    parent_tool_call_id=tool_call_id,
                )
            )
            return bind_delegate_context(
                {
                    "servers": servers,
                    "model_id": model_id,
                    "on_log": on_log,
                    "on_subtask_update": publish,
                    "permission_mode": permission_mode,
                    "pause_on_risky": pause_on_risky,
                    "subtask_id": subtask_id,
                    "parent_tool_call_id": tool_call_id,
                    "react_runner": run_mcp_react_loop,
                    "callbacks_factory": ReActLifecycleCallbacks,
                    "workspace_path": workspace_path,
                    "check_cancelled": check_active,
                    "get_skill_invocations": get_skill_invocations,
                }
            )

        def release_delegate_context_if_bound(token: Any) -> None:
            if token is None:
                return
            from src.subagent_runner import release_delegate_context

            release_delegate_context(token)

        from src.artifact_layout import bind_user_turn_text, release_user_turn_text
        from src.tool_use_policy import last_user_text as last_turn_user_text

        user_turn_text = last_turn_user_text(list(messages))
        user_turn_token = bind_user_turn_text(user_turn_text)
        html_wrapup_nudged = bool((approved_tool or {}).get("html_wrapup_nudged"))

        def maybe_nudge_html_wrapup(chat_messages: list[dict[str, Any]]) -> None:
            nonlocal html_wrapup_nudged
            if html_wrapup_nudged:
                return
            from src.deliverable_intent import (
                html_deliverable_wrapup_nudge,
                is_html_deliverable_path,
                wants_browser_preview,
            )

            html_paths = [path for path in files_changed if is_html_deliverable_path(path)]
            if not html_paths or not wants_browser_preview(user_turn_text):
                return
            html_wrapup_nudged = True
            chat_messages.append(
                {
                    "role": "user",
                    "content": html_deliverable_wrapup_nudge(paths=html_paths),
                }
            )
            _emit(
                logs,
                on_log,
                f"[{log_prefix}] HTML deliverable wrap-up nudge ({html_paths[0]})",
            )
        chat_messages = list(messages)
        start_step = 0
        remaining_calls: list[dict[str, Any]] = []

        if approved_tool:
            refresh_recovered_catalogs()
            tc_id = str(approved_tool["tool_call_id"])
            tool_step_id = str(approved_tool.get("step_id") or tc_id)
            func_name = str(approved_tool["func_name"])
            func_args = approved_tool.get("func_args") or {}
            if not isinstance(func_args, dict):
                func_args = {}
            start_step = int(approved_tool.get("step_idx", 0))
            _notify(
                lifecycle.on_tool_step,
                _tool_step_payload(
                    tool_call_id=tool_step_id,
                    name=func_name,
                    arguments=func_args,
                    status="running",
                    step_idx=start_step,
                ),
            )
            files_before = list(files_changed)
            route = tool_routes.get(func_name)
            raw_tool_name = route[1] if route else func_name
            delegate_token = bind_delegate_context_if_needed(
                raw_tool_name,
                func_args,
                tool_step_id,
            )
            execution_timing: dict[str, Any] = {}
            skill_read: dict[str, Any] = {}
            mcp_result: dict[str, Any] = {}
            try:
                check_active()
                result_str = _execute_tool_call(
                    func_name=func_name,
                    func_args=func_args,
                    tool_routes=tool_routes,
                    clients=clients,
                    builtin_servers=builtin_servers,
                    log_prefix=log_prefix,
                    logs=logs,
                    on_log=on_log,
                    step_idx=start_step,
                    permission_mode=permission_mode,
                    files_changed=files_changed,
                    workspace_path=workspace_path,
                    check_cancelled=check_active,
                    execution_timing=execution_timing,
                    skill_read=skill_read,
                    mcp_result=mcp_result,
                    classic_tool_step_id=tool_step_id,
                    skill_invocations=get_skill_invocations() if get_skill_invocations else (),
                )
            finally:
                release_delegate_context_if_bound(delegate_token)
            check_active()
            from src.run_control import is_tool_failure_result

            failed = is_tool_failure_result(
                result_str, builtin_tool_name=raw_tool_name if route and route[0] in builtin_servers else None,
            )
            _notify(
                lifecycle.on_tool_step,
                _tool_step_payload(
                    tool_call_id=tool_step_id,
                    name=func_name,
                    arguments=func_args,
                    status="failed" if failed else "completed",
                    step_idx=start_step,
                    detail=result_str,
                    execution_timing=execution_timing,
                    skill_read=skill_read,
                    mcp_result=mcp_result,
                ),
            )
            if files_changed != files_before:
                _notify(lifecycle.on_files_changed, list(files_changed))
            if not failed:
                if raw_tool_name == "todo_write":
                    from src.builtin_tools import normalize_todo_items

                    latest_todos = normalize_todo_items(
                        func_args,
                        existing=latest_todos,
                        merge=bool(func_args.get("merge")),
                    )
                _emit_semantic_tool_callback(
                    lifecycle,
                    tool_name=raw_tool_name,
                    arguments=func_args,
                    result=result_str,
                    existing_todos=latest_todos,
                )
            chat_messages.append(
                {
                    "role": "tool",
                    "tool_call_id": tc_id,
                    "content": result_str,
                }
            )
            tool_steps_used += 1
            consecutive_failures = 1 if failed else 0
            from src.run_control import runtime_resource_failure_detail

            resource_failure = (
                runtime_resource_failure_detail(raw_tool_name, result_str)
                if failed and route and route[0] in builtin_servers else None
            )
            if resource_failure:
                from src.run_control import build_run_stats, resource_failure_message

                stats = build_run_stats(
                    tool_steps=tool_steps_used, max_steps=max_steps,
                    consecutive_failures=consecutive_failures,
                    stop_reason="runtime_resource_missing",
                )
                _notify(lifecycle.on_run_stats, stats)
                return McpRunOutcome(
                    output=(resource_failure if raw_tool_name == "delegate_subtask"
                            else resource_failure_message(resource_failure)), logs=logs,
                    engine_label=engine_label, files_changed=files_changed or None,
                    context_tokens=take_context_tokens(), run_stats=stats,
                )
            # Resume the original assistant batch before making another model
            # request. Already answered calls must not execute a second time.
            answered = set()
            for message in reversed(chat_messages):
                if message.get("role") == "tool":
                    answered.add(message.get("tool_call_id"))
                elif message.get("role") == "assistant":
                    remaining_calls = [
                        call for call in message.get("tool_calls") or []
                        if call.get("id") not in answered
                    ]
                    break
            if not remaining_calls:
                maybe_nudge_html_wrapup(chat_messages)
                start_step += 1

        def consume_injected(items: list[str | dict[str, Any]]) -> bool:
            from src.chat_history import history_for_llm

            consumed = False
            for item in items:
                check_active()
                text = str(item.get("text") or "") if isinstance(item, dict) else str(item)
                message_id = (str(item.get("client_message_id") or "").strip() or None) if isinstance(item, dict) else None
                materials = (item.get("task_note_materials") or []) if isinstance(item, dict) else []
                # Normal attachment assembly precedes consumption. Missing files
                # remain queued; a file path is not proof of received contents.
                prepared = history_for_llm(
                    [{
                        "id": message_id,
                        "agent": "User",
                        "text": text,
                        "source_prompts": item.get("source_prompts") if isinstance(item, dict) else None,
                        "task_note_materials": materials,
                    }],
                    vision_enabled=vision_enabled,
                    expand_files=True,
                    cwd=workspace_path,
                    with_sources=True,
                )
                check_active()
                # The Runner receipt removes the durable queue item. Cancelled
                # or changed input must never reach the model after this read.
                receipt = on_injected(text, message_id, materials) if on_injected else None
                if receipt is False:
                    continue
                if receipt is None and message_id:
                    # Legacy callbacks do not confirm a persisted User. Keep
                    # independently sourced files and task-record selections.
                    for message in prepared:
                        message["yunbao_input_sources"] = [
                            source for source in message["yunbao_input_sources"]
                            if not (source["kind"] == "message" and source["id"] == message_id)
                        ]
                check_active()
                # Steer supplements this execution turn. Its receipt must not
                # erase text already returned, or reset the continuation bound.
                read_reminder.reset()
                chat_messages.extend(prepared)
                consumed = True
            return consumed

        def retain_answer_before_steer(answer: str) -> None:
            _notify(lifecycle.on_assistant_seal, "answer")
            chat_messages.append({"role": "assistant", "content": answer})

        if poll_injected and on_steer_ready and start_step < max_steps:
            on_steer_ready()
        for step_idx in range(start_step, max_steps):
            check_active()
            _notify(lifecycle.on_delivery_phase, "executing")
            if poll_injected and not remaining_calls:
                consume_injected(poll_injected())
            # No later boundary exists after the final request/tool batch.
            # Close the lease only after committing already-polled inputs.
            if step_idx + 1 >= max_steps and on_steer_closed:
                on_steer_closed()
            check_active()
            has_streamed_text = False
            response_text_parts: list[str] = []
            # One real loop position before the request, not one event per tool
            # or HTTP retry. Approval resume retains the original start_step.
            resuming_batch = bool(remaining_calls)
            if not resuming_batch:
                refresh_recovered_catalogs()
                use_tools = use_tools and bool(openai_tools)
                _notify(lifecycle.on_loop_step, step_idx + 1)

            def project_text(delta: str) -> None:
                nonlocal has_streamed_text
                has_streamed_text = has_streamed_text or bool(delta)
                if answer_prefix or model_interrupt is not None:
                    response_text_parts.append(delta)
                _notify(lifecycle.on_assistant_delta, delta)

            try:
                if resuming_batch:
                    response = {"role": "assistant", "tool_calls": remaining_calls}
                    remaining_calls = []
                else:
                    _notify(lifecycle.on_delivery_phase, "model")
                    response, use_tools = _router_chat(
                        router,
                        chat_messages,
                        openai_tools=openai_tools,
                        use_tools=use_tools,
                        model_id=model_id,
                        logs=logs,
                        log_prefix=log_prefix,
                        on_log=on_log,
                        on_text_delta=(project_text if lifecycle.on_assistant_delta
                                       or answer_prefix or model_interrupt is not None else None),
                        on_reasoning_delta=reasoning_delta_projection(),
                        unavailable_servers=unavailable_servers,
                        model_interrupt=model_interrupt,
                        allow_steer=step_idx + 1 < max_steps,
                    )
            except ModelRequestSteered:
                from src.reasoning_filter import strip_reasoning_content

                check_active()
                partial = strip_reasoning_content("".join(response_text_parts))
                if partial:
                    retain_answer_before_steer(partial)
                    answer_prefix += partial if partial.endswith("\n\n") else partial + "\n\n"
                else:
                    _notify(lifecycle.on_assistant_seal, "thinking")
                # The next iteration uses the original durable queue and
                # Runner receipt, including acceptance followed by cancellation.
                continue
            except LLMOutputLimitError as exc:
                check_active()
                partial = exc.partial_text
                if partial:
                    if not has_streamed_text:
                        _notify(lifecycle.on_assistant_delta, partial)
                    # A cut-off text answer is not tool narration. Keep its
                    # existing stream identity and include it in the one final
                    # answer used by persistence, copy and transcript readers.
                    _notify(lifecycle.on_assistant_seal, "narration" if exc.has_tool_calls else "answer_fragment")
                    chat_messages.append({"role": "assistant", "content": partial})
                    if exc.has_tool_calls:
                        _notify(on_narration, partial)
                    else:
                        answer_prefix += partial
                else:
                    # End real reasoning before the next provider request; do
                    # not reset or discard the existing ordered stream.
                    _notify(lifecycle.on_assistant_seal, "thinking")
                if exc.reasoning_only:
                    # There is no body to continue. Repeating the same max-effort
                    # request discards this reasoning and can exhaust the cap again.
                    stop_reason = "output_limit"
                    output = f"{exc}此前内容和工具结果保留；未自动重试。"
                    _emit(logs, on_log, f"[{log_prefix}] Run stopped: reasoning-only output limit")
                    break
                tool_notice = "本次返回的工具未执行。" if exc.has_tool_calls else ""
                notice = (
                    f"本次回复达到输出上限。{tool_notice}保留此前成功的工具结果，"
                    "不要重复已完成操作。缩短本次回答；长文件请分批写入，"
                    "如需工具请重新给出完整且较短的调用，不补接残缺参数。"
                )
                if partial and not exc.has_tool_calls:
                    notice = (
                        "本次正文达到输出上限。你的下一次回复将逐字追加到上条正文末尾，"
                        "系统不自动添加分隔符。末尾可能截在词、编号或段落中间，"
                        "先补完该处未完成的内容，再继续后文，不跳过当前条目。"
                        "只输出还缺少的字符，包括必要的空格和换行；"
                        "不要重写、概括或重复已经返回的部分，不加接续说明。"
                        "保留此前成功的工具结果，不重复已完成操作。"
                        "\n已返回正文的末尾如下（JSON 字符串，仅用于定位，不要重复输出）：\n"
                        f"{json.dumps(partial[-160:], ensure_ascii=False)}"
                        "\n从以上末尾的最后一个字符之后继续，先补全尚未结束的内容。"
                    )
                if output_limit_recoveries == 0 and step_idx + 1 < max_steps:
                    output_limit_recoveries += 1
                    chat_messages.append({"role": "user", "content": notice})
                    _emit(logs, on_log, f"[{log_prefix}] Output limit: one bounded continuation; budget unchanged")
                    continue
                stop_reason = "output_limit"
                output = (
                    f"本回合达到输出上限，尚未完成。{tool_notice}"
                    "已返回内容和此前工具结果仍保留。可点击「继续」分段处理，"
                    "或在模型设置中核对输出预算后继续；无需重做已有成果。"
                )
                _emit(logs, on_log, f"[{log_prefix}] Run stopped: {stop_reason}")
                break
            except LLMResponseError as exc:
                # JSON gateways have no streaming callback. Preserve their
                # received body through the same Runner failure sealing path.
                check_active()
                if exc.partial_text and not has_streamed_text:
                    _notify(lifecycle.on_assistant_delta, exc.partial_text)
                raise
            check_active()
            if not use_tools and "no tools" not in engine_label:
                engine_label = f"{spec.name} · no tools"
            _notify(lifecycle.on_delivery_phase, "executing")
            if isinstance(response, dict) and response.get("tool_calls"):
                _notify(lifecycle.on_delivery_phase, "tools")
                # 边做边说：把模型在工具调用轮里生成的叙述文本（"我先看看 X…"）推成对话气泡。
                # 过去这段 content 只被塞进上下文喂回模型、从不推给前端 → 用户「死等」。
                # 在审批门之前推，不绕过任何审批闸。
                from src.llm.router import extract_content

                narration = extract_content(response)
                if narration:
                    _notify(lifecycle.on_assistant_seal, "narration")
                # A tool-only response can still contain real reasoning. The
                # tool lifecycle seals that block; absence of prose is not an
                # invalid pass and must not reset the ordered stream.
                if not resuming_batch:
                    chat_messages.append(response)
                if narration and on_narration:
                    on_narration(narration)
                if narration and lifecycle.on_assistant_delta is None:
                    _notify(lifecycle.on_reasoning, narration)
                rejected_calls: list[str] = []
                for _tc_idx, tool_call in enumerate(response["tool_calls"]):
                    refresh_recovered_catalogs()
                    check_active()
                    tool_steps_used += 1
                    # 云宝定制（'name' 根因 P0-3 双保险）：网关可能返回畸形 tool_calls
                    # （function.name 缺失）——.get() 防御，缺 name 跳过并保持 tool 消息配对。
                    tc_id = str(
                        tool_call.get("id") or f"call_auto_{step_idx}_{_tc_idx}"
                    )
                    # Provider IDs only pair request/result messages. Gate and
                    # UI step identity must survive providers reusing those IDs.
                    tool_step_id = f"step_{uuid.uuid4().hex}"
                    _func = tool_call.get("function") or {}
                    func_name = str(_func.get("name") or "").strip()
                    if not func_name:
                        rejected_calls.append("Malformed tool call: missing function name")
                        read_reminder.reset()
                        _notify(
                            lifecycle.on_tool_step,
                            _tool_step_payload(
                                tool_call_id=tool_step_id,
                                name="unknown",
                                arguments={},
                                status="failed",
                                step_idx=step_idx,
                                detail="Malformed tool call: missing function name",
                            ),
                        )
                        _emit(
                            logs,
                            on_log,
                            f"[{log_prefix}] Skipped malformed tool call (missing name)",
                        )
                        chat_messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": tc_id,
                                "content": "Tool call not executed: missing function name. Use an exact name from the current tool definitions.",
                            }
                        )
                        continue
                    func_args = _func.get("arguments")
                    from src.llm.context_usage import record_tool_executor_input

                    record_tool_executor_input(response.get("yunbao_model_request_id"), tc_id, func_args,
                                               step_id=tool_step_id)
                    argument_error = ""
                    if isinstance(func_args, str):
                        try:
                            func_args = json.loads(func_args)
                        except json.JSONDecodeError as exc:
                            argument_error = f"invalid_tool_arguments: JSON parse failed at position {exc.pos}"
                    if not isinstance(func_args, dict):
                        argument_error = argument_error or "invalid_tool_arguments: expected a JSON object"
                    if not argument_error and func_name in builtin_validators:
                        invalid = next(builtin_validators[func_name].iter_errors(func_args), None)
                        if invalid is not None:
                            argument_error = (
                                f"invalid_tool_arguments: {invalid.json_path} must satisfy "
                                f"{invalid.validator}={json.dumps(invalid.validator_value, ensure_ascii=False)}"
                            )
                    if argument_error:
                        read_reminder.reset()
                        rejected_calls.append(argument_error)

                        rejection = f"Tool call not executed: {argument_error}. Correct the arguments using the declared schema."
                        failed_step = _tool_step_payload(
                            tool_call_id=tool_step_id, name=func_name, arguments={},
                            status="failed", step_idx=step_idx, detail=rejection,
                        )
                        # Keep raw input as inert diagnostic evidence, never as
                        # parsed executable arguments. Use the existing bounded,
                        # privacy-aware result retention and source reader.
                        from src.tool_result import retain_tool_result

                        raw_arguments = _func.get("arguments")
                        if not isinstance(raw_arguments, str):
                            raw_arguments = json.dumps(raw_arguments, ensure_ascii=False)
                        failed_step["result"] = retain_tool_result(
                            f"{rejection}\n\nRejected arguments (not executed):\n{raw_arguments}", {},
                        )
                        _notify(lifecycle.on_tool_step, failed_step)
                        chat_messages.append({"role": "tool", "tool_call_id": tc_id,
                                              "content": rejection})
                        continue

                    declared_names = {tool["function"]["name"] for tool in openai_tools}
                    if func_name not in declared_names:
                        read_reminder.reset()
                        candidates = sorted(name for name in declared_names if (
                            name.split("__")[-1] == func_name
                            or name.replace("-", "_") == func_name
                        ))
                        diagnostic = (
                            f"Unknown tool alias: {func_name}. Tool call not executed. "
                            "Use an exact name from the current tool definitions."
                            + (" Declared candidates: " + ", ".join(candidates) if candidates else "")
                        )
                        rejected_calls.append(diagnostic)
                        _notify(lifecycle.on_tool_step, _tool_step_payload(
                            tool_call_id=tool_step_id, name=func_name, arguments=func_args,
                            status="failed", step_idx=step_idx, detail=diagnostic,
                        ))
                        chat_messages.append({"role": "tool", "tool_call_id": tc_id, "content": diagnostic})
                        continue

                    _notify(
                        lifecycle.on_tool_step,
                        _tool_step_payload(
                            tool_call_id=tool_step_id,
                            name=func_name,
                            arguments=func_args,
                            status="running",
                            step_idx=step_idx,
                        ),
                    )

                    from src.mcp_tool_discovery import (
                        SEARCH_ALIAS,
                        build_external_openai_tools,
                        execute_search_mcp_tools,
                    )

                    if func_name == SEARCH_ALIAS:
                        read_reminder.reset()
                        execution_timing = {}
                        check_active()
                        with _measure_tool_execution(execution_timing):
                            result_str = execute_search_mcp_tools(
                                func_args,
                                catalog=external_catalog,
                                enabled=enabled_external_aliases,
                            )
                        check_active()
                        from src.run_control import is_tool_failure_result

                        failed = is_tool_failure_result(result_str)
                        _notify(
                            lifecycle.on_tool_step,
                            _tool_step_payload(
                                tool_call_id=tool_step_id,
                                name=func_name,
                                arguments=func_args,
                                status="failed" if failed else "completed",
                                step_idx=step_idx,
                                detail=result_str,
                                execution_timing=execution_timing,
                            ),
                        )
                        openai_tools[:] = builtin_openai_tools + (
                            build_external_openai_tools(
                                catalog=external_catalog,
                                enabled=enabled_external_aliases,
                                discovery_mode=discovery_mode,
                            )
                        )
                        chat_messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": tc_id,
                                "content": result_str,
                            }
                        )
                        continue

                    route = tool_routes.get(func_name)
                    raw_tool_name = route[1] if route else func_name
                    if not route or route[0] not in builtin_servers or raw_tool_name not in UNCHANGED_READ_TOOLS:
                        read_reminder.reset()
                    from src.builtin_tools import (
                        is_ask_user_question_tool,
                        is_propose_plan_tool,
                    )

                    pause_kind = ""
                    if is_propose_plan_tool(raw_tool_name):
                        pause_kind = "plan"
                    elif is_ask_user_question_tool(raw_tool_name):
                        pause_kind = "question"

                    if pause_kind:
                        subject = (
                            "Plan proposal" if pause_kind == "plan" else "Question"
                        )
                        detail = (
                            "Waiting for plan approval"
                            if pause_kind == "plan"
                            else "Waiting for user answer"
                        )
                        _emit(
                            logs,
                            on_log,
                            f"[{log_prefix}] {subject} awaiting user response: {func_name}",
                        )
                        _notify(
                            lifecycle.on_tool_step,
                            _tool_step_payload(
                                tool_call_id=tool_step_id,
                                name=func_name,
                                arguments=func_args,
                                status="awaiting",
                                step_idx=step_idx,
                                detail=detail,
                            ),
                        )
                        return McpRunOutcome(
                            output="",
                            logs=logs,
                            engine_label=engine_label,
                            approval_required={
                                "model_snapshot": capture_execution_model(spec),
                                "kind": pause_kind,
                                "chat_messages": chat_messages,
                                "tool_call_id": tc_id,
                                "func_name": func_name,
                                "func_args": func_args,
                                "step_idx": step_idx,
                                "step_id": tool_step_id,
                                "files_changed": list(files_changed),
                                "html_wrapup_nudged": html_wrapup_nudged,
                                "answer_prefix": answer_prefix,
                                "output_limit_recoveries": output_limit_recoveries,
                            },
                            files_changed=files_changed or None,
                        )

                    from src.tool_use_policy import (
                        NETWORK_HARD_BUDGET,
                        is_network_tool,
                        network_budget_exhausted_result,
                    )

                    if (
                        is_network_tool(raw_tool_name) or is_network_tool(func_name)
                    ) and network_calls >= NETWORK_HARD_BUDGET:
                        result_str = network_budget_exhausted_result(used=network_calls)
                        _notify(
                            lifecycle.on_tool_step,
                            _tool_step_payload(
                                tool_call_id=tool_step_id,
                                name=func_name,
                                arguments=func_args,
                                status="failed",
                                step_idx=step_idx,
                                detail=result_str,
                            ),
                        )
                        _emit(
                            logs,
                            on_log,
                            f"[{log_prefix}] Network budget hard-cap "
                            f"({network_calls}/{NETWORK_HARD_BUDGET}): "
                            f"blocked {func_name}",
                        )
                        chat_messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": tc_id,
                                "content": result_str,
                            }
                        )
                        continue

                    from src.permission_rules import resolve_tool_gate

                    gate_override = resolve_tool_gate(
                        tool_name=raw_tool_name,
                        func_args=func_args,
                        permission_mode=permission_mode,
                    )
                    tool_key = raw_tool_name.lower().replace("-", "_")
                    is_write_exec = any(
                        token in tool_key for token in _PLAN_MODE_BLOCKED_TOKENS
                    )
                    # Ask/Plan are read-only product modes. An explicit force-ask
                    # rule remains an intentional per-tool escape hatch, matching
                    # Clutch v1.3.0; generic allow rules cannot silently mutate.
                    if (
                        permission_mode in _READ_ONLY_PERMISSION_MODES
                        and is_write_exec
                        and gate_override != "ask"
                    ):
                        mode_label = "Plan" if permission_mode == "plan" else "Ask"
                        result_str = (
                            f"[{mode_label} Mode] This operation is blocked. "
                            "You are in read-only conversation mode. Describe "
                            "what you WOULD do without executing it. The user can "
                            "switch to Agent or Full to allow changes."
                        )
                        rejected_calls.append(result_str)
                        _emit(
                            logs,
                            on_log,
                            f"[{log_prefix}] {mode_label} mode blocked {func_name}",
                        )
                        chat_messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": tc_id,
                                "content": result_str,
                            }
                        )
                        _notify(
                            lifecycle.on_tool_step,
                            _tool_step_payload(
                                tool_call_id=tool_step_id,
                                name=func_name,
                                arguments=func_args,
                                status="failed",
                                step_idx=step_idx,
                                detail=f"Blocked by {mode_label.lower()} mode",
                            ),
                        )
                        continue

                    risky = is_risky_mcp_tool(raw_tool_name)
                    needs_approval = gate_override == "ask" or (
                        permission_mode != "full"
                        and pause_on_risky
                        and risky
                        and gate_override not in {"allow", "deny"}
                    )
                    auto_edit_file = permission_mode == "auto_edit" and any(
                        approved in tool_key for approved in _AUTO_EDIT_APPROVED_TOOLS
                    )
                    if needs_approval and not (
                        auto_edit_file and gate_override != "ask"
                    ):
                        approval_key = mcp_approval_key(func_name, func_args)
                        if approval_key in session_approved:
                            _emit(
                                logs,
                                on_log,
                                f"[{log_prefix}] Auto-approved duplicate risky tool: {func_name}",
                            )
                        else:
                            _emit(
                                logs,
                                on_log,
                                f"[{log_prefix}] Approval required for risky tool: {func_name}",
                            )
                            _notify(
                                lifecycle.on_tool_step,
                                _tool_step_payload(
                                    tool_call_id=tool_step_id,
                                    name=func_name,
                                    arguments=func_args,
                                    status="awaiting",
                                    step_idx=step_idx,
                                    detail="Waiting for user approval",
                                ),
                            )
                            return McpRunOutcome(
                                output="",
                                logs=logs,
                                engine_label=engine_label,
                                approval_required={
                                    "model_snapshot": capture_execution_model(spec),
                                    "chat_messages": chat_messages,
                                    "tool_call_id": tc_id,
                                    "func_name": func_name,
                                    "func_args": func_args,
                                    "step_idx": step_idx,
                                    "step_id": tool_step_id,
                                    "files_changed": list(files_changed),
                                    "html_wrapup_nudged": html_wrapup_nudged,
                                    "answer_prefix": answer_prefix,
                                    "output_limit_recoveries": output_limit_recoveries,
                                },
                                files_changed=files_changed or None,
                            )
                    elif auto_edit_file and risky:
                        _emit(
                            logs,
                            on_log,
                            f"[{log_prefix}] Auto-edit mode approved {func_name}",
                        )

                    files_before = list(files_changed)
                    execution_timing = {}
                    skill_read = {}
                    mcp_result = {}
                    delegate_token = bind_delegate_context_if_needed(
                        raw_tool_name,
                        func_args,
                        tool_step_id,
                    )
                    try:
                        check_active()
                        result_str = _execute_tool_call(
                            func_name=func_name,
                            func_args=func_args,
                            tool_routes=tool_routes,
                            clients=clients,
                            builtin_servers=builtin_servers,
                            log_prefix=log_prefix,
                            logs=logs,
                            on_log=on_log,
                            step_idx=step_idx,
                            permission_mode=permission_mode,
                            files_changed=files_changed,
                            workspace_path=workspace_path,
                            check_cancelled=check_active,
                            execution_timing=execution_timing,
                            skill_read=skill_read,
                            mcp_result=mcp_result,
                            classic_tool_step_id=tool_step_id,
                            skill_invocations=get_skill_invocations() if get_skill_invocations else (),
                        )
                    finally:
                        release_delegate_context_if_bound(delegate_token)
                    check_active()
                    if is_network_tool(raw_tool_name) or is_network_tool(func_name):
                        network_calls += 1
                    from src.run_control import (
                        MANAGEMENT_ONLY_TOOLS,
                        fuse_message,
                        is_tool_failure_result,
                        runtime_resource_failure_detail,
                    )

                    failed = is_tool_failure_result(
                        result_str, builtin_tool_name=raw_tool_name if route and route[0] in builtin_servers else None,
                    )
                    read_reminder.observe(
                        raw_tool_name, func_args, result_str,
                        builtin=bool(route and route[0] in builtin_servers),
                    )
                    if failed and not execution_timing:
                        # Permission/PreTool refusal is not an execution attempt.
                        # Keep it bounded without treating a single batch as
                        # three consecutive attempts to recover the executor.
                        rejected_calls.append(result_str)
                    elif failed:
                        consecutive_failures += 1
                    elif not (
                        route and route[0] in builtin_servers
                        and raw_tool_name in MANAGEMENT_ONLY_TOOLS
                    ):
                        consecutive_failures = 0
                    _notify(
                        lifecycle.on_tool_step,
                        _tool_step_payload(
                            tool_call_id=tool_step_id,
                            name=func_name,
                            arguments=func_args,
                            status="failed" if failed else "completed",
                            step_idx=step_idx,
                            detail=result_str,
                            execution_timing=execution_timing,
                            skill_read=skill_read,
                            mcp_result=mcp_result,
                        ),
                    )
                    if files_changed != files_before:
                        _notify(lifecycle.on_files_changed, list(files_changed))
                    if not failed:
                        if raw_tool_name == "todo_write":
                            from src.builtin_tools import normalize_todo_items

                            latest_todos = normalize_todo_items(
                                func_args,
                                existing=latest_todos,
                                merge=bool(func_args.get("merge")),
                            )
                        _emit_semantic_tool_callback(
                            lifecycle,
                            tool_name=raw_tool_name,
                            arguments=func_args,
                            result=result_str,
                            existing_todos=latest_todos,
                        )
                    chat_messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": tc_id,
                            "content": result_str,
                        }
                    )
                    resource_failure = (
                        runtime_resource_failure_detail(raw_tool_name, result_str)
                        if failed and route and route[0] in builtin_servers else None
                    )
                    if resource_failure:
                        from src.run_control import resource_failure_message

                        stop_reason = "runtime_resource_missing"
                        output = (resource_failure if raw_tool_name == "delegate_subtask"
                                  else resource_failure_message(resource_failure))
                        _emit(logs, on_log, f"[{log_prefix}] Run stopped: {stop_reason}")
                        break
                    if consecutive_failures >= failure_limit:
                        fuse_triggered = True
                        output = fuse_message(
                            failures=consecutive_failures,
                            max_failures=failure_limit,
                            last_error=result_str,
                        )
                        _emit(
                            logs,
                            on_log,
                            f"[{log_prefix}] Loop fuse triggered after "
                            f"{consecutive_failures} failures",
                        )
                        break
                if fuse_triggered or stop_reason:
                    break
                rejected_batches = rejected_batches + 1 if rejected_calls else 0
                if rejected_batches >= failure_limit:
                    from src.run_control import rejected_calls_message

                    fuse_triggered = True
                    output = rejected_calls_message(rejected_batches, rejected_calls[-1])
                    break
                # Provider tool results must stay adjacent to their assistant
                # batch, including after approval resume. Reminders come after.
                if reminder := read_reminder.take_reminder():
                    chat_messages.append({"role": "user", "content": reminder})
                    _emit(logs, on_log, f"[{log_prefix}] Unchanged read observation (not a failure)")
                maybe_nudge_html_wrapup(chat_messages)
                from src.tool_use_policy import (
                    NETWORK_SOFT_BUDGET,
                    network_budget_stop_nudge,
                )

                if network_calls >= NETWORK_SOFT_BUDGET and not network_stop_nudged:
                    network_stop_nudged = True
                    chat_messages.append(
                        {
                            "role": "user",
                            "content": network_budget_stop_nudge(used=network_calls),
                        }
                    )
                    _emit(
                        logs,
                        on_log,
                        f"[{log_prefix}] Network budget soft-cap "
                        f"({network_calls}/{NETWORK_SOFT_BUDGET}): "
                        "stop-search nudge",
                    )
            else:
                from src.llm.router import extract_content

                output = extract_content(response)
                if answer_prefix:
                    from src.reasoning_filter import strip_reasoning_content

                    # Preserve the provider's seam without bypassing the
                    # Router's visible-body filter, including JSON fallback.
                    suffix = "".join(response_text_parts) if response_text_parts else (
                        response if isinstance(response, str) else output
                    )
                    output = strip_reasoning_content(suffix)
                # JSON fallback can return a body without deltas. Continuation
                # and bounded failure must preserve it independently of the
                # final result or terminal diagnostic.
                if not has_streamed_text and output:
                    _notify(lifecycle.on_assistant_delta, output)
                # Input may arrive while the last model request is returning.
                # Receive it at this safe boundary instead of silently ending
                # the turn. The existing iteration budget still applies.
                if poll_injected and step_idx + 1 < max_steps:
                    pending = poll_injected()
                    if pending:
                        if output:
                            # Keep this completed response before receiving a
                            # supplement can stop or fail the current turn.
                            # JSON fallback has no deltas; a streamed response
                            # (or a length continuation) is already projected.
                            retain_answer_before_steer(output)
                        if consume_injected(pending):
                            if output:
                                # Compatibility outcome only. The Runner keeps
                                # each sealed response before the consumed User.
                                answer_prefix += output
                                if not output.endswith("\n\n"):
                                    answer_prefix += "\n\n"
                            continue
                        if output:
                            chat_messages.pop()
                # Kimi 2.1.1 human/agent/turn.ts: actual tool_calls lead to
                # acting; a valid textual response ends the model turn. It is
                # not a goal-completion verdict. Never synthesize a user demand
                # or force a second model request from natural-language keywords.
                if not output.strip():
                    raise RuntimeError("empty_response: 模型没有返回可显示的正文，本回合未完成。")
                _notify(lifecycle.on_assistant_seal, "answer")
                _emit(logs, on_log, f"[{log_prefix}] Turn ended via {spec.name}")
                break
        else:
            # 撞工具轮上限：不丢弃已有成果，用累积对话做一次无工具收尾总结
            # （对齐云宝「给部分结果」体验，取代旧的硬报错销毁全部中间产出）。
            if on_steer_closed:
                on_steer_closed()
            stop_reason = "iteration_limit"
            stop_message = "已达到工具调用轮次上限，任务尚未完成；已返回的阶段性结果仍保留。"
            _emit(
                logs,
                on_log,
                f"[{log_prefix}] Max iterations ({max_steps}) reached — summarizing partial results",
            )
            chat_messages.append(
                {
                    "role": "user",
                    "content": (
                        "已达到工具调用轮次上限。请**不要再调用任何工具**，直接基于上面已经获取到的信息，"
                        "给出简短的阶段性结论：已取得的结果与证据、尚未完成或未验证的事项、下一步。"
                        "不要重新分析整段过程，不要将阶段性结果称为任务完成。"
                    ),
                }
            )
            summary_streamed = False
            try:
                from src.llm.router import extract_content
                from src.llm.model_request_policy import resolve_model_capabilities

                summary_kwargs: dict[str, Any] = {
                    "tools": None,
                    "model_id": model_id,
                }
                if model_interrupt is not None:
                    summary_kwargs["model_interrupt"] = model_interrupt
                # 收尾只整理已有证据，不让强思考耗尽同一输出预算；不改用户模型配置。
                if (
                    getattr(spec, "reasoning_effort", "") in {"high", "xhigh", "max"}
                    and "low" in resolve_model_capabilities(
                        spec, api_key=router.get_api_key(spec.provider_id) or "",
                    ).reasoning.efforts_supported
                ):
                    summary_kwargs["reasoning_effort"] = "low"
                def project_summary(delta: str) -> None:
                    nonlocal summary_streamed
                    summary_streamed = summary_streamed or bool(delta)
                    _notify(lifecycle.on_assistant_delta, delta)

                if lifecycle.on_assistant_delta is not None:
                    summary_kwargs["on_text_delta"] = project_summary
                reasoning_delta = reasoning_delta_projection()
                if reasoning_delta is not None:
                    summary_kwargs["on_reasoning_delta"] = reasoning_delta
                _notify(lifecycle.on_delivery_phase, "model")
                summary = router.chat(_request_tool_messages(chat_messages, None, unavailable_servers), **summary_kwargs)
                check_active()
                output = extract_content(summary)
                if not output:
                    raise RuntimeError("empty_response: 收尾总结没有返回正文")
                if not summary_streamed:
                    _notify(lifecycle.on_assistant_delta, output)
                _notify(lifecycle.on_assistant_seal, "summary")
            except Exception as exc:
                check_active()
                if isinstance(exc, LLMResponseError) and exc.partial_text and not summary_streamed:
                    _notify(lifecycle.on_assistant_delta, exc.partial_text)
                stop_reason = "summary_failed"
                output = (
                    f"已达到 {max_steps} 轮执行上限，收尾总结失败：{exc}。"
                    "已返回的工具结果仍保留；本回合未完成，可点「继续」或发送新消息。"
                )
                stop_message = output
            _emit(
                logs,
                on_log,
                f"[{log_prefix}] Run stopped: {stop_reason} after {max_steps} iterations",
            )
    finally:
        if user_turn_token is not None:
            release_user_turn_text(user_turn_token)
        for server_id, client in clients.items():
            name = str(
                next(
                    (
                        s.get("name", server_id)
                        for s in servers
                        if str(s.get("id")) == server_id
                    ),
                    server_id,
                )
            )
            client.close()
            _emit(logs, on_log, f"[{log_prefix}] Stopped MCP server: {name}")

    from src.media_deliverable import finalize_media_deliverables
    from src.run_control import build_run_stats

    files_before_media = list(files_changed)
    check_active()
    if fuse_triggered:
        stop_reason = "tool_failure_fuse"
    if stop_reason and stop_message is None:
        stop_message = output
    if answer_prefix and stop_reason not in {"tool_failure_fuse", "runtime_resource_missing"}:
        # Compatibility aggregate; canonical consumers use ordered event blocks.
        output = answer_prefix + ("\n\n" if stop_reason else "") + output
    if stop_reason is None:
        output = finalize_media_deliverables(
            output=output,
            user_text=user_turn_text,
            chat_messages=chat_messages,
            files_changed=files_changed,
            logs=logs,
            log_prefix=log_prefix,
            on_log=on_log,
            check_cancelled=check_active,
            on_append=append_media_result,
        )
    if files_changed != files_before_media:
        _notify(lifecycle.on_files_changed, list(files_changed))

    run_stats = build_run_stats(
        tool_steps=tool_steps_used,
        max_steps=max_steps,
        fuse_triggered=fuse_triggered,
        consecutive_failures=consecutive_failures,
        stop_reason=stop_reason,
    )
    _notify(lifecycle.on_run_stats, {**run_stats, **({"stop_message": stop_message} if stop_message else {})})
    return McpRunOutcome(
        output=output,
        logs=logs,
        engine_label=engine_label,
        approval_required=None,
        files_changed=files_changed or None,
        context_tokens=take_context_tokens(),
        run_stats=run_stats,
        stop_message=stop_message,
    )
