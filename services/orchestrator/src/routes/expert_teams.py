"""Independent native task entry; never converts an existing conversation."""

import asyncio
import base64
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from src.pragma_source import PragmaSourceError, prepare_task_human_response, read_task_operation
from src.pragma_task_host import TeamTaskAttachment, TeamTaskRequest, active_hosts, start_team_task, continue_team_task, resume_team_task_response
from src.run_history import get_run_runtime
from src.pragma_projects import (
    FlowEditorDraft, PublishFlowDraft, SaveExpertTeam, SavedExpertTarget, SavedFlowTarget,
    flow_preparation, read_flow_definition, read_flow_editor, read_workmethod_project,
    save_expert_team, submit_flow_draft, team_library,
)
from src.pragma_expert_editor import (
    CreateProjectExpert, SaveProjectExpert, expert_options, new_project_expert, save_project_expert,
)
from src.pragma_bundles import (
    MAX_BUNDLE_BYTES, BundleExport, BundleImport, BundleImportReview,
    export_workmethod_bundle, import_workmethod_bundle, inspect_workmethod_bundle,
)

router = APIRouter(tags=["expert-teams"])


@router.post("/api/expert-teams/bundles/import-review")
async def review_bundle_import(body: BundleImportReview) -> dict[str, Any]:
    from src.models_config import get_router

    try:
        return await import_workmethod_bundle(body, router=get_router())
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/bundles/import")
async def import_bundle(body: BundleImport) -> dict[str, Any]:
    from src.models_config import get_router

    try:
        return await import_workmethod_bundle(body, router=get_router())
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/bundles/export")
async def export_bundle(body: BundleExport) -> Response:
    try:
        exported = await export_workmethod_bundle(body)
        return Response(content=base64.b64decode(exported["bytes"], validate=True), media_type="application/octet-stream",
                        headers={"Content-Disposition": f'attachment; filename="{body.ref.replace(":", "-")}.pragma"'})
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/bundles/inspect")
async def inspect_bundle(request: Request) -> dict[str, Any]:
    """Read-only native codec/Project validation; never imports or starts a task."""
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BUNDLE_BYTES:
            raise HTTPException(413, detail={"code": "BUNDLE_TOO_LARGE", "message": "依赖包超过当前 32 MiB 传输上限。"})
        chunks.append(chunk)
    try:
        return await inspect_workmethod_bundle(b"".join(chunks))
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.get("/api/expert-teams/library")
async def read_team_library(revision: int | None = Query(default=None, ge=0)) -> dict[str, Any]:
    try:
        return await team_library(await read_workmethod_project(revision))
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/library")
async def publish_team(body: SaveExpertTeam) -> dict[str, Any]:
    try:
        return await save_expert_team(body)
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/expert-editor/new")
async def prepare_new_expert() -> dict[str, Any]:
    from src.models_config import get_router

    try:
        return await new_project_expert(get_router())
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/expert-editor/create")
async def create_project_expert(body: CreateProjectExpert) -> dict[str, Any]:
    from src.models_config import get_router

    try:
        return await new_project_expert(get_router(), body)
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/expert-editor")
async def read_expert_options(body: SavedExpertTarget) -> dict[str, Any]:
    try:
        return await expert_options(body)
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/expert-editor/publish")
async def publish_expert(body: SaveProjectExpert) -> dict[str, Any]:
    try:
        return await save_project_expert(body)
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/flow-source")
async def read_flow_source(body: SavedFlowTarget) -> dict[str, Any]:
    """Read the exact original closure; no task, model or workspace mutation."""
    try:
        snapshot = await read_flow_definition(body)
        return {**snapshot, "preparation": await flow_preparation(snapshot)}
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.get("/api/expert-teams/flow-editor")
async def get_flow_editor(revision: int | None = Query(default=None, ge=0)) -> dict[str, Any]:
    try:
        return await read_flow_editor(revision)
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/flow-editor/validate")
async def validate_flow_editor(body: FlowEditorDraft) -> dict[str, Any]:
    try:
        return await submit_flow_draft(body)
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/flow-editor/publish")
async def publish_flow_editor(body: PublishFlowDraft) -> dict[str, Any]:
    try:
        return await submit_flow_draft(body)
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.post("/api/expert-teams/tasks")
async def create_team_task(body: TeamTaskRequest) -> dict[str, Any]:
    from src.models_config import get_router

    try:
        return await start_team_task(body, get_router())
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


class TaskCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: UUID
    kind: Literal["interrupt", "respond", "steer", "send"]
    execution_id: UUID
    invocation_id: UUID | None = None
    interaction_id: str | None = Field(default=None, min_length=1, max_length=512)
    response: dict[str, Any] | None = None
    turn_id: UUID | None = None
    prompt: str | None = Field(default=None, min_length=1, max_length=100_000)
    response_max_chars: int | None = Field(default=None, strict=True, ge=1, le=100_000)
    attachments: list[TeamTaskAttachment] = Field(default_factory=list, max_length=20)
    reason: str = "User requested stop"


async def _task_host(run_id: str, *, required: bool = True):
    try:
        identity = await asyncio.to_thread(get_run_runtime, run_id)
    except LookupError as error:
        raise HTTPException(404, detail={"code": "TASK_NOT_FOUND", "message": str(error)}) from error
    except ValueError as error:
        raise HTTPException(409, detail={"code": "RUN_RUNTIME_MISMATCH", "message": str(error)}) from error
    if identity["runtime"] != "pragma":
        raise HTTPException(409, detail={"code": "RUN_RUNTIME_MISMATCH", "message": "旧会话保留原执行路径。"})
    host = active_hosts.get(run_id)
    if host is not None and not host.ready:
        host = None
    if host is None and not required:
        return None
    if host is None or host.mission_id != identity["runtime_ref"]["missionId"]:
        raise HTTPException(409, detail={"code": "PRAGMA_HOST_NOT_ACTIVE", "message": "此任务无活动宿主；请读取原结果，未自动恢复或重新执行。"})
    return host


