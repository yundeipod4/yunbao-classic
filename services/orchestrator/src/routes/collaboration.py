"""Yunbao collaboration routes: injection, side discussion, and annotations."""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncGenerator
from contextlib import ExitStack, aclosing
from typing import Any, Literal

from fastapi import APIRouter, BackgroundTasks, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, TypeAdapter, ValidationError, field_validator
from starlette.types import Receive, Scope, Send

from src.chat_queue import SteerOutcome, get_backend_chat_queue, queue_snapshot_payload
from src.chat_runtime_registry import drain_submitted_chat
from src.chat_turn_edit import ChatTurnUndoError, undo_latest_chat_turn
from src.run_log_forwarder import get_forwarder
from src.run_state_runtime import commit_run_state, get_or_create_run, run_states
from src.scratch_discussion import (
    ScratchContext,
    scratch_discussion_event_stream,
    scratch_discussion_messages,
)
from src.session_guard import raise_if_session_frozen
from src.state import initial_state
from src.task_notes import TaskNoteError, TaskNoteSourceKey, normalize_task_note_materials

router = APIRouter(tags=["collaboration"])


class _ScratchDiscussionStream(StreamingResponse):
    """Own the model stream even when a disconnect interrupts sending a chunk."""

    def __init__(self, content: AsyncGenerator[bytes, None]) -> None:
        super().__init__(content, media_type="application/x-ndjson", headers={
            "Cache-Control": "no-store", "X-Accel-Buffering": "no",
        })
        self.content = content

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            # StreamingResponse does not close an iterator suspended at yield
            # when send() fails or its disconnect listener cancels the sender.
            await self.content.aclose()


class ChatInjectRequest(BaseModel):
    run_id: str
    text: str
    client_message_id: str | None = None
    task_note_materials: list[dict[str, Any]] = Field(default_factory=list)

    @field_validator("task_note_materials", mode="before")
    @classmethod
    def validate_materials(cls, value: Any) -> list[dict[str, Any]]:
        return normalize_task_note_materials(value)


class ChatSteerRequest(ChatInjectRequest):
    text: str = ""
    skill_invocations: list[str] = Field(default_factory=list)
    check_only: bool = False
    expected_turn_id: str | None = None
    agent_id: str | None = None
    model_id: str | None = None


class ChatQueueCancelRequest(BaseModel):
    run_id: str
    client_message_id: str


class ChatQueueReorderRequest(BaseModel):
    run_id: str
    client_message_ids: list[str] = Field(default_factory=list)


class ChatQueueSteerRequest(BaseModel):
    run_id: str
    client_message_id: str
    expected_turn_id: str | None = None


class ChatUndoRequest(BaseModel):
    run_id: str
    message_id: str
    count: int = Field(default=1, ge=1, le=20)


class ScratchDiscussionMessage(BaseModel):
    role: str
    content: str


class ScratchDiscussionRequest(BaseModel):
    run_id: str = ""
    request_id: str = Field(default="", max_length=128, pattern=r"^[A-Za-z0-9_.:-]*$")
    text: str
    anchor: str = ""
    source_message_id: str = ""
    history: list[ScratchDiscussionMessage] = Field(default_factory=list)
    task_note_materials: list[dict[str, Any]] = Field(default_factory=list)

    @field_validator("task_note_materials", mode="before")
    @classmethod
    def validate_materials(cls, value: Any) -> list[dict[str, Any]]:
        return normalize_task_note_materials(value)


class AnnotationCreateRequest(BaseModel):
    source_type: str
    run_id: str = ""
    message_id: str = ""
    note_path: str = ""
    document_id: str = ""
    entry_id: str = ""
    artifact_id: str = ""
    content_id: str = ""
    trace_source: TaskNoteSourceKey | None = None
    quote: str
    range_start: int | None = None
    range_end: int | None = None
    anchor_kind: Literal["source", "dom-text-v1"] = "source"
    comment: str


class AnnotationStatusRequest(BaseModel):
    status: Literal["open", "resolved"]


class AnnotationUpdateRequest(BaseModel):
    comment: str


class AnnotationRetentionRequest(BaseModel):
    retention_days: int


