"""Native Bundle localization and atomic Project import, without fake stores."""
import asyncio
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from src.agent_storage import get_agent_by_id, list_agents, save_agent
from src.pragma_bundles import (
    BundleImport, BundleImportReview, SavedBundleTarget, export_workmethod_bundle,
    import_workmethod_bundle,
)
from src.pragma_projects import read_workmethod_project, save_expert_team
from src.pragma_source import PragmaSourceError
from test_pragma_projects import create_native_fixture, native_project, new_team
from test_pragma_task_host import bindings


def choices(review, action):
    return [{"resourceRef": item["ref"], "action": action,
             "localRefs": sorted({match["localRef"] for match in item["matches"]})} for item in review["conflicts"]]


async def native_bundle(native_project):
    native = await create_native_fixture(native_project, flow_source=True, flow_execution=True, flow_collaboration=True, bundle_permissions=True)
    exported = await export_workmethod_bundle(SavedBundleTarget(projectId="workmethods",
        revision=native["snapshot"]["revision"], ref=native["refs"]["flow"]))
    return native, exported


async def test_import_review_and_http_publication_into_isolated_home(native_project, monkeypatch, tmp_path):
    from src.routes.expert_teams import router

    native, exported = await native_bundle(native_project)
    agents = list_agents()
    target = tmp_path / "destination"
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(target))
    app = FastAPI()
    app.include_router(router)
    body = {"content_base64": exported["bytes"], "base_revision": 0}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        review = await client.post("/api/expert-teams/bundles/import-review", json=body)
        assert review.status_code == 200, review.text
        assert review.json()["conflicts"] == []
        assert not target.exists()  # Review is not an installation.
        body.update(publication_id=str(uuid4()), conflicts=[])
        accepted = await client.post("/api/expert-teams/bundles/import", json=body)
        assert accepted.status_code == 200, accepted.text
        result = accepted.json()
        replay = await client.post("/api/expert-teams/bundles/import", json=body)
        assert replay.status_code == 200 and replay.json() == result
    assert result["snapshot"]["revision"] == 1
    assert result["roots"] == [native["refs"]["flow"]]
    assert result["snapshot"]["resources"] == exported["resources"]
    assert result["unresolvedRequirements"] == exported["manifest"]["requirements"]
    assert list_agents() == agents and not (target / "data/missions").exists()
    assert (await read_workmethod_project())["revision"] == 1


@pytest.mark.parametrize("action", ["copy", "keep_local", "update"])
async def test_native_conflict_actions_rewrite_complete_graph_and_replay(native_project, action):
    native, exported = await native_bundle(native_project)
    before = await read_workmethod_project()
    review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=before["revision"]))
    request = BundleImport(content_base64=exported["bytes"], base_revision=before["revision"], publication_id=uuid4(),
        conflicts=choices(review, action))
    first, second = await asyncio.gather(import_workmethod_bundle(request), import_workmethod_bundle(request))
    assert first == second
    assert first["snapshot"]["revision"] == before["revision"] + 1
    assert await import_workmethod_bundle(request) == first
    if action == "copy":
        assert all(source != target for source, target in first["mappings"].items())
        # Re-exporting the new Flow uses SDK traversal: dangling old references
        # would pull originals into this closure and violate the exact ref set.
        copied = await export_workmethod_bundle(SavedBundleTarget(projectId="workmethods",
            revision=first["snapshot"]["revision"], ref=first["roots"][0]))
        prefixes = {"Expert": "expert", "ExpertTeam": "team", "Flow": "flow", "Capability": "capability",
                    "RuntimeProfile": "runtime-profile", "ContextStore": "context-store"}
        assert {prefixes[item["kind"]] + ":" + item["metadata"]["id"] for item in copied["resources"]} == set(first["mappings"].values())
        team = next(item for item in copied["resources"] if item["kind"] == "ExpertTeam")
        ids = {ref.split(":")[1] for ref in first["mappings"].values() if ref.startswith("expert:")}
        lead = first["mappings"][native["refs"]["lead"]].split(":")[1]
        member = first["mappings"][native["refs"]["member"]].split(":")[1]
        assert team["spec"]["delegation"]["permissions"] == {"spawn": {member: [lead]}, "interact": {member: [lead]}}
        assert set(team["spec"]["delegation"]["runtimes"]) == {member}
        assert set(team["spec"]["delegation"]["runtimes"].values()) <= set(first["mappings"].values())
        assert team["spec"]["futureImportField"] == {"keep": "original"}
        for store in team["spec"]["contextStores"]:
            if store["visibility"]["mode"] != "all":
                assert set(store["visibility"]["expertIds"]) <= ids
    elif action == "keep_local":
        assert first["snapshot"]["resources"] == before["resources"]
    else:
        refs = set(first["mappings"].values())
        imported = [item for item in first["snapshot"]["resources"] if item["metadata"]["id"] in {ref.split(":")[1] for ref in refs}]
        assert len(imported) == len(exported["resources"])


