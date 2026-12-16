"""Clutch orchestration sidecar — M0 skeleton with ClutchState projection."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import sqlite3
import subprocess
import threading
import uuid
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, model_validator
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.requests import Request
from starlette.responses import JSONResponse

from src.build_info import BUILD_INFO
from src.workflow_runtime import WorkflowBusyError, WorkflowRecoveryError
from src.compiler import WorkflowSession, begin_workflow, resume_workflow
from src.chat_events import chat_message as _chat_message
from src.chat_events import chat_time as _chat_time
from src.chat_message_blocks import attach_semantic_message_blocks
from src.chat_history import history_for_llm as _history_for_llm
from src.chat_ws_events import is_terminal_status as _is_terminal_status
from src.chat_ws_events import notify_run_state as _notify_run_state
from src.chat_ws_events import send_error_event as _send_error_event
from src.chat_ws_events import send_file_changed as _send_file_changed
from src.chat_ws_events import send_human_required as _send_human_required
from src.chat_ws_events import (
    send_hybrid_execution_event as _send_hybrid_execution_event,
)
from src.chat_ws_events import send_log_event as _send_log_event
from src.chat_ws_events import send_message_event as _send_message_event
from src.chat_ws_events import send_pty_output as _send_pty_output
from src.chat_ws_events import send_pty_session_status as _send_pty_session_status
from src.chat_ws_events import send_run_completed as _send_run_completed
from src.chat_ws_events import send_state_patch as _send_state_patch
from src.chat_ws_events import send_validation_result as _send_validation_result
from src.chat_ws_events import serialize_clutch_state as _serialize_clutch_state
from src.http_errors import workspace_http_error as _workspace_http_error
from src.preferences_storage import tr
from src.release_hardening import api_docs_enabled, debug_api_enabled
from src.run_history import (
    append_run_record,
    is_note_companion_record,
    list_runs,
    update_run_record,
    upsert_session,
)
from src.session_titles import clean_title_fragment as _clean_title_fragment
from src.sidecar_auth import (
    auth_required,
    public_http_paths,
    validate_bearer,
    validate_token,
)
from src.state import ClutchState, initial_state
from src.session_guard import (
    raise_if_session_frozen as _raise_if_session_frozen,
    session_is_frozen as _session_is_frozen,
)
from src.run_state_runtime import (
    checkpoint_run_state as _runtime_checkpoint_run_state,
    commit_run_state as _runtime_commit_run_state,
    get_or_create_run as _runtime_get_or_create_run,
    merge_run_patch as _runtime_merge_run_patch,
    run_states as _run_states,
)
from src.terminal_logs import TAG_HUMAN, TAG_WORKFLOW, stamp_log_line, tagged
from src.workflow_storage import resolve_workflow
from src.workflow_validator import (
    WorkflowValidationError,
    load_and_validate_workflow,
    validate_workflow,
)
from src.workspace import WorkspaceError, WorkspaceRegistryError
from src.ws_transport import is_ws_transport_error as _is_ws_transport_error
from src.ws_transport import try_ws_notify as _try_ws_notify

logger = logging.getLogger(__name__)
_terminal_dispatch_tasks: set[asyncio.Task[dict[str, Any]]] = set()


@asynccontextmanager
async def _lifespan(app: FastAPI):
    from src.task_notes_service import resume_note_updates, shutdown_note_updates

    resume_note_updates()
    from src.plain_chat_pool_queue import (
        set_event_loop,
        set_refresh_handler,
        set_resume_handler,
    )
    from src.shell_session import get_shell_session_manager

    loop = asyncio.get_running_loop()
    set_event_loop(loop)
    from src.bg_jobs import bind_job_owner, shutdown_job_owner

    bind_job_owner(_apply_bg_jobs_update)
    set_resume_handler(_resume_pool_queued_turn)
    set_refresh_handler(_refresh_pool_queued_run_states)

    from src.interactive_pty_runtime import interactive_pty_manager
    from src.plain_chat_pool_queue import get_plain_chat_ws

    async def _forward_interactive_pty_output(session_key: str, chunk: str) -> None:
        from src.terminal_orchestra import parse_pty_session_key

        parent_run_id, lane_id = parse_pty_session_key(session_key)
        websocket = get_plain_chat_ws(parent_run_id)
        if websocket is not None:
            await _send_pty_output(websocket, parent_run_id, chunk, lane_id=lane_id)

    interactive_pty_manager.set_event_loop(loop)
    interactive_pty_manager.set_output_handler(_forward_interactive_pty_output)

    async def _sweep_shell_sessions() -> None:
        manager = get_shell_session_manager()
        while True:
            await asyncio.sleep(60)
            try:
                terminated = await asyncio.to_thread(manager.sweep_idle)
                for run_id in terminated:
                    logger.info("shell_session idle sweep terminated run_id=%s", run_id)
                from src.session_snapshot import prune_stale_snapshots

                pruned = await asyncio.to_thread(prune_stale_snapshots)
                for run_id in pruned:
                    logger.info("shell_snapshot pruned run_id=%s", run_id)
            except Exception:
                logger.exception("shell_session sweep failed")

    task = asyncio.create_task(_sweep_shell_sessions())

    async def _scheduled_tasks_loop() -> None:
        from src.scheduled_tasks import tick_scheduled_tasks

        while True:
            await asyncio.sleep(15)
            try:
                await asyncio.to_thread(tick_scheduled_tasks)
            except Exception:
                logger.exception("scheduled task tick failed")

    scheduled_task = asyncio.create_task(_scheduled_tasks_loop())

    # #73：启动异步刷新 models.dev 上下文窗口目录（落盘缓存；离线静默用旧缓存/兜底表）。
    # 铁律：碰用户目录/网络的 I/O 必 to_thread，不卡 event loop。
    async def _refresh_models_dev_catalog() -> None:
        try:
            from src.llm.context_usage import refresh_models_dev

            await asyncio.to_thread(refresh_models_dev)
        except Exception:
            logger.debug("models.dev catalog refresh failed", exc_info=True)

    asyncio.create_task(_refresh_models_dev_catalog())

    async def _prefetch_cc_switch_bundle() -> None:
        try:
            from src.cli_agent_config import (
                prefetch_cc_switch_cli_bundle,
                resolve_cc_switch_cli_path,
            )

            if resolve_cc_switch_cli_path():
                return
            await asyncio.to_thread(prefetch_cc_switch_cli_bundle)
        except Exception:
            logger.debug("cc-switch bundle prefetch skipped", exc_info=True)

    asyncio.create_task(_prefetch_cc_switch_bundle())
    try:
        yield
    finally:
        try:
            await shutdown_job_owner(_apply_bg_jobs_update)
        finally:
            interactive_pty_manager.set_output_handler(None)
            try:
                await shutdown_note_updates()
            finally:
                from src.pragma_task_host import shutdown_task_hosts

                try:
                    await shutdown_task_hosts()
                finally:
                    scheduled_task.cancel()
                    task.cancel()
                    for background_task in (scheduled_task, task):
                        try:
                            await background_task
                        except asyncio.CancelledError:
                            pass


_docs_disabled = not api_docs_enabled()
app = FastAPI(
    title="Yunbao Workstation Orchestrator",
    version="1.0.0",
    lifespan=_lifespan,
    **(
        {"docs_url": None, "redoc_url": None, "openapi_url": None}
        if _docs_disabled
        else {}
    ),
)


@app.exception_handler(WorkflowRecoveryError)
async def workflow_recovery_error_handler(
    _request: Request, exc: WorkflowRecoveryError,
) -> JSONResponse:
    return JSONResponse(
        status_code=409,
        content={"detail": {"code": exc.code, "message": str(exc)}},
    )


from src.mcp_pending import ApprovalStorageError
from src.run_state_store import RunStateReadError
from src.scheduled_tasks import ScheduledStorageError


@app.exception_handler(WorkspaceRegistryError)
async def workspace_registry_error_handler(_request: Request, exc: WorkspaceRegistryError) -> JSONResponse:
    return JSONResponse(status_code=503, content={"detail": str(exc)})


@app.exception_handler(ScheduledStorageError)
async def scheduled_storage_error_handler(_request: Request, exc: ScheduledStorageError) -> JSONResponse:
    return JSONResponse(status_code=409, content={"detail": str(exc)})


@app.exception_handler(ApprovalStorageError)
@app.exception_handler(RunStateReadError)
async def run_storage_error_handler(
    _request: Request, exc: RunStateReadError | ApprovalStorageError,
) -> JSONResponse:
    return JSONResponse(
        status_code=409,
        content={"detail": {"code": exc.code, "message": str(exc)}},
    )


from src.routes.mcp_resources import router as mcp_resources_router
from src.routes.chat_files import router as chat_files_router
from src.routes.chat_commands import router as chat_commands_router
from src.routes.preferences import router as preferences_router
from src.routes.agent_manager import router as agent_manager_router
from src.routes.mcp_hub import router as mcp_hub_router
from src.routes.skills import router as skills_router
from src.routes.tools import router as tools_router
from src.routes.pty import router as pty_router
from src.routes.workspace_attachments import router as workspace_attachments_router
from src.routes.worktree import router as worktree_router
from src.routes.agent_run import router as agent_run_router
from src.routes.scheduled_tasks import router as scheduled_tasks_router
from src.routes.models import (
    CliActivateModelRequest,
    CliActivateProviderRequest,
    CustomChatModelRequest,
    CustomGatewayProbeRequest,
    CustomImageModelRequest,
    CustomModelUpdateRequest,
    CustomVideoModelRequest,
    ModelTestRequest,
    ModelsConfigRequest,
    OpenCodeZenListRequest,
    router as models_router,
)
from src.routes.workspace import (
    RepositoryGroupRequest,
    RepositoryGroupUpdateRequest,
    WorkspaceRequest,
    router as workspace_router,
)
from src.routes.collaboration import (
    AnnotationCreateRequest,
    AnnotationRetentionRequest,
    AnnotationStatusRequest,
    AnnotationUpdateRequest,
    ChatInjectRequest,
    ChatQueueCancelRequest,
    router as collaboration_router,
    yunbao_chat_inject,
    yunbao_chat_queue_cancel,
    yunbao_create_annotation,
    yunbao_delete_annotation,
    yunbao_get_annotation_settings,
    yunbao_list_annotations,
    yunbao_update_annotation,
    yunbao_update_annotation_settings,
    yunbao_update_annotation_status,
)
from src.routes.notes import (
    NoteApplyRequest,
    router as notes_router,
    yunbao_notes_apply_endpoint,
)
from src.routes.artifacts import router as artifacts_router
from src.routes.session_fork import router as session_fork_router
from src.routes.task_notes import router as task_notes_router
from src.routes.runtime_sources import router as runtime_sources_router
from src.routes.expert_teams import router as expert_teams_router
from src.task_notes import (
    TaskNoteClearConfirmation,
    TaskNoteError,
    normalize_task_note_materials,
)

app.include_router(mcp_resources_router)
app.include_router(chat_files_router)
app.include_router(chat_commands_router)
app.include_router(preferences_router)
app.include_router(agent_manager_router)
app.include_router(mcp_hub_router)
app.include_router(skills_router)
app.include_router(tools_router)
app.include_router(pty_router)
app.include_router(workspace_attachments_router)
app.include_router(worktree_router)
app.include_router(agent_run_router)
app.include_router(scheduled_tasks_router)
app.include_router(models_router)
app.include_router(workspace_router)
app.include_router(notes_router)
app.include_router(collaboration_router)
app.include_router(artifacts_router)
app.include_router(session_fork_router)
app.include_router(task_notes_router)
app.include_router(runtime_sources_router)
app.include_router(expert_teams_router)

app.add_middleware(
    CORSMiddleware,
    # Sidecar binds 127.0.0.1 only — allow Vite dev + Tauri desktop webview origins.
    allow_origin_regex=r"https?://(localhost|127\.0\.0\.1|tauri\.localhost)(:\d+)?|tauri://localhost",
    allow_methods=["*"],
    allow_headers=["*"],
)


class SidecarAuthMiddleware:
    """OSR-08: require Bearer token when CLUTCH_SIDECAR_TOKEN is set."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # Authentication only inspects headers. Pass the original ASGI stream
        # through instead of BaseHTTPMiddleware's per-chunk memory channel,
        # which can starve a healthy consumer of a buffered member replay.
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        if request.method == "OPTIONS":
            await self.app(scope, receive, send)
            return
        path = request.url.path
        if path in public_http_paths():
            await self.app(scope, receive, send)
            return
        if not auth_required():
            await self.app(scope, receive, send)
            return
        if not validate_bearer(request.headers.get("authorization")):
            # <video>/<img>/<iframe> cannot send Authorization; allow session token query (same as WebSocket).
            if request.method == "GET" and path in ("/api/workspace/media", "/api/yunbao/media") and validate_token(
                request.query_params.get("token")
            ):
                await self.app(scope, receive, send)
                return
            response = JSONResponse(
                status_code=401,
                content={
                    "detail": {
                        "message": "Unauthorized sidecar request",
                        "message_zh": "未授权的 Sidecar 请求",
                    }
                },
            )
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)


app.add_middleware(SidecarAuthMiddleware)

_run_sessions: dict[str, WorkflowSession] = {}
_workflow_command_locks: dict[str, threading.Lock] = {}
_human_decision_inflight: set[str] = set()


class StartRunRequest(BaseModel):
    skill_invocations: list[str] | None = None
    workflow_id: str = Field(default="video-production")
    instruction: str = Field(default="")
    client_message_id: str | None = None
    task_note_materials: list[dict[str, Any]] | None = None
    model_id: str | None = None


class ValidateWorkflowRequest(BaseModel):
    workflow_id: str | None = None
    workflow: dict[str, Any] | None = None


class SaveUserWorkflowRequest(BaseModel):
    workflow: dict[str, Any]


class ReassignRequest(BaseModel):
    instructions: str = Field(default="reassign_to_builder")


class HumanDecisionRequest(BaseModel):
    decision: Literal["approve", "approve_once", "approve_session", "reject", "retry"] = "approve"
    instructions: str = Field(default="")
    tool_call_id: str = ""
    step_id: str = ""


class SessionCreateRequest(BaseModel):
    run_id: str
    title: str = Field(default="New session")
    workflow_id: str = Field(default="")
    # open=True：当前打开的对话（工作集成员），后端恒保留不 prune（云宝对齐，新建会话立即可见于侧栏）。
    open: bool = Field(default=False)
    # status 诚实上报：新建空会话=idle（不再谎报 running 让侧栏空会话假转圈）；发消息注册时=running。
    status: str = Field(default="running")
    # 云宝定制（#65 handoff 任务链）：chain_id 链标识（首段=自身 run_id）/segment 段号/
    # handoff_from 交接来源段。旧记录无字段=单段，天然兼容。
    chain_id: str = Field(default="")
    segment: int = Field(default=0)
    handoff_from: str = Field(default="")
    # 云宝定制（#76）：笔记陪写会话持久标记——主真源在 record（非前端 LocalStorage tabs），
    # 侧栏过滤/笔记入口呼吸徽标吃它；关 tab/清存储后不再泄漏进项目会话列表。
    is_notes: bool = Field(default=False)
    conversation_scope: Literal["task", "note_companion"] = Field(default="task")
    note_path: str = Field(default="")
    # H2：交接摘要落 record（右栏「任务交接」区块可回看谱系与各段摘要）
    handoff_summary: str = Field(default="")


def _session_workspace_fields() -> dict[str, str]:
    from src.workspace import get_workspace

    workspace = get_workspace()
    if workspace is None:
        return {}
    return {
        "workspace_id": workspace["id"],
        "workspace_name": workspace["name"],
    }


# #72 自动命名清洗（云宝定制）：附件通道把 `[file: 路径]` 前置进消息文本（ChatFeed attach），
# 此前定名直接取首行 → 标题变成 "[file:/Users/…" 垃圾。对照结论：clutch main 与云宝
# autoTitleIfNeeded 均无清洗（云宝取前 10 字），[file:] 是工作台附件格式 → 自研。


def _touch_session(
    run_id: str,
    *,
    title: str | None = None,
    workflow_id: str | None = None,
    status: str | None = None,
) -> None:
    from src.run_history import list_runs, upsert_session
    from src.session_content import session_has_persistable_content

    state = _get_or_create_run(run_id)
    existing = next(
        (record for record in list_runs() if record.get("run_id") == run_id), None
    )
    if not existing and not session_has_persistable_content(state):
        return
    workspace_id = str((existing or {}).get("workspace_id") or "").strip()
    if not workspace_id:
        workspace_id = str(state.get("workspace_id") or "").strip()

    if workspace_id:
        patch: dict[str, Any] = {"run_id": run_id, "workspace_id": workspace_id}
        existing_name = (existing or {}).get("workspace_name")
        if isinstance(existing_name, str) and existing_name.strip():
            patch["workspace_name"] = existing_name
        else:
            from src.workspace import get_workspace_for_run

            workspace_entry = get_workspace_for_run(run_id)
            candidate_name = str((workspace_entry or {}).get("name") or "").strip()
            if candidate_name:
                patch["workspace_name"] = candidate_name
    else:
        fields = _session_workspace_fields()
        if not fields:
            return
        patch = {**fields, "run_id": run_id}

    if title is not None:
        # #50 对齐云宝 autoTitleIfNeeded：只有标题仍是默认形态才用消息文本定名（首行前 24 字），
        # 已定名的（含 📝 笔记陪写、handoff ·段N）不再被后续消息覆盖——顶部/侧栏标题不乱跳。
        from src.run_history import is_default_session_title

        existing_title = str((existing or {}).get("title") or "").strip()
        if is_default_session_title(existing_title):
            # #72 清洗：剥附件标记/URL 后取首个有意义片段（附件-only 回退文件名）
            fragment = _clean_title_fragment(title)
            patch["title"] = fragment[:24] or existing_title or "New session"
    if workflow_id is not None:
        patch["workflow_id"] = workflow_id
    if status is not None:
        patch["status"] = status
    if existing:
        upsert_session({**existing, **patch})
    else:
        upsert_session(
            {
                **patch,
                "title": patch.get("title", "New session"),
                "workflow_id": patch.get("workflow_id", ""),
                "status": patch.get("status", "idle"),
                "started_at": _iso_timestamp(),
            }
        )


def _recent_user_messages_for_long_term_memory(
    run_id: str, messages: list[dict[str, Any]]
) -> list[str]:
    """Select task-chat evidence without leaking Notes-private content."""
    record = next(
        (row for row in list_runs() if str(row.get("run_id") or "") == run_id),
        None,
    )
    if is_note_companion_record(record):
        return []
    from src.memory_evidence import long_term_memory_evidence

    return long_term_memory_evidence(messages)


def _apply_workflow_step_patch(run_id: str, patch: dict[str, Any]) -> None:
    from src.workflow_projection import merge_workflow_messages

    state = _get_or_create_run(run_id)
    incoming = [message for message in patch.get("new_messages", []) if isinstance(message, dict)]
    previous = {message.get("id"): message for message in state["messages"]}
    new_messages = [message for message in incoming if message != previous.get(message.get("id"))]
    messages = merge_workflow_messages(list(state["messages"]), incoming)
    merged_patch = {key: value for key, value in patch.items() if key != "new_messages"}
    merged_patch["messages"] = messages
    if "hybrid_executions" in patch:
        merged_hybrid = dict(state.get("hybrid_executions") or {})
        incoming = patch.get("hybrid_executions") or {}
        if isinstance(incoming, dict):
            merged_hybrid.update(incoming)
        merged_patch["hybrid_executions"] = merged_hybrid
    state = _commit_run_state(run_id, _merge_patch(state, merged_patch))
    from src.run_log_forwarder import get_forwarder

    forwarder = get_forwarder(run_id)
    forwarder.emit_state_patch(merged_patch, state["status"])
    node_id = str(patch.get("active_node_id", ""))
    for message in new_messages:
        forwarder.emit_message(message, node_id=node_id)
    hybrid_patch = patch.get("hybrid_executions")
    if isinstance(hybrid_patch, dict):
        for message_id, entry in hybrid_patch.items():
            if not isinstance(entry, dict):
                continue
            forwarder.emit_hybrid_execution(
                str(message_id),
                raw_output=entry.get("rawOutput"),  # type: ignore[arg-type]
                output_events=entry.get("outputEvents"),  # type: ignore[arg-type]
            )


def _apply_workflow_refining_pause(
    run_id: str,
    session: WorkflowSession,
    *,
    prepend_log: bool = True,
) -> ClutchState:
    from src.flow_refine import (
        compiler_snapshot_values,
        infer_refining_node_id,
        pause_log_line,
    )
    from src.runtime_config import runtime_mode

    state = _get_or_create_run(run_id)
    compiler_values = compiler_snapshot_values(session)
    refining_node_id = infer_refining_node_id(
        clutch_active_node_id=str(state.get("active_node_id", "")),
        compiler_values=compiler_values,
    )
    messages = list(state.get("messages") or [])
    for message in compiler_values.get("task_messages") or []:
        if not isinstance(message, dict):
            continue
        msg_id = str(message.get("id", ""))
        if msg_id and any(str(item.get("id", "")) == msg_id for item in messages):
            continue
        messages.append(message)
    logs = list(state["terminal_logs"])
    pause_line = pause_log_line()
    if prepend_log and not any(pause_line in line for line in logs[-5:]):
        logs.append(stamp_log_line(pause_line))
    patch: dict[str, Any] = {
        "status": "refining",
        "refining_node_id": refining_node_id,
        "messages": messages,
        "terminal_logs": logs,
    }
    if runtime_mode() == "hybrid":
        patch["shell_session_status"] = "ready"
    state = _merge_patch(state, patch)
    _commit_run_state(run_id, state)
    _touch_session(run_id, status="refining")
    return state


def _prepare_workflow_refine_state(
    run_id: str,
    state: ClutchState,
    *,
    target_agent_id: str | None = None,
    target_node_id: str | None = None,
    prepend_log: bool = True,
) -> ClutchState:
    from src.flow_refine import (
        ensure_workflow_session_for_refine,
        infer_refining_node_id,
        workflow_node_id_for_agent,
    )

    session = ensure_workflow_session_for_refine(run_id, state, sessions=_run_sessions)
    if session is None:
        return state
    if state.get("status") == "refining" and not target_agent_id:
        return state

    if state.get("status") != "refining":
        state = _apply_workflow_refining_pause(run_id, session, prepend_log=prepend_log)

    refining_node_id = str(state.get("refining_node_id") or "").strip()
    if target_node_id:
        state = _merge_patch(state, {"refining_node_id": target_node_id})
        _commit_run_state(run_id, state)
    elif target_agent_id:
        node_from_agent = workflow_node_id_for_agent(session.workflow, target_agent_id)
        if node_from_agent:
            refining_node_id = node_from_agent
            patch = {"refining_node_id": refining_node_id}
            state = _merge_patch(state, patch)
            _commit_run_state(run_id, state)
    elif not refining_node_id:
        compiler_values = session.compiled.get_state(session.config).values or {}
        refining_node_id = infer_refining_node_id(
            clutch_active_node_id=str(state.get("active_node_id") or ""),
            compiler_values=dict(compiler_values),
        )
        if refining_node_id:
            state = _merge_patch(state, {"refining_node_id": refining_node_id})
            _commit_run_state(run_id, state)
    return state


def _run_workflow(
    run_id: str,
    workflow_id: str,
    instruction: str,
    client_message_id: str | None = None,
    task_note_materials: list[dict[str, Any]] | None = None,
    model_id: str | None = None,
    skill_invocations: list[str] | None = None,
) -> ClutchState:
    materials = normalize_task_note_materials(task_note_materials)
    if materials and not instruction.strip():
        raise TaskNoteError("INVALID_INPUT", "请说明本次工作流用途；不能仅凭参考材料启动")
    # Start and human resume mutate the same workflow. Reuse that command
    # serialization and the original User ID instead of a second receipt store.
    lock = _workflow_command_locks.setdefault(run_id, threading.Lock())
    if not lock.acquire(blocking=False):
        from src.workflow_runtime import WorkflowBusyError
        raise WorkflowBusyError("工作流仍在执行或收尾，请先暂停并等待停止，再启动新的流程。")
    try:
        state = _get_or_create_run(run_id)
        if client_message_id:
            previous = next(
                (message for message in state["messages"]
                 if message["id"] == client_message_id.strip()),
                None,
            )
            if previous is not None:
                if (
                    previous.get("agent") != "User"
                    or previous.get("text") != instruction.strip()
                    or state.get("workflow_id") != workflow_id
                    or ((previous.get("metadata") or {}).get("workflow") or {}).get("skillInvocations", previous.get("skill_invocations", [])) != (skill_invocations or [])
                    or normalize_task_note_materials(
                        previous.get("task_note_materials")
                    ) != materials
                ):
                    raise TaskNoteError(
                        "INVALID_INPUT", "同一消息 ID 的工作流输入已变化，请核对后重新发送", 409
                    )
                return state
        return _run_workflow_locked(
            run_id, workflow_id, instruction, client_message_id, materials, model_id, skill_invocations
        )
    finally:
        lock.release()


def _run_workflow_locked(
    run_id: str,
    workflow_id: str,
    instruction: str,
    client_message_id: str | None,
    materials: list[dict[str, Any]],
    model_id: str | None = None,
    skill_invocations: list[str] | None = None,
) -> ClutchState:
    from src.compiler import (
        WorkflowSession,
        compile_workflow,
        initial_compiler_state,
        is_awaiting_human_gate,
        workflow_run_config,
    )
    from src.workflow_cancel import (
        WorkflowCancelled,
        WorkflowStepFailed,
        clear_workflow_cancel,
        is_workflow_cancelled,
    )

    from src.agent_skills import SkillInvocationError, resolve_user_skill_invocations
    try:
        accepted_skills = resolve_user_skill_invocations(skill_invocations)
    except SkillInvocationError as exc:
        raise TaskNoteError("INVALID_INPUT", str(exc)) from exc
    if accepted_skills and not instruction.strip():
        raise TaskNoteError("INVALID_INPUT", "请说明本次技能的工作流用途。")

    # Compilation may still reject a stored, schema-valid graph. It must not
    # publish a started User fact that a same-ID retry would treat as accepted.
    workflow, _source = resolve_workflow(workflow_id)
    compiled = compile_workflow(workflow)
    from src.attachment_context import AttachmentContextError, prepare_attachment_context
    from src.models_config import get_router
    from src.preferences_storage import load_permission_mode
    from src.workspace import resolve_run_execution_workspace

    state = _get_or_create_run(run_id)
    if state.get("status") in {"running", "awaiting_human"}:
        from src.workflow_runtime import WorkflowBusyError
        raise WorkflowBusyError("当前任务尚未停止，不能启动另一个工作流。")
    try:
        execution_root = resolve_run_execution_workspace(run_id, state)
        prepared = prepare_attachment_context(instruction.strip(), cwd=execution_root)
    except (RuntimeError, AttachmentContextError) as exc:
        raise TaskNoteError("INVALID_INPUT", str(exc)) from exc
    router = get_router()
    if model_id and model_id not in router._models:
        raise TaskNoteError("INVALID_INPUT", f"当前会话选择的模型不可用：{model_id}")
    from src.llm.router import capture_execution_model

    selected_model_id = model_id or router.active_model_id
    execution_context = {
        "model_id": selected_model_id,
        "model_snapshot": capture_execution_model(router._models[selected_model_id]),
        "workspace_path": execution_root,
        **({"skill_invocations": list(accepted_skills)} if accepted_skills else {}),
        "permission_mode": load_permission_mode(),
    }

    clear_workflow_cancel(run_id)
    _setup_run_log_forwarder(run_id)
    from src.run_log_forwarder import get_forwarder
    from src.workflow_runtime import (
        clear_workflow_step_callback,
        register_workflow_step_callback,
    )

    register_workflow_step_callback(
        run_id, lambda patch: _apply_workflow_step_patch(run_id, patch)
    )

    state = _get_or_create_run(run_id)
    trimmed = instruction.strip()
    start_patch: dict[str, Any] = {
        "workflow_id": workflow["id"],
        "status": "running",
        "current_instruction": trimmed,
        "workflow_start_message_id": "",
        "approval_required": None,
    }
    if trimmed:
        user_message = _chat_message(
            "User",
            trimmed,
            msg_id=(client_message_id or "").strip() or f"user_{uuid.uuid4().hex[:8]}",
        )
        if materials:
            user_message["task_note_materials"] = materials
        if accepted_skills:
            user_message["skill_invocations"] = list(accepted_skills)
        user_message["metadata"] = {"workflow": {"executionContext": execution_context,
            **({"skillInvocations": list(skill_invocations)} if skill_invocations else {})}}
        start_patch.update({
            "workflow_start_message_id": user_message["id"],
            "messages": list(state["messages"]) + [user_message],
        })
    state = _commit_run_state(run_id, _merge_patch(state, start_patch))
    if trimmed:
        _yunbao_chat_hooks().link_accepted_materials(run_id, user_message)
    get_forwarder(run_id).emit_state_patch(start_patch, "running")
    get_forwarder(run_id).emit(
        tagged(
            TAG_WORKFLOW, f"Starting workflow: {workflow['name']} ({workflow['id']})"
        ),
        node_id="start",
    )
    cancelled = False
    session: WorkflowSession | None = None
    graph_result = None
    config = workflow_run_config(run_id)
    session = WorkflowSession(compiled=compiled, config=config, workflow=workflow)
    _run_sessions[run_id] = session
    graph_state = initial_compiler_state(
        run_id, instruction=trimmed, task_note_materials=materials,
        workflow_start_message_id=state["workflow_start_message_id"],
    )
    graph_state["execution_context"] = execution_context
    if prepared.paths:
        graph_state["input_context"] = prepared.prompt_with_context.removesuffix(
            "\n\n" + prepared.visible_prompt
        )
    if instruction.strip() and not graph_state.get("current_instruction"):
        graph_state = {**graph_state, "current_instruction": instruction.strip()}
    try:
        try:
            graph_result = compiled.invoke(graph_state, config)
            if is_awaiting_human_gate(compiled, config, workflow) and not graph_result.get("approval_required"):
                gate_id = next(iter(compiled.get_state(config).next))
                graph_result = {
                    **graph_result,
                    "active_node_id": gate_id,
                    "active_agent": "Supervisor",
                    "status": "awaiting_human",
                }
        except WorkflowCancelled:
            return _apply_workflow_refining_pause(run_id, session)
        except WorkflowStepFailed as exc:
            state = _get_or_create_run(run_id)
            logs = list(state["terminal_logs"])
            logs.append(
                stamp_log_line(
                    tagged(
                        TAG_WORKFLOW,
                        tr(
                            f"Workflow stopped at {exc.agent}: downstream steps skipped.",
                            f"工作流在 {exc.agent} 处停止：后续步骤已跳过。",
                        ),
                    )
                )
            )
            state = _merge_patch(
                state,
                {
                    "status": "failed",
                    "terminal_logs": logs,
                    "active_node_id": exc.node_id,
                    "active_agent": exc.agent,
                },
            )
            _commit_run_state(run_id, state)
            _touch_session(run_id, status="failed")
            get_forwarder(run_id).emit_state_patch({"status": "failed", "active_node_id": exc.node_id,
                                                  "active_agent": exc.agent}, "failed")
            return state
        finally:
            clear_workflow_step_callback(run_id)
        cancelled = is_workflow_cancelled(run_id)
    finally:
        clear_workflow_cancel(run_id)

    if cancelled:
        state = _get_or_create_run(run_id)
        if state.get("status") != "refining" and session is not None:
            return _apply_workflow_refining_pause(run_id, session)
        _touch_session(run_id, status=str(state.get("status", "refining")))
        return state

    assert session is not None and graph_result is not None
    graph_result["human_checkpoint_id"] = _workflow_human_checkpoint_id(run_id) if graph_result["status"] == "awaiting_human" else ""
    _emit_workflow_graph_tail(run_id, graph_result)
    from src.workflow_projection import project_graph_to_clutch

    state = _get_or_create_run(run_id)
    patch = project_graph_to_clutch(
        state,
        graph_result,
        workflow=workflow,
        instruction=instruction,
        include_logs=False,
    )
    state = _merge_patch(state, patch)
    _commit_run_state(run_id, state)
    get_forwarder(run_id).emit_state_patch(patch, state["status"])
    _touch_session(
        run_id,
        title=instruction.strip()[:80] or str(workflow.get("name") or workflow["id"]),
        workflow_id=workflow["id"],
        status=state["status"],
    )
    return state