@router.post("/api/yunbao/chat/inject")
async def yunbao_chat_inject(body: ChatInjectRequest) -> dict[str, Any]:
    """Inject into an active tool loop; callers queue when the loop is inactive."""
    from src.yunbao_inject import push_injected

    raise_if_session_frozen(body.run_id)
    return {
        "injected": push_injected(
            body.run_id,
            body.text,
            client_message_id=body.client_message_id,
            task_note_materials=body.task_note_materials,
        )
    }


@router.post("/api/yunbao/chat/steer")
async def yunbao_chat_steer(body: ChatSteerRequest, background_tasks: BackgroundTasks) -> dict[str, Any]:
    """Kimi 2.2 submit-then-steer, through the original queue and Runner."""
    from src.yunbao_inject import push_injected
    from src.chat_runtime_registry import get_chat_runner
    from src.chat_runner import ChatTurnRequest, ExpertSelectionError
    from src.agent_skills import SkillInvocationError

    raise_if_session_frozen(body.run_id)
    queue = get_backend_chat_queue()
    prior = queue.check_steer(body.run_id, body.client_message_id)
    if body.check_only or prior.status == "consumed" or (prior.item and not prior.item.can_offer):
        # A lost response is recovered from the original receipt, even when
        # the model, skill catalogue or current turn has since changed.
        return _steer_receipt(body.run_id, body.client_message_id, prior)
    target_matches = not body.expected_turn_id or body.expected_turn_id == (
        get_or_create_run(body.run_id).get("assistant_stream") or {}
    ).get("turn_id")
    runner = get_chat_runner()
    try:
        request = ChatTurnRequest(
            run_id=body.run_id, text=body.text, client_message_id=body.client_message_id,
            agent_id=body.agent_id, model_id=body.model_id,
        )
        if body.text.strip() and prior.item is None:
            request = runner.accept_user_skill_invocations(request, body.skill_invocations)
            request = runner.accept_expert_role(request, {}, for_active_turn=target_matches)
            request = runner.accept_model(request, for_active_turn=target_matches)
            offered_role = request.expert_snapshot
            offered_model = request.model_snapshot
        else:
            # Already queued inputs own their model, role and Skill bindings.
            # Only a live delivery uses the running role.
            offered_role = runner.active_expert_snapshot(body.run_id) if target_matches else None
            offered_model = runner.active_model_snapshot(body.run_id) if target_matches else None
        outcome = queue.steer_into_active(
            body.run_id,
            text=body.text,
            client_message_id=body.client_message_id,
            task_note_materials=body.task_note_materials,
            skill_invocations=request.skill_invocations,
            expert_snapshot=offered_role,
            agent_id=request.agent_id, model_id=offered_model["id"] if offered_model else request.model_id,
            model_snapshot=offered_model,
            consumer=lambda item: target_matches and push_injected(
                body.run_id,
                item.text,
                client_message_id=item.client_message_id,
                task_note_materials=item.task_note_materials,
            ),
        )
    except TaskNoteError as exc:
        raise HTTPException(exc.status, detail=exc.detail) from exc
    except SkillInvocationError as exc:
        raise HTTPException(400, detail={
            "code": "skill_unavailable", "message": str(exc),
        }) from exc
    except ExpertSelectionError as exc:
        raise HTTPException(400, detail={"code": "expert_unavailable", "message": str(exc)}) from exc
    return _finish_steer(body.run_id, body.client_message_id, outcome, background_tasks)


def _finish_steer(
    run_id: str, requested_id: str | None, outcome: SteerOutcome, background_tasks: BackgroundTasks,
) -> dict[str, Any]:
    if outcome.queue_changed:
        state = get_or_create_run(run_id)
        get_forwarder(run_id).emit_state_patch(
            {"pending_chat_queue": state.get("pending_chat_queue", [])},
            str(state.get("status") or "idle"),
        )
        if outcome.status == "queued":
            background_tasks.add_task(drain_submitted_chat, run_id)
    return _steer_receipt(run_id, requested_id, outcome)


