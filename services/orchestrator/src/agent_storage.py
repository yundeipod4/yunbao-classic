"""Agent configuration persistence (M4-02)."""

from __future__ import annotations

import json
import os
import re
import tempfile
from copy import deepcopy
from pathlib import Path
from threading import RLock
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StringConstraints

from src.agent_type import migrate_agent_record, validate_agent_type
from src.builtin_experts import builtin_experts

AGENTS_ENV = "CLUTCH_AGENTS_DIR"
BUILTIN_AGENT_ID = "clutch-agent"
_write_lock = RLock()


class AgentConflictError(ValueError):
    """The original record read by this editor is no longer current."""
LEGACY_BUILTIN_MARKDOWN = (
    "# Clutch Agent\n\n"
    "You are Clutch Agent, the default system agent for single-agent sessions.\n\n"
    "## Protocol\n"
    "- Understand the user's goal in the active workspace.\n"
    "- Propose clear, incremental steps before making changes.\n"
    "- Ask for approval when execution is risky or ambiguous."
)


class _SkillUsage(BaseModel):
    required: bool
    when: str
    avoid: str = ""


class _ExpertSource(BaseModel):
    packageId: str
    rolePath: str | None = None
    version: str | None = None
    license: str | None = None
    adaptationNotes: list[str] = []


ExamplePrompts = Annotated[
    list[Annotated[str, StringConstraints(min_length=1, max_length=500, pattern=r"\S")]],
    Field(max_length=3),
]


class _ProfileFields(BaseModel):
    profileKind: Literal["expert", "execution"] = "execution"
    skillUsage: dict[str, _SkillUsage] = {}
    tags: list[str] = []
    examplePrompts: ExamplePrompts = Field(default_factory=list)
    expertSource: _ExpertSource | None = None
    pragmaResourceId: str | None = None


def _validate_profile_fields(agent: dict[str, Any]) -> None:
    """Validate new input without rewriting legacy profiles or requiring live Skills."""
    profile = _ProfileFields.model_validate(agent, strict=True)
    if profile.pragmaResourceId is not None and (
        profile.profileKind != "expert"
        or re.fullmatch(r"[0-9abcdefghjkmnpqrstvwxyz]{16}", profile.pragmaResourceId) is None
    ):
        raise ValueError("pragmaResourceId requires an expert and an original Pragma resource ID.")
    if profile.profileKind == "expert":
        for field in ("id", "name", "markdownDoc"):
            if not isinstance(agent.get(field), str) or not agent[field].strip():
                raise ValueError(f"Expert {field} is required.")
        from src.agent_type import is_clutch_agent

        if not is_clutch_agent(agent):
            raise ValueError("Expert profiles cannot configure a CLI engine.")
        for field in ("modelId", "model_id", "ollamaModel", "mcpServerIds", "mcpTools"):
            if agent.get(field):
                raise ValueError(f"Expert profiles cannot configure {field}.")
    if profile.profileKind == "expert" or "skillUsage" in agent:
        skills = agent.get("skills", [])
        if not isinstance(skills, list) or any(
            not isinstance(key, str) or not key or key != key.strip() for key in skills
        ):
            raise ValueError("Expert skills must be a list of exact registry keys.")
        if set(profile.skillUsage) - set(skills):
            raise ValueError("skillUsage keys must belong to the same Agent skills list.")