def _merge_graph_resume(
    state: ClutchState,
    graph_result: dict[str, Any],
    *,
    base_messages: list[dict[str, Any]],
    base_logs: list[str],
    include_logs: bool = True,
) -> dict[str, Any]:
    from src.workflow_projection import merge_workflow_messages

    messages = merge_workflow_messages(
        list(base_messages),
        list(graph_result.get("task_messages", [])),
    )
    logs = list(base_logs)
    if include_logs:
        logs.extend(graph_result.get("task_logs", []))
        logs.append(
            tagged(TAG_WORKFLOW, f"Active node → {graph_result['active_node_id']}")
        )
        if graph_result["status"] == "awaiting_human":
            logs.append(tagged(TAG_HUMAN, "Human gate reached — awaiting decision."))
        logs = [stamp_log_line(line) for line in logs[len(base_logs) :]]
        logs = list(base_logs) + logs
    return {
        "messages": messages,
        "terminal_logs": logs,
        "status": graph_result["status"],
        "active_node_id": graph_result["active_node_id"],
        "active_agent": graph_result["active_agent"],
        "current_instruction": graph_result["current_instruction"],
        "workflow_start_message_id": graph_result.get("workflow_start_message_id", ""),
        "approval_required": graph_result.get("approval_required"),
        "human_checkpoint_id": _workflow_human_checkpoint_id(state["run_id"]) if graph_result["status"] == "awaiting_human" else "",
    }


def _require_workflow_human_checkpoint(run_id: str) -> WorkflowSession:
    from src.compiler import is_awaiting_human_gate

    session = _run_sessions.get(run_id)
    if session is None or not is_awaiting_human_gate(
        session.compiled, session.config, session.workflow,
    ):
        raise WorkflowRecoveryError(
            "工作流审核检查点不可用，无法从此处批准或重试；待审核状态与历史已保留。"
            "可拒绝本次执行，核对材料后再显式启动新工作流。"
        )
    return session


def _apply_human_decision(
    run_id: str,
    decision: str,
    instructions: str = "",
    target: tuple[str, str] | None = None,
) -> tuple[ClutchState, dict[str, Any], dict[str, Any] | None, str]:
    lock = _workflow_command_locks.setdefault(run_id, threading.Lock())
    if not lock.acquire(blocking=False):
        from src.workflow_runtime import WorkflowBusyError
        raise WorkflowBusyError("当前确认仍在处理，本次重复操作未提交。")
    try:
        if target is not None:
            _validate_human_decision_target(run_id, _get_or_create_run(run_id), target)
        return _apply_human_decision_locked(run_id, decision, instructions)
    finally:
        lock.release()


def _normalize_workflow_human_decision(decision: str) -> str:
    """Keep MCP approval scope aliases out of workflow graph decisions."""
    normalized = decision.strip().lower()
    if normalized in {"approve_once", "approve_session"}:
        return "approve"
    return normalized


def _apply_human_decision_locked(
    run_id: str,
    decision: str,
    instructions: str = "",
) -> tuple[ClutchState, dict[str, Any], dict[str, Any] | None, str]:
    """Apply approve/reject/retry once per gate; ignore duplicate clicks (#52)."""
    from src.workflow_cancel import WorkflowCancelled, WorkflowStepFailed, clear_workflow_cancel
    requested_decision = decision
    decision = _normalize_workflow_human_decision(decision)
    _setup_run_log_forwarder(run_id)
    from src.run_log_forwarder import get_forwarder
    from src.workflow_runtime import (
        clear_workflow_step_callback,
        register_workflow_step_callback,
    )

    forwarder = get_forwarder(run_id)
    state = _get_or_create_run(run_id)
    pending_interaction = bool(state.get("approval_required"))

    # Duplicate / stale clicks after the gate already advanced.
    if state["status"] != "awaiting_human":
        return state, {}, None, ""

    if run_id in _human_decision_inflight:
        return state, {}, None, ""

    # Preflight before emitting an approval log or mutating the retained state.
    session = (
        _run_sessions.get(run_id) if decision == "reject"
        else _require_workflow_human_checkpoint(run_id)
    )
    if session and pending_interaction:
        pending = session.compiled.get_state(session.config).values.get("approval_required")
        if pending:
            _require_pending_approval_model(pending, decision)
    _human_decision_inflight.add(run_id)
    try:
        if decision == "approve":
            supervisor_text = tr(
                "Human approval: Approved, continuing workflow.",
                "人工审批：已通过，继续执行工作流。",
            )
        elif decision == "reject":
            supervisor_text = tr(
                "Human approval: Rejected, run marked as failed.",
                "人工审批：已拒绝，运行标记为失败。",
            )
        else:
            supervisor_text = tr(
                f"Human approval: Retry with instructions - {instructions or '(no comments)'}",
                f"人工审批：按指令重试 — {instructions or '（无附加说明）'}",
            )

        log_line = tagged(TAG_HUMAN, supervisor_text)
        messages = list(state["messages"])
        forwarder.emit(log_line, node_id=str(state.get("active_node_id", "")))
        state = _get_or_create_run(run_id)
        logs = list(state["terminal_logs"])

        if session and state["status"] == "awaiting_human":
            # Leave HITL UI immediately while resume may run long downstream agents.
            early = {
                "terminal_logs": logs,
                "status": "running",
                "active_agent": "Supervisor",
            }
            if decision == "retry" and instructions.strip() and not pending_interaction:
                early["current_instruction"] = instructions.strip()
            state = _commit_run_state(run_id, _merge_patch(state, early))
            forwarder.emit_state_patch(early, "running")
            register_workflow_step_callback(
                run_id, lambda patch: _apply_workflow_step_patch(run_id, patch)
            )
            try:
                graph_result = resume_workflow(
                    session,
                    run_id,
                    requested_decision if pending_interaction else decision,
                    instruction=instructions if pending_interaction or decision == "retry" else "",
                )
            except WorkflowCancelled:
                paused = _apply_workflow_refining_pause(run_id, session)
                forwarder.emit_state_patch(dict(paused), "refining")
                clear_workflow_cancel(run_id)
                return paused, dict(paused), None, log_line
            except WorkflowStepFailed as exc:
                failed_patch = {"status": "failed", "active_node_id": exc.node_id,
                                "active_agent": exc.agent, "approval_required": None}
                state = _commit_run_state(run_id, _merge_patch(_get_or_create_run(run_id), failed_patch))
                forwarder.emit_state_patch(failed_patch, "failed")
                _touch_session(run_id, status="failed")
                return state, failed_patch, None, log_line
            finally:
                clear_workflow_step_callback(run_id)
            _emit_workflow_graph_tail(run_id, graph_result)
            state = _get_or_create_run(run_id)
            patch = _merge_graph_resume(
                state,
                graph_result,
                base_messages=list(state["messages"]),
                base_logs=list(state["terminal_logs"]),
                include_logs=False,
            )
        elif decision == "reject":
            patch = {
                "terminal_logs": logs,
                "status": "failed",
                "active_agent": "Supervisor",
                "approval_required": None,
            }

        state = _merge_patch(state, patch)
        _commit_run_state(run_id, state)
        forwarder.emit_state_patch(patch, state["status"])
        if _is_terminal_status(state["status"]):
            update_run_record(
                run_id, {"status": state["status"], "ended_at": _iso_timestamp()}
            )
        return state, patch, None, log_line
    finally:
        _human_decision_inflight.discard(run_id)


def _validation_http_error(exc: WorkflowValidationError) -> HTTPException:
    return HTTPException(
        status_code=422,
        detail={"message": exc.message, "errors": exc.errors},
    )


def _iso_timestamp() -> str:
    return datetime.now(UTC).isoformat()


def _get_or_create_run(run_id: str) -> ClutchState:
    return _runtime_get_or_create_run(run_id)


def _commit_run_state(run_id: str, state: ClutchState) -> ClutchState:
    return _runtime_commit_run_state(run_id, state)


def _merge_patch(state: ClutchState, patch: dict[str, Any]) -> ClutchState:
    return _runtime_merge_run_patch(state, patch)


def _persist_run_log(run_id: str, line: str, node_id: str) -> None:
    state = _get_or_create_run(run_id)
    logs = list(state["terminal_logs"]) + [stamp_log_line(line)]
    patch: dict[str, Any] = {"terminal_logs": logs}
    if node_id:
        patch["active_node_id"] = node_id
    _commit_run_state(run_id, _merge_patch(state, patch))


def _setup_run_log_forwarder(run_id: str) -> None:
    from src.run_log_forwarder import get_forwarder

    get_forwarder(run_id).set_persist(
        lambda line, node_id: _persist_run_log(run_id, line, node_id)
    )


def _emit_workflow_graph_tail(run_id: str, graph_result: dict[str, Any]) -> None:
    from src.run_log_forwarder import get_forwarder

    forwarder = get_forwarder(run_id)
    node_id = str(graph_result.get("active_node_id", ""))
    forwarder.emit(tagged(TAG_WORKFLOW, f"Active node → {node_id}"), node_id=node_id)
    if graph_result.get("status") == "awaiting_human":
        forwarder.emit(
            tagged(TAG_HUMAN, "Human gate reached — awaiting decision."),
            node_id=node_id,
        )


async def _apply_foreground_shell_update(
    websocket: WebSocket,
    run_id: str,
    payload: dict[str, Any] | None,
) -> None:
    from src.foreground_shell import get_foreground

    state = _get_or_create_run(run_id)
    # Notifications cross worker/loop boundaries and can arrive after a sibling
    # starts. The registry, not a captured start/clear payload, owns live state.
    patch: dict[str, Any] = {"foreground_shell": get_foreground(run_id)}
    state = _merge_patch(state, patch)
    _commit_run_state(run_id, state)
    await _notify_run_state(websocket, run_id, state, patch)


def _apply_bg_jobs_update(run_id: str) -> None:
    from src.bg_jobs import list_jobs
    from src.foreground_shell import get_foreground
    from src.run_log_forwarder import get_forwarder
    from src.run_state_runtime import checkpoint_run_state

    state = _get_or_create_run(run_id)
    # The registry owns this process's jobs, not the entire persisted history.
    jobs = {item["id"]: item for item in state["bg_jobs"]}
    jobs.update({item["id"]: item for item in list_jobs(run_id)})
    patch: dict[str, Any] = {"bg_jobs": list(jobs.values())}
    foreground = get_foreground(run_id)
    if foreground != state.get("foreground_shell"):
        patch["foreground_shell"] = foreground
    if all(state.get(key) == value for key, value in patch.items()):
        return
    state = _merge_patch(state, patch)
    # No sealed message changed. Reuse the live checkpoint rather than mirror
    # the whole transcript on every stdout line. Sinks only receive saved facts.
    checkpoint_run_state(run_id, state)
    get_forwarder(run_id).emit_state_patch(patch, state["status"])


class ChatReplyRuntimeError(RuntimeError):
    """Typed failed-turn notice; it must never be persisted as assistant text."""

    code = "chat_reply_failed"

    def __init__(self, message: str, *, code: str = "chat_reply_failed"):
        super().__init__(message)
        self.code = code


def _friendly_error_reply(exc: object) -> str:
    """Turn a technical failure into safe user-facing error-event copy."""
    from src.llm.http_complete import provider_error_reply

    provider_reply = provider_error_reply(exc)
    if provider_reply is not None:
        return provider_reply
    raw = str(exc).strip()
    low = raw.lower()
    if getattr(exc, "code", "") == "output_limit":
        return (
            f"{raw} 已返回的内容和工具结果仍保留，本回合尚未完成。"
            "可点击「继续」分段处理，或在模型设置中核对输出预算后继续。"
        )
    from src.engine_router import _cli_failure_already_wrapped

    if "cli" in low and _cli_failure_already_wrapped(exc):
        return tr(
            f"{raw[:200]}. Check this CLI's execution output and login/connection status; "
            "this is not the workstation's HTTP model configuration.",
            f"{raw[:200]}。请核对该 CLI 的执行输出及登录／连接状态；"
            "这不是工作台 HTTP 模型配置的失败。",
        )
    if (
        "insufficient_user_quota" in low
        or "预扣费额度失败" in raw
        or "预扣额度超过当前 api 钱包" in low
    ):
        return tr(
            "The gateway rejected this request because its precharge exceeds the current API wallet. "
            "Lower the model output budget to 2048–4096 tokens or add wallet credit. The API key is valid.",
            "请求被网关拒绝：预扣额度超过当前 API 钱包。请把该模型的输出预算限制在 2048–4096 tokens，"
            "或补充 API 钱包余额；API Key 本身有效。",
        )
    if any(k in low for k in ("no api key configured", "missing api key", "api key is required")):
        return tr(
            "No API key is configured for this provider. Check Settings → Models before continuing.",
            "当前供应商尚未配置 API Key。请到「设置 → 模型」核对后继续。",
        )
    if any(k in low for k in ("invalid api key", "incorrect api key", "api key was rejected", "http 401", "unauthorized")):
        return tr(
            "The service rejected authentication. Check the credentials for this provider or gateway.",
            "服务拒绝了身份认证。请核对当前供应商或网关的凭据。",
        )
    if any(k in low for k in ("timeout", "timed out")) or "超时" in raw:
        return tr(
            "That request timed out — the network or model service may be slow. Want me to try again?",
            "这次请求超时了，可能是网络或模型服务有点慢。要我再试一次吗？",
        )
    if "502" in raw or "bad gateway" in low or "503" in raw or "504" in raw:
        return tr(
            "The inference gateway returned an unavailable/bad-gateway response. "
            "Check the execution output and gateway status before retrying.",
            "推理网关返回了不可用或异常响应。请核对执行输出与网关状态后重试。",
        )
    if "rate limit" in low or "429" in raw:
        return tr(
            "The model service is rate-limiting us. Give it a dozen seconds and we'll continue.",
            "模型服务当前请求太频繁被限流了，稍等十几秒我们再继续。",
        )
    return tr(
        f"Execution failed: {raw[:200]}. The cause is not yet confirmed; check the execution output before retrying.",
        f"执行失败：{raw[:200]}。原因尚未确认，请先核对执行输出再重试。",
    )


def _ensure_visible_reply(reply_text: str) -> str:
    """Require a real provider final block instead of manufacturing a reply."""
    if reply_text and reply_text.strip():
        return reply_text
    raise ChatReplyRuntimeError(
        tr(
            "The model did not return a usable final response. Please try again.",
            "模型没有返回可用的最终回复，请重试。",
        )
    )


def _hybrid_execution_entry(
    *,
    raw_output: str | None,
    output_events: list[dict[str, Any]] | None,
    system_prompt: str | None = None,
) -> dict[str, object]:
    events = list(output_events or [])
    if system_prompt and not any(
        event.get("type") == "system_prompt" for event in events
    ):
        events.insert(
            0,
            {"type": "system_prompt", "visible": False, "content": system_prompt},
        )
    return {
        "rawOutput": raw_output,
        "outputEvents": events,
    }


def _merge_hybrid_executions(
    state: ClutchState,
    *,
    message_id: str,
    raw_output: str | None,
    output_events: list[dict[str, Any]] | None,
    system_prompt: str | None = None,
) -> dict[str, dict[str, object]]:
    merged = dict(state.get("hybrid_executions") or {})
    merged[message_id] = _hybrid_execution_entry(
        raw_output=raw_output,
        output_events=output_events,
        system_prompt=system_prompt,
    )
    return merged


def _estimate_tokens(text: str) -> int:
    return max(1, len(text.split()))