async def test_import_requires_explicit_conflicts_and_rejects_changed_review(native_project):
    _, exported = await native_bundle(native_project)
    before = await read_workmethod_project()
    request = BundleImport(content_base64=exported["bytes"], base_revision=before["revision"], publication_id=uuid4(), conflicts=[])
    with pytest.raises(PragmaSourceError) as unresolved:
        await import_workmethod_bundle(request)
    assert unresolved.value.status == 409
    assert await read_workmethod_project() == before
    review = await import_workmethod_bundle(BundleImportReview(**request.model_dump(exclude={"publication_id", "conflicts", "environment"})))
    changes = choices(review, "copy")
    accepted = await import_workmethod_bundle(BundleImport(**{**request.model_dump(), "conflicts": changes}))
    with pytest.raises(PragmaSourceError) as stale:
        await import_workmethod_bundle(BundleImport(**{**request.model_dump(), "publication_id": uuid4(), "conflicts": changes}))
    assert stale.value.code == "BUNDLE_TARGET_CHANGED"
    assert await read_workmethod_project() == accepted["snapshot"]
    # Same publication cannot be reused to choose a different result.
    with pytest.raises(PragmaSourceError) as reused:
        await import_workmethod_bundle(BundleImport(**{**request.model_dump(), "conflicts": [
            {**item, "action": "keep_local"} for item in changes]}))
    assert reused.value.code == "BUNDLE_PUBLICATION_CONFLICT"


async def test_external_agent_conflict_cannot_be_updated_or_duplicated_silently(native_project):
    for id_ in ("lead", "member"):
        role = get_agent_by_id(id_)
        save_agent({**role, "name": id_}, role)
    source = (await save_expert_team(new_team()))["teams"][0]["source"]
    exported = await export_workmethod_bundle(SavedBundleTarget(**source))
    before, agents = await read_workmethod_project(), list_agents()
    review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=before["revision"]))
    external = [item for item in review["conflicts"] if item["external"]]
    assert len(external) == 2
    resolutions = choices(review, "update")
    request = BundleImport(content_base64=exported["bytes"], base_revision=before["revision"], publication_id=uuid4(), conflicts=resolutions)
    with pytest.raises(PragmaSourceError) as blocked:
        await import_workmethod_bundle(request)
    assert blocked.value.code == "BUNDLE_EXTERNAL_UPDATE"
    resolutions = [{**choice, "action": "keep_local" if item["external"] else "copy"}
                   for item, choice in zip(review["conflicts"], resolutions)]
    result = await import_workmethod_bundle(BundleImport(**{**request.model_dump(), "conflicts": resolutions}))
    assert not any(item["kind"] == "Expert" for item in result["snapshot"]["resources"])
    assert list_agents() == agents


async def test_bad_encoding_never_creates_project(native_project):
    with pytest.raises(PragmaSourceError) as error:
        await import_workmethod_bundle(BundleImportReview(content_base64="!!!", base_revision=0))
    assert error.value.code == "BUNDLE_ENCODING_INVALID"
    assert not native_project[1].exists()


