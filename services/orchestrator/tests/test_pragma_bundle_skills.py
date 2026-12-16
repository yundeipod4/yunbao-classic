"""Native Skill bytes are portable; inspecting a bundle does not install it."""
import base64
import os
from io import BytesIO
from zipfile import ZipFile

import httpx
import pytest
from fastapi import FastAPI

from src import pragma_bundle_skills as collector
from src.agent_storage import get_agent_by_id, save_agent
from src.pragma_bundles import BundleExport, export_workmethod_bundle, inspect_workmethod_bundle
from src.pragma_projects import read_workmethod_project, save_expert_team
from src.pragma_source import PragmaSourceError
from src.skills_storage import load_registry, save_registry
from test_pragma_projects import create_native_fixture, native_project, new_team
from test_pragma_task_host import bindings


def skill_tree(bindings):
    root = bindings[3].parent / "methods/allowed"
    root.joinpath("SKILL.md").write_bytes(
        b'\xef\xbb\xbf---\r\nname: "evidence: check"\r\ndescription: >-\r\n  Read original\r\n  evidence carefully.\r\ndisable-model-invocation: true\r\n---\r\nMETHOD_allowed\r\n')
    root.joinpath("assets").mkdir()
    root.joinpath("assets/sample.bin").write_bytes(bytes(range(256)))
    root.joinpath("check.sh").write_text("#!/bin/sh\nexit 0\n")
    root.joinpath("check.sh").chmod(0o755)
    return root


def test_collection_keeps_exact_bytes_modes_and_does_not_touch_registry(bindings):
    root = skill_tree(bindings)
    before = load_registry()
    payload = collector.collect_bundle_skills(["exact/allowed"], {"exact/allowed"})[0]
    assert payload["key"] == "exact/allowed"
    assert {item["path"] for item in payload["files"]} == {"SKILL.md", "assets/sample.bin", "check.sh"}
    for item in payload["files"]:
        assert base64.b64decode(item["content"]) == root.joinpath(item["path"]).read_bytes()
        assert item["executable"] is (item["path"] == "check.sh")
    assert load_registry() == before


def test_unreadable_subtree_does_not_export_a_silently_incomplete_skill(bindings, monkeypatch):
    root = skill_tree(bindings)
    original = os.scandir
    blocked = root.joinpath("assets").stat().st_ino

    def scan(path):
        if isinstance(path, int) and os.fstat(path).st_ino == blocked:
            raise PermissionError("Cannot read selected assets")
        return original(path)

    monkeypatch.setattr(os, "scandir", scan)
    with pytest.raises(PragmaSourceError, match="Cannot read selected assets") as error:
        collector.collect_bundle_skills(["exact/allowed"], {"exact/allowed"})
    assert error.value.code == "BUNDLE_SKILL_FILES_INVALID"


@pytest.mark.parametrize("keys", [["allowed"], ["exact/other"], ["exact/allowed", "exact/allowed"]])
def test_collection_rejects_nonexact_or_unselected_keys(bindings, keys):
    with pytest.raises(PragmaSourceError, match="准确方法"):
        collector.collect_bundle_skills(keys, {"exact/allowed"})


@pytest.mark.parametrize("kind", ["child-link", "root-link", "parent-link", "hardlink", "escape", "fifo", "env"])
def test_collection_rejects_unsafe_entries_before_export(bindings, kind):
    root = bindings[3].parent / "methods/allowed"
    registry = load_registry()
    if kind == "child-link":
        root.joinpath("linked").symlink_to(root.parent / "other", target_is_directory=True)
    elif kind in ("root-link", "parent-link"):
        root.parent.joinpath("linked").symlink_to(root.parent, target_is_directory=True)
        registry["skills"][0]["relativePath"] = "linked/allowed" if kind == "parent-link" else "linked"
        if kind == "root-link":
            root.parent.joinpath("SKILL.md").write_text("root")
    elif kind == "hardlink":
        os.link(root / "SKILL.md", root / "linked.md")
    elif kind == "escape":
        registry["skills"][0]["relativePath"] = "../methods/allowed"
    elif kind == "fifo":
        os.mkfifo(root / "pipe")
    else:
        root.joinpath(".env").write_text("secret")
    save_registry(skills=registry["skills"])
    with pytest.raises(PragmaSourceError) as error:
        collector.collect_bundle_skills(["exact/allowed"], {"exact/allowed"})
    assert error.value.code == "BUNDLE_SKILL_FILES_INVALID"