def _token_patch(state: ClutchState, text: str) -> dict[str, int | float]:
    added = _estimate_tokens(text)
    input_tokens = state.get("token_input", 0) + added
    output_tokens = state.get("token_output", 0) + max(1, added // 2)
    total = input_tokens + output_tokens
    return {
        "token_input": input_tokens,
        "token_output": output_tokens,
        "session_tokens": total,
        "session_cost_usd": round(total * 0.00000015, 6),
    }


def _token_patch_turn(
    state: ClutchState, *, user_text: str, assistant_text: str
) -> dict[str, int | float]:
    input_tokens = state.get("token_input", 0) + _estimate_tokens(user_text)
    output_tokens = state.get("token_output", 0) + _estimate_tokens(assistant_text)
    total = input_tokens + output_tokens
    return {
        "token_input": input_tokens,
        "token_output": output_tokens,
        "session_tokens": total,
        "session_cost_usd": round(total * 0.00000015, 6),
    }


def _uses_configured_llm(agent: dict[str, Any] | None) -> bool:
    from src.agent_type import is_clutch_agent

    if not agent:
        return True
    return is_clutch_agent(agent)


def _compose_agent_system_prompt(
    agent: dict[str, Any],
    *,
    model_name: str,
    model_api: str,
    mcp_servers_bound: bool = True,
    run_id: str = "",
    state: ClutchState | None = None,
    permission_mode: str | None = None,
    user_turn_text: str | None = None,
    input_sources: list[dict[str, Any]] | None = None,
    expert_snapshot: dict[str, Any] | None = None,
    skill_invocations: tuple[str, ...] = (),
) -> str:
    from src.agent_prompt import compose_agent_system_prompt
    from src.task_state import latest_plan_card
    from src.task_notes_store import progress_context

    prompt = compose_agent_system_prompt(
        agent,
        model_name=model_name,
        model_api=model_api,
        mcp_servers_bound=mcp_servers_bound,
        run_id=run_id,
        permission_mode=permission_mode,
        user_turn_text=user_turn_text,
        agent_todos=list((state or {}).get("agent_todos") or []),
        plan_card=latest_plan_card(list((state or {}).get("messages") or [])),
        task_progress=progress_context(run_id, state) if run_id else "",
        input_sources=input_sources,
        expert_snapshot=expert_snapshot,
        skill_invocations=skill_invocations,
    )
    if expert_snapshot is not None and input_sources is not None:
        for source in input_sources:
            if source["kind"] == "prompt_layer" and source["id"] == "protocol":
                source["role"] = {
                    "executionAgentId": agent["id"],
                    "expertId": expert_snapshot["id"],
                    "definitionUpdatedAt": expert_snapshot.get("lastModified", ""),
                }
    return prompt


def _append_terminal_logs(
    current_logs: list[str],
    route_logs: list[str],
    tail_line: str,
    *,
    streamed: bool,
) -> list[str]:
    stamped_tail = stamp_log_line(tail_line)
    if streamed:
        merged = list(current_logs)
        if not merged or merged[-1] != stamped_tail:
            merged.append(stamped_tail)
        return merged
    return (
        list(current_logs)
        + [stamp_log_line(line) for line in route_logs]
        + [stamped_tail]
    )


# 天翼云「场景系统」注入的 system prompt（单一源，port 自桌宠 CtyunScenario.swift）。
# 场景 ⊥ 引擎：切场景不换模型，只在拼 system prompt 时追加一段角色提示。
# general 不在表内 → 不注入（默认通用聊天）。前端只持 id/名/图标，prompt 只此一份。
SCENARIO_PROMPTS: dict[str, str] = {
    "cloudNative": (
        "你是天翼云 AI 云原生方案助手。帮用户做上云方案与 ECS/MySQL/VPC/CCE 等资源规划部署，"
        "可调用 ctyun-cli / ctyun-solo。写操作（建/删资源）执行前必须向用户确认。"
    ),
    "ops": (
        "你是天翼云运维助手。帮用户查询和管理云资源（ECS/ELB/集群/账单/告警），"
        "优先用 ctyun-cli 查询。只读查询可直接执行，变更类操作执行前确认。"
    ),
    "research": (
        "你是天翼云科研助手。帮用户管理 GPU 开发机 / 训练作业 / 科研文件，使用 cli-kyzs。"
    ),
    "agentDev": (
        "你是天翼云 Agent 开发助手。帮用户用 ECI 弹性容器实例部署 agent，使用 cli-ext eci。"
        "注意 ECI 无 dry-run，执行前必须确认。"
    ),
    "fde": "你是天翼云 Cloud FDE 售前方案助手。（v1 占位，能力后续接入。）",
}


# 天翼云场景 → 对应 skill（与桌宠一致：场景引擎原生加载 ~/.claude/skills/<skill>）。
# 工作台把 skill 核心内容显式注入 system prompt——CLI 引擎（claude）会原生发现并可执行，
# 内置 LLM 也据此进入专业角色、知道 cli-kyzs 等工具的调用方式（对齐桌宠科研场景能力）。
_SCENARIO_SKILL: dict[str, str] = {
    "research": "kyzs",
    "cloudNative": "ctyun-solo",
    "ops": "ctyun-solo",
}

_scenario_skill_cache: dict[str, str] = {}


def _scenario_skill_content(scenario: str | None) -> str:
    """读场景对应 skill 的 SKILL.md 核心段（缓存）；缺失返回空串。"""
    if not scenario:
        return ""
    skill = _SCENARIO_SKILL.get(scenario.strip())
    if not skill:
        return ""
    if skill in _scenario_skill_cache:
        return _scenario_skill_cache[skill]
    from pathlib import Path

    skill_dir = Path.home() / ".claude" / "skills" / skill
    path = skill_dir / "SKILL.md"
    content = ""
    try:
        if path.is_file():
            raw = path.read_text(encoding="utf-8", errors="replace")
            # 截前 ~4500 字符（含人设/引导/命令段），避免爆 context；
            # 把手册里的 <skill> 占位替换成真实绝对路径，LLM 才能拼出可直接执行的命令
            body = raw[:4500].replace("<skill>", str(skill_dir))
            content = (
                f"\n\n---\n[已加载技能：{skill}]（技能目录：{skill_dir}）\n"
                f"你已具备 run_command 工具，可直接执行 shell 命令来完成天翼云任务"
                f"（如 `bash {skill_dir}/cli-kyzs/cli-kyzs <group> <action> ...`）。"
                f"凭据已在 ~/.ctyun/config 或环境变量中配好，命令会自动读取。"
                f"以下是该技能操作手册核心：\n\n{body}\n---\n"
            )
    except OSError:
        content = ""
    _scenario_skill_cache[skill] = content
    return content


def _scenario_prompt_suffix(scenario: str | None) -> str:
    """把场景 id 解析成 system prompt 追加片段（角色提示 + 对应 skill 手册核心）。
    未知 / general / 空 → 空串（不注入）。"""
    if not scenario:
        return ""
    base = SCENARIO_PROMPTS.get(scenario.strip(), "")
    if not base:
        return ""
    return base + _scenario_skill_content(scenario)


async def _llm_chat_reply_impl(
    state: ClutchState,
    text: str,
    agent_id: str | None = None,
    *,
    check_cancelled: Callable[[], None],
    cancel_producer: Callable[[], None],
    run_id: str = "",
    execution_turn_id: str = "",
    session_model_id: str | None = None,
    cli_session_id: str | None = None,
    emit_log: Callable[[str], Awaitable[None]] | None = None,
    emit_narration: Callable[[str], Awaitable[None]] | None = None,
    emit_injected: Callable[[str, str | None, list[dict[str, Any]]], Awaitable[bool | None]] | None = None,
    emit_lifecycle: Callable[[str, Any], Awaitable[None]] | None = None,
    mcp_approved_tool: dict[str, Any] | None = None,
    mcp_resume: dict[str, Any] | None = None,
    isolate_cli_history: bool = False,
    chat_source: str = "plain_chat",
    system_prompt_suffix: str = "",
    task_note_materials: list[dict[str, Any]] | None = None,
    current_user_message_id: str | None = None,
    expert_snapshot: dict[str, Any] | None = None,
    execution_context: dict[str, Any] | None = None,
    get_skill_invocations: Callable[[], tuple[str, ...]] | None = None,
) -> tuple[
    str,
    str,
    str,
    list[str],
    str | None,
    dict[str, Any] | None,
    list[str],
    str | None,
    list[dict[str, Any]] | None,
    bool,
]:
    from src.agent_storage import BUILTIN_AGENT_ID, get_agent_by_id
    from src.engine_router import route_engine, runtime_supports_local_files
    from src.models_config import get_router
    from src.preferences_storage import load_permission_mode
    from src.workspace import get_workspace_for_run

    resolved_id = (agent_id or "").strip() or BUILTIN_AGENT_ID
    context = execution_context or {}
    permission_mode = context.get("permission_mode") or load_permission_mode()
    workspace = get_workspace_for_run(run_id)
    if context.get("workspace_path"):
        workspace = {**(workspace or {}), "workspace_path": context["workspace_path"]}
    agent = get_agent_by_id(resolved_id)
    agent_ref = str(agent.get("id", resolved_id)) if agent else resolved_id
    reply_label = (
        str(agent.get("name", "云宝助手"))
        if agent
        else (state.get("active_agent") or "Builder")
    )
    if expert_snapshot is not None:
        reply_label = str(expert_snapshot["name"])

    router = get_router()
    from src.agent_type import (
        agent_type_from_record,
        is_clutch_agent,
        resolve_model_for_agent,
    )

    uses_clutch_model = is_clutch_agent(agent)
    model, resolved_model_id = resolve_model_for_agent(
        router,
        agent,
        session_model_id=session_model_id if uses_clutch_model else None,
    )
    # A saved request or later model-configuration change must not bypass its
    # accepted expert role through the image/video branches below.
    if (uses_clutch_model and expert_snapshot is not None
            and expert_snapshot.get("profileKind") == "expert"
            and model.model_kind != "chat"):
        raise ChatReplyRuntimeError("当前模型不是对话模型，不能执行专家角色；请切换对话模型或退出专家。")
    if uses_clutch_model:
        runtime_model_name = model.name
        model_api = getattr(model, "api_model", None) or runtime_model_name
    else:
        runtime_model_name = (
            str(agent.get("name", reply_label)) if agent else reply_label
        )
        model_api = agent_type_from_record(agent) if agent else "cli"
    # #73：上下文窗口在此解析（这里才有 ModelSpec 的 api_model/手动覆盖值）——
    # 三层：模型配置覆盖 → models.dev 真实规格 → 家族兜底表；出口 pop 与 context_used 配对写 state。
    from src.llm.context_usage import resolve_context_window, stash_run_window

    if uses_clutch_model:
        _ctx_window = resolve_context_window(
            api_model=model_api,
            name=runtime_model_name,
            override=int(getattr(model, "context_window", 0) or 0),
        )
    else:
        _ctx_window = resolve_context_window(
            api_model=str((agent or {}).get("ollamaModel", "")).strip(),
            name=model_api,
        )
    stash_run_window(str(state.get("run_id") or ""), _ctx_window)
    from src.adapters.ollama_adapter import model_supports_vision

    if uses_clutch_model:
        vision_enabled = (
            model_supports_vision(model, api_key=router.get_api_key(model.provider_id) or "")
            if model.provider_id == "anthropic" else model_supports_vision(model)
        )
    elif agent and agent_type_from_record(agent) == "ollama-cli":
        from src.llm.router import ModelSpec

        tag = str(agent.get("ollamaModel", "")).strip()
        if tag:
            vision_enabled = model_supports_vision(
                ModelSpec(
                    id=tag,
                    name=tag,
                    provider_id="ollama",
                    api_model=tag,
                    base_url="http://localhost:11434/v1",
                )
            )
        else:
            vision_enabled = False
    else:
        vision_enabled = False

    from src.chat_content import extract_image_data_urls
    from src.image_router import (
        format_image_reply,
        generate_image_for_model,
        is_image_model,
    )
    from src.video_router import (
        format_video_reply,
        generate_video_for_model,
        is_video_model,
    )

    source_prompts = next(
        (message.get("source_prompts") for message in state["messages"]
         if message.get("agent") == "User" and message.get("id") == current_user_message_id),
        None,
    ) if chat_source != "flow_refine" else None
    _plain, attached_images = extract_image_data_urls(text, source_prompts=source_prompts)

    if uses_clutch_model and is_video_model(model):
        if attached_images:
            raise ChatReplyRuntimeError(
                tr(
                    "This model only generates videos and cannot read uploaded screenshots. "
                    "Switch to a vision chat model using the Model menu in the footer.",
                    "当前模型只用于生成视频，不能读取上传的截图。请通过底部模型菜单切换到视觉对话模型。",
                )
            )
        spec, api_key = router.resolve_for_model(resolved_model_id)
        loop = asyncio.get_running_loop()
        video_logs: list[str] = []

        def on_video_log(line: str) -> None:
            if emit_log:
                asyncio.run_coroutine_threadsafe(emit_log(line), loop)

        try:
            video_prompt = (_plain or text).strip()
            result = await asyncio.to_thread(
                generate_video_for_model,
                spec,
                video_prompt,
                api_key=router.require_api_key(spec.provider_id, api_key),
                on_log=on_video_log if emit_log else None,
            )
            return (
                reply_label,
                runtime_model_name,
                format_video_reply(result),
                video_logs,
                None,
                None,
                [],
                None,
                None,
                False,
            )
        except Exception as exc:
            from src.models_config import format_connection_error

            raise ChatReplyRuntimeError(format_connection_error(exc)) from exc

    if uses_clutch_model and is_image_model(model):
        if attached_images:
            raise ChatReplyRuntimeError(
                tr(
                    "This model only generates images and cannot read uploaded screenshots. "
                    "Switch to a vision chat model using the Model menu in the footer.",
                    "当前模型只用于生成图片，不能读取上传的截图。请通过底部模型菜单切换到视觉对话模型。",
                )
            )
        spec, api_key = router.resolve_for_model(resolved_model_id)
        loop = asyncio.get_running_loop()
        image_logs: list[str] = []

        def on_image_log(line: str) -> None:
            if emit_log:
                asyncio.run_coroutine_threadsafe(emit_log(line), loop)

        try:
            result = await asyncio.to_thread(
                generate_image_for_model,
                spec,
                text,
                api_key=router.require_api_key(spec.provider_id, api_key),
                on_log=on_image_log if emit_log else None,
            )
            return (
                reply_label,
                runtime_model_name,
                format_image_reply(result),
                image_logs,
                None,
                None,
                [],
                None,
                None,
                False,
            )
        except Exception as exc:
            raise ChatReplyRuntimeError(_friendly_error_reply(exc)) from exc

    from src.agent_mcp import resolve_agent_mcp_servers

    mcp_servers_bound = (
        bool(resolve_agent_mcp_servers(agent, workspace=workspace)) if agent else False
    )
    system_sources: list[dict[str, Any]] = []
    system_prompt = (
        _compose_agent_system_prompt(
            agent,
            model_name=runtime_model_name,
            model_api=model_api,
            mcp_servers_bound=mcp_servers_bound,
            run_id=run_id,
            state=state,
            permission_mode=permission_mode,
            user_turn_text=text,
            input_sources=system_sources,
            expert_snapshot=expert_snapshot,
            skill_invocations=get_skill_invocations() if get_skill_invocations else (),
        )
        if agent
        else None
    )
    if system_prompt_suffix.strip():
        system_prompt = (system_prompt or "") + system_prompt_suffix
        system_sources.append({"kind": "prompt_layer", "id": "suffix", "characters": len(system_prompt_suffix)})

    cwd = workspace.get("workspace_path") if workspace else None
    llm_only_logs: list[str] = []
    effective_text = text
    runtime_agent_type = agent_type_from_record(agent) if agent else "clutch"
    from src.attachment_context import (
        AttachmentContextError,
        attachment_delivery_mode,
        prepare_attachment_context,
        with_task_note_materials,
    )

    attachment_mode = attachment_delivery_mode(
        runtime_agent_type,
        cli_available=runtime_supports_local_files(runtime_agent_type),
    )
    try:
        history_messages = state["messages"]
        if chat_source == "flow_refine" and current_user_message_id and not mcp_resume:
            # The request's User ID identifies this input, not a display stream.
            # Use the resolved purpose for history and CLI without rewriting UI
            # prose or appending the @-mention request twice on CLI history replay.
            history_messages = [
                {
                    **{key: value for key, value in message.items() if key not in {"contentBlocks", "source_prompts"}},
                    "text": text,
                }
                if message.get("agent") == "User"
                and message.get("id") == current_user_message_id
                else message
                for message in history_messages
            ]
        history = await asyncio.to_thread(
            _history_for_llm, list(history_messages), vision_enabled=vision_enabled,
            hybrid_executions=state.get("hybrid_executions"),
            expand_files=attachment_mode == "inline", cwd=cwd,
            with_sources=True,
        )
        # The current canonical User already went through the same material /
        # attachment assembly as history. Reuse that value for CLI adapters;
        # passing the old interleaved transport would append a second User.
        current_input = next(
            (item for item in history if item["role"] == "user"
             and any(source.get("kind") == "message" and source.get("id") == current_user_message_id
                     for source in item.get("yunbao_input_sources", []))),
            None,
        ) if current_user_message_id else None
        if current_input is not None:
            from src.chat_content import normalize_text_content

            effective_text = normalize_text_content(current_input["content"])
        else:
            # Legacy direct callers without a canonical User still supply a
            # prompt; do not infer ownership from prose equality.
            if attachment_mode == "inline":
                prepared = await asyncio.to_thread(
                    prepare_attachment_context, text, cwd=cwd, source_prompts=source_prompts,
                )
                effective_text = prepared.prompt_with_context
            effective_text = with_task_note_materials(effective_text, task_note_materials or [])
    except AttachmentContextError as exc:
        raise ChatReplyRuntimeError(f"附件未能加入当前上下文：{exc}") from exc
    if system_prompt:
        history = [{"role": "system", "content": system_prompt, "yunbao_input_sources": system_sources}] + [
            item for item in history if item.get("role") != "system"
        ]

    from src.hybrid_concurrency import HybridPlainChatRejected

    try:
        if mcp_resume or (agent and _uses_configured_llm(agent)):
            from src.mcp_pending import get_approved_mcp_keys
            from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

            mcp_servers = (
                list(mcp_resume.get("servers") or [])
                if mcp_resume
                else resolve_agent_mcp_servers(agent, workspace=workspace)
            )
            if mcp_servers:
                chat_messages: list[dict[str, Any]] = (
                    list(mcp_resume.get("chat_messages") or [])
                    if mcp_resume
                    else list(history)
                )
                loop = asyncio.get_running_loop()
                from src.chat_lifecycle_delivery import LifecycleDelivery

                async def deliver(kind: str, payload: Any) -> None:
                    if kind == "_log":
                        await emit_log(payload)
                    elif kind == "_narration":
                        await emit_narration(payload)
                    elif emit_lifecycle:
                        await emit_lifecycle(kind, payload)

                if emit_lifecycle:
                    await emit_lifecycle("chat_delivery_phase", "executing")
                delivery = LifecycleDelivery(
                    loop=loop, emit=deliver, check_cancelled=check_cancelled,
                    run_id=str(state.get("run_id") or ""),
                    turn_id=execution_turn_id,
                )

                def on_log(line: str) -> None:
                    if emit_log:
                        delivery.submit("_log", line)

                def on_narration(text: str) -> None:
                    if emit_narration:
                        delivery.submit("_narration", text)

                # 云宝定制（#60 步骤2）：注入通道——循环活跃期登记，端点 push 的消息每轮被接住
                from src.llm.model_interrupt import ModelRequestInterrupt
                from src.yunbao_inject import drain_injected, mark_loop_active

                _inject_run_id = str(state.get("run_id") or "")
                model_interrupt = ModelRequestInterrupt() if emit_injected else None

                def wait_for_injection(make_coro: Callable[[], Awaitable[Any]]) -> Any:
                    return delivery.call(make_coro)

                async def poll_injected() -> list[dict[str, Any]]:
                    check_cancelled()
                    return drain_injected(_inject_run_id)

                async def enable_steer() -> None:
                    check_cancelled()
                    mark_loop_active(_inject_run_id, True, model_interrupt)
                    if emit_lifecycle:
                        await emit_lifecycle("chat_steer_available", True)

                async def close_steer() -> None:
                    check_cancelled()
                    mark_loop_active(_inject_run_id, False)
                    if emit_lifecycle:
                        await emit_lifecycle("chat_steer_available", False)

                def on_injected(
                    text: str,
                    client_message_id: str | None,
                    materials: list[dict[str, Any]],
                ) -> bool:
                    if emit_injected:
                        accepted = wait_for_injection(
                            lambda: emit_injected(text, client_message_id, materials)
                        )
                        check_cancelled()
                        return accepted is not False
                    return False

                def lifecycle_callback(kind: str):
                    def emit(payload: Any) -> None:
                        check_cancelled()
                        if emit_lifecycle:
                            delivery.submit(kind, payload)

                    return emit

                lifecycle_callbacks = ReActLifecycleCallbacks(
                    on_reasoning=(
                        lifecycle_callback("reasoning") if emit_lifecycle else None
                    ),
                    on_assistant_delta=(
                        lifecycle_callback("assistant_delta")
                        if emit_lifecycle
                        else None
                    ),
                    on_assistant_seal=(
                        lifecycle_callback("assistant_seal") if emit_lifecycle else None
                    ),
                    on_assistant_reset=(
                        (lambda: lifecycle_callback("assistant_reset")(None))
                        if emit_lifecycle
                        else None
                    ),
                    on_tool_step=(
                        lifecycle_callback("tool_step") if emit_lifecycle else None
                    ),
                    on_files_changed=(
                        lifecycle_callback("files_changed") if emit_lifecycle else None
                    ),
                    on_todo=lifecycle_callback("todo") if emit_lifecycle else None,
                    on_goal=lifecycle_callback("goal") if emit_lifecycle else None,
                    on_question=(
                        lifecycle_callback("question") if emit_lifecycle else None
                    ),
                    on_verification=(
                        lifecycle_callback("verification") if emit_lifecycle else None
                    ),
                    on_diff=lifecycle_callback("diff") if emit_lifecycle else None,
                    on_diagnostics=(
                        lifecycle_callback("diagnostics") if emit_lifecycle else None
                    ),
                    on_run_stats=(
                        lifecycle_callback("run_stats") if emit_lifecycle else None
                    ),
                    on_loop_step=(
                        lifecycle_callback("loop_step") if emit_lifecycle else None
                    ),
                    on_delivery_phase=(
                        lifecycle_callback("chat_delivery_phase") if emit_lifecycle else None
                    ),
                    on_subtask=(
                        lifecycle_callback("subtask") if emit_lifecycle else None
                    ),
                    on_background_job=(
                        lifecycle_callback("background_job") if emit_lifecycle else None
                    ),
                )

                try:
                    outcome = await asyncio.to_thread(
                        run_mcp_react_loop,
                        messages=chat_messages,
                        servers=mcp_servers,
                        log_prefix="CHAT",
                        on_log=on_log if emit_log else None,
                        on_narration=on_narration if emit_narration else None,
                        poll_injected=(
                            lambda: wait_for_injection(poll_injected)
                        ) if emit_injected else None,
                        on_injected=on_injected if emit_injected else None,
                        on_steer_ready=(
                            lambda: wait_for_injection(enable_steer)
                        ) if emit_injected else None,
                        on_steer_closed=(
                            lambda: wait_for_injection(close_steer)
                        ) if emit_injected else None,
                        model_interrupt=model_interrupt,
                        pause_on_risky=True,
                        permission_mode=permission_mode,
                        approved_tool=mcp_approved_tool,
                        resume_state=mcp_resume,
                        approved_keys=get_approved_mcp_keys(state["run_id"]),
                        model_id=resolved_model_id,
                        workspace_path=cwd,
                        vision_enabled=vision_enabled,
                        callbacks=lifecycle_callbacks,
                        existing_todos=[
                            dict(item)
                            for item in state.get("agent_todos") or []
                            if isinstance(item, dict)
                        ],
                        check_cancelled=check_cancelled,
                        get_skill_invocations=get_skill_invocations,
                    )
                except BaseException:
                    cancel_producer()
                    if model_interrupt is not None:
                        model_interrupt.stop()
                    if emit_injected:
                        mark_loop_active(_inject_run_id, False)
                    await delivery.finish(cancel_pending_calls=True)
                    raise
                finally:
                    try:
                        if emit_injected:
                            mark_loop_active(_inject_run_id, False)
                            if emit_lifecycle:
                                await emit_lifecycle("chat_steer_available", False)
                    except BaseException:
                        cancel_producer()
                        await delivery.finish(cancel_pending_calls=True)
                        raise
                try:
                    if emit_lifecycle:
                        await emit_lifecycle("chat_delivery_phase", "settling")
                    await delivery.finish()
                except BaseException:
                    cancel_producer()
                    await delivery.finish(cancel_pending_calls=True)
                    raise
                from src.llm.context_usage import stash_run_context

                stash_run_context(
                    str(state.get("run_id") or ""), outcome.context_tokens
                )
                if outcome.approval_required:
                    pause_payload = {
                        **outcome.approval_required,
                        "servers": mcp_servers,
                        "agent_id": resolved_id,
                        "reply_label": reply_label,
                        "engine_label": outcome.engine_label,
                        "model_id": resolved_model_id,
                    }
                    return (
                        reply_label,
                        outcome.engine_label,
                        "",
                        outcome.logs,
                        None,
                        pause_payload,
                        list(outcome.files_changed or []),
                        None,
                        None,
                        False,
                    )
                return (
                    reply_label,
                    outcome.engine_label,
                    outcome.output,
                    outcome.logs,
                    None,
                    None,
                    list(outcome.files_changed or []),
                    None,
                    None,
                    False,
                )

            llm_only_logs = [
                tr(
                    "[CHAT] No MCP servers bound on this agent — using LLM text only. "
                    "Bind Local Filesystem MCP Server in Agent Manager → Module 4 to enable file tools and approval gates.",
                    "[CHAT] 此 Agent 未绑定 MCP 服务器，仅使用 LLM 文本回复。"
                    "请在 Agent Manager → Module 4 绑定 Local Filesystem MCP Server 以启用文件工具与审批门。",
                )
            ]
            system_sources = []
            system_prompt = _compose_agent_system_prompt(
                agent,
                model_name=runtime_model_name,
                model_api=model_api,
                mcp_servers_bound=False,
                run_id=run_id,
                state=state,
                permission_mode=permission_mode,
                user_turn_text=text,
                input_sources=system_sources,
                expert_snapshot=expert_snapshot,
                skill_invocations=get_skill_invocations() if get_skill_invocations else (),
            )
            # 重建后须再拼场景等 suffix（上方 1449 的拼接在这里被覆盖）
            if system_prompt_suffix.strip():
                system_prompt = (system_prompt or "") + system_prompt_suffix
                system_sources.append({"kind": "prompt_layer", "id": "suffix", "characters": len(system_prompt_suffix)})
            # Only the system prompt changed; reuse the prepared user history.
            if system_prompt:
                history = [{"role": "system", "content": system_prompt, "yunbao_input_sources": system_sources}] + [
                    item for item in history if item.get("role") != "system"
                ]

        loop = asyncio.get_running_loop()
        from src.chat_lifecycle_delivery import LifecycleDelivery
        from src.chat_runner import EngineLifecycleProjector

        provider_lifecycle = (
            EngineLifecycleProjector(emit_lifecycle) if emit_lifecycle else None
        )

        async def deliver(kind: str, payload: Any) -> None:
            if kind == "_log":
                await emit_log(payload)
            elif provider_lifecycle:
                if kind == "text_reset":
                    await provider_lifecycle.text_reset()
                else:
                    await getattr(provider_lifecycle, kind)(payload)

        if emit_lifecycle:
            await emit_lifecycle("chat_delivery_phase", "executing")
        delivery = LifecycleDelivery(
            loop=loop, emit=deliver, check_cancelled=check_cancelled,
            run_id=str(state.get("run_id") or ""),
            turn_id=execution_turn_id,
        )

        def on_log(line: str) -> None:
            if emit_log:
                delivery.submit("_log", line)

        def on_text_delta(delta: str) -> None:
            check_cancelled()
            if provider_lifecycle and delta:
                delivery.submit("text_delta", delta)

        def on_reasoning_delta(delta: str) -> None:
            check_cancelled()
            if provider_lifecycle and delta:
                delivery.submit("reasoning_delta", delta)

        def on_text_reset() -> None:
            check_cancelled()
            if provider_lifecycle:
                delivery.submit("text_reset", None)

        def on_tool_step(step: dict[str, object]) -> None:
            check_cancelled()
            if provider_lifecycle:
                delivery.submit("tool_step", step)

        route_history = history

        try:
            result = await asyncio.to_thread(
                route_engine,
                agent_name=agent_ref,
                prompt=effective_text,
                cwd=cwd,
                history=route_history,
                system_prompt=system_prompt,
                cli_session_id=cli_session_id,
                on_log=on_log if emit_log else None,
                on_text_delta=on_text_delta if emit_lifecycle else None,
                on_reasoning_delta=on_reasoning_delta if emit_lifecycle else None,
                on_tool_step=on_tool_step if emit_lifecycle else None,
                on_text_reset=on_text_reset if emit_lifecycle else None,
                run_id=state.get("run_id"),
                source=chat_source,
                session_model_id=session_model_id,
            )
        except BaseException:
            cancel_producer()
            await delivery.finish(cancel_pending_calls=True)
            raise
        try:
            if emit_lifecycle:
                await emit_lifecycle("chat_delivery_phase", "settling")
            await delivery.finish()
        except BaseException:
            cancel_producer()
            await delivery.finish(cancel_pending_calls=True)
            raise
        if provider_lifecycle:
            await provider_lifecycle.finish()
        from src.llm.context_usage import stash_run_context

        stash_run_context(str(state.get("run_id") or ""), result.context_tokens)
        return (
            reply_label,
            result.engine,
            result.output,
            llm_only_logs + result.logs,
            result.cli_session_id,
            None,
            [],
            result.raw_output,
            result.output_events,
            result.shell_recovered,
        )
    except HybridPlainChatRejected:
        raise


async def _llm_chat_reply(
    state: ClutchState,
    text: str,
    agent_id: str | None = None,
    *,
    run_id: str = "",
    execution_turn_id: str = "",
    session_model_id: str | None = None,
    cli_session_id: str | None = None,
    emit_log: Callable[[str], Awaitable[None]] | None = None,
    emit_narration: Callable[[str], Awaitable[None]] | None = None,
    emit_injected: Callable[[str, str | None, list[dict[str, Any]]], Awaitable[bool | None]] | None = None,
    emit_lifecycle: Callable[[str, Any], Awaitable[None]] | None = None,
    mcp_approved_tool: dict[str, Any] | None = None,
    mcp_resume: dict[str, Any] | None = None,
    isolate_cli_history: bool = False,
    chat_source: str = "plain_chat",
    system_prompt_suffix: str = "",
    task_note_materials: list[dict[str, Any]] | None = None,
    current_user_message_id: str | None = None,
    expert_snapshot: dict[str, Any] | None = None,
    get_skill_invocations: Callable[[], tuple[str, ...]] | None = None,
    model_snapshot: dict[str, Any] | None = None,
) -> tuple[
    str,
    str,
    str,
    list[str],
    str | None,
    dict[str, Any] | None,
    list[str],
    str | None,
    list[dict[str, Any]] | None,
    bool,
]:
    """Single success/error boundary for every Clutch-backed chat entry path."""
    from src.foreground_shell import (
        bind_foreground_context,
        get_foreground_context,
        release_foreground_context,
    )
    from src.hybrid_concurrency import HybridPlainChatRejected

    cancelled = threading.Event()
    delivery_closed = False

    def check_cancelled() -> None:
        # asyncio.to_thread cannot stop a running thread. This invocation's
        # producer must also stop before consuming another result/tool call.
        if cancelled.is_set():
            raise asyncio.CancelledError()

    def scoped_emit(emit: Callable[..., Awaitable[Any]] | None):
        if emit is None:
            return None

        async def deliver(*args: Any) -> Any:
            if not delivery_closed:
                return await emit(*args)
            return False

        return deliver

    foreground_token = bind_foreground_context({
        **(get_foreground_context() or {}), "check_cancelled": check_cancelled,
    })
    from src.flow_refine import compiler_snapshot_values
    from src.llm.router import capture_execution_model, model_execution_scope
    from src.agent_storage import BUILTIN_AGENT_ID, get_agent_by_id
    from src.agent_type import is_clutch_agent, resolve_model_for_agent
    from src.models_config import get_router

    session = _run_sessions.get(run_id) if chat_source == "flow_refine" else None
    context = (compiler_snapshot_values(session).get("execution_context") or {}) if session else {}
    pinned = (model_snapshot or (mcp_resume or {}).get("model_snapshot")
              or (mcp_approved_tool or {}).get("model_snapshot"))
    accepted = pinned or context.get("model_snapshot")
    accepted_id = accepted["id"] if accepted else context.get("model_id", "")
    try:
        with model_execution_scope(accepted_id, accepted or context.get("model_reasoning")):
            agent = get_agent_by_id(agent_id or BUILTIN_AGENT_ID)
            if is_clutch_agent(agent):
                spec, _ = resolve_model_for_agent(get_router(), agent,
                    session_model_id=pinned["id"] if pinned else session_model_id)
                if not accepted and expert_snapshot and expert_snapshot.get("profileKind") == "expert":
                    from src.llm.model_request_policy import expert_execution_defaults

                    spec, _budget = expert_execution_defaults(spec)
                accepted = capture_execution_model(spec)
                accepted_id = spec.id
        with model_execution_scope(accepted_id, accepted):
            return await _llm_chat_reply_impl(
                state,
                text,
                agent_id,
                check_cancelled=check_cancelled,
                cancel_producer=cancelled.set,
                run_id=run_id,
                execution_turn_id=execution_turn_id,
                session_model_id=accepted_id if accepted else session_model_id,
                cli_session_id=cli_session_id,
                emit_log=scoped_emit(emit_log),
                emit_narration=scoped_emit(emit_narration),
                emit_injected=scoped_emit(emit_injected),
                emit_lifecycle=scoped_emit(emit_lifecycle),
                mcp_approved_tool=mcp_approved_tool,
                mcp_resume=mcp_resume,
                isolate_cli_history=isolate_cli_history,
                chat_source=chat_source,
                system_prompt_suffix=system_prompt_suffix,
                task_note_materials=task_note_materials,
                current_user_message_id=current_user_message_id,
                expert_snapshot=expert_snapshot,
                execution_context=context,
                get_skill_invocations=get_skill_invocations,
            )
    except HybridPlainChatRejected:
        raise
    except ChatReplyRuntimeError:
        logger.info(
            "chat reply rejected run_id=%s source=%s",
            run_id or state.get("run_id") or "",
            chat_source,
            exc_info=True,
        )
        raise
    except Exception as exc:
        logger.exception(
            "chat reply runtime failed run_id=%s source=%s",
            run_id or state.get("run_id") or "",
            chat_source,
        )
        raise ChatReplyRuntimeError(
            _friendly_error_reply(exc),
            code="output_limit" if getattr(exc, "code", "") == "output_limit" else "chat_reply_failed",
        ) from exc
    finally:
        cancelled.set()
        delivery_closed = True
        release_foreground_context(foreground_token)


async def _handle_plain_chat_mcp_decision(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    decision: str,
    instructions: str = "",
    target: tuple[str, str] | None = None,
) -> ClutchState:
    from src.mcp_pending import get_pending, pop_pending

    pending = get_pending(run_id)
    if target is not None:
        _validate_human_decision_target(run_id, _get_or_create_run(run_id), target)
    if pending is None:
        return state
    _require_pending_approval_model(pending, decision)
    resume_servers = list(pending.servers)
    if not resume_servers:
        from src.agent_mcp import resolve_agent_mcp_servers
        from src.agent_storage import get_agent_by_id
        from src.workspace import get_workspace_for_run

        resume_agent = get_agent_by_id(pending.agent_id)
        resume_servers = resolve_agent_mcp_servers(
            resume_agent,
            workspace=get_workspace_for_run(run_id),
        )
    return await _get_chat_runner().resolve_approval(
        run_id,
        _WebSocketChatTransport(websocket, run_id),
        decision=decision,
        instructions=instructions,
        consume_pending=lambda: pop_pending(run_id),
        pending={
            "kind": pending.kind,
            "skill_invocations": pending.skill_invocations,
            "agent_id": pending.agent_id,
            "model_id": pending.model_id,
            "model_snapshot": pending.model_snapshot,
            "expert_snapshot": pending.expert_snapshot,
            "reply_label": pending.reply_label,
            "chat_messages": list(pending.chat_messages),
            "servers": resume_servers,
            "tool_call_id": pending.tool_call_id,
            "func_name": pending.func_name,
            "func_args": dict(pending.func_args),
            "step_idx": pending.step_idx,
            "step_id": pending.step_id,
            "logs": list(pending.logs),
            "files_changed": list(pending.files_changed),
            "html_wrapup_nudged": pending.html_wrapup_nudged,
            "answer_prefix": pending.answer_prefix,
            "output_limit_recoveries": pending.output_limit_recoveries,
        },
    )


def _interrupt_plain_chat_shell(run_id: str) -> None:
    from src.foreground_shell import stop_foreground
    from src.shell_session import get_shell_session_manager

    stop_foreground(run_id)
    get_shell_session_manager().release(run_id)


def _interrupt_workflow_run(run_id: str) -> None:
    from src.workflow_cancel import request_workflow_cancel

    request_workflow_cancel(run_id)
    _interrupt_plain_chat_shell(run_id)


async def _recover_stuck_plain_chat(run_id: str) -> None:
    from src.runtime_config import runtime_mode

    state = _get_or_create_run(run_id)
    if state.get("workflow_id"):
        return
    if state["status"] != "running":
        return
    log_line = stamp_log_line(
        tagged(
            TAG_WORKFLOW,
            "[HYBRID] Recovered plain chat after WebSocket disconnect.",
        )
    )
    logs = list(state["terminal_logs"]) + [log_line]
    patch: dict[str, Any] = {"status": "idle", "terminal_logs": logs}
    if runtime_mode() == "hybrid":
        patch["shell_session_status"] = "ready"
    state = _merge_patch(state, patch)
    _commit_run_state(run_id, state)
    _touch_session(run_id, status=state["status"])


async def _apply_hybrid_plain_chat_rejection(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    *,
    code: str,
    keep_running: bool = False,
) -> ClutchState:
    from src.hybrid_audit_log import append_hybrid_rejection_audit
    from src.hybrid_concurrency import (
        hybrid_rejection_message,
        shell_session_status_for_rejection,
    )
    from src.runtime_config import runtime_mode

    user_text = hybrid_rejection_message(code)
    log_line = f"[HYBRID] rejected ({code}): {user_text}"
    append_hybrid_rejection_audit(run_id=run_id, reason=code, message=user_text)

    logs = list(state["terminal_logs"]) + [stamp_log_line(log_line)]
    patch: dict[str, Any] = {
        "terminal_logs": logs,
    }
    if runtime_mode() == "hybrid":
        patch["shell_session_status"] = shell_session_status_for_rejection(code)
    if not keep_running:
        from src.chat_runner import RunnerLifecycleEvents

        patch.update(RunnerLifecycleEvents.reset_state_patch_for_state(state))
        patch["status"] = "idle"
    state = _merge_patch(state, patch)
    _commit_run_state(run_id, state)
    _touch_session(run_id, status=state["status"])
    # The committed run snapshot is the rendering barrier.  Notifications are
    # evidence about that snapshot and must never race ahead of it in the
    # WebView, otherwise the UI can briefly render stale live blocks/status.
    await _notify_run_state(websocket, run_id, state, patch)
    await _send_error_event(websocket, run_id, code=code, message=user_text)
    await _send_log_event(websocket, run_id, log_line, node_id="")
    return state


class _NullWebSocket:
    """Placeholder when resuming a pool-queued turn after the client disconnected."""

    async def send_text(self, _data: str) -> None:
        return


async def _refresh_pool_queued_run_states() -> None:
    from src.plain_chat_pool_queue import iter_queued_run_ids, pool_queue_state_patch

    for run_id in iter_queued_run_ids():
        state = _get_or_create_run(run_id)
        if state.get("shell_session_status") != "queued_pool":
            continue
        patch = pool_queue_state_patch(run_id)
        state = _merge_patch(state, patch)
        _run_states[run_id] = state
        _commit_run_state(run_id, state)
        from src.plain_chat_pool_queue import get_plain_chat_ws

        websocket = get_plain_chat_ws(run_id)
        if websocket is not None:
            await _notify_run_state(websocket, run_id, state, patch)


async def _apply_pool_full_queue(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    *,
    request: "ChatTurnRequest",
) -> ClutchState:
    from src.hybrid_concurrency import shell_session_status_for_pool_queue
    from src.plain_chat_pool_queue import (
        PoolQueuedTurn,
        clear_pool_queue_state_patch,
        enqueue_turn,
        pool_queue_state_patch,
        schedule_pool_drain,
    )
    from src.runtime_config import runtime_mode

    accepted = _get_chat_runner().retain_pool_request(request)
    state = _get_or_create_run(run_id)
    pending = enqueue_turn(PoolQueuedTurn(run_id, accepted.client_message_id))
    log_line = stamp_log_line(
        tagged(
            TAG_WORKFLOW,
            f"[HYBRID] queued waiting for shell pool ({pending} pending globally)",
        )
    )
    logs = list(state["terminal_logs"]) + [log_line]
    patch: dict[str, Any] = {
        "terminal_logs": logs,
        "status": "running",
        "pending_chat_queue": state["pending_chat_queue"],
    }
    if runtime_mode() == "hybrid":
        patch["shell_session_status"] = shell_session_status_for_pool_queue()
        patch.update(pool_queue_state_patch(run_id))
    state = _merge_patch(state, patch)
    _commit_run_state(run_id, state)
    await _notify_run_state(websocket, run_id, state, patch)
    await _send_log_event(websocket, run_id, log_line, node_id="")
    await schedule_pool_drain()
    return state


async def _resume_pool_queued_turn(
    item: "PoolQueuedTurn",
    websocket: WebSocket | None,
) -> None:
    from src.plain_chat_pool_queue import PoolQueuedTurn
    from src.run_state_store import sync_run_state_from_disk

    assert isinstance(item, PoolQueuedTurn)
    run_id = item.run_id
    ws: WebSocket = websocket if websocket is not None else _NullWebSocket()  # type: ignore[assignment]
    state = sync_run_state_from_disk(run_id, _get_or_create_run(run_id))
    _run_states[run_id] = state
    request = _get_chat_runner().pool_resume_request(run_id, item.client_message_id)
    if request is None:
        return
    await _handle_plain_chat(
        ws,
        run_id,
        state,
        request.text,
        resume_after_pool_queue=True,
        accepted_request=request,
    )


# 云宝定制（刘海联动）：工作台主窗口是否聚焦。前端 blur/focus 上报（/api/workstation/focus）。
# 完成时只在窗口失焦（用户看不到回复）才让刘海弹"AI 回复摘要卡片"，对齐云宝门控。
_workstation_focus_state: dict[str, bool] = {"focused": True}


def _companion_model_label(
    agent: dict[str, Any] | None, session_model_id: str | None
) -> str:
    """解析当前对话模型的展示名，用于内嵌桌宠刘海显示（尽力而为，失败返回空串）。"""
    try:
        from src.agent_type import is_clutch_agent, resolve_model_for_agent
        from src.models_config import get_router

        clutch = agent is None or is_clutch_agent(agent)
        if agent is not None and not clutch:
            return str(agent.get("name", ""))
        router = get_router()
        model, _ = resolve_model_for_agent(
            router, agent, session_model_id=session_model_id if clutch else None
        )
        return str(getattr(model, "name", "") or "")
    except Exception:
        return ""


def _companion_engine_mode(agent: dict[str, Any] | None) -> str:
    """把工作台 agent 引擎映射到内嵌桌宠灵动岛的 mode rawValue。

    继承云宝**多引擎**灵动岛渲染（modeName/modelLabel/modeTint 均 switch 此 mode），
    而非锁死单一引擎。未知引擎兜底 direct_api（在线 AI，与云宝默认引擎一致）。
    """
    try:
        from src.agent_type import agent_type_from_record

        t = agent_type_from_record(agent) if agent else "clutch"
    except Exception:
        t = "clutch"
    return {
        "clutch": "direct_api",  # 默认 opencode/在线 AI（与云宝默认引擎一致）
        "opencode-cli": "direct_api",
        "claude-cli": "claude_code",
        "codex-cli": "codex",
    }.get(t, "direct_api")


def _bridge_companion_activity(
    *, run_id: str, turn_id: str, outcome: str,
    model: str | None, engine: str | None, running: bool,
    other_running: bool = False, summary: str | None = None,
    progress: dict[str, Any] | None = None,
) -> None:
    """Notify the embedded companion of confirmed activity only.

    The hook interface also accepts model, engine and summary. None belong
    in the desktop progress file or a passive notification.
    """
    import sys

    if sys.platform != "darwin":
        return
    try:
        from src.storage_helper import get_storage_dir

        # IPC 桥落工作台命名空间（与桌宠 CompanionStorage.root=get_storage_dir()/companion 两头对齐），零 ~/.ctyunpet
        activity = get_storage_dir() / "companion" / "workstation-activity.json"
        activity.parent.mkdir(parents=True, exist_ok=True)
        payload: dict[str, Any] = {
            "running": running, "runId": run_id, "turnId": turn_id,
            "outcome": outcome,
            "workstationRunning": running or other_running,
        }
        if running and progress:
            payload["progress"] = progress
        tmp = activity.with_name("workstation-activity.json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        tmp.replace(activity)  # 原子替换，避免桌宠读到半截
        import ctypes

        libc = ctypes.CDLL("libSystem.dylib")
        libc.notify_post.argtypes = [ctypes.c_char_p]
        libc.notify_post.restype = ctypes.c_int
        result = libc.notify_post(b"com.ctyun.yunbao.activity")
        if isinstance(result, int) and result:
            logger.warning("companion activity notification failed (status=%s)", result)
    except (OSError, AttributeError, TypeError, ValueError) as error:
        logger.warning("companion activity unavailable (%s)", type(error).__name__)


def _plain_chat_conversation_scope(run_id: str) -> str:
    from src.run_history import is_note_companion_record, list_runs

    record = next(
        (row for row in list_runs() if str(row.get("run_id") or "") == run_id),
        None,
    )
    return "note_companion" if is_note_companion_record(record) else "task"


def _schedule_long_term_memory_update(messages: list[str]) -> None:
    from src.user_memory import update_from_messages

    asyncio.create_task(asyncio.to_thread(update_from_messages, messages))


def _yunbao_chat_hooks():
    """Build bridges lazily so tests can replace the existing main helpers."""
    from src.yunbao_chat_hooks import YunbaoChatHooks

    return YunbaoChatHooks(
        persist_state=lambda run_id, state: _commit_run_state(run_id, state),
        persist_stream_state=lambda run_id, state: _runtime_checkpoint_run_state(
            run_id, state
        ),
        touch_session=lambda run_id, **fields: _touch_session(run_id, **fields),
        invalidate_graph=lambda _run_id: None,
        update_long_term_memory=_schedule_long_term_memory_update,
        bridge_activity=lambda **payload: _bridge_companion_activity(**payload),
        conversation_scope=_plain_chat_conversation_scope,
    )


async def _plain_chat_system_suffix(
    *,
    run_id: str,
    agent: dict[str, Any] | None,
    scenario: str | None,
    continue_from: str | None,
    handoff_summary: str | None,
    goal_objective: str | None,
) -> str:
    continuation_suffix = ""
    if handoff_summary:
        from src.agent_type import is_clutch_agent
        from src.continuation import build_handoff_injection
        from src.handoff_core import coerce_package

        if not is_clutch_agent(agent):
            from src.run_history import list_runs

            record = next(
                (row for row in list_runs() if row.get("run_id") == run_id),
                {},
            )
            package = coerce_package(str(record.get("handoff_summary") or ""))
            handoff_file = (
                str((package.refs or {}).get("handoff_file") or "") if package else ""
            )
            engineering = (
                (package.summary.get("engineering") or "").strip() if package else ""
            )
            if handoff_file:
                continuation_suffix = (
                    "# 任务交接（你从上一棒接手）\n"
                    "本任务是上一棒交接过来的。请先用你的文件工具阅读交接书 "
                    f"@{handoff_file}（含任务目标与要求/计划/进度/结论/注意事项全文，"
                    "干活中可反复回读）。\n"
                )
                if engineering:
                    continuation_suffix += (
                        "## 工程上下文（文件/命令/约定/环境）\n" f"{engineering}\n"
                    )
            else:
                continuation_suffix = build_handoff_injection(handoff_summary)
        else:
            continuation_suffix = build_handoff_injection(handoff_summary)
    elif continue_from:
        from src.continuation import build_continuation_context

        continuation_suffix = await asyncio.to_thread(
            build_continuation_context,
            continue_from,
        )
    from src.code_diagnostics import (
        format_diagnostics_for_prompt,
        pop_pending_diagnostics,
    )

    diagnostics_suffix = format_diagnostics_for_prompt(pop_pending_diagnostics(run_id))
    goal_suffix = ""
    if goal_objective and goal_objective.strip():
        objective = goal_objective.strip()
        goal_suffix = (
            "# 当前持续目标\n"
            f"目标：{objective}\n"
            "这是用户在目标模式中明确设定的当前目标。请持续推进，而不是只回答一次；"
            "进度发生变化时使用 goal_write 更新同一份目标状态，完成时将 done 设为 true。"
        )
    return "\n\n".join(
        block
        for block in (
            _scenario_prompt_suffix(scenario),
            continuation_suffix,
            diagnostics_suffix,
            goal_suffix,
        )
        if block
    )


def _capture_chat_execution_model(request):
    from src.agent_storage import BUILTIN_AGENT_ID, get_agent_by_id
    from src.agent_type import is_clutch_agent, resolve_model_for_agent
    from src.models_config import get_router
    from src.llm.router import capture_execution_model

    agent = get_agent_by_id(request.agent_id or BUILTIN_AGENT_ID)
    if not is_clutch_agent(agent):
        return None
    spec, _ = resolve_model_for_agent(get_router(), agent, session_model_id=request.model_id)
    if request.expert_snapshot and request.expert_snapshot.get("profileKind") == "expert":
        from src.llm.model_request_policy import expert_execution_defaults

        spec, _budget = expert_execution_defaults(spec)
    return capture_execution_model(spec)


async def _execute_chat_runner_turn(request, state, events):
    from src.agent_storage import BUILTIN_AGENT_ID, get_agent_by_id
    from src.chat_runner import ChatExecutionResult
    from src.mcp_pending import McpPendingApproval, store_pending
    from src.state import (
        cli_session_patch,
        read_cli_session_agent_id,
        read_cli_session_id,
    )

    resolved_id = (request.agent_id or "").strip() or BUILTIN_AGENT_ID
    agent = get_agent_by_id(resolved_id)
    active_agent = str(agent.get("name", "云宝助手")) if agent else "云宝助手"
    if request.expert_snapshot is not None:
        active_agent = str(request.expert_snapshot["name"])
    await events.active_agent(active_agent)
    stored_session_id = read_cli_session_id(state) or None
    stored_session_agent = read_cli_session_agent_id(state)
    if stored_session_agent and stored_session_agent != resolved_id:
        stored_session_id = None

    async def emit_log(_line: str) -> None:
        return None

    async def emit_injected(
        text: str,
        client_message_id: str | None,
        materials: list[dict[str, Any]],
    ) -> bool:
        return await events.injected(
            text, client_message_id, materials, require_queued=True,
        )

    suffix = await _plain_chat_system_suffix(
        run_id=request.run_id,
        agent=agent,
        scenario=request.scenario,
        continue_from=request.continue_from,
        handoff_summary=request.handoff_summary,
        goal_objective=request.goal_objective,
    )
    resume = request.approval_resume or {}

    def current_skill_invocations() -> tuple[str, ...]:
        active = _get_chat_runner().active_skill_invocations(request.run_id)
        return request.skill_invocations if active is None else active

    result = await _llm_chat_reply(
        state,
        request.text,
        agent_id=resolved_id,
        run_id=request.run_id,
        session_model_id=request.model_id,
        cli_session_id=stored_session_id,
        emit_log=emit_log,
        emit_injected=emit_injected,
        task_note_materials=request.task_note_materials,
        emit_lifecycle=events.emit,
        execution_turn_id=events.turn_id,
        mcp_approved_tool=resume.get("approved_tool"),
        mcp_resume=resume.get("mcp_resume"),
        system_prompt_suffix=suffix,
        expert_snapshot=request.expert_snapshot,
        get_skill_invocations=current_skill_invocations,
    )
    (
        model_name,
        runtime_engine,
        reply_text,
        route_logs,
        cli_session_id,
        mcp_pause,
        files_changed,
        raw_output,
        output_events,
        shell_recovered,
    ) = result

    if mcp_pause:
        active_skill_invocations = _get_chat_runner().active_skill_invocations(
            request.run_id,
        )
        store_pending(
            request.run_id,
            McpPendingApproval(
                agent_id=resolved_id,
                reply_label=model_name,
                model_id=str(mcp_pause.get("model_id") or request.model_id or "") or None,
                model_snapshot=mcp_pause.get("model_snapshot") or request.model_snapshot,
                chat_messages=list(mcp_pause["chat_messages"]),
                servers=list(mcp_pause["servers"]),
                tool_call_id=str(mcp_pause["tool_call_id"]),
                func_name=str(mcp_pause["func_name"]),
                func_args=dict(mcp_pause.get("func_args") or {}),
                step_idx=int(mcp_pause.get("step_idx", 0)),
                files_changed=list(mcp_pause.get("files_changed") or []),
                html_wrapup_nudged=bool(mcp_pause.get("html_wrapup_nudged")),
                answer_prefix=str(mcp_pause.get("answer_prefix", "")),
                output_limit_recoveries=int(mcp_pause.get("output_limit_recoveries", 0)),
                logs=list(route_logs),
                kind=str(mcp_pause.get("kind") or ""),
                step_id=str(mcp_pause.get("step_id") or ""),
                expert_snapshot=request.expert_snapshot,
                skill_invocations=(
                    request.skill_invocations if active_skill_invocations is None
                    else active_skill_invocations
                ),
            ),
        )
        return ChatExecutionResult(
            reply_text="",
            agent_label=model_name,
            runtime_engine=runtime_engine,
            logs=tuple(route_logs),
            files_changed=tuple(files_changed),
            approval_required={
                "kind": str(mcp_pause.get("kind") or ""),
                "tool_call_id": str(mcp_pause["tool_call_id"]),
                "func_name": str(mcp_pause["func_name"]),
                "func_args": dict(mcp_pause.get("func_args") or {}),
                "step_id": str(mcp_pause.get("step_id") or ""),
            },
            state_patch={"active_agent": active_agent},
        )

    reply_text = _ensure_visible_reply(reply_text)
    from src.deliverable_contract import verify_agent_deliverables

    deliverable_verification = verify_agent_deliverables(
        request.expert_snapshot if request.expert_snapshot is not None else agent,
        workspace_path=request.workspace_path,
    )
    assistant_blocks: tuple[dict[str, Any], ...] = ()
    deliverable_failed = bool(
        deliverable_verification and not deliverable_verification.passed
    )
    if deliverable_failed and deliverable_verification is not None:
        missing = ", ".join(deliverable_verification.missing)
        reply_text = (
            f"{reply_text.rstrip()}\n\n" f"未完成：必需交付物仍缺失（{missing}）。"
        )
        assistant_blocks = (
            {
                "kind": "verification",
                "suffix": "verification",
                "payload": deliverable_verification.report,
            },
        )
    final_messages = list(state.get("messages") or []) + [
        {"agent": model_name, "text": reply_text}
    ]
    from src.llm.context_usage import (
        context_window_for,
        estimate_context_tokens,
        pop_run_context,
        pop_run_window,
    )

    context_used = pop_run_context(request.run_id)
    if context_used is None:
        context_used = estimate_context_tokens(
            [str(message.get("text") or "") for message in final_messages]
        )
    context_window = pop_run_window(request.run_id) or context_window_for(model_name)
    log_line = f"[CHAT] {model_name} via {runtime_engine}: {len(reply_text)} chars"
    state_patch: dict[str, Any] = {
        "active_agent": active_agent,
        "terminal_logs": _append_terminal_logs(
            list(state.get("terminal_logs") or []),
            route_logs,
            log_line,
            streamed=False,
        ),
        "engine_mode": _companion_engine_mode(agent),
        "context_used": context_used,
        "context_window": context_window,
        **_token_patch_turn(state, user_text=request.text, assistant_text=reply_text),
    }
    from src.run_control import should_offer_continue

    if should_offer_continue(reply_text):
        state_patch["awaiting_continue"] = True
    if deliverable_failed:
        state_patch["status"] = "failed"
    if cli_session_id:
        state_patch.update(cli_session_patch(cli_session_id, resolved_id))
    elif stored_session_agent and stored_session_agent != resolved_id:
        state_patch.update(cli_session_patch(None, ""))
    if shell_recovered:
        state_patch["shell_session_status"] = "recovering"
    elif runtime_engine and "Hybrid" in runtime_engine:
        from src.plain_chat_pool_queue import clear_pool_queue_state_patch

        state_patch["shell_session_status"] = "ready"
        state_patch.update(clear_pool_queue_state_patch())
    return ChatExecutionResult(
        reply_text=reply_text,
        agent_label=model_name,
        runtime_engine=runtime_engine,
        logs=tuple([*route_logs, log_line]),
        files_changed=tuple(files_changed),
        raw_output=raw_output,
        output_events=tuple(output_events or []),
        cli_session_id=cli_session_id,
        shell_recovered=shell_recovered,
        state_patch=state_patch,
        assistant_blocks=assistant_blocks,
    )


async def _finalize_chat_runner_state(
    run_id: str,
    state: dict[str, Any],
    model_id: str | None,
) -> dict[str, Any]:
    from src.compaction import compact_run_messages, should_compact

    if should_compact(state):
        return dict(await compact_run_messages(run_id, state, model_id=model_id or ""))
    return state


async def _interrupt_run_and_task_records(run_id: str) -> None:
    from src.task_notes_service import cancel_note_update

    cancel_note_update(run_id)
    await asyncio.to_thread(
        _interrupt_workflow_run if _get_or_create_run(run_id).get("workflow_id")
        else _interrupt_plain_chat_shell, run_id,
    )


def _create_chat_runner():
    from src.chat_runner import ChatRunner, ChatRunnerDependencies
    from src.workspace import get_workspace_for_run
    from src.task_notes_store import refresh_progress
    from src.task_notes_service import check_note_watch, interrupt_automatic_note_update

    def observe_stable_turn(run_id, state):
        from src.models_config import get_router
        from src.session_guard import raise_if_session_frozen
        from src.task_notes import TaskNoteError

        def still_idle():
            raise_if_session_frozen(run_id)
            if not _get_chat_runner().can_observe(run_id):
                raise TaskNoteError("UPDATE_IN_PROGRESS", "主任务已有新执行，旧检查不再保存", 409)

        check_note_watch(state, router_factory=get_router, check_current=still_idle)

    return ChatRunner(
        ChatRunnerDependencies(
            capture_model=_capture_chat_execution_model,
            load_state=lambda run_id: dict(_get_or_create_run(run_id)),
            store_state=lambda run_id, state: _run_states.__setitem__(run_id, state),
            execute=_execute_chat_runner_turn,
            hooks=_yunbao_chat_hooks(),
            resolve_workspace=lambda run_id: dict(get_workspace_for_run(run_id) or {}),
            conversation_scope=_plain_chat_conversation_scope,
            finalize_state=_finalize_chat_runner_state,
            interrupt=_interrupt_run_and_task_records,
            checkpoint_progress=refresh_progress,
            before_turn=interrupt_automatic_note_update,
            after_turn=observe_stable_turn,
        )
    )


_chat_runner = None


def _get_chat_runner():
    global _chat_runner
    if _chat_runner is None:
        _chat_runner = _create_chat_runner()
    return _chat_runner


from src.chat_runtime_registry import configure_chat_runner_provider

async def _drain_submitted_chat(run_id: str) -> None:
    """Resume accepted input through the same entry even without a WebView."""
    from src.plain_chat_pool_queue import get_plain_chat_ws

    request = _get_chat_runner().next_queued_request(run_id)
    if request is not None:
        websocket = get_plain_chat_ws(run_id) or _NullWebSocket()
        await _handle_plain_chat(websocket, run_id, _get_or_create_run(run_id), request.text,
                                 accepted_request=request)


configure_chat_runner_provider(_get_chat_runner, drain=_drain_submitted_chat)


class _WebSocketChatTransport:
    def __init__(self, websocket: WebSocket, run_id: str) -> None:
        self.websocket = websocket
        self.run_id = run_id

    def _live_websocket(self) -> WebSocket:
        """Return the latest WebView connection for this persisted run.

        Runner tasks intentionally outlive a closed Notes/main window.  If the
        user reopens the run, subsequent live events must move to the new
        socket instead of being discarded against the stale transport.
        """
        from src.plain_chat_pool_queue import get_plain_chat_ws

        current = get_plain_chat_ws(self.run_id)
        return current if current is not None else self.websocket

    async def state_patch(self, patch: dict[str, Any]) -> None:
        websocket = self._live_websocket()
        await _try_ws_notify(
            _notify_run_state(
                websocket,
                self.run_id,
                _get_or_create_run(self.run_id),
                patch,
            ),
            run_id=self.run_id,
            what="state_patch",
        )

    async def message(self, message: dict[str, Any]) -> None:
        websocket = self._live_websocket()
        await _try_ws_notify(
            _send_message_event(websocket, self.run_id, message, ""),
            run_id=self.run_id,
            what="message",
        )

    async def log(self, line: str) -> None:
        websocket = self._live_websocket()
        await _try_ws_notify(
            _send_log_event(websocket, self.run_id, line, node_id=""),
            run_id=self.run_id,
            what="log",
        )

    async def human_required(self, payload: dict[str, Any]) -> None:
        func_name = str(payload.get("func_name") or "tool")
        websocket = self._live_websocket()
        await _try_ws_notify(
            _send_human_required(
                websocket,
                self.run_id,
                node_id="",
                prompt=tr(
                    f"Approve MCP tool call: {func_name}",
                    f"请审批 MCP 工具调用：{func_name}",
                ),
            ),
            run_id=self.run_id,
            what="human_required",
        )

    async def error(self, *, code: str, message: str) -> None:
        websocket = self._live_websocket()
        await _try_ws_notify(
            _send_error_event(
                websocket,
                self.run_id,
                code=code,
                message=message,
            ),
            run_id=self.run_id,
            what="error",
        )

    async def hybrid_execution(
        self,
        message_id: str,
        raw_output: str | None,
        output_events: list[dict[str, Any]],
    ) -> None:
        websocket = self._live_websocket()
        await _try_ws_notify(
            _send_hybrid_execution_event(
                websocket,
                self.run_id,
                message_id=message_id,
                raw_output=raw_output,
                output_events=output_events,
            ),
            run_id=self.run_id,
            what="hybrid_execution",
        )

    async def files_changed(self, files: list[str]) -> None:
        websocket = self._live_websocket()
        await _try_ws_notify(
            _notify_workspace_files_changed(websocket, self.run_id, files),
            run_id=self.run_id,
            what="file_changed",
        )


async def _handle_plain_chat(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    text: str,
    agent_id: str | None = None,
    session_model_id: str | None = None,
    client_message_id: str | None = None,
    *,
    resume_after_pool_queue: bool = False,
    user_persisted: bool = False,
    scenario: str | None = None,
    continue_from: str | None = None,
    handoff_summary: str | None = None,
    goal_objective: str | None = None,
    task_note_materials: list[dict[str, Any]] | None = None,
    expert_snapshot: dict[str, Any] | None = None,
    expert_selection: dict[str, Any] | None = None,
    skill_invocations: object = None,
    continuation: bool = False,
    queued_message_id: str | None = None,
    accepted_request: "ChatTurnRequest | None" = None,
) -> ClutchState:
    from dataclasses import replace

    from src.agent_storage import get_agent_by_id
    from src.chat_runner import ChatTurnRequest, ContinuationUnavailableError, ExpertSelectionError, PoolAdmissionRequired
    from src.agent_skills import SkillInvocationError

    activity_agent = get_agent_by_id(agent_id) if agent_id else None
    request = accepted_request or ChatTurnRequest(
        run_id=run_id,
        text=text,
        agent_id=agent_id,
        expert_snapshot=expert_snapshot,
        model_id=session_model_id,
        client_message_id=client_message_id,
        scenario=scenario,
        continue_from=continue_from,
        handoff_summary=handoff_summary,
        goal_objective=goal_objective,
        task_note_materials=normalize_task_note_materials(task_note_materials),
        persist_user=not (user_persisted or resume_after_pool_queue),
        pool_resume=resume_after_pool_queue,
        activity_model=_companion_model_label(activity_agent, session_model_id),
        activity_engine=_companion_engine_mode(activity_agent),
    )
    try:
        if continuation:
            resumed = _get_chat_runner().prepare_continuation(request, queued_message_id)
            if resumed is None:
                return _get_or_create_run(run_id)
            request = resumed
        if expert_selection is not None:
            request = _get_chat_runner().accept_expert_role(request, expert_selection)
        if resume_after_pool_queue:
            if accepted_request is None:
                request = replace(request, skill_invocations=tuple(skill_invocations or ()))
        else:
            request = _get_chat_runner().accept_user_skill_invocations(
                request, skill_invocations,
            )
        return await _get_chat_runner().run_turn(
            request,
            _WebSocketChatTransport(websocket, run_id),
        )
    except Exception as exc:
        from src.hybrid_concurrency import HybridPlainChatRejected

        if isinstance(exc, ContinuationUnavailableError):
            await _send_error_event(websocket, run_id, code="continue_unavailable",
                                    message=str(exc), request_id=client_message_id)
            return _get_or_create_run(run_id)
        if isinstance(exc, ExpertSelectionError):
            await _send_error_event(websocket, run_id, code="expert_unavailable",
                                    message=str(exc), request_id=client_message_id)
            return _get_or_create_run(run_id)
        if isinstance(exc, SkillInvocationError):
            await _send_error_event(
                websocket, run_id, code="skill_unavailable",
                message=str(exc), request_id=client_message_id,
            )
            return _get_or_create_run(run_id)
        if not isinstance(exc, HybridPlainChatRejected):
            raise
        current = _get_or_create_run(run_id)
        if exc.code == "pool_full":
            return await _apply_pool_full_queue(
                websocket,
                run_id,
                current,
                request=exc.request if isinstance(exc, PoolAdmissionRequired) else request,
            )
        return await _apply_hybrid_plain_chat_rejection(
            websocket,
            run_id,
            current,
            code=exc.code,
            keep_running=exc.code == "session_busy",
        )


async def _commit_flow_refine_and_continue(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
) -> ClutchState:
    from src.flow_refine import continue_workflow_after_refine
    from src.workflow_projection import project_graph_to_clutch
    from src.workflow_runtime import (
        clear_workflow_step_callback,
        register_workflow_step_callback,
    )

    session = _run_sessions.get(run_id)
    node_id = str(
        state.get("refining_node_id") or state.get("active_node_id") or ""
    ).strip()
    output = str(state.get("refine_draft_output") or "")
    if not output.strip() and session:
        values = session.compiled.get_state(session.config).values or {}
        output = (values.get("node_outputs") or {}).get(node_id, "")
    if not session or not node_id or not output.strip():
        message = tr(
            "Cannot continue: @ an agent with feedback first.",
            "无法继续：请先 @ Agent 给出修改意见。",
        )
        await _send_error_event(
            websocket,
            run_id,
            code="flow_refine_missing_feedback",
            message=message,
        )
        return state

    def continue_owned() -> dict[str, Any]:
        from src.workflow_cancel import WorkflowCancelled, is_workflow_cancelled
        from src.workflow_runtime import WorkflowBusyError

        lock = _workflow_command_locks.setdefault(run_id, threading.Lock())
        if not lock.acquire(blocking=False):
            raise WorkflowBusyError("工作流仍在收尾，请稍后继续。")
        try:
            if is_workflow_cancelled(run_id):
                raise WorkflowCancelled()
            register_workflow_step_callback(
                run_id, lambda patch: _apply_workflow_step_patch(run_id, patch)
            )
            return continue_workflow_after_refine(
                session, node_id=node_id, node_output=output,
                task_messages=list(state["messages"]),
            )
        finally:
            # Cancelling an await does not stop its synchronous graph thread.
            # Retain the existing lock/callback until that worker really exits.
            clear_workflow_step_callback(run_id)
            lock.release()

    graph_result = await asyncio.to_thread(continue_owned)
    graph_result["human_checkpoint_id"] = _workflow_human_checkpoint_id(run_id) if graph_result["status"] == "awaiting_human" else ""

    _emit_workflow_graph_tail(run_id, graph_result)
    state = _get_or_create_run(run_id)
    workflow, _ = resolve_workflow(str(state.get("workflow_id") or ""))
    base_patch = project_graph_to_clutch(
        state,
        graph_result,
        workflow=workflow,
        instruction=str(state.get("current_instruction") or ""),
        include_logs=False,
    )
    patch: dict[str, Any] = {
        **base_patch,
        "refining_node_id": "",
        "refine_draft_output": "",
        "refine_agent_id": "",
    }
    state = _merge_patch(state, patch)
    _commit_run_state(run_id, state)
    _touch_session(run_id, status=state["status"])
    await _notify_run_state(websocket, run_id, state, patch)
    if state["status"] == "awaiting_human" and not state.get("approval_required"):
        await _send_human_required(
            websocket,
            run_id,
            node_id=state["active_node_id"],
            prompt=tr(
                "Checks failed, waiting for human confirmation.",
                "检查未通过，等待人工确认。",
            ),
        )
    return state


async def _pause_flow_refine_approval(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    *,
    resolved_id: str,
    model_name: str,
    active_agent: str,
    refining_node_id: str,
    mcp_pause: dict[str, Any],
    route_logs: list[str],
    streamed_logs: bool,
) -> ClutchState:
    from src.chat_runner import _approval_pause_message
    from src.mcp_pending import McpPendingApproval, store_pending

    store_pending(
        run_id,
        McpPendingApproval(
            agent_id=resolved_id,
            reply_label=model_name,
            model_id=str(mcp_pause.get("model_id") or "") or None,
            model_snapshot=mcp_pause.get("model_snapshot"),
            chat_messages=list(mcp_pause["chat_messages"]),
            servers=list(mcp_pause["servers"]),
            tool_call_id=str(mcp_pause["tool_call_id"]),
            func_name=str(mcp_pause["func_name"]),
            func_args=dict(mcp_pause.get("func_args") or {}),
            step_idx=int(mcp_pause.get("step_idx", 0)),
            files_changed=list(mcp_pause.get("files_changed") or []),
            html_wrapup_nudged=bool(mcp_pause.get("html_wrapup_nudged")),
            answer_prefix=str(mcp_pause.get("answer_prefix", "")),
            output_limit_recoveries=int(mcp_pause.get("output_limit_recoveries", 0)),
            logs=list(route_logs),
            kind=str(mcp_pause.get("kind") or ""),
            step_id=str(mcp_pause.get("step_id") or ""),
            source="flow_refine",
        ),
    )
    gate_line = f"[CHAT] Awaiting approval for MCP tool: {mcp_pause['func_name']}"
    approval = {
        "kind": str(mcp_pause.get("kind") or ""),
        "tool_call_id": str(mcp_pause["tool_call_id"]),
        "func_name": str(mcp_pause["func_name"]),
        "func_args": dict(mcp_pause.get("func_args") or {}),
        "step_id": str(mcp_pause.get("step_id") or ""),
    }
    pause_message = _approval_pause_message(approval, model_name)
    pause_messages = list(state["messages"])
    if pause_message is not None:
        pause_messages.append(pause_message)
    pause_logs = _append_terminal_logs(
        list(state["terminal_logs"]),
        route_logs,
        gate_line,
        streamed=streamed_logs,
    )
    pause_patch: dict[str, Any] = {
        "messages": pause_messages,
        "terminal_logs": pause_logs,
        "status": "awaiting_human",
        "active_agent": active_agent,
        "approval_required": approval,
    }
    state = _merge_patch(state, pause_patch)
    _commit_run_state(run_id, state)
    await _notify_run_state(websocket, run_id, state, pause_patch)
    if pause_message is not None:
        await _send_message_event(
            websocket,
            run_id,
            pause_message,
            refining_node_id,
        )
    if not streamed_logs:
        for log in route_logs:
            await _send_log_event(
                websocket,
                run_id,
                log,
                node_id=refining_node_id,
            )
    await _send_log_event(
        websocket,
        run_id,
        gate_line,
        node_id=refining_node_id,
    )
    return state


async def _apply_flow_refine_runtime_failure(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    *,
    lifecycle,
    agent_label: str,
    refining_node_id: str,
    error: ChatReplyRuntimeError,
) -> ClutchState:
    """Project a failed refine turn without inventing assistant prose."""
    from src.chat_runner import RunnerLifecycleEvents

    sealed_fields = lifecycle.interrupted_message_fields(
        state, str(error), lifecycle="failed", code="flow_refine_failed", error=error
    )
    evidence = _chat_message(
        agent_label,
        "",
        msg_id=f"agent_{uuid.uuid4().hex[:8]}",
        status="FAILED",
    )
    evidence.update(sealed_fields)
    evidence = attach_semantic_message_blocks(evidence, lifecycle="failed")
    messages = list(state.get("messages") or [])
    if sealed_fields:
        messages.append(evidence)
    failure_patch: dict[str, Any] = {
        "messages": messages,
        "status": "refining",
        "approval_required": None,
        "foreground_shell": None,
        **RunnerLifecycleEvents.reset_state_patch(lifecycle.turn_id),
    }
    sealed_files = [str(item) for item in evidence.get("filesChanged") or []]
    if sealed_files:
        failure_patch["changed_files"] = list(
            dict.fromkeys([*state.get("changed_files", []), *sealed_files])
        )
    state = _merge_patch(state, failure_patch)
    _commit_run_state(run_id, state)
    await _notify_run_state(websocket, run_id, state, failure_patch)
    if sealed_fields:
        await _send_message_event(
            websocket,
            run_id,
            evidence,
            refining_node_id,
        )
    if sealed_files:
        await _notify_workspace_files_changed(
            websocket,
            run_id,
            sealed_files,
            node_id=refining_node_id,
        )
    await _send_error_event(
        websocket,
        run_id,
        code="flow_refine_failed",
        message=str(error),
    )
    return state


async def _handle_flow_refine_mcp_decision(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    decision: str,
    instructions: str = "",
    target: tuple[str, str] | None = None,
) -> ClutchState:
    """Resume a refine turn through the same Runner lifecycle that paused it."""
    from src.chat_runner import (
        ChatRunner,
        RunnerLifecycleEvents,
        project_approval_decision,
    )
    from src.mcp_pending import (
        get_pending,
        pop_pending,
        record_mcp_approval,
    )

    pending = get_pending(run_id)
    if target is not None:
        _validate_human_decision_target(run_id, _get_or_create_run(run_id), target)
    if pending is None or pending.source != "flow_refine":
        return state
    _require_pending_approval_model(pending, decision)

    resume_servers = list(pending.servers)
    if not resume_servers:
        from src.agent_mcp import resolve_agent_mcp_servers
        from src.agent_storage import get_agent_by_id
        from src.workspace import get_workspace_for_run

        resume_servers = resolve_agent_mcp_servers(
            get_agent_by_id(pending.agent_id),
            workspace=get_workspace_for_run(run_id),
        )

    pending_payload: dict[str, Any] = {
        "kind": pending.kind,
        "agent_id": pending.agent_id,
        "reply_label": pending.reply_label,
        "chat_messages": list(pending.chat_messages),
        "servers": resume_servers,
        "tool_call_id": pending.tool_call_id,
        "func_name": pending.func_name,
        "func_args": dict(pending.func_args),
        "step_idx": pending.step_idx,
        "step_id": pending.step_id,
        "logs": list(pending.logs),
        "files_changed": list(pending.files_changed),
        "html_wrapup_nudged": pending.html_wrapup_nudged,
        "answer_prefix": pending.answer_prefix,
        "output_limit_recoveries": pending.output_limit_recoveries,
    }
    transition = project_approval_decision(
        [dict(item) for item in state.get("messages") or [] if isinstance(item, dict)],
        pending_payload,
        decision=decision,
        instructions=instructions,
    )
    pop_pending(run_id)

    refining_node_id = str(
        state.get("refining_node_id") or state.get("active_node_id") or ""
    )
    resolved_id = pending.agent_id or str(state.get("refine_agent_id") or "")
    active_agent = pending.reply_label or str(state.get("active_agent") or "Agent")

    if transition.action == "reject":
        rejected_steps: list[dict[str, Any]] = []
        for item in state.get("pending_tool_steps") or []:
            if not isinstance(item, dict):
                continue
            step = dict(item)
            if step.get("status") in {"running", "awaiting"}:
                step["status"] = "failed"
                step["detail"] = transition.rejection_reason
            rejected_steps.append(step)
        rejected_state = _merge_patch(
            state,
            {
                "messages": transition.messages,
                "pending_tool_steps": rejected_steps,
                "status": "refining",
                "approval_required": None,
            },
        )

        async def ignore_patch(_patch: dict[str, Any]) -> None:
            return None

        lifecycle = RunnerLifecycleEvents.from_state(ignore_patch, rejected_state)
        evidence = _chat_message(
            active_agent,
            "",
            msg_id=f"agent_{uuid.uuid4().hex[:8]}",
            status="FAILED",
        )
        evidence.update(
            lifecycle.sealed_message_fields(
                rejected_state,
                None,
                lifecycle="failed",
            )
        )
        evidence = attach_semantic_message_blocks(evidence, lifecycle="failed")
        has_sealed_evidence = bool(
            evidence.get("contentBlocks")
            or evidence.get("toolSteps")
            or evidence.get("filesChanged")
        )
        messages = [*transition.messages]
        if has_sealed_evidence:
            messages.append(evidence)
        rejection_patch: dict[str, Any] = {
            "messages": messages,
            "status": "refining",
            "approval_required": None,
            **RunnerLifecycleEvents.reset_state_patch(lifecycle.turn_id),
        }
        state = _merge_patch(rejected_state, rejection_patch)
        _commit_run_state(run_id, state)
        await _notify_run_state(websocket, run_id, state, rejection_patch)
        if has_sealed_evidence:
            await _send_message_event(
                websocket,
                run_id,
                evidence,
                refining_node_id,
            )
        return state

    if transition.kind == "tool" and transition.approve_for_session:
        record_mcp_approval(
            run_id,
            pending.func_name,
            transition.func_args,
        )

    resume_patch: dict[str, Any] = {
        "messages": transition.messages,
        "status": "refining",
        "active_agent": active_agent,
        "approval_required": None,
    }
    state = _merge_patch(state, resume_patch)
    _commit_run_state(run_id, state)
    await _notify_run_state(websocket, run_id, state, resume_patch)

    async def apply_lifecycle_patch(patch: dict[str, Any]) -> None:
        nonlocal state
        state, visible = ChatRunner._merge_event_patch(state, patch)
        _commit_run_state(run_id, state)
        await _notify_run_state(websocket, run_id, state, visible)

    lifecycle = RunnerLifecycleEvents.from_state(
        apply_lifecycle_patch,
        state,
        workspace_path=str(state.get("workspace_path") or ""),
    )
    streamed_logs = False

    async def emit_log(line: str) -> None:
        nonlocal streamed_logs, state
        streamed_logs = True
        stamped = stamp_log_line(line)
        logs = list(state["terminal_logs"]) + [stamped]
        state = _merge_patch(state, {"terminal_logs": logs})
        _commit_run_state(run_id, state)
        await _notify_run_state(websocket, run_id, state, {"terminal_logs": logs})
        await _send_log_event(
            websocket,
            run_id,
            stamped,
            node_id=refining_node_id,
        )

    approved_tool = None
    if transition.action == "resume_approved":
        approved_tool = {
            "tool_call_id": pending.tool_call_id,
            "func_name": pending.func_name,
            "func_args": transition.func_args,
            "step_idx": pending.step_idx,
            "step_id": pending.step_id,
            "files_changed": list(pending.files_changed),
            "html_wrapup_nudged": pending.html_wrapup_nudged,
            "answer_prefix": pending.answer_prefix,
            "output_limit_recoveries": pending.output_limit_recoveries,
        }

    from src.hybrid_concurrency import HybridPlainChatRejected

    from src.agent_storage import get_agent_by_id
    from src.flow_refine import compiler_snapshot_values

    execution_model_id = pending.model_id
    session = _run_sessions.get(run_id)
    agent = get_agent_by_id(resolved_id)
    if not execution_model_id and session and agent and (agent.get("builtin") or resolved_id == "clutch-agent"):
        execution_model_id = (compiler_snapshot_values(session).get("execution_context") or {}).get("model_id")

    try:
        (
            model_name,
            runtime_engine,
            reply_text,
            route_logs,
            cli_session_id,
            mcp_pause,
            files_changed,
            raw_output,
            output_events,
            shell_recovered,
        ) = await _llm_chat_reply(
            state,
            "",
            agent_id=resolved_id,
            run_id=run_id,
            session_model_id=execution_model_id,
            emit_log=emit_log,
            emit_lifecycle=lifecycle.emit,
            mcp_approved_tool=approved_tool,
            mcp_resume={
                "model_snapshot": pending.model_snapshot,
                "chat_messages": transition.chat_messages,
                "servers": resume_servers,
                "answer_prefix": pending.answer_prefix,
                "output_limit_recoveries": pending.output_limit_recoveries,
            },
            chat_source="flow_refine",
        )
    except HybridPlainChatRejected as exc:
        return await _apply_hybrid_plain_chat_rejection(
            websocket,
            run_id,
            state,
            code=str(exc),
            keep_running=True,
        )
    except ChatReplyRuntimeError as exc:
        return await _apply_flow_refine_runtime_failure(
            websocket,
            run_id,
            state,
            lifecycle=lifecycle,
            agent_label=active_agent,
            refining_node_id=refining_node_id,
            error=exc,
        )

    if mcp_pause:
        return await _pause_flow_refine_approval(
            websocket,
            run_id,
            state,
            resolved_id=resolved_id,
            model_name=model_name,
            active_agent=active_agent,
            refining_node_id=refining_node_id,
            mcp_pause=mcp_pause,
            route_logs=route_logs,
            streamed_logs=streamed_logs,
        )

    return await _finalize_flow_refine_reply(
        websocket,
        run_id,
        state,
        lifecycle=lifecycle,
        model_name=model_name,
        runtime_engine=runtime_engine,
        reply_text=reply_text,
        route_logs=route_logs,
        cli_session_id=cli_session_id,
        resolved_id=resolved_id,
        user_text="",
        files_changed=files_changed,
        raw_output=raw_output,
        output_events=output_events,
        shell_recovered=shell_recovered,
        streamed_logs=streamed_logs,
        refining_node_id=refining_node_id,
    )


async def _finalize_flow_refine_reply(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    *,
    lifecycle,
    model_name: str,
    runtime_engine: str,
    reply_text: str,
    route_logs: list[str],
    cli_session_id: str | None,
    resolved_id: str,
    user_text: str,
    files_changed: list[str],
    raw_output: str | None,
    output_events: list[dict[str, Any]] | None,
    shell_recovered: bool,
    streamed_logs: bool,
    refining_node_id: str,
) -> ClutchState:
    from src.chat_runner import RunnerLifecycleEvents
    from src.flow_refine import refine_reply_ready_to_commit
    from src.runtime_config import runtime_mode
    from src.state import cli_session_patch

    reply = _chat_message(
        model_name,
        reply_text,
        runtime_engine=runtime_engine,
        raw_output=raw_output,
        output_events=output_events,
        msg_id=f"agent_{uuid.uuid4().hex[:8]}",
    )
    reply.update(
        lifecycle.sealed_message_fields(
            state,
            reply_text,
            files_changed=files_changed,
        )
    )
    reply = attach_semantic_message_blocks(reply, lifecycle="sealed")
    reply["metadata"] = {
        **(reply.get("metadata") or {}),
        "workflow": {
            "startMessageId": state.get("workflow_start_message_id", ""),
            "nodeId": refining_node_id,
            # This finalizer seals a successful provider result. Whether to
            # continue downstream is a separate decision, not a text verdict.
            "completed": True,
        },
    }
    final_messages = list(state["messages"]) + [reply]
    final_patch: dict[str, Any] = {
        "messages": final_messages,
        "refine_draft_output": reply_text,
        "active_agent": model_name,
        "status": "refining",
        "approval_required": None,
        **cli_session_patch(cli_session_id, resolved_id),
        **_token_patch_turn(
            state,
            user_text=user_text,
            assistant_text=reply_text,
        ),
        **RunnerLifecycleEvents.reset_state_patch(lifecycle.turn_id),
    }
    sealed_files = [str(item) for item in reply.get("filesChanged") or []]
    if sealed_files:
        final_patch["changed_files"] = list(
            dict.fromkeys([*state.get("changed_files", []), *sealed_files])
        )
    if runtime_engine and "Hybrid" in runtime_engine and raw_output:
        final_patch["hybrid_executions"] = _merge_hybrid_executions(
            state,
            message_id=str(reply["id"]),
            raw_output=raw_output,
            output_events=output_events,
        )
    if runtime_mode() == "hybrid" or shell_recovered:
        final_patch["shell_session_status"] = "ready"
    if route_logs and not streamed_logs:
        final_patch["terminal_logs"] = list(state["terminal_logs"]) + [
            stamp_log_line(line) for line in route_logs
        ]
    state = _merge_patch(state, final_patch)
    _commit_run_state(run_id, state)
    # Seal the reply and reset the provider draft in one authoritative state
    # barrier before any idempotent message/file notifications become visible.
    await _notify_run_state(websocket, run_id, state, final_patch)
    await _send_message_event(websocket, run_id, reply, refining_node_id)
    if runtime_engine and "Hybrid" in runtime_engine and raw_output:
        await _send_hybrid_execution_event(
            websocket,
            run_id,
            message_id=str(reply["id"]),
            raw_output=raw_output,
            output_events=output_events,
        )
    if files_changed:
        await _notify_workspace_files_changed(
            websocket,
            run_id,
            files_changed,
            node_id=refining_node_id,
        )
    if refine_reply_ready_to_commit(reply_text):
        state = _prepare_workflow_refine_state(run_id, state, prepend_log=False)
        return await _commit_flow_refine_and_continue(websocket, run_id, state)
    return state


async def _handle_flow_refine_message(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    text: str,
    agent_id: str | None = None,
    client_message_id: str | None = None,
    task_note_materials: list[dict[str, Any]] | None = None,
    skill_invocations: list[str] | None = None,
) -> ClutchState:
    from src.agent_storage import get_agent_by_id
    from src.chat_runner import ChatRunner, RunnerLifecycleEvents
    from src.engine_router import find_agent
    from src.flow_refine import (
        build_refine_system_appendix,
        compiler_snapshot_values,
        ensure_workflow_session_for_refine,
        is_continue_command,
        workflow_refine_target,
        node_output_for_refine,
        parse_agent_mention,
        resolve_image_refine_prompt,
        workflow_node_label,
    )
    from src.hybrid_concurrency import HybridPlainChatRejected
    from src.runtime_config import runtime_mode
    from src.state import read_cli_session_agent_id, read_cli_session_id

    from src.agent_skills import SkillInvocationError, resolve_user_skill_invocations
    try:
        accepted_skills = list(resolve_user_skill_invocations(skill_invocations))
    except SkillInvocationError as exc:
        raise TaskNoteError("INVALID_INPUT", str(exc)) from exc

    if is_continue_command(text):
        state = _prepare_workflow_refine_state(run_id, state, prepend_log=False)
        return await _commit_flow_refine_and_continue(websocket, run_id, state)

    session = ensure_workflow_session_for_refine(run_id, state, sessions=_run_sessions)
    workflow = session.workflow if session else None
    mention_name, body = parse_agent_mention(text, workflow=workflow)
    resolved_id = (agent_id or "").strip()
    if mention_name:
        matched = find_agent(mention_name)
        if matched:
            resolved_id = str(matched.get("id", "")).strip()
    if not resolved_id:
        resolved_id = str(state.get("refine_agent_id") or "").strip()
    target_node_id = None
    if task_note_materials or accepted_skills:
        if not workflow or not state.get("workflow_start_message_id"):
            raise WorkflowRecoveryError("缺少原工作流启动关联，不能接收精修材料；草稿与历史已保留。")
    if workflow and (task_note_materials or accepted_skills or mention_name):
        target_node_id, resolved_id, body = workflow_refine_target(
            workflow, state, text, agent_id, with_materials=bool(task_note_materials),
        )
    if resolved_id:
        state = _prepare_workflow_refine_state(
            run_id,
            state,
            target_agent_id=resolved_id,
            target_node_id=target_node_id,
            prepend_log=state.get("status") != "refining",
        )
    if not resolved_id or not (body or text.strip()):
        message = tr(
            "Refine mode: type @AgentName then your feedback (Hybrid). Downstream runs automatically after refine; use Stop if you need another round.",
            "精修模式：输入 @Agent名称 和修改意见（Hybrid）。精修完成后自动继续下游；不满意可先停止工作流再 @。",
        )
        await _notify_run_state(
            websocket,
            run_id,
            state,
            {
                "status": state["status"],
                "refining_node_id": state.get("refining_node_id", ""),
            },
        )
        await _send_error_event(
            websocket,
            run_id,
            code="flow_refine_agent_required",
            message=message,
        )
        return state

    agent = get_agent_by_id(resolved_id)
    from src.agent_type import is_clutch_agent, resolve_model_for_agent
    from src.llm.router import capture_execution_model, model_execution_scope
    from src.models_config import get_router

    context = (compiler_snapshot_values(session).get("execution_context") or {}) if session else {}
    accepted_model = None
    execution_model_id = None
    if is_clutch_agent(agent):
        with model_execution_scope(context.get("model_id", ""), context.get("model_snapshot", context.get("model_reasoning"))):
            spec, execution_model_id = resolve_model_for_agent(get_router(), agent,
                session_model_id=context.get("model_id") if not agent or agent.get("builtin") else None)
            accepted_model = capture_execution_model(spec)
    active_agent = str(agent.get("name", "Agent")) if agent else mention_name or "Agent"
    user_message = _chat_message(
        "User",
        text,
        msg_id=(client_message_id or "").strip() or f"user_{uuid.uuid4().hex[:8]}",
    )
    if task_note_materials:
        user_message["task_note_materials"] = task_note_materials
    if skill_invocations:
        user_message["skill_invocations"] = accepted_skills
    if target_node_id and state.get("workflow_start_message_id"):
        user_message["metadata"] = {"workflowRefine": {
            "startMessageId": state["workflow_start_message_id"],
            "nodeId": target_node_id, "agentId": resolved_id,
            **({"skillInvocations": list(skill_invocations)} if skill_invocations else {}),
        }}
    messages = list(state["messages"]) + [user_message]
    user_patch: dict[str, Any] = {
        "messages": messages,
        "status": "refining",
        "refine_agent_id": resolved_id,
        "active_agent": active_agent,
        **RunnerLifecycleEvents.reset_state_patch(str(user_message["id"])),
    }
    if runtime_mode() == "hybrid":
        user_patch["shell_session_status"] = "ready"
    state = _merge_patch(state, user_patch)
    _commit_run_state(run_id, state)
    _yunbao_chat_hooks().link_accepted_materials(run_id, user_message)
    await _notify_run_state(websocket, run_id, state, user_patch)
    await _send_message_event(
        websocket, run_id, user_message, state.get("active_node_id", "")
    )

    async def apply_lifecycle_patch(patch: dict[str, Any]) -> None:
        nonlocal state
        state, visible = ChatRunner._merge_event_patch(state, patch)
        _commit_run_state(run_id, state)
        await _notify_run_state(websocket, run_id, state, visible)

    lifecycle = RunnerLifecycleEvents.from_state(
        apply_lifecycle_patch,
        state,
        workspace_path=str(state.get("workspace_path") or ""),
    )

    refining_node_id = str(
        state.get("refining_node_id") or state.get("active_node_id") or ""
    )
    node_output = ""
    node_label = refining_node_id
    if session:
        node_output = node_output_for_refine(
            session=session,
            node_id=refining_node_id,
            messages=list(state["messages"]),
        )
        node_label = workflow_node_label(session, refining_node_id)
    refine_suffix = build_refine_system_appendix(
        node_id=refining_node_id,
        node_label=node_label,
        node_output=node_output,
    )

    stored_session_id = read_cli_session_id(state) or None
    stored_session_agent = read_cli_session_agent_id(state)
    if stored_session_agent and stored_session_agent != resolved_id:
        stored_session_id = None

    streamed_logs = False

    async def emit_log(line: str) -> None:
        nonlocal streamed_logs, state
        streamed_logs = True
        stamped = stamp_log_line(line)
        logs = list(state["terminal_logs"]) + [stamped]
        state = _merge_patch(state, {"terminal_logs": logs})
        _commit_run_state(run_id, state)
        await _notify_run_state(websocket, run_id, state, {"terminal_logs": logs})
        await _send_log_event(websocket, run_id, stamped, node_id=refining_node_id)

    from src.image_router import is_image_model

    task_text = body or text.strip()
    if session and accepted_model and is_image_model(spec):
        task_text = resolve_image_refine_prompt(
            session=session, refining_node_id=refining_node_id,
            user_body=body, messages=list(state["messages"]),
        )

    try:
        (
            model_name,
            runtime_engine,
            reply_text,
            route_logs,
            cli_session_id,
            mcp_pause,
            files_changed,
            raw_output,
            output_events,
            shell_recovered,
        ) = await _llm_chat_reply(
            state,
            task_text,
            agent_id=resolved_id,
            run_id=run_id,
            session_model_id=execution_model_id,
            model_snapshot=accepted_model,
            cli_session_id=stored_session_id,
            emit_log=emit_log,
            emit_lifecycle=lifecycle.emit,
            chat_source="flow_refine",
            system_prompt_suffix=refine_suffix,
            task_note_materials=task_note_materials,
            current_user_message_id=str(user_message["id"]),
        )
    except HybridPlainChatRejected as exc:
        return await _apply_hybrid_plain_chat_rejection(
            websocket,
            run_id,
            state,
            code=str(exc),
            keep_running=True,
        )
    except ChatReplyRuntimeError as exc:
        return await _apply_flow_refine_runtime_failure(
            websocket,
            run_id,
            state,
            lifecycle=lifecycle,
            agent_label=active_agent,
            refining_node_id=refining_node_id,
            error=exc,
        )

    if mcp_pause:
        return await _pause_flow_refine_approval(
            websocket,
            run_id,
            state,
            resolved_id=resolved_id,
            model_name=model_name,
            active_agent=active_agent,
            refining_node_id=refining_node_id,
            mcp_pause=mcp_pause,
            route_logs=route_logs,
            streamed_logs=streamed_logs,
        )

    return await _finalize_flow_refine_reply(
        websocket,
        run_id,
        state,
        lifecycle=lifecycle,
        model_name=model_name,
        runtime_engine=runtime_engine,
        reply_text=reply_text,
        route_logs=route_logs,
        cli_session_id=cli_session_id,
        resolved_id=resolved_id,
        user_text=body or text,
        files_changed=files_changed,
        raw_output=raw_output,
        output_events=output_events,
        shell_recovered=shell_recovered,
        streamed_logs=streamed_logs,
        refining_node_id=refining_node_id,
    )


async def _handle_workflow_chat_message(
    websocket: WebSocket,
    run_id: str,
    state: ClutchState,
    text: str,
    agent_id: str | None = None,
    client_message_id: str | None = None,
    task_note_materials: list[dict[str, Any]] | None = None,
    skill_invocations: list[str] | None = None,
) -> ClutchState:
    from src.flow_refine import (
        is_continue_command,
        is_workflow_refine_eligible,
        refine_triggered_by_message,
    )

    from src.agent_skills import SkillInvocationError, parse_user_skill_invocations, resolve_user_skill_invocations
    try:
        submitted_skills = list(parse_user_skill_invocations(skill_invocations))
    except SkillInvocationError as exc:
        raise TaskNoteError("INVALID_INPUT", str(exc)) from exc
    materials = normalize_task_note_materials(task_note_materials)
    previous = next((message for message in state["messages"]
                     if message["id"] == client_message_id), None)
    if previous is not None:
        metadata = previous.get("metadata") or {}
        provenance = metadata.get("workflowRefine") or metadata.get("workflowInput") or {}
        if (
            previous.get("agent") != "User" or previous["text"] != text
            or normalize_task_note_materials(previous.get("task_note_materials")) != materials
            or provenance.get("skillInvocations", previous.get("skill_invocations", [])) != submitted_skills
            or provenance.get("startMessageId") != state.get("workflow_start_message_id")
            or (agent_id and provenance.get("agentId") != agent_id)
        ):
            raise TaskNoteError("REQUEST_CONFLICT", "同一消息 ID 的工作流输入不一致；请核对草稿。")
        await _notify_run_state(websocket, run_id, state, dict(state))
        return state
    if materials or submitted_skills:
        if not client_message_id:
            raise TaskNoteError("INVALID_INPUT", "工作流输入缺少消息 ID，内容未提交。")
    if materials and (not is_workflow_refine_eligible(state) or is_continue_command(text)):
        raise TaskNoteError("MATERIAL_TARGET_UNSUPPORTED", "本次材料只支持精修修改意见，不用于运行中反馈、审批或继续指令；材料未提交。")
    try:
        accepted_skills = list(resolve_user_skill_invocations(submitted_skills))
    except SkillInvocationError as exc:
        raise TaskNoteError("INVALID_INPUT", str(exc)) from exc

    session = _run_sessions.get(run_id)
    workflow = session.workflow if session else None
    if not workflow and state.get("workflow_id"):
        try:
            workflow, _ = resolve_workflow(str(state["workflow_id"]))
        except Exception:
            workflow = None
    status = str(state.get("status") or "")
    if is_workflow_refine_eligible(state) and refine_triggered_by_message(
        text,
        status=status,
        workflow=workflow,
    ):
        lock = _workflow_command_locks.get(run_id)
        if lock is not None and lock.locked():
            from src.workflow_runtime import WorkflowBusyError

            raise WorkflowBusyError("工作流仍在收尾，请稍后精修；本次材料未提交。")
        return await _get_chat_runner().run_refinement(
            run_id,
            lambda: _handle_flow_refine_message(
                websocket, run_id, state, text, agent_id,
                client_message_id=client_message_id, task_note_materials=materials or None,
                **({"skill_invocations": submitted_skills} if submitted_skills else {}),
            ),
            _WebSocketChatTransport(websocket, run_id),
        )

    if materials:
        raise TaskNoteError("MATERIAL_TARGET_UNSUPPORTED", "请用 @工作流步骤名称 和本次修改目的精修；普通反馈不接收材料。")

    user_message = _chat_message(
        "User",
        text,
        msg_id=(client_message_id or "").strip() or f"user_{uuid.uuid4().hex[:8]}",
    )
    user_message["metadata"] = {"workflowInput": {
        "startMessageId": state.get("workflow_start_message_id", ""),
        "agentId": agent_id or "", "skillInvocations": submitted_skills,
    }}
    if accepted_skills:
        user_message["skill_invocations"] = accepted_skills
    messages = list(state["messages"]) + [user_message]
    logs = list(state["terminal_logs"])
    logs.append(stamp_log_line(f"[USER] {text}"))

    if state["status"] == "awaiting_human":
        _require_workflow_human_checkpoint(run_id)
        user_patch = {"messages": messages, "terminal_logs": logs}
        state = _merge_patch(state, user_patch)
        _commit_run_state(run_id, state)
        await _notify_run_state(websocket, run_id, state, user_patch)
        await _send_message_event(
            websocket,
            run_id,
            user_message,
            state["active_node_id"],
        )
        await _send_log_event(
            websocket,
            run_id,
            logs[-1],
            node_id=state["active_node_id"],
        )
        state, patch, supervisor_message, log_line = await asyncio.to_thread(
            _apply_human_decision,
            run_id,
            "retry",
            text,
        )
        await _notify_run_state(websocket, run_id, state, patch)
        if supervisor_message is not None:
            await _send_message_event(
                websocket, run_id, supervisor_message, state["active_node_id"]
            )
        if state["status"] == "awaiting_human":
            await _send_validation_result(
                websocket,
                run_id,
                node_id=state["active_node_id"],
                passed=False,
                message="Evaluator checks still failing — awaiting approval.",
            )
            await _send_human_required(
                websocket,
                run_id,
                node_id=state["active_node_id"],
                prompt="Checks still failing — approve, reject, or retry again.",
            )
        return state

    patch = {"messages": messages, "terminal_logs": logs}
    state = _merge_patch(state, patch)
    _commit_run_state(run_id, state)
    await _notify_run_state(websocket, run_id, state, patch)
    await _send_message_event(websocket, run_id, user_message, state["active_node_id"])
    await _send_log_event(websocket, run_id, logs[-1], node_id=state["active_node_id"])
    return state


async def _notify_workspace_files_changed(
    websocket: WebSocket,
    run_id: str,
    paths: list[str],
    *,
    node_id: str = "",
) -> None:
    for path in paths:
        await _send_file_changed(
            websocket,
            run_id,
            node_id=node_id,
            path=path,
        )


@app.get("/health")
async def health() -> dict[str, Any]:
    return {"status": "ok", "api_version": "2", **BUILD_INFO}


@app.post("/api/voice/trigger")
async def voice_trigger() -> dict:
    """Request a voice toggle on this installation's running companion only."""
    import ctypes
    import sys

    from src.yunbao_data import embedded_pet_app_path

    if sys.platform != "darwin":
        return {"triggered": False, "reason": "voice trigger is macOS-only"}
    pet = embedded_pet_app_path()
    if pet is None:
        return {"triggered": False, "reason": "no embedded companion"}
    try:
        executable = pet / "Contents/MacOS/CtyunPet"
        result = await asyncio.to_thread(
            subprocess.run, ["pgrep", "-f", f"^{re.escape(str(executable))}$"],
            capture_output=True, text=True, timeout=2,
        )
        pid = result.stdout.strip()
        if result.returncode or not pid.isascii() or not pid.isdecimal():
            return {"triggered": False, "reason": "no unique companion process"}
        libc = ctypes.CDLL("libSystem.dylib")
        libc.notify_post.argtypes = [ctypes.c_char_p]
        libc.notify_post.restype = ctypes.c_int
        status = libc.notify_post(f"com.ctyun.yunbao.voice.toggle.{pid}".encode("ascii"))
        if status:
            return {"triggered": False, "reason": "voice notification failed"}
        return {"triggered": True}
    except (OSError, AttributeError, subprocess.TimeoutExpired) as exc:
        return {"triggered": False, "reason": type(exc).__name__}


class WorkstationFocusRequest(BaseModel):
    focused: bool


@app.post("/api/workstation/focus")
async def workstation_focus(body: WorkstationFocusRequest) -> dict[str, bool]:
    """前端上报工作台主窗口聚焦态（blur/focus）。刘海完成提示门控用：仅窗口失焦
    （用户看不到回复）时任务完成才让刘海弹"AI 回复摘要卡片"，对齐云宝门控。"""
    _workstation_focus_state["focused"] = bool(body.focused)
    return {"ok": True}


@app.get("/api/companion-inbox")
async def companion_inbox() -> dict:
    """Consume one atomic gesture per call, after any pending menu navigation."""
    from src.storage_helper import get_storage_dir

    directory = get_storage_dir() / "companion"
    navigation = directory / "workstation-navigation.txt"
    claimed = directory / "workstation-navigation.reading"
    try:
        navigation.replace(claimed)
    except FileNotFoundError:
        pass
    else:
        try:
            action = claimed.read_text(encoding="utf-8")
        finally:
            claimed.unlink()
        if action in {"open_notes", "open_experts", "open_museum"}:
            return {"files": [], "text": "", "action": action}

    # Older companions left a single unsent payload. Drain it first. Invalid
    # entries stay available for inspection without blocking later gestures.
    pending = [directory / "workstation-inbox.json", *sorted(directory.glob("workstation-inbox-*.json"))]
    for index, inbox in enumerate(pending):
        try:
            data = json.loads(inbox.read_text(encoding="utf-8"))
        except FileNotFoundError:
            continue
        except (UnicodeError, json.JSONDecodeError):
            logger.debug("Unreadable companion input retained")
            continue
        if not isinstance(data, dict):
            continue
        files = data.get("files") or data.get("paths") or []
        text = data.get("text", "")
        action = data.get("action", "")
        if not (isinstance(text, str) and isinstance(action, str)
                and isinstance(files, list) and all(isinstance(item, str) for item in files)):
            continue
        response = {"files": files, "text": text, "action": action}
        if isinstance(data.get("directories"), list):
            response["directories"] = data["directories"]
        if index + 1 < len(pending):
            response["more"] = True
        try:
            inbox.unlink()
        except FileNotFoundError:
            continue
        return response
    return {"files": [], "text": "", "action": ""}


@app.post("/api/workflows/validate")
async def validate_workflow_endpoint(
    body: ValidateWorkflowRequest,
) -> dict[str, str | bool]:
    try:
        if body.workflow is not None:
            validate_workflow(body.workflow)
            workflow_id = str(body.workflow.get("id", ""))
        elif body.workflow_id:
            workflow = load_and_validate_workflow(body.workflow_id)
            workflow_id = workflow["id"]
        else:
            raise WorkflowValidationError(
                tr(
                    "Please provide workflow_id or workflow object",
                    "请提供 workflow_id 或 workflow 对象",
                ),
                [],
            )
    except WorkflowValidationError as exc:
        raise _validation_http_error(exc) from exc

    return {"valid": True, "workflow_id": workflow_id}


@app.get("/api/workflows/templates")
async def list_workflow_templates() -> dict[str, list[str]]:
    from src.workflow_storage import list_templates

    try:
        return {"workflow_ids": list_templates()}
    except WorkflowValidationError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.get("/api/workflows/templates/{workflow_id}")
async def get_workflow_template(workflow_id: str) -> dict[str, Any]:
    from src.workflow_storage import get_template

    try:
        workflow = get_template(workflow_id)
    except WorkflowValidationError as exc:
        raise _validation_http_error(exc) from exc
    return {"source": "template", "workflow": workflow}


@app.get("/api/workflows/user")
async def list_user_workflow_ids() -> dict[str, list[str]]:
    from src.workflow_storage import list_user_workflows

    return {"workflow_ids": list_user_workflows()}


@app.get("/api/workflows/user/{workflow_id}")
async def get_user_workflow_endpoint(workflow_id: str) -> dict[str, Any]:
    from src.workflow_storage import get_user_workflow

    try:
        workflow = get_user_workflow(workflow_id)
    except WorkflowValidationError as exc:
        raise _validation_http_error(exc) from exc
    return {"source": "user", "workflow": workflow}


@app.post("/api/workflows/user")
async def save_user_workflow_endpoint(body: SaveUserWorkflowRequest) -> dict[str, str]:
    from src.workflow_storage import save_user_workflow

    try:
        workflow = save_user_workflow(body.workflow)
    except WorkflowValidationError as exc:
        raise _validation_http_error(exc) from exc
    return {"workflow_id": str(workflow["id"]), "status": "saved"}


@app.delete("/api/workflows/user/{workflow_id}")
async def delete_user_workflow_endpoint(workflow_id: str) -> dict[str, str]:
    from src.workflow_storage import delete_user_workflow

    try:
        delete_user_workflow(workflow_id)
    except WorkflowValidationError as exc:
        raise _validation_http_error(exc) from exc
    return {"workflow_id": workflow_id, "status": "deleted"}


@app.get("/api/runs/history")
async def get_run_history(
    workspace_id: str | None = None,
    page_size: int | None = Query(default=None, ge=1, le=500),
    page: int = Query(default=1, ge=1),
    q: str = "",
    workspace_ids: list[str] | None = Query(default=None),
    archived: bool | None = None,
    activity_after: float | None = Query(default=None, allow_inf_nan=False),
    activity_before: float | None = Query(default=None, allow_inf_nan=False),
    fields: str = Query(default="records", pattern="^(records|ids)$"),
    cursor: str = "",
) -> dict[str, Any]:
    if page_size is not None:
        from src.run_history import query_session_page

        if activity_after is not None and activity_before is not None and activity_after > activity_before:
            raise HTTPException(status_code=422, detail="开始时间不能晚于结束时间")
        return query_session_page(
            page=page, page_size=page_size, query=q,
            workspace_ids=workspace_ids or ([workspace_id] if workspace_id else None),
            archived=archived, activity_after=activity_after, activity_before=activity_before,
            ids_only=fields == "ids", cursor=cursor,
        )
    return {"runs": list_runs(workspace_id=workspace_id)}


@app.get("/api/runs/{run_id}/runtime")
async def get_run_runtime_endpoint(run_id: str) -> dict[str, Any]:
    from src.run_history import get_run_runtime

    try:
        return get_run_runtime(run_id)
    except LookupError as error:
        raise HTTPException(status_code=404, detail={"message": str(error)}) from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail={"message": str(error)}) from error


from src.session_guard import require_task_session as _require_task_session


@app.post("/api/sessions")
async def create_session_endpoint(body: SessionCreateRequest) -> dict[str, Any]:
    from src.workspace import get_workspace

    workspace = get_workspace()
    if workspace is None:
        raise HTTPException(
            status_code=400,
            detail={
                "message": tr(
                    "Please select and authorize a project workspace first",
                    "请先选择并授权一个项目工作区",
                )
            },
        )
    from src.run_state_store import load_run_state

    scope = (
        "note_companion"
        if body.is_notes or body.conversation_scope == "note_companion"
        else "task"
    )
    if scope == "note_companion" and (
        body.chain_id or body.handoff_from or body.handoff_summary
    ):
        raise HTTPException(
            status_code=409,
            detail={
                "message": "笔记陪写不能加入任务交接链",
                "message_zh": "笔记陪写不能加入任务交接链",
            },
        )
    if body.handoff_from:
        _require_task_session(body.handoff_from)

    from src.handoff_core import HandoffPackage, coerce_package, materialize_handoff_file
    from src.task_notes import TaskNoteError, normalize_task_note_materials

    # Validate explicit material before creating state or changing source lineage.
    structured_package = HandoffPackage.from_json(body.handoff_summary) if body.handoff_summary else None
    pkg = structured_package or coerce_package(body.handoff_summary or "")
    if pkg is not None and "task_note_materials" in pkg.refs:
        try:
            pkg.refs["task_note_materials"] = normalize_task_note_materials(pkg.refs["task_note_materials"])
        except TaskNoteError as exc:
            raise HTTPException(status_code=exc.status, detail=exc.detail) from exc

    state = load_run_state(body.run_id) or _get_or_create_run(body.run_id)
    record_data: dict[str, Any] = {
        "run_id": body.run_id,
        "workspace_id": workspace["id"],
        "workspace_name": workspace["name"],
        "title": body.title[:80] or "New session",
        "workflow_id": body.workflow_id,
        "status": body.status or "running",
        "open": bool(
            body.open
        ),  # 工作集成员标记 → _should_keep_session_record 恒保留不 prune
        "started_at": _iso_timestamp(),
        "conversation_scope": scope,
    }
    # 云宝定制（#76）：笔记陪写会话持久标记
    if scope == "note_companion":
        record_data["is_notes"] = True
        if body.note_path.strip():
            record_data["note_path"] = body.note_path.strip()
    # 云宝定制（#65 handoff 任务链）：新段落链 + 反写原段「已交接」标记
    if body.chain_id:
        record_data["chain_id"] = body.chain_id
        record_data["segment"] = body.segment or 1
    if body.handoff_from:
        record_data["handoff_from"] = body.handoff_from
        update_run_record(body.handoff_from, {"handed_off_to": body.run_id})
    if body.handoff_summary:
        # 云宝定制（#80 P1-3 双载体）：交接内容=六节包 JSON 落 record（链真源侧），
        # 同时物化六节交接书到 workspace .clutch/handoffs/（引擎消费载体+工程资产）。
        # 仲裁：内容以文件为权威（尊重用户手改），链关系以 record 为权威。
        # 旧五节/手改纯文本 → coerce 进 goal_and_requirements 原样保留，向后兼容。
        if pkg is not None:
            # The confirmed session fields own lineage, not the generation snapshot.
            pkg.chain.chain_id = body.chain_id or body.handoff_from or body.run_id
            pkg.chain.segment = body.segment or 1
            pkg.chain.from_run = body.handoff_from
            materialize_handoff_file(
                workspace["workspace_path"],
                pkg,
                summary_text=None if structured_package is not None else body.handoff_summary,
            )
            record_data["handoff_summary"] = pkg.to_json()
        else:
            record_data["handoff_summary"] = body.handoff_summary[:4000]
    record = upsert_session(record_data)
    return record


class ShellSnapshotUpdateRequest(BaseModel):
    task_summary: str = ""
    open_todos: list[str] = Field(default_factory=list)
    cwd: str | None = None
    cli_session_id: str | None = None


@app.get("/api/shell-snapshots")
async def list_shell_snapshots() -> dict[str, Any]:
    from src.session_snapshot import list_snapshots

    return {"snapshots": list_snapshots()}


@app.get("/api/shell-snapshots/{run_id}")
async def get_shell_snapshot(run_id: str) -> dict[str, Any]:
    from src.session_snapshot import load_snapshot

    snap = load_snapshot(run_id)
    if snap is None:
        raise HTTPException(status_code=404, detail={"message": "Snapshot not found"})
    return snap.to_dict()


@app.put("/api/shell-snapshots/{run_id}")
async def upsert_shell_snapshot(
    run_id: str, body: ShellSnapshotUpdateRequest
) -> dict[str, Any]:
    from src.session_snapshot import SessionSnapshot, load_snapshot, save_snapshot
    from src.workspace import get_workspace

    workspace = get_workspace()
    existing = load_snapshot(run_id)
    workspace_path = ""
    if workspace:
        workspace_path = str(workspace.get("workspace_path", ""))
    elif existing:
        workspace_path = existing.workspace_path

    snap = SessionSnapshot(
        run_id=run_id,
        workspace_path=workspace_path,
        cwd=body.cwd or (existing.cwd if existing else workspace_path),
        task_summary=body.task_summary or (existing.task_summary if existing else ""),
        open_todos=body.open_todos or (existing.open_todos if existing else None),
        cli_session_id=body.cli_session_id
        or (existing.cli_session_id if existing else None),
    )
    save_snapshot(snap)
    return snap.to_dict()


class ObsidianSearchRequest(BaseModel):
    query: str
    limit: int = 10


@app.post("/api/yunbao/obsidian/search")
async def yunbao_obsidian_search(body: ObsidianSearchRequest) -> dict[str, Any]:
    """批次D·Obsidian「入」：全文搜索个人知识库（走 Obsidian.app 内置 CLI）。"""
    from src.yunbao_obsidian import ObsidianError, search_obsidian

    try:
        results = await asyncio.to_thread(search_obsidian, body.query, body.limit)
    except ObsidianError as exc:
        raise HTTPException(
            status_code=400, detail={"message": str(exc), "message_zh": str(exc)}
        ) from exc
    return {"results": results}


class ObsidianReadRequest(BaseModel):
    name: str


@app.post("/api/yunbao/obsidian/read")
async def yunbao_obsidian_read(body: ObsidianReadRequest) -> dict[str, str]:
    from src.yunbao_obsidian import ObsidianError, read_obsidian_note

    try:
        content = await asyncio.to_thread(read_obsidian_note, body.name)
    except ObsidianError as exc:
        raise HTTPException(
            status_code=400, detail={"message": str(exc), "message_zh": str(exc)}
        ) from exc
    return {"name": body.name, "content": content}


class MuseumItemSelector(BaseModel):
    path: str | None = None
    artifact_id: str | None = None

    @model_validator(mode="after")
    def exactly_one_selector(self):
        if (self.path is None) == (self.artifact_id is None):
            raise ValueError("必须且只能选择 path 或 artifact_id")
        value = self.path if self.path is not None else self.artifact_id
        if not value.strip():
            raise ValueError("藏品标识不能为空")
        return self


class MuseumExportRequest(MuseumItemSelector):
    pass


@app.post("/api/yunbao/museum/export")
async def yunbao_museum_export(body: MuseumExportRequest) -> dict[str, Any]:
    """#57 博物馆出口：导出成品到 ~/Downloads（同名加序号）并在访达中定位。"""
    import subprocess as _subprocess
    import sys as _sys

    from src.yunbao_data import YunbaoDataError, resolve_yunbao_path
    from src.yunbao_artifacts import artifact_export_content

    def _export() -> str:
        if body.artifact_id is not None:
            name, content = artifact_export_content(body.artifact_id)
        else:
            target = resolve_yunbao_path(body.path)
            if not target.is_file():
                raise YunbaoDataError("成品不存在")
            name, content = target.name, target.read_bytes()
        downloads = Path.home() / "Downloads"
        downloads.mkdir(parents=True, exist_ok=True)
        filename = Path(name)
        dest = downloads / name
        index = 2
        # Exclusive creation preserves concurrent exports and pre-existing files.
        while True:
            try:
                stream = dest.open("xb")
            except FileExistsError:
                dest = downloads / f"{filename.stem} {index}{filename.suffix}"
                index += 1
                continue
            try:
                with stream:
                    stream.write(content)
            except OSError:
                dest.unlink(missing_ok=True)
                raise
            break
        if _sys.platform == "darwin":
            _subprocess.run(["open", "-R", str(dest)], check=False, timeout=5)
        return str(dest)

    try:
        exported = await asyncio.to_thread(_export)
    except YunbaoDataError as exc:
        raise _yunbao_http_error(exc) from exc
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    except OSError as exc:
        error = TaskNoteError("STORAGE_FAILED", "导出失败，原藏品已保留", 503)
        raise HTTPException(status_code=error.status, detail=error.detail) from exc
    return {"exported": exported}


class OpenLocalPathRequest(BaseModel):
    path: str


@app.post("/api/yunbao/open-path")
async def yunbao_open_path(body: OpenLocalPathRequest) -> dict[str, Any]:
    """#61 docs 文档卡：在访达中定位早报提到的本地文档（存在才开，防已删路径）。"""
    import subprocess
    import sys as _sys

    target = Path(body.path).expanduser()
    if not target.is_file():
        raise HTTPException(
            status_code=404,
            detail={
                "message": tr("File no longer exists", "文件已不存在"),
                "message_zh": "文件已不存在",
            },
        )
    if _sys.platform == "darwin":
        await asyncio.to_thread(
            subprocess.run, ["open", "-R", str(target)], check=False, timeout=5
        )
    return {"opened": True}


class HandoffCompactRequest(BaseModel):
    run_id: str
    summary: str


@app.post("/api/yunbao/handoff/compact")
async def yunbao_handoff_compact(body: HandoffCompactRequest) -> dict[str, Any]:
    """Keep readable messages; compact only the next model request window."""
    from src.chat_history import model_request_messages
    from src.compaction import retained_compaction_state

    _require_task_session(body.run_id)
    summary = body.summary.strip()
    if not summary:
        raise HTTPException(
            status_code=400, detail={"message": tr("Summary is empty", "交接摘要为空")}
        )
    state = _get_or_create_run(body.run_id)
    if state.get("status") in {"running", "refining", "awaiting_human"}:
        raise HTTPException(status_code=409, detail={
            "message": tr("Wait for the active turn before compacting", "请先结束当前回合，再压缩上下文"),
        })
    messages = [m for m in (state.get("messages") or []) if isinstance(m, dict)]
    if len(messages) < 4:
        raise HTTPException(
            status_code=400,
            detail={"message": tr("Too few messages to compact", "对话还短，无需压缩")},
        )
    digest = _chat_message(
        "System",
        f"📦 已原地压缩：模型请求使用交接摘要与最近消息，原对话仍可在当前会话阅读。\n\n{summary[:4000]}",
    )
    digest["metadata"] = {
        "origin": {
            "kind": "compaction_summary",
            "trigger": "manual",
        }
    }
    state = retained_compaction_state(state, digest, keep_count=6)
    _commit_run_state(body.run_id, state)
    # 推送：HTTP 端点无 ws 句柄——前端 compact 成功后重连该 run 拉取新 state
    return {"ok": True, "kept": len(model_request_messages(state["messages"])) - 2}


class HandoffSummaryRequest(BaseModel):
    run_id: str
    task_note_materials: list[dict[str, Any]] | None = None
    model_id: str | None = None


@app.post("/api/yunbao/handoff/summary")
async def yunbao_handoff_summary(body: HandoffSummaryRequest, request: Request) -> dict[str, str]:
    """#65 H1：生成交接视角摘要（六节渲染文本）——前端交接卡可编辑。"""
    from src.continuation import build_handoff_package, build_handoff_summary

    _require_task_session(body.run_id)
    package = None
    try:
        if body.model_id:
            from src.handoff_core import package_from_chat_async, render_summary_text

            async def disconnected() -> None:
                while (await request.receive())["type"] != "http.disconnect":
                    pass

            operation = asyncio.create_task(package_from_chat_async(
                body.run_id, model_id=body.model_id, task_note_materials=body.task_note_materials,
            ))
            watcher = asyncio.create_task(disconnected())
            try:
                done, _ = await asyncio.wait((operation, watcher), return_when=asyncio.FIRST_COMPLETED)
                if watcher in done:
                    raise TaskNoteError("UPDATE_CANCELLED", "连接已断开，本次交接摘要已取消", 409)
                package = operation.result()
            finally:
                operation.cancel()
                watcher.cancel()
                await asyncio.gather(operation, watcher, return_exceptions=True)
            summary = render_summary_text(package) if package else ""
        elif body.task_note_materials:
            from src.handoff_core import render_summary_text

            package = await asyncio.to_thread(
                build_handoff_package, body.run_id, task_note_materials=body.task_note_materials,
            )
            summary = render_summary_text(package) if package else ""
        else:
            summary = await asyncio.to_thread(build_handoff_summary, body.run_id)
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    if not summary:
        raise HTTPException(
            status_code=400,
            detail={
                "message": tr("Nothing to hand off yet", "当前会话还没有可交接的内容")
            },
        )
    return {"summary": summary, **({"package": package.to_json()} if package else {})}


class HandoffRenderRequest(BaseModel):
    text: str


@app.post("/api/yunbao/handoff/render")
async def yunbao_handoff_render(body: HandoffRenderRequest) -> dict[str, str]:
    """#80：交接摘要统一渲染口——record 里可能是六节包 JSON（新）或五节纯文本（旧），
    前端展示前一律过这里：**仅当 JSON 包**时转六节【标题】文本；纯文本原样返回
    （旧五节/用户手改版保真——渲染不是再解析，六节文本本来就是可显形态）。"""
    from src.handoff_core import HandoffPackage, render_summary_text

    text = body.text.strip()
    if not text:
        return {"summary": ""}
    pkg = HandoffPackage.from_json(text)
    if pkg is None:
        return {"summary": text}
    rendered = render_summary_text(pkg)
    return {"summary": rendered or text}


@app.get("/api/workspace/media")
async def read_workspace_media(path: str, run_id: str = "") -> FileResponse:
    from src.workspace import (
        WorkspaceError,
        resolve_allowed_path,
        resolve_run_workspace_path,
    )

    try:
        workspace_path = resolve_run_workspace_path(run_id)
        target = resolve_allowed_path(path, workspace_path=str(workspace_path))
    except WorkspaceError as exc:
        raise _workspace_http_error(exc) from exc
    if not target.is_file():
        raise HTTPException(
            status_code=404,
            detail={
                "message": tr("File does not exist", "文件不存在"),
                "message_zh": "文件不存在",
            },
        )
    suffix = target.suffix.lower()
    media_type = {".mp4": "video/mp4", ".svg": "image/svg+xml"}.get(
        suffix, "application/octet-stream"
    )
    return FileResponse(target, media_type=media_type, filename=target.name)


# ── 云宝功能数据接入（博物馆 / 云图 / 桌宠设置）────────────────────────────
# 只用工作台自己的存储（get_storage_dir），零 ~/.ctyunpet；文件 I/O 一律 to_thread。


def _yunbao_http_error(exc: Exception) -> HTTPException:
    return HTTPException(
        status_code=400, detail={"message": str(exc), "message_zh": str(exc)}
    )


@app.get("/api/yunbao/museum")
async def yunbao_museum(
    kind: Literal["experience"] | None = Query(default=None),
    workspace_id: str | None = Query(default=None, min_length=1, max_length=128),
    unassociated: bool = Query(default=False),
    query: str = Query(default="", max_length=200),
    limit: int = Query(default=3, ge=1, le=3),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    from src.yunbao_data import YunbaoDataError, museum_items

    try:
        return await asyncio.to_thread(museum_items, kind=kind, workspace_id=workspace_id,
                                       unassociated=unassociated, query=query, limit=limit, offset=offset)
    except YunbaoDataError as exc:
        raise _yunbao_http_error(exc) from exc


# #79 储藏间端点组（拍板：用户创建/拖入才入间/主网格隐藏已入间）
@app.get("/api/yunbao/museum/rooms")
async def yunbao_museum_rooms() -> dict[str, Any]:
    from src.yunbao_artifacts import list_rooms

    return {"rooms": await asyncio.to_thread(list_rooms)}


class RoomCreateRequest(BaseModel):
    name: str


@app.post("/api/yunbao/museum/rooms")
async def yunbao_museum_room_create(body: RoomCreateRequest) -> dict[str, Any]:
    from src.yunbao_artifacts import create_room

    room = await asyncio.to_thread(create_room, body.name)
    if room is None:
        raise HTTPException(
            status_code=400,
            detail={"message": "房间名不能为空", "message_zh": "房间名不能为空"},
        )
    return {"room": room}


class RoomRenameRequest(BaseModel):
    id: str
    name: str


@app.post("/api/yunbao/museum/rooms/rename")
async def yunbao_museum_room_rename(body: RoomRenameRequest) -> dict[str, Any]:
    from src.yunbao_artifacts import rename_room

    if not await asyncio.to_thread(rename_room, body.id, body.name):
        raise HTTPException(
            status_code=400,
            detail={"message": "重命名失败", "message_zh": "重命名失败"},
        )
    return {"status": "renamed"}


class RoomDeleteRequest(BaseModel):
    id: str


@app.post("/api/yunbao/museum/rooms/delete")
async def yunbao_museum_room_delete(body: RoomDeleteRequest) -> dict[str, Any]:
    """删房间；藏品退回主馆不删文件。"""
    from src.yunbao_artifacts import delete_room

    await asyncio.to_thread(delete_room, body.id)
    return {"status": "deleted"}


class RoomAssignRequest(MuseumItemSelector):
    room: str = ""  # 空=移出回主馆


@app.post("/api/yunbao/museum/assign")
async def yunbao_museum_assign(body: RoomAssignRequest) -> dict[str, Any]:
    from src.yunbao_artifacts import assign_room

    try:
        ok = await asyncio.to_thread(assign_room, body.path, body.room, artifact_id=body.artifact_id)
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    except OSError as exc:
        error = TaskNoteError("STORAGE_FAILED", "移动未保存，原藏品已保留", 503)
        raise HTTPException(status_code=error.status, detail=error.detail) from exc
    if not ok:
        raise HTTPException(
            status_code=400, detail={"message": "移动失败", "message_zh": "移动失败"}
        )
    return {"status": "assigned"}


class MuseumRenameRequest(MuseumItemSelector):
    title: str


@app.post("/api/yunbao/museum/rename")
async def yunbao_museum_rename(body: MuseumRenameRequest) -> dict[str, Any]:
    """Image#174：藏品重命名（只改索引 title，文件不动）。"""
    from src.yunbao_artifacts import rename_ws_artifact

    try:
        ok = await asyncio.to_thread(rename_ws_artifact, body.path, body.title, artifact_id=body.artifact_id)
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    except OSError as exc:
        error = TaskNoteError("STORAGE_FAILED", "重命名未保存，原藏品已保留", 503)
        raise HTTPException(status_code=error.status, detail=error.detail) from exc
    if not ok:
        raise HTTPException(
            status_code=400,
            detail={"message": "重命名失败", "message_zh": "重命名失败"},
        )
    selector = {"artifact_id": body.artifact_id} if body.artifact_id is not None else {"path": body.path}
    return {"status": "renamed", **selector}


@app.get("/api/yunbao/media")
async def yunbao_media(path: str) -> Response:
    from src.yunbao_data import YunbaoDataError, resolve_yunbao_path

    try:
        target = await asyncio.to_thread(resolve_yunbao_path, path)
    except YunbaoDataError as exc:
        raise _yunbao_http_error(exc) from exc
    if not target.is_file():
        raise HTTPException(
            status_code=404,
            detail={"message": "文件不存在", "message_zh": "文件不存在"},
        )
    suffix = target.suffix.lower()
    if suffix == ".html":
        from fastapi.responses import HTMLResponse
        from src.yunbao_artifacts import make_html_embeddable

        try:
            html = await asyncio.to_thread(target.read_text, encoding="utf-8")
        except OSError as exc:
            raise HTTPException(
                status_code=500,
                detail={"message": str(exc), "message_zh": "网页读取失败"},
            ) from exc
        # Legacy artifacts are repaired in-memory.  User data is not rewritten,
        # while the embedded preview and browser exit both avoid a CDN stall.
        return HTMLResponse(make_html_embeddable(html))
    media_type = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".gif": "image/gif",
    }.get(suffix, "application/octet-stream")
    # #57：inline 而非 attachment——「在浏览器打开」要渲染页面，不是弹下载（filename= 会带
    # Content-Disposition: attachment，这是移植时继承的下载语义 bug）
    return FileResponse(
        target, media_type=media_type, content_disposition_type="inline"
    )


@app.get("/api/yunbao/graph")
async def yunbao_graph(since_days: int = 90) -> dict[str, Any]:
    # 云宝定制（#30 阶段②）：云图数据源从 ~/.ctyunpet（标准版云宝）切到工作台统一底座
    # memory.sqlite —— 工作台记忆独立，只收工作台对话（桌宠历史不导入）。
    # #59：since_days 时间窗（云宝 周7/月30/季90/全部0 四档），显著度 top-150+加星恒入。
    from src.memory_db import graph_conversations

    try:
        return await asyncio.to_thread(graph_conversations, 150, since_days)
    except (sqlite3.Error, OSError) as exc:
        raise HTTPException(503, detail={"message": "暂时无法读取云图，请稍后重试。"}) from exc


class MemoryStarRequest(BaseModel):
    run_id: str
    starred: bool = True


@app.post("/api/yunbao/memory/star")
async def yunbao_memory_star(body: MemoryStarRequest) -> dict[str, Any]:
    """#59/#44 星标闭环（照归档端点模式）：加星对话云图恒入不被截断。"""
    from src.memory_db import set_starred

    try:
        saved = await asyncio.to_thread(set_starred, body.run_id, body.starred)
    except (sqlite3.Error, OSError) as exc:
        raise HTTPException(503, detail={"message": "暂时无法保存星标，请稍后重试。"}) from exc
    if not saved:
        raise HTTPException(404, detail={"message": "找不到对应的对话，请刷新云图。"})
    return {"ok": True, "run_id": body.run_id, "starred": body.starred}


@app.get("/api/memory/conversations")
async def memory_conversations(limit: int = 50) -> dict[str, Any]:
    """最近对话列表（#30③ @接续选择器用），读统一底座 memory.sqlite。"""
    from src.memory_db import recent_conversations

    return {
        "conversations": await asyncio.to_thread(
            recent_conversations, max(1, min(limit, 200))
        )
    }


@app.get("/api/memory/search")
async def memory_search(q: str, limit: int = 50) -> dict[str, Any]:
    """#44 全文搜索（port 云宝 body_lower 检索）——@接续选择器/历史检索用。"""
    from src.memory_db import search

    return {
        "conversations": await asyncio.to_thread(search, q, max(1, min(limit, 200)))
    }


@app.get("/api/yunbao/welcome")
async def yunbao_welcome_endpoint() -> dict[str, Any]:
    """#42 欢迎语个性化（#30 记忆的展示窗，模板版非 LLM）：
    最近一段对话（可一键 @接续）+ 画像「最近在忙」一句。失败一律降级为空。"""
    from src import user_memory
    from src.memory_db import recent_conversations

    def _load() -> dict[str, Any]:
        recent = recent_conversations(1)
        focus: str | None = None
        try:
            text = user_memory.read_user_memory()
            m = re.search(r"#\s*最近在忙\s*\n+\s*(.+)", text)
            if m:
                line = m.group(1).strip().lstrip("-•（( ").strip()
                if line and "暂无" not in line:
                    focus = line[:40]
        except Exception:
            focus = None
        return {"recent": recent[0] if recent else None, "focus": focus}

    return await asyncio.to_thread(_load)


class MemoryOpenRequest(BaseModel):
    run_id: str


@app.post("/api/memory/open")
async def memory_open(body: MemoryOpenRequest) -> dict[str, bool]:
    """记一次对话打开（回访计数 +1）——云宝显著度公式的金标准信号（0.30 权重）。
    前端打开历史/云图节点时调，补齐审计发现的 bump_open_count 断链。"""
    from src.memory_db import bump_open_count

    await asyncio.to_thread(bump_open_count, body.run_id)
    return {"ok": True}


class CtyunCredentialsRequest(BaseModel):
    access_key: str
    secret_key: str


@app.post("/api/yunbao/ctyun-credentials")
async def yunbao_ctyun_credentials(body: CtyunCredentialsRequest) -> dict[str, bool]:
    """写 AK/SK 到 ~/.ctyun/config（与桌宠 / cli-kyzs 同源，科研场景工具直接可用）。"""
    from src.yunbao_data import write_ctyun_credentials

    ok = await asyncio.to_thread(
        write_ctyun_credentials, body.access_key, body.secret_key
    )
    return {"saved": ok}


class MuseumDeleteRequest(MuseumItemSelector):
    pass


@app.post("/api/yunbao/museum/delete")
async def yunbao_museum_delete(body: MuseumDeleteRequest) -> dict[str, Any]:
    from src.yunbao_data import YunbaoDataError, delete_museum_item
    from src.yunbao_artifacts import delete_ws_artifact

    try:
        if body.artifact_id is not None:
            ok = await asyncio.to_thread(delete_ws_artifact, None, artifact_id=body.artifact_id)
            if not ok:
                raise TaskNoteError("STORAGE_FAILED", "删除未完成，原藏品已保留，请重试", 503)
        else:
            ok = await asyncio.to_thread(delete_museum_item, body.path)
    except YunbaoDataError as exc:
        raise _yunbao_http_error(exc) from exc
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    except OSError as exc:
        error = TaskNoteError("STORAGE_FAILED", "删除失败，原内容已保留，请重新核对", 503)
        raise HTTPException(status_code=error.status, detail=error.detail) from exc
    return {"deleted": ok}


@app.get("/api/yunbao/briefing")
async def yunbao_briefing(force: bool = False) -> dict[str, Any]:
    """今日早报（#46）：桌宠采集 companion/activity.sqlite + 工作台 memory.sqlite 话题
    → LLM 温暖回顾 → 蒸馏写回 daily_journal（一天一份，force 重新生成）。"""
    from src.yunbao_activity import get_briefing

    try:
        return {"briefing": await asyncio.to_thread(get_briefing, force)}
    except ValueError as exc:
        raise HTTPException(
            status_code=422, detail={"message": str(exc), "message_zh": str(exc)}
        ) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=502,
            detail={
                "message": f"早报生成失败：{exc}",
                "message_zh": f"早报生成失败：{exc}",
            },
        ) from exc


