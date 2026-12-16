"""Edit the selected Expert at its original Project revision through Pragma's change-set."""
import asyncio
from typing import Annotated, Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, TypeAdapter, ValidationError, with_config
from typing_extensions import TypedDict

from src.agent_storage import ExamplePrompts, _SkillUsage
from src.pragma_projects import SavedExpertTarget, _project, read_workmethod_project, team_library
from src.pragma_source import PragmaSourceError
from src.skills_storage import load_registry


@with_config(ConfigDict(extra="forbid"))
class ExpertEdits(TypedDict, total=False):
    name: str
    description: str
    tags: list[str]
    avatar: str
    examplePrompts: ExamplePrompts
    scope: str
    instructions: str
    deliverables: list[str]
    runtimeRef: str
    methods: dict[str, _SkillUsage]


class SaveProjectExpert(SavedExpertTarget):
    publication_id: UUID
    changes: Annotated[ExpertEdits, Field(min_length=1)]


class CreateProjectExpert(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0)
    publication_id: UUID
    changes: ExpertEdits
    tools: list[str] = Field(default_factory=list)

    @field_validator("changes")
    @classmethod
    def require_creation_fields(cls, changes: ExpertEdits) -> ExpertEdits:
        for key in ("name", "description", "scope", "instructions", "runtimeRef"):
            if not changes.get(key, "").strip():
                raise ValueError(f"Missing required expert field: {key}")
        return changes


async def new_project_expert(router, body: CreateProjectExpert | None = None) -> dict[str, Any]:
    from src.pragma_authoring import read_authoring_bindings
    from src.pragma_task_host import TASK_TOOL_NAMES, _expert_provider

    bindings = await asyncio.to_thread(read_authoring_bindings, router, describe_model=_expert_provider,
                                      tool_names=TASK_TOOL_NAMES)
    if body is None:
        return await _project("expert-create-options", bindings=bindings)
    saved = await _project("expert-create", bindings=bindings, changes=body.model_dump()["changes"],
                           tools=body.tools, publicationId=str(body.publication_id), revision=body.revision)
    return await team_library(saved)


async def _edit_source(target: SavedExpertTarget) -> tuple[dict, dict, dict]:
    snapshot = await read_workmethod_project(target.revision)
    resources = snapshot["resources"]
    resource = next((item for item in resources if item["kind"] == "Expert"
                     and "expert:" + item["metadata"]["id"] == target.ref), None)
    if snapshot["revision"] != target.revision or resource is None:
        raise PragmaSourceError(409, "EXPERT_SOURCE_MISSING", "所选修订中的专家已不可用，请从集合重新打开。")
    profiles, skills = {}, {}
    for item in resources:
        spec, meta = item["spec"], item["metadata"]
        config = spec.get("config", {})
        if item["kind"] == "RuntimeProfile" and spec.get("adapter") == "pragma.runtime.profile@v1" and (
                config.get("runtimeId") == "cloud-pi-agent" and config.get("providerId") and config.get("model")):
            profiles["runtime-profile:" + meta["id"]] = {
                "name": meta["name"], "model": config["model"], "connection": config["providerId"],
                "thinking": config.get("thinkingLevel"),
            }
        if (item["kind"] == "Capability" and spec.get("adapter") == "pragma.capability.host@v1"
                and spec.get("binding") == "binding:yunbao.skill." + meta["id"] and config.get("key")):
            skills["capability:" + meta["id"]] = {"key": config["key"], "name": meta["name"],
                                                  "description": meta.get("description", "")}
    return resource, profiles, skills


