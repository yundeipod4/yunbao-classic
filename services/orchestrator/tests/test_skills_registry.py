"""P2-01 — skills registry persistence and SKILL.md scanning."""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.main import app
from src.skills_scanner import scan_mounted_directories
from src.skills_storage import load_registry, save_registry, skills_dir

client = TestClient(app)


@pytest.mark.parametrize("change_mount", [False, True])
def test_slow_scan_preserves_concurrent_user_intent(skills_data_dir, tmp_path, monkeypatch, change_mount):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from src.routes.skills import skills_registry_payload

    mount = str(tmp_path / "original")
    old = {"key": "original/one", "source": mount, "isActiveGlobally": True}
    save_registry(mounted_directories=[mount], skills=[old])
    monkeypatch.setattr("src.skills_storage.ensure_default_skill_mounts", lambda **_: [])
    entered, release = Event(), Event()

    def scan(*_, **__):
        entered.set()
        assert release.wait(5)
        return [{**old, "desc": "Fresh metadata"}]

    monkeypatch.setattr("src.skills_scanner.scan_mounted_directories", scan)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(skills_registry_payload)
        assert entered.wait(5)
        if change_mount:
            save_registry(mounted_directories=[], skills=[])
        else:
            save_registry(skills=[{**old, "isActiveGlobally": False}])
        release.set()
        result = future.result(5)
    assert result == load_registry()
    if change_mount:
        assert result["mounted_directories"] == []
        # App-shipped methods survive an unmount, but never re-enable themselves.
        assert [item["key"] for item in result["skills"]] == ["yunbao-builtin/ctyun-research"]
        assert result["skills"][0]["isActiveGlobally"] is False
    else:
        assert result["skills"][0]["isActiveGlobally"] is False
        assert result["skills"][0]["desc"] == "Fresh metadata"


@pytest.fixture
def skills_data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    target = tmp_path / "skills"
    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(target))
    return target


