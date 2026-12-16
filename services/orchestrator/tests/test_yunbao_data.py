"""云宝功能数据接入 — 路径守卫（只允许工作台 wsartifacts/wsimages）。"""

from __future__ import annotations

import pytest

from src.storage_helper import get_storage_dir
from src.yunbao_data import YunbaoDataError, resolve_yunbao_path


def test_scoped_museum_has_bounded_page_and_does_not_scan_images(monkeypatch):
    from unittest.mock import Mock
    from src import yunbao_data

    reader = Mock(return_value=[{"id": "a"}, {"id": "b"}, {"id": "c"}, {"id": "d"}])
    monkeypatch.setattr("src.yunbao_artifacts.list_ws_artifacts", reader)
    monkeypatch.setattr("src.storage_helper.get_storage_dir", Mock(side_effect=AssertionError("no images")))
    assert yunbao_data.museum_items(workspace_id="project-a", kind="experience", query="纠偏", limit=3) == {
        "artifacts": [{"id": "a"}, {"id": "b"}, {"id": "c"}], "images": [], "next_offset": 3,
    }
    reader.assert_called_once_with(workspace_id="project-a", kind="experience", unassociated=False,
                                   query="纠偏", limit=4, offset=0)


def test_scoped_museum_requires_explicit_source_project():
    from src.yunbao_data import museum_items

    with pytest.raises(YunbaoDataError, match="来源项目"):
        museum_items(kind="experience", limit=3)
    with pytest.raises(YunbaoDataError, match="来源项目"):
        museum_items(kind="experience", workspace_id="a", unassociated=True)


def test_museum_route_validates_source_and_small_pages(monkeypatch):
    from fastapi.testclient import TestClient
    from src.main import app
    from src import yunbao_artifacts

    monkeypatch.setattr(yunbao_artifacts, "list_ws_artifacts", lambda **_: [])
    with TestClient(app) as client:
        assert client.get("/api/yunbao/museum").json() == {"artifacts": [], "images": []}
        for params in ({"kind": "experience"}, {"kind": "experience", "workspace_id": "a", "unassociated": "true"}):
            result = client.get("/api/yunbao/museum", params=params)
            assert result.status_code == 400 and "来源项目" in result.json()["detail"]["message"]
        for params in ({"limit": 4}, {"limit": 0}, {"offset": -1}, {"query": "x" * 201}):
            assert client.get("/api/yunbao/museum", params={"kind": "experience", "workspace_id": "a", **params}).status_code == 422
        assert client.get("/api/yunbao/museum", params={"kind": "experience", "workspace_id": "a"}).json() == {"artifacts": [], "images": [], "next_offset": None}


def test_resolve_allows_workstation_prefixes(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    assert (
        resolve_yunbao_path("wsimages/p.png")
        == (get_storage_dir() / "images" / "p.png").resolve()
    )
    # wsartifacts 走 yunbao_artifacts.resolve_ws_artifact（同目录树内）
    target = resolve_yunbao_path("wsartifacts/a.html")
    assert (get_storage_dir() / "artifacts").resolve() in target.parents


@pytest.mark.parametrize(
    "bad",
    [
        "../outside.txt",
        "notes/a.md",              # 旧 ~/.ctyunpet 子树已封（零 ~/.ctyunpet 铁则）
        "artifacts/x.html",        # 旧桌宠 artifacts 前缀已封
        "images/p.png",
        "history.sqlite",
        "conversations.json",
        "/etc/passwd",
        "wsimages/../memory.sqlite",   # 工作台前缀内穿越
        "wsartifacts/../../etc/passwd",
    ],
)
def test_resolve_rejects_escape_and_legacy_paths(bad: str) -> None:
    with pytest.raises(YunbaoDataError):
        resolve_yunbao_path(bad)


@pytest.mark.parametrize("packaged", [False, True])
def test_missing_companion_never_falls_back_to_another_installation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, packaged: bool
) -> None:
    import asyncio
    from fastapi import HTTPException
    from src import main, yunbao_data

    monkeypatch.setattr(yunbao_data.sys, "frozen", packaged, raising=False)
    monkeypatch.setattr(yunbao_data.sys, "executable", str(tmp_path / "Contents/MacOS/orchestrator"))
    monkeypatch.setattr(yunbao_data.subprocess, "run", lambda *a, **k: pytest.fail("cross-install command"))
    assert yunbao_data.embedded_pet_app_path() is None
    assert asyncio.run(main.get_pet_settings())["available"] is False
    for restart in (True, False):
        body = main.PetSettingsRequest(settings={"quietMode": True}, restart_pet=restart)
        with pytest.raises(HTTPException) as exc:
            asyncio.run(main.save_pet_settings(body))
        assert exc.value.status_code == 409


