"""Selected authoring inputs shared by the manual editor and native authoring.

These readers do not run Skill commands or grant invocation permissions.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class ExpertSkillReferenceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    key: str = Field(min_length=1, max_length=1000)
    path: str = Field(min_length=1, max_length=4096)


class ExpertNoteSelection(BaseModel):
    """Fixed editor input. The path is provenance, not permission to reread it."""
    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["note_selection"]
    id: str = Field(min_length=1, max_length=256)
    name: str = Field(min_length=1, max_length=1000)
    path: str = Field(min_length=1, max_length=4096)
    content: str = Field(min_length=1, max_length=12_000)
    start: int = Field(alias="from", ge=0)
    end: int = Field(alias="to", gt=0)
    captured_at: str = Field(min_length=1, max_length=64)

    @model_validator(mode="after")
    def validate_selection(self) -> ExpertNoteSelection:
        if self.end <= self.start or not self.content.strip():
            raise ValueError("请选择非空的笔记段落，保留原选区范围。")
        return self


def read_fixed_authoring_materials(
    selections: list[ExpertNoteSelection], records: list[dict[str, Any]],
) -> dict[str, Any]:
    """Normalize captured inputs only; never follow a note path or source link."""
    from src.attachment_context import with_task_note_materials
    from src.task_notes import normalize_task_note_materials

    notes: dict[str, dict[str, Any]] = {}
    for selection in selections:
        note = selection.model_dump(by_alias=True)
        if selection.id in notes and notes[selection.id] != note:
            raise ValueError("同一笔记选文标识有不同内容，请重新选取。")
        notes[selection.id] = note
    note_sources = [{"kind": "note_selection", "key": note["id"], "status": "read",
                     "characters": len(json.dumps(note, ensure_ascii=False))} for note in notes.values()]
    normalized = normalize_task_note_materials(records)
    record_sources: list[dict[str, Any]] = []
    context = with_task_note_materials("", normalized, sources=record_sources)
    characters = len(context) + sum(source["characters"] for source in note_sources)
    if characters > 48_000:
        raise ValueError("固定选材及其来源超过 48,000 字符，请减少所选内容；未截断或调用模型。")
    return {"notes": list(notes.values()), "note_sources": note_sources, "records": normalized,
            "record_sources": record_sources, "record_context": context, "characters": characters}


class AuthoringMethodSelection(BaseModel):
    """Explicit preparation input, separate from executable Skill bindings."""

    model_config = ConfigDict(extra="forbid", strict=True)

    skill_keys: list[Annotated[str, Field(min_length=1, max_length=1000)]] = Field(
        default_factory=list, max_length=12,
    )
    skill_references: list[ExpertSkillReferenceRequest] = Field(
        default_factory=list, max_length=8,
    )
    note_selections: list[ExpertNoteSelection] = Field(default_factory=list, max_length=8)
    task_note_materials: list[dict[str, Any]] = Field(default_factory=list)

    @model_validator(mode="after")
    def check_selection(self) -> AuthoringMethodSelection:
        if any(key != key.strip() for key in self.skill_keys):
            raise ValueError("制作材料必须使用准确的 Skill key。")
        if any(item.key not in self.skill_keys for item in self.skill_references):
            raise ValueError("参考文件只能属于本次选择的方法。")
        return self


def read_selected_authoring_methods(selection: AuthoringMethodSelection) -> dict[str, Any]:
    """Use the same readers as manual creation; acceptance owns this snapshot."""
    from src.skills_storage import load_registry
    from src.task_notes import TaskNoteError

    try:
        fixed = read_fixed_authoring_materials(selection.note_selections, selection.task_note_materials)
    except TaskNoteError as exc:
        raise ValueError(exc.detail["message"]) from exc

    catalog = {item["key"]: item for item in load_registry().get("skills", [])}
    keys = list(dict.fromkeys(selection.skill_keys))
    missing = [key for key in keys if key not in catalog]
    if missing:
        raise ValueError(f"所选制作方法已不可用：{'、'.join(missing)}。请重新选择；未运行制作。")
    methods = [
        {"key": key, "name": catalog[key].get("label") or key,
         "description": str(catalog[key].get("desc") or "")[:1200]}
        for key in keys
    ]
    references, seen = [], set()
    remaining = 48_000 - fixed["characters"]
    for item in selection.skill_references:
        reference = read_expert_skill_reference(item, remaining)
        identity = (reference["key"], reference["path"])
        if identity in seen:
            continue
        seen.add(identity)
        references.append(reference)
        remaining -= reference["characters"]
    materials = read_expert_authoring_materials(keys, methods, remaining)
    failures = [item for item in materials if item["status"] in {"unavailable", "not_read"}]
    if failures:
        reasons = "；".join(f'{item["key"]}：{item["reason"]}' for item in failures)
        raise ValueError(f"制作材料未完整准备：{reasons}")
    return {"methods": methods, "materials": [*materials, *fixed["note_sources"],
            *[{**source, "status": "read"} for source in fixed["record_sources"]]],
            "skill_references": references, "note_selections": fixed["notes"],
            "task_note_materials": fixed["records"]}


def read_expert_skill_reference(
    reference: ExpertSkillReferenceRequest, max_chars: int = 12_000,
) -> dict[str, Any]:
    from src.agent_skills import resolve_skill_file
    from src.builtin_tools import _read_skill_reference
    from src.skills_storage import load_registry

    if reference.key not in {item["key"] for item in load_registry().get("skills", [])}:
        raise ValueError("参考文件必须使用准确注册的 Skill key。")
    _, skill_file = resolve_skill_file(reference.key)
    if skill_file is None:
        raise ValueError("所选 Skill 已不可用，请核对方法来源。")
    if max_chars <= 0:
        raise ValueError("所选参考已超过本次 48,000 字符共享额度，请减少材料。")
    path = reference.path.strip()
    if Path(path).is_absolute():
        try:
            # Native pickers may return either the registered symlink mount or
            # its real directory. Preserve the relative name for ignore checks.
            root = skill_file.parent if Path(path).is_relative_to(skill_file.parent) else skill_file.parent.resolve()
            path = Path(path).relative_to(root).as_posix()
        except ValueError as exc:
            raise ValueError("参考文件不在所选 Skill 目录内，请选择该方法的参考。") from exc
    metadata: dict[str, Any] = {}
    content = _read_skill_reference(
        reference.key, {"path": path}, max_chars=min(12_000, max_chars), read_metadata=metadata,
    )
    if content.startswith("Error executing tool:"):
        raise ValueError(content.removeprefix("Error executing tool:").strip())
    if metadata["empty"]:
        raise ValueError("所选参考正文为空，请移除或更换文件。")
    return {"key": reference.key, "path": metadata["relativePath"], "source": metadata["path"],
            "content": content, "characters": metadata["charactersRead"], "truncated": metadata["truncated"]}


def read_expert_authoring_materials(
    keys: list[str], methods: list[dict[str, Any]], max_total_chars: int = 48_000,
) -> list[dict[str, Any]]:
    """Bound selected bodies through the original pure reader, never render commands."""
    from src.agent_skills import load_skill_body

    by_key = {method["key"]: method for method in methods}
    remaining = max_total_chars
    materials: list[dict[str, Any]] = []
    for key in keys:
        material: dict[str, Any] = {"key": key, "characters": 0}
        materials.append(material)
        if key not in by_key:
            material.update(status="unavailable", reason="准确 key 未注册")
            continue
        if not remaining:
            material.update(status="not_read", reason="已达到本次正文读取总量上限")
            continue
        metadata: dict[str, Any] = {}
        try:
            body = load_skill_body(
                key, max_chars=min(12_000, remaining), read_metadata=metadata,
            )
        except (OSError, UnicodeError, ValueError) as exc:
            material.update(status="unavailable", reason=f"正文读取失败：{exc}")
            continue
        remaining -= metadata.get("charactersRead", 0)
        if not body:
            material.update(status="unavailable", reason="SKILL.md 不存在或读取范围内正文为空")
            continue
        by_key[key]["body"] = body
        material.update(
            status="truncated" if metadata["truncated"] else "read",
            path=metadata["path"], characters=metadata["bodyCharacters"],
        )
        if metadata["truncated"]:
            material["reason"] = "仅纳入长度上限内的正文，后续内容未读取"
    return materials
