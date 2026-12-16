"""Explicit import environment -> original Host; no model calls at import."""
from copy import deepcopy
from dataclasses import replace
from uuid import uuid4

import pytest

from src.pragma_bundles import BundleImport, BundleImportReview, SavedBundleTarget, export_workmethod_bundle, import_workmethod_bundle
from src.pragma_projects import read_workmethod_project, save_expert_team, team_library, project_expert_binding
from src.pragma_source import PragmaSourceError
from test_pragma_bundle_import import choices
from test_pragma_projects import create_native_fixture, native_project, new_team
from test_pragma_task_host import bindings


def environment_choices(review):
    resources = {item["metadata"]["id"]: item for item in review["resources"]}
    result = []
    for requirement in review["manifest"]["requirements"]:
        resource = resources[requirement["ownerRef"].split(":")[1]]
        item = {"requirementId": requirement["id"]}
        if requirement["kind"] == "runtime":
            config = resource["spec"]["config"]
            item.update(kind="runtime", key=config["providerId"], modelId=config["model"], thinkingLevel=config.get("thinkingLevel"))
        elif resource["kind"] == "ContextStore":
            item.update(kind="task-file")
        elif resource["spec"]["config"]["key"] == "workspace-tools":
            item.update(kind="tools")
        else:
            item.update(kind="skill", key=resource["spec"]["config"]["key"])
        result.append(item)
    return result


async def test_bind_copied_team_flow_and_materials_at_original_revision(native_project):
    native = await create_native_fixture(native_project, flow_source=True, flow_execution=True, flow_collaboration=True, bundle_permissions=True)
    models = native_project[0][1]
    models.get_api_key = lambda *_: pytest.fail("Import read credentials")
    exported = await export_workmethod_bundle(SavedBundleTarget(projectId="workmethods", revision=native["snapshot"]["revision"], ref=native["refs"]["flow"]))
    review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=native["snapshot"]["revision"]), router=models)
    assert {item["key"] for item in review["environmentOptions"]["models"]} == {"connection-a", "connection-b"}
    request = BundleImport(content_base64=exported["bytes"], base_revision=review["baseRevision"], publication_id=uuid4(),
        conflicts=choices(review, "copy"), environment=environment_choices(review))
    result = await import_workmethod_bundle(request, router=models)
    assert result["unresolvedRequirements"] == []
    snapshot = result["snapshot"]
    for item in snapshot["resources"]:
        if item["kind"] == "Capability" and item["spec"]["config"]["key"].startswith("exact/"):
            assert item["spec"]["binding"] == "binding:yunbao.skill." + item["metadata"]["id"]
        if item["kind"] == "ContextStore" and "context-store:" + item["metadata"]["id"] in result["mappings"].values():
            assert item["spec"]["binding"] == "binding:yunbao.task-file." + item["metadata"]["id"]
            assert item["spec"]["config"] == {"key": item["metadata"]["id"]}
    for kind in ("lead", "member"):
        project_expert_binding(snapshot, "pragma:workmethods:" + result["mappings"][native["refs"][kind]])
    # Accepted publication is not reinterpreted when a connection changes.
    models.register_model(replace(models._models["connection-b"], api_model="changed-after-import"))
    assert await import_workmethod_bundle(request, router=models) == result
    changed = deepcopy(request.environment)
    next(item for item in changed if item["kind"] == "runtime")["thinkingLevel"] = "high"
    with pytest.raises(PragmaSourceError, match="回执"):
        await import_workmethod_bundle(request.model_copy(update={"environment": changed}), router=models)


@pytest.mark.parametrize("failure", ["model", "thinking", "skill-key", "missing-required", "unknown", "duplicate", "kept"])
async def test_binding_failure_is_atomic_and_does_not_silently_substitute(native_project, failure):
    native = await create_native_fixture(native_project)
    models = native_project[0][1]
    source = SavedBundleTarget(projectId="workmethods", revision=1, ref=native["refs"]["team"])
    exported = await export_workmethod_bundle(source)
    review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=1), router=models)
    env = environment_choices(review)
    selected = choices(review, "copy")
    if failure == "model":
        next(item for item in env if item["kind"] == "runtime")["modelId"] = "changed-model"
    elif failure == "thinking":
        next(item for item in env if item["kind"] == "runtime")["thinkingLevel"] = "ultra"
    elif failure == "skill-key":
        next(item for item in env if item["kind"] == "skill")["key"] = "exact/other"
    elif failure == "missing-required":
        native_project[0][3].parent.joinpath("methods/allowed/SKILL.md").unlink()
    elif failure == "unknown":
        env[0]["requirementId"] = "unknown"
    elif failure == "duplicate":
        env.append(env[0])
    elif failure == "kept":
        selected = choices(review, "keep_local")
    before = await read_workmethod_project()
    with pytest.raises(PragmaSourceError) as error:
        await import_workmethod_bundle(BundleImport(content_base64=exported["bytes"], base_revision=1,
            publication_id=uuid4(), conflicts=selected, environment=env), router=models)
    assert error.value.status == 422
    assert await read_workmethod_project() == before


