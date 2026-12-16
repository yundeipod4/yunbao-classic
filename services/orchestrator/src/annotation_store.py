"""Independent annotations with a small, user-controlled retention window."""

from __future__ import annotations

import json
import threading
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

_SCHEMA_VERSION = 5
_DEFAULT_RETENTION_DAYS = 3
_MAX_RETENTION_DAYS = 365
GLOBAL_NOTE_WORKSPACE = "__yunbao_global_notes__"
GLOBAL_ARTIFACT_WORKSPACE = "__yunbao_museum__"
_lock = threading.RLock()
_VALID_STATUSES = {"open", "resolved"}
_VALID_ANCHOR_KINDS = {"source", "dom-text-v1"}


class AnnotationStoreError(ValueError):
    """Raised when annotation data is invalid or cannot be loaded safely."""


def _store_path() -> Path:
    from src.storage_helper import get_storage_dir

    return get_storage_dir() / "annotations" / "annotations.json"


def _load_payload() -> dict[str, Any]:
    path = _store_path()
    if not path.is_file():
        return {
            "version": _SCHEMA_VERSION,
            "settings": {"retention_days": _DEFAULT_RETENTION_DAYS},
            "annotations": [],
        }
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise AnnotationStoreError(
            "评论存储无法读取；原文件已保留，未执行覆盖"
        ) from exc

    # Early Stage-D drafts stored a bare list. Accept it in memory and rewrite
    # to the versioned envelope only after the next successful mutation.
    if isinstance(raw, list):
        return {
            "version": 1,
            "settings": {"retention_days": _DEFAULT_RETENTION_DAYS},
            "annotations": [_normalize_record(item) for item in raw],
        }
    if not isinstance(raw, dict) or not isinstance(raw.get("annotations"), list):
        raise AnnotationStoreError("评论存储格式无效；原文件已保留，未执行覆盖")
    return {
        "version": int(raw.get("version") or _SCHEMA_VERSION),
        "settings": _normalize_settings(raw.get("settings")),
        "annotations": [_normalize_record(item) for item in raw["annotations"]],
    }


def _normalize_record(item: Any) -> Any:
    """Read old records without mutating the user's store on disk."""
    if not isinstance(item, dict):
        return item
    normalized = dict(item)
    status = str(normalized.get("status") or "open")
    normalized["status"] = status if status in _VALID_STATUSES else "open"
    normalized["updated_at"] = str(
        normalized.get("updated_at") or normalized.get("created_at") or ""
    )
    anchor_kind = str(normalized.get("anchor_kind") or "source")
    normalized["anchor_kind"] = (
        anchor_kind if anchor_kind in _VALID_ANCHOR_KINDS else "source"
    )
    # Notes are a product-level global library. Older records inherited the
    # active project workspace and consequently disappeared after switching
    # projects. Normalize them into one product scope while retaining message
    # annotations in their original workspace.
    if normalized.get("source_type") == "note":
        normalized["workspace"] = GLOBAL_NOTE_WORKSPACE
    return normalized


def _normalize_settings(item: Any) -> dict[str, int]:
    raw_days = item.get("retention_days") if isinstance(item, dict) else None
    try:
        days = int(raw_days)
    except (TypeError, ValueError):
        days = _DEFAULT_RETENTION_DAYS
    if days < 0 or days > _MAX_RETENTION_DAYS:
        days = _DEFAULT_RETENTION_DAYS
    return {"retention_days": days}