def _steer_receipt(
    run_id: str, requested_id: str | None, outcome: SteerOutcome,
) -> dict[str, Any]:
    state = get_or_create_run(run_id)
    turn_id = outcome.received_turn_id
    if outcome.status in {"accepted", "already_requested"}:
        turn_id = (state.get("assistant_stream") or {}).get("turn_id")
    return {
        "injected": outcome.status in {"accepted", "already_requested", "consumed"},
        "status": outcome.status,
        "run_id": run_id,
        "client_message_id": requested_id or (
            outcome.item.client_message_id if outcome.item else ""
        ),
        **({"pending_chat_queue": state.get("pending_chat_queue", [])} if outcome.accepted else {}),
        **({"reason": outcome.reason} if outcome.reason else {}),
        **({"target": {"turn_id": turn_id}}
           if turn_id else {}),
    }


@router.post("/api/yunbao/chat/queue/cancel")
async def yunbao_chat_queue_cancel(body: ChatQueueCancelRequest) -> dict[str, bool]:
    raise_if_session_frozen(body.run_id)
    queue = get_backend_chat_queue()
    cancelled = queue.cancel(body.run_id, body.client_message_id)
    if cancelled:
        state = get_or_create_run(body.run_id)
        get_forwarder(body.run_id).emit_state_patch(
            {"pending_chat_queue": queue_snapshot_payload(queue.snapshot(body.run_id))},
            str(state.get("status") or "idle"),
        )
    return {"cancelled": cancelled}


@router.post("/api/yunbao/chat/queue/reorder")
async def yunbao_chat_queue_reorder(body: ChatQueueReorderRequest) -> dict[str, bool]:
    raise_if_session_frozen(body.run_id)
    queue = get_backend_chat_queue()
    reordered = queue.reorder(body.run_id, body.client_message_ids)
    if reordered:
        state = get_or_create_run(body.run_id)
        get_forwarder(body.run_id).emit_state_patch(
            {"pending_chat_queue": queue_snapshot_payload(queue.snapshot(body.run_id))},
            str(state.get("status") or "idle"),
        )
    return {"reordered": reordered}


@router.post("/api/yunbao/chat/queue/steer")
async def yunbao_chat_queue_steer(body: ChatQueueSteerRequest, background_tasks: BackgroundTasks) -> dict[str, Any]:
    """Move one queued prompt into the active G2-style steer channel once."""
    from src.yunbao_inject import push_injected

    raise_if_session_frozen(body.run_id)
    queue = get_backend_chat_queue()
    target_matches = not body.expected_turn_id or body.expected_turn_id == (
        get_or_create_run(body.run_id).get("assistant_stream") or {}
    ).get("turn_id")
    outcome = queue.steer_queued(
        body.run_id, body.client_message_id,
        consumer=lambda item: target_matches and push_injected(
            body.run_id, item.text, client_message_id=item.client_message_id,
            task_note_materials=item.task_note_materials,
        ),
    )
    return _finish_steer(body.run_id, body.client_message_id, outcome, background_tasks)


@router.post("/api/yunbao/chat/undo")
async def yunbao_chat_undo(body: ChatUndoRequest) -> dict[str, Any]:
    """Undo complete latest exchanges before the frontend refills Composer.

    The expected latest user-message id is a race guard: a stale UI can never
    truncate a newer turn. The committed state is returned so the caller does
    not optimistically interpret WebSocket timing as success.
    """

    raise_if_session_frozen(body.run_id)
    state = get_or_create_run(body.run_id)
    try:
        result = undo_latest_chat_turn(
            state,
            expected_latest_user_message_id=body.message_id,
            count=body.count,
        )
    except ChatTurnUndoError as exc:
        raise HTTPException(
            status_code=409,
            detail={"code": exc.code, "message": str(exc)},
        ) from exc

    committed = commit_run_state(body.run_id, result.state)
    get_forwarder(body.run_id).emit_state_patch(
        result.patch,
        str(committed.get("status") or "idle"),
    )
    return {
        "undone": True,
        "undone_turns": result.undone_turns,
        "removed_message_ids": list(result.removed_message_ids),
        "state": dict(committed),
    }


async def _scratch_messages_for_request(
    body: ScratchDiscussionRequest,
) -> ScratchContext:
    if not body.text.strip():
        raise HTTPException(
            status_code=422,
            detail={"message": "Empty message", "message_zh": "请输入讨论内容"},
        )

    from src.run_state_store import load_run_state

    # Record discussion is scoped to explicitly selected fixed material, not the
    # unrelated conversation that happens to remain selected behind Museum.
    if body.task_note_materials:
        return scratch_discussion_messages(initial_state("scratch-ephemeral"), body.model_copy(update={"source_message_id": ""}))
    state = run_states.get(body.run_id) if body.run_id else None
    if state is None and body.run_id:
        state = await asyncio.to_thread(load_run_state, body.run_id)
    if state is None:
        state = initial_state("scratch-ephemeral")
    return scratch_discussion_messages(state, body)


