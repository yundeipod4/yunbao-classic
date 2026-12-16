import json
import subprocess
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[3]


def test_tauri_bundle_and_installer_share_the_sidecar_build_manifest() -> None:
    tauri_config = (ROOT / "apps/desktop/src-tauri/tauri.conf.json").read_text(
        encoding="utf-8"
    )
    installer = (ROOT / "scripts/install-macos-app.sh").read_text(encoding="utf-8")

    assert "yunbao-build-info.json" in tauri_config
    assert "Contents/Resources/yunbao-build-info.json" in installer
    assert "EXPECTED_BUILD_ID" in installer
    assert "ACTUAL_BUILD_ID" in installer
    assert '"$ACTUAL_BUILD_ID" == "$EXPECTED_BUILD_ID"' in installer
    assert "read-yunbao-build-id.sh" in installer
    assert "plutil -extract build_id" not in installer


def test_build_id_reader_accepts_manifest_and_health_json(tmp_path: Path) -> None:
    reader = ROOT / "scripts/read-yunbao-build-id.sh"
    build_id = "ybw-815f03b62d2d-e1c8e60b6b9cef59"
    for index, payload in enumerate(
        (
            {"product": "yunbao-workstation", "build_id": build_id},
            {"status": "ok", "api_version": "2", "build_id": build_id},
        )
    ):
        source = tmp_path / f"build-{index}.json"
        source.write_text(json.dumps(payload, indent=index * 2 or None), encoding="utf-8")
        result = subprocess.check_output(
            ["bash", str(reader), str(source)],
            text=True,
        ).strip()
        assert result == build_id


def test_build_id_reader_rejects_untrusted_values(tmp_path: Path) -> None:
    reader = ROOT / "scripts/read-yunbao-build-id.sh"
    source = tmp_path / "invalid.json"
    source.write_text('{"build_id":"old-package"}', encoding="utf-8")

    with pytest.raises(subprocess.CalledProcessError):
        subprocess.run(
            ["bash", str(reader), str(source)],
            check=True,
            capture_output=True,
            text=True,
        )
