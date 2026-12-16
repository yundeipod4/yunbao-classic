"""Native Skill transfer -> original capability owner -> exact runtime reads."""
import base64
import json
import subprocess
import sys
from threading import Event
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from src import pragma_bundle_skills as transfer
from src.agent_skills import load_skill_body
from src.capability_pack import list_installed_packs, uninstall_pack
from src.pragma_bundles import BundleExport, export_workmethod_bundle
from src.pragma_projects import _project, read_workmethod_project
from src.pragma_source import PragmaSourceError
from src.skills_storage import load_registry
from test_pragma_bundle_skills import skill_tree
from test_pragma_projects import create_native_fixture, native_project
from test_pragma_task_host import bindings


def material():
    def file(path, text, executable=False):
        data = text if isinstance(text, bytes) else text.encode()
        return {"path": path, "content": base64.b64encode(data).decode(), "executable": executable}

    return {"bundleFingerprint": "validated-native-bundle", "skills": [
        {"requirementId": "skill-binding-1", "ownerRef": "capability:0000000000000001",
         "name": "Same label", "description": "Native Skill with assets", "files": [
             file("SKILL.md", "---\nname: Same label\ndescription: Test\n---\nMETHOD_IMPORTED"),
             file("assets/sample.bin", bytes(range(256))), file("run.sh", "exit 9\n", True),
             file("references/SKILL.md", "This is a reference, not another selected Skill"),
             file("hooks.json", '{"never":"activate"}'), file("mcpServers.json", '{"never":"activate"}'),
         ]},
        {"requirementId": "skill-binding-2", "ownerRef": "capability:0000000000000002",
         "name": "Same label", "description": "Different source", "files": [
             file("SKILL.md", "---\nname: Same label\ndescription: Other\n---\nMETHOD_SECOND"),
         ]},
    ]}


def test_install_is_original_pack_with_exact_keys_bytes_and_no_implicit_components(bindings):
    from src.mcp_storage import load_servers

    before = load_registry()
    result = transfer.install_validated_bundle_skills(material())
    record = list_installed_packs()[0]
    assert result["packId"] == record["id"]
    assert record["component_counts"] == {"skills": 2, "hooks": 0, "mcp": 0}
    assert record["hooks_path"] == "" and record["mcp_server_ids"] == [] and load_servers() == []
    assert len(result["bindings"]) == 2
    keys = {item["key"] for item in result["bindings"]}
    assert len(keys) == 2 and not keys.intersection({item["key"] for item in before["skills"]})
    registry = load_registry()
    assert [item for item in registry["skills"] if item["key"] not in keys] == before["skills"]
    assert all(not item["isActiveGlobally"] for item in registry["skills"] if item["key"] in keys)
    for payload, binding in zip(material()["skills"], result["bindings"], strict=True):
        assert binding["requirementId"] == payload["requirementId"]
        entry = next(item for item in registry["skills"] if item["key"] == binding["key"])
        assert entry["label"] == payload["name"] and entry["desc"] == payload["description"]
        root = Path(entry["source"], entry["relativePath"])
        for file in payload["files"]:
            assert (root / file["path"]).read_bytes() == base64.b64decode(file["content"])
            assert bool((root / file["path"]).stat().st_mode & 0o111) is file["executable"]
    body = load_skill_body(result["bindings"][0]["key"])
    assert "METHOD_IMPORTED" in body and "METHOD_SECOND" not in body
    assert transfer.install_validated_bundle_skills(material()) == result
    assert len(list_installed_packs()) == 1
    uninstall_pack(record["id"])
    assert load_registry() == before and not Path(record["path"]).exists()


def test_concurrent_retries_share_original_install_receipt(bindings):
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(transfer.install_validated_bundle_skills, [material(), material()]))
    assert results[0] == results[1] and len(list_installed_packs()) == 1


