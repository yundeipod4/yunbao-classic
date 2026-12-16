"""Release entry must reject dirty tracked inputs before resetting outputs."""

import os
from datetime import date, timedelta
from pathlib import Path
import subprocess
import sys

import pytest


@pytest.fixture
def candidate(tmp_path):
    source = Path(__file__).resolve().parents[2]
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    for name in ("build-macos-app.sh",):
        (scripts / name).write_bytes((source / "scripts" / name).read_bytes())
    orchestrator = tmp_path / "services/orchestrator"
    (orchestrator / "src").mkdir(parents=True)
    for name in ("pyproject.toml", "uv.lock", "src/build_info.py"):
        (orchestrator / name).write_bytes((source / "services/orchestrator" / name).read_bytes())
    (orchestrator / ".venv").symlink_to(source / "services/orchestrator/.venv")
    (scripts / "verify-data-protection.sh").write_text(
        '#!/bin/sh\ntouch "$SENTINEL"\nexit 79\n'
    )
    (tmp_path / "future-build-input.txt").write_text("original")
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run(["git", "add", "."], cwd=tmp_path, check=True)
    subprocess.run([
        "git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
        "commit", "-qm", "fixture",
    ], cwd=tmp_path, check=True)
    return tmp_path


def build_candidate(root):
    return subprocess.run(
        ["bash", str(root / "scripts/build-macos-app.sh")], cwd=root,
        capture_output=True, text=True,
        env={**os.environ, "SENTINEL": str(root / "invoked")},
    )


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS release entry")
@pytest.mark.parametrize("staged", [False, True])
def test_mac_build_rejects_dirty_tracked_candidate(candidate, staged):
    tracked = candidate / "future-build-input.txt"
    tracked.write_text("modified")
    if staged:
        subprocess.run(["git", "add", "."], cwd=candidate, check=True)
    result = build_candidate(candidate)
    assert result.returncode == 1
    assert "clean committed candidate" in result.stderr
    assert not (candidate / "invoked").exists()


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS release entry")
def test_mac_build_rejects_failed_git_read(candidate):
    (candidate / ".git").rename(candidate / "not-a-repository")
    result = build_candidate(candidate)
    assert result.returncode == 1
    assert not (candidate / "invoked").exists()


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS release entry")
@pytest.mark.parametrize("path,allowed", [
    ("apps/desktop/public/font.woff2", False),
    ("apps/desktop/src/new.ts", False),
    ("workflows/new.json", False),
    ("notes/scratch.txt", True),
    ("apps/desktop-pet/Sources/draft.swift", True),
])
def test_mac_build_checks_untracked_production_inputs(candidate, path, allowed):
    extra = candidate / path
    extra.parent.mkdir(parents=True, exist_ok=True)
    extra.write_text("fixture")
    result = build_candidate(candidate)
    assert result.returncode == (79 if allowed else 1), result.stderr
    assert (candidate / "invoked").exists() == allowed


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS cleanup entry")
def test_date_based_cleanup_only_removes_empty_installer_directories(tmp_path):
    source = Path(__file__).resolve().parents[1] / "cleanup-build-artifacts.sh"
    scratch = tmp_path / "isolated-scratch"
    scratch.mkdir()
    script = tmp_path / source.name
    script.write_text(
        source.read_text()
        .replace("/private/tmp", str(scratch))
        .replace('"/tmp"', f'"{scratch}"')
        .replace('"/tmp/yunbao-embedded-pet-build."', f'"{scratch}/yunbao-embedded-pet-build."')
    )

    empty = scratch / "yunbao-workstation-install.empty"
    rollback = scratch / "yunbao-workstation-install.retained"
    failed = scratch / "yunbao-workstation-install.failed"
    unknown = scratch / "yunbao-workstation-install.unknown"
    recent = scratch / "yunbao-workstation-install.recent"
    build = scratch / "yunbao-embedded-pet-build.old"
    (rollback / "云宝工作台.app").mkdir(parents=True)
    (failed / "failed-install.app").mkdir(parents=True)
    for directory in (empty, unknown, recent, build):
        directory.mkdir()
    (unknown / "unclassified").write_text("fixture")
    (build / "output").write_text("fixture")
    older = (date.today() - timedelta(days=5)).strftime("%Y%m%d0000")
    subprocess.run(["touch", "-t", older, *map(str, (empty, rollback, failed, unknown, build))], check=True)
    cutoff = (date.today() - timedelta(days=1)).isoformat()

    audit = subprocess.run(["bash", str(script), "--before", cutoff], capture_output=True, text=True, check=True)
    assert "retain-app" in audit.stdout
    assert "review-build" in audit.stdout
    assert "1 empty installer directories, 0 removed" in audit.stdout
    assert empty.is_dir()

    apply = subprocess.run(["bash", str(script), "--apply", "--before", cutoff], capture_output=True, text=True, check=True)
    assert "1 empty installer directories, 1 removed" in apply.stdout
    assert not empty.exists()
    assert all(directory.is_dir() for directory in (rollback, failed, unknown, recent, build))
