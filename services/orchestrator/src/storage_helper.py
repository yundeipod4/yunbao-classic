import os
import sys
from pathlib import Path

_migration_checked = False


def get_storage_dir() -> Path:
    """Returns the base storage directory for 云宝工作台, isolating DEV vs PROD.

    - DEV/TEST (uvicorn / ``pnpm tauri dev``): ``yunbao-workstation-dev``
    - PROD (PyInstaller sidecar in app bundle): ``yunbao-workstation``
    - Override: ``YUNBAO_STORAGE_DIR`` (absolute path)

    ``CLUTCH_STORAGE_DIR`` 仅作为旧开发脚本的兼容别名。工作台绝不默认读取
    ``clutch``/``clutch_dev``；只有用户显式设置
    ``YUNBAO_IMPORT_LEGACY_CLUTCH=1`` 时才执行一次复制迁移，防止全新构建重新带入
    旧会话、模型选择或运行状态。
    """
    override = os.environ.get("YUNBAO_STORAGE_DIR") or os.environ.get(
        "CLUTCH_STORAGE_DIR"
    )
    if override:
        return Path(override).expanduser().resolve()

    frozen = bool(getattr(sys, "frozen", False))
    sub_dir = "yunbao-workstation" if frozen else "yunbao-workstation-dev"

    if sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    elif sys.platform == "win32":
        base = Path(os.environ.get("APPDATA", Path.home()))
    else:
        base = Path.home() / ".local" / "share"

    target = base / sub_dir
    if os.environ.get("YUNBAO_IMPORT_LEGACY_CLUTCH", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }:
        _migrate_legacy_clutch_data(base, target, frozen=frozen)
    return target


def _migrate_legacy_clutch_data(base: Path, target: Path, *, frozen: bool) -> None:
    """一次性把旧共享目录（clutch/clutch_dev，与原版 Clutch.app 同目录）拷到新目录。

    copy 而非 move：原版 Clutch 仍依赖旧目录。目标已存在或拷贝完成后不再检查。
    """
    global _migration_checked
    if _migration_checked:
        return
    if target.exists():
        _migration_checked = True
        return
    legacy = base / ("clutch" if frozen else "clutch_dev")
    try:
        if legacy.is_dir():
            import shutil

            shutil.copytree(legacy, target)
        _migration_checked = True
    except OSError:
        # 拷贝失败不阻塞启动；下次调用重试
        pass