@app.get("/api/yunbao/review")
async def yunbao_review(days: int = 7) -> dict[str, Any]:
    """这阵子的回顾（#46）：只读 daily_journal 蒸馏层 → LLM 阶段总结（不落库）。"""
    from src.yunbao_activity import generate_review

    try:
        return {
            "review": await asyncio.to_thread(generate_review, max(2, min(days, 30)))
        }
    except ValueError as exc:
        raise HTTPException(
            status_code=422, detail={"message": str(exc), "message_zh": str(exc)}
        ) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=502,
            detail={
                "message": f"回顾生成失败：{exc}",
                "message_zh": f"回顾生成失败：{exc}",
            },
        ) from exc


class PetSettingsRequest(BaseModel):
    settings: dict[str, Any]
    restart_pet: bool = True


@app.get("/api/yunbao/pet-settings")
async def get_pet_settings() -> dict[str, Any]:
    from src.yunbao_data import PET_SOUND_DEFAULTS, embedded_pet_app_path, read_pet_settings

    available = embedded_pet_app_path() is not None
    return {
        "available": available,
        "settings": await asyncio.to_thread(read_pet_settings) if available else {},
        "sound_defaults": PET_SOUND_DEFAULTS,
    }


@app.post("/api/yunbao/pet-settings")
async def save_pet_settings(body: PetSettingsRequest) -> dict[str, Any]:
    from src.yunbao_data import YunbaoDataError, write_pet_settings

    try:
        applied = await asyncio.to_thread(
            write_pet_settings, body.settings, restart_pet=body.restart_pet
        )
    except YunbaoDataError as error:
        raise HTTPException(status_code=409, detail={"message": str(error)}) from error
    return {"applied": applied, "restarted": body.restart_pet and bool(applied)}


