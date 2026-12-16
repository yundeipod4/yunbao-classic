from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

from src.build_info import (BUILD_INFO_FILENAME, compute_source_fingerprint,
                            create_build_info, load_build_info)


def test_source_fingerprint_tracks_uncommitted_frontend_content(tmp_path: Path) -> None:
    source = tmp_path / "apps" / "desktop" / "src" / "App.tsx"
    source.parent.mkdir(parents=True)
    source.write_text("export const version = 'before';\n", encoding="utf-8")

    before = compute_source_fingerprint(tmp_path)
    source.write_text("export const version = 'after';\n", encoding="utf-8")
    after = compute_source_fingerprint(tmp_path)

    assert before != after
    assert len(before) == 64
    assert len(after) == 64


def test_source_fingerprint_tracks_install_data_guard(tmp_path: Path) -> None:
    guard = tmp_path / "scripts" / "yunbao-data-continuity.py"
    guard.parent.mkdir(parents=True)
    guard.write_text("VERSION = 1\n", encoding="utf-8")

    before = compute_source_fingerprint(tmp_path)
    guard.write_text("VERSION = 2\n", encoding="utf-8")

    assert compute_source_fingerprint(tmp_path) != before


@pytest.mark.parametrize("relative_path", [
    "packages/shared-types/src/yunbaoRunSnapshot.ts",
    "apps/desktop/index.html",
    "apps/desktop/public/fonts/NotoSansSC.woff2",
    "apps/desktop-pet/Resources/pet/js/yunbao.js",
    "apps/desktop-pet/Info.plist",
    "apps/desktop-pet/AppIcon.icns",
    "apps/desktop-pet/HermesPet.entitlements",
    "apps/desktop-pet/build.sh",
    "scripts/check-embedded-pet-boundary.sh",
    "scripts/prepare-release-input.sh",
    "scripts/build-pragma-runtime.mjs",
    "scripts/build-pragma-sdk.sh",
    "scripts/materialize-pragma-sdk.mjs",
    "scripts/pragma-mission-source.mjs",
    "vendor/pragma/UPSTREAM.json",
    "vendor/pragma/pragma-sdk-source.tar.gz",
    "vendor/pragma/host/task-host.mjs",
    "vendor/pragma/patches/pragma-pi-yunbao-host.patch",
])
def test_build_identity_tracks_all_packaged_inputs(tmp_path: Path, relative_path: str) -> None:
    source = tmp_path / relative_path
    source.parent.mkdir(parents=True)
    source.write_text("before\n")
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run(["git", "add", "."], cwd=tmp_path, check=True)
    subprocess.run([
        "git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
        "commit", "-qm", "fixture",
    ], cwd=tmp_path, check=True)
    before = create_build_info(tmp_path)
    source.write_text("after\n")
    after = create_build_info(tmp_path)
    assert after["source_dirty"] is True
    assert after["source_fingerprint"] != before["source_fingerprint"]


def test_build_provenance_tracks_tauri_permission_inputs(tmp_path: Path) -> None:
    permission = (
        tmp_path
        / "apps"
        / "desktop"
        / "src-tauri"
        / "permissions"
        / "clutch-commands.toml"
    )
    permission.parent.mkdir(parents=True)
    permission.write_text(
        'commands.allow = ["clutch_open_path"]\n',
        encoding="utf-8",
    )
    subprocess.run(["git", "init"], cwd=tmp_path, check=True, capture_output=True)
    subprocess.run(["git", "add", "."], cwd=tmp_path, check=True)
    subprocess.run(
        [
            "git",
            "-c",
            "user.name=Yunbao Test",
            "-c",
            "user.email=yunbao@example.invalid",
            "commit",
            "-m",
            "fixture",
        ],
        cwd=tmp_path,
        check=True,
        capture_output=True,
    )
    before = create_build_info(tmp_path)

    permission.write_text(
        'commands.allow = ["clutch_open_path", "clutch_reveal_path"]\n',
        encoding="utf-8",
    )
    after = create_build_info(tmp_path)

    assert after["source_dirty"] is True
    assert after["source_fingerprint"] != before["source_fingerprint"]