async def test_external_same_name_replacement_requires_reinspection(native_project, monkeypatch, tmp_path):
    from src.agent_storage import delete_agent

    for id_ in ("lead", "member"):
        role = get_agent_by_id(id_)
        save_agent({**role, "name": id_}, role)
    source = (await save_expert_team(new_team()))["teams"][0]["source"]
    exported = await export_workmethod_bundle(SavedBundleTarget(**source))
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(tmp_path / "other-project"))
    review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=0))
    request = BundleImport(content_base64=exported["bytes"], base_revision=0, publication_id=uuid4(), conflicts=choices(review, "keep_local"))
    old = get_agent_by_id("member")
    delete_agent("member", old)
    replacement = {**old, "id": "other-member", "pragmaResourceId": "z" * 16}
    save_agent(replacement, None)
    with pytest.raises(PragmaSourceError) as error:
        await import_workmethod_bundle(request)
    assert error.value.code == "BUNDLE_CONFLICT_UNRESOLVED"
    assert (await read_workmethod_project())["revision"] == 0
    # Explicitly accept the new precise target. A later rename/delete cannot
    # reinterpret an already accepted receipt or create another revision.
    review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=0))
    request = BundleImport(**{**request.model_dump(), "conflicts": choices(review, "keep_local")})
    accepted = await import_workmethod_bundle(request)
    delete_agent("other-member", get_agent_by_id("other-member"))
    replay = await import_workmethod_bundle(request)
    assert replay["roots"] == accepted["roots"] and replay["mappings"] == accepted["mappings"]
    assert replay["snapshot"]["resources"] == accepted["snapshot"]["resources"]
    assert replay["snapshot"]["revision"] == 1
    with pytest.raises(PragmaSourceError) as wrong_base:
        await import_workmethod_bundle(request.model_copy(update={"base_revision": 1}))
    assert wrong_base.value.code == "BUNDLE_PUBLICATION_CONFLICT"


async def test_copy_names_use_native_unicode_limits_and_unique_suffixes(native_project):
    for id_, name in [("lead", "研" * 50), ("member", "😀" * 50)]:
        role = get_agent_by_id(id_)
        save_agent({**role, "name": name}, role)
    source = (await save_expert_team(new_team()))["teams"][0]["source"]
    exported = await export_workmethod_bundle(SavedBundleTarget(**source))
    for ordinal in (1, 2):
        snapshot = await read_workmethod_project()
        review = await import_workmethod_bundle(BundleImportReview(content_base64=exported["bytes"], base_revision=snapshot["revision"]))
        result = await import_workmethod_bundle(BundleImport(content_base64=exported["bytes"], base_revision=snapshot["revision"],
            publication_id=uuid4(), conflicts=choices(review, "copy")))
        targets = set(result["mappings"].values())
        experts = [item for item in result["snapshot"]["resources"] if item["kind"] == "Expert"
                   and "expert:" + item["metadata"]["id"] in targets]
        assert len(experts) == 2
        suffix = " (copy)" if ordinal == 1 else " (copy 2)"
        assert all(len(item["metadata"]["name"]) <= 50 and item["metadata"]["name"].endswith(suffix) for item in experts)


@pytest.mark.parametrize("binary", [False, True])
async def test_artifact_import_survives_original_cache_cleanup_and_reexport(native_project, tmp_path, binary):
    import base64
    import json
    import os
    from io import BytesIO
    from pathlib import Path
    from zipfile import ZipFile

    bundle = os.environ["YUNBAO_TEST_PRAGMA_BUNDLE"]
    fixtures = Path(__file__).resolve().parents[3] / "scripts/tests/fixtures/pragma"

    async def run(name, **values):
        process = await asyncio.create_subprocess_exec(str(Path(bundle, "bin/node")), str(fixtures / name),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        stdout, stderr = await process.communicate(json.dumps({"bundle": bundle, **values}).encode())
        assert process.returncode == 0, stderr.decode()
        return json.loads(stdout)

    source = await run("bundle-project-artifacts.mjs", pragmaHome=str(native_project[1]), binary=binary)
    exported = await export_workmethod_bundle(SavedBundleTarget(**source))
    result = await run("bundle-import-artifacts.mjs", pragmaHome=str(tmp_path / "artifact-destination"),
                       bytes=exported["bytes"], binary=binary)
    assert result["revision"] == (3 if binary else 2) and result["readsDuringMaintenance"] >= 4
    assert len(result["evidence"]) == 2
    with ZipFile(BytesIO(base64.b64decode(result["exported"]["bytes"]))) as archive:
        evidence = [name for name in archive.namelist() if name.endswith("selected.md")]
        assert len(evidence) == 1
        assert archive.read(evidence[0]) == b"ORIGINAL_SELECTED_EVIDENCE"
        assert not any(name.endswith("receipt.json") or name.endswith("unselected.md") for name in archive.namelist())
        if binary:
            expected = {
                "figure.png": base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGfoAAAAASUVORK5CYII="),
                "data.csv": "\ufeff课题,状态\r\nA,待验证\r\n".encode("utf-8"),
            }
            assert len(result["attachments"]) == 4
            for path, encoded in result["attachments"]:
                assert base64.b64decode(encoded) == expected[Path(path).name]
            for name, contents in expected.items():
                paths = [path for path in archive.namelist() if path.endswith(name)]
                assert len(paths) == 1
                assert archive.read(paths[0]) == contents