@router.post("/api/yunbao/chat/scratch/stream")
async def yunbao_chat_scratch_stream(
    body: ScratchDiscussionRequest,
) -> StreamingResponse:
    """Stream one isolated side-chat turn without persisting a child session."""

    from src.models_config import get_router

    from src.llm.model_request_policy import model_output_budget
    from src.llm.router import capture_execution_model, model_execution_scope

    context = await _scratch_messages_for_request(body)
    provider = get_router()
    model = provider.resolve_model_spec()
    window = model_output_budget(model).context_window
    messages = context.for_window(window)
    if messages is None:
        raise HTTPException(413, detail={"message_zh": f"提问与所选材料预计超过模型的 {window} token 窗口。请缩短问题或选段后发送。"})

    request_id = body.request_id.strip() or f"scratch-{uuid.uuid4().hex}"

    async def chat(messages: list[dict[str, str]], **callbacks: Any) -> object:
        with model_execution_scope(model.id, capture_execution_model(model)):
            return await provider.chat_readonly_stream_async(messages, **callbacks)

    async def encoded_events() -> AsyncGenerator[bytes, None]:
        async with aclosing(scratch_discussion_event_stream(
            messages,
            source_status=context.source_status,
            request_id=request_id,
            chat=chat,
        )) as events:
            async for stream_event in events:
                yield (
                    json.dumps(stream_event, ensure_ascii=False, separators=(",", ":"))
                    + "\n"
                ).encode("utf-8")

    return _ScratchDiscussionStream(encoded_events())


def _active_workspace_path() -> str:
    from src.workspace import get_workspace

    workspace = get_workspace()
    path = str((workspace or {}).get("workspace_path") or "").strip()
    if not path:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "No active workspace",
                "message_zh": "请先选择项目文件夹",
            },
        )
    return path


@router.get("/api/yunbao/annotations")
async def yunbao_list_annotations(
    run_id: str = "",
    message_id: str = "",
    note_path: str = "",
    source_type: str = "",
    document_id: str = "",
    entry_id: str = "",
    artifact_id: str = "",
    content_id: str = "",
    trace_source: str = "",
) -> dict[str, Any]:
    """List independent metadata without mutating chat or note content."""
    from src.annotation_store import AnnotationStoreError, list_annotations

    try:
        trace_key = TypeAdapter(TaskNoteSourceKey).validate_json(trace_source).model_dump(mode="json") if trace_source else None
        records = await asyncio.to_thread(
            list_annotations,
            workspace=_active_workspace_path(),
            run_id=run_id,
            message_id=message_id,
            note_path=note_path,
            source_type=source_type, document_id=document_id, entry_id=entry_id,
            artifact_id=artifact_id, content_id=content_id,
            trace_source=trace_key,
        )
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail="评论来源标识无效") from exc
    except AnnotationStoreError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"annotations": records}


@router.get("/api/yunbao/annotations/settings")
async def yunbao_get_annotation_settings() -> dict[str, int]:
    from src.annotation_store import get_annotation_settings

    return await asyncio.to_thread(get_annotation_settings)