@pytest.mark.asyncio
@pytest.mark.parametrize("pids,notify,ok", [("", 0, False), ("23\n34\n", 0, False),
                                            ("23\n", 1, False), ("23\n", 0, True)])
async def test_voice_targets_only_the_running_embedded_helper(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, pids: str, notify: int, ok: bool
) -> None:
    import ctypes
    import re
    from types import SimpleNamespace
    from unittest.mock import Mock

    from src import main, yunbao_data

    monkeypatch.setattr(yunbao_data.sys, "platform", "darwin")
    post = Mock(return_value=notify)
    monkeypatch.setattr(ctypes, "CDLL", lambda _: SimpleNamespace(notify_post=post))
    monkeypatch.setattr(yunbao_data, "embedded_pet_app_path", lambda: None)
    assert not (await main.voice_trigger())["triggered"]
    post.assert_not_called()
    app = tmp_path / "Classic (QA)" / "云宝桌宠.app"
    monkeypatch.setattr(yunbao_data, "embedded_pet_app_path", lambda: app)
    probe = Mock(return_value=SimpleNamespace(stdout=pids, returncode=0 if pids else 1))
    monkeypatch.setattr(yunbao_data.subprocess, "run", probe)
    assert (await main.voice_trigger())["triggered"] is ok
    pattern = probe.call_args.args[0][-1]
    assert re.fullmatch(pattern, str(app / "Contents/MacOS/CtyunPet"))
    assert not re.fullmatch(pattern, "/Applications/Other.app/Contents/MacOS/CtyunPet")
    if pids == "23\n":
        post.assert_called_once_with(b"com.ctyun.yunbao.voice.toggle.23")
    else:
        post.assert_not_called()


