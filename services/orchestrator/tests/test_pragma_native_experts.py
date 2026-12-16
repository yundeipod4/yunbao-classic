"""Original Project experts use native definitions, not a copied Agent registry."""
from copy import deepcopy

import pytest

from test_pragma_task_host import bindings


def native_snapshot():
    def resource(kind, id_, spec):
        return {"kind": kind, "metadata": {"id": id_, "name": "同名专家", "description": "Original", "tags": []}, "spec": spec}

    return {"projectId": "workmethods", "revision": 3, "resources": [
        resource("RuntimeProfile", "3" * 16, {"adapter": "pragma.runtime.profile@v1", "config": {
            "runtimeId": "cloud-pi-agent", "providerId": "connection-b", "model": "kimi-k3", "thinkingLevel": "low"}}),
        resource("Capability", "4" * 16, {"adapter": "pragma.capability.host@v1",
            "binding": "binding:yunbao.workspace-tools", "config": {"key": "workspace-tools"}}),
        resource("Capability", "5" * 16, {"adapter": "pragma.capability.host@v1",
            "binding": "binding:yunbao.skill." + "5" * 16, "config": {"key": "exact/allowed"}}),
        resource("Expert", "2" * 16, {"scope": "Evidence", "instructions": "NATIVE_BUSINESS_RULE",
            "runtime": {"ref": "runtime-profile:" + "3" * 16},
            "capabilities": [{"ref": "capability:" + "4" * 16, "kind": "tools", "tools": ["read_file", "read_skill"]},
                             {"ref": "capability:" + "5" * 16, "kind": "skill"}],
            "tools": [], "contextStores": [], "plugins": [], "toolApprovals": {}}),
    ]}


def native_request(request):
    from src.pragma_projects import SavedTeamTarget

    return request.model_copy(update={
        "source": SavedTeamTarget(projectId="workmethods", revision=3, ref="team:" + "6" * 16),
        "members": [request.members[0].model_copy(update={"expert_id": "pragma:workmethods:expert:" + "2" * 16})],
    })


async def test_native_portable_method_rules_survive_library_and_acceptance(bindings):
    from src.pragma_projects import team_library

    request, router, prepare, workspace, _ = bindings
    snapshot = native_snapshot()
    rules = {"skillUsage": {"exact/allowed": {"required": False, "when": "Check evidence", "avoid": "Do not invent"}},
             "deliverables": ["核查报告"]}
    snapshot["resources"][-1]["spec"]["yunbaoRole"] = rules
    expert = (await team_library(snapshot))["experts"][0]
    assert expert["skillUsage"] == rules["skillUsage"] and expert["deliverables"] == rules["deliverables"]
    workspace.parent.joinpath("methods/allowed/SKILL.md").unlink()
    # Only the native member consumes this method in this test.
    selected = type(request).model_validate({**request.model_dump(), "executor_kind": "expert", "members": [],
        "source": {"projectId": "workmethods", "revision": 3, "ref": "expert:" + "2" * 16},
        "coordinator": {"expert_id": expert["id"], "model_id": "connection-b"}})
    accepted = prepare(selected, router, project_snapshot=snapshot)["coordinator"]
    assert accepted["skills"] == []
    assert accepted["role"]["markdownDoc"] == "NATIVE_BUSINESS_RULE"
    assert "Check evidence" in accepted["instructions"] and "Do not invent" in accepted["instructions"]
    assert "optional, unavailable" in accepted["instructions"]
    rules["skillUsage"]["exact/allowed"]["required"] = True
    with pytest.raises(ValueError, match="unavailable"):
        prepare(selected, router, project_snapshot=snapshot)
    snapshot["resources"][-1]["spec"]["yunbaoRole"] = {"future": True}
    with pytest.raises(ValueError, match="unavailable"):
        prepare(selected, router, project_snapshot=snapshot)