@pytest.mark.parametrize("limit", ["MAX_SKILL_BYTES", "MAX_SKILL_FILES", "MAX_PAYLOAD_BYTES", "MAX_PAYLOAD_FILES"])
def test_collection_enforces_limits_during_read(bindings, monkeypatch, limit):
    root = skill_tree(bindings)
    # Each Skill fits alone; combined payload must still be bounded.
    size = sum(path.stat().st_size for path in root.rglob("*") if path.is_file())
    value = 200 if limit == "MAX_SKILL_BYTES" else 2 if limit == "MAX_SKILL_FILES" else size + 1 if limit == "MAX_PAYLOAD_BYTES" else 3
    monkeypatch.setattr(collector, limit, value)
    with pytest.raises(PragmaSourceError, match="exceed"):
        collector.collect_bundle_skills(["exact/allowed", "exact/manual"], {"exact/allowed", "exact/manual"})


async def test_selected_skill_payload_http_uses_native_codec_and_readonly_review(native_project, monkeypatch):
    from src.routes.expert_teams import router
    from src import models_config

    bindings, home = native_project
    root = skill_tree(bindings)
    for id_ in ("lead", "member"):
        role = get_agent_by_id(id_)
        save_agent({**role, "name": id_}, role)
    source = (await save_expert_team(new_team()))["teams"][0]["source"]
    before = await read_workmethod_project()
    registry = load_registry()
    monkeypatch.setattr(models_config, "get_router", lambda: bindings[1])
    app = FastAPI()
    app.include_router(router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        result = await client.post("/api/expert-teams/bundles/export", json={**source, "skill_keys": ["exact/allowed"]})
        assert result.status_code == 200, result.text
        inspect = await client.post("/api/expert-teams/bundles/inspect", content=result.content)
        assert inspect.status_code == 200, inspect.text
        review = await client.post("/api/expert-teams/bundles/import-review", json={
            "content_base64": base64.b64encode(result.content).decode(), "base_revision": 1})
        assert review.status_code == 200, review.text
    inspected = inspect.json()
    assert review.json()["skillPayloads"] == inspected["skillPayloads"]
    assert len(inspected["skillPayloads"]) == 1
    payload = inspected["skillPayloads"][0]
    assert payload["name"] == "evidence: check" and payload["description"] == "Read original evidence carefully."
    requirement = next(item for item in inspected["manifest"]["requirements"] if item["id"] == payload["requirementId"])
    assert requirement["required"] is True and requirement["payload"]["codec"] == "pragma.skill@v1"
    assert all("content" not in item for item in payload["files"])
    with ZipFile(BytesIO(result.content)) as archive:
        prefix = requirement["payload"]["root"] + "/files/"
        for item in payload["files"]:
            assert archive.read(prefix + item["path"]) == root.joinpath(item["path"]).read_bytes()
        assert b"METHOD_manual" not in b"\n".join(archive.read(name) for name in archive.namelist())
    assert load_registry() == registry and await read_workmethod_project() == before
    assert not (home / "data/missions").exists()


async def test_native_expert_payload_and_missing_explicit_selection(native_project):
    native = await create_native_fixture(native_project, bundle_rules=True)
    skill_tree(native_project[0])
    source = {"projectId": "workmethods", "revision": native["snapshot"]["revision"], "ref": native["refs"]["member"]}
    result = await export_workmethod_bundle(BundleExport(**source, skill_keys=["exact/allowed"]))
    assert len(result["skillPayloads"]) == 1
    native_project[0][3].parent.joinpath("methods/allowed/SKILL.md").unlink()
    with pytest.raises(PragmaSourceError) as error:
        await export_workmethod_bundle(BundleExport(**source, skill_keys=["exact/allowed"]))
    assert error.value.code == "BUNDLE_SKILL_UNAVAILABLE"


async def test_native_export_keeps_method_closure_after_registered_source_changes(native_project):
    """Portable bytes stay usable; a fresh export must not reuse stale method files."""
    native = await create_native_fixture(native_project, bundle_rules=True)
    root = skill_tree(native_project[0])
    root.joinpath("reference.md").write_text("Reference version one\n")
    source = {"projectId": "workmethods", "revision": native["snapshot"]["revision"],
              "ref": native["refs"]["member"]}
    before, registry = await read_workmethod_project(), load_registry()
    original_files = {path.relative_to(root).as_posix(): path.read_bytes()
                      for path in root.rglob("*") if path.is_file()}
    old_export = await export_workmethod_bundle(BundleExport(**source, skill_keys=["exact/allowed"]))

    root.joinpath("SKILL.md").write_bytes(original_files["SKILL.md"].replace(b"METHOD_allowed", b"METHOD_updated"))
    root.joinpath("reference.md").write_text("Reference version two\n")
    root.joinpath("check.sh").write_text("#!/bin/sh\nexit 7\n")
    root.joinpath("assets/sample.bin").write_bytes(b"Updated binary\x00")
    updated_files = {path.relative_to(root).as_posix(): path.read_bytes()
                     for path in root.rglob("*") if path.is_file()}
    assert all(original_files[path] != updated_files[path] for path in original_files)
    new_export = await export_workmethod_bundle(BundleExport(**source, skill_keys=["exact/allowed"]))

    # The real native inspector reads each saved archive, not the active registry.
    # This tests portable definitions only, not Mission dependency pinning.
    for exported, expected in ((old_export, original_files), (new_export, updated_files)):
        contents = base64.b64decode(exported["bytes"])
        inspected = await inspect_workmethod_bundle(contents)
        payload = inspected["skillPayloads"][0]
        requirement = next(item for item in inspected["manifest"]["requirements"]
                           if item["id"] == payload["requirementId"])
        assert requirement["payload"]["codec"] == "pragma.skill@v1"
        assert {item["path"] for item in payload["files"]} == set(expected)
        with ZipFile(BytesIO(contents)) as archive:
            prefix = requirement["payload"]["root"] + "/files/"
            assert {path: archive.read(prefix + path) for path in expected} == expected
        assert next(item for item in payload["files"] if item["path"] == "check.sh")["executable"] is True
    assert await read_workmethod_project() == before and load_registry() == registry
    assert not native_project[1].joinpath("data/missions").exists()


async def test_invalid_skill_metadata_does_not_create_export_or_revision(native_project):
    native = await create_native_fixture(native_project, bundle_rules=True)
    source = {"projectId": "workmethods", "revision": native["snapshot"]["revision"], "ref": native["refs"]["member"]}
    before = await read_workmethod_project()
    # Existing test Skill has no description: explicit portable selection must
    # not invent metadata or silently fall back to a definitions-only export.
    with pytest.raises(PragmaSourceError) as error:
        await export_workmethod_bundle(BundleExport(**source, skill_keys=["exact/allowed"]))
    assert error.value.code == "BUNDLE_SKILL_PAYLOAD_INVALID"
    assert await read_workmethod_project() == before


async def test_inspector_checks_inner_skill_payload_not_just_outer_archive(native_project):
    import asyncio
    import json
    from pathlib import Path

    native = await create_native_fixture(native_project, bundle_rules=True)
    skill_tree(native_project[0])
    exported = await export_workmethod_bundle(BundleExport(projectId="workmethods", revision=1,
        ref=native["refs"]["member"], skill_keys=["exact/allowed"]))
    bundle = os.environ["YUNBAO_TEST_PRAGMA_BUNDLE"]
    fixture = Path(__file__).resolve().parents[3] / "scripts/tests/fixtures/pragma/bundle-skill-inputs.mjs"
    process = await asyncio.create_subprocess_exec(str(Path(bundle, "bin/node")), str(fixture),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    stdout, stderr = await process.communicate(json.dumps({"bundle": bundle, "bytes": exported["bytes"]}).encode())
    assert process.returncode == 0, stderr.decode()
    before, registry = await read_workmethod_project(), load_registry()
    for name, contents in json.loads(stdout).items():
        if name == "whitespace":
            result = await inspect_workmethod_bundle(base64.b64decode(contents))
            assert result["skillPayloads"][0]["description"] == "Read original evidence carefully."
            continue
        with pytest.raises(PragmaSourceError) as error:
            await inspect_workmethod_bundle(base64.b64decode(contents))
        # Original Project loader owns requirement/slot coherence and rejects
        # these before the Host's payload-type inspection runs.
        expected = "manifest.invalid" if name in {"wrong-owner", "wrong-kind"} else "BUNDLE_SKILL_PAYLOAD_INVALID"
        assert error.value.code == expected, (name, str(error.value))
    assert await read_workmethod_project() == before and load_registry() == registry
