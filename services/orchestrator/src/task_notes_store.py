"""Atomic product records under the original sessions root; no execution jobs."""

from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any
from uuid import uuid4

from pydantic import TypeAdapter

from src.session_paths import sessions_data_dir
from src.task_notes import (
    TaskNoteClearConfirmation,
    TaskNoteEntry,
    TaskNoteError,
    TaskNoteExperienceSaveRequest,
    TaskNoteExperienceReference,
    TaskNoteExperienceRevision,
    TaskNoteExperienceUsePointer,
    TaskNoteSavedExperience,
    TaskNoteObservationRequest,
    TaskNoteUpdateRequest,
    TaskNoteUpdateMeasurement,
    TaskNotesDocument,
    TaskRunId,
    utc_now,
    check_note_version as _check_version,
)

# Only short file read/compare/replace sections, never a model request. The same
# lock is also used by the original clear/delete composition to exclude writes.
record_lock = threading.RLock()
_run_id_adapter = TypeAdapter(TaskRunId)


def record_path(run_id: str) -> Path:
    _run_id_adapter.validate_python(run_id)
    return sessions_data_dir() / "task-notes" / f"{run_id}.json"


def progress_path(run_id: str) -> Path:
    return record_path(run_id).with_suffix("") / "progress.md"


def _refresh_progress(
    run_id: str, state: dict[str, Any] | None = None,
) -> tuple[TaskNotesDocument | None, str]:
    """Rebuild the owned MD projection; neither checks nor a model are invoked."""
    from src.task_notes_progress import render_progress

    with record_lock:
        payload = _read_payload(run_id)
        if not payload or not payload.get("progress_enabled", False):
            return None, ""
        if state is not None and state["run_id"] != run_id:
            raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "进度与当前会话不一致", 403)
        document = TaskNotesDocument.model_validate(payload["document"])
        body = render_progress(document, state)
        path = progress_path(run_id)
        try:
            if path.exists() and path.read_bytes() == body.encode("utf-8"):
                return document, body
            path.parent.mkdir(parents=True, exist_ok=True)
            temporary = path.with_suffix(".md.tmp")
            temporary.write_text(body, encoding="utf-8")
            temporary.replace(path)
        except OSError as exc:
            raise TaskNoteError("PROGRESS_UNAVAILABLE", "任务进度文件未刷新；原记录和执行结果保留，下次读取可重建", 503) from exc
        return document, body


def refresh_progress(run_id: str, state: dict[str, Any] | None = None) -> str:
    return _refresh_progress(run_id, state)[1]


def progress_context(run_id: str, state: dict[str, Any] | None = None) -> str:
    from src.task_notes_progress import progress_prompt

    document, _ = _refresh_progress(run_id, state)
    return progress_prompt(document, state, full_path=str(progress_path(run_id))) if document else ""


def _read_payload(run_id: str) -> dict[str, Any] | None:
    path = record_path(run_id)
    if not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        validate_recovery_payload(run_id, payload)
        return payload
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise TaskNoteError(
            "STORAGE_FAILED", "任务记录无法读取，原文件已保留，未执行覆盖", 503,
        ) from exc


def validate_recovery_payload(run_id: str, payload: dict[str, Any]) -> None:
    """Active reads and joint recovery share the same record/receipt validation."""
    try:
        document = TaskNotesDocument.model_validate(payload["document"])
        if "progress_enabled" in payload and type(payload["progress_enabled"]) is not bool:
            raise ValueError("进度维护标记无效")
        if document.run_id != run_id:
            raise ValueError("记录的任务标识不匹配")
        requests = payload["observation_requests"]
        update = payload.get("last_update_request")
        if update is not None:
            update = TaskNoteUpdateRequest.model_validate(update)
            if update.request_id != document.last_update_request_id:
                raise ValueError("整理请求与保存结果不匹配")
        measurement = payload.get("last_update_measurement")
        if measurement is not None:
            measurement = TaskNoteUpdateMeasurement.model_validate(measurement)
            if update is None or (
                measurement.request_id != update.request_id
                or measurement.document_id != document.id
                or measurement.revision != update.expected_revision + 1
                or measurement.revision > document.revision
            ):
                raise ValueError("整理计量与保存请求不匹配")
        if not isinstance(requests, dict):
            raise ValueError("观察请求元数据无效")
        for request_id, receipt in requests.items():
            request = TaskNoteObservationRequest.model_validate(receipt["request"])
            if request.request_id != request_id or receipt["entry_id"] not in {
                entry.id for entry in document.entries if entry.origin == "manual"
            }:
                raise ValueError("观察请求没有对应的人工记录")
        for request_id, receipt in payload.get("experience_requests", {}).items():
            request = TaskNoteExperienceSaveRequest.model_validate(receipt["request"])
            if request.request_id != request_id or not any(
                item.id == receipt["experience_id"] and any(
                    revision.created_revision == request.expected_revision + 1
                    for revision in item.revisions
                ) for item in document.experiences
            ):
                raise ValueError("经验保存请求没有对应的修订")
        for experience_id, pointers in payload.get("experience_uses", {}).items():
            for raw in pointers:
                pointer = TaskNoteExperienceUsePointer.model_validate(raw)
                ref = pointer.reference
                if ref is None or (ref.run_id, ref.document_id, ref.experience_id) != (run_id, document.id, experience_id) or not any(
                    item.id == experience_id and any(version.created_revision == ref.revision for version in item.revisions)
                    for item in document.experiences
                ):
                    raise ValueError("经验回查指针没有对应的原修订")
    except (ValueError, KeyError, TypeError) as exc:
        raise TaskNoteError(
            "STORAGE_FAILED", "任务记录或观察请求资料无效，原件已保留", 503,
        ) from exc


