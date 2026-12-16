"""Build provenance shared by development, packaging, and runtime health checks."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

BUILD_INFO_FILENAME = "yunbao-build-info.json"

_SOURCE_INPUTS = (
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "apps/desktop/package.json",
    "apps/desktop/index.html",
    "apps/desktop/public",
    "apps/desktop/tsconfig.json",
    "apps/desktop/vite.config.ts",
    "apps/desktop/src",
    "apps/desktop/src-tauri/Cargo.lock",
    "apps/desktop/src-tauri/Cargo.toml",
    "apps/desktop/src-tauri/build.rs",
    "apps/desktop/src-tauri/capabilities",
    "apps/desktop/src-tauri/icons",
    "apps/desktop/src-tauri/permissions",
    "apps/desktop/src-tauri/src",
    "apps/desktop/src-tauri/tauri.conf.json",
    "apps/desktop-pet/Package.swift",
    "apps/desktop-pet/Package.resolved",
    "apps/desktop-pet/Sources",
    "apps/desktop-pet/Resources",
    "apps/desktop-pet/Info.plist",
    "apps/desktop-pet/AppIcon.icns",
    "apps/desktop-pet/HermesPet.entitlements",
    "apps/desktop-pet/build.sh",
    "packages/shared-types",
    "services/orchestrator/pyproject.toml",
    "services/orchestrator/sidecar_entry.py",
    "services/orchestrator/src",
    "services/orchestrator/uv.lock",
    "services/orchestrator/yunbao-workstation.spec",
    "scripts/build-embedded-pet.sh",
    "scripts/check-embedded-pet-boundary.sh",
    "scripts/build-macos-app.sh",
    "scripts/build-sidecar.py",
    "scripts/build-sidecar.sh",
    "scripts/build-pragma-sdk.sh",
    "scripts/build-pragma-runtime.mjs",
    "scripts/materialize-pragma-sdk.mjs",
    "scripts/pragma-mission-source.mjs",
    "scripts/install-macos-app.sh",
    "scripts/prepare-release-input.sh",
    "scripts/read-yunbao-build-id.sh",
    "scripts/yunbao-data-continuity.py",
    "vendor/pragma/UPSTREAM.json",
    "vendor/pragma/pragma-sdk-source.tar.gz",
    "vendor/pragma/host",
    "vendor/pragma/patches",
    "vendor/pragma/LICENSE",
    "vendor/pragma/NOTICE",
    "vendor/pragma/TRADEMARKS.md",
    "workflows",
)

_EXCLUDED_PARTS = {
    ".git",
    ".pytest_cache",
    ".ruff_cache",
    ".venv",
    "__pycache__",
    "binaries",
    "build",
    "dist",
    "embedded-pet",
    "node_modules",
    "target",
    "workflow_assets",
}


def _source_files(repo_root: Path) -> list[Path]:
    files: set[Path] = set()
    for relative_input in _SOURCE_INPUTS:
        source = repo_root / relative_input
        if source.is_file():
            files.add(source)
            continue
        if not source.is_dir():
            continue
        for candidate in source.rglob("*"):
            if not candidate.is_file():
                continue
            relative = candidate.relative_to(repo_root)
            if any(part in _EXCLUDED_PARTS for part in relative.parts):
                continue
            if candidate.name == ".DS_Store":
                continue
            files.add(candidate)
    return sorted(files, key=lambda item: item.relative_to(repo_root).as_posix())


def _is_within_source_root(path: str, source_root: str) -> bool:
    normalized_root = source_root.rstrip("/")
    return path == normalized_root or path.startswith(f"{normalized_root}/")


def compute_source_fingerprint(
    repo_root: Path,
    *,
    committed_source_roots: tuple[str, ...] = (),
) -> str:
    """Hash the exact production inputs selected by the build."""

    root = repo_root.resolve()
    digest = hashlib.sha256()
    for committed_root in sorted(committed_source_roots):
        tree_id = _git_output(root, "rev-parse", f"HEAD:{committed_root}")
        if not tree_id:
            raise ValueError(
                f"committed build source is missing from HEAD: {committed_root}"
            )
        digest.update(b"committed-tree\0")
        digest.update(committed_root.encode("utf-8"))
        digest.update(b"\0")
        digest.update(tree_id.encode("ascii"))
        digest.update(b"\0")
    for source in _source_files(root):
        relative_text = source.relative_to(root).as_posix()
        if any(
            _is_within_source_root(relative_text, committed_root)
            for committed_root in committed_source_roots
        ):
            continue
        digest.update(relative_text.encode("utf-8"))
        digest.update(b"\0")
        digest.update(source.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


def _git_output(repo_root: Path, *args: str) -> str:
    try:
        return subprocess.check_output(
            ["git", *args],
            cwd=repo_root,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
    except (OSError, subprocess.CalledProcessError):
        return ""


def _production_sources_dirty(
    repo_root: Path,
    *,
    committed_source_roots: tuple[str, ...] = (),
) -> bool:
    """Report changes that can alter the packaged product, not repo-local aids."""

    working_inputs = tuple(
        source_input
        for source_input in _SOURCE_INPUTS
        if not any(
            _is_within_source_root(source_input, committed_root)
            for committed_root in committed_source_roots
        )
    )
    return bool(
        subprocess.check_output(
            ["git", "status",
            "--porcelain",
            "--untracked-files=all",
            "--",
            *working_inputs],
            cwd=repo_root, text=True,
        )
    )


def create_build_info(
    repo_root: Path,
    *,
    committed_source_roots: tuple[str, ...] = (),
) -> dict[str, Any]:
    root = repo_root.resolve()
    source_commit = _git_output(root, "rev-parse", "HEAD") or "unversioned"
    source_dirty = source_commit == "unversioned" or _production_sources_dirty(
        root,
        committed_source_roots=committed_source_roots,
    )
    source_fingerprint = compute_source_fingerprint(
        root,
        committed_source_roots=committed_source_roots,
    )
    build_id = f"ybw-{source_commit[:12]}-{source_fingerprint[:16]}"
    return {
        "product": "yunbao-workstation",
        "build_id": build_id,
        "source_commit": source_commit,
        "source_fingerprint": source_fingerprint,
        "source_dirty": source_dirty,
        "built_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
    }


def write_build_info(
    repo_root: Path,
    destination: Path,
    *,
    committed_source_roots: tuple[str, ...] = (),
) -> dict[str, Any]:
    build_info = create_build_info(
        repo_root,
        committed_source_roots=committed_source_roots,
    )
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(
        json.dumps(build_info, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return build_info


def _read_build_info(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    required = {
        "product",
        "build_id",
        "source_commit",
        "source_fingerprint",
        "source_dirty",
        "built_at",
    }
    missing = required.difference(data)
    if missing:
        raise ValueError(f"build manifest missing keys: {sorted(missing)}")
    return data


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[3]


def load_build_info() -> dict[str, Any]:
    explicit_path = os.environ.get("YUNBAO_BUILD_INFO_PATH")
    if explicit_path:
        return _read_build_info(Path(explicit_path))

    frozen_root = getattr(sys, "_MEIPASS", "")
    if frozen_root:
        packaged_manifest = Path(frozen_root) / BUILD_INFO_FILENAME
        if packaged_manifest.is_file():
            return _read_build_info(packaged_manifest)

    repo_root = _repo_root()
    return create_build_info(repo_root)


if __name__ == "__main__" and sys.argv[1:] == ["--check-clean"]:
    if _production_sources_dirty(
        _repo_root(), committed_source_roots=("apps/desktop-pet",),
    ):
        sys.exit("macOS product build: requires clean committed production inputs")
else:
    BUILD_INFO = load_build_info()