async def expert_options(target: SavedExpertTarget) -> dict[str, Any]:
    resource, profiles, skills = await _edit_source(target)
    registered = {item["key"]: item for item in load_registry()["skills"]}
    for skill in skills.values():
        current = registered.get(skill["key"])
        if current:
            skill["name"] = current.get("label") or skill["name"]
            skill["description"] = current.get("desc") or skill["description"]
    spec = resource["spec"]
    portable = spec.get("yunbaoRole", {})
    try:
        usage = TypeAdapter(dict[str, _SkillUsage]).validate_python(
            portable.get("skillUsage", {}) if isinstance(portable, dict) else {}, strict=True)
        deliverables = TypeAdapter(list[str]).validate_python(
            portable.get("deliverables", []) if isinstance(portable, dict) else [], strict=True)
    except ValidationError as error:
        raise PragmaSourceError(422, "EXPERT_ROLE_INVALID", "原专家的方法条件或交付清单格式无效，请先通过对话修改修复。") from error
    methods = {}
    for binding in spec["capabilities"]:
        ref = binding["ref"]
        if binding["kind"] == "skill" and ref in skills:
            rule = usage.get(skills[ref]["key"])
            methods[ref] = rule.model_dump(exclude_unset=True) if rule else {"required": True, "when": ""}
    return {"profiles": profiles, "skills": skills, "methods": methods, "deliverables": deliverables}


async def save_project_expert(body: SaveProjectExpert) -> dict[str, Any]:
    resource, profiles, skills = await _edit_source(body)
    metadata, spec = resource["metadata"], resource["spec"]
    changes = body.changes
    metadata.update({key: changes[key] for key in ("name", "description", "tags") if key in changes})
    spec.update({key: changes[key] for key in ("scope", "instructions") if key in changes})
    portable_edits = {key: changes[key] for key in ("avatar", "examplePrompts", "deliverables") if key in changes}
    changed_refs = []
    if "runtimeRef" in changes:
        ref = changes["runtimeRef"]
        if ref not in profiles:
            raise PragmaSourceError(422, "EXPERT_PROFILE_INVALID", "请从本项目选择已配置的模型。")
        spec["runtime"] = {**spec.get("runtime", {}), "ref": ref}
        changed_refs.append(ref)
    if "methods" in changes:
        methods = changes["methods"]
        if methods.keys() - skills.keys():
            raise PragmaSourceError(422, "EXPERT_METHOD_INVALID", "所选方法不在本次读取的项目配置中。")
        portable = spec.get("yunbaoRole", {})
        if not isinstance(portable, dict) or not isinstance(portable.get("skillUsage", {}), dict):
            raise PragmaSourceError(422, "EXPERT_ROLE_INVALID", "所选专家的方法配置格式无效。")
        old_usage = portable.get("skillUsage", {})
        by_key = {}
        for ref, rule in methods.items():
            key = skills[ref]["key"]
            original = old_usage.get(key, {})
            if not isinstance(original, dict):
                raise PragmaSourceError(422, "EXPERT_ROLE_INVALID", "原技能的使用条件格式无效。")
            by_key[key] = {**original, **rule.model_dump(exclude_unset=True)}
        if len(by_key) != len(methods):
            raise PragmaSourceError(422, "EXPERT_METHOD_DUPLICATE", "同一技能只能选择一个绑定。")
        retained, previous = [], set()
        for binding in spec["capabilities"]:
            ref = binding["ref"]
            if binding["kind"] != "skill" or ref not in skills:
                retained.append(binding)
                continue
            previous.add(ref)
            if ref in methods:
                retained.append(binding)
        spec["capabilities"] = retained + [{"ref": ref, "kind": "skill"} for ref in methods if ref not in previous]
        changed_refs.extend(previous | methods.keys())
        previous_keys = {skills[ref]["key"] for ref in previous}
        portable_edits["skillUsage"] = {**{key: rule for key, rule in old_usage.items() if key not in previous_keys},
                                       **by_key}
    if portable_edits:
        if not isinstance(spec.setdefault("yunbaoRole", {}), dict):
            raise PragmaSourceError(422, "EXPERT_ROLE_INVALID", "所选专家的角色扩展格式无效。")
        spec["yunbaoRole"].update(portable_edits)
    try:
        saved = await _project("expert-publish", resource=resource, ref=body.ref, revision=body.revision,
                               publicationId=str(body.publication_id), changedBindings=sorted(changed_refs))
    except PragmaSourceError as error:
        if error.status == 409:
            raise PragmaSourceError(409, error.code, "专家配置已变化。请保留你的修改，从集合打开最新修订再保存。") from error
        raise
    return await team_library(saved)
