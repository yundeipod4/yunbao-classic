"""DEV vs PROD storage directory isolation（云宝工作台独立目录，与原版 Clutch 分离）."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from src import storage_helper


@pytest.fixture(autouse=True)
def _no_migration_side_effect(monkeypatch: pytest.MonkeyPatch) -> None:
    """测试只验证路径命名，不触发真实的 legacy 数据拷贝。"""
    monkeypatch.setattr(storage_helper, "_migration_checked", True)


def test_dev_uses_yunbao_dev_subdir(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("YUNBAO_STORAGE_DIR", raising=False)
    monkeypatch.delenv("CLUTCH_STORAGE_DIR", raising=False)
    monkeypatch.delattr(sys, "frozen", raising=False)
    path = storage_helper.get_storage_dir()
    assert path.name == "yunbao-workstation-dev"


def test_prod_uses_yunbao_subdir(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("YUNBAO_STORAGE_DIR", raising=False)
    monkeypatch.delenv("CLUTCH_STORAGE_DIR", raising=False)
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    path = storage_helper.get_storage_dir()
    assert path.name == "yunbao-workstation"


def test_storage_dir_override(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("YUNBAO_STORAGE_DIR", str(tmp_path / "custom-store"))
    path = storage_helper.get_storage_dir()
    assert path == (tmp_path / "custom-store").resolve()


def test_legacy_override_remains_compatible(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("YUNBAO_STORAGE_DIR", raising=False)
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path / "legacy-override"))
    path = storage_helper.get_storage_dir()
    assert path == (tmp_path / "legacy-override").resolve()


def test_default_start_does_not_import_clutch_data(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(storage_helper, "_migration_checked", False)
    monkeypatch.delenv("YUNBAO_IMPORT_LEGACY_CLUTCH", raising=False)
    monkeypatch.delenv("YUNBAO_STORAGE_DIR", raising=False)
    monkeypatch.delenv("CLUTCH_STORAGE_DIR", raising=False)
    monkeypatch.setattr(storage_helper.Path, "home", staticmethod(lambda: tmp_path))
    monkeypatch.setattr(storage_helper.sys, "platform", "darwin")
    monkeypatch.setattr(storage_helper.sys, "frozen", True, raising=False)
    legacy = tmp_path / "Library" / "Application Support" / "clutch"
    legacy.mkdir(parents=True)
    (legacy / "sessions.json").write_text("legacy", encoding="utf-8")

    target = storage_helper.get_storage_dir()

    assert target.name == "yunbao-workstation"
    assert not target.exists()


def test_migration_copies_legacy_once(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """legacy 目录存在且 target 不存在时拷贝（copy 不 move，legacy 保留）。"""
    monkeypatch.setattr(storage_helper, "_migration_checked", False)
    legacy = tmp_path / "clutch"
    legacy.mkdir()
    (legacy / "models.json").write_text("{}", encoding="utf-8")
    target = tmp_path / "yunbao-workstation"

    storage_helper._migrate_legacy_clutch_data(tmp_path, target, frozen=True)

    assert (target / "models.json").is_file()
    assert (legacy / "models.json").is_file()  # 原目录未被移动