async def test_single_native_expert_keeps_original_identity_without_a_team(bindings):
    from src.pragma_projects import bind_saved_expert

    request, router, prepare, _, _ = bindings
    source = {"projectId": "workmethods", "revision": 3, "ref": "expert:" + "2" * 16}
    selected = type(request).model_validate({**request.model_dump(), "executor_kind": "expert",
        "coordinator": {"expert_id": "pragma:workmethods:" + source["ref"], "model_id": "connection-b"},
        "members": [], "source": source})
    binding = prepare(selected, router, project_snapshot=native_snapshot())
    bound = await bind_saved_expert(selected.source, binding, project_snapshot=native_snapshot())
    assert bound["executorKind"] == "expert" and bound["members"] == []
    assert bound["project"] == source
    assert bound["coordinator"]["role"]["markdownDoc"] == "NATIVE_BUSINESS_RULE"
    assert bound["coordinator"]["modelSelection"]["thinkingLevel"] == "low"
    assert bound["coordinator"]["toolNames"] == ["read_file", "read_skill"]
    assert [item["key"] for item in bound["coordinator"]["skills"]] == ["exact/allowed"]
    for changed in [{**source, "ref": "expert:" + "1" * 16}, {**source, "revision": 4}]:
        with pytest.raises(ValueError):
            await bind_saved_expert(type(selected.source)(**changed), binding, project_snapshot=native_snapshot())


@pytest.mark.parametrize("portable_suffix", [True, False])
def test_native_generated_portable_suffix_is_replaced_without_rewriting_authored_prose(bindings, portable_suffix):
    from src.agent_skills import compose_expert_skill_usage

    request, router, prepare, _, _ = bindings
    snapshot = native_snapshot()
    usage = {"exact/allowed": {"required": True, "when": "Check evidence", "avoid": "Do not invent"}}
    spec = snapshot["resources"][-1]["spec"]
    spec["yunbaoRole"] = {"skillUsage": usage}
    portable = compose_expert_skill_usage({"skills": ["exact/allowed"], "skillUsage": usage}, portable=True)
    prose = "AUTHORED_RULE\n## Expert methods\nKeep this authored explanation."
    spec["instructions"] = prose + ("\n" + portable if portable_suffix else "")
    selected = type(request).model_validate({**request.model_dump(), "executor_kind": "expert", "members": [],
        "source": {"projectId": "workmethods", "revision": 3, "ref": "expert:" + "2" * 16},
        "coordinator": {"expert_id": "pragma:workmethods:expert:" + "2" * 16, "model_id": "connection-b"}})
    before = deepcopy(snapshot)
    member = prepare(selected, router, project_snapshot=snapshot)["coordinator"]
    assert snapshot == before and member["role"]["markdownDoc"] == spec["instructions"]
    assert member["instructions"].startswith(prose)
    assert member["instructions"].count("Check evidence") == 1
    assert "required, available" in member["instructions"]
    assert "requires binding in the target environment" not in member["instructions"]


@pytest.mark.parametrize("change", [
    {"members": [{"expert_id": "member", "model_id": "connection-b"}]},
    {"instructions": "Silently inject team rules"},
    {"context_sources": [{"ref": "context-store:" + "3" * 16, "path": "evidence.txt"}]},
    {"source": None},
    {"source": {"projectId": "workmethods", "revision": 3, "ref": "team:" + "6" * 16}},
    {"executor_kind": "team"},
])
def test_single_expert_cannot_disguise_team_configuration(bindings, change):
    request, *_ = bindings
    values = {**request.model_dump(), "executor_kind": "expert", "members": [],
              "source": {"projectId": "workmethods", "revision": 3, "ref": "expert:" + "2" * 16}}
    with pytest.raises(ValueError):
        type(request).model_validate({**values, **change})


