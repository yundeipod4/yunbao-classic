"""Team library uses the production API and exact packaged SDK, no real models."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

from src.agent_storage import (
    AgentConflictError, bind_pragma_resource_id, get_agent_by_id, list_agents,
    save_agent, save_agents,
)
from src.pragma_projects import SaveExpertTeam, SavedTeamTarget, bind_saved_team, save_expert_team, team_library
from test_pragma_task_host import bindings


def test_native_role_identity_is_optional_stable_unique_and_not_copied(bindings):
    request, router, prepare, _, _ = bindings
    original = get_agent_by_id("member")
    assert "pragmaResourceId" not in original
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda id_: bind_pragma_resource_id("member", id_), ["1" * 16, "2" * 16]))
    assert results[0] == results[1]
    bound = get_agent_by_id("member")
    assert {key: value for key, value in bound.items() if key != "pragmaResourceId"} == original
    assert prepare(request, router)["members"][0]["role"]["pragmaResourceId"] == bound["pragmaResourceId"]
    edited = save_agent({**bound, "name": "Edited name"}, bound)
    for bad in [{**edited, "pragmaResourceId": None}, {**edited, "pragmaResourceId": "3" * 16},
                {**edited, "id": "copied-role"}]:
        with pytest.raises(AgentConflictError):
            save_agent(bad, None if bad["id"] != edited["id"] else edited)
    copied = {key: value for key, value in edited.items() if key != "pragmaResourceId"}
    assert "pragmaResourceId" not in save_agent({**copied, "id": "proper-copy"}, None)
    stale = [{key: value for key, value in agent.items() if key != "pragmaResourceId"} for agent in list_agents()]
    with pytest.raises(AgentConflictError):
        save_agents(stale)


@pytest.mark.parametrize("invalid", ["old-agent-with-dashes", "i" * 16, "A" * 16, "1" * 15, 17])
def test_native_identity_rejects_non_sdk_ids(bindings, invalid):
    role = get_agent_by_id("member")
    with pytest.raises(ValueError):
        save_agent({**role, "pragmaResourceId": invalid}, role)


@pytest.fixture
def native_project(bindings, monkeypatch, tmp_path):
    import os
    from pathlib import Path

    bundle = os.environ.get("YUNBAO_TEST_PRAGMA_BUNDLE")
    if not bundle:
        pytest.skip("Supply the explicit candidate bundle for native Project tests")
    assert Path(bundle, "host/project-command.mjs").is_file()
    monkeypatch.setenv("YUNBAO_PRAGMA_BUNDLE", bundle)
    home = tmp_path / "native-project"
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(home))
    return bindings, home


def new_team(**values):
    return SaveExpertTeam(**{"publication_id": uuid4(), "base_revision": 0, "name": "证据核查团队",
                            "description": "Read and review", "coordinator_id": "lead", "member_ids": ["member"],
                            "instructions": "Read evidence, then review together.", **values})


async def create_native_fixture(native_project, *, external_coordinator=None, catalog_bindings=None, flow_source=False, flow_execution=False, node_only=False, browser_fields=False, flow_collaboration=False, flow_rework=False, bundle_permissions=False, bundle_rules=False, bundle_mixed=False, bundle_duplicate_skill=False, bundle_opaque_role=False, command_tools=False, example_prompts=None):
    """The real authoring port creates definitions; directory tests never synthesize storage."""
    import asyncio
    import json
    import os
    from pathlib import Path

    bindings_, home = native_project
    bundle = os.environ["YUNBAO_PRAGMA_BUNDLE"]
    fixture = Path(__file__).resolve().parents[3] / "scripts/tests/fixtures/pragma/native-expert-project.mjs"
    process = await asyncio.create_subprocess_exec(str(Path(bundle, "bin/node")), str(fixture),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    stdout, stderr = await process.communicate(json.dumps({"bundle": bundle, "pragmaHome": str(home),
        "workspace": str(bindings_[3]), "externalCoordinator": external_coordinator, "flowSource": flow_source,
        "flowExecution": flow_execution, "nodeOnly": node_only, "browserFields": browser_fields,
        "flowCollaboration": flow_collaboration,
        "commandTools": command_tools,
        **({"examplePrompts": example_prompts} if example_prompts is not None else {}),
        "bundlePermissions": bundle_permissions,
        "bundleRules": bundle_rules,
        "bundleMixed": bundle_mixed,
        "bundleDuplicateSkill": bundle_duplicate_skill,
        "bundleOpaqueRole": bundle_opaque_role,
        "flowRework": flow_rework,
        **({"bindings": catalog_bindings} if catalog_bindings is not None else {}),
        "models": [{"providerId": "connection-a", "model": "kimi-k3"},
                   {"providerId": "connection-b", "model": "kimi-k3", "thinkingLevel": "low"}]}).encode())
    assert process.returncode == 0, stderr.decode()
    return json.loads(stdout)


async def test_create_first_expert_publishes_selected_dependencies_only_and_replays(native_project):
    from src.pragma_expert_editor import CreateProjectExpert, new_project_expert
    from src.pragma_projects import read_workmethod_project
    from src.pragma_source import PragmaSourceError

    (_, router, *_), _home = native_project
    options = await new_project_expert(router)
    assert options["revision"] == 0 and (await read_workmethod_project())["resources"] == []
    profile = next(iter(options["profiles"]))
    request = CreateProjectExpert(revision=0, publication_id=uuid4(), tools=[], changes={
        "name": "科研顾问", "description": "核查科研环境", "scope": "算力与环境", "instructions": "优先核对材料",
        "runtimeRef": profile,
    })
    with pytest.raises(PragmaSourceError):
        await new_project_expert(router, request.model_copy(update={"tools": ["unregistered"]}))
    assert (await read_workmethod_project())["revision"] == 0
    saved = await new_project_expert(router, request)
    assert saved["revision"] == 1 and saved["experts"][0]["projectSource"]["ref"] == saved["savedRef"]
    assert {r["kind"] for r in (await read_workmethod_project())["resources"]} == {"Expert", "RuntimeProfile"}
    assert (await new_project_expert(router, request))["savedRef"] == saved["savedRef"]
    with pytest.raises(PragmaSourceError) as conflict:
        await new_project_expert(router, request.model_copy(update={"changes": {**request.changes, "name": "另一份"}}))
    assert conflict.value.status == 409 and (await read_workmethod_project())["revision"] == 1
    # Two open forms can publish different experts against the same exact profile.
    other = await new_project_expert(router, request.model_copy(update={
        "publication_id": uuid4(), "changes": {**request.changes, "name": "材料核查专家"},
    }))
    assert other["revision"] == 2 and other["savedRef"] != saved["savedRef"]
    resources = (await read_workmethod_project())["resources"]
    assert [r["kind"] for r in resources].count("RuntimeProfile") == 1


async def test_manual_native_expert_publication_preserves_identity_dependencies_and_old_revision(native_project):
    from src.pragma_expert_editor import SaveProjectExpert, expert_options, save_project_expert
    from src.pragma_projects import SavedExpertTarget, project_expert_binding, read_workmethod_project
    from src.pragma_source import PragmaSourceError

    native = await create_native_fixture(native_project, bundle_rules=True)
    base = native["snapshot"]
    source = SavedExpertTarget(projectId=base["projectId"], revision=base["revision"], ref=native["refs"]["member"])
    options = await expert_options(source)
    manual_ref = next(ref for ref, skill in options["skills"].items() if skill["key"] == "exact/manual")
    profile_ref = next(ref for ref, profile in options["profiles"].items() if profile["connection"] == "connection-a")
    original_agents = list_agents()
    request = SaveProjectExpert(**source.model_dump(), publication_id=uuid4(), changes={
        "runtimeRef": profile_ref, "methods": {manual_ref: {"required": False, "when": "仅按请求"}},
        "description": "核验科研材料", "instructions": "按资料核查。", "deliverables": ["核验记录"],
        "examplePrompts": ["核对训练环境"], "avatar": "yunbao-form:f_02",
    })
    saved = await save_project_expert(request)
    assert saved["savedRef"] == source.ref and saved["revision"] == base["revision"] + 1
    expert = next(item for item in saved["experts"] if item["projectSource"]["ref"] == source.ref)
    assert expert["description"] == "核验科研材料" and expert["markdownDoc"] == "按资料核查。"
    assert expert["runtime"]["providerId"] == "connection-a" and expert["configurationIssue"] is None
    assert expert["skills"] == ["exact/manual"] and expert["skillUsage"]["exact/manual"]["when"] == "仅按请求"
    assert expert["deliverables"] == ["核验记录"]
    assert expert["examplePrompts"] == ["核对训练环境"] and expert["avatar"] == "yunbao-form:f_02"
    old = await read_workmethod_project(source.revision)
    head = await read_workmethod_project()
    def others(snapshot):
        return [item for item in snapshot["resources"] if item["metadata"]["id"] != source.ref.removeprefix("expert:")]

    assert others(old) == others(head)
    assert project_expert_binding(old, expert["id"])["runtime"]["providerId"] == "connection-b"
    assert project_expert_binding(old, expert["id"])["tools"] == project_expert_binding(head, expert["id"])["tools"]
    assert not (native_project[1] / "data/missions").exists() and list_agents() == original_agents
    assert (await save_project_expert(request))["revision"] == saved["revision"]
    for publication in [request.publication_id, uuid4()]:
        with pytest.raises(PragmaSourceError) as conflict:
            await save_project_expert(request.model_copy(update={"publication_id": publication, "changes": {"name": "另一稿"}}))
        assert conflict.value.status == 409
    assert (await read_workmethod_project())["revision"] == saved["revision"]


async def test_flow_preparation_reads_exact_native_closure_without_role_or_task_writes(native_project):
    from src.pragma_projects import SavedFlowTarget, read_flow_definition, read_workmethod_project
    from src.pragma_source import PragmaSourceError

    before_agents = list_agents()
    native = await create_native_fixture(native_project, flow_source=True)
    target = SavedFlowTarget(projectId="workmethods", revision=native["snapshot"]["revision"], ref=native["refs"]["flow"])
    selected = await read_flow_definition(target)
    assert selected["projectId"] == target.projectId and selected["revision"] == target.revision
    assert selected["ref"] == target.ref and selected["externalRefs"] == []
    resources = selected["resources"]
    assert {item["kind"] for item in resources} == {"Flow", "ExpertTeam", "Expert", "RuntimeProfile", "Capability"}
    flow = next(item for item in resources if item["kind"] == "Flow")
    assert flow["spec"]["input"]["schema"]["required"] == ["goal"]
    assert flow["spec"]["graph"]["steps"]["review"]["human"]["selectionMode"] == "single"
    assert [item["spec"]["instructions"] for item in resources if item["kind"] == "Expert"] == [
        item["spec"]["instructions"] for item in native["snapshot"]["resources"] if item["kind"] == "Expert"]
    assert list_agents() == before_agents
    assert not (native_project[1] / "data/missions").exists()
    assert (await read_workmethod_project())["revision"] == target.revision
    with pytest.raises(PragmaSourceError) as missing:
        await read_flow_definition(target.model_copy(update={"revision": 999}))
    assert missing.value.status == 409 and missing.value.code == "PROJECT_REVISION_MISSING"
    for invalid in [{"projectId": "another"}, {"revision": 0}, {"ref": native["refs"]["team"]}]:
        with pytest.raises(ValueError):
            SavedFlowTarget.model_validate({**target.model_dump(), **invalid})


@pytest.mark.parametrize("node_only", [False, True])
async def test_flow_directory_and_source_api_keep_original_revision_and_closure(native_project, node_only):
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from src.routes.expert_teams import router
    from src.pragma_projects import read_flow_definition, SavedFlowTarget
    from src.pragma_task_host import active_hosts

    native = await create_native_fixture(native_project, flow_source=True, node_only=node_only)
    before_agents = list_agents()
    before_hosts = dict(active_hosts)
    target = {"projectId": "workmethods", "revision": native["snapshot"]["revision"], "ref": native["refs"]["flow"]}
    app = FastAPI()
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        library = await client.get("/api/expert-teams/library")
        assert library.status_code == 200, library.text
        flows = library.json()["flows"]
        selected = next(flow for flow in flows if flow["source"] == target)
        original = next(resource for resource in native["snapshot"]["resources"]
                        if resource["kind"] == "Flow" and "flow:" + resource["metadata"]["id"] == target["ref"])
        assert selected["name"] == original["metadata"]["name"]
        assert "coordinatorId" not in selected and "model" not in selected
        response = await client.post("/api/expert-teams/flow-source", json=target)
        assert response.status_code == 200, response.text
        decoded = response.json()
        preparation = decoded.pop("preparation")
        assert decoded == await read_flow_definition(SavedFlowTarget(**target))
        assert preparation["name"] == original["metadata"]["name"]
        assert preparation["inputSchema"] == original["spec"]["input"]["schema"]
        local_ids = {f"pragma:workmethods:expert:{item['metadata']['id']}" for item in decoded["resources"] if item["kind"] == "Expert"}
        assert {item["expertId"] for item in preparation["participants"] if item["native"]} == local_ids
        profiles = {"runtime-profile:" + item["metadata"]["id"]: item["spec"]["config"]
                    for item in decoded["resources"] if item["kind"] == "RuntimeProfile"}
        for item in preparation["participants"]:
            if not item["native"]:
                continue
            expert = next(value for value in decoded["resources"] if value["kind"] == "Expert"
                          and item["expertId"] == "pragma:workmethods:expert:" + value["metadata"]["id"])
            profile = profiles.get(expert["spec"].get("runtime", {}).get("ref"))
            assert item["modelId"] == (profile["providerId"] if profile and profile.get("model") else None)
        resources = response.json()["resources"]
        assert any(item["kind"] == "Flow" and "input" in item["spec"] for item in resources)
        assert list_agents() == before_agents
        assert active_hosts == before_hosts
        assert not (native_project[1] / "data/missions").exists()
        # Later Project changes cannot silently replace the selected revision.
        await save_expert_team(new_team(base_revision=target["revision"]))
        after_save_agents = list_agents()
        exact = await client.post("/api/expert-teams/flow-source", json=target)
        assert exact.json() == response.json()
        historical = await client.get(f"/api/expert-teams/library?revision={target['revision']}")
        assert historical.json()["flows"] == flows
        for invalid in [{"ref": native["refs"]["team"]}, {"projectId": "another"}, {"revision": 0}, {"extra": True}]:
            rejected = await client.post("/api/expert-teams/flow-source", json={**target, **invalid})
            assert rejected.status_code == 422, rejected.text
        missing = await client.post("/api/expert-teams/flow-source", json={**target, "revision": 999})
        assert missing.status_code == 409 and missing.json()["detail"]["code"] == "PROJECT_REVISION_MISSING"
    assert active_hosts == before_hosts
    assert list_agents() == after_save_agents
    assert not (native_project[1] / "data/missions").exists()


async def test_native_team_library_edit_copy_replay_and_revision_reader(native_project):
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from src.routes.expert_teams import router

    before = list_agents()
    native = await create_native_fixture(native_project)
    app = FastAPI()
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/expert-teams/library")
        assert response.status_code == 200, response.text
        original = response.json()
        team = original["teams"][0]
        assert team["missingRefs"] == [] and len(original["experts"]) == 2
        assert team["coordinatorId"] == "pragma:workmethods:" + native["refs"]["lead"]
        assert team["memberIds"] == ["pragma:workmethods:" + native["refs"]["member"]]
        body = new_team(base_revision=1, ref=team["source"]["ref"], name="Edited native team",
            coordinator_id=team["coordinatorId"], member_ids=team["memberIds"])
        saved = await client.post("/api/expert-teams/library", json=body.model_dump(mode="json"))
        assert saved.status_code == 200, saved.text
        assert saved.json()["revision"] == 2
        replay = await client.post("/api/expert-teams/library", json=body.model_dump(mode="json"))
        assert replay.json() == saved.json()
        copied = await save_expert_team(body.model_copy(update={"publication_id": uuid4(), "base_revision": 2,
            "ref": None, "copy_from": team["source"]["ref"], "name": "Native team copy"}))
        assert copied["revision"] == 3 and len(copied["teams"]) == 2
        assert copied["savedRef"] != team["source"]["ref"]
        old = await client.get("/api/expert-teams/library?revision=1")
        assert old.json() == original
        assert (await client.get("/api/expert-teams/library?revision=-1")).status_code == 422
        assert all(item["projectSource"]["revision"] == 3 for item in copied["experts"])
        assert [item["runtime"] for item in copied["experts"]] == [item["runtime"] for item in original["experts"]]
    assert list_agents() == before, "Native directory/save/copy must not copy definitions into Agents"


async def test_mixed_team_repairs_only_missing_legacy_slot_to_native_expert(native_project):
    from src.agent_storage import delete_agent

    bind_pragma_resource_id("lead", "6" * 16)
    native = await create_native_fixture(native_project, external_coordinator="expert:" + "6" * 16)
    delete_agent("lead", get_agent_by_id("lead"))
    before = list_agents()
    original = (await team_library())["teams"][0]
    assert original["missingRefs"] == ["expert:" + "6" * 16]
    coordinator = "pragma:workmethods:" + native["refs"]["lead"]
    request = new_team(base_revision=1, ref=original["source"]["ref"], name=original["name"],
        description=original["description"], instructions=original["instructions"],
        coordinator_id=coordinator, member_ids=original["memberIds"],
        repair_refs={"expert:" + "6" * 16: coordinator})
    repaired = await save_expert_team(request)
    assert repaired["teams"][0]["missingRefs"] == []
    assert repaired["teams"][0]["roleRefs"] == {"coordinator": native["refs"]["lead"], "members": [native["refs"]["member"]]}
    assert (await save_expert_team(request)) == repaired
    assert list_agents() == before


async def test_save_rejects_legacy_identity_that_would_resolve_to_native_definition(native_project):
    from src.pragma_source import PragmaSourceError

    native = await create_native_fixture(native_project)
    bind_pragma_resource_id("lead", native["refs"]["lead"].removeprefix("expert:"))
    before = list_agents()
    with pytest.raises(PragmaSourceError) as rejected:
        await save_expert_team(new_team(base_revision=1, coordinator_id="lead",
            member_ids=["pragma:workmethods:" + native["refs"]["member"]]))
    assert rejected.value.code == "TEAM_REFERENCE_CONFLICT"
    assert list_agents() == before
    assert (await team_library())["revision"] == 1


def test_saved_team_matches_native_metadata_and_optional_instructions():
    assert new_team(instructions="  ").instructions == ""
    with pytest.raises(ValueError):
        new_team(description="  ")
    with pytest.raises(ValueError):
        new_team(name="x" * 51)


@pytest.mark.parametrize("mode", ["all", "whitelist", "blacklist"])
async def test_team_context_scope_projection_uses_exact_existing_product_roles(bindings, mode):
    bind_pragma_resource_id("lead", "1" * 16)
    bind_pragma_resource_id("member", "2" * 16)
    snapshot = {"projectId": "workmethods", "revision": 2, "resources": [{
        "kind": "ExpertTeam", "metadata": {"id": "3" * 16, "name": "Visible material"}, "spec": {
            "coordinator": {"ref": "expert:" + "1" * 16}, "members": [{"ref": "expert:" + "2" * 16}],
            "delegation": {"permissions": {"spawn": {"2" * 16: ["1" * 16]}, "interact": {}},
                           "maxConcurrency": 3, "maxDepth": 4},
            "contextStores": [{"ref": "context-store:" + "4" * 16, "namespace": "rules", "required": True,
                               "visibility": {"mode": mode, **({"expertIds": ["2" * 16]} if mode != "all" else {})}}],
        },
    }]}
    projected = (await team_library(snapshot))["teams"][0]
    assert projected["collaboration"] == {"spawn": {"member": ["lead"]}, "interact": {},
                                           "maxConcurrency": 3, "maxDepth": 4}
    assert projected["contextVisibility"] == [{"ref": "context-store:" + "4" * 16, "namespace": "rules",
                                                "required": True, "mode": mode, "expertIds": ["member"] if mode != "all" else []}]
    reference_view = {
        "maxConcurrency": 3, "maxDepth": 4,
        "spawnRefs": {"expert:" + "2" * 16: ["expert:" + "1" * 16]}, "interactRefs": {},
        "contexts": [{"ref": "context-store:" + "4" * 16, "namespace": "rules", "required": True,
                      "name": None, "kind": "unavailable", "mode": mode,
                      "expertRefs": ["expert:" + "2" * 16] if mode != "all" else []}],
    }
    assert projected["referenceView"] == reference_view
    from src.agent_storage import delete_agent
    delete_agent("member", get_agent_by_id("member"))
    unavailable = (await team_library(snapshot))["teams"][0]
    assert unavailable["missingRefs"] == ["expert:" + "2" * 16]
    assert unavailable["roleRefs"] == {"coordinator": "expert:" + "1" * 16, "members": ["expert:" + "2" * 16]}
    assert unavailable["collaboration"] is None and unavailable["contextVisibility"] == []
    assert unavailable["referenceView"] == reference_view
    # Same Project metadata, not a second Context reader or a leak of its config.
    snapshot["resources"].append({"kind": "ContextStore", "metadata": {"id": "4" * 16, "name": "Original rules"},
                                  "spec": {"adapter": "fixture-native", "config": {"private": "DO_NOT_PROJECT_BODY"}}})
    populated = (await team_library(snapshot))["teams"][0]
    assert populated["referenceView"]["contexts"][0] == {**reference_view["contexts"][0], "name": "Original rules", "kind": "native"}
    assert "DO_NOT_PROJECT_BODY" not in str(populated)


async def test_unavailable_saved_definition_is_rejected_before_task_acceptance(bindings, monkeypatch):
    from src.pragma_source import PragmaSourceError
    from src.pragma_task_host import active_hosts, start_team_task
    from src.run_history import get_run_record

    request, router, *_ = bindings
    monkeypatch.delenv("YUNBAO_PRAGMA_BUNDLE", raising=False)
    request = request.model_copy(update={"source": SavedTeamTarget(projectId="workmethods", revision=1, ref="team:" + "1" * 16)})
    with pytest.raises(PragmaSourceError) as failure:
        await start_team_task(request, router)
    assert failure.value.code == "TEAM_BINDING_REJECTED" and failure.value.status == 409
    run_id = "run_" + request.request_id.hex
    assert run_id not in active_hosts and get_run_record(run_id) is None


async def test_native_team_material_slots_bind_only_explicit_task_files(native_project):
    import asyncio
    from src.pragma_projects import read_workmethod_project
    from src.pragma_source import PragmaSourceError

    bindings, _ = native_project
    request, models, prepare, workspace, _ = bindings
    body = new_team(context_sources=[{
        "name": "业务依据", "namespace": "evidence", "required": True,
        "mode": "whitelist", "expertIds": ["member"],
    }])
    # A lost response and concurrent retry must resolve the same native Team AND Context IDs.
    left, right = await asyncio.gather(save_expert_team(body), save_expert_team(body))
    assert left == right
    team = left["teams"][0]
    slot = team["contextSources"][0]
    assert slot["kind"] == "task-file" and slot["name"] == "业务依据"
    assert slot["expertIds"] == ["member"]
    snapshot = await read_workmethod_project()
    assert snapshot["revision"] == 1
    assert {item["kind"] for item in snapshot["resources"]} == {"ExpertTeam", "ContextStore"}
    assert str(workspace) not in str(snapshot)
    with pytest.raises(PragmaSourceError) as conflict:
        await save_expert_team(body.model_copy(update={"context_sources": [
            body.context_sources[0].model_copy(update={"name": "不同资料"})]}))
    assert conflict.value.code == "TEAM_PUBLICATION_CONFLICT"
    assert await read_workmethod_project() == snapshot
    source = SavedTeamTarget(**team["source"])
    binding = prepare(request, models)
    binding["instructions"] = body.instructions
    with pytest.raises(ValueError, match="业务依据"):
        await bind_saved_team(source, binding)
    material = workspace / "business.md"
    material.write_text("EXPLICIT_SELECTED_BUSINESS_RULE", encoding="utf-8")
    supplied = [{"ref": slot["ref"], "path": str(material)}]
    bound = await bind_saved_team(source, binding, supplied)
    assert "EXPLICIT_SELECTED_BUSINESS_RULE" in bound["contextBindings"][0]["content"]
    assert bound["contextBindings"][0]["path"] == str(material)
    assert "contextBindings" not in binding
    assert "attachments" not in bound["acceptedUser"]  # no automatic broadcast as root attachments
    material.write_text("LATER_FILE_CONTENT", encoding="utf-8")
    assert "LATER_FILE_CONTENT" not in bound["contextBindings"][0]["content"]
    assert (await read_workmethod_project()) == snapshot
    for invalid in [supplied * 2, [{"ref": "context-store:" + "0" * 16, "path": str(material)}]]:
        with pytest.raises(ValueError):
            await bind_saved_team(source, binding, invalid)
    outside = workspace.parent / "outside.md"
    outside.write_text("MUST_NOT_READ", encoding="utf-8")
    with pytest.raises(PermissionError):
        await bind_saved_team(source, binding, [{"ref": slot["ref"], "path": str(outside)}])
    # Copy keeps the original resource binding, never duplicates the role or material library.
    copied = await save_expert_team(new_team(base_revision=1, copy_from=team["source"]["ref"],
        name="资料团队副本", context_sources=team["contextSources"]))
    copy = next(item for item in copied["teams"] if item["source"]["ref"] == copied["savedRef"])
    assert copy["contextSources"] == team["contextSources"]
    assert copied["revision"] == 2


async def test_context_file_errors_are_preacceptance_and_optional_binding_is_empty(native_project):
    from src.pragma_projects import read_workmethod_project
    from src.pragma_source import PragmaSourceError
    from src.pragma_task_host import TeamTaskRequest, active_hosts, start_team_task
    from src.run_history import get_run_record

    bindings, _ = native_project
    request, models, prepare, workspace, _ = bindings
    saved = await save_expert_team(new_team(context_sources=[{
        "name": "可选依据", "namespace": "evidence", "required": False,
        "mode": "whitelist", "expertIds": ["member"],
    }]))
    team = saved["teams"][0]
    source = SavedTeamTarget(**team["source"])
    request = request.model_copy(update={"source": source, "instructions": team["instructions"]})
    bound = await bind_saved_team(source, prepare(request, models))
    assert bound["contextBindings"][0]["content"] == ""
    assert "path" not in bound["contextBindings"][0]
    for filename, content in [("empty.md", ""), ("image.png", "not readable text"), ("oversize.md", "x" * 40_001)]:
        (workspace / filename).write_text(content, encoding="utf-8")
    outside = workspace.parent / "outside.md"
    outside.write_text("MUST_NOT_READ", encoding="utf-8")
    link = workspace / "outside-link.md"
    link.symlink_to(outside)
    for path, status in [(workspace / "empty.md", 409), (workspace / "image.png", 409),
                         (workspace / "oversize.md", 409), (workspace / "missing.md", 409),
                         (workspace, 409), (link, 403)]:
        attempt = TeamTaskRequest.model_validate({**request.model_dump(), "request_id": uuid4(),
            "context_sources": [{"ref": team["contextSources"][0]["ref"], "path": str(path)}]})
        with pytest.raises(PragmaSourceError) as failure:
            await start_team_task(attempt, models)
        assert failure.value.status == status
        run_id = "run_" + attempt.request_id.hex
        assert run_id not in active_hosts and get_run_record(run_id) is None
    removed = await save_expert_team(new_team(ref=source.ref, base_revision=1, context_sources=[]))
    assert removed["teams"][0]["contextSources"] == []
    # Removing a Team binding does not delete its original reusable resource.
    assert any(item["kind"] == "ContextStore" for item in (await read_workmethod_project())["resources"])
    assert (await bind_saved_team(source, prepare(request, models)))["contextBindings"] == bound["contextBindings"]


async def test_native_api_save_reload_pin_and_same_request_recovery(native_project):
    from fastapi import FastAPI
    import httpx
    from src.routes.expert_teams import router as routes

    bindings, home = native_project
    request, models, prepare, *_ = bindings
    app = FastAPI()
    app.include_router(routes)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        empty = await client.get("/api/expert-teams/library")
        assert empty.json()["teams"] == []
        assert not home.exists()
        assert all("pragmaResourceId" not in role for role in list_agents())
        body = new_team(instructions="TEAM_RULE")
        saved = await client.post("/api/expert-teams/library", json=body.model_dump(mode="json"))
        assert saved.status_code == 200, saved.text
        again = await client.post("/api/expert-teams/library", json=body.model_dump(mode="json"))
        assert again.status_code == 200 and again.json() == saved.json(), again.text
        reopened = (await client.get("/api/expert-teams/library")).json()
        assert reopened["revision"] == 1 and len(reopened["teams"]) == 1
        team = reopened["teams"][0]
        assert team["coordinatorId"] == "lead" and team["memberIds"] == ["member"]
        assert team["missingRefs"] == []
        assert all(key not in str(reopened) for key in ["baseUrl", "apiKey", "workspace_path", "ROLE_lead"])
        accepted = await bind_saved_team(SavedTeamTarget(**team["source"]),
            prepare(request.model_copy(update={"instructions": "TEAM_RULE"}), models))
        assert accepted["project"] == team["source"]
        with pytest.raises(ValueError, match="绑定不符"):
            await bind_saved_team(SavedTeamTarget(**team["source"]), prepare(request, models))
        changed = body.model_copy(update={"name": "Different request content"})
        conflict = await client.post("/api/expert-teams/library", json=changed.model_dump(mode="json"))
        assert conflict.status_code == 409
    assert not (home / "data/missions").exists()
    assert accepted["coordinator"]["role"]["markdownDoc"] == "ROLE_lead"


async def test_native_teams_concurrent_reference_allocation_and_edit_conflict(native_project):
    import asyncio
    from src.pragma_source import PragmaSourceError
    from src.pragma_projects import read_workmethod_project

    requests = [new_team(name="Team A"), new_team(name="Team B")]
    published = await asyncio.gather(*(save_expert_team(request) for request in requests))
    for request, receipt in zip(requests, published, strict=True):
        assert await save_expert_team(request) == receipt
    current = await team_library()
    assert len(current["teams"]) == 2 and current["revision"] == 2
    assert {team["coordinatorId"] for team in current["teams"]} == {"lead"}
    assert len({agent["pragmaResourceId"] for agent in list_agents() if agent.get("pragmaResourceId")}) == 2
    base = current["teams"][0]
    edit = new_team().model_copy(update={"ref": base["source"]["ref"], "base_revision": 2, "instructions": "New version"})
    await save_expert_team(edit)
    with pytest.raises(PragmaSourceError) as failure:
        await save_expert_team(edit.model_copy(update={"publication_id": uuid4(), "instructions": "Stale edit"}))
    assert failure.value.status == 409
    old = await read_workmethod_project(2)
    assert all(item["kind"] == "ExpertTeam" for item in old["resources"])
    assert all(item["spec"]["instructions"] == new_team().instructions for item in old["resources"])


async def test_same_publication_concurrent_delivery_returns_the_actual_saved_team(native_project):
    import asyncio

    request = new_team()
    first, duplicate = await asyncio.gather(save_expert_team(request), save_expert_team(request))
    assert first == duplicate
    assert first["savedRef"] == first["teams"][0]["source"]["ref"]
    current = await team_library()
    assert len(current["teams"]) == 1 and current["revision"] == 1


async def test_concurrent_different_payload_cannot_reuse_an_accepted_publication(native_project):
    import asyncio
    from src.pragma_source import PragmaSourceError

    request = new_team()
    results = await asyncio.gather(save_expert_team(request),
        save_expert_team(request.model_copy(update={"name": "Different payload"})), return_exceptions=True)
    successes = [result for result in results if isinstance(result, dict)]
    failures = [result for result in results if isinstance(result, PragmaSourceError)]
    assert len(successes) == len(failures) == 1
    assert failures[0].status == 409 and failures[0].code == "TEAM_PUBLICATION_CONFLICT"
    current = await team_library()
    assert len(current["teams"]) == 1 and current["revision"] == 1


async def test_deleted_role_remains_visible_as_missing_not_same_name_substitute(native_project):
    from src.agent_storage import delete_agent
    await save_expert_team(new_team())
    before = get_agent_by_id("member")
    delete_agent("member", before)
    save_agent({**{key: value for key, value in before.items() if key != "pragmaResourceId"}, "id": "new-same-name"}, None)
    team = (await team_library())["teams"][0]
    assert team["memberIds"] == [""]
    assert team["missingRefs"] == ["expert:" + before["pragmaResourceId"]]


def copy_test_expert(source_id, target_id):
    source = get_agent_by_id(source_id)
    return save_agent({**{key: value for key, value in source.items() if key != "pragmaResourceId"},
                       "id": target_id}, None)


async def test_repair_missing_coordinator_and_member_keeps_native_scopes_and_history(native_project):
    import asyncio
    from src.agent_storage import delete_agent
    from src.pragma_projects import read_workmethod_project
    from src.pragma_source import PragmaSourceError

    copy_test_expert("lead", "new-lead")
    copy_test_expert("member", "new-member")
    body = new_team(collaboration={"spawn": {"member": ["lead"]}, "interact": {"member": ["member", "lead"]},
        "maxConcurrency": 2, "maxDepth": 5}, context_sources=[{
            "name": "业务依据", "namespace": "evidence", "required": True, "mode": "whitelist", "expertIds": ["member"]},
            {"name": "公共依据", "namespace": "public", "required": False, "mode": "blacklist", "expertIds": ["lead"]}])
    saved = (await save_expert_team(body))["teams"][0]
    original = await read_workmethod_project(1)
    for role in ("lead", "member"):
        delete_agent(role, get_agent_by_id(role))
    broken = (await team_library())["teams"][0]
    assert broken["coordinatorId"] == "" and broken["memberIds"] == [""]
    repairs = {saved["roleRefs"]["coordinator"]: "new-lead", saved["roleRefs"]["members"][0]: "new-member"}
    repair = new_team(ref=saved["source"]["ref"], base_revision=1, coordinator_id="new-lead", member_ids=["new-member"], repair_refs=repairs)
    results = await asyncio.gather(save_expert_team(repair), save_expert_team(repair))
    assert results[0] == results[1]
    team = results[0]["teams"][0]
    assert team["missingRefs"] == [] and results[0]["revision"] == 2
    assert team["source"]["ref"] == saved["source"]["ref"]
    assert team["collaboration"] == {"spawn": {"new-member": ["new-lead"]}, "interact": {"new-member": ["new-member", "new-lead"]},
                                      "maxConcurrency": 2, "maxDepth": 5}
    assert [(item["ref"], item["mode"], item["expertIds"]) for item in team["contextSources"]] == [
        (saved["contextSources"][0]["ref"], "whitelist", ["new-member"]),
        (saved["contextSources"][1]["ref"], "blacklist", ["new-lead"])]
    assert (await read_workmethod_project(1))["resources"] == original["resources"]
    with pytest.raises(PragmaSourceError) as conflict:
        await save_expert_team(repair.model_copy(update={"name": "Same request different payload"}))
    assert conflict.value.code == "TEAM_PUBLICATION_CONFLICT"
    # A stale different request must not overwrite an already repaired Team.
    with pytest.raises(PragmaSourceError) as stale:
        await save_expert_team(repair.model_copy(update={"publication_id": uuid4(), "description": "Stale"}))
    assert stale.value.status == 409
    assert (await read_workmethod_project())["revision"] == 2


async def test_missing_references_can_be_repaired_one_team_at_a_time(native_project):
    from src.agent_storage import delete_agent
    from src.pragma_projects import read_workmethod_project

    copy_test_expert("member", "replacement")
    first = (await save_expert_team(new_team()))["teams"][0]
    await save_expert_team(new_team(base_revision=1, copy_from=first["source"]["ref"], name="Other team"))
    original = await read_workmethod_project()
    delete_agent("member", get_agent_by_id("member"))
    repaired = await save_expert_team(new_team(base_revision=2, ref=first["source"]["ref"], member_ids=["replacement"],
        repair_refs={first["roleRefs"]["members"][0]: "replacement"}))
    assert next(team for team in repaired["teams"] if team["source"]["ref"] == first["source"]["ref"])["missingRefs"] == []
    other = next(team for team in repaired["teams"] if team["source"]["ref"] != first["source"]["ref"])
    assert other["missingRefs"] == first["roleRefs"]["members"] and other["memberIds"] == [""]
    current = await read_workmethod_project()
    assert next(item for item in current["resources"] if "team:" + item["metadata"]["id"] == other["source"]["ref"]) == next(
        item for item in original["resources"] if "team:" + item["metadata"]["id"] == other["source"]["ref"])


async def test_member_removal_prunes_only_its_edges_and_never_broadens_private_context(native_project):
    from src.agent_storage import delete_agent
    from src.pragma_projects import read_workmethod_project
    from src.pragma_source import PragmaSourceError

    copy_test_expert("member", "retained")
    copy_test_expert("member", "replacement")
    saved = (await save_expert_team(new_team(member_ids=["member", "retained"], collaboration={
        "spawn": {"member": ["lead"], "retained": ["member", "lead"]},
        "interact": {"retained": ["retained", "member"]}, "maxConcurrency": 3, "maxDepth": 4},
        context_sources=[{"name": "私有资料", "namespace": "private", "required": True,
                          "mode": "whitelist", "expertIds": ["member"]}])))["teams"][0]
    deleted_ref = saved["roleRefs"]["members"][0]
    delete_agent("member", get_agent_by_id("member"))
    removal = new_team(ref=saved["source"]["ref"], base_revision=1, member_ids=["retained"], repair_refs={deleted_ref: None})
    with pytest.raises(PragmaSourceError) as failure:
        await save_expert_team(removal)
    assert failure.value.code == "TEAM_REPAIR_CONTEXT" and "未扩大" in str(failure.value)
    assert (await read_workmethod_project())["revision"] == 1
    repaired = await save_expert_team(new_team(ref=saved["source"]["ref"], base_revision=1,
        member_ids=["replacement", "retained"], repair_refs={deleted_ref: "replacement"}))
    source = repaired["teams"][0]
    # Removing that binding is an explicit ordinary edit, not an implicit repair.
    await save_expert_team(new_team(ref=source["source"]["ref"], base_revision=2,
        member_ids=["replacement", "retained"], context_sources=[]))
    delete_agent("replacement", get_agent_by_id("replacement"))
    removed = await save_expert_team(new_team(ref=source["source"]["ref"], base_revision=3,
        member_ids=["retained"], repair_refs={source["roleRefs"]["members"][0]: None}))
    assert removed["teams"][0]["collaboration"] == {"spawn": {"retained": ["lead"]}, "interact": {"retained": ["retained"]},
                                                   "maxConcurrency": 3, "maxDepth": 4}
    assert removed["teams"][0]["contextSources"] == []


async def test_repair_rejects_ambiguous_changes_and_keeps_same_revision(native_project):
    from src.agent_storage import delete_agent
    from src.pragma_projects import read_workmethod_project
    from src.pragma_source import PragmaSourceError

    copy_test_expert("member", "replacement")
    first = (await save_expert_team(new_team()))["teams"][0]
    delete_agent("member", get_agent_by_id("member"))
    base = dict(ref=first["source"]["ref"], base_revision=1, member_ids=["replacement"],
                repair_refs={first["roleRefs"]["members"][0]: "replacement"})
    cases = [
        {**base, "repair_refs": {}},
        {**base, "repair_refs": {"expert:" + "0" * 16: "replacement"}},
        {**base, "repair_refs": {first["roleRefs"]["members"][0]: "lead"}},
        {**base, "repair_refs": {first["roleRefs"]["members"][0]: "unselected"}},
        {**base, "collaboration": {"spawn": {}, "interact": {}, "maxConcurrency": 4, "maxDepth": 3}},
        {**base, "context_sources": []},
        {**base, "ref": None},
    ]
    for values in cases:
        with pytest.raises(PragmaSourceError):
            await save_expert_team(new_team(**values))
        assert (await read_workmethod_project())["revision"] == 1


async def test_native_optional_instructions_are_omitted_and_duplicate_name_is_rejected(native_project):
    from src.pragma_projects import read_workmethod_project
    from src.pragma_source import PragmaSourceError

    body = new_team(instructions="")
    result = await save_expert_team(body)
    assert result["teams"][0]["instructions"] == ""
    assert "instructions" not in (await read_workmethod_project())["resources"][0]["spec"]
    with pytest.raises(PragmaSourceError) as failure:
        await save_expert_team(new_team())
    assert failure.value.code == "TEAM_NAME_CONFLICT" and failure.value.status == 409


async def test_edit_and_copy_team_keep_original_identity_revision_and_permissions(native_project):
    from src.pragma_projects import read_workmethod_project

    first = await save_expert_team(new_team())
    source = first["teams"][0]["source"]
    collaboration = {"spawn": {"member": ["lead"]}, "interact": {"member": ["member", "lead"]},
                     "maxConcurrency": 2, "maxDepth": 5}
    edited = await save_expert_team(new_team(ref=source["ref"], base_revision=1,
        name="修订后的团队", collaboration=collaboration))
    assert edited["savedRef"] == source["ref"] and edited["revision"] == 2
    assert edited["teams"][0]["collaboration"] == collaboration
    copied = await save_expert_team(new_team(copy_from=source["ref"], base_revision=2,
        name="团队副本", instructions="Copy-specific guidance"))
    assert copied["savedRef"] != source["ref"] and copied["revision"] == 3
    assert next(team for team in copied["teams"] if team["source"]["ref"] == copied["savedRef"])["collaboration"] == collaboration
    old = await read_workmethod_project(1)
    assert old["resources"][0]["metadata"]["name"] == new_team().name
    assert old["resources"][0]["spec"]["delegation"]["permissions"]["spawn"] == {}


@pytest.mark.parametrize("permissions", [
    {"spawn": {"lead": ["member"]}, "interact": {}},
    {"spawn": {"member": ["member"]}, "interact": {}},
    {"spawn": {"member": ["unknown"]}, "interact": {}},
])
async def test_invalid_collaboration_never_publishes_a_team(native_project, permissions):
    from src.pragma_source import PragmaSourceError

    body = new_team(collaboration={**permissions, "maxConcurrency": 2, "maxDepth": 3})
    with pytest.raises(PragmaSourceError):
        await save_expert_team(body)
    assert (await team_library())["revision"] == 0