def resolve_expert_snapshot(
    expert_id: str | None, *, execution_agent: dict[str, Any],
) -> dict[str, Any]:
    """Capture a role at acceptance; callers with no expert field keep legacy behavior.

    Explicit None selects the effective built-in role, not a new execution agent.
    This subset travels in the existing request carrier; it is not another store.
    """
    from src.agent_skills import resolve_expert_skill_dependencies
    from src.agent_type import is_clutch_agent

    if expert_id is not None and (
        not isinstance(expert_id, str) or not expert_id.strip()
        or expert_id != expert_id.strip()
    ):
        raise ValueError("expert_id must be an exact expert ID or null.")
    if not is_clutch_agent(execution_agent) or execution_agent.get("profileKind") == "expert":
        raise ValueError("Experts require a native execution configuration.")
    role = get_agent_by_id(BUILTIN_AGENT_ID if expert_id is None else expert_id)
    if role is None:
        raise ValueError(f"Expert not found: {expert_id}")
    if expert_id is not None and role.get("profileKind") != "expert":
        raise ValueError(f"Agent is not an expert profile: {expert_id}")
    _validate_profile_fields(role)
    resolve_expert_skill_dependencies(role)
    fields = ("id", "name", "description", "markdownDoc", "skills", "skillUsage", "deliverables",
              "lastModified", "profileKind", "pragmaResourceId")
    return deepcopy({key: role[key] for key in fields if key in role})


def get_builtin_agent() -> dict[str, Any]:
    return {
        "id": BUILTIN_AGENT_ID,
        "name": "云宝助手",
        "description": "云宝工作台内置通用智能体，使用当前选择的模型和云宝工具，在受监督的工作空间中执行任务。",
        "markdownDoc": (
            "# 云宝助手\n\n"
            "You are 云宝助手 (Yunbao Assistant), the default system agent for single-agent sessions.\n\n"
            "## Protocol\n"
            "- Understand the user's goal in the active workspace.\n"
            "- Propose clear, incremental steps before making changes.\n"
            "- Ask for approval when execution is risky or ambiguous.\n"
        ),
        "lastModified": "Built-in",
        "avatar": "",
        "deliverables": [],
        "mcpTools": [],
        "mcpServerIds": [],
        "agentType": "clutch",
        "skills": [],
        "builtin": True,
    }


def agents_dir() -> Path:
    override = os.environ.get(AGENTS_ENV)
    if override:
        return Path(override)
    from src.storage_helper import get_storage_dir
    return get_storage_dir() / "agents"


def _ensure_dir() -> Path:
    path = agents_dir()
    path.mkdir(parents=True, exist_ok=True)
    return path


def _agents_file() -> Path:
    return _ensure_dir() / "agents.json"


def _read_file_agents() -> list[dict[str, Any]]:
    path = _agents_file()
    if not path.is_file():
        return []
    return json.loads(path.read_text(encoding="utf-8"))


def _effective_builtin(override: dict[str, Any] | None = None) -> dict[str, Any]:
    base = get_builtin_agent()
    agent = base
    if override and override.get("id") == BUILTIN_AGENT_ID:
        agent = {**agent, **override, "id": BUILTIN_AGENT_ID, "builtin": True}
    agent["name"] = base["name"]
    agent["description"] = base["description"]
    if str(agent.get("markdownDoc") or "").strip() == LEGACY_BUILTIN_MARKDOWN:
        agent["markdownDoc"] = base["markdownDoc"]
    agent["agentType"] = "clutch"
    agent.pop("aiEngine", None)
    agent.pop("modelId", None)
    agent.pop("model_id", None)
    return migrate_agent_record(agent)


def get_agent_by_id(agent_id: str) -> dict[str, Any] | None:
    for agent in list_agents():
        if agent.get("id") == agent_id:
            return agent
    return None


