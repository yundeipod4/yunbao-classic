"""云宝功能数据接入（博物馆 / 内嵌桌宠设置）。

**只用工作台自己的存储**（`get_storage_dir()`），零 `~/.ctyunpet`（那是独立版云宝.app
的项目数据，见 docs/ARCHITECTURE-STORAGE.md 铁则）：
- 博物馆 = 工作台自建网页（yunbao_artifacts）+ 工作台生成图 images/
- 笔记 → 产品级全局 notes（workspace.py），云图 → memory.sqlite（memory_db.py），不在本文件

所有函数是同步文件 I/O，**调用方（main.py 端点）必须 asyncio.to_thread**。
路径访问一律经 resolve_yunbao_path 守卫（防穿越，只允许 wsartifacts/wsimages 两个前缀）。
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from src.yunbao_errors import YunbaoDataError


def resolve_yunbao_path(rel_path: str) -> Path:
    """把博物馆相对路径解析到工作台自己的数据目录，越界即抛错。
    - ``wsartifacts/`` → 工作台自建网页库（#52）
    - ``wsimages/``    → 工作台生成图
    """
    if rel_path.startswith("wsartifacts/"):
        from src.yunbao_artifacts import resolve_ws_artifact

        return resolve_ws_artifact(rel_path)
    if rel_path.startswith("wsimages/"):
        from src.storage_helper import get_storage_dir

        images_root = (get_storage_dir() / "images").resolve()
        name = rel_path.split("/", 1)[1] if "/" in rel_path else ""
        target = (images_root / name).resolve()
        if target == images_root or images_root in target.parents:
            return target
        raise YunbaoDataError("路径越界：仅允许访问工作台生成图")
    raise YunbaoDataError("路径越界：仅允许访问工作台的 wsartifacts/wsimages")


def museum_items(
    *, workspace_id: str | None = None, kind: str | None = None,
    unassociated: bool = False, query: str = "", limit: int = 3, offset: int = 0,
) -> dict[str, Any]:
    """博物馆：**只读工作台自己的数据**（工作台生成的网页 + 图片）。

    绝不读 ``~/.ctyunpet``（那是独立版云宝.app 的数据）——工作台与独立云宝数据隔离，
    内嵌桌宠不该有自己的库。artifacts = 工作台自建网页；images = 工作台自己的生成图。
    """
    from src.storage_helper import get_storage_dir
    from src.yunbao_artifacts import list_ws_artifacts

    if kind == "experience":
        if bool(workspace_id) == unassociated:
            raise YunbaoDataError("请明确选择一个来源项目，或选择项目未关联的经验")
        artifacts = list_ws_artifacts(workspace_id=workspace_id, kind=kind, unassociated=unassociated,
                                      query=query, limit=limit + 1, offset=offset)
        return {"artifacts": artifacts[:limit], "images": [],
                "next_offset": offset + limit if len(artifacts) > limit else None}
    if workspace_id or unassociated or query or offset:
        raise YunbaoDataError("请先选择项目经验，再限定来源项目和查找范围")
    artifacts: list[dict[str, Any]] = list_ws_artifacts()
    artifacts.sort(key=lambda item: item["created_at"], reverse=True)

    images: list[dict[str, Any]] = []
    images_dir = get_storage_dir() / "images"
    if images_dir.is_dir():
        for path in images_dir.iterdir():
            if path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp", ".gif"}:
                continue
            try:
                images.append(
                    {
                        "name": path.stem,
                        "path": f"wsimages/{path.name}",
                        "mtime": path.stat().st_mtime,
                    }
                )
            except OSError:
                continue
    images.sort(key=lambda item: item["mtime"], reverse=True)
    return {"artifacts": artifacts, "images": images}


# ── 内嵌桌宠设置（工作台 companion 自己的 defaults 域）──────────
# 工作台不再读写独立桌宠 com.ctyun.pet。sidecar 停止 companion 后直接写它自己的
# bundle domain；重新启动时 UserDefaults.standard 即读取同一域。
PET_BUNDLE_ID = "com.ctyun.yunbao.companion"


def embedded_pet_app_path() -> Path | None:
    """Only manage the helper inside the running app, never a separate install."""
    if not getattr(sys, "frozen", False):
        return None
    candidate = Path(sys.executable).parent.parent / "Resources/embedded-pet/云宝桌宠.app"
    if candidate.is_symlink() or not (candidate / "Contents/MacOS/CtyunPet").is_file():
        return None
    return candidate


# 工作台可管理的桌宠设置键 → 类型（defaults write 的 -float/-string/-bool）
PET_SETTING_KEYS: dict[str, str] = {
    "petWalkSizeScale": "float",        # 0.7/0.85/1.0/1.2/1.5
    "ctyunPetPosition": "string",       # top(刘海下)/bottom
    "ctyunForm": "string",              # base/f_00.../f_21
    "quietMode": "bool",
    "HermesPetDisplayMode": "string",   # auto/notch/floating/mini（灵动岛显示模式）
    "systemStatsEnabled": "bool",
    "islandHubApps": "bool",
    "userIntentEnabled": "bool",        # 意图感知（屏幕关注采集，默认关·隐私优先；喂早报+意图卡）
    "voiceStartSound": "string",        # 音效：""=静音 / 系统音名 / 绝对路径
    "voiceFinishSound": "string",
    "dragInSound": "string",
    "sendSound": "string",
    "errorSound": "string",
    "companionFocusMode": "bool",      # 被动声音、展示和摘要暂停；手动入口保留
}

# Mirrors SoundEvent.fallbackValue; parity is checked against the Swift source.
# Keep absent preferences absent: merely reading settings must not persist defaults.
PET_SOUND_DEFAULTS = {
    "voiceStartSound": "Funk",
    "voiceFinishSound": "Glass",
    "dragInSound": "Pop",
    "sendSound": "",
    "errorSound": "Basso",
}


def read_pet_settings() -> dict[str, Any]:
    """读内嵌桌宠 defaults 全量（plist），过滤出工作台管理的键。"""
    import plistlib

    try:
        out = subprocess.run(
            ["defaults", "export", PET_BUNDLE_ID, "-"],
            capture_output=True,
            timeout=10,
        )
        data = plistlib.loads(out.stdout) if out.returncode == 0 and out.stdout else {}
    except (subprocess.SubprocessError, plistlib.InvalidFileException, ValueError):
        data = {}
    return {key: data.get(key) for key in PET_SETTING_KEYS}


def write_pet_settings(settings: dict[str, Any], *, restart_pet: bool = True) -> dict[str, Any]:
    """写桌宠设置并（默认）重启内嵌桌宠生效。

    顺序铁律：先 kill 桌宠 → defaults write → 再拉起。目标进程运行中从外部写
    defaults 会被其内存缓存覆盖（cfprefsd 竞态，桌宠仓 CLAUDE.md 实锤教训）。
    """
    applied: dict[str, Any] = {}
    pet_app = embedded_pet_app_path()
    if pet_app is None:
        raise YunbaoDataError("当前应用没有可管理的内嵌桌宠。")
    settings = {key: value for key, value in settings.items() if key in PET_SETTING_KEYS and value is not None}
    if not settings:
        return applied
    pet_executable = pet_app / "Contents" / "MacOS" / "CtyunPet"
    if restart_pet:
        subprocess.run(
            ["pkill", "-f", f"^{re.escape(str(pet_executable))}$"],
            capture_output=True,
            timeout=10,
        )
        time.sleep(1.0)
    for key, value in settings.items():
        kind = PET_SETTING_KEYS[key]
        if kind == "float":
            args = ["-float", str(float(value))]
        elif kind == "bool":
            args = ["-bool", "true" if bool(value) else "false"]
        else:
            args = ["-string", str(value)]
        result = subprocess.run(
            ["defaults", "write", PET_BUNDLE_ID, key, *args],
            capture_output=True,
            timeout=10,
        )
        if result.returncode == 0:
            applied[key] = value
    if restart_pet:
        launch = ["open", "-g"]
        for key in ("YUNBAO_STORAGE_DIR", "CLUTCH_STORAGE_DIR", "CFFIXED_USER_HOME"):
            if value := os.environ.get(key):
                launch.extend(["--env", f"{key}={value}"])
        subprocess.run([*launch, str(pet_app)], capture_output=True, timeout=10, check=True)
    return applied


# 图谱专用噪声词（port 自桌宠 graphNoiseWords：太泛、连线没区分度的词）
_GRAPH_NOISE_WORDS = {
    "ai", "md", "http", "https", "www", "com", "json", "png", "jpg", "html", "css", "users", "app",
    "没有", "开始", "一直", "可能", "知道", "需要", "这种", "当中", "这样", "现在", "东西", "一种",
    "the", "and", "for", "with", "this", "that", "you", "not", "are", "have",
    "我们", "你们", "他们", "什么", "怎么", "如果", "但是", "因为", "所以", "就是", "还是", "或者",
    "一个", "可以", "已经", "自己", "进行", "使用", "问题", "时候", "然后", "这个", "那个",
}

_KEYWORD_RE = None  # 惰性编译


def _top_keywords(text: str, limit: int = 8) -> list[str]:
    """从正文提取最显著实词（port 自桌宠 topKeywords 思路，零依赖版）：
    英文按 \\w+ 分词；中文取连续汉字串（2~8 字整块，等价桌宠「短中文串整块兜底」）。
    资格：≥2 字 + 不在噪声词表；按频次 top-N。
    """
    global _KEYWORD_RE
    import re

    if _KEYWORD_RE is None:
        _KEYWORD_RE = re.compile(r"[a-zA-Z][a-zA-Z0-9_-]{1,24}|[一-鿿]+")
    freq: dict[str, int] = {}
    for match in _KEYWORD_RE.finditer(text):
        token = match.group(0).lower()
        # 中文只收 2~8 字的**完整**短块（桌宠「短中文串整块兜底」）；
        # 长句直接丢弃——没有分词器时硬切 8 字滑块全是噪声
        if "一" <= token[0] <= "鿿" and not (2 <= len(token) <= 8):
            continue
        if token in _GRAPH_NOISE_WORDS:
            continue
        freq[token] = freq.get(token, 0) + 1
    return [k for k, _ in sorted(freq.items(), key=lambda kv: -kv[1])[:limit]]


def write_ctyun_credentials(access_key: str, secret_key: str) -> bool:
    """把 AK/SK 写入 ~/.ctyun/config 的 [default] 节（cli-kyzs / ctyun-cli 共享凭据源②）。

    与桌宠同源：任何引擎的 cli-kyzs 子进程都能读到，无需穿 env 链。
    保留其它节与字段，写前备份；空值不写（避免清空已有凭据）。
    """
    import configparser

    ak = (access_key or "").strip()
    sk = (secret_key or "").strip()
    if not ak or not sk:
        return False
    cfg_dir = Path.home() / ".ctyun"
    cfg_path = cfg_dir / "config"
    parser = configparser.ConfigParser()
    if cfg_path.is_file():
        try:
            parser.read(cfg_path, encoding="utf-8")
            # 备份现有
            (cfg_dir / "config.bak.yunbao").write_text(
                cfg_path.read_text(encoding="utf-8"), encoding="utf-8"
            )
        except (OSError, configparser.Error):
            pass
    else:
        cfg_dir.mkdir(parents=True, exist_ok=True)
    if not parser.has_section("default"):
        parser.add_section("default")
    parser.set("default", "access_key", ak)
    parser.set("default", "secret_key", sk)
    # 补默认字段（首次写入时）
    if not parser.has_option("default", "endpoint"):
        parser.set("default", "endpoint", "https://api.ctyun.cn")
    try:
        with cfg_path.open("w", encoding="utf-8") as fh:
            parser.write(fh)
        cfg_path.chmod(0o600)
    except OSError:
        return False
    return True


def delete_museum_item(rel_path: str) -> bool:
    """删除一件馆藏（借鉴桌宠 ArtifactStore.delete，工作台数据）：
    - wsartifacts/x.html → 工作台自建网页（删文件 + 索引，#52）
    - wsimages/x.png     → 工作台生成图（删文件）
    """
    if rel_path.startswith("wsartifacts/"):
        from src.yunbao_artifacts import delete_ws_artifact

        return delete_ws_artifact(rel_path)
    target = resolve_yunbao_path(rel_path)
    if not target.is_file():
        return False
    try:
        target.unlink()
    except OSError:
        return False
    return True
