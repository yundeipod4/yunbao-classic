from __future__ import annotations

import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "check-pet-source-boundary.py"


def _run_checker(pet_root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--root", str(pet_root)],
        check=False,
        capture_output=True,
        text=True,
    )


def test_derived_swift_build_symlink_is_not_a_product_input(tmp_path: Path) -> None:
    pet_root = tmp_path / "desktop-pet"
    target = pet_root / ".build" / "arm64-apple-macosx" / "debug"
    target.mkdir(parents=True)
    (pet_root / ".build" / "debug").symlink_to(target)

    result = _run_checker(pet_root)

    assert result.returncode == 0


def test_source_symlink_is_rejected(tmp_path: Path) -> None:
    pet_root = tmp_path / "desktop-pet"
    external = tmp_path / "external.swift"
    external.write_text("// external", encoding="utf-8")
    source_dir = pet_root / "Sources"
    source_dir.mkdir(parents=True)
    (source_dir / "Linked.swift").symlink_to(external)

    result = _run_checker(pet_root)

    assert result.returncode == 1
    assert "Sources/Linked.swift" in result.stderr


def test_resource_symlink_is_rejected_even_when_target_is_inside_repo(
    tmp_path: Path,
) -> None:
    pet_root = tmp_path / "desktop-pet"
    resource_dir = pet_root / "Resources"
    resource_dir.mkdir(parents=True)
    target = pet_root / "asset.png"
    target.write_bytes(b"asset")
    (resource_dir / "linked.png").symlink_to(target)

    result = _run_checker(pet_root)

    assert result.returncode == 1
    assert "Resources/linked.png" in result.stderr
