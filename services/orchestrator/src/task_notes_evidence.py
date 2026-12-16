"""Authorized in-memory evidence for task records; no source I/O or host imports."""

from __future__ import annotations

from typing import Any

from pydantic import Field

from src.task_notes import (
    TaskNoteCapturedSource as CapturedNoteSource,
    TaskNoteError, TaskNoteModel, TaskNoteSourceKey,
    TaskNoteSourceRange, TaskNoteSourceRef, TaskRunId, TaskNoteDocumentRead,
)


class CapturedNoteSources(TaskNoteModel):
    run_id: TaskRunId
    source_range: TaskNoteSourceRange
    sources: list[CapturedNoteSource]
    # Generation input only: no source key, history identity or persistence owner.
    current_reference: dict[str, Any] | None = None
    # Server-owned check snapshots; the model receives each body only through sources.
    document_reads: list[TaskNoteDocumentRead] = Field(default_factory=list, exclude=True)
    # Reserve the first record's existing identity before capturing file keys.
    # Internal to one operation; never a model field or a second saved record.
    document_id: str | None = Field(default=None, exclude=True)


def document_read_source(read: TaskNoteDocumentRead) -> CapturedNoteSource:
    return CapturedNoteSource(
        key=read.key, text="\n\n".join(segment.text for segment in read.segments),
        data={"source_location": "document_read", "document_read": read.model_dump(mode="json")},
        limitations=read.limitations,
    )


def resolve_note_source(
    key: TaskNoteSourceKey, captured: CapturedNoteSources,
) -> CapturedNoteSource | None:
    """Only resolve within the caller's authorized capture; never search by text."""
    if getattr(key, "run_id", captured.run_id) != captured.run_id:
        raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "来源不属于当前任务", 403)
    return next(
        (source for source in reversed(captured.sources) if source.key == key), None,
    )


def source_tool_result(source: CapturedNoteSource) -> dict[str, Any] | None:
    """Classify actual receipts for validation, without rewriting their identity."""
    if source.key.kind == "tool":
        return source.data
    if source.key.kind == "block":
        return source.data.get("tool")
    if source.key.kind == "native_message":
        message = source.data["message"]
        if message["role"] == "toolResult":
            status = "failed" if message.get("isError") is True else "completed" if message.get("isError") is False else "unknown"
            return {"tool": message["toolName"], "status": status}
        if message["role"] == "bashExecution":
            status = ("cancelled" if message.get("cancelled") else "completed" if message.get("exitCode") == 0
                      else "failed" if message.get("exitCode") is not None else "unknown")
            return {"tool": "bash", "status": status}
    return None


def validate_note_references(
    refs: list[TaskNoteSourceRef], captured: CapturedNoteSources,
) -> None:
    for ref in refs:
        source = resolve_note_source(ref.key, captured)
        if source is None:
            raise TaskNoteError("SOURCE_NOT_FOUND", "来源已不可定位", 404)
        texts = [segment["text"] for segment in source.data["document_read"]["segments"]] if ref.key.kind == "file" else [source.text]
        if ref.excerpt and not any(ref.excerpt in text for text in texts):
            raise TaskNoteError("INVALID_INPUT", "摘录不属于所引用的来源，请重新核对")
