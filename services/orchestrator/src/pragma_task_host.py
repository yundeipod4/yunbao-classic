"""Thin, on-demand SDK Host transport; Mission/Core own execution and archives.

The Host accepts original Agent snapshots or exact native Project members and
scoped tools. File changes need an exact native human response. It does not
migrate conversations. Authoring tools require the explicit built-in Expert target.
"""

from __future__ import annotations

import asyncio
import json
import os
from copy import deepcopy
from collections.abc import AsyncIterator, Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path
from threading import Event
from typing import Any, Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, model_validator

from src.agent_skills import (
    compose_expert_skill_usage,
    resolve_skill_file,
    resolve_user_skill_invocations,
)
from src.agent_storage import get_builtin_agent, resolve_expert_snapshot
from src.builtin_tools import CLUTCH_TOOLS_SERVER_ID, list_builtin_tools
from src.llm.context_usage import resolve_context_window
from src.llm.model_request_policy import (
    REQUIRED_OUTPUT_BUDGET_FALLBACK,
    expert_execution_defaults,
    model_output_budget,
    reasoning_request_fields,
    resolve_model_capabilities,
    resolve_runtime_connection,
)
from src.llm.router import LLMProviderRouter, MissingModelCredentialError, ModelCredentialEndpointChangedError, ModelSpec
from src.pragma_authoring import read_authoring_bindings
from src.expert_authoring_materials import AuthoringMethodSelection, read_selected_authoring_methods
from src.pragma_source import (
    PragmaSourceError,
    _native_identity,
    _reader_paths,
    native_source_target,
    prepare_task_continuation,
    prepare_task_human_response,
    read_current_source,
)
from src.run_history import get_run_record, register_pragma_task, upsert_session
from src.pragma_projects import (
    SavedExpertTarget, SavedFlowTarget, SavedTeamTarget, TeamTaskContextSource, bind_saved_expert, bind_saved_team,
    bind_saved_flow, project_expert_binding, read_flow_definition, read_workmethod_project,
)
from src.workspace import (
    WorkspaceError,
    bind_effective_workspace_root,
    list_workspaces,
    release_effective_workspace_root,
    resolve_allowed_path,
)

READ_ONLY_TOOLS = ("read_file", "list_dir", "grep", "read_skill")
TASK_TOOL_NAMES = (*READ_ONLY_TOOLS, "apply_patch", "run_command")


@dataclass
class TaskObservation:
    """Bounded, disposable HTTP transport; no durable messages or task state."""

    queue: asyncio.Queue[dict[str, Any]] = field(default_factory=lambda: asyncio.Queue(maxsize=256))
    finished: bool = False
    detach_required: bool = True


class TeamMemberBinding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expert_id: str = Field(min_length=1)
    model_id: str | None = Field(default=None, min_length=1)
    # None means this role's exact bindings, never the complete global catalog.
    skill_keys: list[str] | None = None