def _workflow_human_checkpoint_id(run_id: str) -> str:
    session = _run_sessions.get(run_id)
    if session is None:
        return ""
    checkpoint = session.compiled.get_state(session.config).config
    value = (checkpoint or {}).get("configurable", {}).get("checkpoint_id", "")
    return value if isinstance(value, str) else ""


def _validate_human_decision_target(
    run_id: str, state: ClutchState, target: tuple[str, str],
) -> None:
    """Compare original tool/step or LangGraph checkpoint IDs before consuming it."""
    from src.mcp_pending import get_pending

    pending = get_pending(run_id)
    approval = state.get("approval_required") or {}
    if pending is not None:
        expected = (pending.tool_call_id, pending.step_id)
    elif approval:
        expected = (str(approval.get("tool_call_id") or ""), str(approval.get("step_id") or ""))
    elif state.get("workflow_id"):
        checkpoint = _workflow_human_checkpoint_id(run_id) or state.get("human_checkpoint_id") or state["active_node_id"]
        expected = (f"workflow-gate:{checkpoint}", "")
    else:
        expected = ("", "")
    if state["status"] != "awaiting_human" or not target[0] or target != expected:
        raise HTTPException(status_code=409, detail={
            "code": "stale_human_interaction",
            "message": "原确认事项已变化或已处理，本次未提交；请核对当前卡片。",
        })


