"""Existing Agents reference the original native Project; no second role catalog."""
from __future__ import annotations

import asyncio
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from src.agent_storage import AgentConflictError, ExamplePrompts, _validate_profile_fields, bind_pragma_resource_id, list_agents
from src.pragma_source import PragmaSourceError, _reader_paths, call_packaged_source


class SavedTeamTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    projectId: str = Field(pattern=r"^workmethods$")
    revision: int = Field(ge=1)
    ref: str = Field(pattern=r"^team:[0-9abcdefghjkmnpqrstvwxyz]{16}$")


class SavedExpertTarget(SavedTeamTarget):
    ref: str = Field(pattern=r"^expert:[0-9abcdefghjkmnpqrstvwxyz]{16}$")


class SavedFlowTarget(SavedTeamTarget):
    ref: str = Field(pattern=r"^flow:[0-9abcdefghjkmnpqrstvwxyz]{16}$")


class FlowEditorDraft(BaseModel):
    """Transport only: the original SDK owns resource and graph validation."""
    model_config = ConfigDict(extra="forbid")
    base_revision: int = Field(ge=0)
    resource: dict[str, Any]
    supporting_resources: list[dict[str, Any]] = Field(default_factory=list)
    required_unchanged_refs: list[str] = Field(default_factory=list)


class PublishFlowDraft(FlowEditorDraft):
    publication_id: UUID


async def read_flow_editor(revision: int | None = None) -> dict[str, Any]:
    snapshot = await read_workmethod_project(revision)
    if revision is not None and snapshot["revision"] != revision:
        raise PragmaSourceError(409, "PROJECT_REVISION_MISSING", "原流程修订不存在，请重新读取。")
    return snapshot


async def submit_flow_draft(body: FlowEditorDraft) -> dict[str, Any]:
    publication_id = str(body.publication_id) if isinstance(body, PublishFlowDraft) else None
    return await _project("flow-publish" if publication_id else "flow-validate", draft={
        "baseRevision": body.base_revision, "resource": body.resource,
        "supportingResources": body.supporting_resources,
        "requiredUnchangedRefs": body.required_unchanged_refs,
        **({"publicationId": publication_id} if publication_id else {}),
    })


class TeamCollaboration(BaseModel):
    model_config = ConfigDict(extra="forbid")
    spawn: dict[str, list[str]]
    interact: dict[str, list[str]]
    maxConcurrency: int = Field(gt=0)
    maxDepth: int = Field(gt=0)