@router.post("/api/runs/{run_id}/runtime/commands")
async def submit_native_task_command(run_id: str, body: TaskCommand) -> dict[str, Any]:
    if body.attachments and body.kind != "send":
        raise HTTPException(422, detail={"code": "CONTINUATION_MATERIALS_REQUIRED",
            "message": "文件已保留，请在本轮结束后发送，继续同一任务。运行中补充或人工回应不能追加文件。"})
    if body.response_max_chars is not None and body.kind != "send":
        raise HTTPException(422, detail={"code": "RESPONSE_LIMIT_NOT_APPLICABLE",
            "message": "汇总篇幅只能用于新一轮任务，不能改变正在执行或待批准的操作。"})
    if body.invocation_id is not None and (body.kind != "interrupt" or body.turn_id is not None
            or body.interaction_id is not None or body.response is not None or body.prompt is not None):
        raise HTTPException(422, detail={"code": "EXACT_MEMBER_INTERRUPT_REQUIRED",
            "message": "成员停止只接受准确的 Execution、Invocation 和原因，不替代回应、补充或继续任务。"})
    if body.kind == "send":
        if body.prompt is None or not body.prompt.strip() or body.turn_id is not None or body.interaction_id is not None or body.response is not None:
            raise HTTPException(422, detail={"code": "EXACT_CONTINUATION_REQUIRED", "message": "继续／返工需要准确的已结束 Execution 和本次要求，可追加工作区文件。"})
        from src.models_config import get_router
        try:
            return await continue_team_task(run_id, str(body.request_id), str(body.execution_id), body.prompt, get_router(),
                **({"attachments": body.attachments} if body.attachments else {}),
                **({"response_max_chars": body.response_max_chars} if body.response_max_chars is not None else {}))
        except PragmaSourceError as error:
            raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error
    if body.kind == "respond":
        if body.interaction_id is None or body.response is None or body.turn_id is not None or body.prompt is not None:
            raise HTTPException(422, detail={"code": "EXACT_INTERACTION_REQUIRED", "message": "人工回应需要准确的 Execution、Interaction 和回应内容。"})
        # The adopted LocalHost toCoreResponse ignores updatedInput. Never
        # turn an attempted edit into approval of the unchanged operation.
        if "updatedInput" in body.response:
            raise HTTPException(422, detail={"code": "APPROVAL_INPUT_EDIT_UNSUPPORTED",
                "message": "本次批准不能修改操作参数；请拒绝原操作，重新提出并核对新操作。"})
        host = await _task_host(run_id, required=False)
        if host is None:
            from src.models_config import get_router
            try:
                return await resume_team_task_response(run_id, str(body.request_id), str(body.execution_id),
                                                       body.interaction_id, body.response, get_router())
            except PragmaSourceError as error:
                raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error
    else:
        host = await _task_host(run_id)
    if body.kind == "respond":
        command = {"missionId": host.mission_id, "requestId": str(body.request_id), "kind": "respond",
                   "target": {"executionId": str(body.execution_id), "interactionId": body.interaction_id},
                   "payload": {"kind": "respond", "response": body.response}}
    elif body.kind == "steer":
        if body.turn_id is None or body.prompt is None or not body.prompt.strip():
            raise HTTPException(422, detail={"code": "EXACT_STEER_REQUIRED", "message": "补充需要准确的 Execution、Turn 和文字内容。"})
        command = {"missionId": host.mission_id, "requestId": str(body.request_id), "kind": "steer",
                   "target": {"executionId": str(body.execution_id), "turnId": str(body.turn_id)},
                   "payload": {"kind": "steer", "input": {"prompt": body.prompt}}}
    else:
        command = {"missionId": host.mission_id, "requestId": str(body.request_id), "kind": "interrupt",
                   "expectedExecutionId": str(body.execution_id),
                   "payload": {"kind": "interrupt", "reason": body.reason}}
        if body.invocation_id is not None:
            command["target"] = {"executionId": str(body.execution_id), "invocationId": str(body.invocation_id)}
    try:
        return await host.request("submit", command)
    except PragmaSourceError as error:
        if body.kind == "respond" and error.code in {
            "PRAGMA_HOST_EXITED", "PRAGMA_HOST_SETTLING", "PRAGMA_HOST_UNAVAILABLE",
        }:
            # The original owner may finish between lookup and submit/reply.
            # Reconcile only its durable, payload-matched receipt: no resubmit,
            # new Host, credential resolution, or implicit checkpoint recovery.
            try:
                prepared = await prepare_task_human_response(run_id, command)
            except PragmaSourceError as read_error:
                raise HTTPException(read_error.status, detail={
                    "code": read_error.code, "message": str(read_error),
                }) from read_error
            if "existing" in prepared:
                return prepared["existing"]
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.get("/api/runs/{run_id}/runtime/commands/{request_id}")
async def get_native_task_command(run_id: str, request_id: UUID, wait: bool = False) -> dict[str, Any]:
    try:
        return await read_task_operation(run_id, str(request_id), wait=wait)
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error
