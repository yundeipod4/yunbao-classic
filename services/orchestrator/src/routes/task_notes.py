"""Explicit task-record requests over existing product and runtime owners."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import nullcontext
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import StreamingResponse
from fastapi.routing import APIRoute
from pydantic import ValidationError
from starlette.types import Receive, Scope, Send

from src import task_notes_store
from src.run_history import get_run_runtime, is_note_companion_record
from src.run_state_store import load_run_state
from src.session_guard import raise_if_session_frozen, require_task_session
from src.task_notes import (
    TaskNoteCapturedSource,
    TaskNoteCancelRequest,
    TaskNoteDiagnostics,
    TaskNoteError,
    TaskNoteId,
    TaskNoteMessageRange,
    TaskNoteObservationRequest,
    TaskNoteSourceKey,
    TaskNoteUpdateRequest,
    TaskNoteWatchRequest,
    TaskNoteExperienceExtractRequest,
    TaskNoteExperienceCompareRequest,
    TaskNoteExperienceSaveRequest,
    TaskNoteExperienceUsesRequest,
    TaskNotesDocument,
    FileSourceKey,
    normalize_task_note_materials,
    ToolSourceKey,
)
from src import task_notes_service
from src.task_notes_evidence import document_read_source
from src.task_notes_sources import (
    bounded_note_source,
    capture_note_diagnostics,
    capture_note_source,
    capture_note_sources,
    note_range_options,
    read_note_archive,
    resolve_note_source,
    source_text,
    validate_note_references,
)


class TaskNotesRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Awaitable[Response]]:
        handler = super().get_route_handler()

        async def validated_handler(request: Request) -> Response:
            try:
                return await handler(request)
            except RequestValidationError as exc:
                error = TaskNoteError("INVALID_INPUT", "任务记录请求格式无效，请核对内容与来源")
                raise HTTPException(status_code=422, detail=error.detail) from exc

        return validated_handler


router = APIRouter(tags=["task-notes"], route_class=TaskNotesRoute)
_NOTE_KEEPALIVE_SECONDS = 15


class _NoteOperationStream(StreamingResponse):
    """One existing operation, owned by this response even if its first send fails."""

    def __init__(self, content: AsyncGenerator[str, None], operation: asyncio.Task, run_id: str, request_id: str):
        super().__init__(content, media_type="application/x-ndjson", headers={
            "Cache-Control": "no-store", "X-Accel-Buffering": "no",
        })
        self.operation = operation
        self.content = content
        self.run_id = run_id
        self.request_id = request_id

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            if not self.operation.done():
                task_notes_service.cancel_note_update(self.run_id, self.request_id)
            await self.content.aclose()


def _source_state(run_id: str) -> dict[str, Any]:
    try:
        task_notes_store.record_path(run_id)
    except ValidationError as exc:
        raise TaskNoteError("INVALID_INPUT", "任务标识无效") from exc
    state = load_run_state(run_id)
    if state is None:
        raise TaskNoteError("SOURCE_NOT_FOUND", "任务不存在或原会话无法读取", 404)
    return dict(state)


def _task_state(run_id: str) -> dict[str, Any]:
    state = _source_state(run_id)
    if is_note_companion_record(state):
        raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "笔记陪写不属于任务记录范围", 403)
    require_task_session(run_id)
    return dict(state)


@router.post("/api/runs/{run_id}/tool-result")
def get_tool_result(run_id: str, body: ToolSourceKey) -> TaskNoteCapturedSource:
    """Read this call, including Notes calls; grant no task-record operations."""
    try:
        state = _source_state(run_id)
        source = capture_note_source(state, body)
        if source is None:
            source = capture_note_source(state, body, archive=read_note_archive(state))
        if source is None:
            raise TaskNoteError("SOURCE_NOT_FOUND", "原工具调用已不可定位", 404)
        return source
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


def _note_owner(run_id: str) -> dict[str, Any]:
    """The native index owns identity; never manufacture a Classic State."""
    try:
        task_notes_store.record_path(run_id)
    except ValidationError as error:
        raise TaskNoteError("INVALID_INPUT", "任务标识无效") from error
    record = require_task_session(run_id)
    if record is not None and "runtime_ref" in record:
        try:
            get_run_runtime(run_id)
        except ValueError as error:
            raise TaskNoteError("SOURCE_INVALID", str(error), 409) from error
        return record
    return _task_state(run_id)


@router.get("/api/yunbao/task-notes/{run_id}")
def get_task_notes(run_id: str) -> dict[str, Any]:
    try:
        _note_owner(run_id)
        result = {**task_notes_store.read_view(run_id), "operation": task_notes_service.note_operation(run_id)}
        watch = task_notes_service.note_watch(run_id)
        if watch is not None:
            result["watch"] = watch
        return result
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


def _require_update_allowed(run_id: str) -> None:
    from src.chat_runtime_registry import get_chat_runner

    _note_owner(run_id)
    raise_if_session_frozen(run_id)
    if get_chat_runner().is_stopping(run_id):
        raise TaskNoteError("UPDATE_IN_PROGRESS", "任务正在停止或回收失败，请先完成停止", 409)


@router.get("/api/yunbao/task-notes/{run_id}/attention")
def get_task_note_attention(run_id: str):
    try:
        _note_owner(run_id)
        return {"attention": task_notes_service.note_attention(run_id)}
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.post("/api/yunbao/task-notes/{run_id}/attention/read")
def read_task_note_attention(run_id: str, body: TaskNoteCancelRequest):
    try:
        _note_owner(run_id)
        return {"attention": task_notes_service.acknowledge_note_attention(run_id, body.request_id)}
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.get("/api/yunbao/task-notes/{run_id}/watch-options")
def task_note_watch_options(run_id: str, model_id: str = Query(min_length=1, max_length=512)):
    from src.models_config import get_router

    try:
        _task_state(run_id)
        return task_notes_service.note_watch_limits(model_id, get_router())
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.post("/api/yunbao/task-notes/{run_id}/watch")
def configure_task_note_watch(run_id: str, body: TaskNoteWatchRequest):
    from src.models_config import get_router

    try:
        with task_notes_store.record_lock:
            state = _task_state(run_id)
            if body.enabled:
                _require_update_allowed(run_id)
            return {"watch": task_notes_service.configure_note_watch(
                state, enabled=body.enabled, model_id=body.model_id, limits=body.limits,
                router=get_router() if body.enabled else None,
            )}
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.get("/api/yunbao/task-notes/{run_id}/range-options")
def get_task_note_range_options(
    run_id: str, before_message_id: TaskNoteId | None = Query(default=None),
    include_archive: bool = False,
) -> dict[str, Any]:
    try:
        return note_range_options(
            _task_state(run_id), before_message_id=before_message_id,
            include_archive=include_archive,
        )
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.post("/api/yunbao/task-notes/{run_id}/update")
async def update_task_notes(run_id: str, body: TaskNoteUpdateRequest, request: Request):
    return await _run_note_operation(run_id, body, request)


@router.post("/api/yunbao/task-notes/{run_id}/experiences/extract")
async def extract_task_experiences(run_id: str, body: TaskNoteExperienceExtractRequest, request: Request):
    return await _run_note_operation(run_id, body, request)


@router.post("/api/yunbao/task-notes/{run_id}/experiences/compare")
async def compare_task_experiences(run_id: str, body: TaskNoteExperienceCompareRequest, request: Request):
    return await _run_note_operation(run_id, body, request)


async def _run_note_operation(run_id: str, body: TaskNoteUpdateRequest | TaskNoteExperienceExtractRequest | TaskNoteExperienceCompareRequest, request: Request):
    from src.models_config import get_router

    async def disconnected() -> None:
        # Body parsing is already complete. Wait for the ASGI disconnect event,
        # not a timer/observer that outlives this one HTTP request.
        while (await request.receive())["type"] != "http.disconnect":
            pass

    watcher = None
    operation = None
    try:
        with task_notes_store.record_lock:
            state = _note_owner(run_id)
            capture_sources = None
            if state.get("runtime_ref"):
                if not isinstance(body, TaskNoteUpdateRequest):
                    raise TaskNoteError("NATIVE_OPERATION_UNSUPPORTED", "原生任务的经验提炼和对照尚未接通，原记录不变", 400)
                if body.range is not None:
                    raise TaskNoteError("NATIVE_RANGE_UNSUPPORTED", "原生任务按保留的公开执行整理，不能使用旧消息范围", 400)
                from src.task_notes_native_sources import capture_native_note_sources

                async def capture_sources(previous, entry_ids):
                    return await capture_native_note_sources(run_id, state["runtime_ref"]["missionId"], previous, entry_ids)

            operation = task_notes_service.start_note_update(
                state, body, router_factory=get_router,
                check_current=lambda: _require_update_allowed(run_id),
                capture_sources=capture_sources,
            )

        def result():
            if operation.cancelled():
                raise TaskNoteError("UPDATE_CANCELLED", "整理已取消，原记录未修改", 409)
            value = operation.result()
            return task_notes_store.read_view(run_id) if isinstance(body, TaskNoteUpdateRequest) else value

        if "application/x-ndjson" in request.headers.get("accept", ""):
            async def encoded_result() -> AsyncGenerator[str, None]:
                # No model text or invented progress: keep this same connection
                # alive, then send exactly one validated result or product error.
                yield "\n"
                while not operation.done():
                    done, _ = await asyncio.wait((operation,), timeout=_NOTE_KEEPALIVE_SECONDS)
                    if not done:
                        yield "\n"
                try:
                    event = {"type": "result", "data": jsonable_encoder(result())}
                except TaskNoteError as exc:
                    event = {"type": "error", "status": exc.status, "detail": exc.detail}
                yield json.dumps(event, ensure_ascii=False, separators=(",", ":")) + "\n"

            # StreamingResponse alone consumes disconnect events in this branch;
            # do not race it with a second request.receive() watcher.
            return _NoteOperationStream(encoded_result(), operation, run_id, body.request_id)

        watcher = asyncio.create_task(disconnected())
        done, _ = await asyncio.wait((operation, watcher), return_when=asyncio.FIRST_COMPLETED)
        if watcher in done:
            task_notes_service.cancel_note_update(run_id, body.request_id)
            raise TaskNoteError("UPDATE_CANCELLED", "连接已断开，本次整理已取消", 409)
        return result()
    except asyncio.CancelledError:
        if operation is not None:
            task_notes_service.cancel_note_update(run_id, body.request_id)
        raise
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    finally:
        if watcher is not None:
            watcher.cancel()
            await asyncio.gather(watcher, return_exceptions=True)


@router.post("/api/yunbao/task-notes/{run_id}/experiences")
def save_task_experience(run_id: str, body: TaskNoteExperienceSaveRequest, response: Response) -> dict[str, Any]:
    try:
        with task_notes_store.record_lock:
            _require_update_allowed(run_id)
            if task_notes_service.note_operation(run_id):
                raise TaskNoteError("UPDATE_IN_PROGRESS", "请先等待当前整理或提炼结束", 409)
            normalize_task_note_materials([{"kind": "experience", "experience": body.experience.model_dump(mode="json")}])
            document, experience_id, created = task_notes_store.append_experience(run_id, body)
        response.status_code = 201 if created else 200
        return {"document": document, "experience_id": experience_id}
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.post("/api/yunbao/task-notes/{run_id}/cancel")
def cancel_task_notes(run_id: str, body: TaskNoteCancelRequest, response: Response) -> dict[str, Any]:
    try:
        _note_owner(run_id)
        result = task_notes_service.cancel_note_update(run_id, body.request_id)
        if result["status"] == "cancelling":
            response.status_code = 202
        return result
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.post("/api/yunbao/task-note-experience-uses")
def get_experience_uses(body: TaskNoteExperienceUsesRequest, offset: int = Query(0, ge=0), limit: int = Query(10, ge=1, le=20)):
    try:
        return task_notes_service.list_note_experience_uses(body, offset=offset, limit=limit)
    except (TaskNoteError, OSError, ValueError) as exc:
        error = exc if isinstance(exc, TaskNoteError) else TaskNoteError("STORAGE_FAILED", "原经验关联无法读取，固定内容仍保留", 503)
        raise HTTPException(status_code=error.status, detail=error.detail) from exc


@router.get("/api/yunbao/task-notes/{run_id}/experience-uses/{message_id}/{material_id}")
def get_experience_use(run_id: str, message_id: str, material_id: str):
    try:
        _task_state(run_id)
        return task_notes_service.read_note_experience_use(run_id, message_id, material_id)
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.post("/api/yunbao/task-notes/{run_id}/experience-uses/{message_id}/{material_id}/link")
def retry_experience_link(run_id: str, message_id: str, material_id: str):
    try:
        _task_state(run_id)
        raise_if_session_frozen(run_id)
        return {"link_errors": task_notes_service.retry_note_experience_links(run_id, message_id, material_id)}
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.post("/api/yunbao/task-notes/{run_id}/observations")
async def add_task_observation(
    run_id: str, body: TaskNoteObservationRequest, response: Response,
) -> dict[str, Any]:
    try:
        from src import yunbao_artifacts

        owner = _note_owner(run_id)
        native_sources: list[TaskNoteCapturedSource] = []
        if owner.get("runtime_ref"):
            raise_if_session_frozen(run_id)
            saved = task_notes_store.observation_result(run_id, body)
            if saved is not None:
                document, entry_id = saved
                return {"document": document, "entry_id": entry_id}
            from src.task_notes_native_sources import read_native_note_source

            for ref in body.sources:
                if ref.key.kind in {"native_message", "native_user", "native_interaction"}:
                    native_sources.append(await read_native_note_source(run_id, ref.key))
                elif ref.key.kind not in {"entry", "artifact", "file"}:
                    raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "原生观察不能引用旧会话或未接通的评论来源", 403)
        # File capture/validation and versioned append share the clear/delete
        # critical section. Keep artifact -> record lock order used by collection.
        artifact_refs = [ref for ref in body.sources if ref.key.kind == "artifact"]
        with (
            yunbao_artifacts._artifact_lock if artifact_refs else nullcontext(),
            task_notes_store.record_lock,
        ):
            state = _note_owner(run_id)
            if state.get("runtime_ref") != owner.get("runtime_ref"):
                raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "任务来源已变化，请重新核对观察", 409)
            raise_if_session_frozen(run_id)
            saved = task_notes_store.observation_result(run_id, body)
            if saved is not None:
                document, entry_id = saved
                return {"document": document, "entry_id": entry_id}
            for ref in artifact_refs:
                artifact = yunbao_artifacts.read_task_note_collection(ref.key.artifact_id)
                item = artifact.content_items().get(ref.key.content_id)
                if item is None:
                    raise TaskNoteError("SOURCE_NOT_FOUND", "藏品中的原内容已不可定位", 404)
                text = artifact.title + "\n" + source_text(item.model_dump(mode="json"))
                if ref.excerpt and ref.excerpt not in text:
                    raise TaskNoteError("INVALID_INPUT", "摘录不属于所引用的藏品内容，请重新核对")
            from src.annotation_store import AnnotationStoreError, read_annotation

            annotations = []
            for ref in body.sources:
                if ref.key.kind != "annotation":
                    continue
                try:
                    annotation = read_annotation(ref.key.annotation_id)
                except AnnotationStoreError as exc:
                    raise TaskNoteError("STORAGE_FAILED", str(exc), 503) from exc
                if annotation is None:
                    raise TaskNoteError("SOURCE_NOT_FOUND", "评论来源已不可定位", 404)
                if (
                    annotation.get("source_type") not in {"message", "trace"}
                    or annotation.get("run_id") != run_id
                    or annotation.get("workspace") != state.get("workspace_path")
                ):
                    raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "评论不属于当前任务", 403)
                annotations.append(annotation)
            task_refs = [ref for ref in body.sources if ref.key.kind != "artifact"]
            if task_refs and state.get("runtime_ref"):
                from src.task_notes_evidence import CapturedNoteSources
                from src.task_notes import TaskNoteSourceRange, utc_now

                document = task_notes_store.load(run_id)
                for ref in task_refs:
                    if ref.key.kind == "entry" and document and ref.key.document_id == document.id:
                        entry = next((item for item in document.entries if item.id == ref.key.entry_id), None)
                        if entry:
                            data = entry.model_dump(mode="json")
                            native_sources.append(TaskNoteCapturedSource(
                                key=ref.key, text=source_text(data), data=data, limitations=[],
                            ))
                    elif ref.key.kind == "file":
                        native_sources.append(_saved_document_source(document, ref.key))
                validate_note_references(task_refs, CapturedNoteSources(
                    run_id=run_id, sources=native_sources,
                    source_range=TaskNoteSourceRange(
                        captured_at=utc_now(), first_message_id=None,
                        last_message_id=None, coverage="retained_scope", limitations=[],
                    ),
                ))
            elif task_refs:
                document = (
                    task_notes_store.load(run_id)
                    if any(ref.key.kind == "entry" for ref in body.sources) else None
                )
                captured = capture_note_sources(
                    state, document=document, annotations=annotations,
                    include_tool_results=True,
                )
                if any(
                    ref.key.kind in {"message", "block", "tool", "interaction"}
                    and resolve_note_source(ref.key, captured) is None
                    for ref in body.sources
                ):
                    captured = capture_note_sources(
                        state, document=document, annotations=annotations,
                        archive=read_note_archive(state),
                        include_tool_results=True,
                    )
                validate_note_references(task_refs, captured)
            document, entry_id, created = task_notes_store.append_observation(
                run_id, body,
            )
        response.status_code = 201 if created else 200
        return {"document": document, "entry_id": entry_id}
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.get("/api/yunbao/task-notes/{run_id}/diagnostics")
async def get_task_diagnostics(
    run_id: str,
    first_message_id: TaskNoteId | None = None,
    last_message_id: TaskNoteId | None = None,
    recent_messages: int | None = Query(default=None, ge=1, le=100),
) -> TaskNoteDiagnostics:
    try:
        state = _note_owner(run_id)
        if (first_message_id is None) != (last_message_id is None):
            raise TaskNoteError("INVALID_INPUT", "请同时提供消息范围的起止 ID")
        if first_message_id is not None and recent_messages is not None:
            raise TaskNoteError("INVALID_INPUT", "最近消息数量与起止消息范围不能同时使用")
        message_range = TaskNoteMessageRange(
            first_message_id=first_message_id, last_message_id=last_message_id,
        ) if first_message_id is not None and last_message_id is not None else None
        if state.get("runtime_ref"):
            if message_range is not None:
                raise TaskNoteError("NATIVE_RANGE_UNSUPPORTED", "原生诊断按公开来源读取，不使用旧消息 ID 范围", 400)
            from src.task_notes_native_sources import capture_native_note_diagnostics

            return await capture_native_note_diagnostics(run_id, state["runtime_ref"]["missionId"], recent_messages or 100)
        archive = read_note_archive(state, message_range)
        return capture_note_diagnostics(state, message_range, archive=archive, recent_messages=recent_messages)
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.post("/api/yunbao/task-notes/{run_id}/source")
async def get_task_source(run_id: str, body: TaskNoteSourceKey) -> TaskNoteCapturedSource:
    """POST carries the discriminated scoped key; the operation is read-only."""
    return await _read_task_source(run_id, body)


def _contains_source_key(value: Any, key: dict[str, Any]) -> bool:
    """Walk the typed, size-bounded saved material, not caller-provided excerpts."""
    if isinstance(value, dict):
        return value.get("key") == key or any(_contains_source_key(item, key) for item in value.values())
    return isinstance(value, list) and any(_contains_source_key(item, key) for item in value)


@router.post("/api/yunbao/artifact/task-notes/{artifact_id}/source")
async def get_collection_source(artifact_id: str, body: TaskNoteSourceKey) -> TaskNoteCapturedSource:
    """A fixed collection admits only its saved references, without a current run."""
    from src import yunbao_artifacts
    from src.annotation_store import AnnotationStoreError, read_annotation

    try:
        artifact = yunbao_artifacts.read_task_note_collection(artifact_id)
        own_entry = (
            body.kind == "artifact" and body.artifact_id == artifact.id
            and body.content_id in artifact.content_items()
        )
        if not own_entry and not _contains_source_key(artifact.content.model_dump(mode="json"), body.model_dump(mode="json")):
            raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "来源不在此收藏的固定选材中", 403)
        if body.kind == "file" and artifact.content.kind == "task_note_snapshot":
            # Full collections already contain the original bounded check. No
            # current source task or newly edited file is needed to read it.
            return _saved_document_source(artifact.content.document, body)
        if body.kind == "annotation":
            annotation = read_annotation(body.annotation_id)
            if annotation is None:
                raise TaskNoteError("SOURCE_NOT_FOUND", "原评论已删除或过期", 404)
            if annotation["source_type"] not in {"message", "task_note", "artifact", "trace"}:
                raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "此评论不属于任务记录或藏品来源", 403)
            run_id = annotation["run_id"] if annotation["source_type"] != "artifact" else None
        else:
            run_id = None if body.kind == "artifact" else body.run_id
        return await _read_task_source(run_id, body)
    except AnnotationStoreError as exc:
        raise HTTPException(status_code=503, detail=TaskNoteError("STORAGE_FAILED", str(exc), 503).detail) from exc
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


def _saved_document_source(document: TaskNotesDocument | None, key: FileSourceKey) -> TaskNoteCapturedSource:
    read = next((read for check in document.checks for read in check.document_reads if read.key == key), None) if document and document.id == key.document_id else None
    if read is None:
        raise TaskNoteError("SOURCE_NOT_FOUND", "该检查的文档读取已不可定位；不改读当前文件", 404)
    return bounded_note_source(document_read_source(read))


async def _read_task_source(run_id: str | None, body: TaskNoteSourceKey) -> TaskNoteCapturedSource:
    if body.kind in {"native_message", "native_user", "native_interaction"}:
        from src.task_notes_native_sources import read_native_note_source

        try:
            if run_id != body.run_id:
                raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "来源不属于当前任务", 403)
            require_task_session(run_id)
            return await read_native_note_source(run_id, body)
        except TaskNoteError as exc:
            raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    return await asyncio.to_thread(_read_classic_task_source, run_id, body)


def _read_classic_task_source(run_id: str | None, body: TaskNoteSourceKey) -> TaskNoteCapturedSource:
    try:
        if body.kind == "file":
            if body.run_id != run_id:
                raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "文档来源不属于此任务", 403)
            with task_notes_store.record_lock:
                return _saved_document_source(task_notes_store.load(run_id), body)
        if body.kind == "entry":
            if body.run_id != run_id:
                raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "关联事项不属于当前任务", 403)
            with task_notes_store.record_lock:
                document = task_notes_store.load(run_id)
                entry = next(
                    (item for item in document.entries if item.id == body.entry_id), None,
                ) if document and document.id == body.document_id else None
                if entry is None:
                    raise TaskNoteError("SOURCE_NOT_FOUND", "原记录或关联事项已不可定位", 404)
                data = {"entry": entry.model_dump(mode="json"), "revision": document.revision,
                        "source_location": "task_record"}
            return bounded_note_source(TaskNoteCapturedSource(
                key=body, text=source_text(data["entry"]), data=data,
                limitations=["这是关联事项的当前保留版本，不是引用时的历史快照；人工观察和归纳不等于执行证据。"],
            ))
        if body.kind == "artifact":
            from src import yunbao_artifacts

            with yunbao_artifacts._artifact_lock:
                artifact = yunbao_artifacts.read_task_note_collection(body.artifact_id)
                content = artifact.content
                item = artifact.content_items().get(body.content_id)
                if item is None:
                    raise TaskNoteError("SOURCE_NOT_FOUND", "藏品中的原内容已不可定位", 404)
                if content.kind == "task_note_snapshot":
                    field = "snapshot" if item is content.document else "entry"
                    origin = {"kind": "live", "run_id": content.document.run_id,
                              "document_id": content.document.id, "revision": content.document.revision}
                else:
                    field = "experience" if content.kind == "experience" else "entry"
                    origin = (content.experience.context if field == "experience" else content.selection.source).model_dump(mode="json")
                data = {field: item.model_dump(mode="json"), "title": artifact.title,
                        "source_location": "artifact", "origin": origin}
            return bounded_note_source(TaskNoteCapturedSource(
                key=body, text=source_text(data[field]), data=data,
                limitations=["这是收藏时固定的选材，不代表源任务当前状态；保留出处不等于原始证据仍可读取。"],
            ))
        state = _task_state(run_id) if run_id is not None else None
        if body.kind == "annotation":
            from src.annotation_store import AnnotationStoreError, read_annotation

            try:
                annotation = read_annotation(body.annotation_id)
            except AnnotationStoreError as exc:
                raise TaskNoteError("STORAGE_FAILED", str(exc), 503) from exc
            if annotation is None:
                raise TaskNoteError("SOURCE_NOT_FOUND", "原评论已删除或过期", 404)
            if annotation["source_type"] != "artifact" and (
                annotation["source_type"] not in {"message", "task_note", "trace"}
                or annotation["run_id"] != run_id
                or state is None or annotation["workspace"] != state.get("workspace_path")
            ):
                raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "评论不属于当前任务或全局藏品", 403)
            data = {key: annotation[key] for key in (
                "source_type", "quote", "comment", "status", "created_at", "updated_at",
                "run_id", "message_id", "document_id", "entry_id", "artifact_id", "content_id",
                "trace_source",
            ) if key in annotation}
            data["source_location"] = "annotation"
            return bounded_note_source(TaskNoteCapturedSource(
                key=body, text=source_text(data), data=data,
                limitations=["这是当前保留的评论及原引用，不是核验结论；原选区是否仍匹配需另行核对。"],
            ))
        source = capture_note_source(state, body)
        if source is None:
            archive = read_note_archive(state)
            source = capture_note_source(state, body, archive=archive)
            if source is None:
                missing = "原来源已不可定位；保存摘录不是完整原始输出"
                if archive is not None and archive.limitations:
                    missing += "；" + "；".join(archive.limitations)
                raise TaskNoteError("SOURCE_NOT_FOUND", missing, 404)
        return source
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
