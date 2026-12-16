"""内嵌桌宠设置 domain 独立性防回归。

sidecar 与内嵌桌宠必须读写 companion 自己的 bundle domain。若再次指向
``com.ctyun.pet``，独立桌宠的设置会在工作台每次启动时覆盖刘海、形象和音效。
"""

from __future__ import annotations

from src.yunbao_data import PET_BUNDLE_ID, PET_SETTING_KEYS
from unittest.mock import patch
from subprocess import CompletedProcess
import plistlib
from pathlib import Path


def test_pet_domain_is_workstation_companion() -> None:
    assert PET_BUNDLE_ID == "com.ctyun.yunbao.companion"


def test_display_mode_key_managed() -> None:
    # 刘海/灵动岛形态键必须在工作台可管理集合内
    assert "HermesPetDisplayMode" in PET_SETTING_KEYS


def test_sound_defaults_do_not_overwrite_explicit_silence() -> None:
    from src.yunbao_data import read_pet_settings, PET_SOUND_DEFAULTS

    data = plistlib.dumps({"voiceFinishSound": "", "errorSound": "/tmp/custom.aiff"})
    with patch("src.yunbao_data.subprocess.run", return_value=CompletedProcess([], 0, data)):
        settings = read_pet_settings()
    assert settings["voiceStartSound"] is None
    assert PET_SOUND_DEFAULTS["voiceStartSound"] == "Funk"
    assert PET_SOUND_DEFAULTS["voiceFinishSound"] == "Glass"
    assert settings["voiceFinishSound"] == ""
    assert settings["errorSound"] == "/tmp/custom.aiff"


@patch("src.yunbao_data.embedded_pet_app_path", return_value=Path("fixture.app"))
def test_focus_preference_can_be_saved(_path) -> None:
    from src.yunbao_data import write_pet_settings

    with patch("src.yunbao_data.subprocess.run", return_value=CompletedProcess([], 0)) as run:
        assert write_pet_settings({"companionFocusMode": True}, restart_pet=False) == {
            "companionFocusMode": True,
        }
    assert run.call_args.args[0][-3:] == ["companionFocusMode", "-bool", "true"]
