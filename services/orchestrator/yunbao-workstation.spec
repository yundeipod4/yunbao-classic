# -*- mode: python ; coding: utf-8 -*-
import importlib.util
import os
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_all

block_cipher = None

datas: list = []
binaries: list = []
hiddenimports: list = []

_spec_dir = Path(SPEC).resolve().parent
_assets = _spec_dir / "src" / "workflow_assets"
if _assets.is_dir() and any(_assets.glob("*.json")):
    datas.append((str(_assets), "src/workflow_assets"))

_expert_examples = _spec_dir / "src" / "expert_examples"
datas.append((str(_expert_examples), "src/expert_examples"))
datas.append((str(_spec_dir / "src" / "builtin_skills"), "src/builtin_skills"))

_build_info = _spec_dir / "build" / "yunbao-build-info.json"
if _build_info.is_file():
    datas.append((str(_build_info), "."))


def _sidecar_console() -> bool:
    """Windows: hide console unless debugging (OSR-17).

    macOS/Linux: use the console bootloader so Tauri-spawned sidecar does not
    register as a GUI app and show a second Dock icon.
    """
    if (
        os.environ.get("YUNBAO_SIDECAR_CONSOLE") == "1"
        or os.environ.get("CLUTCH_SIDECAR_CONSOLE") == "1"
    ):
        return True
    if os.name == "nt":
        return False
    return True

for package in (
    "uvicorn",
    "fastapi",
    "starlette",
    "pydantic",
    "anyio",
    "langgraph",
    "langchain_core",
    "httptools",
    "uvloop",
    "watchfiles",
    "websockets",
    "keyring",
    "winpty",
    "tzdata",
    "pypdf",
):
    if importlib.util.find_spec(package) is None:
        continue
    pkg_datas, pkg_binaries, pkg_hidden = collect_all(package)
    datas += pkg_datas
    binaries += pkg_binaries
    hiddenimports += pkg_hidden

a = Analysis(
    ["sidecar_entry.py"],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports + ["src.main", "src.state", "src.compiler.compiler"],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)
pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

# The macOS sidecar is a long-lived service. Its dependencies must live in the
# signed App, not a disposable onefile extraction under the system temp folder.
_onedir = sys.platform == "darwin"
_embedded = [] if _onedir else [a.binaries, a.zipfiles, a.datas]

exe = EXE(
    pyz,
    a.scripts,
    *_embedded,
    [],
    name="orchestrator",
    exclude_binaries=_onedir,
    contents_directory="_internal",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=_sidecar_console(),
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

if _onedir:
    coll = COLLECT(
        exe, a.binaries, a.zipfiles, a.datas,
        strip=False, upx=False, name="orchestrator",
    )
    # Reuse PyInstaller's macOS layout: the bootloader inside Contents/MacOS
    # loads from Frameworks; data (including dotted .dist-info directories)
    # belongs in Resources and is cross-linked by the upstream BUNDLE owner.
    app = BUNDLE(
        coll, name="orchestrator.app",
        bundle_identifier="com.ctyun.yunbao.workstation.orchestrator",
    )