async def test_library_reads_native_definitions_and_model_source_without_legacy_copy(bindings):
    from src.agent_storage import bind_pragma_resource_id, list_agents
    from src.pragma_projects import team_library

    bind_pragma_resource_id("lead", "1" * 16)
    bind_pragma_resource_id("member", "2" * 16)  # Same ref: the Project owns it.
    before = deepcopy(list_agents())
    snapshot = native_snapshot()
    snapshot["resources"][0]["spec"]["config"]["privateToken"] = "DO_NOT_EXPOSE_PROFILE_CONFIG"
    snapshot["resources"].append({"kind": "ExpertTeam", "metadata": {"id": "6" * 16, "name": "Mixed"}, "spec": {
        "coordinator": {"ref": "expert:" + "1" * 16}, "members": [{"ref": "expert:" + "2" * 16}],
        "delegation": {"permissions": {"spawn": {}, "interact": {}}, "maxConcurrency": 4, "maxDepth": 3},
        "contextStores": [], "instructions": "Read together"}})
    projected = await team_library(snapshot)
    expert = projected["experts"][0]
    assert expert["id"] == "pragma:workmethods:expert:" + "2" * 16
    assert expert["projectSource"] == {"projectId": "workmethods", "revision": 3, "ref": "expert:" + "2" * 16}
    assert expert["runtime"] == {"ref": "runtime-profile:" + "3" * 16, "runtimeId": "cloud-pi-agent",
                                  "providerId": "connection-b", "model": "kimi-k3", "thinkingLevel": "low"}
    assert expert["markdownDoc"] == "NATIVE_BUSINESS_RULE"
    assert expert["skills"] == ["exact/allowed"] and expert["configurationIssue"] is None
    assert projected["teams"][0]["memberIds"] == [expert["id"]]
    assert projected["teams"][0]["missingRefs"] == []
    assert "DO_NOT_EXPOSE_PROFILE_CONFIG" not in str(projected)
    assert list_agents() == before

    # An existing definition with an unavailable Runtime is not a missing role.
    snapshot["resources"][0]["spec"]["config"]["runtimeId"] = "not-configured"
    unavailable = await team_library(snapshot)
    assert unavailable["experts"][0]["configurationIssue"]
    assert unavailable["teams"][0]["missingRefs"] == []
    assert unavailable["teams"][0]["memberIds"] == [expert["id"]]


def test_native_expert_acceptance_retains_source_model_and_scoped_methods_without_copy(bindings):
    from src.agent_storage import list_agents
    from src.pragma_task_host import prepare_bound_tool

    request, router, prepare, _, _ = bindings
    before = deepcopy(list_agents())
    snapshot = native_snapshot()
    original = deepcopy(snapshot)
    accepted = prepare(native_request(request), router, project_snapshot=snapshot)
    member = accepted["members"][0]
    assert member["role"]["markdownDoc"] == "NATIVE_BUSINESS_RULE"
    assert member["role"]["projectSource"] == {"projectId": "workmethods", "revision": 3, "ref": "expert:" + "2" * 16}
    assert member["modelSelection"] == {"model": {"providerId": "connection-b", "modelId": "kimi-k3"}, "thinkingLevel": "low"}
    assert [item["key"] for item in member["skills"]] == ["exact/allowed"]
    assert member["toolNames"] == ["read_file", "read_skill"]
    assert prepare_bound_tool(accepted, member["role"]["id"], "read_file", {"path": "test.txt"})["arguments"] == {"path": "test.txt"}
    with pytest.raises(ValueError, match="not accepted"):
        prepare_bound_tool(accepted, member["role"]["id"], "list_dir", {"path": "."})
    assert list_agents() == before and snapshot == original
    assert "LOCAL_TEST_CREDENTIAL" not in str(accepted)


@pytest.mark.parametrize("case", ["model", "api-model", "runtime", "thinking", "revision", "skill", "binding", "tool", "missing", "no-source"])
def test_native_binding_failures_do_not_substitute_legacy_role_or_broaden_scope(bindings, case):
    request, router, prepare, _, _ = bindings
    request = native_request(request)
    snapshot = native_snapshot()
    if case == "model":
        request.members[0].model_id = "connection-a"
    elif case == "api-model":
        snapshot["resources"][0]["spec"]["config"]["model"] = "not-the-selected-api-model"
    elif case == "runtime":
        snapshot["resources"][0]["spec"]["config"]["runtimeId"] = "unconfigured-runtime"
    elif case == "thinking":
        snapshot["resources"][0]["spec"]["config"]["thinkingLevel"] = "not-supported"
    elif case == "revision":
        snapshot["revision"] = 4
    elif case == "skill":
        request.members[0].skill_keys = []
    elif case == "binding":
        snapshot["resources"][1]["spec"]["binding"] = "binding:unconfigured"
    elif case == "tool":
        snapshot["resources"][-1]["spec"]["capabilities"][0]["tools"].append("unconfigured_tool")
    elif case == "missing":
        snapshot["resources"].pop()
    elif case == "no-source":
        request.source = None
    with pytest.raises(ValueError):
        prepare(request, router, project_snapshot=snapshot)