def test_write_pet_settings_kill_before_write_then_relaunch(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    """铁律顺序：先 kill 桌宠 → defaults write → 再 open 拉起（避 cfprefsd 竞态）；未知键被拒。"""
    from src import yunbao_data

    calls: list[list[str]] = []

    class _Result:
        returncode = 0
        stdout = b""

    def fake_run(cmd, **_kwargs):
        calls.append(list(cmd))
        return _Result()

    monkeypatch.setattr(yunbao_data.subprocess, "run", fake_run, raising=False)
    pet_app = tmp_path / "云宝桌宠.app"
    monkeypatch.setattr(yunbao_data, "embedded_pet_app_path", lambda: pet_app)
    monkeypatch.setattr("time.sleep", lambda _s: None)
    monkeypatch.setenv("CFFIXED_USER_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("YUNBAO_STORAGE_DIR", str(tmp_path / "data"))

    applied = yunbao_data.write_pet_settings(
        {"petWalkSizeScale": 1.2, "sendSound": "Glass", "quietMode": True, "evilKey": "x"},
        restart_pet=True,
    )

    assert applied == {"petWalkSizeScale": 1.2, "sendSound": "Glass", "quietMode": True}
    assert calls[0][0] == "pkill"                      # ① 先杀
    import re
    assert re.fullmatch(calls[0][-1], str(pet_app / "Contents/MacOS/CtyunPet"))
    assert not re.fullmatch(calls[0][-1], str(pet_app / "Contents/MacOS/CtyunPet").replace(".app", "Xapp"))
    writes = [c for c in calls if c[0] == "defaults"]  # ② 再写
    assert {c[3] for c in writes} == {"petWalkSizeScale", "sendSound", "quietMode"}
    float_write = next(c for c in writes if c[3] == "petWalkSizeScale")
    assert "-float" in float_write
    assert calls[-1][0] == "open"                      # ③ 最后拉起
    assert calls[-1][-1] == str(pet_app)
    assert f"YUNBAO_STORAGE_DIR={tmp_path / 'data'}" in calls[-1]
    assert f"CFFIXED_USER_HOME={tmp_path / 'home'}" in calls[-1]


def test_embedded_pet_path_follows_running_bundle(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    from src import yunbao_data

    executable = tmp_path / "云宝工作台.app" / "Contents" / "MacOS" / "orchestrator"
    pet_app = (
        executable.parent.parent
        / "Resources"
        / "embedded-pet"
        / "云宝桌宠.app"
    )
    (pet_app / "Contents/MacOS").mkdir(parents=True)
    (pet_app / "Contents/MacOS/CtyunPet").touch()
    monkeypatch.setattr(yunbao_data.sys, "frozen", True, raising=False)
    monkeypatch.setattr(yunbao_data.sys, "executable", str(executable))

    assert yunbao_data.embedded_pet_app_path() == pet_app
    assert yunbao_data.PET_BUNDLE_ID == "com.ctyun.yunbao.companion"


def test_write_ctyun_credentials_preserves_other_sections(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    """写 AK/SK 到 [default]，保留其它节；空值不写。"""
    import configparser

    from src import yunbao_data

    home = tmp_path
    monkeypatch.setattr(yunbao_data.Path, "home", staticmethod(lambda: home))
    cfg = home / ".ctyun" / "config"
    cfg.parent.mkdir(parents=True)
    cfg.write_text("[default]\nregion = 200000002368\n[logging]\nlevel = INFO\n", encoding="utf-8")

    assert yunbao_data.write_ctyun_credentials("AK123", "SK456") is True
    parser = configparser.ConfigParser()
    parser.read(cfg, encoding="utf-8")
    assert parser.get("default", "access_key") == "AK123"
    assert parser.get("default", "secret_key") == "SK456"
    assert parser.get("default", "region") == "200000002368"  # 原字段保留
    assert parser.has_section("logging")  # 其它节保留

    # 空值不写
    assert yunbao_data.write_ctyun_credentials("", "SK") is False


def test_read_pet_settings_returns_managed_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    from src import yunbao_data

    class _Result:
        returncode = 0
        stdout = (
            b'<?xml version="1.0" encoding="UTF-8"?>\n'
            b'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
            b'"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
            b'<plist version="1.0"><dict>'
            b"<key>petWalkSizeScale</key><real>0.85</real>"
            b"<key>unrelated</key><string>x</string>"
            b"</dict></plist>"
        )

    monkeypatch.setattr(
        yunbao_data.subprocess, "run", lambda *_a, **_k: _Result(), raising=False
    )
    settings = yunbao_data.read_pet_settings()
    assert settings["petWalkSizeScale"] == 0.85
    assert "unrelated" not in settings
    assert set(settings) == set(yunbao_data.PET_SETTING_KEYS)


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["open_experts", "open_notes", "open_museum"])
async def test_pet_menu_navigation_preserves_pending_attachments(tmp_path, monkeypatch, action):
    import json
    from src.main import companion_inbox

    monkeypatch.setattr("src.storage_helper.get_storage_dir", lambda: tmp_path)
    directory = tmp_path / "companion"
    directory.mkdir()
    attachment = {"files": ["notes.txt"], "text": "补充说明", "action": ""}
    (directory / "workstation-inbox.json").write_text(json.dumps(attachment))
    (directory / "workstation-navigation.txt").write_text(action)

    assert await companion_inbox() == {"files": [], "text": "", "action": action}
    assert await companion_inbox() == attachment
    assert await companion_inbox() == {"files": [], "text": "", "action": ""}


@pytest.mark.asyncio
async def test_companion_keeps_consecutive_gestures_and_legacy_inbox(tmp_path, monkeypatch):
    import json
    from src.main import companion_inbox

    monkeypatch.setattr("src.storage_helper.get_storage_dir", lambda: tmp_path)
    directory = tmp_path / "companion"
    directory.mkdir()
    (directory / "workstation-inbox.json").write_text(json.dumps({"text": "先前"}))
    for index in ("02", "01"):
        (directory / f"workstation-inbox-{index}.json").write_text(json.dumps({
            "files": [f"/{index}/sample.log"], "action": "attach", "directories": [],
        }))
    (directory / "workstation-inbox-03.json").write_text(json.dumps({
        "text": "补充", "action": "voice",
    }))
    (directory / "workstation-inbox-04.json").write_text("null")
    (directory / "workstation-inbox-05.json").write_text(json.dumps({"text": "再补充"}))
    assert (await companion_inbox())["text"] == "先前"
    for index in ("01", "02"):
        gesture = await companion_inbox()
        assert gesture["files"] == [f"/{index}/sample.log"]
        assert gesture["directories"] == [] and gesture["more"]
    assert (await companion_inbox())["text"] == "补充"
    assert (await companion_inbox())["text"] == "再补充"
    assert await companion_inbox() == {"files": [], "text": "", "action": ""}
    assert (directory / "workstation-inbox-04.json").exists()