def _require_pending_approval_model(pending: Any, decision: str) -> None:
    model_id = pending.get("model_id") if isinstance(pending, dict) else pending.model_id
    if decision == "reject" or not model_id:
        return
    from src.models_config import get_router

    from src.llm.router import MissingModelCredentialError, ModelCredentialEndpointChangedError, model_execution_scope

    snapshot = pending.get("model_snapshot") if isinstance(pending, dict) else pending.model_snapshot
    try:
        router = get_router()
        with model_execution_scope(model_id, snapshot):
            spec, key = router.resolve_for_model(model_id)
            router.require_api_key(spec.provider_id, key, api_model=spec.api_model)
    except MissingModelCredentialError as exc:
        reason = str(exc) if isinstance(exc, ModelCredentialEndpointChangedError) else "原模型所需的连接凭据缺失。"
        raise HTTPException(status_code=409, detail={
            "code": "approval_model_unavailable",
            "message": f"{reason} 确认事项已保留，请恢复原模型服务或拒绝本次执行。",
        }) from exc
    except KeyError:
        raise HTTPException(status_code=409, detail={
            "code": "approval_model_unavailable",
            "message": "原回合使用的模型已不可用，确认事项和意见已保留；请恢复该模型或拒绝本次执行。",
        })


@app.post("/api/runs/{run_id}/human-decision")
async def human_decision_http(
    run_id: str, body: HumanDecisionRequest
) -> dict[str, Any]:
    _raise_if_session_frozen(run_id)
    from src.mcp_pending import get_pending
    from src.plain_chat_pool_queue import get_plain_chat_ws

    state = _get_or_create_run(run_id)
    target = (body.tool_call_id, body.step_id)
    _validate_human_decision_target(run_id, state, target)
    pending = get_pending(run_id)
    websocket = get_plain_chat_ws(run_id) or _NullWebSocket()
    if pending and pending.source == "flow_refine":
        _require_pending_approval_model(pending, body.decision)
        state = await _get_chat_runner().run_refinement(
            run_id,
            lambda: _handle_flow_refine_mcp_decision(websocket, run_id, state, body.decision, body.instructions, target),
            _WebSocketChatTransport(websocket, run_id),
        )
    elif pending:
        state = await _handle_plain_chat_mcp_decision(
            websocket, run_id, state, body.decision, body.instructions, target,
        )
    else:
        state, _patch, _message, _log = await asyncio.to_thread(
            _apply_human_decision, run_id, body.decision, body.instructions, target,
        )
    return {
        "run_id": run_id,
        "status": state["status"],
        "active_node_id": state["active_node_id"],
    }


