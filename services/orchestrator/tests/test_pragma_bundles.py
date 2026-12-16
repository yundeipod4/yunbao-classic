"""Real packaged SDK bundles over production HTTP, isolated from user state."""
import base64
from io import BytesIO
from zipfile import ZipFile

import httpx
import pytest
from fastapi import FastAPI

from src.agent_storage import get_agent_by_id, list_agents, save_agent
from src.pragma_bundles import SavedBundleTarget, export_workmethod_bundle, inspect_workmethod_bundle
from src.pragma_projects import read_workmethod_project, save_expert_team
from src.pragma_source import PragmaSourceError
from test_pragma_projects import create_native_fixture, native_project, new_team
from test_pragma_task_host import bindings


def test_portable_method_rules_do_not_claim_source_machine_readiness(bindings):
    from src.agent_skills import compose_expert_skill_usage

    role = get_agent_by_id("member")
    role["skillUsage"]["exact/allowed"]["avoid"] = "Do not publish"
    text = compose_expert_skill_usage(role, portable=True)
    assert "required, requires binding in the target environment" in text
    assert "optional, requires binding in the target environment" in text
    assert "Check evidence" in text and "Do not publish" in text
    assert "available)" not in text and "read_skill(key='exact/allowed')" in text


async def test_bundle_http_exports_selected_external_roles_and_keeps_environment_unbound(native_project, monkeypatch):
    from src.routes.expert_teams import router
    from src import models_config
    from src.pragma_task_host import TASK_TOOL_NAMES

    _, home = native_project
    # Names have no identity role. The SDK separately rejects ambiguous names.
    for id_ in ("lead", "member"):
        role = get_agent_by_id(id_)
        save_agent({**role, "name": f"云宝{id_}专家", "avatar": "yunbao-form:f_02",
                    "description": "核对科研算力、环境和数据条件。",
                    "examplePrompts": ["请核对材料并列出证据缺口。"]}, role)
    saved = await save_expert_team(new_team(context_sources=[{
        "name": "业务依据", "namespace": "evidence", "required": True,
        "mode": "whitelist", "expertIds": ["member"], "kind": "task-file",
    }]))
    target = saved["teams"][0]["source"]
    agents_before = list_agents()
    snapshot_before = await read_workmethod_project()
    monkeypatch.setattr(models_config, "get_router", lambda: pytest.fail("Bundle export read model credentials"))
    app = FastAPI()
    app.include_router(router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        exported = await client.post("/api/expert-teams/bundles/export", json=target)
        assert exported.status_code == 200, exported.text
        assert exported.headers["content-disposition"].endswith('.pragma"')
        inspected = await client.post("/api/expert-teams/bundles/inspect", content=exported.content,
                                      headers={"Content-Type": "application/octet-stream"})
        assert inspected.status_code == 200, inspected.text
        result = inspected.json()
    resources = result["resources"]
    experts = [item for item in resources if item["kind"] == "Expert"]
    assert {item["metadata"]["id"] for item in experts} == {item["pragmaResourceId"] for item in agents_before if item.get("pragmaResourceId")}
    assert len(result["unboundExperts"]) == 2
    for expert in experts:
        assert expert["metadata"]["avatarId"] == "pragma.avatar.expert.default"
        assert expert["spec"]["yunbaoRole"]["avatar"] == "yunbao-form:f_02"
        assert expert["spec"]["scope"] == "核对科研算力、环境和数据条件。"
        assert "runtime" not in expert["spec"]
        assert "ROLE_" in expert["spec"]["instructions"]
        assert "Check evidence" in expert["spec"]["instructions"]
        assert expert["spec"]["yunbaoRole"]["skillUsage"]["exact/allowed"]["required"] is True
        assert expert["spec"]["yunbaoRole"]["examplePrompts"] == ["请核对材料并列出证据缺口。"]
        assert "请核对材料并列出证据缺口。" not in expert["spec"]["instructions"]
        assert len(expert["spec"]["capabilities"]) == 3
        tools = next(binding for binding in expert["spec"]["capabilities"] if binding["kind"] == "tools")
        assert set(tools["tools"]) == set(TASK_TOOL_NAMES)
    methods = [item for item in resources if item["kind"] == "Capability"]
    assert {item["spec"]["config"]["key"] for item in methods} == {"exact/allowed", "exact/manual", "workspace-tools"}
    assert len(methods) == 3  # Shared exact dependencies are not copied per member.
    manifest = result["manifest"]
    assert manifest["schemaVersion"] == "pragma.bundle/v3" and manifest["roots"] == [target["ref"]]
    assert len(manifest["requirements"]) == 4  # Tools, two methods and explicit task-file slot.
    assert all(item["kind"] == "binding" and "payload" not in item for item in manifest["requirements"])
    by_ref = {"capability:" + item["metadata"]["id"]: item for item in methods}
    for requirement in manifest["requirements"]:
        capability = by_ref.get(requirement["ownerRef"])
        if capability:
            assert requirement["required"] is (capability["spec"]["config"]["key"] != "exact/manual")
    with ZipFile(BytesIO(exported.content)) as archive:
        contents = b"\n".join(archive.read(name) for name in archive.namelist())
    for excluded in (b"LOCAL_TEST_CREDENTIAL", b"METHOD_allowed", b"METHOD_other", b"base_url", str(home).encode()):
        assert excluded not in contents
    assert list_agents() == agents_before
    assert await read_workmethod_project() == snapshot_before
    assert not (home / "data/missions").exists()


@pytest.mark.parametrize("root", ["lead", "team", "flow"])
async def test_native_bundle_closure_roundtrip_is_exact_and_does_not_need_models(native_project, root):
    native = await create_native_fixture(native_project, flow_source=True, flow_execution=True, flow_collaboration=True)
    target = SavedBundleTarget(projectId="workmethods", revision=native["snapshot"]["revision"], ref=native["refs"][root])
    exported = await export_workmethod_bundle(target)
    result = await inspect_workmethod_bundle(base64.b64decode(exported["bytes"]))
    assert exported["source"] == target.model_dump()
    assert exported["externalRoles"] == []
    assert result["manifest"]["roots"] == [target.ref]
    experts = [item for item in result["resources"] if item["kind"] == "Expert"]
    assert len(experts) == (1 if root == "lead" else 3)
    original = {item["metadata"]["id"]: item for item in native["snapshot"]["resources"]}
    assert all(item["spec"]["instructions"] == original[item["metadata"]["id"]]["spec"]["instructions"] for item in experts)
    assert any(item["kind"] == "runtime" for item in result["manifest"]["requirements"])
    if root == "flow":
        assert len([item for item in result["resources"] if item["kind"] == "Flow"]) == 2
        team = next(item for item in result["resources"] if item["kind"] == "ExpertTeam")
        assert team["spec"]["contextStores"][0]["visibility"]["expertIds"] == [native["refs"]["member"].split(":")[1]]


async def test_bundle_uses_selected_revision_after_later_team_edit(native_project):
    for id_ in ("lead", "member"):
        role = get_agent_by_id(id_)
        save_agent({**role, "name": id_}, role)
    first = (await save_expert_team(new_team()))["teams"][0]["source"]
    await save_expert_team(new_team(ref=first["ref"], base_revision=1, instructions="LATER_TEAM_RULE"))
    result = await export_workmethod_bundle(SavedBundleTarget(**first))
    team = next(item for item in result["resources"] if item["kind"] == "ExpertTeam")
    assert team["spec"]["instructions"] == new_team().instructions
    assert result["source"]["revision"] == 1
    with pytest.raises(PragmaSourceError) as error:
        await export_workmethod_bundle(SavedBundleTarget(**{**first, "revision": 999}))
    assert error.value.status == 409


async def test_bundle_keeps_missing_skills_as_requirements_but_rejects_missing_role(native_project):
    from src.agent_storage import save_agents

    _, _, _, workspace, _ = native_project[0]
    for id_ in ("lead", "member"):
        role = get_agent_by_id(id_)
        save_agent({**role, "name": id_}, role)
    source = (await save_expert_team(new_team()))["teams"][0]["source"]
    workspace.parent.joinpath("methods/allowed/SKILL.md").unlink()
    workspace.parent.joinpath("methods/manual/SKILL.md").unlink()
    exported = await export_workmethod_bundle(SavedBundleTarget(**source))
    assert sorted(item["required"] for item in exported["manifest"]["requirements"]) == [False, True, True]
    save_agents([get_agent_by_id("lead")])
    with pytest.raises(PragmaSourceError) as error:
        await export_workmethod_bundle(SavedBundleTarget(**source))
    assert error.value.status in (409, 422)
    assert (await read_workmethod_project())["revision"] == 1


async def test_native_inspection_rejects_invalid_archive_without_project_write(native_project):
    _, home = native_project
    with pytest.raises(PragmaSourceError) as error:
        await inspect_workmethod_bundle(b"not a pragma archive")
    assert error.value.status == 422
    assert error.value.code == "archive.invalid"
    assert not home.exists()


async def test_bundle_does_not_rename_duplicate_experts_or_publish_a_partial_package(native_project):
    source = (await save_expert_team(new_team()))["teams"][0]["source"]
    before = await read_workmethod_project()
    with pytest.raises(PragmaSourceError) as error:
        await export_workmethod_bundle(SavedBundleTarget(**source))
    assert error.value.status == 422
    assert await read_workmethod_project() == before


async def test_shared_method_stays_required_if_any_consuming_role_requires_it(native_project):
    for id_ in ("lead", "member"):
        role = get_agent_by_id(id_)
        save_agent({**role, "name": id_, "skillUsage": {} if id_ == "lead" else role["skillUsage"]}, role)
    source = (await save_expert_team(new_team()))["teams"][0]["source"]
    result = await export_workmethod_bundle(SavedBundleTarget(**source))
    methods = {"capability:" + item["metadata"]["id"]: item["spec"]["config"]["key"]
               for item in result["resources"] if item["kind"] == "Capability"}
    assert {methods[item["ownerRef"]]: item["required"] for item in result["manifest"]["requirements"]} == {
        "exact/allowed": True, "exact/manual": False, "workspace-tools": True,
    }


async def test_native_inspection_reports_bad_yaml_and_tampered_archives_as_input_errors(native_project):
    import asyncio
    import json
    import os
    from pathlib import Path

    native = await create_native_fixture(native_project)
    exported = await export_workmethod_bundle(SavedBundleTarget(projectId="workmethods",
        revision=native["snapshot"]["revision"], ref=native["refs"]["team"]))
    bundle = os.environ["YUNBAO_TEST_PRAGMA_BUNDLE"]
    fixture = Path(__file__).resolve().parents[3] / "scripts/tests/fixtures/pragma/bundle-inputs.mjs"
    process = await asyncio.create_subprocess_exec(str(Path(bundle, "bin/node")), str(fixture),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    stdout, stderr = await process.communicate(json.dumps({"bundle": bundle, "bytes": exported["bytes"]}).encode())
    assert process.returncode == 0, stderr.decode()
    variants = json.loads(stdout)
    for contents in variants.values():
        with pytest.raises(PragmaSourceError) as error:
            await inspect_workmethod_bundle(base64.b64decode(contents))
        assert error.value.status == 422
    raw = base64.b64decode(exported["bytes"])
    for name, expected in [("../escape.txt", "archive.path_unsafe"), ("extra.txt", "manifest.file_index_mismatch")]:
        archive = BytesIO(raw)
        with ZipFile(archive, "a") as zipped:
            zipped.writestr(name, "unselected payload")
        with pytest.raises(PragmaSourceError) as error:
            await inspect_workmethod_bundle(archive.getvalue())
        assert error.value.status == 422 and error.value.code == expected


async def test_bundle_http_bounds_input_before_spawning_reader(bindings, monkeypatch):
    from src.routes import expert_teams

    monkeypatch.setattr(expert_teams, "MAX_BUNDLE_BYTES", 16)
    monkeypatch.setattr(expert_teams, "inspect_workmethod_bundle", lambda *_: pytest.fail("Oversized input reached reader"))
    app = FastAPI()
    app.include_router(expert_teams.router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        result = await client.post("/api/expert-teams/bundles/inspect", content=b"x" * 17)
        assert result.status_code == 413 and result.json()["detail"]["code"] == "BUNDLE_TOO_LARGE"
        result = await client.post("/api/expert-teams/bundles/export", json={"projectId": "other", "revision": 0, "ref": "guess"})
        assert result.status_code == 422


async def test_export_collects_artifacts_from_selected_checkout_not_cwd_or_later_revision(native_project):
    import asyncio
    import json
    import os
    from pathlib import Path

    _, home = native_project
    bundle = os.environ["YUNBAO_TEST_PRAGMA_BUNDLE"]
    fixture = Path(__file__).resolve().parents[3] / "scripts/tests/fixtures/pragma/bundle-project-artifacts.mjs"
    process = await asyncio.create_subprocess_exec(str(Path(bundle, "bin/node")), str(fixture),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    stdout, stderr = await process.communicate(json.dumps({"bundle": bundle, "pragmaHome": str(home)}).encode())
    assert process.returncode == 0, stderr.decode()
    exported = await export_workmethod_bundle(SavedBundleTarget(**json.loads(stdout)))
    with ZipFile(BytesIO(base64.b64decode(exported["bytes"]))) as archive:
        assert archive.read("project/evidence/selected.md") == b"ORIGINAL_SELECTED_EVIDENCE"
        assert "project/unselected.md" not in archive.namelist()
    assert len(exported["resources"]) == 3
    expert = next(item for item in exported["resources"] if item["kind"] == "Expert")
    assert expert["spec"]["yunbaoRole"] == {"future": True}
    assert len(exported["manifest"]["requirements"]) == 1
    assert exported["manifest"]["requirements"][0]["required"] is True
    assert (await read_workmethod_project())["revision"] == 2
