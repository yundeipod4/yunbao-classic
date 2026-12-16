"""云宝定制（#30 记忆融合 · 阶段④ 用户画像注入）· port 自云宝 UserMemoryStore.swift。

工作台**自己的**用户画像 ``user-memory.md``（存 ``get_storage_dir()``，**独立**，不碰
``~/.ctyunpet`` 的云宝画像）：让接下来对话的 agent 更懂用户，也是欢迎语个性化的前置。

- **4 小节**（关于用户 / 最近在忙 / 待续的事 / 怎么配合 TA 最好），全文 ≤4000 字。
- **注入**：:func:`injection_text` 前置进 system prompt（``compose_agent_system_prompt``）。
- **修订式更新**：喂「当前画像 + 新材料」让 LLM 合并/纠正/删过时/压限长，**强防臆造**
  （区分「用户本人」vs「用户看的/测的/生成的东西」，拿不准不记）。节流 + 后台 + 静默。

独立-维护，port 自云宝，绝不影响主对话（全静默吞异常）。
"""

from __future__ import annotations

import json
import time
from pathlib import Path

MAX_CHARS = 4000
_UPDATE_THROTTLE_SEC = 900  # 画像至多 15 分钟更新一次，避免频繁 LLM 调用


def _memory_path() -> Path:
    from src.storage_helper import get_storage_dir

    directory = get_storage_dir()
    directory.mkdir(parents=True, exist_ok=True)
    return directory / "user-memory.md"


def _meta_path() -> Path:
    return _memory_path().with_name("user-memory.meta.json")


def is_enabled() -> bool:
    """默认开；用户显式关过（meta enabled=false）才关。"""
    try:
        meta = json.loads(_meta_path().read_text(encoding="utf-8"))
        return bool(meta.get("enabled", True))
    except Exception:
        return True


def set_enabled(on: bool) -> None:
    _write_meta({"enabled": bool(on)})


def read_user_memory() -> str:
    try:
        return _memory_path().read_text(encoding="utf-8").strip()
    except Exception:
        return ""


def write_user_memory(text: str) -> None:
    try:
        clean = (text or "").strip()[:MAX_CHARS]
        path = _memory_path()
        tmp = path.with_name("user-memory.md.tmp")
        tmp.write_text(clean, encoding="utf-8")
        tmp.replace(path)  # 原子
    except Exception:
        pass


def injection_text() -> str | None:
    """画像注入片段（空 / 关闭 → None，调用方跳过注入）。"""
    if not is_enabled():
        return None
    mem = read_user_memory()
    if not mem:
        return None
    return (
        "# 关于这位用户（你的长期记忆，帮你更懂 TA；自然运用即可，不用刻意复述）\n" + mem
    )


def _write_meta(patch: dict) -> None:
    try:
        meta: dict = {}
        try:
            meta = json.loads(_meta_path().read_text(encoding="utf-8"))
        except Exception:
            meta = {}
        meta.update(patch)
        _meta_path().write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def _should_update() -> bool:
    try:
        meta = json.loads(_meta_path().read_text(encoding="utf-8"))
        return (time.time() - float(meta.get("last_update", 0))) >= _UPDATE_THROTTLE_SEC
    except Exception:
        return True


def _build_update_prompt(current: str, recent_user_messages: list[str]) -> str:
    lines: list[str] = [
        "# 任务",
        "你在维护一份「用户记忆」——它会被分享给这位用户接下来对话的所有 AI，让它们都更懂 TA。现在根据新材料更新它。",
        "",
        "# 现有记忆",
        current.strip() or "（还是空的，这是第一次写）",
        "",
        "# 新材料（用户最近问 AI 的话题，推断 TA 在关注什么，别照搬原话）",
    ]
    for q in recent_user_messages[:20]:
        lines.append(f"- {q[:120].strip().replace(chr(10), ' ')}")
    lines += [
        "",
        "# 更新规则（严格遵守）",
        "- 输出完整的、更新后的记忆全文（不是改动说明），会直接保存覆盖。",
        "- ⚠️ 分清「用户本人」和「用户看的/测的/生成的东西」：用户上传的图片、AI 识别的图片内容、"
        "生成的图画、小说/游戏/动漫角色、样例文档、纯测试 AI 的话（如「你是谁」「你了解我吗」），都不是"
        "关于用户的事实。绝不要把图片/故事角色名当成用户名字或用户对 AI 的称呼。",
        "- 拿不准就不记：没有「用户本人明确说出口」直接依据的（只是问过/看过/让你生成过），一律不写。"
        "宁可漏记，绝不臆造身份/技术栈/职业/生活细节。已有记忆里的臆测主动删掉。",
        "- 只记具体、可行动、非显而易见的点；泛泛而谈（如「用户喜欢编程」）删掉。",
        "- 把新信息合并进已有记忆；纠正过时/矛盾的；删掉不再相关的。保留用户手写的内容。",
        "- 保持精炼：全文 ≤1500 字。用第三人称「用户/TA」写。",
        "- 固定用下面四个小节（某节暂无内容写「（暂无）」）：",
        "",
        "# 关于用户",
        "（角色、技术栈、长期在做的方向、稳定偏好）",
        "# 最近在忙",
        "（这几天的主线、关注的项目/主题）",
        "# 待续的事",
        "（没收尾的、说过想做但还没做的）",
        "# 怎么配合 TA 最好",
        "（回答方式偏好、反复采纳/拒绝的风格）",
        "",
        "直接输出更新后的记忆全文，不要任何解释或开场白。",
    ]
    return "\n".join(lines)


def update_from_messages(recent_user_messages: list[str]) -> None:
    """修订式更新画像（喂当前+新材料→LLM 合并）。节流 + 静默；后台维护不打扰用户。

    阻塞（router.complete 同步）——调用方须放 ``asyncio.to_thread``，绝不在主协程里跑。
    """
    if not is_enabled():
        return
    msgs = [m for m in (recent_user_messages or []) if m and m.strip()]
    if not msgs or not _should_update():
        return
    _write_meta({"last_update": time.time()})  # 先占时间戳，失败也不立刻重试（防死循环）
    try:
        from src.models_config import get_router

        router = get_router()
        text = router.complete(_build_update_prompt(read_user_memory(), msgs))
        if isinstance(text, str) and text.strip():
            write_user_memory(text)
    except Exception:
        pass
