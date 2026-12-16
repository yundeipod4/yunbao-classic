"""Long-lived macOS sidecars must not depend on disposable _MEI resources."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[3]


@pytest.mark.parametrize("platform", ["darwin", "linux", "win32"])
def test_spec_keeps_macos_runtime_outside_onefile_extraction(monkeypatch, platform):
    import PyInstaller.utils.hooks  # Load before replacing platform for the spec.

    spec = ROOT / "services/orchestrator/yunbao-workstation.spec"
    calls = {}
    analysis = SimpleNamespace(
        pure=[], zipped_data=[], scripts=["entry"], binaries=["binary"],
        zipfiles=[], datas=["data"],
    )

    def capture(name):
        def invoke(*args, **kwargs):
            calls[name] = (args, kwargs)
            return SimpleNamespace(**kwargs)
        return invoke

    monkeypatch.setattr(sys, "platform", platform)
    monkeypatch.setattr(importlib.util, "find_spec", lambda name: None)
    exec(compile(spec.read_text(), str(spec), "exec"), {
        "SPEC": str(spec), "Analysis": lambda *a, **kw: analysis,
        "PYZ": lambda *a, **kw: "pyz", "EXE": capture("exe"),
        "COLLECT": capture("collect"), "BUNDLE": capture("bundle"),
    })
    if platform == "darwin":
        assert calls["exe"][1]["exclude_binaries"] is True
        assert calls["exe"][1]["contents_directory"] == "_internal"
        assert analysis.binaries in calls["collect"][0]
        assert analysis.datas in calls["collect"][0]
        assert calls["bundle"][1]["name"] == "orchestrator.app"
    else:
        assert not calls["exe"][1].get("exclude_binaries", False)
        assert "collect" not in calls
        assert "bundle" not in calls


def test_macos_stage_matches_tauri_bundle_runtime_location(tmp_path):
    spec = importlib.util.spec_from_file_location(
        "build_sidecar", ROOT / "scripts/build-sidecar.py"
    )
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    orchestrator = tmp_path / "orchestrator"
    contents = orchestrator / "dist/orchestrator.app/Contents"
    runtime = contents / "Resources"
    frameworks = contents / "Frameworks"
    frameworks.mkdir(parents=True)
    for relative in ("certifi/cacert.pem", "src/workflow_assets/workflow.schema.json"):
        target = runtime / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(relative)
    (contents / "MacOS").mkdir()
    (contents / "MacOS/orchestrator").write_bytes(b"sidecar")
    (frameworks / "certifi").symlink_to("../Resources/certifi")
    (frameworks / "src").symlink_to("../Resources/src")
    # Metadata containing dots must be sealed data, not a nested code bundle.
    metadata = runtime / "starlette-1.3.1.dist-info"
    metadata.mkdir()
    (metadata / "METADATA").write_text("Name: starlette")
    (frameworks / metadata.name).symlink_to(f"../Resources/{metadata.name}")
    bins = tmp_path / "binaries"
    builder.stage_sidecar(
        orchestrator, bins, "aarch64-apple-darwin", platform="darwin"
    )
    config = json.loads(
        (ROOT / "apps/desktop/src-tauri/tauri.conf.json").read_text()
    )
    files = config["bundle"]["macOS"]["files"]
    assert files["Frameworks"] == "binaries/orchestrator-runtime/Frameworks"
    assert files["Resources"] == "binaries/orchestrator-runtime/Resources"
    assert "MacOS/_internal" not in files
    assert (bins / "orchestrator-aarch64-apple-darwin").read_bytes() == b"sidecar"
    staged = bins / "orchestrator-runtime"
    assert (staged / "Frameworks/certifi").is_symlink()
    assert (staged / "Frameworks/certifi/cacert.pem").read_text() == "certifi/cacert.pem"
    assert (staged / "Frameworks/src/workflow_assets/workflow.schema.json").is_file()
    assert (staged / "Frameworks/starlette-1.3.1.dist-info").is_symlink()
    assert (staged / "Resources/starlette-1.3.1.dist-info/METADATA").is_file()


def test_stage_rejects_incomplete_runtime(tmp_path):
    spec = importlib.util.spec_from_file_location(
        "build_sidecar", ROOT / "scripts/build-sidecar.py"
    )
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    binary = tmp_path / "dist/orchestrator/orchestrator"
    binary.parent.mkdir(parents=True)
    binary.write_bytes(b"sidecar")
    with pytest.raises(FileNotFoundError, match="cacert.pem"):
        builder.stage_sidecar(
            tmp_path, tmp_path / "binaries", "test", platform="darwin"
        )


def test_expert_runtime_builds_current_sdk_into_existing_tauri_resources(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location(
        "build_sidecar", ROOT / "scripts/build-sidecar.py"
    )
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    bins = tmp_path / "binaries"
    resources = bins / "orchestrator-runtime/Resources"
    resources.mkdir(parents=True)
    calls = []

    def run(command, **kwargs):
        calls.append((command, kwargs))

    monkeypatch.setattr(builder.subprocess, "run", run)
    builder.stage_pragma_runtime(ROOT, bins)
    assert calls == [
        (["bash", str(ROOT / "scripts/build-pragma-sdk.sh")], {"cwd": ROOT, "check": True}),
        (["node", str(ROOT / "scripts/build-pragma-runtime.mjs"),
          "--target", str(resources / "pragma-runtime")], {"cwd": ROOT, "check": True}),
    ]
    # Same canonical build hook and Tauri resource owner, not a separate App.
    build_source = (ROOT / "scripts/build-sidecar.py").read_text()
    assert build_source.index("stage_sidecar(orchestrator,") < build_source.index(
        "stage_pragma_runtime(root, tauri_bin)"
    )
    shell_source = (ROOT / "apps/desktop/src-tauri/src/lib.rs").read_text()
    release = shell_source.split("fn spawn_sidecar(", 1)[1].split(
        "fn orchestrator_dir(", 1
    )[0]
    assert '.resource_dir()' in release
    assert '.join("pragma-runtime")' in release
    assert '.env("YUNBAO_PRAGMA_BUNDLE", pragma_bundle)' in release


def test_expert_runtime_compile_failure_does_not_package_stale_dist(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location(
        "build_sidecar", ROOT / "scripts/build-sidecar.py"
    )
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    calls = []

    def run(command, **kwargs):
        calls.append(command)
        raise subprocess.CalledProcessError(1, command)

    monkeypatch.setattr(builder.subprocess, "run", run)
    with pytest.raises(subprocess.CalledProcessError):
        builder.stage_pragma_runtime(ROOT, tmp_path / "binaries")
    assert len(calls) == 1
    assert calls[0] == ["bash", str(ROOT / "scripts/build-pragma-sdk.sh")]
