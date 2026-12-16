"""Execute the actual Swift bridge reducer without launching or sounding the pet."""
from __future__ import annotations

import subprocess
import sys
import re
import shutil
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS application bundle")
def test_embedded_companion_blocks_a_second_engine_and_missing_artwork(tmp_path: Path) -> None:
    bundle = tmp_path / "Companion.app"
    resources = bundle / "Contents/Resources"
    shutil.copytree(ROOT / "apps/desktop-pet/Resources", resources)
    check = ["bash", str(ROOT / "scripts/check-embedded-pet-boundary.sh"), "--bundle", str(bundle)]
    subprocess.run(check, check=True)
    engine = resources / "opencode"
    engine.touch()
    assert subprocess.run(check, capture_output=True).returncode != 0
    engine.unlink()
    for path in ["pet/js/pixelbao.js", "pet/assets/yunbao/yunbao-eyes.png", "pet/gallery.html"]:
        layer = resources / path
        backup = layer.with_suffix(".missing")
        layer.rename(backup)
        assert subprocess.run(check, capture_output=True).returncode != 0, path
        backup.rename(layer)


def test_desktop_and_companion_ship_the_same_form_choices() -> None:
    desktop = ROOT / "apps/desktop/src/assets/forms"
    companion = ROOT / "apps/desktop-pet/Resources/forms"
    forms = {path.name for path in companion.glob("f_*.png")}
    assert forms == {path.name for path in desktop.glob("f_*.png")}
    for form in forms:
        assert (desktop / form).read_bytes() == (companion / form).read_bytes()


def test_sound_default_projection_matches_native_owner() -> None:
    import ast

    native = (ROOT / "apps/desktop-pet/Sources/SoundManager.swift").read_text()
    block = native.split("var fallbackValue: String", 1)[1].split("var titleKey", 1)[0]
    expected = {f"{event}Sound": sound for event, sound in re.findall(
        r'case \.(\w+):\s+return "([^"]*)"', block,
    )}
    tree = ast.parse((ROOT / "services/orchestrator/src/yunbao_data.py").read_text())
    actual = next(ast.literal_eval(node.value) for node in tree.body
                  if isinstance(node, ast.Assign)
                  and any(isinstance(target, ast.Name) and target.id == "PET_SOUND_DEFAULTS"
                          for target in node.targets))
    assert len(expected) == 5
    assert actual == expected


@pytest.mark.skipif(sys.platform != "darwin", reason="native Swift companion")
def test_companion_completion_deduplication_and_outcomes(tmp_path: Path) -> None:
    executable = tmp_path / "pet-activity-test"
    subprocess.run([
        "swiftc", "-o", str(executable),
        str(ROOT / "apps/desktop-pet/Sources/WorkstationHost.swift"),
        str(ROOT / "apps/desktop-pet/Sources/WorkstationActivityProjection.swift"),
        str(ROOT / "scripts/tests/fixtures/PetActivityProjectionTests.swift"),
    ], check=True, capture_output=True, text=True)
    result = subprocess.run([str(executable)], check=True, capture_output=True, text=True)
    assert "pet activity regression passed" in result.stdout