class TeamContextVisibility(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ref: str = Field(min_length=1, max_length=200)
    mode: Literal["all", "whitelist", "blacklist"]
    expertIds: list[str]


class TeamContextSource(TeamContextVisibility):
    ref: str | None = Field(default=None, pattern=r"^context-store:[0-9abcdefghjkmnpqrstvwxyz]{16}$")
    name: str = Field(min_length=1, max_length=50)
    namespace: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$")
    required: bool = True
    kind: Literal["task-file", "native"] = "task-file"


class TeamTaskContextSource(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    ref: str = Field(pattern=r"^context-store:[0-9abcdefghjkmnpqrstvwxyz]{16}$")
    path: str = Field(min_length=1, max_length=4096)


class SaveExpertTeam(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    publication_id: UUID
    base_revision: int = Field(ge=0)
    ref: str | None = Field(default=None, pattern=r"^team:[0-9abcdefghjkmnpqrstvwxyz]{16}$")
    copy_from: str | None = Field(default=None, pattern=r"^team:[0-9abcdefghjkmnpqrstvwxyz]{16}$")
    name: str = Field(min_length=1, max_length=50)
    description: str = Field(min_length=1, max_length=500)
    coordinator_id: str = Field(min_length=1)
    member_ids: list[str] = Field(min_length=1, max_length=16)
    instructions: str = Field(default="", max_length=5000)
    collaboration: TeamCollaboration | None = None
    context_visibility: list[TeamContextVisibility] | None = None
    context_sources: list[TeamContextSource] | None = Field(default=None, max_length=20)
    repair_refs: dict[str, str | None] | None = None


def _task_file_context(resource: dict[str, Any]) -> bool:
    spec, key = resource["spec"], resource["metadata"]["id"]
    return (spec.get("adapter") == "pragma.context.host@v1"
            and spec.get("binding") == f"binding:yunbao.task-file.{key}"
            and spec.get("config") == {"key": key})


async def _project(operation: str, **values: Any) -> dict[str, Any]:
    node, reader, home = _reader_paths()
    agents = [] if "externalRefs" in values else await asyncio.to_thread(list_agents)
    return await call_packaged_source(node, reader.with_name("project-command.mjs"), {
        "operation": operation, "pragmaHome": str(home),
        "externalRefs": ["expert:" + agent["pragmaResourceId"] for agent in agents
                         if agent.get("profileKind") == "expert" and agent.get("pragmaResourceId")],
        **values,
    }, "project")


async def read_workmethod_project(revision: int | None = None) -> dict[str, Any]:
    return await _project("get", **({"revision": revision} if revision is not None else {}))


async def read_flow_definition(target: SavedFlowTarget) -> dict[str, Any]:
    """Read the selected native closure for task preparation, never execute it.

    Node Runtime/model overrides and structured input remain in the original
    resources. Do not flatten them into one model per Expert or invent a lead.
    """
    return await _project("flow-source", revision=target.revision, ref=target.ref)


def project_expert_binding(snapshot: dict[str, Any], expert_id: str, *, require_runtime: bool = True) -> dict[str, Any]:
    """Read one SDK-validated resource, without registering a legacy Agent.

    The qualified product identity is just the Project and canonical ref. The
    native definition, model profile and capability refs remain in Project.
    """
    resources = {prefix + ":" + item["metadata"]["id"]: item
                 for item in snapshot["resources"]
                 if (prefix := {"Expert": "expert", "Capability": "capability",
                                "RuntimeProfile": "runtime-profile"}.get(item["kind"]))}
    prefix = f"pragma:{snapshot['projectId']}:"
    ref = expert_id.removeprefix(prefix)
    resource = resources.get(ref) if expert_id.startswith(prefix + "expert:") else None
    if resource is None:
        raise ValueError("原生专家不在所选 Project 修订中；未改用同名角色。")
    spec, metadata = resource["spec"], resource["metadata"]
    runtime = resources.get(spec.get("runtime", {}).get("ref"))
    if (runtime is None and (require_runtime or spec.get("runtime"))) or (runtime is not None
            and runtime["spec"]["adapter"] != "pragma.runtime.profile@v1"):
        raise ValueError("原生专家需要已配置的 RuntimeProfile；未套用当前默认模型。")
    profile = runtime["spec"]["config"] if runtime else None
    if profile is not None and (profile.get("runtimeId") != "cloud-pi-agent" or
            (require_runtime and not profile.get("model")) or
            ((require_runtime or profile.get("model")) and not profile.get("providerId"))):
        raise ValueError("原生专家的 Runtime／模型连接尚未配置到当前宿主。")
    skills, tools = [], []
    for binding in spec["capabilities"]:
        capability = resources.get(binding["ref"])
        if capability is None or capability["spec"]["adapter"] != "pragma.capability.host@v1":
            raise ValueError(f"原生能力尚未配置到当前宿主：{binding['ref']}")
        config = capability["spec"]
        if binding["kind"] == "skill" and config.get("binding") == "binding:yunbao.skill." + capability["metadata"]["id"]:
            skills.append(config["config"]["key"])
        elif (binding["kind"] == "tools" and config.get("binding") == "binding:yunbao.workspace-tools"
              and config.get("config") == {"key": "workspace-tools"}):
            tools.extend(binding.get("tools", []))
        else:
            raise ValueError(f"原生能力绑定尚未配置到当前宿主：{binding['ref']}")
    skills = list(dict.fromkeys(skills))
    role = {"id": expert_id, "name": metadata["name"], "markdownDoc": spec["instructions"],
            "type": "clutch", "profileKind": "expert", "pragmaResourceId": metadata["id"],
            "projectSource": {"projectId": snapshot["projectId"], "revision": snapshot["revision"], "ref": ref},
            "skills": skills, "skillUsage": {key: {"required": True, "when": ""} for key in skills}, "deliverables": []}
    portable = spec.get("yunbaoRole", {})
    # Unknown native extensions stay opaque. Recognized Yunbao fields use the
    # original profile validator; a native Expert without them remains required.
    if isinstance(portable, dict):
        role.update({key: portable[key] for key in ("skillUsage", "deliverables", "expertSource") if key in portable})
    _validate_profile_fields(role)
    if not isinstance(role["deliverables"], list) or any(not isinstance(item, str) for item in role["deliverables"]):
        raise ValueError("专家交付说明必须是文本列表。")
    return {
        "role": role,
        "runtime": profile, "tools": list(dict.fromkeys(tools)),
    }


async def team_library(snapshot: dict[str, Any] | None = None) -> dict[str, Any]:
    snapshot = snapshot if snapshot is not None else await read_workmethod_project()
    agents = await asyncio.to_thread(list_agents)
    by_ref = {"expert:" + agent["pragmaResourceId"]: agent["id"] for agent in agents
              if agent.get("profileKind") == "expert" and agent.get("pragmaResourceId")}
    experts = []
    resources = {item["metadata"]["id"]: item for item in snapshot["resources"]}
    for resource in snapshot["resources"]:
        if resource["kind"] != "Expert":
            continue
        metadata, spec = resource["metadata"], resource["spec"]
        ref = "expert:" + metadata["id"]
        expert_id = f"pragma:{snapshot['projectId']}:{ref}"
        # The compiler resolves local resources first. A legacy identity with
        # the same native ID must not shadow the actual definition in this view.
        by_ref[ref] = expert_id
        runtime_ref = spec.get("runtime", {}).get("ref")
        runtime = resources.get(runtime_ref.removeprefix("runtime-profile:")) if runtime_ref else None
        profile = runtime["spec"]["config"] if runtime and runtime["kind"] == "RuntimeProfile" else {}
        skills, issue, role, examples = [], None, {}, []
        avatar = metadata.get("avatarId", "")
        try:
            portable = spec.get("yunbaoRole", {})
            if not isinstance(portable, dict):
                raise ValueError("yunbaoRole 必须是对象")
            examples = TypeAdapter(ExamplePrompts).validate_python(
                portable.get("examplePrompts", []), strict=True,
            )
            avatar = TypeAdapter(str).validate_python(portable.get("avatar", avatar), strict=True)
        except ValueError as error:
            issue = f"专家介绍格式无效：{error}"
        try:
            role = project_expert_binding(snapshot, expert_id)["role"]
            skills = role["skills"]
        except ValueError as error:
            issue = issue or str(error)  # Definition exists; unconfigured is not deleted.
        experts.append({
            "id": expert_id, "profileKind": "expert", "name": metadata["name"],
            "description": metadata.get("description", ""), "markdownDoc": spec["instructions"],
            "scope": spec.get("scope", ""), "tags": metadata.get("tags", []),
            "examplePrompts": examples,
            "avatar": avatar, "deliverables": role.get("deliverables", []), "skills": skills,
            "skillUsage": role.get("skillUsage", {}),
            "projectSource": {"projectId": snapshot["projectId"], "revision": snapshot["revision"], "ref": ref},
            "runtime": {"ref": runtime_ref, **{key: profile[key] for key in
                ("runtimeId", "providerId", "model", "thinkingLevel") if key in profile}} if runtime else None,
            "configurationIssue": issue,
        })
    stores = {"context-store:" + item["metadata"]["id"]: item for item in snapshot["resources"]
              if item["kind"] == "ContextStore"}
    teams = []
    for resource in snapshot["resources"]:
        if resource["kind"] != "ExpertTeam":
            continue
        spec, metadata = resource["spec"], resource["metadata"]
        refs = [spec["coordinator"]["ref"], *[member["ref"] for member in spec["members"]]]
        missing = [ref for ref in refs if ref not in by_ref]
        delegation = spec["delegation"]
        permissions = delegation["permissions"]
        # Missing roles are surfaced rather than converted into a guessed product ID.
        collaboration = None if missing else {
            **{kind: {by_ref["expert:" + source]: [by_ref["expert:" + target] for target in targets]
                      for source, targets in permissions.get(kind, {}).items()}
               for kind in ("spawn", "interact")},
            "maxConcurrency": delegation["maxConcurrency"], "maxDepth": delegation["maxDepth"],
        }
        teams.append({
            "source": {"projectId": snapshot["projectId"], "revision": snapshot["revision"],
                       "ref": "team:" + metadata["id"]},
            "name": metadata["name"], "description": metadata.get("description", ""),
            "coordinatorId": by_ref.get(refs[0], ""),
            "memberIds": [by_ref.get(ref, "") for ref in refs[1:]],
            "roleRefs": {"coordinator": refs[0], "members": refs[1:]},
            # Original references are for reading, including broken teams. Never
            # put these native identities into the editable product-ID fields.
            "referenceView": {
                "maxConcurrency": delegation["maxConcurrency"], "maxDepth": delegation["maxDepth"],
                **{kind + "Refs": {"expert:" + source: ["expert:" + target for target in targets]
                    for source, targets in permissions.get(kind, {}).items()} for kind in ("spawn", "interact")},
                "contexts": [{"ref": item["ref"], "namespace": item["namespace"], "required": item["required"],
                    "name": stores[item["ref"]]["metadata"]["name"] if item["ref"] in stores else None,
                    "kind": ("task-file" if _task_file_context(stores[item["ref"]]) else "native")
                        if item["ref"] in stores else "unavailable",
                    "mode": item["visibility"]["mode"],
                    "expertRefs": ["expert:" + key for key in item["visibility"].get("expertIds", [])]}
                    for item in spec["contextStores"]],
            },
            "instructions": spec.get("instructions", ""),
            "missingRefs": missing, "collaboration": collaboration,
            "contextVisibility": [{"ref": item["ref"], "namespace": item["namespace"],
                "required": item["required"], "mode": item["visibility"]["mode"],
                "expertIds": [by_ref["expert:" + key] for key in item["visibility"].get("expertIds", [])]}
                for item in spec["contextStores"]] if not missing else [],
            "contextSources": [{"ref": item["ref"], "namespace": item["namespace"],
                "required": item["required"], "mode": item["visibility"]["mode"],
                "expertIds": [by_ref["expert:" + key] for key in item["visibility"].get("expertIds", [])],
                "name": stores[item["ref"]]["metadata"]["name"],
                "kind": "task-file" if _task_file_context(stores[item["ref"]]) else "native"}
                for item in spec["contextStores"] if item["ref"] in stores] if not missing else [],
        })
    # Directory metadata is not execution readiness. Resolve the selected Flow
    # through read_flow_definition's original SDK closure before preparation.
    flows = [{"source": {"projectId": snapshot["projectId"], "revision": snapshot["revision"],
                         "ref": "flow:" + resource["metadata"]["id"]},
              "name": resource["metadata"]["name"], "description": resource["metadata"].get("description", ""),
              "avatar": resource["metadata"].get("avatarId", ""), "tags": resource["metadata"].get("tags", [])}
             for resource in snapshot["resources"] if resource["kind"] == "Flow"]
    return {"projectId": snapshot["projectId"], "revision": snapshot["revision"], "teams": teams, "experts": experts, "flows": flows,
            **({"savedRef": snapshot["savedRef"]} if "savedRef" in snapshot else {})}


def _flow_context_slots(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    slots = {}
    for resource in snapshot["resources"]:
        for slot in resource["spec"].get("contextStores", []):
            previous = slots.get(slot["ref"])
            slots[slot["ref"]] = {**slot, "required": slot["required"] or bool(previous and previous["required"])}
    return list(slots.values())


async def flow_preparation(snapshot: dict[str, Any]) -> dict[str, Any]:
    """Read-only UI projection of the SDK closure; never traverses dependencies."""
    resources = snapshot["resources"]
    root = next(item for item in resources if item["kind"] == "Flow"
                and "flow:" + item["metadata"]["id"] == snapshot["ref"])
    participants = []
    for resource in resources:
        if resource["kind"] != "Expert":
            continue
        expert_id = f"pragma:{snapshot['projectId']}:expert:{resource['metadata']['id']}"
        try:
            binding = project_expert_binding(snapshot, expert_id, require_runtime=False)
        except ValueError as error:
            raise PragmaSourceError(409, "FLOW_PREPARATION_UNAVAILABLE", str(error)) from error
        profile = binding["runtime"]
        participants.append({"expertId": expert_id, "name": resource["metadata"]["name"], "native": True,
                             "modelId": profile["providerId"] if profile and profile.get("model") else None,
                             "modelLabel": profile.get("model") if profile else None})
    agents = await asyncio.to_thread(list_agents)
    for ref in snapshot["externalRefs"]:
        agent = next((item for item in agents if item.get("profileKind") == "expert"
                      and "expert:" + item.get("pragmaResourceId", "") == ref), None)
        if agent is None:
            raise PragmaSourceError(409, "FLOW_PREPARATION_UNAVAILABLE", f"流程引用的专家不可用：{ref}")
        participants.append({"expertId": agent["id"], "name": agent["name"], "native": False,
                             "modelId": None, "modelLabel": None})
    stores = {"context-store:" + item["metadata"]["id"]: item for item in resources if item["kind"] == "ContextStore"}
    contexts = [{"ref": slot["ref"], "name": stores[slot["ref"]]["metadata"]["name"],
                 "required": slot["required"], "path": ""}
                for slot in _flow_context_slots(snapshot) if _task_file_context(stores[slot["ref"]])]
    return {"name": root["metadata"]["name"], "description": root["metadata"].get("description", ""),
            "inputSchema": root["spec"].get("input", {}).get("schema"),
            "participants": participants, "contextSources": contexts}


async def save_expert_team(body: SaveExpertTeam) -> dict[str, Any]:
    if body.ref and body.copy_from:
        raise PragmaSourceError(400, "TEAM_INVALID", "编辑与另存不能同时提交。")
    if body.context_visibility is not None and body.context_sources is not None:
        raise PragmaSourceError(400, "TEAM_INVALID", "资料绑定与旧范围字段不能同时提交。")
    if body.repair_refs is not None and (not body.ref or body.copy_from or body.collaboration is not None
            or body.context_visibility is not None or body.context_sources is not None):
        raise PragmaSourceError(400, "TEAM_INVALID", "修复需指向原团队，并保留其原协作与资料配置。")
    ids = [body.coordinator_id, *body.member_ids]
    if len(set(ids)) != len(ids):
        raise PragmaSourceError(400, "TEAM_INVALID", "协调专家与成员必须各不相同。")
    agents = {agent["id"]: agent for agent in await asyncio.to_thread(list_agents)}
    snapshot = await read_workmethod_project(body.base_revision)
    local_ids = {f"pragma:{snapshot['projectId']}:expert:{item['metadata']['id']}": item["metadata"]["id"]
                 for item in snapshot["resources"] if item["kind"] == "Expert"}
    if any(key not in local_ids and (key not in agents or agents[key].get("profileKind") != "expert") for key in ids):
        raise PragmaSourceError(409, "TEAM_REFERENCE_MISSING", "团队引用的专家已删除或不可用。")
    referenced_ids = set()
    if body.collaboration is not None:
        for values in (body.collaboration.spawn, body.collaboration.interact):
            referenced_ids.update(values)
            referenced_ids.update(key for targets in values.values() for key in targets)
    for visibility in [*(body.context_visibility or []), *(body.context_sources or [])]:
        referenced_ids.update(visibility.expertIds)
    if referenced_ids.difference(ids):
        raise PragmaSourceError(400, "TEAM_INVALID", "协作或可见范围只能引用本团队的准确成员。")
    if body.repair_refs is not None and any(key is not None and key not in ids for key in body.repair_refs.values()):
        raise PragmaSourceError(400, "TEAM_INVALID", "替换专家必须是修复后团队中的准确角色。")
    # Allocate with the real SDK, never hash/truncate existing product IDs.
    legacy_ids = [key for key in ids if key not in local_ids]
    missing_ids = [key for key in legacy_ids if not agents[key].get("pragmaResourceId")]
    allocated = iter((await _project("allocate", count=len(missing_ids)))["ids"] if missing_ids else [])
    proposed = [agents[key].get("pragmaResourceId") or next(allocated) for key in legacy_ids]
    if set(proposed).intersection(local_ids.values()):
        raise PragmaSourceError(409, "TEAM_REFERENCE_CONFLICT", "所选旧角色与 Project 原生专家身份冲突，请核对来源。")
    try:
        roles = await asyncio.to_thread(lambda: [bind_pragma_resource_id(key, native_id)
            for key, native_id in zip(legacy_ids, proposed, strict=True)])
    except AgentConflictError as error:
        raise PragmaSourceError(409, "TEAM_REFERENCE_CONFLICT", str(error)) from error
    native_ids = {**local_ids, **{role["id"]: role["pragmaResourceId"] for role in roles}}
    configuration = {}
    if body.repair_refs is not None:
        configuration["repairRefs"] = {ref: "expert:" + native_ids[key] if key is not None else None
                                        for ref, key in body.repair_refs.items()}
    if body.collaboration is not None:
        configuration["collaboration"] = {**body.collaboration.model_dump(),
            **{kind: {native_ids[source]: [native_ids[target] for target in targets]
                      for source, targets in getattr(body.collaboration, kind).items()}
               for kind in ("spawn", "interact")}}
    if body.context_visibility is not None:
        configuration["contextVisibility"] = [{"ref": item.ref, "mode": item.mode,
            "expertIds": [native_ids[key] for key in item.expertIds]} for item in body.context_visibility]
    if body.context_sources is not None:
        configuration["contextSources"] = [{**item.model_dump(),
            "expertIds": [native_ids[key] for key in item.expertIds]} for item in body.context_sources]
    try:
        saved = await _project("save", team={
            "publicationId": str(body.publication_id), "baseRevision": body.base_revision, "ref": body.ref,
            "copyFrom": body.copy_from,
            "name": body.name, "description": body.description, "instructions": body.instructions,
            "coordinatorRef": "expert:" + native_ids[body.coordinator_id],
            "memberRefs": ["expert:" + native_ids[key] for key in body.member_ids],
            **configuration,
        })
    except PragmaSourceError as error:
        raise PragmaSourceError(error.status, error.code,
            f"{error} 专家的原生引用可能已保存，角色正文未改动；团队结果请核对原保存请求。") from error
    return await team_library(saved)


async def bind_saved_expert(target: SavedExpertTarget, binding: dict[str, Any], *,
                            project_snapshot: dict[str, Any]) -> dict[str, Any]:
    resource = next((item for item in project_snapshot["resources"] if item["kind"] == "Expert"
                     and "expert:" + item["metadata"]["id"] == target.ref), None)
    if (resource is None or project_snapshot["revision"] != target.revision
            or project_snapshot["projectId"] != target.projectId):
        raise ValueError("所选专家修订不存在；未替换为最新版或同名角色。")
    if binding["coordinator"]["role"].get("projectSource") != target.model_dump():
        raise ValueError("本次专家绑定与所选原定义不符；未发起任务。")
    return {**binding, "project": target.model_dump()}


async def bind_saved_team(target: SavedTeamTarget, binding: dict[str, Any],
                          sources: list[dict[str, str]] | None = None, *,
                          project_snapshot: dict[str, Any] | None = None) -> dict[str, Any]:
    snapshot = project_snapshot if project_snapshot is not None else await read_workmethod_project(target.revision)
    resource = next((item for item in snapshot["resources"] if item["kind"] == "ExpertTeam"
                     and "team:" + item["metadata"]["id"] == target.ref), None)
    if resource is None or snapshot["revision"] != target.revision or snapshot["projectId"] != target.projectId:
        raise ValueError("已选择的团队修订不存在；未替换为最新版或临时组队。")
    spec = resource["spec"]
    actual = [spec["coordinator"]["ref"], *[item["ref"] for item in spec["members"]]]
    selected = ["expert:" + item["role"].get("pragmaResourceId", "")
                for item in [binding["coordinator"], *binding["members"]]]
    if actual != selected or spec.get("instructions", "") != binding["instructions"]:
        raise ValueError("已选择的团队与本次角色绑定不符；请重新打开原团队核对。")
    local_refs = {"expert:" + item["metadata"]["id"] for item in snapshot["resources"] if item["kind"] == "Expert"}
    for ref, member in zip(actual, [binding["coordinator"], *binding["members"]], strict=True):
        expected = {"projectId": target.projectId, "revision": target.revision, "ref": ref} if ref in local_refs else None
        if member["role"].get("projectSource") != expected:
            raise ValueError("专家来源与原生团队定义不符；未用另一来源的同身份角色替代。")
    contexts = await _bind_context_sources(snapshot, spec["contextStores"], binding, sources)
    return {**binding, "project": target.model_dump(), **({"contextBindings": contexts} if contexts else {})}


async def bind_saved_flow(target: SavedFlowTarget, binding: dict[str, Any], sources: list[dict[str, str]], *,
                          project_snapshot: dict[str, Any]) -> dict[str, Any]:
    snapshot = project_snapshot
    if (snapshot["projectId"] != target.projectId or snapshot["revision"] != target.revision
            or snapshot["ref"] != target.ref):
        raise ValueError("流程来源与本次修订不符；未改用最新定义。")
    local = {"expert:" + item["metadata"]["id"] for item in snapshot["resources"] if item["kind"] == "Expert"}
    expected = local | set(snapshot["externalRefs"])
    selected = {"expert:" + member["role"].get("pragmaResourceId", "") for member in binding["members"]}
    if len(selected) != len(binding["members"]) or selected != expected:
        raise ValueError("流程参与者必须准确覆盖所选原依赖，含团队和工具目标。")
    for member in binding["members"]:
        ref = "expert:" + member["role"]["pragmaResourceId"]
        source = {"projectId": target.projectId, "revision": target.revision, "ref": ref} if ref in local else None
        if member["role"].get("projectSource") != source:
            raise ValueError("流程参与者的原来源不符；未用同名角色替代。")
    contexts = await _bind_context_sources(snapshot, _flow_context_slots(snapshot), binding, sources)
    return {**binding, "project": target.model_dump(), **({"contextBindings": contexts} if contexts else {})}


async def _bind_context_sources(snapshot: dict[str, Any], context_slots: list[dict[str, Any]],
                                binding: dict[str, Any], sources: list[dict[str, str]] | None) -> list[dict[str, Any]]:
    stores = {"context-store:" + item["metadata"]["id"]: item for item in snapshot["resources"]
              if item["kind"] == "ContextStore"}
    inputs = {item["ref"]: item["path"] for item in sources or []}
    slots = [item for item in context_slots if _task_file_context(stores[item["ref"]])]
    if len(inputs) != len(sources or []) or set(inputs).difference(item["ref"] for item in slots):
        raise ValueError("本次资料必须准确对应原团队的资料位，不能重复或添加未选引用。")

    def read_sources() -> list[dict[str, Any]]:
        from src.attachment_context import DEFAULT_MAX_TOTAL_CHARS, prepare_attachment_context
        from src.workspace import WorkspaceError, resolve_allowed_path

        remaining = DEFAULT_MAX_TOTAL_CHARS
        result = []
        for slot in slots:
            store = stores[slot["ref"]]
            name = store["metadata"]["name"]
            value = {"ref": store["spec"]["binding"], "resourceRef": slot["ref"],
                     "namespace": slot["namespace"], "name": name, "content": ""}
            selected = inputs.get(slot["ref"])
            if selected is None:
                if slot["required"]:
                    raise ValueError(f"请为「{name}」选择本次资料文件；未发起任务。")
            else:
                try:
                    path = resolve_allowed_path(selected, workspace_path=binding["workspace"]["workspace_path"])
                except WorkspaceError as error:
                    raise PermissionError(str(error)) from error
                if not path.is_file():
                    raise ValueError(f"「{name}」需要可读取的文件，不能使用目录或失效路径。")
                prepared = prepare_attachment_context("", attachment_paths=[str(path)], max_total_chars=remaining)
                if not prepared.extracted_chars:
                    raise ValueError(f"「{name}」未提取到正文，请选择有可读文字的文件。")
                remaining -= prepared.extracted_chars
                value.update(path=str(path), content=prepared.prompt_with_context,
                             characters=prepared.extracted_chars)
            result.append(value)
        return result

    return await asyncio.to_thread(read_sources)