async def test_pure_roles_bind_explicit_model_and_keep_original_optional_rules(native_project, monkeypatch, tmp_path):
    from src.agent_storage import get_agent_by_id, save_agent

    avatars = {"lead": "yunbao-form:f_02", "member": "data:image/png;base64,AAAA"}
    for key in ("lead", "member"):
        role = get_agent_by_id(key)
        save_agent({**role, "name": key, "avatar": avatars[key]}, role)
    source = (await save_expert_team(new_team()))["teams"][0]["source"]
    exported = await export_workmethod_bundle(SavedBundleTarget(**source))
    models = native_project[0][1]
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(tmp_path / "destination"))
    review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=0), router=models)
    env = environment_choices(review)
    env.extend({"kind": "expert-runtime", "expertRef": ref, "key": "connection-b", "modelId": "kimi-k3", "thinkingLevel": "low"}
               for ref in review["unboundExperts"])
    native_project[0][3].parent.joinpath("methods/manual/SKILL.md").unlink()
    result = await import_workmethod_bundle(BundleImport(content_base64=exported["bytes"], base_revision=0,
        publication_id=uuid4(), conflicts=choices(review, "copy"), environment=env), router=models)
    assert result["unboundExperts"] == [] and result["unresolvedRequirements"] == []
    catalog = await team_library(result["snapshot"])
    assert len(catalog["experts"]) == 2
    expected_avatars = {result["mappings"]["expert:" + get_agent_by_id(key)["pragmaResourceId"]]: avatar
                        for key, avatar in avatars.items()}
    for expert in catalog["experts"]:
        assert expert["configurationIssue"] is None
        assert expert["avatar"] == expected_avatars[expert["projectSource"]["ref"]]
        assert expert["runtime"]["providerId"] == "connection-b"
        assert expert["skillUsage"] == {"exact/allowed": {"required": True, "when": "Check evidence"}}


@pytest.mark.parametrize("action", ["copy", "update", "keep_local"])
async def test_mixed_pure_runtime_never_rewrites_other_explicit_or_kept_profile(native_project, action):
    native = await create_native_fixture(native_project, bundle_mixed=True)
    models = native_project[0][1]
    exported = await export_workmethod_bundle(SavedBundleTarget(projectId="workmethods",
        revision=native["snapshot"]["revision"], ref=native["refs"]["team"]))
    runtime_ref = next(item["ownerRef"] for item in exported["manifest"]["requirements"] if item["kind"] == "runtime")
    for pass_ in range(2):
        before = await read_workmethod_project()
        review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=before["revision"]), router=models)
        env = environment_choices(review)
        for item in env:
            if item["kind"] == "runtime":
                item["key"] = "connection-b"
        env.append({"kind": "expert-runtime", "expertRef": native["refs"]["lead"],
            "key": "connection-a", "modelId": "kimi-k3", "thinkingLevel": None})
        decisions = choices(review, "update" if pass_ == 0 else "copy" if action == "keep_local" else action)
        if pass_ == 1 and action == "keep_local":
            next(item for item in decisions if item["resourceRef"] == runtime_ref)["action"] = "keep_local"
            env = [item for item in env if item["kind"] != "runtime"]
        result = await import_workmethod_bundle(BundleImport(content_base64=exported["bytes"], base_revision=before["revision"],
            publication_id=uuid4(), conflicts=decisions, environment=env), router=models)
        for role, model in (("lead", "connection-a"), ("member", "connection-b")):
            bound = project_expert_binding(result["snapshot"], "pragma:workmethods:" + result["mappings"][native["refs"][role]])
            assert bound["runtime"]["providerId"] == model
        original = next(item for item in result["snapshot"]["resources"] if item["kind"] == "RuntimeProfile"
                        and item["metadata"]["id"] == runtime_ref.split(":")[1])
        assert original["spec"]["config"]["providerId"] == "connection-b"
