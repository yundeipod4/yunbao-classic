#!/usr/bin/env python3
"""Build the PyInstaller sidecar for the current Tauri host target."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path


def stage_sidecar(
    orchestrator: Path, tauri_bin: Path, triple: str, *, platform: str
) -> None:
    """Stage the binary and (on macOS) its stable bundle dependencies."""
    suffix = ".exe" if platform == "win32" else ""
    source = orchestrator / "dist" / f"orchestrator{suffix}"
    if platform == "darwin":
        contents = orchestrator / "dist/orchestrator.app/Contents"
        runtime = contents / "Frameworks"
        for relative in (
            "certifi/cacert.pem", "src/workflow_assets/workflow.schema.json",
        ):
            required = runtime / relative
            if not required.is_file():
                raise FileNotFoundError(f"Sidecar runtime resource missing: {required}")
        staged_runtime = tauri_bin / "orchestrator-runtime"
        if staged_runtime.exists():
            shutil.rmtree(staged_runtime)
        for directory in ("Frameworks", "Resources"):
            shutil.copytree(
                contents / directory, staged_runtime / directory, symlinks=True
            )
        source = contents / "MacOS/orchestrator"
    destination = tauri_bin / f"orchestrator-{triple}{suffix}"
    tauri_bin.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, destination)
    if platform != "win32":
        destination.chmod(0o755)
    print(f"sidecar -> {destination}")


def stage_pragma_runtime(root: Path, tauri_bin: Path) -> None:
    """Use the original SDK builder and the same macOS resource staging owner."""
    subprocess.run(
        ["bash", str(root / "scripts/build-pragma-sdk.sh")], cwd=root, check=True
    )
    # stage_sidecar has just replaced this generated resource tree. The runtime
    # packager requires a new target and never substitutes stale compiled input.
    target = tauri_bin / "orchestrator-runtime/Resources/pragma-runtime"
    subprocess.run(
        ["node", str(root / "scripts/build-pragma-runtime.mjs"),
         "--target", str(target)],
        cwd=root, check=True,
    )


def main() -> int:
    root = Path(__file__).resolve().parents[1]
    orchestrator = root / "services" / "orchestrator"
    assets = orchestrator / "src" / "workflow_assets"
    build_info_path = orchestrator / "build" / "yunbao-build-info.json"
    tauri_bin = root / "apps" / "desktop" / "src-tauri" / "binaries"

    shutil.rmtree(assets, ignore_errors=True)
    assets.mkdir(parents=True)
    for workflow in (root / "workflows").glob("*.json"):
        shutil.copy2(workflow, assets / workflow.name)

    sys.path.insert(0, str(orchestrator))
    from src.build_info import write_build_info

    build_info = write_build_info(
        root,
        build_info_path,
        committed_source_roots=("apps/desktop-pet",),
    )
    print(f"sidecar build id: {build_info['build_id']}")

    triple = subprocess.check_output(
        ["rustc", "--print", "host-tuple"], text=True
    ).strip()
    pyinstaller_args = [
        sys.executable,
        "-m",
        "PyInstaller",
        "yunbao-workstation.spec",
        "--noconfirm",
    ]
    if os.environ.get("YUNBAO_CLEAN_BUILD") == "1":
        pyinstaller_args.append("--clean")
        print("sidecar: clean PyInstaller build requested")
    else:
        print("sidecar: reusing validated PyInstaller analysis cache when possible")
    subprocess.run(pyinstaller_args, cwd=orchestrator, check=True)

    stage_sidecar(orchestrator, tauri_bin, triple, platform=sys.platform)
    if sys.platform == "darwin":
        stage_pragma_runtime(root, tauri_bin)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