def _effective_agents(file_agents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    packaged = builtin_experts()
    reserved = {agent["id"] for agent in packaged}
    for role in packaged:
        saved = next((agent for agent in file_agents if agent.get("id") == role["id"]), None)
        if saved:
            if not saved.get("builtin"):
                raise AgentConflictError(f"内置专家 ID 与已有记录冲突：{role['id']}；原数据未修改。")
            if saved.get("pragmaResourceId"):
                role["pragmaResourceId"] = saved["pragmaResourceId"]
                _validate_profile_fields(role)
    builtin_override = next(
        (agent for agent in file_agents if agent.get("id") == BUILTIN_AGENT_ID),
        None,
    )
    user_agents = [
        migrate_agent_record(agent)
        for agent in file_agents
        if agent.get("id") != BUILTIN_AGENT_ID and agent.get("id") not in reserved
    ]
    return [_effective_builtin(builtin_override), *user_agents, *packaged]


def list_agents() -> list[dict[str, Any]]:
    return _effective_agents(_read_file_agents())


def _normalize_for_save(
    agents: list[dict[str, Any]], current: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    packaged_ids = {agent["id"] for agent in builtin_experts()}
    seen: set[str] = set()
    sources: dict[tuple[str, str], str] = {
        (role["expertSource"]["packageId"], role["expertSource"]["rolePath"]): role["id"]
        for role in builtin_experts()
    }
    native_ids: set[str] = set()
    builtin_override = next(
        (agent for agent in agents if agent.get("id") == BUILTIN_AGENT_ID),
        None,
    )
    user_agents: list[dict[str, Any]] = []
    for agent in agents:
        agent_id = agent.get("id")
        if (
            not isinstance(agent_id, str) or not agent_id.strip()
            or agent_id != agent_id.strip()
        ):
            raise ValueError("Agent id must be a non-empty exact ID.")
        if agent_id in seen:
            raise ValueError(f"Duplicate Agent id: {agent_id}")
        seen.add(agent_id)
        if not isinstance(agent.get("name"), str) or not agent["name"].strip():
            raise ValueError("Agent name is required.")
        if agent_id in packaged_ids:
            original = next(item for item in current if item["id"] == agent_id)
            if agent != original:
                raise ValueError("内置专家原稿只读；请另存副本后修改。")
            # Packaged definitions are projected, not installed into user data.
            continue
        if agent.get("builtin") and agent_id != BUILTIN_AGENT_ID:
            raise ValueError("Only the built-in assistant may declare builtin.")
        _validate_profile_fields(agent)
        native_id = agent.get("pragmaResourceId")
        if native_id:
            if native_id in native_ids:
                raise AgentConflictError("原生角色引用已属于另一位专家；复制卡片不能沿用该身份。")
            native_ids.add(native_id)
        source = agent.get("expertSource") or {}
        if agent.get("profileKind") == "expert" and source.get("rolePath"):
            identity = (source["packageId"], source["rolePath"])
            if identity in sources:
                raise AgentConflictError(f"来源角色已存在：{sources[identity]}；请明确编辑原卡片，不重复保存。")
            sources[identity] = agent_id
        if agent.get("profileKind") == "expert" and (
            agent.get("id") == BUILTIN_AGENT_ID or agent.get("builtin")
        ):
            raise ValueError("Expert profiles cannot replace the built-in assistant.")
        if agent.get("id") == BUILTIN_AGENT_ID or agent.get("builtin"):
            continue
        declared_type = str(agent.get("agentType") or agent.get("aiEngine") or "").strip()
        if declared_type:
            validate_agent_type(declared_type)
        user_agents.append(migrate_agent_record(agent))
    stored: list[dict[str, Any]] = []
    if builtin_override:
        stored.append(_effective_builtin(builtin_override))
    stored.extend(user_agents)
    return stored


def _write_agents(agents: list[dict[str, Any]]) -> None:
    """Replace within the same directory, leaving the old JSON intact on failure."""
    path = _agents_file()
    content = json.dumps(agents, indent=2, ensure_ascii=False)
    handle = tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=path.parent, prefix=".agents-", delete=False,
    )
    temporary = Path(handle.name)
    try:
        with handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def save_agents(
    agents: list[dict[str, Any]], *, require_previous: bool = False,
    previous_agents: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Whole-library import; HTTP replacements must compare their original GET."""
    with _write_lock:
        current_file = _read_file_agents()
        current = _effective_agents(current_file)
        stored = _normalize_for_save(agents, current)
        packaged_ids = {agent["id"] for agent in builtin_experts()}
        # An older whole-library consumer must not erase a native team binding.
        stored.extend(item for item in current_file if item["id"] in packaged_ids)
        desired = _effective_agents(stored)
        for agent in desired:
            _check_native_identity(agent, current)
        if (
            require_previous and current_file and desired != current
            and previous_agents != current
        ):
            raise AgentConflictError("专家／Agent 列表已变化；请重新读取后再提交整表，原数据未修改。")
        _write_agents(stored)
        return desired


def save_agent(
    agent: dict[str, Any], previous: dict[str, Any] | None,
) -> dict[str, Any]:
    """Update one ID using the canonical read-time record, not a timestamp lock."""
    with _write_lock:
        if agent.get("id") in {item["id"] for item in builtin_experts()}:
            raise ValueError("内置专家原稿只读；请另存副本后修改。")
        stored = _read_file_agents()
        effective = _effective_agents(stored)
        normalized = _normalize_for_save([agent], effective)[0]
        current = next(
            (item for item in effective
             if item["id"] == normalized["id"]), None,
        )
        if previous != current:
            raise AgentConflictError("此专家／Agent 已被修改或删除；请查看最新配置后合并，编辑稿已保留。")
        _check_native_identity(normalized, effective)
        origin = normalized.get("expertSource") or {}
        if normalized.get("profileKind") == "expert" and origin.get("rolePath"):
            duplicate = next((item for item in effective
                              if item["id"] != normalized["id"]
                              and item.get("profileKind") == "expert"
                              and (item.get("expertSource") or {}).get("packageId") == origin["packageId"]
                              and (item.get("expertSource") or {}).get("rolePath") == origin["rolePath"]), None)
            if duplicate:
                raise AgentConflictError(f"来源角色已存在：{duplicate['id']}；请明确编辑原卡片，不重复保存。")
        updated = [
            normalized if item["id"] == normalized["id"] else item
            for item in stored
        ]
        if not any(item["id"] == normalized["id"] for item in stored):
            updated.append(normalized)
        _write_agents(updated)
        return normalized


def _check_native_identity(agent: dict[str, Any], current: list[dict[str, Any]]) -> None:
    for other in current:
        native_id = other.get("pragmaResourceId")
        if not native_id:
            continue
        if other["id"] == agent["id"] and native_id != agent.get("pragmaResourceId"):
            raise AgentConflictError("已被团队引用的专家身份不能删除或替换；请保留原生引用。")
        if other["id"] != agent["id"] and native_id == agent.get("pragmaResourceId"):
            raise AgentConflictError("原生角色引用已属于另一位专家；复制卡片不能沿用该身份。")


def bind_pragma_resource_id(agent_id: str, proposed_id: str) -> dict[str, Any]:
    """Explicit team save only. SDK allocates the ID; the existing Agent owns it.

    Re-read under the same writer lock so simultaneous team saves reuse the
    first binding without replacing a concurrently edited role body.
    """
    with _write_lock:
        current = get_agent_by_id(agent_id)
        if current is None or current.get("profileKind") != "expert":
            raise AgentConflictError("团队引用的专家已删除或不再是专家；未创建替代角色。")
        if current.get("pragmaResourceId"):
            return current
        if current.get("builtin"):
            updated = {**current, "pragmaResourceId": proposed_id}
            _validate_profile_fields(updated)
            _check_native_identity(updated, list_agents())
            stored = [item for item in _read_file_agents() if item["id"] != agent_id]
            stored.append({"id": agent_id, "builtin": True, "pragmaResourceId": proposed_id})
            _write_agents(stored)
            return updated
        return save_agent({**current, "pragmaResourceId": proposed_id}, current)


def delete_agent(agent_id: str, previous: dict[str, Any]) -> None:
    with _write_lock:
        if agent_id in {item["id"] for item in builtin_experts()}:
            raise ValueError("内置专家原稿只读；请另存副本后修改。")
        if agent_id == BUILTIN_AGENT_ID:
            raise ValueError("The built-in assistant cannot be deleted.")
        stored = _read_file_agents()
        current = next(
            (item for item in _effective_agents(stored) if item["id"] == agent_id),
            None,
        )
        if previous != current:
            raise AgentConflictError("此专家／Agent 已变化；请重新读取后再删除，原数据未修改。")
        _write_agents([item for item in stored if item["id"] != agent_id])