class TeamTaskAttachment(BaseModel):
    """Product's current file/directory subset of Core ExpertPromptAttachment."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    id: UUID
    kind: Literal["file", "directory"]
    name: str = Field(min_length=1, max_length=255)
    path: str = Field(min_length=1, max_length=4096)


class BuiltinAuthoringTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    builtin: Literal["authoring"]
    editTarget: SavedExpertTarget | None = None
    materials: AuthoringMethodSelection | None = None


class TeamTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # Existing route/draft names stay compatible; the SDK executor is not always a Team.
    executor_kind: Literal["team", "expert", "flow"] = "team"
    request_id: UUID
    workspace_id: str = Field(min_length=1)
    title: str = Field(min_length=1, max_length=200)
    prompt: str = Field(min_length=1)
    response_max_chars: int | None = Field(default=None, strict=True, ge=1, le=100_000)
    coordinator: TeamMemberBinding | None = None
    members: list[TeamMemberBinding]
    instructions: str = ""
    permission_mode: Literal["read_only", "auto_edit"] = "read_only"
    command_execution: Literal["disabled", "confirm_each_call"] = "disabled"
    skill_invocations: list[str] = []
    attachments: list[TeamTaskAttachment] = Field(default_factory=list, max_length=20)
    source: SavedTeamTarget | SavedExpertTarget | SavedFlowTarget | BuiltinAuthoringTarget | None = None
    flow_input: Any = None
    context_sources: list[TeamTaskContextSource] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def check_executor_shape(self) -> TeamTaskRequest:
        if self.executor_kind == "flow":
            if self.response_max_chars is not None:
                raise ValueError("汇总篇幅仅适用于专家和专家团任务。")
            if not isinstance(self.source, SavedFlowTarget) or self.coordinator is not None or self.instructions:
                raise ValueError("流程需要准确 Flow 来源，不接受虚构协调者或团队指令。")
            if "flow_input" not in self.model_fields_set:
                raise ValueError("流程需要显式结构化输入，由原 Flow schema 校验。")
            return self
        if self.coordinator is None or len(self.members) > 16 or self.flow_input is not None or isinstance(self.source, SavedFlowTarget):
            raise ValueError("专家／团队需要协调角色，不能混用 Flow 输入或来源。")
        if any(member.model_id is None for member in [self.coordinator, *self.members]):
            raise ValueError("专家／团队需要明确模型连接。")
        if self.executor_kind == "expert":
            if (not isinstance(self.source, (SavedExpertTarget, BuiltinAuthoringTarget)) or self.members
                    or self.instructions or self.context_sources):
                raise ValueError("单专家任务需要准确 Expert 来源，不接受成员或团队配置。")
            if isinstance(self.source, BuiltinAuthoringTarget) and (
                    self.coordinator.expert_id != "0000000000pragma"
                    or self.coordinator.skill_keys or self.skill_invocations):
                raise ValueError("制作任务需要原内置专家；目录中的 Skill 不是本次执行授权。")
        elif not self.members or isinstance(self.source, (SavedExpertTarget, BuiltinAuthoringTarget)):
            raise ValueError("专家团需要 1–16 位成员及准确 Team 来源。")
        return self


def _provider(spec: ModelSpec) -> dict[str, Any]:
    caps = resolve_model_capabilities(spec)
    if spec.model_kind != "chat" or caps.tools is not True:
        raise ValueError(f"Selected connection cannot execute team tools: {spec.id}")
    if caps.transport not in {"chat_completions", "anthropic_messages"}:
        raise ValueError(f"Unsupported selected model transport: {caps.transport}")
    fields = reasoning_request_fields(
        api_model=caps.api_model, transport=caps.transport, reasoning=spec.reasoning,
        reasoning_effort=spec.reasoning_effort, declared=spec.reasoning_capabilities,
    )
    levels = list(caps.reasoning.efforts_supported)
    if caps.reasoning.toggle_supported:
        levels.insert(0, "off")
        if not caps.reasoning.efforts_supported:
            levels.append("high")
    model = {
        "kind": "generation", "id": caps.api_model, "name": spec.name,
        "reasoning": bool(levels), "input": ["text", "image"] if caps.vision else ["text"],
        "contextWindow": resolve_context_window(
            api_model=caps.api_model, name=spec.name, override=spec.context_window,
        ),
        # SDK metadata requires a positive planning budget. An unknown HTTP
        # cap is removed by the existing Host request-policy hook below; this
        # reserve is not a claim about the connection's output capability.
        "maxTokens": model_output_budget(spec).max_tokens or REQUIRED_OUTPUT_BUDGET_FALLBACK,
        # SDK requires numeric rates; no price is inferred for an unknown
        # gateway. This transport exposes token evidence, not estimated money.
        "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0},
    }
    if levels:
        model["thinking"] = {"supportedLevels": levels}
    selected = fields.get("reasoning_effort")
    if spec.reasoning == "disabled":
        selected = "off"
    elif spec.reasoning == "enabled" and not selected:
        selected = "high" if "high" in levels else None
    return {
        "id": spec.id, "catalogId": spec.provider_id, "displayName": spec.name,
        "api": "openai-completions" if caps.transport == "chat_completions" else "anthropic-messages",
        "baseUrl": spec.base_url, "models": [model],
        "selectedThinking": selected, "pricingSource": "unavailable",
    }


def _expert_provider(spec: ModelSpec) -> dict[str, Any]:
    selected, _budget = expert_execution_defaults(spec)
    return _provider(selected)


def validate_task_attachments(items: list[TeamTaskAttachment], workspace_path: str) -> list[dict[str, Any]]:
    """Reuse the workspace tool boundary; attachments do not grant directory access."""
    if len({item.id for item in items}) != len(items):
        raise ValueError("所选材料包含重复的文件标识，请重新选择；草稿已保留。")
    attachments = []
    for item in items:
        try:
            target = resolve_allowed_path(item.path, workspace_path=workspace_path)
        except WorkspaceError as error:
            raise PermissionError(str(error)) from error
        if not (target.is_file() if item.kind == "file" else target.is_dir()):
            raise ValueError(f"找不到所选文件或目录，或类型已变化：{item.path}。请重新选择；草稿已保留。")
        attachments.append({**item.model_dump(mode="json"), "path": str(target)})
    return attachments


def prepare_team_binding(request: TeamTaskRequest, router: LLMProviderRouter, *,
                         project_snapshot: dict[str, Any] | None = None) -> dict[str, Any]:
    edit_target = request.source.editTarget if isinstance(request.source, BuiltinAuthoringTarget) else None
    authoring_target = None
    if edit_target:
        if (project_snapshot is None or project_snapshot["projectId"] != edit_target.projectId
                or project_snapshot["revision"] != edit_target.revision):
            raise ValueError("所选专家已更新或不可用，请重新读取后修改；草稿已保留。")
        resource = next((item for item in project_snapshot["resources"]
                         if item["kind"] == "Expert" and item["metadata"]["id"] == edit_target.ref.removeprefix("expert:")), None)
        if resource is None:
            raise ValueError("所选专家已不可用，请重新读取后修改；草稿已保留。")
        authoring_target = {**edit_target.model_dump(), "name": resource["metadata"]["name"]}
    elif project_snapshot is not None and (not isinstance(request.source, SavedTeamTarget)
            or project_snapshot["projectId"] != request.source.projectId
            or project_snapshot["revision"] != request.source.revision):
        raise ValueError("本次原生专家来源与所选修订不符。")
    workspace = next((item for item in list_workspaces()["workspaces"]
                      if item["id"] == request.workspace_id), None)
    if workspace is None:
        raise PermissionError("The selected workspace is not authorized")
    try:
        path = Path(workspace["workspace_path"]).resolve(strict=True)
    except OSError as error:
        raise PermissionError("The selected workspace source changed or is unavailable") from error
    if not path.is_dir() or str(path) != workspace["workspace_path"]:
        raise PermissionError("The selected workspace source changed or is unavailable")
    attachments = validate_task_attachments(request.attachments, str(path))
    selected = ([request.coordinator] if request.coordinator else []) + request.members
    invoked = list(resolve_user_skill_invocations(request.skill_invocations))
    ids = [item.expert_id for item in selected]
    if len(set(ids)) != len(ids):
        raise ValueError("Participants must have distinct original expert IDs")
    specs = {model.id: model for model in router.list_models()}
    providers: dict[str, dict[str, Any]] = {}
    configs: dict[str, dict[str, Any]] = {}
    members = []
    tool_names = (*READ_ONLY_TOOLS, *(("apply_patch",) if request.permission_mode == "auto_edit" else ()),
                  *(("run_command",) if request.command_execution == "confirm_each_call" else ()))
    for item in selected:
        native = None
        if project_snapshot is not None and item.expert_id.startswith(f"pragma:{project_snapshot['projectId']}:expert:"):
            native = project_expert_binding(project_snapshot, item.expert_id, require_runtime=request.executor_kind != "flow")
        if isinstance(request.source, BuiltinAuthoringTarget):
            # Display/transport identity only. The original SDK compiler supplies
            # the built-in definition; never save this as a legacy Agent.
            role = {"id": "0000000000pragma", "name": "云宝专家助手", "skills": [],
                    "markdownDoc": "按需求制作或修改专家与专家团，审阅并确认后保存。"}
        else:
            role = native["role"] if native else resolve_expert_snapshot(item.expert_id, execution_agent=get_builtin_agent())
        profile = native["runtime"] if native else None
        node_only = request.executor_kind == "flow" and native is not None and (not profile or not profile.get("model"))
        if node_only and item.model_id is not None:
            raise ValueError("原专家无默认模型；请按流程节点配置，不能在准备时补造默认模型。")
        if not node_only and item.model_id not in specs:
            raise ValueError(f"Selected model configuration not found: {item.model_id}")
        spec = deepcopy(specs[item.model_id]) if not node_only else None
        if spec and request.executor_kind != "flow":
            spec, _budget = expert_execution_defaults(spec)
        provider = _provider(spec) if spec else None
        if native:
            if not node_only and (profile["providerId"] != item.model_id or profile["model"] != resolve_model_capabilities(spec).api_model):
                raise ValueError("所选模型与原生 RuntimeProfile 不一致；请核对原定义，未静默替换。")
            thinking = profile.get("thinkingLevel") if profile and not node_only else None
            if thinking is not None:
                if thinking not in provider["models"][0].get("thinking", {}).get("supportedLevels", []):
                    raise ValueError("原生 RuntimeProfile 的思考档位不受当前连接支持。")
            if set(native["tools"]).difference(TASK_TOOL_NAMES):
                raise ValueError("原生专家声明的工具尚未配置到当前宿主；未静默删减。")
        if spec:
            providers[spec.id], configs[spec.id] = provider, asdict(spec)
        keys = role.get("skills", []) if item.skill_keys is None else item.skill_keys
        if native and set(keys) != set(role["skills"]):
            raise ValueError("原生 Skill 绑定属于所选修订，不能在任务准备时静默删改。")
        if len(set(keys)) != len(keys) or any(key not in role.get("skills", []) for key in keys):
            raise ValueError("Methods must be exact Skill keys bound to the selected expert")
        methods = []
        for key in keys:
            resolved, skill_file = resolve_skill_file(key)
            if resolved != key or skill_file is None:
                if item.skill_keys is None and not role.get("skillUsage", {}).get(key, {}).get("required", False):
                    # Default bindings retain optional-unavailable guidance in
                    # the role prompt, but expose no fake or same-named method.
                    continue
                raise ValueError(f"Selected Skill is unavailable: {key}")
            methods.append({"key": key, "path": str(skill_file.resolve(strict=True))})
        scoped_role = {**role, "skills": keys, "skillUsage": {
            key: value for key, value in role.get("skillUsage", {}).items() if key in keys
        }}
        thinking = profile.get("thinkingLevel") if profile else provider["selectedThinking"] if provider else None
        instructions = role["markdownDoc"]
        if native:
            # Exported Yunbao roles already end in this exact portable block.
            # Replace only that generated suffix; keep authored prose intact.
            portable = compose_expert_skill_usage(scoped_role, portable=True)
            if portable:
                instructions = instructions.removesuffix("\n" + portable)
        methods_prompt = compose_expert_skill_usage(scoped_role, skill_invocations=tuple(invoked))
        if methods_prompt:
            instructions += "\n" + methods_prompt
        if (request.executor_kind == "team" and item == request.coordinator
                and not isinstance(request.source, BuiltinAuthoringTarget)):
            # Apply Pragma's mention-routing boundary to ordinary-language
            # delegation too. Keep this transport guidance domain-neutral.
            instructions += (
                "\n\n委派只转交与该成员有关的用户原话，保留约束和答复形式。"
                "只补成员行动必需的上下文，不扩写成新的任务或报告要求。"
                "相关续问使用原成员 Context。汇总遵守用户本轮范围与篇幅，成员建议不能改变用户给定的条件。"
                "成员详细过程保留在原记录，不再逐项重述。"
            )
        members.append({
            "role": role, "instructions": instructions,
            "skills": methods,
            **({"modelSelection": {
                "model": {"providerId": spec.id, "modelId": provider["models"][0]["id"]},
                **({"thinkingLevel": thinking} if thinking is not None else {}),
            }} if spec else {}),
            **({"toolNames": [name for name in native["tools"] if name in tool_names]} if native else {}),
        })
    if request.executor_kind == "flow":
        # The native closure owns traversal. Accept every referenced profile and
        # explicit node model, including connections not used by Expert defaults.
        # The original compiler, not this transport, applies their precedence.
        selections = []
        for resource in project_snapshot["resources"]:
            if resource["kind"] == "RuntimeProfile":
                profile = resource["spec"]
                config = profile["config"]
                if profile["adapter"] != "pragma.runtime.profile@v1" or config.get("runtimeId") != "cloud-pi-agent":
                    raise ValueError("流程引用的 Runtime 尚未配置到当前宿主。")
                if config.get("providerId") and config.get("model"):
                    selections.append({"model": {"providerId": config["providerId"], "modelId": config["model"]},
                                       **({"thinkingLevel": config["thinkingLevel"]} if "thinkingLevel" in config else {})})
            elif resource["kind"] == "Flow":
                selections.extend(step["runtime"]["modelSelection"] for step in resource["spec"]["graph"]["steps"].values()
                                  if "modelSelection" in step.get("runtime", {}))
        for selection in selections:
            model = selection["model"]
            if model["providerId"] not in specs:
                raise ValueError("流程节点的模型连接不可用；未换用专家默认模型。")
            spec = deepcopy(specs[model["providerId"]])
            provider = _provider(spec)
            if model["modelId"] != provider["models"][0]["id"]:
                raise ValueError("流程节点的模型与所选连接不符。")
            if (selection.get("thinkingLevel") is not None and selection["thinkingLevel"]
                    not in provider["models"][0].get("thinking", {}).get("supportedLevels", [])):
                raise ValueError("流程节点的思考档位不受当前连接支持。")
            providers[spec.id], configs[spec.id] = provider, asdict(spec)
    accepted = {method["key"] for member in members for method in member["skills"]}
    if any(key not in accepted for key in invoked):
        raise ValueError("Explicit Skill invocation must belong to this team's accepted methods")
    return {
        "executorKind": request.executor_kind,
        **({"builtin": "authoring"} if isinstance(request.source, BuiltinAuthoringTarget) else {}),
        **({"authoringTarget": authoring_target} if authoring_target else {}),
        **({"authoringMaterials": read_selected_authoring_methods(request.source.materials)}
           if isinstance(request.source, BuiltinAuthoringTarget) and request.source.materials else {}),
        "workspace": deepcopy(workspace),
        **({"members": members, "flowInput": deepcopy(request.flow_input)} if request.executor_kind == "flow"
           else {"coordinator": members[0], "members": members[1:]}),
        # Persisted by the original Mission's existing acceptance event, not
        # copied back out of the Runtime's augmented model prompt.
        "acceptedUser": {"messageId": str(request.request_id), "text": request.prompt,
                         **({"responseMaxChars": request.response_max_chars} if request.response_max_chars is not None else {}),
                         **({"attachments": attachments} if attachments else {})},
        "instructions": request.instructions, "permissionMode": request.permission_mode,
        "commandExecution": request.command_execution,
        "skillInvocations": invoked, "providers": list(providers.values()), "modelConfigs": configs,
        "tools": [tool for tool in list_builtin_tools() if tool["name"] in tool_names],
    }


def _bound_spec(binding: dict[str, Any], model_id: str) -> ModelSpec:
    if model_id not in binding["modelConfigs"]:
        raise ValueError("Model configuration was not accepted for this task")
    return ModelSpec(**binding["modelConfigs"][model_id])


def resolve_bound_provider(binding: dict[str, Any], router: LLMProviderRouter, model_id: str) -> dict[str, Any]:
    connection = resolve_runtime_connection(router, model_id, accepted_model=_bound_spec(binding, model_id))
    # The accepted provider metadata is already part of the original Mission.
    # Credential rotation is live; catalog/default changes must not rebind it.
    provider = deepcopy(next(item for item in binding["providers"] if item["id"] == model_id))
    provider["baseUrl"] = connection.base_url
    return {**provider, "apiKey": connection.api_key}


def bound_request_fields(
    binding: dict[str, Any], model_id: str, level: str | None, *,
    messages: list[dict[str, Any]] | None = None, tools: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    spec = _bound_spec(binding, model_id)
    caps = resolve_model_capabilities(spec)
    fields = reasoning_request_fields(
        api_model=caps.api_model, transport=caps.transport,
        reasoning=("disabled" if level == "off" else ("enabled" if caps.reasoning.toggle_supported else "")
                   if level is not None else spec.reasoning),
        reasoning_effort=("" if level in {"off", "high"} and not caps.reasoning.efforts_supported
                          else level if level not in {None, "off"} else spec.reasoning_effort),
        declared=spec.reasoning_capabilities,
    )
    if caps.transport == "chat_completions":
        # None instructs the SDK hook to omit the field, never to send null.
        fields["max_tokens"] = model_output_budget(spec, messages=messages, tools=tools).max_tokens
    return fields


def _bound_tool_methods(binding: dict[str, Any], expert_id: str, name: str,
                        arguments: dict[str, Any]) -> dict[str, str]:
    member = next((item for item in ([binding["coordinator"]] if binding.get("coordinator") else []) + binding["members"]
                   if item["role"]["id"] == expert_id), None)
    permitted = (name in READ_ONLY_TOOLS or (name == "apply_patch" and binding["permissionMode"] == "auto_edit")
                 or (name == "run_command" and binding.get("commandExecution") == "confirm_each_call"))
    if (member is None or not permitted or not any(tool["name"] == name for tool in binding["tools"])
            or ("toolNames" in member and name not in member["toolNames"])):
        raise ValueError("Tool or member was not accepted for this task")
    methods = {item["key"]: item["path"] for item in member["skills"]}
    if name == "read_skill":
        key = arguments.get("key")
        if key not in methods:
            raise ValueError("Skill was not accepted for this member")
        skill = next(item for item in member["skills"] if item["key"] == key)
        if skill.get("nativeRevision"):
            # The original native Host resolved and verified this revision at
            # boot. Do not rebind it through today's registry or same-name path.
            if not Path(skill["path"]).is_file():
                raise ValueError("Original accepted Skill revision is unavailable")
        else:
            resolved, path = resolve_skill_file(key)
            if path is None or resolved != key or str(path.resolve()) != methods[key]:
                raise ValueError("Selected Skill source changed; reselect its original 来源")
    return methods


def prepare_bound_tool(binding: dict[str, Any], expert_id: str, name: str,
                       arguments: dict[str, Any]) -> dict[str, Any]:
    """Resolve final input before native approval, without running tools/Hooks.

    The accepted task goal owns artifact layout; member-authored instructions
    and tool arguments cannot impersonate user intent or elevate permissions.
    """
    _bound_tool_methods(binding, expert_id, name, arguments)
    from src.permission_rules import resolve_tool_gate

    arguments = deepcopy(arguments)
    if name == "run_command":
        # The existing tool accepts one foreground command. Extra model fields
        # cannot select a cwd, enable background execution or forge call IDs.
        if set(arguments) != {"command"} or not isinstance(arguments["command"], str) or not arguments["command"].strip():
            raise ValueError("run_command requires only a non-empty command string")
        arguments["command"] = arguments["command"].strip()
        _validate_bound_workspace(binding)
    if name == "apply_patch":
        from src.apply_patch import extract_patch_paths, normalize_patch_text, parse_patch
        from src.artifact_layout import block_html_for_non_page_intent, rewrite_apply_patch_paths

        user_text = binding["acceptedUser"]["text"]
        patch = normalize_patch_text(arguments.get("patch", ""))
        parse_patch(patch)
        for path in extract_patch_paths(patch):
            blocked = block_html_for_non_page_intent(path, user_text=user_text)
            if blocked:
                raise ValueError(blocked)
        patch, _ = rewrite_apply_patch_paths(patch, user_text=user_text)
        for path in extract_patch_paths(patch):
            try:
                resolve_allowed_path(path, workspace_path=binding["workspace"]["workspace_path"])
            except WorkspaceError as error:
                raise ValueError(str(error)) from error
        arguments["patch"] = patch
    gate = resolve_tool_gate(tool_name=name, func_args=arguments,
                             permission_mode="auto_edit" if binding["permissionMode"] == "auto_edit" else "ask")
    if gate == "deny":
        raise ValueError("Error executing tool: blocked by permission rule")
    return {"arguments": arguments, "requiresApproval": name in {"apply_patch", "run_command"} or gate == "ask"}


def call_bound_tool(
    binding: dict[str, Any], expert_id: str, name: str, arguments: dict[str, Any], *,
    explicit_keys: tuple[str, ...] = (),
    check_cancelled: Callable[[], None] | None = None,
    approval_confirmed: bool = False,
    run_id: str | None = None,
    call_identity: dict[str, str] | None = None,
) -> dict[str, Any]:
    if check_cancelled is not None:
        check_cancelled()
    methods = _bound_tool_methods(binding, expert_id, name, arguments)
    if name in {"apply_patch", "run_command"} and not approval_confirmed:
        return {"text": "Error executing tool: explicit approval required before execution", "isError": True}
    if name in {"apply_patch", "run_command"}:
        # Recheck actual paths/rules after waiting. No approval cache and no
        # use of the UI's current global mode; read-only bindings stay read-only.
        arguments = prepare_bound_tool(binding, expert_id, name, arguments)["arguments"]
    if name == "run_command" and (not run_id or not isinstance(call_identity, dict)
            or any(not isinstance(call_identity.get(key), str) or not call_identity[key].strip()
                   for key in ("executionId", "invocationId", "toolCallId"))):
        raise ValueError("Command execution requires the original Host call identity")
    from src.mcp_react import _execute_tool_call
    from src.artifact_layout import bind_user_turn_text, release_user_turn_text
    from src.run_control import is_tool_failure_result
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.foreground_shell import bind_foreground_context, release_foreground_context
    from src.agent_skills import accepted_skill_files

    reads: dict[str, Any] = {}
    files_changed: list[str] = []
    workspace_path = binding["workspace"]["workspace_path"]
    # Hooks and nested tool helpers consult the original execution-local
    # workspace, not the UI's currently selected project. Never activate it.
    token = bind_effective_workspace_root(Path(workspace_path))
    user_token = bind_user_turn_text(binding["acceptedUser"]["text"])
    command_context = {"run_id": run_id, "call_identity": deepcopy(call_identity),
                       "check_cancelled": check_cancelled, "allow_background": False}
    foreground_token = bind_foreground_context(command_context) if name == "run_command" else None
    background_token = bind_bg_job_context(command_context) if name == "run_command" else None
    skill_scope = accepted_skill_files({item["key"]: item["path"]
        for member in ([binding["coordinator"]] if binding.get("coordinator") else []) + binding["members"]
        if member["role"]["id"] == expert_id for item in member["skills"] if item.get("nativeRevision")})
    try:
        with skill_scope:
            text = _execute_tool_call(
                func_name=name, func_args=arguments,
                tool_routes={name: (CLUTCH_TOOLS_SERVER_ID, name)}, clients={},
                builtin_servers={CLUTCH_TOOLS_SERVER_ID}, log_prefix="PRAGMA",
                logs=[], on_log=None, step_idx=0,
                permission_mode="auto_edit" if binding["permissionMode"] == "auto_edit" else "ask",
                approval_confirmed=approval_confirmed, files_changed=files_changed,
                workspace_path=workspace_path, check_cancelled=check_cancelled,
                skill_read=reads, skill_keys=tuple(methods),
                explicit_skill_keys=explicit_keys,
                skill_invocations=tuple(binding["skillInvocations"]),
            )
    except ValueError as error:
        # The shared executor propagates cancellation to its loop owner. This
        # native Host settles the same call as an error receipt, retaining any
        # effects already recorded rather than losing them in a port rejection.
        text = f"Error executing tool: {error}"
    finally:
        if background_token is not None:
            release_bg_job_context(background_token)
        if foreground_token is not None:
            release_foreground_context(foreground_token)
        release_user_turn_text(user_token)
        release_effective_workspace_root(token)
    if reads and name == "read_skill":
        skill = next(item for member in ([binding["coordinator"]] if binding.get("coordinator") else []) + binding["members"]
                     if member["role"]["id"] == expert_id for item in member["skills"] if item["key"] == arguments["key"])
        if skill.get("nativeRevision"):
            reads.update(nativeRevision=deepcopy(skill["nativeRevision"]))
    details = {**({"skillRead": reads} if reads else {}),
               **({"workspaceChanges" if name == "run_command" else "filesChanged": files_changed}
                  if files_changed else {})}
    return {"text": text, "isError": is_tool_failure_result(text, builtin_tool_name=name),
            **({"details": details} if details else {})}


class PragmaTaskHost:
    """One on-demand original Host process, not a member pool or scheduler."""

    def __init__(self, binding: dict[str, Any], router: LLMProviderRouter, request: TeamTaskRequest | None = None,
                 *, run_id: str | None = None, mission_id: str | None = None):
        self.binding, self.router, self.accepted = binding, router, request
        self.process: asyncio.subprocess.Process | None = None
        self.pending: dict[str, asyncio.Future] = {}
        self.tasks: set[asyncio.Task] = set()
        # Transient stdio calls only. Core remains the owner of member state.
        self.port_cancellations: dict[str, Event] = {}
        if request is None and (run_id is None or mission_id is None):
            raise ValueError("Continuation requires the original run and Mission identity")
        self.run_id = "run_" + request.request_id.hex if request is not None else run_id
        self.mission_id = mission_id
        self.failure: PragmaSourceError | None = None
        self.closing = False
        self.reader: asyncio.Task | None = None
        self.stderr_reader: asyncio.Task | None = None
        self.close_task: asyncio.Task | None = None
        self.observations: dict[str, TaskObservation] = {}
        self.continuation_submitted = False
        # Reservation prevents duplicate starts; only an accepted original
        # start/continuation makes this process a live source/command owner.
        self.ready = False

    async def _write(self, frame: dict[str, Any]) -> None:
        if self.process is None or self.process.stdin is None or self.process.returncode is not None:
            raise PragmaSourceError(503, "PRAGMA_HOST_UNAVAILABLE", "任务宿主已退出；未重新执行任务。")
        try:
            self.process.stdin.write((json.dumps(frame, ensure_ascii=False) + "\n").encode())
            await self.process.stdin.drain()
        except OSError as error:
            raise PragmaSourceError(502, "PRAGMA_HOST_TRANSPORT_FAILED", "任务宿主传输已断开；未重发任务。") from error

    def _fail(self, error: PragmaSourceError) -> None:
        self.failure = self.failure or error
        self.closing = True
        for future in self.pending.values():
            if not future.done():
                future.set_exception(self.failure)
        self._finish_observations(self.failure)

    def _finish_observations(self, error: PragmaSourceError) -> None:
        for observation in self.observations.values():
            if observation.finished:
                continue
            observation.finished = True
            if observation.queue.full():
                while not observation.queue.empty():
                    observation.queue.get_nowait()
            observation.queue.put_nowait({"kind": "error", "error": {
                "code": error.code, "message": str(error),
            }})

    def _publish_observation(self, frame: dict[str, Any]) -> None:
        if frame["runId"] != self.run_id or frame["missionId"] != self.mission_id:
            raise ValueError("Observation does not belong to this original task Host")
        event = frame["event"]
        if not isinstance(event, dict) or event.get("kind") not in {"source", "mission", "output", "execution", "done", "error"}:
            raise ValueError("Unknown original observation frame")
        observation = self.observations.get(frame["id"])
        # An in-flight original frame may arrive after its HTTP client detached.
        if observation is None or observation.finished:
            return
        if event["kind"] in {"done", "error"}:
            observation.detach_required = False
        if observation.queue.full():
            # Never await a slow HTTP subscriber here: it would also block the
            # model/tool resource replies carried by this same stdio transport.
            while not observation.queue.empty():
                observation.queue.get_nowait()
            event = {"kind": "error", "error": {
                "code": "PRAGMA_OBSERVER_TOO_SLOW",
                "message": "观察客户端未及时读取；请用最后收到的原游标重新观察。任务未停止，未补造消息。",
            }}
        observation.finished = event["kind"] in {"done", "error"}
        observation.queue.put_nowait(event)

    async def open_observation(
        self, *, after: str | None = None, invocation_id: str | None = None,
        execution_id: str | None = None,
    ) -> str:
        target = native_source_target(invocation_id, execution_id)
        if self.closing or self.mission_id is None:
            raise PragmaSourceError(409, "PRAGMA_HOST_NOT_ACTIVE", "此任务无活动观察宿主；未自动恢复任务。")
        key = str(uuid4())
        self.observations[key] = TaskObservation()
        try:
            await asyncio.wait_for(self.request("observe", {
                "id": key, "runId": self.run_id, "missionId": self.mission_id,
                **target, **({"after": after} if after is not None else {}),
            }), 30)
            return key
        except BaseException as error:
            try:
                await self.detach_observation(key)
            except (PragmaSourceError, TimeoutError, OSError) as cleanup_error:
                error.add_note(f"Original observation cleanup also failed: {cleanup_error}")
            if isinstance(error, TimeoutError):
                raise PragmaSourceError(504, "PRAGMA_OBSERVE_TIMEOUT", "原任务观察建立超时；未重发或停止任务。") from error
            raise

    async def iter_observation(self, key: str, *, idle_timeout: float | None = None) -> AsyncIterator[dict[str, Any] | None]:
        observation = self.observations[key]
        try:
            while True:
                try:
                    async with asyncio.timeout(idle_timeout):
                        event = await observation.queue.get()
                except TimeoutError:
                    # Only a disposable HTTP reader is idle. Do not detach the
                    # original subscription or manufacture task progress.
                    yield None
                    continue
                yield event
                if event["kind"] in {"done", "error"}:
                    return
        finally:
            await self.detach_observation(key)

    async def detach_observation(self, key: str) -> None:
        observation = self.observations.pop(key, None)
        if observation is None or not observation.detach_required or self.closing:
            return
        # This is a subscription close, never an interrupt/shutdown command.
        await asyncio.wait_for(self.request("unobserve", {"id": key, "missionId": self.mission_id}), 30)

    async def _reap(self) -> None:
        assert self.process is not None
        from src.foreground_shell import stop_foreground

        # SDK EOF/close is also a process boundary. Keep this Host reachable
        # until all commands it owns have really stopped, even on broken pipes.
        await asyncio.to_thread(stop_foreground, self.run_id)
        if self.process.stdin is not None:
            self.process.stdin.close()
        try:
            await asyncio.wait_for(self.process.wait(), 5)
        except TimeoutError:
            self._fail(PragmaSourceError(502, "PRAGMA_HOST_EXIT_TIMEOUT", "宿主未正常退出；已结束此进程，请核对原任务档案。"))
            if self.process.returncode is None:
                self.process.kill()
            await self.process.wait()
        # Keep a failed but live child reachable by Sidecar shutdown until it
        # has been reaped. A broken frame is not proof of process completion.
        if active_hosts.get(self.run_id) is self:
            active_hosts.pop(self.run_id)

    async def request(self, method: str, value: dict[str, Any]) -> Any:
        if self.failure:
            raise self.failure
        if method == "source" and self.closing:
            # The Host stays registered until its process has really exited.
            # A final observation may ask for the saved question in that gap.
            # Never write to the closing pipe or let HTTP cancellation kill the reader.
            assert self.reader is not None and self.process is not None
            await asyncio.shield(self.reader)
            if self.failure:
                raise self.failure
            if self.process.returncode != 0:
                raise PragmaSourceError(502, "PRAGMA_HOST_TRANSPORT_FAILED", "任务宿主异常退出，原任务状态待核对。")
            raise PragmaSourceError(503, "PRAGMA_HOST_EXITED", "任务宿主已退出；请读取原任务状态。")
        key = str(uuid4())
        future = asyncio.get_running_loop().create_future()
        self.pending[key] = future
        try:
            await self._write({"type": "request", "id": key, "method": method, "input": value})
            return await future
        finally:
            self.pending.pop(key, None)

    async def _boot(self) -> None:
        node, reader, home = _reader_paths()
        worker = reader.with_name("task-host.mjs")
        if not worker.is_file():
            raise PragmaSourceError(503, "PRAGMA_HOST_UNAVAILABLE", "运行包缺少正式任务宿主入口。")
        # Credentials travel only through an exact, scoped port reply. No
        # provider keys or user shell/extension environment enter the child.
        env = {key: os.environ[key] for key in ("HOME", "TMPDIR", "LANG", "LC_ALL", "SYSTEMROOT") if key in os.environ}
        env["PATH"] = ""
        self.process = await asyncio.create_subprocess_exec(
            str(node), str(worker), cwd=str(worker.parent.parent), env=env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE, limit=4 * 1024 * 1024,
        )
        self.reader = asyncio.create_task(self._read())
        self.stderr_reader = asyncio.create_task(self._drain_stderr())
        ready = await self.request("boot", {"pragmaHome": str(home), "binding": self.binding,
                                             "restoring": self.accepted is None})
        # Same in-process accepted binding used by both original tool ports;
        # the native Mission persists the identical revision references.
        for selected in ready.get("skillBindings", []):
            member = next(item for item in ([self.binding["coordinator"]] if self.binding.get("coordinator") else []) + self.binding["members"]
                          if item["role"]["id"] == selected["expertId"])
            member["skills"] = selected["skills"]

    async def start(self) -> dict[str, Any]:
        await self._boot()
        assert self.accepted is not None
        result = await self.request("start", {
            "requestId": str(self.accepted.request_id), "runId": self.run_id,
            "prompt": self.accepted.prompt, "title": self.accepted.title,
        })
        self.ready = True
        return result

    async def continue_task(self, command: dict[str, Any]) -> dict[str, Any]:
        await self._boot()
        self.continuation_submitted = True
        result = await self.request("resume" if command["kind"] == "respond" else "continue", {"runId": self.run_id, "command": command})
        self.ready = True
        return result

    async def _port(self, frame: dict[str, Any], cancelled: Event | None = None) -> None:
        try:
            method, value = frame["method"], frame["input"]
            if self.closing and method in {"model", "fields", "tool", "tool-prepare", "authoring-catalog"}:
                raise ValueError("Host is closing; no new model or tool operation may start")
            if method == "model":
                result = await asyncio.to_thread(resolve_bound_provider, self.binding, self.router, value["id"])
            elif method == "fields":
                result = bound_request_fields(self.binding, value["id"], value.get("level"),
                                              messages=value.get("messages"), tools=value.get("tools"))
            elif method == "authoring-catalog":
                result = await asyncio.to_thread(
                    read_authoring_bindings, self.router, describe_model=_expert_provider,
                    tool_names=TASK_TOOL_NAMES,
                )
            elif method == "tool-prepare":
                result = await asyncio.to_thread(
                    prepare_bound_tool, self.binding, value["expertId"], value["name"], value["arguments"],
                )
            elif method == "tool":
                def check_active() -> None:
                    if self.closing:
                        raise ValueError("Host is closing; no new tool operation may start")
                    if cancelled is not None and cancelled.is_set():
                        raise ValueError("Tool operation was cancelled")

                result = await asyncio.to_thread(
                    call_bound_tool, self.binding, value["expertId"], value["name"], value["arguments"],
                    explicit_keys=tuple(value["explicitSkillKeys"]),
                    check_cancelled=check_active, approval_confirmed=value.get("approvalConfirmed") is True,
                    run_id=self.run_id, call_identity=value.get("callIdentity"),
                )
            elif method == "accepted":
                from src.run_state_runtime import run_states

                record = await asyncio.to_thread(
                    register_pragma_task, self.run_id, mission_id=value["missionId"],
                    title=self.accepted.title, workspace=self.binding["workspace"],
                    active_clutch_ids=tuple(run_states),
                )
                self.mission_id = record["runtime_ref"]["missionId"]
                result = record
            else:
                raise ValueError("Unknown original Host resource port")
            reply = {"type": "port-result", "id": frame["id"], "value": result}
        except (ValueError, KeyError, RuntimeError, OSError) as error:
            reply = {"type": "port-result", "id": frame["id"],
                     "error": {"code": "YUNBAO_BINDING_FAILED", "message": str(error)}}
        finally:
            self.port_cancellations.pop(frame["id"], None)
        if cancelled is not None and cancelled.is_set() and self.process is not None and (
                self.process.returncode is not None or (self.process.stdin is not None and self.process.stdin.is_closing())):
            # A closed transport cannot accept results. During an ordinary
            # shutdown the pipe remains open for original tool settlement.
            return
        try:
            await self._write(reply)
        except PragmaSourceError as error:
            # Do not retry a port response on the same broken pipe, or leave
            # its awaiting SDK operation and subprocess orphaned.
            self._fail(error)
            await self._reap()

    async def _drain_stderr(self) -> None:
        # SDK redacts its own diagnostics; never copy raw provider errors or
        # arbitrary stderr into product chat/logs as a second fact source.
        assert self.process is not None and self.process.stderr is not None
        while await self.process.stderr.read(65536):
            pass

    async def _read(self) -> None:
        assert self.process is not None and self.process.stdout is not None
        try:
            while line := await self.process.stdout.readline():
                frame = json.loads(line)
                if frame["type"] == "reply":
                    future = self.pending.get(frame["id"])
                    if future is not None and not future.done():
                        if "error" in frame:
                            error = frame["error"]
                            status = error.get("status", 409)
                            if not isinstance(status, int) or not 400 <= status <= 599:
                                raise ValueError("Invalid original Host error status")
                            future.set_exception(PragmaSourceError(status, error["code"], error["message"]))
                        else:
                            future.set_result(frame.get("value"))
                elif frame["type"] == "port":
                    cancelled = Event() if frame["method"] == "tool" else None
                    if cancelled is not None:
                        # Register before scheduling: cancellation may be the
                        # very next frame, before the thread has even started.
                        self.port_cancellations[frame["id"]] = cancelled
                    task = asyncio.create_task(self._port(frame, cancelled))
                    self.tasks.add(task)
                    task.add_done_callback(self.tasks.discard)
                elif frame["type"] == "port-cancel":
                    cancelled = self.port_cancellations.get(frame["id"])
                    if cancelled is not None:
                        cancelled.set()
                elif frame["type"] == "execution-started":
                    if frame["missionId"] != self.mission_id:
                        raise ValueError("Execution start does not belong to this original task")
                    record = await asyncio.to_thread(get_run_record, self.run_id)
                    # A committed native run.started fact updates only the
                    # existing task-list projection, never chat or Working.
                    await asyncio.to_thread(upsert_session, {**record, "status": "running"})
                elif frame["type"] == "outcome":
                    # finishTask sends this after draining observers and before
                    # releasing stdin. Stop admitting reads before the index I/O.
                    self.closing = True
                    if self.mission_id is not None:
                        record = await asyncio.to_thread(get_run_record, self.run_id)
                        # A task-list projection only, never terminal truth.
                        status = frame["outcome"]["status"]
                        await asyncio.to_thread(upsert_session, {**record, "status": {
                            "succeeded": "completed", "input_required": "awaiting_human",
                        }.get(status, status)})
                elif frame["type"] == "observation":
                    self._publish_observation(frame)
                    # Buffered readline() may never suspend during replay.
                    # Let ready observers drain without awaiting a slow client
                    # or blocking the shared model/tool reply transport.
                    await asyncio.sleep(0)
                elif frame["type"] == "host-error":
                    error = frame["error"]
                    raise PragmaSourceError(502, error["code"], error["message"])
                else:
                    raise ValueError("Unknown Host transport frame")
        except (json.JSONDecodeError, KeyError, ValueError, OSError, PragmaSourceError) as error:
            self._fail(error if isinstance(error, PragmaSourceError) else PragmaSourceError(
                502, "PRAGMA_HOST_TRANSPORT_FAILED", "任务宿主返回无效传输数据。",
            ))
        finally:
            self.closing = True
            failure = self.failure or PragmaSourceError(503, "PRAGMA_HOST_EXITED", "任务宿主已退出；请读取原任务状态。")
            self._finish_observations(failure)
            for future in self.pending.values():
                if not future.done():
                    future.set_exception(failure)
            await self._reap()

    async def close(self) -> None:
        if self.close_task is None:
            self.close_task = asyncio.create_task(self._close())
        await asyncio.shield(self.close_task)

    async def _close(self) -> None:
        self.closing = True
        if self.process is None:
            return
        exited = None
        try:
            if self.process.returncode is None and not self.failure:
                await asyncio.wait_for(self.request("shutdown", {}), 30)
        except PragmaSourceError as error:
            if error.code != "PRAGMA_HOST_EXITED":
                raise
            # finishTask may close stdin before this cleanup request is read.
            # Accept EOF only after reaping confirms an otherwise clean exit.
            exited = error
        finally:
            await self._reap()
            if self.reader is not None:
                await self.reader
            if self.stderr_reader is not None:
                await self.stderr_reader
            if self.tasks:
                await asyncio.gather(*self.tasks)
        if exited is not None and (self.failure is not None or self.process.returncode != 0):
            raise self.failure or exited


# Process handles only. Original run_history and Mission archives own identity;
# no queue, task definitions, conversation state or credential cache lives here.
active_hosts: dict[str, PragmaTaskHost] = {}


async def read_runtime_source(
    run_id: str, invocation_id: str | None = None,
    *, execution_id: str | None = None, before_cursor: str | None = None, page_limit: int = 5,
) -> dict[str, Any]:
    """Shared live/cold read for chat and product evidence, never a recovery."""
    target = native_source_target(invocation_id, execution_id)
    task = active_hosts.get(run_id)
    if task is not None and task.ready:
        identity = await _native_identity(run_id)
        if task.mission_id != identity["runtime_ref"]["missionId"]:
            raise PragmaSourceError(409, "PRAGMA_HOST_NOT_ACTIVE", "活动宿主不属于此任务的原 Mission。")
        try:
            return await task.request("source", {
                "runId": run_id, "missionId": task.mission_id, **target,
                "pageLimit": page_limit,
                **({"beforeCursor": before_cursor} if before_cursor is not None else {}),
            })
        except PragmaSourceError as error:
            # The original owner may finish during the read. Only its normal
            # shutdown permits reading the same archive; other errors surface.
            if error.code not in {"PRAGMA_HOST_SETTLING", "PRAGMA_HOST_EXITED", "PRAGMA_HOST_UNAVAILABLE"}:
                raise
    return await read_current_source(
        run_id, invocation_id, execution_id=execution_id,
        before_cursor=before_cursor, page_limit=page_limit,
    )


async def start_team_task(request: TeamTaskRequest, router: LLMProviderRouter) -> dict[str, Any]:
    run_id = "run_" + request.request_id.hex
    if run_id in active_hosts or await asyncio.to_thread(get_run_record, run_id) is not None:
        raise PragmaSourceError(409, "TEAM_TASK_REQUEST_EXISTS", "This task request already exists; read its original identity instead of replaying execution")
    # Only this phase proves rejection before a Host or Mission can start.
    # A later ValueError/PermissionError may occur after original acceptance;
    # do not let the HTTP layer mislabel it and invite a fresh execution.
    try:
        if request.context_sources and request.source is None:
            raise ValueError("临时组合没有已保存资料位；未接受额外资料绑定。")
        if isinstance(request.source, BuiltinAuthoringTarget) and request.source.editTarget:
            snapshot = await read_workmethod_project()
            binding = await asyncio.to_thread(prepare_team_binding, request, router, project_snapshot=snapshot)
        elif request.source is None or isinstance(request.source, BuiltinAuthoringTarget):
            binding = await asyncio.to_thread(prepare_team_binding, request, router)
        elif request.executor_kind == "flow":
            snapshot = await read_flow_definition(request.source)
            binding = await asyncio.to_thread(prepare_team_binding, request, router, project_snapshot=snapshot)
            binding = await bind_saved_flow(request.source, binding, [item.model_dump() for item in request.context_sources],
                                           project_snapshot=snapshot)
        else:
            snapshot = await read_workmethod_project(request.source.revision)
            binding = await asyncio.to_thread(prepare_team_binding, request, router, project_snapshot=snapshot)
            if request.executor_kind == "expert":
                binding = await bind_saved_expert(request.source, binding, project_snapshot=snapshot)
            else:
                binding = await bind_saved_team(request.source, binding, [item.model_dump() for item in request.context_sources],
                                                project_snapshot=snapshot)
    except PermissionError as error:
        raise PragmaSourceError(403, "TEAM_SCOPE_REJECTED", str(error)) from error
    except ValueError as error:
        raise PragmaSourceError(409, "TEAM_BINDING_REJECTED", str(error)) from error
    except PragmaSourceError as error:
        raise PragmaSourceError(409, "TEAM_BINDING_REJECTED", f"所选定义未能核对，未发起任务：{error}") from error
    # Preparation yields for disk I/O. Recheck before this synchronous handle
    # reservation so two concurrent submissions cannot launch two Hosts.
    existing = await asyncio.to_thread(get_run_record, run_id)
    if run_id in active_hosts or existing is not None:
        raise PragmaSourceError(409, "TEAM_TASK_REQUEST_EXISTS", "This task request already exists; read its original identity instead of replaying execution")
    task = PragmaTaskHost(binding, router, request)
    active_hosts[run_id] = task
    try:
        receipt = await task.start()
        return {"run_id": run_id, "runtime": "pragma", "receipt": receipt}
    except BaseException as error:
        try:
            await task.close()
        except (PragmaSourceError, TimeoutError, OSError) as cleanup_error:
            error.add_note(f"Original Host cleanup also failed: {cleanup_error}")
        finally:
            active_hosts.pop(run_id, None)
        raise


async def shutdown_task_hosts() -> None:
    # Each host removes its own identity when reaped. The final lifespan pass
    # also covers requests already accepted when the server stopped listening.
    await asyncio.gather(*(host.close() for host in tuple(active_hosts.values())))


def _validate_bound_workspace(binding: dict[str, Any]) -> None:
    """Recheck the original authorized root after an approval or cold restart."""
    selected = binding["workspace"]
    workspace = next((item for item in list_workspaces()["workspaces"] if item["id"] == selected["id"]), None)
    if workspace is None or workspace["workspace_path"] != selected["workspace_path"]:
        raise PermissionError("原任务工作区已不在授权范围；未改用其他目录。")
    try:
        path = Path(selected["workspace_path"]).resolve(strict=True)
    except OSError as error:
        raise PermissionError("原任务工作区不可用；未改用其他目录。") from error
    if not path.is_dir() or str(path) != selected["workspace_path"]:
        raise PermissionError("原任务工作区来源变化；请重新核对。")


def _validate_continuation_resources(binding: dict[str, Any], router: LLMProviderRouter) -> None:
    """Saved snapshots remain immutable; present workspace/model owners authorize use."""
    _validate_bound_workspace(binding)
    for model_id in binding["modelConfigs"]:
        resolve_bound_provider(binding, router, model_id)
    for member in ([binding["coordinator"]] if binding.get("coordinator") else []) + binding["members"]:
        for skill in member["skills"]:
            if skill.get("nativeRevision"):
                # Native boot validates the stored identity and complete payload
                # before compiling or starting any model/tool operation.
                continue
            key, path = resolve_skill_file(skill["key"])
            if path is None or key != skill["key"] or str(path.resolve()) != skill["path"]:
                raise PermissionError("原任务 Skill 来源不可用或已变化；未换用其他同名技能。")


async def continue_team_task(run_id: str, request_id: str, execution_id: str, prompt: str,
                             router: LLMProviderRouter, *, response_max_chars: int | None = None,
                             attachments: list[TeamTaskAttachment] | None = None) -> dict[str, Any]:
    command = {"requestId": request_id, "kind": "send", "target": {"executionId": execution_id},
               "payload": {"kind": "send", "input": {"prompt": prompt,
                   **({"attachments": [item.model_dump(mode="json") for item in attachments]} if attachments else {}),
                   **({"responseMaxChars": response_max_chars} if response_max_chars is not None else {})}}}
    prepared = await prepare_task_continuation(run_id, command)
    return await _resume_bound_task(run_id, command, prepared, router)


async def resume_team_task_response(run_id: str, request_id: str, execution_id: str, interaction_id: str,
                                    response: dict[str, Any], router: LLMProviderRouter) -> dict[str, Any]:
    command = {"requestId": request_id, "kind": "respond",
               "target": {"executionId": execution_id, "interactionId": interaction_id},
               "payload": {"kind": "respond", "response": response}}
    prepared = await prepare_task_human_response(run_id, command)
    return await _resume_bound_task(run_id, command, prepared, router)


async def _resume_bound_task(run_id: str, command: dict[str, Any], prepared: dict[str, Any],
                            router: LLMProviderRouter) -> dict[str, Any]:
    if "existing" in prepared:
        return prepared["existing"]
    prefix = "PRAGMA_RESPONSE" if command["kind"] == "respond" else "PRAGMA_CONTINUE"
    if run_id in active_hosts:
        raise PragmaSourceError(409, f"{prefix}_TARGET_CHANGED", "上一轮宿主仍在收尾；未启动第二个宿主。")
    try:
        await asyncio.to_thread(_validate_continuation_resources, prepared["binding"], router)
        if command["kind"] == "send":
            # Validate against the saved workspace, but preserve the original
            # command payload: native receipt reconciliation hashes that input.
            # Receipt-only retries above must still work after a file is removed.
            await asyncio.to_thread(validate_task_attachments,
                [TeamTaskAttachment.model_validate(item) for item in command["payload"]["input"].get("attachments", [])],
                prepared["binding"]["workspace"]["workspace_path"])
    except ModelCredentialEndpointChangedError as error:
        raise PragmaSourceError(409, f"{prefix}_BINDING_REJECTED", str(error)) from error
    except MissingModelCredentialError as error:
        raise PragmaSourceError(409, f"{prefix}_BINDING_REJECTED",
            "原任务模型缺少可用凭据；请在模型配置中补齐后再继续。尚未启动本次执行。") from error
    except PermissionError as error:
        raise PragmaSourceError(403, f"{prefix}_SCOPE_REJECTED", str(error)) from error
    except ValueError as error:
        raise PragmaSourceError(409, f"{prefix}_BINDING_REJECTED", str(error)) from error
    # Resource checks yield; only one explicit continuation may reserve a Host.
    if run_id in active_hosts:
        raise PragmaSourceError(409, f"{prefix}_TARGET_CHANGED", "原任务已有继续请求；请核对原回执。")
    record = get_run_record(run_id)
    expected_ref = {"runtime": "pragma", "missionId": prepared["missionId"],
                    "workspacePath": prepared["binding"]["workspace"]["workspace_path"]}
    if record is None or record.get("frozen") or record.get("runtime_ref") != expected_ref:
        raise PragmaSourceError(409, f"{prefix}_TARGET_CHANGED", "原任务已删除、冻结或来源变化；未启动新的宿主。")
    command["missionId"] = prepared["missionId"]
    task = PragmaTaskHost(prepared["binding"], router, run_id=run_id, mission_id=prepared["missionId"])
    active_hosts[run_id] = task
    try:
        return await task.continue_task(command)
    except BaseException as error:
        # Once submission may have crossed the pipe, a lost HTTP reply is not
        # authority to cancel the task. Native settlement/reaping still owns it.
        rejected = isinstance(error, PragmaSourceError) and error.code == f"{prefix}_TARGET_CHANGED"
        if not task.continuation_submitted or rejected:
            try:
                await task.close()
            except (PragmaSourceError, TimeoutError, OSError) as cleanup_error:
                error.add_note(f"Original continuation Host cleanup also failed: {cleanup_error}")
            finally:
                if active_hosts.get(run_id) is task:
                    active_hosts.pop(run_id)
        raise
