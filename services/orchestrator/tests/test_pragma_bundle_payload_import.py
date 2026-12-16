"""Explicit payload choice through the real import and original Project owners."""
from uuid import uuid4

import pytest

from src.agent_skills import load_skill_body
from src.capability_pack import list_installed_packs
from src.pragma_bundles import BundleConflictResolution, BundleExport, BundleImport, BundleImportReview, export_workmethod_bundle, import_workmethod_bundle
from src.pragma_projects import project_expert_binding, read_workmethod_project
from src.pragma_source import PragmaSourceError
from test_pragma_bundle_binding import environment_choices
from test_pragma_bundle_import import choices
from test_pragma_bundle_skills import skill_tree
from test_pragma_projects import create_native_fixture, native_project
from test_pragma_task_host import bindings


async def payload_request(native_project, monkeypatch, tmp_path, **fixture_options):
    tree = skill_tree(native_project[0])
    native = await create_native_fixture(native_project, bundle_rules=True, **fixture_options)
    exported = await export_workmethod_bundle(BundleExport(projectId="workmethods", revision=1,
        ref=native["refs"]["team"], skill_keys=["exact/allowed"]))
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(tmp_path / "destination"))
    models = native_project[0][1]
    review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=0), router=models)
    selected = {item["requirementId"] for item in review["skillPayloads"]}
    environment = [{"kind": "skill-payload", "requirementId": item["requirementId"]}
                   if item.get("requirementId") in selected else item for item in environment_choices(review)]
    request = BundleImport(content_base64=exported["bytes"], base_revision=0, publication_id=uuid4(),
        conflicts=[], environment=environment)
    return native, request, tree, models


async def test_opaque_role_extension_survives_native_payload_import(native_project, monkeypatch, tmp_path):
    native, request, _, models = await payload_request(native_project, monkeypatch, tmp_path, bundle_opaque_role=True)
    result = await import_workmethod_bundle(request, router=models)
    member = next(item for item in result["snapshot"]["resources"]
                  if item["kind"] == "Expert" and "expert:" + item["metadata"]["id"] == native["refs"]["member"])
    assert member["spec"]["yunbaoRole"] == "future-extension"
    role = project_expert_binding(result["snapshot"], "pragma:workmethods:" + native["refs"]["member"])["role"]
    key = next(key for key in role["skills"] if key != "exact/manual")
    assert key != "exact/allowed" and "METHOD_allowed" in load_skill_body(key)
    assert role["skillUsage"][key] == {"required": True, "when": ""}


async def test_two_native_capabilities_remap_shared_method_rules_to_distinct_installed_keys(native_project, monkeypatch, tmp_path):
    native, request, _, models = await payload_request(native_project, monkeypatch, tmp_path, bundle_duplicate_skill=True)
    assert len([item for item in request.environment if item["kind"] == "skill-payload"]) == 2
    result = await import_workmethod_bundle(request, router=models)
    role = project_expert_binding(result["snapshot"], "pragma:workmethods:" + native["refs"]["member"])["role"]
    keys = [key for key in role["skills"] if key != "exact/manual"]
    assert len(keys) == len(set(keys)) == 2 and "exact/allowed" not in keys
    for key in keys:
        assert "METHOD_allowed" in load_skill_body(key)
        assert role["skillUsage"][key] == {"required": True, "when": "Check evidence", "avoid": "Do not invent sources"}
    assert role["skillUsage"]["exact/manual"]["required"] is False


async def test_payload_import_binds_original_owner_and_replays_without_live_catalog(native_project, monkeypatch, tmp_path):
    native, request, tree, models = await payload_request(native_project, monkeypatch, tmp_path)
    expected = tree.joinpath("SKILL.md").read_bytes()
    tree.joinpath("SKILL.md").unlink()
    result = await import_workmethod_bundle(request, router=models)
    assert result["snapshot"]["revision"] == 1 and result["unresolvedRequirements"] == []
    role = project_expert_binding(result["snapshot"], "pragma:workmethods:" + native["refs"]["member"])["role"]
    key = next(key for key in role["skills"] if key != "exact/manual")
    assert key != "exact/allowed" and "METHOD_allowed" in load_skill_body(key)
    assert role["skillUsage"][key] == {"required": True, "when": "Check evidence", "avoid": "Do not invent sources"}
    assert role["skillUsage"]["exact/manual"]["required"] is False
    assert len(list_installed_packs()) == 1
    from src.skills_storage import load_registry
    from pathlib import Path
    entry = next(item for item in load_registry()["skills"] if item["key"] == key)
    assert Path(entry["source"], entry["relativePath"], "SKILL.md").read_bytes() == expected
    monkeypatch.setattr("src.pragma_bundles.list_agents", lambda: pytest.fail("Replay read live Agents"))
    monkeypatch.setattr("src.pragma_projects.list_agents", lambda: pytest.fail("Replay read Project Agents"))
    monkeypatch.setattr("src.pragma_authoring.read_authoring_bindings", lambda *a, **k: pytest.fail("Replay read live catalog"))
    monkeypatch.setattr("src.pragma_bundle_skills.install_validated_bundle_skills", lambda *_: pytest.fail("Replay reinstalled payload"))
    assert await import_workmethod_bundle(request, router=models) == result


@pytest.mark.parametrize("failure", ["model", "unknown-payload", "duplicate"])
async def test_invalid_preflight_does_not_install_or_publish(native_project, monkeypatch, tmp_path, failure):
    _, request, _, models = await payload_request(native_project, monkeypatch, tmp_path)
    if failure == "model":
        next(item for item in request.environment if item["kind"] == "runtime")["modelId"] = "missing"
    elif failure == "unknown-payload":
        next(item for item in request.environment if item["kind"] == "skill-payload")["requirementId"] = "missing"
    else:
        request.environment.append(next(item for item in request.environment if item["kind"] == "skill-payload"))
    before = await read_workmethod_project()
    with pytest.raises(PragmaSourceError):
        await import_workmethod_bundle(request, router=models)
    assert list_installed_packs() == [] and await read_workmethod_project() == before


