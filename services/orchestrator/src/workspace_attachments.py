"""Workspace image attachments and safe file-path resolution."""

from __future__ import annotations

import base64
import binascii
from uuid import uuid4
import logging
import re
import time
from pathlib import Path
from typing import Any

from starlette.websockets import WebSocket

from src.workspace import WorkspaceError, require_workspace, to_workspace_relative

logger = logging.getLogger(__name__)

ATTACHMENTS_REL = ".clutch/attachments"
_GITIGNORE_STAR = "*\n"
_GC_SIZE_BYTES = 100 * 1024 * 1024
_GC_AGE_SECONDS = 3 * 24 * 60 * 60
_SKIP_DIRS = {
    ".git",
    "node_modules",
    ".venv",
    "__pycache__",
    "dist",
    "target",
    ".turbo",
}
_DATA_URL_RE = re.compile(
    r"^data:(image/(png|jpeg|jpg|gif|webp|bmp));base64,(.*)$",
    re.IGNORECASE | re.DOTALL,
)
_EXT_MAP = {
    "png": ".png",
    "jpeg": ".jpg",
    "jpg": ".jpg",
    "gif": ".gif",
    "webp": ".webp",
    "bmp": ".bmp",
}


def attachments_dir(root: Path | None = None) -> Path:
    return (root or require_workspace()) / ATTACHMENTS_REL