def _write_payload(run_id: str, payload: dict[str, Any]) -> None:
    path = record_path(run_id)
    temporary = path.with_suffix(".json.tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        temporary.replace(path)
    except OSError as exc:
        # The old record remains the published value; an incomplete temp file
        # is never read as a saved record.
        raise TaskNoteError("STORAGE_FAILED", "任务记录未保存，旧内容已保留", 503) from exc


def load(run_id: str) -> TaskNotesDocument | None:
    with record_lock:
        payload = _read_payload(run_id)
        return TaskNotesDocument.model_validate(payload["document"]) if payload else None


def read_view(run_id: str) -> dict[str, Any]:
    """Read document and its optional last successful measurement atomically."""
    with record_lock:
        payload = _read_payload(run_id)
        result = {"document": TaskNotesDocument.model_validate(payload["document"]) if payload else None}
        if payload and payload.get("last_update_measurement") is not None:
            result["last_update_measurement"] = payload["last_update_measurement"]
        return result


def observation_result(
    run_id: str, request: TaskNoteObservationRequest,
) -> tuple[TaskNotesDocument, str] | None:
    """A saved retry is not revalidated against sources that have since changed."""
    with record_lock:
        payload = _read_payload(run_id)
        previous = payload["observation_requests"].get(request.request_id) if payload else None
        if previous is None:
            return None
        if TaskNoteObservationRequest.model_validate(previous["request"]) != request:
            raise TaskNoteError("REQUEST_CONFLICT", "同一请求标识对应不同内容", 409)
        return TaskNotesDocument.model_validate(payload["document"]), previous["entry_id"]


def save(
    document: TaskNotesDocument, expected_document_id: str | None,
    expected_revision: int, *, update_request: TaskNoteUpdateRequest | None = None,
    update_measurement: TaskNoteUpdateMeasurement | None = None,
    progress_state: dict[str, Any] | None = None,
) -> TaskNotesDocument:
    with record_lock:
        document = TaskNotesDocument.model_validate(document.model_dump(mode="json"))
        payload = _read_payload(document.run_id)
        current = TaskNotesDocument.model_validate(payload["document"]) if payload else None
        _check_version(current, expected_document_id, expected_revision)
        if document.revision != expected_revision + 1:
            raise TaskNoteError("INVALID_INPUT", "保存必须产生下一次文档修订")
        if current:
            if document.id != current.id:
                raise TaskNoteError("DOCUMENT_CHANGED", "文档标识不能被替换", 409)
            entries = {entry.id: entry for entry in document.entries}
            for previous in current.entries:
                if previous.id not in entries:
                    raise TaskNoteError("INVALID_INPUT", "既有事项不能被删除")
                if previous.origin == "manual" and entries[previous.id] != previous:
                    raise TaskNoteError("INVALID_INPUT", "人工观察不能被整理结果覆盖")
        updated = {
            **(payload or {}),
            "document": document.model_dump(mode="json"),
            "observation_requests": payload["observation_requests"] if payload else {},
        }
        if update_request is not None:
            if (update_request.document_id, update_request.expected_revision, update_request.request_id) != (
                expected_document_id, expected_revision, document.last_update_request_id,
            ):
                raise TaskNoteError("INVALID_INPUT", "整理请求与保存版本不一致")
            updated["last_update_request"] = update_request.model_dump(mode="json")
            if (update_request.purpose == "organize" and update_request.range is None
                    and update_request.entry_ids is None and document.evolution is not None):
                updated["progress_enabled"] = True
            updated.pop("last_update_measurement", None)
            if update_measurement is not None:
                updated["last_update_measurement"] = update_measurement.model_dump(mode="json", exclude_unset=True)
        elif current and document.last_update_request_id != current.last_update_request_id:
            updated.pop("last_update_request", None)
            updated.pop("last_update_measurement", None)
        validate_recovery_payload(document.run_id, updated)
        _write_payload(document.run_id, updated)
        refresh_progress(document.run_id, progress_state)
        return document


def update_result(
    run_id: str, request: TaskNoteUpdateRequest, *, progress_state: dict[str, Any] | None = None,
) -> TaskNotesDocument | None:
    """Only the most recent successful request, not a permanent job ledger."""
    with record_lock:
        payload = _read_payload(run_id)
        if payload is None:
            return None
        previous = payload.get("last_update_request")
        if previous is None or previous["request_id"] != request.request_id:
            return None
        if TaskNoteUpdateRequest.model_validate(previous) != request:
            raise TaskNoteError("REQUEST_CONFLICT", "同一整理请求标识对应不同输入", 409)
        refresh_progress(run_id, progress_state)
        return TaskNotesDocument.model_validate(payload["document"])


def append_observation(
    run_id: str, request: TaskNoteObservationRequest,
) -> tuple[TaskNotesDocument, str, bool]:
    """Return (saved document, entry ID, created); never infer feedback intent."""
    with record_lock:
        payload = _read_payload(run_id)
        requests = payload["observation_requests"] if payload else {}
        body = request.model_dump(mode="json")
        previous = requests.get(request.request_id)
        if previous is not None:
            if TaskNoteObservationRequest.model_validate(previous["request"]) != request:
                raise TaskNoteError("REQUEST_CONFLICT", "同一请求标识对应不同内容", 409)
            return (
                TaskNotesDocument.model_validate(payload["document"]),
                previous["entry_id"], False,
            )
        current = TaskNotesDocument.model_validate(payload["document"]) if payload else None
        _check_version(current, request.document_id, request.expected_revision)
        entries = current.entries if current else []
        if not set(request.related_entry_ids).issubset({entry.id for entry in entries}):
            raise TaskNoteError("SOURCE_NOT_FOUND", "关联事项已不可定位", 404)
        if request.evolution_target:
            target = request.evolution_target
            nodes = current.evolution.nodes if current and current.evolution else []
            node = next((node for node in nodes if node.id == target.node_id), None)
            if node is None or not any(report.created_revision == target.report_revision for report in node.reports):
                raise TaskNoteError("SOURCE_NOT_FOUND", "所更正的阶段或解释已不可定位，请重新核对", 404)
        revision = request.expected_revision + 1
        entry = TaskNoteEntry(
            id=f"observation-{uuid4().hex}", title=request.text.strip().splitlines()[0][:80],
            task_context={"text": request.text, "sources": request.sources, "basis": "manual"},
            requirements=[], feedback=[], attempts=[], evidence=[], reviews=[],
            relations=[{"kind": "responds_to", "entry_id": entry_id}
                       for entry_id in dict.fromkeys(request.related_entry_ids)],
            origin="manual", created_revision=revision, updated_revision=revision,
            evolution_target=request.evolution_target,
        )
        document = TaskNotesDocument(
            id=current.id if current else f"notes-{uuid4().hex}", run_id=run_id,
            revision=revision, updated_at=utc_now(),
            last_update_request_id=current.last_update_request_id if current else None,
            source_range=current.source_range if current else None,
            entries=[*entries, entry],
            evolution=current.evolution if current else None,
            checks=current.checks if current else [],
            experiences=current.experiences if current else [],
        )
        requests[request.request_id] = {"request": body, "entry_id": entry.id}
        _write_payload(run_id, {
            **(payload or {}),
            "document": document.model_dump(mode="json"),
            "observation_requests": requests,
        })
        return document, entry.id, True


def append_experience(
    run_id: str, request: TaskNoteExperienceSaveRequest,
) -> tuple[TaskNotesDocument, str, bool]:
    """Explicitly append a practical draft, in the original record transaction."""
    with record_lock:
        payload = _read_payload(run_id)
        requests = dict(payload.get("experience_requests", {})) if payload else {}
        receipt = requests.get(request.request_id)
        if receipt:
            if TaskNoteExperienceSaveRequest.model_validate(receipt["request"]) != request:
                raise TaskNoteError("REQUEST_CONFLICT", "同一经验保存请求对应不同内容", 409)
            return TaskNotesDocument.model_validate(payload["document"]), receipt["experience_id"], False
        current = TaskNotesDocument.model_validate(payload["document"]) if payload else None
        _check_version(current, request.document_id, request.expected_revision)
        experience = request.experience
        if experience.content is None or not experience.sources or (
            experience.context.kind != "live" or experience.context.run_id != run_id
            or experience.context.document_id != current.id
            or experience.context.revision > current.revision
        ):
            raise TaskNoteError("INVALID_INPUT", "请先提炼具体经验，并保留这份记录的来源")
        revision = current.revision + 1
        experience_id = request.experience_id or f"experience-{uuid4().hex}"
        saved = experience.model_copy(update={"selection_id": f"experience-{uuid4().hex}", "reference": TaskNoteExperienceReference(
            run_id=run_id, document_id=current.id, experience_id=experience_id, revision=revision,
        )})
        version = TaskNoteExperienceRevision(created_revision=revision, experience=saved)
        items = list(current.experiences)
        if request.experience_id:
            index = next((index for index, item in enumerate(items) if item.id == experience_id), None)
            if index is None:
                raise TaskNoteError("SOURCE_NOT_FOUND", "原经验已不可定位，未保存新修订", 404)
            items[index] = TaskNoteSavedExperience(id=experience_id, revisions=[*items[index].revisions, version])
        else:
            items.append(TaskNoteSavedExperience(id=experience_id, revisions=[version]))
        document = TaskNotesDocument.model_validate(current.model_copy(update={
            "revision": revision, "updated_at": utc_now(), "experiences": items,
        }).model_dump(mode="json"))
        requests[request.request_id] = {"request": request.model_dump(mode="json"), "experience_id": experience_id}
        updated = {**payload, "document": document.model_dump(mode="json"), "experience_requests": requests}
        validate_recovery_payload(run_id, updated)
        _write_payload(run_id, updated)
        return document, experience_id, True


def experience_use_pointers(reference: TaskNoteExperienceReference, pointer: TaskNoteExperienceUsePointer | None = None) -> list[dict[str, Any]]:
    """Append identity metadata without changing the saved document or version."""
    with record_lock:
        payload = _read_payload(reference.run_id)
        document = TaskNotesDocument.model_validate(payload["document"]) if payload else None
        if document is None or document.id != reference.document_id or not any(
            item.id == reference.experience_id and any(version.created_revision == reference.revision for version in item.revisions)
            for item in document.experiences
        ):
            raise TaskNoteError("SOURCE_NOT_FOUND", "原经验修订已不可读取，未重建记录", 404)
        links = dict(payload.get("experience_uses", {}))
        rows = list(links.get(reference.experience_id, []))
        if pointer is not None:
            value = pointer.model_dump(mode="json")
            if value not in rows:
                rows.append(value)
                links[reference.experience_id] = rows
                updated = {**payload, "experience_uses": links}
                validate_recovery_payload(reference.run_id, updated)
                _write_payload(reference.run_id, updated)
        return [row for row in rows if row["reference"] == reference.model_dump(mode="json")]


def require_clear_confirmation(
    run_id: str, confirmation: TaskNoteClearConfirmation | None,
) -> None:
    document = load(run_id)
    if document is None:
        if confirmation is not None:
            raise TaskNoteError("DOCUMENT_CHANGED", "任务记录已发生变化，请重新确认", 409)
        return
    expected = TaskNoteClearConfirmation(
        document_id=document.id, revision=document.revision,
        entry_count=len(document.entries),
        observation_count=sum(entry.origin == "manual" for entry in document.entries),
    )
    if confirmation != expected:
        raise TaskNoteError(
            "DOCUMENT_CHANGED", "清理还将删除任务记录及人工观察，请核对当前记录后确认", 409,
        )


def snapshot_for_recovery(run_id: str) -> dict[str, Any] | None:
    with record_lock:
        return _read_payload(run_id)


def clear_active(run_id: str) -> None:
    """Called only inside the original confirmed, archived clear/delete flow."""
    with record_lock:
        record_path(run_id).unlink(missing_ok=True)
        progress_path(run_id).unlink(missing_ok=True)
        progress_path(run_id).with_suffix(".md.tmp").unlink(missing_ok=True)


def restore_recovery(
    run_id: str, payload: dict[str, Any] | None, *, progress_state: dict[str, Any] | None = None,
) -> None:
    with record_lock:
        require_recovery_target(run_id, payload)
        current = _read_payload(run_id)
        if current == payload:
            refresh_progress(run_id, progress_state)
            return
        if payload is not None:
            _write_payload(run_id, payload)
            refresh_progress(run_id, progress_state)


def require_recovery_target(run_id: str, payload: dict[str, Any] | None) -> None:
    with record_lock:
        if payload is not None:
            validate_recovery_payload(run_id, payload)
        current = _read_payload(run_id)
        if current is not None and current != payload:
            raise TaskNoteError("DOCUMENT_CHANGED", "已有新任务记录，不能覆盖恢复", 409)