async def test_kept_consumers_are_not_rebound_by_shared_capability_update(native_project, monkeypatch, tmp_path):
    _, request, _, models = await payload_request(native_project, monkeypatch, tmp_path)
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(native_project[1]))
    review = await import_workmethod_bundle(BundleImportReview(content_base64=request.content_base64, base_revision=1), router=models)
    decisions = choices(review, "update")
    for item in decisions:
        if item["resourceRef"].startswith("expert:"):
            item["action"] = "keep_local"
    before = await read_workmethod_project()
    with pytest.raises(PragmaSourceError) as failure:
        await import_workmethod_bundle(request.model_copy(update={"base_revision": 1,
            "conflicts": [BundleConflictResolution(**item) for item in decisions]}), router=models)
    assert failure.value.code == "BUNDLE_SKILL_SHARED_CONSUMER"
    assert list_installed_packs() == [] and await read_workmethod_project() == before


async def test_target_changes_after_install_retains_exact_pack_for_reviewed_retry(native_project, monkeypatch, tmp_path):
    from src import pragma_bundles
    from src.pragma_projects import save_expert_team
    from test_pragma_projects import new_team

    _, request, _, models = await payload_request(native_project, monkeypatch, tmp_path)
    original = pragma_bundles._project
    raced = False

    async def project(operation, **kwargs):
        nonlocal raced
        if operation == "bundle-import" and kwargs.get("installedSkills") and not raced:
            raced = True
            await save_expert_team(new_team())
        return await original(operation, **kwargs)

    monkeypatch.setattr(pragma_bundles, "_project", project)
    with pytest.raises(PragmaSourceError) as failure:
        await import_workmethod_bundle(request, router=models)
    assert failure.value.code == "BUNDLE_TARGET_CHANGED" and "保留在能力库" in str(failure.value)
    record = list_installed_packs()[0]
    assert (await read_workmethod_project())["revision"] == 1
    review = await import_workmethod_bundle(BundleImportReview(content_base64=request.content_base64, base_revision=1), router=models)
    retry = BundleImport(content_base64=request.content_base64, base_revision=1, publication_id=uuid4(),
        conflicts=choices(review, "copy"), environment=request.environment)
    result = await import_workmethod_bundle(retry, router=models)
    assert result["snapshot"]["revision"] == 2 and list_installed_packs() == [record]


async def test_external_role_generated_suffix_and_shared_source_key_are_remapped(native_project, monkeypatch, tmp_path):
    from src.agent_storage import get_agent_by_id, save_agent
    from src.agent_skills import compose_expert_skill_usage
    from src.pragma_projects import save_expert_team
    from test_pragma_projects import new_team

    skill_tree(native_project[0])
    for id_ in ("lead", "member"):
        old = get_agent_by_id(id_)
        save_agent({**old, "name": id_, "markdownDoc": "Author example: exact/allowed must remain untouched."}, old)
    source = (await save_expert_team(new_team()))["teams"][0]["source"]
    exported = await export_workmethod_bundle(BundleExport(**source, skill_keys=["exact/allowed"]))
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(tmp_path / "destination"))
    models = native_project[0][1]
    review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=0), router=models)
    payload_ids = {item["requirementId"] for item in review["skillPayloads"]}
    env = [{"kind": "skill-payload", "requirementId": item["requirementId"]}
           if item.get("requirementId") in payload_ids else item for item in environment_choices(review)]
    env.extend({"kind": "expert-runtime", "expertRef": ref, "key": "connection-b", "modelId": "kimi-k3", "thinkingLevel": "low"}
               for ref in review["unboundExperts"])
    result = await import_workmethod_bundle(BundleImport(content_base64=exported["bytes"], base_revision=0,
        publication_id=uuid4(), conflicts=choices(review, "copy"), environment=env), router=models)
    for resource in result["snapshot"]["resources"]:
        if resource["kind"] != "Expert":
            continue
        role = project_expert_binding(result["snapshot"], "pragma:workmethods:expert:" + resource["metadata"]["id"])["role"]
        suffix = compose_expert_skill_usage(role, portable=True)
        assert role["markdownDoc"] == "Author example: exact/allowed must remain untouched.\n" + suffix
        assert "exact/allowed" not in suffix and "Check evidence" in suffix


def test_one_source_method_can_split_into_two_exact_capability_keys():
    from src.pragma_bundles import _bundle_instruction_suffixes
    from src.agent_skills import compose_expert_skill_usage

    resources = [{"kind": "Capability", "metadata": {"id": id_}, "spec": {"config": {"key": "old/key"}}} for id_ in ("a", "b")]
    resources.append({"kind": "Expert", "metadata": {"id": "role"}, "spec": {
        "capabilities": [{"kind": "skill", "ref": "capability:" + id_} for id_ in ("a", "b")],
        "yunbaoRole": {"skillUsage": {"old/key": {"required": True, "when": "Verify"}}},
    }})
    result = _bundle_instruction_suffixes(resources, [{"ownerRef": "capability:" + id_, "key": "new/" + id_} for id_ in ("a", "b")], set())
    assert result[0]["after"] == compose_expert_skill_usage({"skills": ["new/a", "new/b"],
        "skillUsage": {key: {"required": True, "when": "Verify"} for key in ("new/a", "new/b")}}, portable=True)
