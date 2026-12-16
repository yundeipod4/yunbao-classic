"""Native portable definitions; no task execution, credential reads or new catalog."""
from __future__ import annotations

import asyncio
import base64
import binascii
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from src.agent_skills import compose_expert_skill_usage
from src.agent_storage import _validate_profile_fields, get_agent_by_id, list_agents
from src.llm.router import LLMProviderRouter
from src.pragma_projects import SavedTeamTarget, _project
from src.pragma_source import PragmaSourceError

MAX_BUNDLE_BYTES = 32 * 1024 * 1024


class SavedBundleTarget(SavedTeamTarget):
    ref: str = Field(pattern=r"^(expert|team|flow):[0-9abcdefghjkmnpqrstvwxyz]{16}$")


class BundleExport(SavedBundleTarget):
    skill_keys: list[str] = Field(default_factory=list, max_length=1000)


class BundleImportReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    content_base64: str = Field(max_length=((MAX_BUNDLE_BYTES + 2) // 3) * 4)
    base_revision: int = Field(ge=0)


class BundleConflictResolution(BaseModel):
    model_config = ConfigDict(extra="forbid")
    resourceRef: str = Field(min_length=1, max_length=200)
    action: Literal["update", "copy", "keep_local"]
    localRefs: list[str] = Field(min_length=1)


class BundleImport(BundleImportReview):
    publication_id: UUID
    conflicts: list[BundleConflictResolution]
    environment: list[dict[str, Any]] = Field(default_factory=list)


async def import_workmethod_bundle(body: BundleImportReview, *, router: LLMProviderRouter | None = None) -> dict[str, Any]:
    try:
        contents = base64.b64decode(body.content_base64, validate=True)
    except (binascii.Error, ValueError) as error:
        raise PragmaSourceError(422, "BUNDLE_ENCODING_INVALID", "依赖包传输编码无效。") from error
    if len(contents) > MAX_BUNDLE_BYTES:
        raise PragmaSourceError(413, "BUNDLE_TOO_LARGE", "依赖包超过当前 32 MiB 传输上限。")
    request = {"bytes": body.content_base64, "baseRevision": body.base_revision}
    if isinstance(body, BundleImport):
        request.update(publicationId=str(body.publication_id), environment=body.environment,
                       conflicts=[item.model_dump() for item in body.conflicts])
        # An accepted request belongs to its original publication, not today's
        # model/Agent/Skill catalog. No installation occurs on receipt replay.
        receipt = await _project("bundle-import-receipt", **request, externalRefs=[])
        if receipt["committed"] is not None:
            return receipt["committed"]
    agents = await asyncio.to_thread(list_agents)
    roles = [{key: role[key] for key in ("pragmaResourceId", "name")} for role in agents
             if role.get("profileKind") == "expert" and role.get("pragmaResourceId")]
    # The task Host supplies the same model interpreter and tools used at
    # execution. This reads metadata only, never credentials or Skill bodies.
    bindings = None
    if router is not None:
        from src.pragma_authoring import read_authoring_bindings
        from src.pragma_task_host import TASK_TOOL_NAMES, _provider

        bindings = await asyncio.to_thread(read_authoring_bindings, router,
            describe_model=_provider, tool_names=TASK_TOOL_NAMES)
    request.update(externalRoles=roles, bindings=bindings)
    if isinstance(body, BundleImport) and any(item.get("kind") == "skill-payload" for item in body.environment):
        from src.pragma_bundle_skills import install_validated_bundle_skills

        checked = await _project("bundle-import-preflight", **request)
        if checked["committed"] is not None:
            return checked["committed"]
        kept = {item.resourceRef for item in body.conflicts if item.action == "keep_local"}
        source = checked["skillSource"]
        # Validate recognized method rules before the first install write. The
        # shared composer also supplies the exact generated suffix, never regex
        # replacements across author-written instructions.
        source_caps = {"capability:" + item["metadata"]["id"]: item for item in checked["resources"] if item["kind"] == "Capability"}
        _bundle_instruction_suffixes(checked["resources"], [{"ownerRef": item["ownerRef"],
            "key": source_caps[item["ownerRef"]]["spec"]["config"]["key"]} for item in source["skills"]], kept)
        installed = await asyncio.to_thread(install_validated_bundle_skills, source)
        request["installedSkills"] = installed["bindings"]
        request["instructionSuffixes"] = _bundle_instruction_suffixes(checked["resources"], installed["bindings"], kept)
        request["bindings"] = await asyncio.to_thread(read_authoring_bindings, router,
            describe_model=_provider, tool_names=TASK_TOOL_NAMES)
        try:
            return await _project("bundle-import", **request)
        except PragmaSourceError as error:
            # Installation is a separate, visible original capability pack. An
            # uncertain publication may reference it: never auto-uninstall here.
            raise PragmaSourceError(error.status, error.code,
                f"{error} 已安装的方法包 {installed['packId']} 保留在能力库，可核对原请求后重试；未自动卸载。") from error
    return await _project("bundle-import" if isinstance(body, BundleImport) else "bundle-import-review", **request)


def _bundle_instruction_suffixes(resources: list[dict[str, Any]], installed: list[dict[str, Any]],
                                kept: set[str]) -> list[dict[str, str]]:
    caps = {"capability:" + item["metadata"]["id"]: item for item in resources if item["kind"] == "Capability"}
    mapped = {item["ownerRef"]: item["key"] for item in installed}
    result = []
    for resource in resources:
        ref = "expert:" + resource["metadata"]["id"]
        if resource["kind"] != "Expert" or ref in kept:
            continue
        methods = [item["ref"] for item in resource["spec"]["capabilities"] if item["kind"] == "skill"]
        if not any(ref in mapped for ref in methods):
            continue
        keys = list(dict.fromkeys(caps[ref]["spec"]["config"]["key"] for ref in methods))
        portable = resource["spec"].get("yunbaoRole")
        defaults = {key: {"required": True, "when": ""} for key in keys}
        usage = portable.get("skillUsage", defaults) if isinstance(portable, dict) else defaults
        role = {"skills": keys, "skillUsage": usage}
        try:
            _validate_profile_fields(role)
        except ValueError as error:
            raise PragmaSourceError(422, "BUNDLE_METHOD_RULES_INVALID", str(error)) from error
        next_keys, next_usage = [], {}
        for method in methods:
            old = caps[method]["spec"]["config"]["key"]
            new = mapped.get(method, old)
            if new not in next_keys:
                next_keys.append(new)
            if old in usage:
                next_usage[new] = usage[old]
        result.append({"expertRef": ref, "before": compose_expert_skill_usage(role, portable=True),
                       "after": compose_expert_skill_usage({"skills": next_keys, "skillUsage": next_usage}, portable=True)})
    return result


async def export_workmethod_bundle(target: SavedBundleTarget) -> dict[str, Any]:
    closure = await _project("bundle-source", revision=target.revision, ref=target.ref)
    agents = await asyncio.to_thread(list_agents)
    by_ref: dict[str, list[dict[str, Any]]] = {}
    for agent in agents:
        if agent.get("profileKind") == "expert" and agent.get("pragmaResourceId"):
            by_ref.setdefault("expert:" + agent["pragmaResourceId"], []).append(agent)
    local_refs = {"expert:" + resource["metadata"]["id"] for resource in closure["resources"]
                  if resource["kind"] == "Expert"}
    if local_refs.intersection(by_ref):
        raise PragmaSourceError(409, "BUNDLE_ROLE_IDENTITY_CONFLICT", "Project 与云宝角色身份冲突；请先明确保留来源。")
    roles = []
    for ref in closure["externalRefs"]:
        candidates = by_ref.get(ref, [])
        if len(candidates) != 1:
            raise PragmaSourceError(409, "BUNDLE_EXTERNAL_ROLE_MISSING", f"无法唯一读取外部专家：{ref}；未按名称替换。")
        try:
            role = await asyncio.to_thread(get_agent_by_id, candidates[0]["id"])
            if role is None or role.get("profileKind") != "expert":
                raise ValueError(f"外部专家不可用：{ref}")
            # Definition export is not task acceptance. A missing local method
            # remains a target-environment requirement, not an export failure.
            _validate_profile_fields(role)
        except ValueError as error:
            raise PragmaSourceError(409, "BUNDLE_EXTERNAL_ROLE_UNAVAILABLE", str(error)) from error
        if "expert:" + role.get("pragmaResourceId", "") != ref:
            raise PragmaSourceError(409, "BUNDLE_EXTERNAL_ROLES_CHANGED", "外部专家引用已变化，请重新读取。")
        roles.append({key: role[key] for key in ("id", "pragmaResourceId", "name", "description", "avatar", "tags",
                     "lastModified", "skills", "skillUsage", "deliverables", "expertSource", "examplePrompts") if key in role})
        roles[-1]["instructions"] = role["markdownDoc"] + "\n" + compose_expert_skill_usage(role, portable=True)
    from src.pragma_bundle_skills import collect_bundle_skills

    allowed = {key for role in roles for key in role.get("skills", [])}
    native_skills = {capability["ref"] for resource in closure["resources"] if resource["kind"] == "Expert"
                     for capability in resource["spec"]["capabilities"] if capability["kind"] == "skill"}
    allowed.update(resource["spec"]["config"]["key"] for resource in closure["resources"]
                   if resource["kind"] == "Capability" and "capability:" + resource["metadata"]["id"] in native_skills
                   and resource["spec"]["adapter"] == "pragma.capability.host@v1"
                   and isinstance(resource["spec"].get("config", {}).get("key"), str))
    payloads = await asyncio.to_thread(collect_bundle_skills,
        target.skill_keys if isinstance(target, BundleExport) else [], allowed)
    # External roles inherit this Host's task tools. Native Experts declare
    # them explicitly; export that dependency, not an accepted permission.
    from src.pragma_task_host import TASK_TOOL_NAMES

    return await _project("bundle-export", revision=target.revision, ref=target.ref,
                          roles=roles, skillPayloads=payloads, toolNames=list(TASK_TOOL_NAMES))


async def inspect_workmethod_bundle(contents: bytes) -> dict[str, Any]:
    if len(contents) > MAX_BUNDLE_BYTES:
        raise PragmaSourceError(413, "BUNDLE_TOO_LARGE", "依赖包超过当前 32 MiB 传输上限。")
    return await _project("bundle-inspect", bytes=base64.b64encode(contents).decode("ascii"))