def test_slow_default_discovery_cannot_restore_previous_workspace_mounts(skills_data_dir, tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from src.routes.skills import skills_registry_payload
    from src.skills_storage import ensure_default_skill_mounts

    a, b = str(tmp_path / 'A'), str(tmp_path / 'B')
    selected = {'workspace_path': a}
    entered, release = Event(), Event()

    def discover(*, workspace_path=None):
        if workspace_path == a:
            entered.set()
            assert release.wait(5)
        return [str(Path(workspace_path) / '.agents/skills')]

    monkeypatch.setattr('src.workspace.get_workspace', lambda: selected)
    monkeypatch.setattr('src.skills_storage.discover_default_skill_directories', discover)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(skills_registry_payload, rescan=False)
        assert entered.wait(5)
        selected['workspace_path'] = b
        ensure_default_skill_mounts(workspace_path=b)
        expected = load_registry()
        release.set()
        assert pending.result(5) == expected
    assert load_registry() == expected


def test_registry_readers_keep_complete_snapshot_during_save(
    skills_data_dir: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    previous = save_registry(mounted_directories=["/old"])
    observed = []
    real_open = io.open

    def observe_write_open(file, mode="r", *args, **kwargs):
        stream = real_open(file, mode, *args, **kwargs)
        if "w" in mode:
            try:
                observed.append(load_registry())
            except BaseException:
                stream.close()
                raise
        return stream

    monkeypatch.setattr(io, "open", observe_write_open)
    saved = save_registry(mounted_directories=["/new"])

    assert observed == [previous]
    assert load_registry() == saved
    assert saved["mounted_directories"] == ["/new"]
    assert sorted(p.name for p in skills_data_dir.iterdir()) == ["registry.json"]


def test_interrupted_registry_write_preserves_previous_snapshot(
    skills_data_dir: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    previous = save_registry(mounted_directories=["/old"])
    real_open = io.open

    class InterruptedWriter:
        def __init__(self, stream):
            self.stream = stream

        def __getattr__(self, name):
            return getattr(self.stream, name)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            self.stream.close()

        def write(self, content):
            self.stream.write(content[: len(content) // 2])
            self.stream.flush()
            raise OSError("simulated interrupted registry write")

    def interrupt_write(file, mode="r", *args, **kwargs):
        stream = real_open(file, mode, *args, **kwargs)
        return InterruptedWriter(stream) if "w" in mode else stream

    monkeypatch.setattr(io, "open", interrupt_write)
    with pytest.raises(OSError, match="interrupted registry write"):
        save_registry(mounted_directories=["/new"])

    assert load_registry() == previous
    assert sorted(p.name for p in skills_data_dir.iterdir()) == ["registry.json"]


def _write_skill(root: Path, folder: str, title: str, body: str) -> None:
    skill_dir = root / folder
    skill_dir.mkdir(parents=True, exist_ok=True)
    (skill_dir / "SKILL.md").write_text(f"# {title}\n\n{body}\n", encoding="utf-8")


def test_scan_finds_skill_md_and_preserves_active_flag(tmp_path: Path) -> None:
    mount = tmp_path / "cursor-skills"
    _write_skill(mount, "commit", "Commit Skill", "Create atomic git commits.")
    existing = [{"key": "cursor-skills/commit", "source": str(mount.resolve()), "isActiveGlobally": True}]
    found = scan_mounted_directories([str(mount)], existing_skills=existing)
    assert len(found) == 1
    assert found[0]["key"] == "cursor-skills/commit"
    assert found[0]["label"] == "Commit Skill"
    assert found[0]["isActiveGlobally"] is True


def test_scan_uses_skill_frontmatter_for_picker_content(tmp_path: Path) -> None:
    mount = tmp_path / "skills"
    skill_dir = mount / "presentation-sync"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text(
        """---
name: presentation-sync
description: Keep Yunbao presentation aligned with the official reference.
---

# Internal implementation notes

This heading and paragraph are instructions, not picker metadata.
""",
        encoding="utf-8",
    )

    found = scan_mounted_directories([str(mount)])

    assert found[0]["label"] == "presentation-sync"
    assert found[0]["desc"] == (
        "Keep Yunbao presentation aligned with the official reference."
    )
    assert found[0]["desc"] != "---"


def test_scan_supports_folded_frontmatter_description(tmp_path: Path) -> None:
    mount = tmp_path / "skills"
    skill_dir = mount / "notes"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text(
        """---
name: notes
description: >-
  Search Yunbao notes and attach an immutable snapshot
  without creating another message owner.
---

# Notes
""",
        encoding="utf-8",
    )

    found = scan_mounted_directories([str(mount)])

    assert found[0]["label"] == "notes"
    assert found[0]["desc"] == (
        "Search Yunbao notes and attach an immutable snapshot "
        "without creating another message owner."
    )


def test_api_mount_scan_and_toggle(skills_data_dir: Path, tmp_path: Path) -> None:
    mount = tmp_path / "my-skills"
    _write_skill(mount, "lint", "Lint Rules", "Enforce eslint on save.")

    mount_resp = client.post(
        "/api/skills/mount",
        json={"path": str(mount)},
    )
    assert mount_resp.status_code == 200
    body = mount_resp.json()
    assert str(mount.resolve()) in body["mounted_directories"]
    key = next(s["key"] for s in body["skills"] if s["source"] == str(mount.resolve()))
    assert key.endswith("/lint")

    toggle_resp = client.post(
        "/api/skills/toggle",
        json={"key": key, "is_active": True},
    )
    assert toggle_resp.status_code == 200
    active = [s for s in toggle_resp.json()["skills"] if s["key"] == key]
    assert active and active[0]["isActiveGlobally"] is True

    stored = load_registry()
    assert skills_dir() == skills_data_dir
    assert stored["skills"][0]["isActiveGlobally"] is True


def test_api_unmount_removes_skills_from_source(skills_data_dir: Path, tmp_path: Path) -> None:
    mount = tmp_path / "pack"
    _write_skill(mount, "a", "A", "Alpha skill.")
    client.post("/api/skills/mount", json={"path": str(mount)})
    unmount_resp = client.post(
        "/api/skills/unmount",
        json={"path": str(mount)},
    )
    assert unmount_resp.status_code == 200
    body = unmount_resp.json()
    assert str(mount.resolve()) not in body["mounted_directories"]
    assert not any(s.get("source") == str(mount.resolve()) for s in body["skills"])

    save_registry(mounted_directories=[], skills=[])
    assert [s["key"] for s in load_registry()["skills"]] == ["yunbao-builtin/ctyun-research"]


def test_ensure_default_skill_mounts_cursor_and_workspace(
    skills_data_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.skills_storage import ensure_default_skill_mounts, load_registry

    cursor_skills = tmp_path / "skills-cursor"
    _write_skill(cursor_skills, "automate", "Automate", "Run automations.")
    ws = tmp_path / "hyperframes"
    _write_skill(ws / "skills", "hyperframes", "Hyperframes", "Project skill.")

    monkeypatch.setattr(
        "src.skills_storage.discover_default_skill_directories",
        lambda **_: [str(cursor_skills.resolve()), str((ws / "skills").resolve())],
    )

    added = ensure_default_skill_mounts(workspace_path=str(ws))
    assert len(added) == 2
    stored = load_registry()
    assert str(cursor_skills.resolve()) in stored["mounted_directories"]
    assert str((ws / "skills").resolve()) in stored["mounted_directories"]

    # Idempotent on second call
    assert ensure_default_skill_mounts(workspace_path=str(ws)) == []


def test_api_get_auto_mounts_defaults(skills_data_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    mount = tmp_path / "skills-cursor"
    _write_skill(mount, "canvas", "Canvas", "Canvas layouts.")
    monkeypatch.setattr(
        "src.skills_storage.discover_default_skill_directories",
        lambda **_: [str(mount.resolve())],
    )

    body = client.get("/api/skills").json()
    assert str(mount.resolve()) in body["mounted_directories"]
    assert any(s["key"].endswith("/canvas") and s["source"] == str(mount.resolve()) for s in body["skills"])


def test_same_named_mounts_keep_distinct_sources_and_fail_ambiguous_short_reads(skills_data_dir, tmp_path):
    from src.agent_skills import load_skill_body, resolve_effective_skill_keys

    first, second = tmp_path / "a" / "skills", tmp_path / "b" / "skills"
    _write_skill(first, "review", "Review A", "Body from A")
    _write_skill(second, "review", "Review B", "Body from B")
    found = scan_mounted_directories([str(first), str(second)])
    assert len(found) == 2
    assert len({item["key"] for item in found}) == 2
    save_registry(mounted_directories=[str(first), str(second)],
                  skills=[{**item, "isActiveGlobally": True} for item in found])
    assert set(resolve_effective_skill_keys(workspace_path="/unrelated")) == {s["key"] for s in found}
    assert set(resolve_effective_skill_keys(
        {"skills": [s["key"] for s in found]}, workspace_path="/unrelated",
    )) == {s["key"] for s in found}
    # A project override still has priority over a custom mount.
    assert resolve_effective_skill_keys(workspace_path=str(first.parent)) == [found[0]["key"]]
    assert resolve_effective_skill_keys(
        {"skills": [found[1]["key"]]}, workspace_path=str(first.parent),
    ) == [found[1]["key"]]
    for item in found:
        body = load_skill_body(item["key"])
        assert ("Body from A" if item["source"] == str(first.resolve()) else "Body from B") in body
    with pytest.raises(ValueError, match="ambiguous"):
        load_skill_body("review")


def test_rescan_preserves_legacy_binding_source_and_active_flag_regardless_of_mount_order(tmp_path):
    first, second = tmp_path / "a" / "skills", tmp_path / "b" / "skills"
    for root in (first, second):
        _write_skill(root, "review", root.parent.name, "Body")
    old = {"key": "skills/review", "source": str(first.resolve()), "isActiveGlobally": True}
    found = scan_mounted_directories([str(second), str(first)], existing_skills=[old])
    assert len(found) == 2
    original = next(item for item in found if item["key"] == old["key"])
    assert original["source"] == old["source"]
    assert original["isActiveGlobally"] is True
    other = next(item for item in found if item["source"] == str(second.resolve()))
    assert other["isActiveGlobally"] is False
    rescanned = scan_mounted_directories([str(first), str(second)], existing_skills=found)
    assert {s["source"]: s for s in rescanned} == {s["source"]: s for s in found}
    # Removing the old registry entry must not make its key select another root.
    without_original = scan_mounted_directories([str(second)])
    assert without_original[0]["key"] == other["key"]
    assert without_original[0]["key"] != old["key"]


def test_active_flag_without_source_proof_is_not_inherited_by_another_mount(tmp_path):
    root = tmp_path / "skills"
    _write_skill(root, "review", "Review", "Body")
    found = scan_mounted_directories([str(root)], existing_skills=[{
        "key": "skills/review", "isActiveGlobally": True,
    }])
    assert found[0]["isActiveGlobally"] is False
    assert found[0]["key"] != "skills/review"


def test_direct_skill_directory_and_mount_alias_resolve_once(skills_data_dir, tmp_path):
    from src.agent_skills import load_skill_body

    root = tmp_path / "single-skill"
    root.mkdir()
    (root / "SKILL.md").write_text("# Root skill\nRoot content", encoding="utf-8")
    alias = tmp_path / "alias"
    alias.symlink_to(root, target_is_directory=True)
    found = scan_mounted_directories([str(root), str(alias)])
    assert len(found) == 1
    save_registry(mounted_directories=[str(root)], skills=found)
    assert "Root content" in load_skill_body("single-skill")
