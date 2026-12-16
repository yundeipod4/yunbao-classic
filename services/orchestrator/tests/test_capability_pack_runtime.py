from __future__ import annotations

import json
import zipfile
from pathlib import Path

import pytest


def _build_pack(root: Path) -> None:
    skill = root / "skills" / "demo"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("# Demo\nA demo skill.", encoding="utf-8")
    (root / "hooks.json").write_text(
        json.dumps(
            {
                "PreToolUse": [
                    {"tool": "grep", "action": "deny", "reason": "pack policy"}
                ]
            }
        ),
        encoding="utf-8",
    )
    (root / "mcpServers.json").write_text(
        json.dumps(
            {
                "mcpServers": {
                    "demo": {"transport": "stdio", "command": "demo-mcp"}
                }
            }
        ),
        encoding="utf-8",
    )
    (root / "pack.json").write_text(
        json.dumps({"name": "Demo Pack"}), encoding="utf-8"
    )


def test_import_pack_registers_components_and_uninstall_is_complete(tmp_path) -> None:
    from src.capability_pack import (
        import_pack,
        installed_pack_hooks_paths,
        list_installed_packs,
        uninstall_pack,
    )
    from src.mcp_storage import load_servers
    from src.skills_storage import load_registry

    source = tmp_path / "pack-source"
    _build_pack(source)

    record = import_pack(str(source))

    assert record["name"] == "Demo Pack"
    assert record["component_counts"] == {"skills": 1, "hooks": 1, "mcp": 1}
    assert Path(record["skills_mount"]).is_dir()
    assert Path(record["hooks_path"]) in installed_pack_hooks_paths()
    assert record in list_installed_packs()
    assert record["skills_mount"] in load_registry()["mounted_directories"]
    assert {item["id"] for item in load_servers()} == set(record["mcp_server_ids"])

    uninstall_pack(record["id"])

    assert list_installed_packs() == []
    assert record["skills_mount"] not in load_registry()["mounted_directories"]
    assert load_servers() == []
    assert not Path(record["path"]).exists()


def test_import_pack_rejects_zip_path_escape(tmp_path) -> None:
    from src.capability_pack import import_pack

    archive = tmp_path / "unsafe.zip"
    with zipfile.ZipFile(archive, "w") as bundle:
        bundle.writestr("../outside.txt", "escape")
        bundle.writestr("pack.json", '{"name":"Unsafe"}')

    with pytest.raises(ValueError, match="unsafe path"):
        import_pack(str(archive))

    assert not (tmp_path / "outside.txt").exists()


def test_import_pack_rejects_empty_or_unrecognized_bundle(tmp_path) -> None:
    from src.capability_pack import import_pack

    source = tmp_path / "empty"
    source.mkdir()
    (source / "readme.txt").write_text("not a capability pack", encoding="utf-8")

    with pytest.raises(ValueError, match="no skills, hooks, or MCP servers"):
        import_pack(str(source))


def test_capability_pack_routes_require_explicit_confirmation(tmp_path) -> None:
    from fastapi.testclient import TestClient

    from src.main import app

    source = tmp_path / "route-pack"
    _build_pack(source)
    client = TestClient(app)

    refused = client.post(
        "/api/capability-packs/import",
        json={"path": str(source), "confirm": False},
    )
    assert refused.status_code == 400

    imported = client.post(
        "/api/capability-packs/import",
        json={"path": str(source), "confirm": True},
    )
    assert imported.status_code == 200
    pack_id = imported.json()["id"]
    assert client.get("/api/capability-packs").json()["packs"][0]["id"] == pack_id

    removed = client.post(
        "/api/capability-packs/uninstall",
        json={"pack_id": pack_id, "confirm": True},
    )
    assert removed.status_code == 200
