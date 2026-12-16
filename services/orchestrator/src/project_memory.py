"""Read-only, workspace-scoped project memory projection."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

_MAX_PROJECT_MEMORY_CHARS = 6000
_RULE_FILENAMES = ("AGENTS.md", "CLAUDE.md", "PROJECT.md")
_MAX_RULE_CHARS = 3000


@dataclass(frozen=True)
class ProjectMemoryProjection:
    workspace_id: str
    content: str
    sources: tuple[str, ...]


def _clean(value: object, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def _workspace_rules(workspace_path: str | None) -> tuple[list[str], list[str]]:
    if not workspace_path:
        return [], []
    root = Path(workspace_path)
    if not root.is_dir():
        return [], []
    sections: list[str] = []
    sources: list[str] = []
    remaining = _MAX_RULE_CHARS
    for filename in _RULE_FILENAMES:
        if remaining <= 0:
            break
        path = root / filename
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="replace").strip()
        except OSError:
            continue
        if not text:
            continue
        chunk = text[:remaining]
        sections.append(f"### Project rule: {filename}\n{chunk}")
        sources.append(f"rule:{filename}")
        remaining -= len(chunk)
    return sections, sources


def build_project_memory_projection(
    workspace_id: str,
    *,
    current_run_id: str = "",
    workspace_path: str | None = None,
    limit: int = 8,
) -> ProjectMemoryProjection:
    """Project context derived from existing sources; never a write owner."""
    scoped_id = str(workspace_id or "").strip()
    if not scoped_id:
        return ProjectMemoryProjection(workspace_id="", content="", sources=())

    sections, source_list = _workspace_rules(workspace_path)
    try:
        from src.memory_db import recent_conversations_for_workspace

        conversations = recent_conversations_for_workspace(scoped_id, limit=limit)
    except Exception:
        conversations = []
    try:
        from src.run_history import list_runs

        run_records = {
            str(record.get("run_id") or ""): record
            for record in list_runs(workspace_id=scoped_id)
            if isinstance(record, dict) and str(record.get("run_id") or "").strip()
        }
    except Exception:
        run_records = {}

    for conversation in conversations[: max(1, min(int(limit), 20))]:
        if not isinstance(conversation, dict):
            continue
        if str(conversation.get("workspace_id") or "").strip() != scoped_id:
            continue
        run_id = str(conversation.get("run_id") or "").strip()
        if not run_id or run_id == current_run_id:
            continue
        record = run_records.get(run_id) or {}
        handoff = str(record.get("handoff_summary") or "").strip()
        title = _clean(conversation.get("title") or "Project conversation", 160)
        if handoff:
            sections.append(f"### Handoff: {title}\n{handoff[:1600]}")
            source_list.append(f"handoff:{run_id}")
            continue
        preview = _clean(conversation.get("preview"), 360)
        if preview:
            sections.append(f"### Recent project conversation: {title}\n{preview}")
            source_list.append(f"memory:{run_id}")

    if not sections:
        return ProjectMemoryProjection(workspace_id=scoped_id, content="", sources=())
    body = (
        "# Project memory (current workspace only)\n"
        "Use only as sourced project context. Newer current-run task state wins on conflict.\n\n"
        + "\n\n".join(sections)
    )[:_MAX_PROJECT_MEMORY_CHARS]
    return ProjectMemoryProjection(
        workspace_id=scoped_id,
        content=body,
        sources=tuple(source_list),
    )


def project_memory_prompt_block(
    workspace_id: str,
    *,
    current_run_id: str = "",
    workspace_path: str | None = None,
) -> str:
    return build_project_memory_projection(
        workspace_id,
        current_run_id=current_run_id,
        workspace_path=workspace_path,
    ).content