@router.put("/api/yunbao/annotations/settings")
async def yunbao_update_annotation_settings(
    body: AnnotationRetentionRequest,
) -> dict[str, int]:
    from src.annotation_store import AnnotationStoreError, update_annotation_settings

    try:
        return await asyncio.to_thread(
            update_annotation_settings,
            retention_days=body.retention_days,
        )
    except AnnotationStoreError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _create_annotation_for_workspace(workspace: str, body: AnnotationCreateRequest) -> dict[str, Any]:
    """Coordinate existing source and annotation owners without a reverse store dependency."""
    from src import task_notes_store, yunbao_artifacts
    from src.annotation_store import AnnotationStoreError, create_annotation
    from src.run_history import is_note_companion_record
    from src.run_state_store import load_run_state
    from src.session_guard import require_task_session

    fields = body.model_dump()
    for key in ("run_id", "document_id", "entry_id", "artifact_id", "content_id"):
        fields[key] = fields[key].strip()
    with ExitStack() as locks:
        # Same lock order as source clear/delete: source first, comments second.
        if body.source_type == "trace":
            from src.task_notes_sources import capture_note_source, read_note_archive

            locks.enter_context(task_notes_store.record_lock)
            key = body.trace_source
            if key is None or key.kind not in {"message", "block", "tool", "interaction"} or key.run_id != fields["run_id"]:
                raise AnnotationStoreError("轨迹评论来源不属于当前任务")
            state = load_run_state(fields["run_id"])
            if state is None or is_note_companion_record(state) or state.get("workspace_path") != workspace:
                raise AnnotationStoreError("轨迹来源不属于当前项目")
            require_task_session(fields["run_id"])
            raise_if_session_frozen(fields["run_id"])
            source = capture_note_source(state, key)
            if source is None:
                source = capture_note_source(state, key, archive=read_note_archive(state))
            if source is None:
                raise AnnotationStoreError("原轨迹来源已不可定位，评论未保存")
        elif body.source_type == "task_note":
            locks.enter_context(task_notes_store.record_lock)
            document = task_notes_store.load(fields["run_id"])
            state = load_run_state(fields["run_id"])
            if (
                state is None or is_note_companion_record(state)
                or state.get("workspace_path") != workspace
            ):
                raise AnnotationStoreError("任务记录不属于当前项目")
            require_task_session(fields["run_id"])
            if (
                document is None or document.id != fields["document_id"]
                or not any(entry.id == fields["entry_id"] for entry in document.entries)
            ):
                raise AnnotationStoreError("任务记录事项已不存在或来源不匹配")
        elif body.source_type == "artifact":
            locks.enter_context(yunbao_artifacts._artifact_lock)
            content_ids = yunbao_artifacts.read_task_note_collection(fields["artifact_id"]).content_items()
            if fields["content_id"] not in content_ids:
                raise AnnotationStoreError("评论内容不属于此藏品")
        return create_annotation(workspace=workspace, **fields)


@router.post("/api/yunbao/annotations")
async def yunbao_create_annotation(body: AnnotationCreateRequest) -> dict[str, Any]:
    """Persist annotation metadata; never inject it into a conversation implicitly."""
    from src.annotation_store import AnnotationStoreError

    try:
        record = await asyncio.to_thread(
            _create_annotation_for_workspace,
            workspace=_active_workspace_path(),
            body=body,
        )
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail="评论来源标识无效") from exc
    except AnnotationStoreError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"annotation": record}


@router.delete("/api/yunbao/annotations/{annotation_id}")
async def yunbao_delete_annotation(annotation_id: str) -> dict[str, bool]:
    from src.annotation_store import AnnotationStoreError, delete_annotation

    try:
        deleted = await asyncio.to_thread(
            delete_annotation,
            workspace=_active_workspace_path(),
            annotation_id=annotation_id,
        )
    except AnnotationStoreError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="评论不存在")
    return {"deleted": True}


@router.patch("/api/yunbao/annotations/{annotation_id}")
async def yunbao_update_annotation(
    annotation_id: str,
    body: AnnotationUpdateRequest,
) -> dict[str, Any]:
    from src.annotation_store import AnnotationStoreError, update_annotation_comment

    try:
        record = await asyncio.to_thread(
            update_annotation_comment,
            workspace=_active_workspace_path(),
            annotation_id=annotation_id,
            comment=body.comment,
        )
    except AnnotationStoreError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if record is None:
        raise HTTPException(status_code=404, detail="评论不存在")
    return {"annotation": record}


@router.post("/api/yunbao/annotations/{annotation_id}/status")
async def yunbao_update_annotation_status(
    annotation_id: str,
    body: AnnotationStatusRequest,
) -> dict[str, Any]:
    from src.annotation_store import AnnotationStoreError, update_annotation_status

    try:
        record = await asyncio.to_thread(
            update_annotation_status,
            workspace=_active_workspace_path(),
            annotation_id=annotation_id,
            status=body.status,
        )
    except AnnotationStoreError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if record is None:
        raise HTTPException(status_code=404, detail="评论不存在")
    return {"annotation": record}