def ensure_attachments_gitignore(directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    gitignore = directory / ".gitignore"
    if not gitignore.is_file():
        gitignore.write_text(_GITIGNORE_STAR, encoding="utf-8")


def _dir_size_bytes(directory: Path) -> int:
    total = 0
    try:
        for entry in directory.iterdir():
            if not entry.is_file() or entry.name == ".gitignore":
                continue
            try:
                total += entry.stat().st_size
            except OSError:
                continue
    except OSError:
        return 0
    return total


def maybe_gc_attachments(directory: Path) -> int:
    """Delete attachments older than three days after the directory reaches 100 MB."""
    if not directory.is_dir() or _dir_size_bytes(directory) < _GC_SIZE_BYTES:
        return 0
    cutoff = time.time() - _GC_AGE_SECONDS
    deleted = 0
    try:
        for entry in directory.iterdir():
            if not entry.is_file() or entry.name == ".gitignore":
                continue
            try:
                if entry.stat().st_mtime < cutoff:
                    entry.unlink(missing_ok=True)
                    deleted += 1
            except OSError:
                continue
    except OSError as exc:
        logger.debug("attachments GC failed: %s", exc)
    return deleted


def save_attachment_data_url(
    data_url: str,
    *,
    analyze: bool = True,
    workspace_path: str | None = None,
) -> dict[str, Any]:
    """Decode one supported image into the active workspace attachment directory."""
    match = _DATA_URL_RE.match((data_url or "").strip())
    if not match:
        raise WorkspaceError("Invalid image data URL")
    mime_subtype = match.group(2).lower()
    raw_b64 = match.group(3)
    try:
        payload = base64.b64decode(raw_b64, validate=False)
    except Exception as exc:
        raise WorkspaceError("Invalid image base64 payload") from exc
    if not payload:
        raise WorkspaceError("Empty image payload")

    from src.workspace import resolve_allowed_path

    # Explicit tool execution roots must not follow a later active-workspace
    # switch. Resolve the attachment directory through the same sandbox too.
    directory = resolve_allowed_path(ATTACHMENTS_REL, workspace_path=workspace_path)
    ensure_attachments_gitignore(directory)
    maybe_gc_attachments(directory)

    name = f"{time.time_ns()}{_EXT_MAP.get(mime_subtype, '.png')}"
    target = directory / name
    target.write_bytes(payload)

    relative_path = f"{ATTACHMENTS_REL}/{name}"
    analysis_text = ""
    if analyze:
        try:
            from src.design.image_analysis import (
                image_analysis_prompt_fragment_for_chat,
            )

            analysis_text = (
                image_analysis_prompt_fragment_for_chat(data_url) or ""
            ).strip()
        except Exception as exc:
            logger.debug("attachment image analysis skipped: %s", exc)

    return {"path": relative_path, "analysis_text": analysis_text}


def bind_attachment_draft(run_id: str, socket: WebSocket, state: dict[str, Any]) -> None:
    from src.run_history import get_run_record
    from src.workspace import get_workspace

    if state.get("messages") or get_run_record(run_id) is not None:
        return
    project = get_workspace()
    if project:
        socket.state.attachment_draft = (state, project["id"], project["workspace_path"])


def save_run_document_attachment(
    run_id: str, name: str, content: str, *, draft_workspace_path: str | None = None,
) -> dict[str, Any]:
    """Import the user-selected bytes under their run's authorized workspace."""
    from src.attachment_context import (
        DEFAULT_MAX_FILE_BYTES, EXTRACTABLE_DOCUMENT_SUFFIXES, AttachmentContextError, decode_text_log,
    )
    from src.run_history import get_run_record
    from src.plain_chat_pool_queue import get_plain_chat_ws
    from src.run_state_runtime import run_states
    from src.run_state_store import load_run_state
    from src.workspace import list_workspaces, resolve_allowed_path, resolve_run_workspace_path

    # Keep the user-facing basename, isolated from equally named imports. Escape
    # only marker delimiters and characters that could alter path interpretation.
    if "/" in name or any(ord(char) < 32 for char in name):
        raise WorkspaceError("附件名称包含路径或控制字符，请重命名后重试。")
    filename = re.sub(r"[%\\\[\]]", lambda match: f"%{ord(match[0]):02X}", name)
    if len(filename.encode()) > 255:
        raise WorkspaceError("附件名称过长，请缩短文件名后重试。")
    suffix = Path(filename).suffix.lower()
    if suffix not in EXTRACTABLE_DOCUMENT_SUFFIXES:
        raise WorkspaceError("仅支持导入 Markdown、纯文本、新版 Office 和 PDF 文档。")
    try:
        payload = base64.b64decode(content, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise WorkspaceError("附件内容无效。") from exc
    if not payload or len(payload) > DEFAULT_MAX_FILE_BYTES:
        raise WorkspaceError("附件为空或超过 12 MB。")
    if suffix == ".log":
        try:
            decode_text_log(payload)
        except AttachmentContextError as exc:
            raise WorkspaceError(str(exc)) from exc
    if draft_workspace_path and get_run_record(run_id) is None and load_run_state(run_id) is None:
        # Match the actual blank run and project captured on its own socket.
        # A replaced/deleted run cannot reuse an earlier connection's origin.
        socket = get_plain_chat_ws(run_id)
        origin = getattr(socket.state, "attachment_draft", None) if socket is not None else None
        if origin is None or origin[0] is not run_states.get(run_id) or origin[2] != draft_workspace_path:
            raise WorkspaceError("草稿已关闭或项目发生变化，请回到原会话重新选择。")
        root = next((entry["workspace_path"] for entry in list_workspaces()["workspaces"]
                     if entry["id"] == origin[1] and entry["workspace_path"] == draft_workspace_path), None)
        if root is None or str(Path(root).resolve()) != root:
            raise WorkspaceError("草稿原项目未授权或路径发生变化，请重新选择。")
    else:
        root = str(resolve_run_workspace_path(run_id))
        if draft_workspace_path and draft_workspace_path != root:
            raise WorkspaceError("附件所属项目与会话项目不一致，请重新选择。")
    directory = resolve_allowed_path(ATTACHMENTS_REL, workspace_path=root)
    ensure_attachments_gitignore(directory)
    # Imported documents are referenced by saved drafts and conversation
    # history. The existing transient image cleanup never enters this folder.
    relative_path = f"{ATTACHMENTS_REL}/documents/{uuid4().hex}/{filename}"
    target = resolve_allowed_path(relative_path, workspace_path=root)
    target.parent.mkdir(parents=True, exist_ok=False)
    with target.open("xb") as handle:
        handle.write(payload)
    return {"path": relative_path}
def _normalize_candidate(raw: str) -> str:
    text = (raw or "").strip().strip("`\"'")
    text = text.rstrip(",.;:)]}>'\"")
    if text.startswith("./"):
        text = text[2:]
    return text


def _exact_relative_if_file(
    candidate: str,
    *,
    workspace_path: str | None = None,
) -> str | None:
    cleaned = candidate
    if not cleaned or cleaned in {".", ".."}:
        return None
    relative = to_workspace_relative(cleaned, workspace_path=workspace_path)
    if relative is None or relative == ".":
        return None
    try:
        from src.workspace import resolve_allowed_path

        target = resolve_allowed_path(relative, workspace_path=workspace_path)
        if target.is_file():
            return relative.replace("\\", "/")
    except WorkspaceError:
        return None
    return None


def _walk_basename_hits(
    basename: str,
    *,
    workspace_path: str | None = None,
    max_hits: int = 8,
) -> list[str]:
    name = Path(basename).name
    if not name or "." not in name:
        return []
    root = (
        Path(workspace_path).expanduser().resolve()
        if str(workspace_path or "").strip()
        else require_workspace()
    )
    hits: list[str] = []

    def walk(directory: Path, depth: int) -> None:
        if len(hits) > max_hits or depth > 12:
            return
        try:
            entries = list(directory.iterdir())
        except OSError:
            return
        for entry in entries:
            if entry.is_dir():
                if entry.name in _SKIP_DIRS or (
                    entry.name.startswith(".") and entry.name != ".clutch"
                ):
                    continue
                walk(entry, depth + 1)
                continue
            if entry.name != name:
                continue
            try:
                relative = str(
                    entry.resolve().relative_to(root.resolve())
                ).replace("\\", "/")
            except ValueError:
                continue
            hits.append(relative)
            if len(hits) > max_hits:
                return

    walk(root, 0)
    return hits


def resolve_workspace_file_path(
    raw_path: str,
    *,
    workspace_path: str | None = None,
    exact_only: bool = False,
) -> dict[str, Any]:
    """Resolve an exact path or unique basename inside one bound workspace."""
    # Explicit protocol targets are filenames, not punctuation-delimited prose.
    cleaned = raw_path if exact_only else _normalize_candidate(raw_path)
    if not cleaned:
        return {"ok": False, "reason": "not_found"}

    exact = _exact_relative_if_file(cleaned, workspace_path=workspace_path)
    if exact:
        return {"ok": True, "path": exact, "match": "exact"}

    if exact_only:
        return {"ok": False, "reason": "not_found"}

    hits = _walk_basename_hits(
        Path(cleaned).name,
        workspace_path=workspace_path,
    )
    if len(hits) == 1:
        return {"ok": True, "path": hits[0], "match": "basename"}
    if len(hits) > 1:
        return {"ok": False, "reason": "ambiguous"}
    return {"ok": False, "reason": "not_found"}