def test_native_member_permission_intersects_task_scope_and_exact_skill_source(bindings):
    from src.pragma_task_host import prepare_bound_tool

    request, router, prepare, workspace, _ = bindings
    snapshot = native_snapshot()
    snapshot["resources"][-1]["spec"]["capabilities"][0]["tools"].append("apply_patch")
    accepted = prepare(native_request(request), router, project_snapshot=snapshot)
    member = accepted["members"][0]
    assert "apply_patch" not in member["toolNames"]
    with pytest.raises(ValueError):
        prepare_bound_tool(accepted, member["role"]["id"], "apply_patch", {"patch": "anything"})
    workspace.parent.joinpath("methods/allowed/SKILL.md").unlink()
    with pytest.raises(ValueError, match="Skill"):
        prepare(native_request(request), router, project_snapshot=snapshot)


def test_native_capability_without_tool_selection_does_not_grant_implicit_tools(bindings):
    from src.pragma_task_host import prepare_bound_tool

    request, router, prepare, _, _ = bindings
    snapshot = native_snapshot()
    del snapshot["resources"][-1]["spec"]["capabilities"][0]["tools"]
    accepted = prepare(native_request(request), router, project_snapshot=snapshot)
    member = accepted["members"][0]
    assert member["toolNames"] == []
    with pytest.raises(ValueError, match="not accepted"):
        prepare_bound_tool(accepted, member["role"]["id"], "read_file", {"path": "test.txt"})


def test_native_members_can_share_connection_without_sharing_thinking_choice(bindings):
    from src.pragma_task_host import bound_request_fields

    request, router, prepare, _, _ = bindings
    request = native_request(request)
    snapshot = native_snapshot()
    runtime = deepcopy(snapshot["resources"][0])
    runtime["metadata"]["id"] = "7" * 16
    runtime["spec"]["config"]["thinkingLevel"] = "high"
    coordinator = deepcopy(snapshot["resources"][-1])
    coordinator["metadata"]["id"] = "1" * 16
    coordinator["spec"]["runtime"]["ref"] = "runtime-profile:" + "7" * 16
    snapshot["resources"].extend([runtime, coordinator])
    request.coordinator = request.members[0].model_copy(update={"expert_id": "pragma:workmethods:expert:" + "1" * 16})
    accepted = prepare(request, router, project_snapshot=snapshot)
    assert len(accepted["providers"]) == 1
    assert accepted["coordinator"]["modelSelection"]["thinkingLevel"] == "high"
    assert accepted["members"][0]["modelSelection"]["thinkingLevel"] == "low"
    assert bound_request_fields(accepted, "connection-b", "high") == {"reasoning_effort": "high", "max_tokens": 1048576}
    assert bound_request_fields(accepted, "connection-b", "low") == {"reasoning_effort": "low", "max_tokens": 1048576}
    assert router._models["connection-b"].reasoning_effort == ""


async def test_native_mismatch_is_rejected_before_host_and_legacy_collision_cannot_shadow_project(bindings, monkeypatch):
    from src import pragma_task_host, pragma_projects
    from src.agent_storage import bind_pragma_resource_id
    from src.pragma_source import PragmaSourceError

    request, router, prepare, _, _ = bindings
    selected = native_request(request)
    snapshot = native_snapshot()
    bind_pragma_resource_id("lead", "1" * 16)
    bind_pragma_resource_id("member", "2" * 16)
    snapshot["resources"].append({"kind": "ExpertTeam", "metadata": {"id": "6" * 16}, "spec": {
        "coordinator": {"ref": "expert:" + "1" * 16}, "members": [{"ref": "expert:" + "2" * 16}],
        "contextStores": [], "instructions": ""}})

    async def read(revision):
        assert revision == 3
        return snapshot

    monkeypatch.setattr(pragma_task_host, "read_workmethod_project", read)
    monkeypatch.setattr(pragma_task_host, "PragmaTaskHost", lambda *_: pytest.fail("Rejected binding started a Host"))
    selected.members[0].model_id = "connection-a"
    with pytest.raises(PragmaSourceError) as failure:
        await pragma_task_host.start_team_task(selected, router)
    assert failure.value.code == "TEAM_BINDING_REJECTED"
    assert "run_" + selected.request_id.hex not in pragma_task_host.active_hosts
    # Compiler gives local Project definitions priority, so accepting a legacy
    # snapshot with the same native ID would present false model/tool evidence.
    legacy = prepare(request, router)
    with pytest.raises(ValueError, match="来源"):
        await pragma_projects.bind_saved_team(selected.source, legacy, project_snapshot=snapshot)