def _save_payload(payload: dict[str, Any]) -> None:
    path = _store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    normalized = {
        "version": _SCHEMA_VERSION,
        "settings": _normalize_settings(payload.get("settings")),
        "annotations": payload["annotations"],
    }
    temporary = path.with_suffix(".json.tmp")
    temporary.write_text(
        json.dumps(normalized, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)


def _record_timestamp(item: dict[str, Any]) -> datetime | None:
    raw = str(item.get("updated_at") or item.get("created_at") or "").strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _purge_expired(payload: dict[str, Any], *, now: datetime | None = None) -> int:
    retention_days = _normalize_settings(payload.get("settings"))["retention_days"]
    if retention_days == 0:
        return 0
    cutoff = (now or datetime.now(UTC)) - timedelta(days=retention_days)
    original = payload["annotations"]
    remaining = [
        item
        for item in original
        if not (
            isinstance(item, dict)
            and (timestamp := _record_timestamp(item)) is not None
            and timestamp < cutoff
        )
    ]
    payload["annotations"] = remaining
    return len(original) - len(remaining)


def _clean_required(value: str, label: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise AnnotationStoreError(f"{label}不能为空")
    return cleaned


def _in_workspace(item: dict[str, Any], workspace: str) -> bool:
    return item.get("workspace") == workspace or (
        item.get("source_type") == "note" and item.get("workspace") == GLOBAL_NOTE_WORKSPACE
    ) or (
        item.get("source_type") == "artifact"
        and item.get("workspace") == GLOBAL_ARTIFACT_WORKSPACE
    )


def create_annotation(
    *,
    workspace: str,
    source_type: Literal["message", "note", "task_note", "artifact", "trace"],
    quote: str,
    comment: str,
    run_id: str = "",
    message_id: str = "",
    note_path: str = "",
    document_id: str = "",
    entry_id: str = "",
    artifact_id: str = "",
    content_id: str = "",
    trace_source: dict[str, str] | None = None,
    range_start: int | None = None,
    range_end: int | None = None,
    anchor_kind: str = "source",
) -> dict[str, Any]:
    workspace = _clean_required(workspace, "工作区")
    quote = _clean_required(quote, "引用内容")
    comment = _clean_required(comment, "评论")
    run_id = run_id.strip()
    message_id = message_id.strip()
    note_path = note_path.strip()
    anchor_kind = anchor_kind.strip() or "source"
    if source_type == "message" and (not run_id or not message_id):
        raise AnnotationStoreError("消息评论必须包含会话和消息标识")
    if source_type == "note" and not note_path:
        raise AnnotationStoreError("笔记评论必须包含笔记路径")
    if source_type not in {"message", "note", "task_note", "artifact", "trace"}:
        raise AnnotationStoreError("评论来源类型无效")
    if source_type == "trace":
        if not trace_source or trace_source.get("run_id") != run_id or trace_source.get("kind") not in {"message", "block", "tool", "interaction"}:
            raise AnnotationStoreError("轨迹评论必须包含同任务的完整来源")
    elif trace_source is not None:
        raise AnnotationStoreError("其他评论不能混入轨迹来源")
    ids = {
        key: value.strip() for key, value in dict(
            run_id=run_id, message_id=message_id, note_path=note_path,
            document_id=document_id, entry_id=entry_id,
            artifact_id=artifact_id, content_id=content_id,
        ).items()
    }
    if source_type in {"message", "note"} and any(
        ids[key] for key in ("document_id", "entry_id", "artifact_id", "content_id")
    ):
        raise AnnotationStoreError("旧评论来源不能混用任务记录或藏品标识")
    if source_type in {"task_note", "artifact", "trace"}:
        required = (
            {"run_id", "document_id", "entry_id"}
            if source_type == "task_note" else {"run_id"} if source_type == "trace" else {"artifact_id", "content_id"}
        )
        if any(not ids[key] for key in required) or any(
            value for key, value in ids.items() if key not in required
        ):
            raise AnnotationStoreError("评论来源标识缺失或混用了其他类型")
    if anchor_kind not in _VALID_ANCHOR_KINDS:
        raise AnnotationStoreError("评论锚点类型无效")
    if len(quote) > 8000:
        raise AnnotationStoreError("单条评论引用最多 8000 个字符，请缩小选区")
    if len(comment) > 8000:
        raise AnnotationStoreError("单条评论正文最多 8000 个字符")
    if source_type == "note":
        anchor_kind = "source"
    if source_type == "note":
        workspace = GLOBAL_NOTE_WORKSPACE
    elif source_type == "artifact":
        workspace = GLOBAL_ARTIFACT_WORKSPACE
    if (range_start is None) != (range_end is None):
        raise AnnotationStoreError("评论选区必须同时包含起止位置")
    if range_start is not None and range_end is not None:
        if range_start < 0 or range_end < range_start:
            raise AnnotationStoreError("评论选区范围无效")

    record: dict[str, Any] = {
        "id": f"ann_{uuid.uuid4().hex}",
        "workspace": workspace,
        "source_type": source_type,
        "run_id": run_id,
        "message_id": message_id,
        "note_path": note_path,
        "quote": quote,
        "range_start": range_start,
        "range_end": range_end,
        "anchor_kind": anchor_kind,
        "comment": comment,
        "status": "open",
        "created_at": datetime.now(UTC).isoformat(),
        "updated_at": datetime.now(UTC).isoformat(),
    }
    if source_type in {"task_note", "artifact"}:
        record.update({
            key: ids[key]
            for key in ("document_id", "entry_id", "artifact_id", "content_id")
        })
    if source_type == "trace":
        record["trace_source"] = dict(trace_source)
    with _lock:
        payload = _load_payload()
        _purge_expired(payload)
        payload["annotations"].append(record)
        _save_payload(payload)
    return record


def list_annotations(
    *,
    workspace: str,
    run_id: str = "",
    message_id: str = "",
    note_path: str = "",
    source_type: str = "",
    document_id: str = "",
    entry_id: str = "",
    artifact_id: str = "",
    content_id: str = "",
    trace_source: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    workspace = _clean_required(workspace, "工作区")
    with _lock:
        payload = _load_payload()
        if _purge_expired(payload):
            _save_payload(payload)
        records = list(payload["annotations"])
    filtered = [
        item
        for item in records
        if isinstance(item, dict)
        and _in_workspace(item, workspace)
        and (not run_id or item.get("run_id") == run_id)
        and (not message_id or item.get("message_id") == message_id)
        and (not note_path or item.get("note_path") == note_path)
        and (trace_source is None or item.get("trace_source") == trace_source)
        and all(not value or item.get(key) == value for key, value in dict(
            source_type=source_type, document_id=document_id, entry_id=entry_id,
            artifact_id=artifact_id, content_id=content_id).items())
    ]
    return sorted(
        filtered, key=lambda item: str(item.get("created_at") or ""), reverse=True
    )


def read_annotation(annotation_id: str) -> dict[str, Any] | None:
    """Read without purging the store; the caller must check the source scope."""
    with _lock:
        payload = _load_payload()
        # Apply the existing retention rule only to this in-memory read view.
        _purge_expired(payload)
        return next((dict(item) for item in payload["annotations"]
                     if isinstance(item, dict) and item.get("id") == annotation_id), None)


def delete_annotation(*, workspace: str, annotation_id: str) -> bool:
    workspace = _clean_required(workspace, "工作区")
    annotation_id = _clean_required(annotation_id, "评论标识")
    with _lock:
        payload = _load_payload()
        original = payload["annotations"]
        remaining = [
            item
            for item in original
            if not (
                isinstance(item, dict)
                and _in_workspace(item, workspace)
                and item.get("id") == annotation_id
            )
        ]
        if len(remaining) == len(original):
            return False
        payload["annotations"] = remaining
        _save_payload(payload)
    return True


def update_annotation_comment(
    *,
    workspace: str,
    annotation_id: str,
    comment: str,
) -> dict[str, Any] | None:
    """Edit user-authored comment text without changing its source anchor."""
    workspace = _clean_required(workspace, "工作区")
    annotation_id = _clean_required(annotation_id, "评论标识")
    comment = _clean_required(comment, "评论")
    if len(comment) > 8000:
        raise AnnotationStoreError("单条评论正文最多 8000 个字符")

    with _lock:
        payload = _load_payload()
        updated: dict[str, Any] | None = None
        records: list[Any] = []
        for item in payload["annotations"]:
            if (
                isinstance(item, dict)
                and _in_workspace(item, workspace)
                and item.get("id") == annotation_id
            ):
                updated = {
                    **item,
                    "comment": comment,
                    "updated_at": datetime.now(UTC).isoformat(),
                }
                records.append(updated)
            else:
                records.append(item)
        if updated is None:
            return None
        payload["annotations"] = records
        _save_payload(payload)
    return updated


def delete_artifact_with_annotations(
    artifact_id: str, delete_content: Callable[[], bool],
) -> bool:
    """Called under the original artifact lock; roll back comments on failed deletion."""
    with _lock:
        original = _load_payload()
        remaining = [item for item in original["annotations"] if not (
            isinstance(item, dict) and item.get("source_type") == "artifact"
            and item.get("artifact_id") == artifact_id
        )]
        if len(remaining) == len(original["annotations"]):
            return delete_content()
        try:
            _save_payload({**original, "annotations": remaining})
        except OSError as exc:
            raise AnnotationStoreError("关联评论删除失败，藏品未删除") from exc
        try:
            deleted = delete_content()
        except BaseException:
            _save_payload(original)
            raise
        if not deleted:
            _save_payload(original)
        return deleted


def delete_run_annotations(*, run_id: str) -> int:
    """Delete all message comments for a cleared conversation across workspaces."""
    run_id = _clean_required(run_id, "会话标识")
    with _lock:
        payload = _load_payload()
        original = payload["annotations"]
        remaining = [
            item
            for item in original
            if not (
                isinstance(item, dict)
                and item.get("source_type") in {"message", "task_note", "trace"}
                and item.get("run_id") == run_id
            )
        ]
        deleted_count = len(original) - len(remaining)
        if deleted_count:
            payload["annotations"] = remaining
            _save_payload(payload)
    return deleted_count


def snapshot_run_annotations(run_id: str) -> list[dict[str, Any]]:
    """Recovery captures all directly related comments, without retention writes."""
    from copy import deepcopy

    with _lock:
        return deepcopy([
            item for item in _load_payload()["annotations"]
            if isinstance(item, dict) and item.get("run_id") == run_id
            and item.get("source_type") in {"message", "task_note", "trace"}
        ])


def restore_run_annotations(run_id: str, records: list[dict[str, Any]]) -> None:
    """Restore only this run; never overwrite newer or unrelated comments."""
    with _lock:
        require_run_annotation_restore(run_id, records)
        payload = _load_payload()
        existing_ids = {item.get("id") for item in payload["annotations"] if isinstance(item, dict)}
        missing = [item for item in records if item["id"] not in existing_ids]
        if missing:
            payload["annotations"].extend(missing)
            _save_payload(payload)


def require_run_annotation_restore(run_id: str, records: list[dict[str, Any]]) -> None:
    with _lock:
        originals = {item["id"]: item for item in records}
        current = snapshot_run_annotations(run_id)
        if any(originals.get(item["id"]) != item for item in current):
            raise AnnotationStoreError("已有新评论，不能覆盖恢复")
        if any(item.get("run_id") != run_id
               or item.get("source_type") not in {"message", "task_note", "trace"}
               for item in records):
            raise AnnotationStoreError("恢复评论不属于当前任务")


def get_annotation_settings() -> dict[str, int]:
    with _lock:
        payload = _load_payload()
        if _purge_expired(payload):
            _save_payload(payload)
        return _normalize_settings(payload.get("settings"))


def update_annotation_settings(*, retention_days: int) -> dict[str, int]:
    if retention_days < 0 or retention_days > _MAX_RETENTION_DAYS:
        raise AnnotationStoreError(
            f"评论保留天数必须在 0 到 {_MAX_RETENTION_DAYS} 之间"
        )
    with _lock:
        payload = _load_payload()
        payload["settings"] = {"retention_days": retention_days}
        _purge_expired(payload)
        _save_payload(payload)
    return {"retention_days": retention_days}


def update_annotation_status(
    *,
    workspace: str,
    annotation_id: str,
    status: Literal["open", "resolved"],
) -> dict[str, Any] | None:
    workspace = _clean_required(workspace, "工作区")
    annotation_id = _clean_required(annotation_id, "评论标识")
    if status not in _VALID_STATUSES:
        raise AnnotationStoreError("评论状态无效")
    with _lock:
        payload = _load_payload()
        updated: dict[str, Any] | None = None
        records: list[Any] = []
        for item in payload["annotations"]:
            if (
                isinstance(item, dict)
                and _in_workspace(item, workspace)
                and item.get("id") == annotation_id
            ):
                updated = {
                    **item,
                    "status": status,
                    "updated_at": datetime.now(UTC).isoformat(),
                }
                records.append(updated)
            else:
                records.append(item)
        if updated is None:
            return None
        payload["annotations"] = records
        _save_payload(payload)
    return updated


def migrate_note_annotations(
    *,
    old_path: str,
    new_path: str,
    annotation_ids: set[str] | None = None,
) -> list[str]:
    """Move every global note annotation to a note's new relative path."""
    old_path = _clean_required(old_path, "原笔记路径")
    new_path = _clean_required(new_path, "新笔记路径")
    if old_path == new_path:
        return []
    with _lock:
        payload = _load_payload()
        migrated_ids: list[str] = []
        records: list[Any] = []
        now = datetime.now(UTC).isoformat()
        for item in payload["annotations"]:
            if (
                isinstance(item, dict)
                and item.get("source_type") == "note"
                and item.get("note_path") == old_path
                and (
                    annotation_ids is None
                    or str(item.get("id") or "") in annotation_ids
                )
            ):
                annotation_id = str(item.get("id") or "")
                records.append(
                    {
                        **item,
                        "workspace": GLOBAL_NOTE_WORKSPACE,
                        "note_path": new_path,
                        "updated_at": now,
                    }
                )
                if annotation_id:
                    migrated_ids.append(annotation_id)
            else:
                records.append(item)
        if migrated_ids:
            payload["annotations"] = records
            _save_payload(payload)
    return migrated_ids


def delete_note_annotations(
    *, note_path: str, delete_content: Callable[[], None] | None = None,
) -> int:
    """Delete note comments under the same rollback boundary as its content."""
    note_path = _clean_required(note_path, "笔记路径")
    with _lock:
        payload = _load_payload()
        original_payload = {**payload, "annotations": list(payload["annotations"])}
        original = payload["annotations"]
        remaining = [
            item
            for item in original
            if not (
                isinstance(item, dict)
                and item.get("source_type") == "note"
                and item.get("note_path") == note_path
            )
        ]
        deleted_count = len(original) - len(remaining)
        if deleted_count:
            payload["annotations"] = remaining
            _save_payload(payload)
        if delete_content is not None:
            try:
                delete_content()
            except BaseException:
                if deleted_count:
                    _save_payload(original_payload)
                raise
    return deleted_count