def test_build_dirty_flag_ignores_files_outside_production_inputs(
    tmp_path: Path,
) -> None:
    source = tmp_path / "apps" / "desktop" / "src" / "App.tsx"
    source.parent.mkdir(parents=True)
    source.write_text("export const current = true;\n", encoding="utf-8")
    subprocess.run(["git", "init"], cwd=tmp_path, check=True, capture_output=True)
    subprocess.run(["git", "add", str(source)], cwd=tmp_path, check=True)
    subprocess.run(
        [
            "git",
            "-c",
            "user.name=Yunbao Test",
            "-c",
            "user.email=yunbao@example.invalid",
            "commit",
            "-m",
            "fixture",
        ],
        cwd=tmp_path,
        check=True,
        capture_output=True,
    )
    reference = tmp_path / "reference" / "dashi-taskboard" / "README.md"
    reference.parent.mkdir(parents=True)
    reference.write_text("not a build input\n", encoding="utf-8")

    assert create_build_info(tmp_path)["source_dirty"] is False

    source.write_text("export const current = false;\n", encoding="utf-8")

    assert create_build_info(tmp_path)["source_dirty"] is True


def test_committed_source_root_ignores_working_copy_but_not_other_product_changes(
    tmp_path: Path,
) -> None:
    pet_source = tmp_path / "apps" / "desktop-pet" / "Sources" / "Pet.swift"
    frontend_source = tmp_path / "apps" / "desktop" / "src" / "App.tsx"
    pet_source.parent.mkdir(parents=True)
    frontend_source.parent.mkdir(parents=True)
    pet_source.write_text("let form = 1\n", encoding="utf-8")
    frontend_source.write_text("export const current = true;\n", encoding="utf-8")
    subprocess.run(["git", "init"], cwd=tmp_path, check=True, capture_output=True)
    subprocess.run(["git", "add", "."], cwd=tmp_path, check=True)
    subprocess.run(
        [
            "git",
            "-c",
            "user.name=Yunbao Test",
            "-c",
            "user.email=yunbao@example.invalid",
            "commit",
            "-m",
            "fixture",
        ],
        cwd=tmp_path,
        check=True,
        capture_output=True,
    )
    committed_roots = ("apps/desktop-pet",)
    clean = create_build_info(
        tmp_path,
        committed_source_roots=committed_roots,
    )

    pet_source.write_text("let form = 2\n", encoding="utf-8")
    untracked_form = (
        tmp_path / "apps" / "desktop-pet" / "Resources" / "forms" / "f_03.png"
    )
    untracked_form.parent.mkdir(parents=True)
    untracked_form.write_bytes(b"user draft")
    pet_dirty = create_build_info(
        tmp_path,
        committed_source_roots=committed_roots,
    )

    assert pet_dirty["source_dirty"] is False
    assert pet_dirty["source_fingerprint"] == clean["source_fingerprint"]

    frontend_source.write_text("export const current = false;\n", encoding="utf-8")
    frontend_dirty = create_build_info(
        tmp_path,
        committed_source_roots=committed_roots,
    )

    assert frontend_dirty["source_dirty"] is True
    assert frontend_dirty["source_fingerprint"] != clean["source_fingerprint"]


def test_load_build_info_reads_the_packaged_manifest(
    tmp_path: Path,
    monkeypatch,
) -> None:
    manifest = {
        "product": "yunbao-workstation",
        "build_id": "ybw-abc123-def456",
        "source_commit": "abc123",
        "source_fingerprint": "def456",
        "source_dirty": True,
        "built_at": "2026-08-16T12:00:00Z",
    }
    manifest_path = tmp_path / BUILD_INFO_FILENAME
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    monkeypatch.setenv("YUNBAO_BUILD_INFO_PATH", str(manifest_path))

    assert load_build_info() == manifest


def test_development_health_ignores_a_stale_generated_build_manifest(
    tmp_path: Path,
    monkeypatch,
) -> None:
    source = tmp_path / "apps" / "desktop" / "src" / "App.tsx"
    source.parent.mkdir(parents=True)
    source.write_text("export const current = true;\n", encoding="utf-8")
    stale_manifest = (
        tmp_path / "services" / "orchestrator" / "build" / BUILD_INFO_FILENAME
    )
    stale_manifest.parent.mkdir(parents=True)
    stale_manifest.write_text(
        json.dumps(
            {
                "product": "yunbao-workstation",
                "build_id": "ybw-stale-stale",
                "source_commit": "stale",
                "source_fingerprint": "0" * 64,
                "source_dirty": False,
                "built_at": "2026-08-15T00:00:00Z",
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.delenv("YUNBAO_BUILD_INFO_PATH", raising=False)
    monkeypatch.setattr("src.build_info._repo_root", lambda: tmp_path)

    build_info = load_build_info()

    assert build_info["build_id"] != "ybw-stale-stale"
    assert build_info["source_fingerprint"] == compute_source_fingerprint(tmp_path)