def _clear_workflow_selection(run_id: str) -> ClutchState:
    from src.workflow_runtime import WorkflowBusyError
    from src.run_log_forwarder import get_forwarder

    _raise_if_session_frozen(run_id)
    lock = _workflow_command_locks.setdefault(run_id, threading.Lock())
    if not lock.acquire(blocking=False):
        raise WorkflowBusyError("工作流仍在执行或收尾，暂时不能取消选择。")
    try:
        state = _get_or_create_run(run_id)
        if state.get("status") in {"running", "awaiting_human"}:
            raise WorkflowBusyError("请先停止当前执行或处理待确认事项，再取消工作流。")
        patch = {"workflow_id": "", "workflow_start_message_id": "", "approval_required": None}
        state = _commit_run_state(run_id, _merge_patch(state, patch))
        _touch_session(run_id, workflow_id="")
        _run_sessions.pop(run_id, None)
        get_forwarder(run_id).emit_state_patch(patch, state["status"])
        return state
    finally:
        lock.release()


@app.post("/api/runs/{run_id}/workflow/clear")
async def clear_workflow_http(run_id: str) -> dict[str, Any]:
    state = await asyncio.to_thread(_clear_workflow_selection, run_id)
    return {"run_id": run_id, "state": state}


@app.post("/api/runs/{run_id}/reassign")
async def reassign_run(run_id: str, body: ReassignRequest) -> dict[str, str]:
    _raise_if_session_frozen(run_id)
    state, _patch, _message, _log = await asyncio.to_thread(
        _apply_human_decision, run_id, "retry", body.instructions,
    )
    return {"run_id": run_id, "status": state["status"]}


@app.post("/api/runs/start")
async def start_run(body: StartRunRequest) -> dict[str, Any]:
    try:
        run_id = f"run_{uuid.uuid4().hex[:8]}"
        state = await asyncio.to_thread(
            _run_workflow,
            run_id,
            body.workflow_id,
            body.instruction,
            body.client_message_id,
            body.task_note_materials,
            body.model_id,
            **({"skill_invocations": body.skill_invocations} if body.skill_invocations else {}),
        )
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    except WorkflowValidationError as exc:
        raise _validation_http_error(exc) from exc

    logger.info(
        "Run started",
        extra={
            "run_id": run_id,
            "node_id": state["active_node_id"],
            "source": "orchestrator",
            "level": "info",
            "message": f"workflow={body.workflow_id}",
            "timestamp": _iso_timestamp(),
        },
    )
    return {
        "run_id": run_id,
        "status": state["status"],
        "state": _serialize_clutch_state(state),
    }


@app.post("/api/runs/{run_id}/start")
async def start_run_on_session(run_id: str, body: StartRunRequest) -> dict[str, Any]:
    _raise_if_session_frozen(run_id)
    try:
        state = await asyncio.to_thread(
            _run_workflow,
            run_id,
            body.workflow_id,
            body.instruction,
            body.client_message_id,
            body.task_note_materials,
            body.model_id,
            **({"skill_invocations": body.skill_invocations} if body.skill_invocations else {}),
        )
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    except WorkflowValidationError as exc:
        raise _validation_http_error(exc) from exc

    logger.info(
        "Session workflow started",
        extra={
            "run_id": run_id,
            "node_id": state["active_node_id"],
            "source": "orchestrator",
            "level": "info",
            "message": f"workflow={body.workflow_id}",
            "timestamp": _iso_timestamp(),
        },
    )
    return {
        "run_id": run_id,
        "status": state["status"],
        "state": _serialize_clutch_state(state),
    }


@app.get("/api/runs/{run_id}/state")
async def get_run_state(run_id: str, message_page: bool = False) -> dict[str, Any]:
    from src.run_state_store import sync_run_state_from_disk

    state = sync_run_state_from_disk(run_id, _get_or_create_run(run_id))
    _run_states[run_id] = state
    return {"run_id": run_id, "state": _serialize_clutch_state(state, page_messages=message_page)}


@app.get("/api/runs/{run_id}/messages")
async def get_run_message_page(run_id: str, before: str) -> dict[str, Any]:
    from src.chat_ws_events import read_chat_message_page

    state = _get_or_create_run(run_id)
    try:
        page = read_chat_message_page(state["messages"], before=before)
    except ValueError as exc:
        raise HTTPException(409, detail={"code": "history_cursor_changed",
                                       "message": "历史已更新，请重新打开会话后再读取。"}) from exc
    return {"run_id": run_id, "before": before, **page}


@app.get("/api/runs/{run_id}/debug")
async def get_run_debug(
    run_id: str,
    logs_limit: int | None = None,
    audit_limit: int | None = None,
) -> dict[str, Any]:
    if not debug_api_enabled():
        raise HTTPException(status_code=404, detail={"message": "Not found"})

    from src.run_debug import build_run_debug_payload

    state = _get_or_create_run(run_id)
    return build_run_debug_payload(
        run_id,
        state,
        logs_limit=logs_limit,
        audit_limit=audit_limit,
    )


class SessionArchiveRequest(BaseModel):
    """归档/取消归档（#51 云宝定制）：run_history.archived 主真源 + memory.sqlite 同步（云图过滤）。"""

    run_id: str
    archived: bool = True


class SessionFreezeRequest(BaseModel):
    run_id: str
    frozen: bool = True


class SessionDetachRequest(BaseModel):
    run_id: str


class SessionExpertRequest(BaseModel):
    expert_id: str | None
    agent_id: str = "clutch-agent"


@app.post("/api/sessions/{run_id}/expert")
async def select_session_expert(run_id: str, body: SessionExpertRequest) -> dict[str, Any]:
    from src.agent_storage import get_agent_by_id, resolve_expert_snapshot
    from src.run_log_forwarder import get_forwarder
    from src.session_guard import raise_if_session_frozen

    record = _require_task_session(run_id)
    if record is None:
        raise HTTPException(404, detail={"message": "会话不存在"})
    raise_if_session_frozen(run_id)
    state = _get_or_create_run(run_id)
    if state.get("workflow_id") or record.get("workflow_id"):
        raise HTTPException(409, detail={"message": "工作流会话暂不支持召唤专家"})
    try:
        execution = get_agent_by_id(body.agent_id)
        if execution is None:
            raise ValueError("执行配置不存在")
        resolve_expert_snapshot(body.expert_id, execution_agent=execution)
    except ValueError as exc:
        raise HTTPException(400, detail={"message": str(exc)}) from exc
    patch = {"selected_expert_id": body.expert_id}
    state = _merge_patch(state, patch)
    _commit_run_state(run_id, state)
    get_forwarder(run_id).emit_state_patch(patch, state["status"])
    return {"run_id": run_id, **patch}


class SessionTreeDeleteRequest(BaseModel):
    run_id: str
    task_notes_confirmations: dict[str, TaskNoteClearConfirmation] = Field(default_factory=dict)


@app.post("/api/sessions/archive")
async def archive_session_endpoint(body: SessionArchiveRequest) -> dict[str, Any]:
    from src.memory_db import set_archived
    from src.run_history import list_runs, update_run_record
    from src.run_state_store import load_run_state

    def _apply() -> dict[str, Any] | None:
        record = next((row for row in list_runs() if row.get("run_id") == body.run_id), None)
        if record is None:
            return None
        state = _run_states.get(body.run_id) or load_run_state(body.run_id) or record
        if body.archived and (
            state.get("status") in {"running", "awaiting_human", "refining"}
            or state.get("pending_chat_queue")
            or any(job.get("status") == "running" for job in state.get("bg_jobs") or [])
        ):
            raise HTTPException(status_code=409, detail={"message": "任务仍在执行或有待发消息，请先停止并核对，再归档会话。"})
        record = update_run_record(body.run_id, {"archived": body.archived})
        if record is not None:
            set_archived(body.run_id, body.archived)
        return record

    record = await asyncio.to_thread(_apply)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail={"message": "会话不存在", "message_zh": "会话不存在"},
        )
    return {
        "status": "archived" if body.archived else "unarchived",
        "run_id": body.run_id,
    }


@app.post("/api/sessions/freeze")
async def freeze_session_endpoint(body: SessionFreezeRequest) -> dict[str, Any]:
    """Freeze keeps the conversation visible but prevents new execution."""

    from src.run_history import list_runs, update_run_record

    record = next(
        (row for row in list_runs() if row.get("run_id") == body.run_id), None
    )
    if record is None:
        raise HTTPException(
            status_code=404,
            detail={"message": "会话不存在", "message_zh": "会话不存在"},
        )
    if body.frozen:
        from src.task_notes_service import cancel_note_update
        from src.task_notes_store import record_lock

        # Close admission before awaiting Shell cleanup, including idle tasks
        # that have only a record request in flight. Same lock as record commit.
        with record_lock:
            update_run_record(body.run_id, {"frozen": True})
            cancel_note_update(body.run_id)
    if body.frozen and str(record.get("status") or "") == "running":
        try:
            await stop_run(body.run_id)
        except Exception:
            # Persisting the frozen gate is the safety boundary. A stop failure
            # is surfaced by the existing runtime status instead of reopening
            # execution.
            pass
    patch: dict[str, Any] = {"frozen": bool(body.frozen)}
    if body.frozen:
        # `frozen` is a durable task state, not merely an execution flag.  Keep
        # it visible in history so every client refresh renders the grey,
        # read-only card instead of reverting to an apparently idle session.
        patch["status"] = "frozen"
    elif str(record.get("status") or "") == "frozen":
        patch["status"] = "idle"
    updated = await asyncio.to_thread(update_run_record, body.run_id, patch)
    return {
        "status": "frozen" if body.frozen else "restored",
        "run_id": body.run_id,
        "record": updated,
    }


@app.post("/api/sessions/detach")
async def detach_session_tree_endpoint(body: SessionDetachRequest) -> dict[str, Any]:
    """Detach a non-root session and its descendants into a new task tree."""

    from src.run_history import list_runs, patch_run_records
    from src.session_tree import descendant_ids, parent_run_id, task_root_id

    records = list_runs()
    by_id = {str(row.get("run_id") or ""): row for row in records}
    record = by_id.get(body.run_id)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail={"message": "会话不存在", "message_zh": "会话不存在"},
        )
    if is_note_companion_record(record):
        raise HTTPException(
            status_code=409,
            detail={
                "message": "笔记陪写不能拆分为任务",
                "message_zh": "笔记陪写不能拆分为任务",
            },
        )
    old_root = task_root_id(records, body.run_id)
    if old_root == body.run_id:
        raise HTTPException(
            status_code=400,
            detail={
                "message": "第一棒不能从自身任务拆分",
                "message_zh": "第一棒不能从自身任务拆分",
            },
        )

    subtree = descendant_ids(records, body.run_id)
    source_parent = parent_run_id(record)
    patches: dict[str, dict[str, Any]] = {}
    removals: dict[str, set[str]] = {}
    for run_id in subtree:
        patches[run_id] = {"chain_id": body.run_id}
    patches[body.run_id].update(
        {
            "detached_from": source_parent,
            "detached_from_chain": old_root,
        }
    )
    removals[body.run_id] = {"handoff_from", "branch_of", "forked_at", "handed_off_to"}

    # The legacy singular back-reference is compatibility-only. Remove it when
    # it points into the detached subtree; children remain discoverable through
    # their own parent fields.
    if source_parent and source_parent in by_id:
        if str(by_id[source_parent].get("handed_off_to") or "") in set(subtree):
            removals[source_parent] = {"handed_off_to"}
    changed = await asyncio.to_thread(
        patch_run_records,
        patches,
        remove_fields=removals,
    )
    return {
        "status": "detached",
        "run_id": body.run_id,
        "old_root_id": old_root,
        "new_root_id": body.run_id,
        "affected_run_ids": subtree,
        "records": changed,
    }


class SessionRenameRequest(BaseModel):
    run_id: str
    title: str


@app.post("/api/sessions/rename")
async def rename_session_endpoint(body: SessionRenameRequest) -> dict[str, Any]:
    """#72 会话重命名（Image#137/#149）：手动定名后 is_default_session_title=False，
    autoTitle 门控（#50）天然不再覆盖。"""
    from src.run_history import update_run_record

    title = body.title.strip()[:80]
    if not title:
        raise HTTPException(
            status_code=400,
            detail={"message": "标题不能为空", "message_zh": "标题不能为空"},
        )

    def _apply() -> dict[str, Any] | None:
        record = update_run_record(body.run_id, {"title": title})
        if record is not None:
            # P4 关联缺口（#72 遗漏面）：同步永久底座——云图/@接续/搜索显新名（archive set_archived 同款双写）
            from src.memory_db import set_title

            set_title(body.run_id, title)
        return record

    record = await asyncio.to_thread(_apply)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail={"message": "会话不存在", "message_zh": "会话不存在"},
        )
    return {"status": "renamed", "run_id": body.run_id, "title": title}


def _require_idle_for_record_clear(state: dict[str, Any]) -> None:
    if (state.get("status") in {"running", "awaiting_human", "refining"}
            or state.get("pending_chat_queue")
            or any(job.get("status") == "running" for job in state.get("bg_jobs") or [])):
        raise TaskNoteError("UPDATE_IN_PROGRESS", "任务仍在执行或有待发消息，请先停止并核对", 409)


async def _prepare_native_record_delete(run_id: str) -> dict[str, Any] | None:
    from src.run_history import get_run_record

    record = get_run_record(run_id)
    if record is None or "runtime_ref" not in record:
        return None
    from src.pragma_task_host import PragmaSourceError, active_hosts, read_runtime_source

    if run_id in active_hosts:
        raise TaskNoteError("UPDATE_IN_PROGRESS", "原生任务宿主尚未退出，请先停止并核对", 409)
    try:
        source = await read_runtime_source(run_id, page_limit=1)
    except PragmaSourceError as error:
        raise TaskNoteError(error.code, str(error), error.status) from error
    if (source.get("execution") or {}).get("status") not in {"succeeded", "failed", "cancelled"}:
        raise TaskNoteError("UPDATE_IN_PROGRESS", "原生任务尚未结束，请先停止并核对", 409)
    return record


def _restore_chat_archive(
    backup_path: Path, expected_state: dict[str, Any] | None,
) -> dict[str, Any]:
    """Original run/product owners restore together; never replace newer writes."""
    from src import annotation_store, task_notes_store
    from src.run_state_store import load_run_state, read_clear_archive

    with task_notes_store.record_lock, annotation_store._lock:
        archive = read_clear_archive(backup_path)
        original = archive["state"]
        run_id = archive["run_id"]
        if original is None:
            from src.pragma_task_host import active_hosts

            if run_id in active_hosts:
                raise TaskNoteError("UPDATE_IN_PROGRESS", "原生任务仍在运行，不能覆盖恢复", 409)
        for current in (load_run_state(run_id), _run_states.get(run_id)):
            if current is not None:
                _require_idle_for_record_clear(current)
                if original is None or (current != expected_state and current != original):
                    raise TaskNoteError("DOCUMENT_CHANGED", "已有新会话内容，不能覆盖恢复", 409)
        # Check every product target before restoring even the first owner.
        task_notes_store.require_recovery_target(run_id, archive["task_notes"])
        annotation_store.require_run_annotation_restore(run_id, archive["annotations"])
        errors = []
        restore_actions = [lambda: _commit_run_state(run_id, original)] if original is not None else []
        if archive["has_companion"]:
            restore_actions.extend([
                lambda: task_notes_store.restore_recovery(run_id, archive["task_notes"], progress_state=original),
                lambda: annotation_store.restore_run_annotations(run_id, archive["annotations"]),
            ])
        if archive.get("session_record") is not None:
            from src.run_history import _load_records, upsert_session

            records = _load_records()
            existing = next((item for item in records if item.get("run_id") == run_id), None)
            if existing is not None and existing != archive["session_record"]:
                raise TaskNoteError("DOCUMENT_CHANGED", "已有新会话元数据，不能覆盖恢复", 409)
            if original is None and any(
                item.get("run_id") != run_id and item.get("runtime_ref") == archive["session_record"]["runtime_ref"]
                for item in records
            ):
                raise TaskNoteError("DOCUMENT_CHANGED", "原 Mission 已属于其他任务，不能覆盖恢复", 409)
            restore_actions.append(lambda: upsert_session(archive["session_record"]))
        for restore in restore_actions:
            try:
                restore()
            except (OSError, ValueError) as exc:
                errors.append(str(exc))
        if errors:
            raise TaskNoteError("STORAGE_FAILED", f"恢复未完成：{'；'.join(errors)}；恢复资料：{backup_path}", 503)
        return archive


def _clear_chat_with_recovery(
    state: ClutchState, confirmation: TaskNoteClearConfirmation | None,
) -> ClutchState:
    from src import annotation_store, task_notes_store
    from src.run_state_store import archive_run_state_before_clear
    from src.task_notes_service import cancel_note_update

    run_id = state["run_id"]
    with task_notes_store.record_lock, annotation_store._lock:
        _require_idle_for_record_clear(state)
        task_notes_store.require_clear_confirmation(run_id, confirmation)
        backup = archive_run_state_before_clear(state)
        cancel_note_update(run_id)
        cleared = _merge_patch(state, {"messages": [], "terminal_logs": [], "context_used": 0})
        try:
            task_notes_store.clear_active(run_id)
            annotation_store.delete_run_annotations(run_id=run_id)
            _commit_run_state(run_id, cleared)
        except (OSError, ValueError) as exc:
            _restore_chat_archive(backup, cleared)
            raise TaskNoteError("STORAGE_FAILED", f"清空未完成，原内容已恢复；恢复资料：{backup}", 503) from exc
        return cleared


@app.delete("/api/runs/{run_id}")
async def delete_run_endpoint(
    run_id: str, body: TaskNoteClearConfirmation | None = None,
) -> dict[str, str]:
    from src import annotation_store, task_notes_store
    from src.annotation_store import delete_run_annotations
    from src.memory_db import delete_conversation
    from src.run_history import _load_records, delete_session
    from src.run_state_store import archive_run_state_before_clear, delete_run_state, load_run_state
    from src.shell_session import get_shell_session_manager
    from src.yunbao_notes_context import clear_notes_context_for_run
    from src.task_notes_service import cancel_note_update

    try:
        task_notes_store.require_clear_confirmation(run_id, body)
        native_record = await _prepare_native_record_delete(run_id)
        # No await between validation, backup and mutation. Other main-loop
        # Runner actions cannot start halfway through this destructive section.
        with task_notes_store.record_lock, annotation_store._lock:
            task_notes_store.require_clear_confirmation(run_id, body)
            state = _run_states.get(run_id) or load_run_state(run_id)
            if state is not None:
                _require_idle_for_record_clear(state)
            session_record = next(
                (item for item in _load_records() if item.get("run_id") == run_id),
                None,
            )
            if native_record is not None:
                from src.pragma_task_host import active_hosts

                if run_id in active_hosts or session_record != native_record or state is not None:
                    raise TaskNoteError("DOCUMENT_CHANGED", "原生任务已变化，未删除，请重新核对", 409)
            backup = (
                archive_run_state_before_clear(state, session_record=session_record)
                if state is not None or native_record is not None else None
            )
            cancel_note_update(run_id)
            try:
                get_shell_session_manager().release(run_id)
                task_notes_store.clear_active(run_id)
                delete_run_annotations(run_id=run_id)
                delete_run_state(run_id)
                delete_session(run_id)
                delete_conversation(run_id)
                clear_notes_context_for_run(run_id)
            except (OSError, ValueError):
                if backup is not None:
                    _restore_chat_archive(backup, None)
                raise
            _run_states.pop(run_id, None)
            _run_sessions.pop(run_id, None)
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail={"message": str(exc)}) from exc
    return {"status": "deleted", "run_id": run_id}


@app.post("/api/sessions/tree/delete")
async def delete_session_tree_endpoint(
    body: SessionTreeDeleteRequest,
) -> dict[str, Any]:
    """Delete a selected session subtree, or the whole task when root is selected."""

    from src.handoff_core import delete_handoff_files_for_runs
    from src.run_history import list_runs, patch_run_records
    from src.session_tree import (
        descendant_ids,
        parent_run_id,
        task_records,
        task_root_id,
    )
    from src.workspace import get_workspace

    records = list_runs()
    by_id = {str(row.get("run_id") or ""): row for row in records}
    record = by_id.get(body.run_id)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail={"message": "会话不存在", "message_zh": "会话不存在"},
        )
    if is_note_companion_record(record):
        raise HTTPException(
            status_code=409,
            detail={
                "message": "笔记陪写只能由笔记窗口关闭，不能作为任务树删除",
                "message_zh": "笔记陪写只能由笔记窗口关闭，不能作为任务树删除",
            },
        )
    root_id = task_root_id(records, body.run_id)
    if root_id == body.run_id:
        targets = [
            str(row.get("run_id") or "") for row in task_records(records, body.run_id)
        ]
    else:
        targets = descendant_ids(records, body.run_id)
    targets = [run_id for run_id in targets if run_id]
    target_set = set(targets)
    source_parent = parent_run_id(record)

    # Preflight the complete selected tree before deleting its first child.
    from src import task_notes_store
    from src.run_state_store import load_run_state
    try:
        for run_id in targets:
            task_notes_store.require_clear_confirmation(run_id, body.task_notes_confirmations.get(run_id))
            await _prepare_native_record_delete(run_id)
            target_state = _run_states.get(run_id) or load_run_state(run_id)
            if target_state is not None:
                _require_idle_for_record_clear(target_state)
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    for run_id in reversed(targets):
        await delete_run_endpoint(run_id, body.task_notes_confirmations.get(run_id))

    if source_parent and source_parent not in target_set:
        parent = by_id.get(source_parent) or {}
        if str(parent.get("handed_off_to") or "") in target_set:
            await asyncio.to_thread(
                patch_run_records,
                {},
                remove_fields={source_parent: {"handed_off_to"}},
            )

    workspace = get_workspace()
    removed_files: list[str] = []
    if workspace:
        removed_files = await asyncio.to_thread(
            delete_handoff_files_for_runs,
            str(workspace.get("workspace_path") or ""),
            target_set,
        )
    return {
        "status": "deleted",
        "root_id": root_id,
        "deleted_run_ids": targets,
        "deleted_handoff_files": removed_files,
    }