async def test_normal_library_refresh_preserves_exact_selection_and_native_metadata(bindings, monkeypatch):
    import httpx
    from fastapi import FastAPI
    from src.routes.skills import router

    monkeypatch.setattr("src.skills_storage.ensure_default_skill_mounts", lambda **kwargs: None)
    source = material()
    source["skills"][0]["files"][0]["content"] = base64.b64encode(
        b'\xef\xbb\xbf---\nname: "Same label"\ndescription: |\n  Native Skill with assets\n---\nMETHOD_IMPORTED').decode()
    installed = transfer.install_validated_bundle_skills(source)
    keys = {item["key"] for item in installed["bindings"]}
    original = [item for item in load_registry()["skills"] if item["key"] in keys]
    app = FastAPI()
    app.include_router(router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        for _ in range(2):
            response = await client.get("/api/skills")
            assert response.status_code == 200
            items = [item for item in response.json()["skills"] if item["source"] == original[0]["source"]]
            assert items == original
    assert transfer.install_validated_bundle_skills(source) == installed


def test_refresh_at_mount_boundary_does_not_duplicate_exact_keys(bindings, monkeypatch):
    from src import skills_storage
    from src.routes.skills import skills_registry_payload

    monkeypatch.setattr(skills_storage, "ensure_default_skill_mounts", lambda **kwargs: None)
    original = skills_storage.save_registry
    refreshed = False

    def save(**kwargs):
        nonlocal refreshed
        result = original(**kwargs)
        if not refreshed and "mounted_directories" in kwargs:
            refreshed = True
            skills_registry_payload()
        return result

    monkeypatch.setattr(skills_storage, "save_registry", save)
    result = transfer.install_validated_bundle_skills(material())
    assert refreshed
    keys = {item["key"] for item in result["bindings"]}
    assert len([item for item in load_registry()["skills"] if item["key"] in keys]) == len(keys)


@pytest.mark.parametrize("first", ["install", "refresh", "workspace"])
def test_refresh_and_install_serialize_without_stale_registry_overwrite(bindings, monkeypatch, first):
    from src import skills_scanner, skills_storage
    from src.routes.skills import skills_registry_payload

    monkeypatch.setattr(skills_storage, "ensure_default_skill_mounts", lambda **kwargs: None)
    monkeypatch.setattr(skills_storage, "discover_default_skill_directories", lambda **kwargs: [])
    paused, release, second_started = Event(), Event(), Event()
    save, scan, load = skills_storage.save_registry, skills_scanner.scan_mounted_directories, skills_storage.load_registry
    intercepted = False

    def pause_once():
        nonlocal intercepted
        if not intercepted:
            intercepted = True
            paused.set()
            assert release.wait(5), "Test failed to release first operation"

    def save_registry(**kwargs):
        result = save(**kwargs)
        if first == "install" and "mounted_directories" in kwargs:
            pause_once()
        return result

    def scan_registry(*args, **kwargs):
        result = scan(*args, **kwargs)
        if first == "refresh":
            pause_once()
        return result

    def load_registry_for_workspace():
        result = load()
        if first == "workspace":
            pause_once()
        return result

    monkeypatch.setattr(skills_storage, "save_registry", save_registry)
    monkeypatch.setattr(skills_scanner, "scan_mounted_directories", scan_registry)
    monkeypatch.setattr(skills_storage, "load_registry", load_registry_for_workspace)
    install = lambda: transfer.install_validated_bundle_skills(material())
    reader = skills_storage.sync_workspace_skill_mounts if first == "workspace" else skills_registry_payload
    operations = [install, reader] if first == "install" else [reader, install]

    def second():
        second_started.set()
        return operations[1]()

    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(operations[0])
        try:
            assert paused.wait(5)
            b = pool.submit(second)
            assert second_started.wait(5) and not b.done()
        finally:
            release.set()
        values = [a.result(timeout=5), b.result(timeout=5)]
    installed = values[0 if first == "install" else 1]
    keys = {item["key"] for item in installed["bindings"]}
    assert len([item for item in load_registry()["skills"] if item["key"] in keys]) == 2
    assert transfer.install_validated_bundle_skills(material()) == installed


@pytest.mark.parametrize("stage", ["reserved", "files", "mounted", "skills", "committed"])
def test_process_exit_recovers_same_original_pack_without_orphan_mounts(bindings, stage):
    script = '''
import json, os, sys
from src import capability_pack as packs, skills_storage as skills
from src.pragma_bundle_skills import install_validated_bundle_skills
stage = sys.argv[1]
save_pack, save_skills, copy = packs._save_registry, skills.save_registry, packs.shutil.copytree
def save_records(records):
    save_pack(records)
    expected = "installing" if stage == "reserved" else "installed"
    if stage in ("reserved", "committed") and any(r.get("install_state") == expected for r in records):
        os._exit(72)
def copy_files(*args, **kwargs):
    result = copy(*args, **kwargs)
    if stage == "files": os._exit(72)
    return result
def save_methods(**kwargs):
    save_skills(**kwargs)
    if stage == "mounted" and "mounted_directories" in kwargs: os._exit(72)
    if stage == "skills" and "skills" in kwargs: os._exit(72)
packs._save_registry, skills.save_registry, packs.shutil.copytree = save_records, save_methods, copy_files
install_validated_bundle_skills(json.load(sys.stdin))
'''
    result = subprocess.run([sys.executable, "-c", script, stage], input=json.dumps(material()),
                            text=True, capture_output=True, timeout=20)
    assert result.returncode == 72, result.stderr
    pending = list_installed_packs()
    assert len(pending) == 1
    assert pending[0]["install_state"] == ("installed" if stage == "committed" else "installing")
    installed = transfer.install_validated_bundle_skills(material())
    assert installed["packId"] == pending[0]["id"]
    assert len(list_installed_packs()) == 1 and list_installed_packs()[0]["install_state"] == "installed"
    assert load_registry()["mounted_directories"].count(pending[0]["skills_mount"]) == 1
    assert len([item for item in load_registry()["skills"] if item["source"] == pending[0]["skills_mount"]]) == 2


def test_registry_write_with_lost_ack_keeps_committed_installation(bindings, monkeypatch):
    from src import capability_pack

    original = capability_pack._save_registry

    def save(records):
        original(records)
        if any(item.get("install_state") == "installed" for item in records):
            raise OSError("Commit succeeded, reply lost")

    monkeypatch.setattr(capability_pack, "_save_registry", save)
    installed = transfer.install_validated_bundle_skills(material())
    assert installed == transfer.install_validated_bundle_skills(material())
    assert len(list_installed_packs()) == 1


@pytest.mark.parametrize("failure", ["copy", "scan", "registry"])
def test_install_failure_leaves_no_partial_mount_or_pack(bindings, monkeypatch, failure):
    from src import capability_pack, skills_scanner

    before = load_registry()

    def fail(*args, **kwargs):
        raise OSError("injected install failure")

    if failure == "copy":
        monkeypatch.setattr(capability_pack.shutil, "copytree", fail)
    elif failure == "scan":
        monkeypatch.setattr(skills_scanner, "scan_mounted_directories", fail)
    else:
        monkeypatch.setattr(capability_pack, "_save_registry", fail)
    with pytest.raises(PragmaSourceError, match="injected install failure"):
        transfer.install_validated_bundle_skills(material())
    assert load_registry() == before and list_installed_packs() == []
    assert not list(capability_pack._packs_root().glob("pack_*"))


@pytest.mark.parametrize("change", ["bytes", "mode", "missing", "extra"])
def test_replay_rejects_changed_installed_files_without_overwrite_or_duplicate(bindings, change):
    result = transfer.install_validated_bundle_skills(material())
    binding = result["bindings"][0]
    entry = next(item for item in load_registry()["skills"] if item["key"] == binding["key"])
    root = Path(entry["source"], entry["relativePath"])
    if change == "bytes":
        (root / "SKILL.md").write_text("User edited body")
    elif change == "mode":
        (root / "run.sh").chmod(0o644)
    elif change == "missing":
        (root / "assets/sample.bin").unlink()
    else:
        (root / "extra.txt").write_text("User added file")
    with pytest.raises(PragmaSourceError, match="已变化"):
        transfer.install_validated_bundle_skills(material())
    assert len(list_installed_packs()) == 1
    assert (root / "SKILL.md").is_file()


async def test_native_package_install_preserves_source_and_does_not_publish_or_execute(native_project):
    native = await create_native_fixture(native_project, bundle_rules=True)
    root = skill_tree(native_project[0])
    exported = await export_workmethod_bundle(BundleExport(projectId="workmethods", revision=1,
        ref=native["refs"]["member"], skill_keys=["exact/allowed"]))
    selected = exported["skillPayloads"][0]["requirementId"]
    before = await read_workmethod_project()
    source = await _project("bundle-skill-source", bytes=exported["bytes"], requirementIds=[selected])
    installed = transfer.install_validated_bundle_skills(source)
    key = installed["bindings"][0]["key"]
    assert key != "exact/allowed" and "METHOD_allowed" in load_skill_body(key)
    assert root.joinpath("check.sh").read_text() == "#!/bin/sh\nexit 0\n"
    assert await read_workmethod_project() == before
    assert not (native_project[1] / "data/missions").exists()
    for ids in (["unknown"], [selected, selected], []):
        with pytest.raises(PragmaSourceError):
            await _project("bundle-skill-source", bytes=exported["bytes"], requirementIds=ids)
    assert len(list_installed_packs()) == 1