@app.post("/api/runs/{run_id}/stop")
async def stop_run(run_id: str) -> dict[str, str]:
    from src.plain_chat_pool_queue import get_plain_chat_ws

    websocket = get_plain_chat_ws(run_id)
    transport = _WebSocketChatTransport(websocket, run_id) if websocket else None
    try:
        state = await _get_chat_runner().stop(
            run_id, transport,
            log_line=stamp_log_line(tagged(TAG_WORKFLOW, "Run stopped by supervisor.")),
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise HTTPException(status_code=500, detail={
            "code": "run_stop_failed", "message": str(exc),
        }) from exc
    # Preserve a selected refine step. For a graph stopped for the first time,
    # infer its pause target through the original compiler snapshot helper.
    if state.get("workflow_id") and not state.get("refining_node_id"):
        session = _run_sessions.get(run_id)
        if session:
            state = _apply_workflow_refining_pause(run_id, session, prepend_log=False)
        else:
            state = _commit_run_state(run_id, _merge_patch(state, {
                "refining_node_id": state.get("active_node_id", ""),
            }))
        if transport:
            await transport.state_patch({"refining_node_id": state["refining_node_id"]})
    return {"run_id": run_id, "status": state["status"]}


@app.websocket("/ws/runs/{run_id}")
async def ws_run(websocket: WebSocket, run_id: str) -> None:
    if auth_required():
        ws_token = websocket.query_params.get("token")
        if not validate_token(ws_token):
            await websocket.close(code=4401, reason="Unauthorized")
            return
    await websocket.accept()
    from src.plain_chat_pool_queue import (
        register_plain_chat_ws,
        unregister_plain_chat_ws,
    )
    from src.run_state_store import sync_run_state_from_disk

    try:
        state = sync_run_state_from_disk(run_id, _get_or_create_run(run_id))
    except RunStateReadError as exc:
        await _send_error_event(websocket, run_id, code=exc.code, message=str(exc))
        await websocket.close(code=1011)
        return
    from src.workspace_attachments import bind_attachment_draft

    try:
        bind_attachment_draft(run_id, websocket, state)
    except WorkspaceRegistryError as exc:
        await _send_error_event(websocket, run_id, code="workspace_registry_unavailable", message=str(exc))
        await websocket.close(code=1013)
        return
    register_plain_chat_ws(run_id, websocket)
    _run_states[run_id] = state
    _setup_run_log_forwarder(run_id)
    from src.run_log_forwarder import get_forwarder

    forwarder = get_forwarder(run_id)
    loop = asyncio.get_running_loop()

    from src.foreground_shell import (
        register_foreground_notifier,
        unregister_foreground_notifier,
    )

    def foreground_notifier(
        notified_run_id: str,
        payload: dict[str, Any] | None,
    ) -> None:
        if notified_run_id != run_id:
            return
        asyncio.run_coroutine_threadsafe(
            _apply_foreground_shell_update(websocket, run_id, payload),
            loop,
        )

    register_foreground_notifier(run_id, foreground_notifier)

    async def ws_log_emit(line: str, node_id: str) -> None:
        current = _get_or_create_run(run_id)
        await _notify_run_state(
            websocket,
            run_id,
            current,
            {"terminal_logs": list(current["terminal_logs"])},
        )
        await _send_log_event(websocket, run_id, line, node_id=node_id)

    async def ws_state_patch_emit(patch: dict[str, Any], status: str) -> None:
        current = _get_or_create_run(run_id)
        await _notify_run_state(websocket, run_id, current, patch)

    async def ws_message_emit(message: dict[str, Any], node_id: str) -> None:
        await _send_message_event(websocket, run_id, message, node_id)

    async def ws_hybrid_execution_emit(
        message_id: str,
        raw_output: str | None,
        output_events: list[dict[str, Any]] | None,
    ) -> None:
        await _send_hybrid_execution_event(
            websocket,
            run_id,
            message_id=message_id,
            raw_output=raw_output,
            output_events=output_events,
        )

    async def ws_error_emit(code: str, message: str) -> None:
        await _send_error_event(
            websocket,
            run_id,
            code=code,
            message=message,
        )

    async def ws_task_note_emit(attention: dict[str, Any] | None) -> None:
        await _try_ws_notify(websocket.send_json({
            "event": "task_note_attention",
            "data": {"run_id": run_id, "attention": attention, "node_id": "",
                     "source": "task_notes", "level": "info", "timestamp": _iso_timestamp(),
                     "message": "任务检查阅读提示已更新"},
        }), run_id=run_id, what="task-note attention")

    forwarder.attach_ws(
        loop,
        ws_log_emit,
        ws_state_patch_emit,
        ws_message_emit,
        ws_hybrid_execution_emit,
        error_emit=ws_error_emit,
        task_note_emit=ws_task_note_emit,
    )

    logger.info(
        "WebSocket connected",
        extra={
            "run_id": run_id,
            "node_id": state["active_node_id"],
            "source": "orchestrator",
            "level": "info",
            "message": "client connected",
            "timestamp": _iso_timestamp(),
        },
    )

    ws_loop = asyncio.get_running_loop()
    plain_chat_tasks: set[asyncio.Task[ClutchState]] = set()

    async def _start_plain_chat_turn(
        text: str,
        agent_id: str | None,
        session_model_id: str | None,
        client_message_id: str | None = None,
        scenario: str | None = None,
        continue_from: str | None = None,
        handoff_summary: str | None = None,
        goal_objective: str | None = None,
        task_note_materials: list[dict[str, Any]] | None = None,
        expert_selection: dict[str, Any] | None = None,
        skill_invocations: object = None,
        continuation: bool = False,
        queued_message_id: str | None = None,
    ) -> None:
        current_state = _get_or_create_run(run_id)
        task = asyncio.create_task(
            _handle_plain_chat(
                websocket,
                run_id,
                current_state,
                text,
                agent_id=agent_id,
                session_model_id=session_model_id,
                client_message_id=client_message_id,
                scenario=scenario,
                continue_from=continue_from,
                handoff_summary=handoff_summary,
                goal_objective=goal_objective,
                task_note_materials=task_note_materials,
                expert_selection=expert_selection or {},
                skill_invocations=skill_invocations,
                continuation=continuation,
                queued_message_id=queued_message_id,
            )
        )
        plain_chat_tasks.add(task)
        task.add_done_callback(_plain_chat_done)

    def _plain_chat_done(task: asyncio.Task[ClutchState]) -> None:
        nonlocal state
        plain_chat_tasks.discard(task)
        if task.cancelled():
            return
        exc = task.exception()
        if exc is not None:
            logger.exception("plain chat task failed run_id=%s", run_id, exc_info=exc)
            loop = ws_loop
            loop.create_task(_recover_stuck_plain_chat(run_id))
            return
        try:
            state = task.result()
        except Exception:
            logger.exception("plain chat task result failed run_id=%s", run_id)

    async def _resume_socket_decision(decision: str, instructions: str, target: tuple[str, str]) -> ClutchState:
        from src.mcp_pending import get_pending

        current = _get_or_create_run(run_id)
        try:
            _validate_human_decision_target(run_id, current, target)
            pending = get_pending(run_id)
            if pending and pending.source == "flow_refine":
                return await _get_chat_runner().run_refinement(
                    run_id,
                    lambda: _handle_flow_refine_mcp_decision(websocket, run_id, current, decision, instructions, target),
                    _WebSocketChatTransport(websocket, run_id),
                )
            if not current.get("workflow_id"):
                if pending is None:
                    await _send_error_event(websocket, run_id, code="no_pending_approval",
                                            message="No pending interaction to resolve.")
                    return current
                return await _handle_plain_chat_mcp_decision(websocket, run_id, current, decision, instructions, target)
            resumed, patch, _message, _log = await asyncio.to_thread(
                _apply_human_decision, run_id, decision, instructions, target,
            )
        except HTTPException as exc:
            await _send_error_event(websocket, run_id, code=exc.detail["code"], message=exc.detail["message"])
            return _get_or_create_run(run_id)
        except (WorkflowRecoveryError, ApprovalStorageError) as exc:
            await _send_error_event(websocket, run_id, code=exc.code, message=str(exc))
            return _get_or_create_run(run_id)
        await _notify_run_state(websocket, run_id, resumed, patch)
        if resumed["status"] == "awaiting_human":
            approval = resumed.get("approval_required")
            prompt = (f"工具 {approval.get('func_name', 'tool')} 正在等待输入或确认。"
                      if approval else "检查未通过，等待人工确认。")
            await _send_human_required(websocket, run_id,
                                       node_id=resumed["active_node_id"], prompt=prompt)
        return resumed

    try:
        from src.task_notes_service import note_attention
        attention = note_attention(run_id)
        await _send_state_patch(
            websocket,
            run_id,
            dict(state),
            snapshot=True,
            task_notes={"attention": attention.model_dump(mode="json") if attention else None},
        )
        if state["status"] == "awaiting_human":
            if state.get("workflow_id") and not state.get("approval_required"):
                await _send_validation_result(
                    websocket,
                    run_id,
                    node_id=state["active_node_id"],
                    passed=False,
                    message=tr(
                        "Evaluator checks failed, waiting for human approval.",
                        "Evaluator 检查未通过，等待人工审批。",
                    ),
                )
                approval_prompt = tr(
                    "Checks failed, waiting for human confirmation.",
                    "检查未通过，等待人工确认。",
                )
            else:
                approval = state.get("approval_required") or {}
                tool_name = str(approval.get("func_name") or "tool")
                approval_prompt = tr(
                    f"Tool {tool_name} is waiting for approval.",
                    f"工具 {tool_name} 正在等待确认。",
                )
            await _send_human_required(
                websocket,
                run_id,
                node_id=state["active_node_id"],
                prompt=approval_prompt,
            )
        if _is_terminal_status(state["status"]):
            await _send_run_completed(websocket, run_id, state)

        while True:
            raw = await websocket.receive_text()
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                payload = {"raw": raw}

            # HTTP workflow start/clear and background execution replace the
            # canonical snapshot while this socket stays connected. Route each
            # new command from that owner, not the state captured at connect.
            state = _get_or_create_run(run_id)

            logger.info(
                "WebSocket message received",
                extra={
                    "run_id": run_id,
                    "node_id": state["active_node_id"],
                    "source": "orchestrator",
                    "level": "info",
                    "message": raw,
                    "timestamp": _iso_timestamp(),
                },
            )

            patch: dict[str, Any] = {}
            if isinstance(payload, dict) and (
                (payload.get("text") and not payload.get("action"))
                or payload.get("action") in {"human_decision", "continue_run"}
            ) and _session_is_frozen(run_id):
                await _send_error_event(
                    websocket,
                    run_id,
                    code="session_frozen",
                    message="会话已冻结，请在交接关系中恢复后再继续。",
                    request_id=str(payload.get("client_message_id") or "") or None,
                )
                continue
            if (
                isinstance(payload, dict)
                and payload.get("text")
                and not payload.get("action")
            ):
                text = str(payload["text"])
                agent_id = str(payload.get("agent_id", "")).strip() or None
                session_model_id = str(payload.get("model_id", "")).strip() or None
                client_message_id = (
                    str(payload.get("client_message_id", "")).strip() or None
                )
                scenario = str(payload.get("scenario", "")).strip() or None
                # 云宝定制（#30③ @接续）：首条消息带 continue_from → 注入目标历史对话上下文
                continue_from = str(payload.get("continue_from", "")).strip() or None
                # 云宝定制（#65 handoff）：交接新段首条带编辑后摘要 → 注入优先于自动摘要
                handoff_summary = (
                    str(payload.get("handoff_summary", "")).strip() or None
                )
                goal_objective = (
                    str(payload.get("goal_objective", "")).strip() or None
                )
                try:
                    task_note_materials = normalize_task_note_materials(
                        payload.get("task_note_materials")
                    )
                except TaskNoteError as exc:
                    await _send_error_event(
                        websocket, run_id, code=exc.detail["code"], message=str(exc),
                        request_id=client_message_id,
                    )
                    continue
                if state.get("workflow_id"):
                    if "expert_id" in payload:
                        await _send_error_event(websocket, run_id, code="expert_unavailable",
                                                message="工作流会话暂不支持召唤专家",
                                                request_id=client_message_id)
                        continue
                    try:
                        state = await _handle_workflow_chat_message(
                            websocket,
                            run_id,
                            state,
                            text,
                            agent_id,
                            client_message_id=client_message_id,
                            task_note_materials=task_note_materials,
                            **({"skill_invocations": payload["skill_invocations"]} if payload.get("skill_invocations") is not None else {}),
                        )
                    except TaskNoteError as exc:
                        await _send_error_event(
                            websocket, run_id, code=exc.detail["code"], message=str(exc),
                            request_id=client_message_id,
                        )
                        continue
                    except WorkflowRecoveryError as exc:
                        await _send_error_event(
                            websocket, run_id, code=exc.code, message=str(exc),
                            request_id=client_message_id,
                        )
                        continue
                else:
                    await _start_plain_chat_turn(
                        text,
                        agent_id,
                        session_model_id,
                        client_message_id,
                        scenario,
                        continue_from,
                        handoff_summary,
                        goal_objective,
                        task_note_materials,
                        expert_selection=payload,
                        skill_invocations=payload.get("skill_invocations"),
                    )
            elif (
                isinstance(payload, dict) and payload.get("action") == "human_decision"
            ):
                decision = str(payload.get("decision", "approve"))
                instructions = str(payload.get("instructions", ""))
                target = (str(payload.get("tool_call_id") or ""), str(payload.get("step_id") or ""))
                # Continue receiving Stop and queue actions while the owner runs.
                task = asyncio.create_task(_resume_socket_decision(decision, instructions, target))
                plain_chat_tasks.add(task)
                task.add_done_callback(_plain_chat_done)
            elif isinstance(payload, dict) and payload.get("action") == "stop_run":
                try:
                    await stop_run(run_id)
                    state = _get_or_create_run(run_id)
                except HTTPException as exc:
                    await _send_error_event(
                        websocket, run_id, code=exc.detail["code"],
                        message=exc.detail["message"],
                    )
            elif isinstance(payload, dict) and payload.get("action") == "kill_bg_job":
                job_id = str(payload.get("job_id") or "").strip()
                if job_id:
                    from subprocess import TimeoutExpired

                    from src.bg_jobs import kill_job

                    try:
                        await asyncio.to_thread(kill_job, run_id, job_id)
                    except (OSError, TimeoutExpired) as exc:
                        await _send_error_event(
                            websocket,
                            run_id,
                            code="background_stop_failed",
                            message=f"Background job {job_id}: {exc}",
                        )
            elif (
                isinstance(payload, dict)
                and payload.get("action") == "move_fg_to_background"
            ):
                from src.foreground_shell import transfer_to_background

                command_id = payload.get("command_id")
                if not isinstance(command_id, str) or not command_id.strip():
                    await _send_error_event(
                        websocket, run_id, code="foreground_identity_required",
                        message="缺少前台命令标识，请等待状态刷新后重试。",
                    )
                    continue
                try:
                    job = await asyncio.to_thread(
                        transfer_to_background, run_id, command_id=command_id,
                    )
                except (OSError, RuntimeError, ValueError) as exc:
                    await _send_error_event(
                        websocket, run_id, code="foreground_transfer_failed",
                        message=f"前台命令转后台失败：{exc}",
                    )
                else:
                    if job is None:
                        await _send_error_event(
                            websocket, run_id, code="foreground_command_unavailable",
                            message="该命令已结束或已移到后台，未操作其他命令。",
                        )
                # transfer_to_background publishes the authoritative bg_jobs
                # snapshot through the registered notifier. Do not add a
                # second synthetic Supervisor turn for the same transition.
            elif (
                isinstance(payload, dict)
                and payload.get("action") == "continue_run"
                and not state.get("workflow_id")
            ):
                await _start_plain_chat_turn(
                    str(payload.get("text") or "请继续完成刚才中断的任务。"),
                    str(payload.get("agent_id") or "") or None,
                    str(payload.get("model_id") or "") or None,
                    str(payload.get("client_message_id") or "") or None,
                    str(payload.get("scenario") or "") or None,
                    continuation=True,
                    queued_message_id=str(payload.get("queued_message_id") or "") or None,
                )
            elif isinstance(payload, dict) and payload.get("action") == "pty_attach":
                from src.interactive_pty_runtime import (
                    InteractivePtyError,
                    interactive_pty_manager,
                )
                from src.terminal_dispatch_runtime import (
                    resolve_run_execution_workspace,
                )
                from src.terminal_orchestra import (
                    _ensure_lane_cli_session_id,
                    ensure_primary_lane,
                    normalize_lane_id,
                    pty_session_key,
                )

                cli_tool = (
                    str(payload.get("cli_tool", "claude-cli")).strip() or "claude-cli"
                )
                lane_id = normalize_lane_id(
                    str(payload.get("lane_id", "primary")), state
                )
                workspace_issue = ""
                workspace_path = ""
                try:
                    workspace_path = resolve_run_execution_workspace(run_id, state)
                except RuntimeError as exc:
                    workspace_issue = str(exc)
                orch_patch = ensure_primary_lane(state, cli_tool=cli_tool)
                if orch_patch:
                    state = _merge_patch(state, orch_patch)
                    _commit_run_state(run_id, state)
                    await _notify_run_state(websocket, run_id, state, orch_patch)
                    lane_id = normalize_lane_id(lane_id, state)
                lane_cli_session_id: str | None = None
                ollama_model: str | None = None
                configured_agent_id = str(
                    payload.get("configured_agent_id") or ""
                ).strip()
                if configured_agent_id:
                    from src.agent_storage import get_agent_by_id

                    agent = get_agent_by_id(configured_agent_id)
                    if agent:
                        tag = str(agent.get("ollamaModel", "")).strip()
                        if tag:
                            ollama_model = tag
                for lane in state.get("pty_lanes") or []:
                    if (
                        isinstance(lane, dict)
                        and str(lane.get("lane_id") or "") == lane_id
                    ):
                        lane_cli_session_id = _ensure_lane_cli_session_id(lane)
                        _commit_run_state(run_id, state)
                        if cli_tool in {"ollama-cli", "ollama"} and not ollama_model:
                            lane_cfg_id = str(
                                lane.get("configured_agent_id") or ""
                            ).strip()
                            if lane_cfg_id:
                                from src.agent_storage import get_agent_by_id

                                agent = get_agent_by_id(lane_cfg_id)
                                if agent:
                                    tag = str(agent.get("ollamaModel", "")).strip()
                                    if tag:
                                        ollama_model = tag
                        break
                session_key = pty_session_key(run_id, lane_id)
                if workspace_issue or not workspace_path:
                    await _send_pty_session_status(
                        websocket,
                        run_id,
                        "blocked",
                        detail=workspace_issue
                        or "No workspace authorized for interactive PTY",
                        lane_id=lane_id,
                    )
                else:
                    try:
                        session = await asyncio.to_thread(
                            interactive_pty_manager.attach,
                            session_key,
                            workspace_path=workspace_path,
                            cli_tool=cli_tool,
                            cli_session_id=lane_cli_session_id,
                            ollama_model=ollama_model,
                        )
                        await _send_pty_session_status(
                            websocket,
                            run_id,
                            session.status.value,
                            detail="Interactive PTY attached",
                            lane_id=lane_id,
                        )
                    except (InteractivePtyError, OSError) as exc:
                        await _send_pty_session_status(
                            websocket,
                            run_id,
                            "blocked",
                            detail=str(exc),
                            lane_id=lane_id,
                        )
                    except Exception as exc:
                        await _send_pty_session_status(
                            websocket,
                            run_id,
                            "blocked",
                            detail=str(exc),
                            lane_id=lane_id,
                        )
            elif isinstance(payload, dict) and payload.get("action") == "pty_detach":
                from src.interactive_pty_runtime import interactive_pty_manager
                from src.terminal_orchestra import normalize_lane_id, pty_session_key

                lane_id = normalize_lane_id(
                    str(payload.get("lane_id", "primary")), state
                )
                await asyncio.to_thread(
                    interactive_pty_manager.detach, pty_session_key(run_id, lane_id)
                )
                await _send_pty_session_status(
                    websocket,
                    run_id,
                    "detached",
                    detail="Interactive PTY detached",
                    lane_id=lane_id,
                )
            elif isinstance(payload, dict) and payload.get("action") == "pty_input":
                from src.interactive_pty_runtime import (
                    InteractivePtyError,
                    interactive_pty_manager,
                )
                from src.terminal_orchestra import normalize_lane_id, pty_session_key

                data = str(payload.get("data", ""))
                lane_id = normalize_lane_id(
                    str(payload.get("lane_id", "primary")), state
                )
                if data:
                    try:
                        await asyncio.to_thread(
                            interactive_pty_manager.write_input,
                            pty_session_key(run_id, lane_id),
                            data,
                        )
                    except InteractivePtyError as exc:
                        await _send_pty_session_status(
                            websocket,
                            run_id,
                            "blocked",
                            detail=str(exc),
                            lane_id=lane_id,
                        )
            elif isinstance(payload, dict) and payload.get("action") == "pty_resize":
                from src.interactive_pty_runtime import interactive_pty_manager
                from src.terminal_orchestra import normalize_lane_id, pty_session_key

                cols = int(payload.get("cols", 80))
                rows = int(payload.get("rows", 24))
                lane_id = normalize_lane_id(
                    str(payload.get("lane_id", "primary")), state
                )
                await asyncio.to_thread(
                    interactive_pty_manager.resize,
                    pty_session_key(run_id, lane_id),
                    cols,
                    rows,
                )
            elif (
                isinstance(payload, dict)
                and payload.get("action") == "dispatch_preview"
            ):
                from src.terminal_orchestra import preview_dispatch, serialize_preview

                text = str(payload.get("text", "")).strip()
                preview = preview_dispatch(state, text)
                if preview is None:
                    await websocket.send_text(
                        json.dumps(
                            {
                                "event": "dispatch_preview",
                                "data": {
                                    "run_id": run_id,
                                    "ok": False,
                                    "error": "输入需包含 @目标 Agent",
                                },
                            }
                        )
                    )
                else:
                    await websocket.send_text(
                        json.dumps(
                            {
                                "event": "dispatch_preview",
                                "data": {
                                    "run_id": run_id,
                                    "ok": True,
                                    "preview": serialize_preview(preview),
                                },
                            }
                        )
                    )
            elif (
                isinstance(payload, dict)
                and payload.get("action") == "dispatch_confirm"
            ):
                from src.interactive_pty_runtime import interactive_pty_manager
                from src.terminal_dispatch_runtime import (
                    finalize_handoff_dispatch,
                    resolve_run_execution_workspace,
                )
                from src.terminal_orchestra import (
                    confirm_dispatch,
                    DispatchCapacityError,
                    preview_dispatch,
                    serialize_preview,
                )

                text = str(payload.get("text", "")).strip()
                active_chips = payload.get("active_sources")
                chip_list = (
                    [str(x) for x in active_chips]
                    if isinstance(active_chips, list)
                    else None
                )
                preview = preview_dispatch(state, text)
                if preview is None:
                    await websocket.send_text(
                        json.dumps(
                            {
                                "event": "dispatch_error",
                                "data": {"run_id": run_id, "error": "无法解析派发"},
                            }
                        )
                    )
                else:
                    try:
                        workspace_path = resolve_run_execution_workspace(run_id, state)
                    except RuntimeError as exc:
                        await websocket.send_text(
                            json.dumps(
                                {
                                    "event": "dispatch_error",
                                    "data": {"run_id": run_id, "error": str(exc)},
                                }
                            )
                        )
                        continue
                    is_handoff = preview.dispatch_mode == "handoff"
                    prior_dispatch_history = list(state.get("dispatch_log") or [])
                    chat_messages = list(state.get("messages") or [])
                    lane_transcripts = (
                        payload.get("lane_transcripts")
                        if isinstance(payload.get("lane_transcripts"), list)
                        else []
                    )
                    try:
                        patch = confirm_dispatch(
                            state,
                            preview=preview,
                            prompt=text,
                            workspace_path=workspace_path,
                            active_chips=chip_list,
                            target_configured_agent_id=str(
                                payload.get("target_configured_agent_id") or ""
                            ),
                            target_configured_agent_name=str(
                                payload.get("target_configured_agent_name") or ""
                            ),
                            lane_transcripts=lane_transcripts,
                            chat_messages=chat_messages,
                            skip_llm_summary=is_handoff,
                        )
                    except DispatchCapacityError as exc:
                        await websocket.send_text(json.dumps({
                            "event": "dispatch_error",
                            "data": {"run_id": run_id, "error": str(exc)},
                        }))
                        continue
                    sessions_to_close = patch.pop("pty_sessions_to_close", [])
                    for session_key in sessions_to_close:
                        await asyncio.to_thread(
                            interactive_pty_manager.close, session_key
                        )
                    state = _merge_patch(state, patch)
                    _commit_run_state(run_id, state)
                    _touch_session(
                        run_id,
                        title=text.strip()[:80] or "New session",
                        status=state["status"],
                    )
                    await _notify_run_state(websocket, run_id, state, patch)
                    if is_handoff:
                        dispatch_log = patch.get("dispatch_log") or []
                        added_entry = dispatch_log[-1] if dispatch_log else None
                        if isinstance(added_entry, dict):
                            handoff_sources = list(
                                chip_list if chip_list is not None else preview.sources
                            ) or ["工作区"]

                            def _apply_async_dispatch_patch(
                                target_run_id: str,
                                next_patch: dict[str, Any],
                            ) -> dict[str, Any]:
                                current = _get_or_create_run(target_run_id)
                                return _commit_run_state(
                                    target_run_id,
                                    _merge_patch(current, next_patch),
                                )

                            async def _publish_async_dispatch_patch(
                                target_run_id: str,
                                stored_state: dict[str, Any],
                                next_patch: dict[str, Any],
                            ) -> None:
                                nonlocal state
                                state = stored_state  # type: ignore[assignment]
                                await _try_ws_notify(
                                    _notify_run_state(
                                        websocket,
                                        target_run_id,
                                        stored_state,  # type: ignore[arg-type]
                                        next_patch,
                                    ),
                                    run_id=target_run_id,
                                    what="terminal handoff state",
                                )

                            handoff_task = asyncio.create_task(
                                finalize_handoff_dispatch(
                                    run_id=run_id,
                                    workspace_path=workspace_path,
                                    sources=handoff_sources,
                                    target=preview.target,
                                    task=preview.task,
                                    prompt=text,
                                    file_refs=list(preview.file_refs or []),
                                    dispatch_history=prior_dispatch_history,
                                    lane_transcripts=lane_transcripts,
                                    chat_messages=chat_messages,
                                    custom_file_name=str(
                                        added_entry.get("handoff_file") or ""
                                    ),
                                    entry_id=str(added_entry.get("id") or ""),
                                    load_state=lambda target_run_id: dict(
                                        _get_or_create_run(target_run_id)
                                    ),
                                    apply_state_patch=_apply_async_dispatch_patch,
                                    publish_state_patch=_publish_async_dispatch_patch,
                                )
                            )
                            _terminal_dispatch_tasks.add(handoff_task)

                            def _handoff_task_done(
                                done: asyncio.Task[dict[str, Any]],
                            ) -> None:
                                _terminal_dispatch_tasks.discard(done)
                                if done.cancelled():
                                    return
                                error = done.exception()
                                if error is not None:
                                    logger.error(
                                        "Terminal handoff finalizer failed run_id=%s",
                                        run_id,
                                        exc_info=error,
                                    )

                            handoff_task.add_done_callback(_handoff_task_done)
                    if sessions_to_close:
                        await websocket.send_text(
                            json.dumps(
                                {
                                    "event": "pty_sessions_closed",
                                    "data": {"run_id": run_id, "mode": "dispatch"},
                                }
                            )
                        )
                    await websocket.send_text(
                        json.dumps(
                            {
                                "event": "dispatch_confirmed",
                                "data": {
                                    "run_id": run_id,
                                    "preview": serialize_preview(preview),
                                },
                            }
                        )
                    )
            elif isinstance(payload, dict) and payload.get("action") == "lane_focus":
                from src.terminal_orchestra import patch_lane_focus

                lane_id = str(payload.get("lane_id", "")).strip()
                if lane_id:
                    patch = patch_lane_focus(state, lane_id)
                    state = _merge_patch(state, patch)
                    _commit_run_state(run_id, state)
                    await _notify_run_state(websocket, run_id, state, patch)
            elif isinstance(payload, dict) and payload.get("action") == "lane_collapse":
                from src.terminal_orchestra import patch_lane_collapse

                lane_id = str(payload.get("lane_id", "")).strip()
                collapsed = bool(payload.get("collapsed", True))
                if lane_id:
                    patch = patch_lane_collapse(state, lane_id, collapsed=collapsed)
                    state = _merge_patch(state, patch)
                    _commit_run_state(run_id, state)
                    await _notify_run_state(websocket, run_id, state, patch)
            elif isinstance(payload, dict) and payload.get("action") == "lane_complete":
                from src.terminal_orchestra import patch_lane_complete

                lane_id = str(payload.get("lane_id", "")).strip()
                if lane_id:
                    patch = patch_lane_complete(state, lane_id)
                    state = _merge_patch(state, patch)
                    _commit_run_state(run_id, state)
                    await _notify_run_state(websocket, run_id, state, patch)
            elif (
                isinstance(payload, dict)
                and payload.get("action") == "pty_session_stats"
            ):
                from src.interactive_pty_runtime import interactive_pty_manager

                sessions = interactive_pty_manager.list_alive_for_run(run_id)
                await websocket.send_text(
                    json.dumps(
                        {
                            "event": "pty_session_stats",
                            "data": {
                                "run_id": run_id,
                                "total": len(sessions),
                                "sessions": sessions,
                            },
                        }
                    )
                )
            elif isinstance(payload, dict) and payload.get("action") == "pty_close_all":
                from src.interactive_pty_runtime import interactive_pty_manager
                from src.terminal_orchestra import patch_close_terminal_lanes

                patch = patch_close_terminal_lanes(state, keep_lane_id=None)
                for session_key in patch.pop("pty_sessions_to_close", []):
                    await asyncio.to_thread(interactive_pty_manager.close, session_key)
                interactive_pty_manager.close_for_run(run_id)
                state = _merge_patch(state, patch)
                _commit_run_state(run_id, state)
                await _notify_run_state(websocket, run_id, state, patch)
                await websocket.send_text(
                    json.dumps(
                        {
                            "event": "pty_sessions_closed",
                            "data": {"run_id": run_id, "mode": "all"},
                        }
                    )
                )
            elif (
                isinstance(payload, dict)
                and payload.get("action") == "pty_close_others"
            ):
                from src.interactive_pty_runtime import interactive_pty_manager

                keep_raw = payload.get("keep_lane_ids")
                keep_lane_ids: list[str] = []
                if isinstance(keep_raw, list):
                    keep_lane_ids = [
                        str(item).strip() for item in keep_raw if str(item).strip()
                    ]
                else:
                    lane_id = str(payload.get("lane_id", "")).strip()
                    if lane_id:
                        keep_lane_ids = [lane_id]
                interactive_pty_manager.close_for_run(
                    run_id, keep_lane_ids=keep_lane_ids
                )
                await websocket.send_text(
                    json.dumps(
                        {
                            "event": "pty_sessions_closed",
                            "data": {
                                "run_id": run_id,
                                "mode": "others",
                                "keep_lane_ids": keep_lane_ids,
                            },
                        }
                    )
                )
            elif (
                isinstance(payload, dict) and payload.get("action") == "pty_inject_ack"
            ):
                from src.terminal_orchestra import patch_dispatch_injection_done

                patch = patch_dispatch_injection_done(state)
                state = _merge_patch(state, patch)
                _commit_run_state(run_id, state)
                await _notify_run_state(websocket, run_id, state, patch)
            elif (
                isinstance(payload, dict) and payload.get("action") == "clear_messages"
            ):
                # Image#134：清空当前对话内容（消息+终端日志清零，会话与链字段保留）
                # #73：context_used 同步清零——清空对话=上下文归零，徽标回灰占位
                from src.run_state_store import sync_run_state_from_disk

                # Background callbacks can advance the canonical state after this
                # socket's local variable was last assigned. Re-read it before
                # comparing the client's destructive confirmation counts.
                state = sync_run_state_from_disk(run_id, _get_or_create_run(run_id))
                _run_states[run_id] = state
                expected_messages = payload.get("expected_message_count")
                expected_logs = payload.get("expected_terminal_log_count")
                confirmed = payload.get("confirmed") is True
                counts_match = (
                    isinstance(expected_messages, int)
                    and not isinstance(expected_messages, bool)
                    and expected_messages == len(state.get("messages") or [])
                    and isinstance(expected_logs, int)
                    and not isinstance(expected_logs, bool)
                    and expected_logs == len(state.get("terminal_logs") or [])
                )
                if not confirmed or not counts_match:
                    logger.warning(
                        "Rejected unconfirmed or stale clear_messages request "
                        "run_id=%s expected_messages=%r actual_messages=%d "
                        "expected_logs=%r actual_logs=%d",
                        run_id,
                        expected_messages,
                        len(state.get("messages") or []),
                        expected_logs,
                        len(state.get("terminal_logs") or []),
                    )
                    continue
                try:
                    raw_confirmation = payload.get("task_notes_confirmation")
                    confirmation = (
                        TaskNoteClearConfirmation.model_validate(raw_confirmation)
                        if raw_confirmation is not None else None
                    )
                    state = _clear_chat_with_recovery(state, confirmation)
                except (OSError, ValueError) as exc:
                    logger.exception("Unable to clear messages run_id=%s", run_id)
                    await _send_error_event(
                        websocket, run_id,
                        code=exc.detail["code"] if isinstance(exc, TaskNoteError) else "STORAGE_FAILED",
                        message=str(exc),
                    )
                    continue
                await _notify_run_state(
                    websocket,
                    run_id,
                    state,
                    {"messages": [], "terminal_logs": [], "context_used": 0},
                )
            elif (
                isinstance(payload, dict) and payload.get("action") == "clear_workflow"
            ):
                try:
                    state = await asyncio.to_thread(_clear_workflow_selection, run_id)
                    await _notify_run_state(websocket, run_id, state, dict(state))
                except WorkflowRecoveryError as exc:
                    await _send_error_event(websocket, run_id, code=exc.code, message=str(exc))
            else:
                await _send_error_event(
                    websocket,
                    run_id,
                    code="unsupported_action",
                    message=tr(
                        f"Unrecognized WebSocket payload: {payload!r}",
                        f"未识别的 WebSocket 载荷：{payload!r}",
                    ),
                )

    except RunStateReadError as exc:
        await _send_error_event(websocket, run_id, code=exc.code, message=str(exc))
        await websocket.close(code=1011)
    except WebSocketDisconnect:
        logger.info(
            "WebSocket disconnected",
            extra={
                "run_id": run_id,
                "node_id": state["active_node_id"],
                "source": "orchestrator",
                "level": "info",
                "message": "client disconnected",
                "timestamp": _iso_timestamp(),
            },
        )
    finally:
        unregister_plain_chat_ws(run_id, websocket)
        unregister_foreground_notifier(run_id, foreground_notifier)
        forwarder.detach_ws(ws_log_emit)


def _configure_plain_chat_pool_queue() -> None:
    """Inject application callbacks without making the queue import this module."""
    from src.plain_chat_pool_queue import set_refresh_handler, set_resume_handler

    set_resume_handler(_resume_pool_queued_turn)
    set_refresh_handler(_refresh_pool_queued_run_states)


_configure_plain_chat_pool_queue()
