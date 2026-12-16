"""云宝定制（#56 批次B'）：笔记单篇发送到用户 Obsidian 知识库。

必须走 Obsidian.app 内置 CLI（obsidian create）——绕过官方接口直写 vault
文件系统不会进 Obsidian 索引，用户在界面/搜索里看不到。
subprocess 列表传参不经 shell，content 含反引号/$ 不会被二次解析。
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

# Obsidian 1.12.7+ 自带 CLI；装机版 sidecar 的 PATH 精简，不能只靠 which
_OBSIDIAN_APP_CLI = "/Applications/Obsidian.app/Contents/MacOS/obsidian"
# 发送落点：用户知识库收集箱（vault 相对路径），用默认 vault
OBSIDIAN_INBOX = "raw/Inbox"


class ObsidianError(RuntimeError):
    pass


def _find_obsidian_cli() -> str | None:
    if Path(_OBSIDIAN_APP_CLI).is_file():
        return _OBSIDIAN_APP_CLI
    return shutil.which("obsidian")


def obsidian_available() -> bool:
    return _find_obsidian_cli() is not None


_NOISE_PREFIXES = ("Loading updated app package", "Your Obsidian installer is out of date")


def _run_cli(args: list[str], *, timeout: int = 30) -> list[str]:
    """跑一条 obsidian CLI，返回清噪后的输出行。CLI 不可用/超时抛 ObsidianError。"""
    cli = _find_obsidian_cli()
    if cli is None:
        raise ObsidianError("未检测到 Obsidian——请先安装 Obsidian 1.12.7+（自带 CLI）")
    try:
        proc = subprocess.run([cli, *args], capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ObsidianError(f"Obsidian CLI 调用失败：{exc}") from exc
    lines = [
        line.strip()
        for line in (proc.stdout or "").splitlines()
        if line.strip() and not any(line.strip().startswith(p) for p in _NOISE_PREFIXES)
    ]
    if proc.returncode != 0 and not lines:
        detail = (proc.stderr or "").strip()[-200:]
        raise ObsidianError(f"Obsidian CLI 出错：{detail or '未知错误'}")
    return lines


def search_obsidian(query: str, limit: int = 10) -> list[str]:
    """全文搜索知识库，返回命中行（通常为笔记名/路径）。
    空结果可能=无命中或 Obsidian 未运行——由调用方给引导文案。"""
    q = query.strip()
    if not q:
        return []
    return _run_cli(["search", f"query={q}", f"limit={limit}", "silent"])[:limit]


def read_obsidian_note(name: str) -> str:
    """按名读取一篇知识库笔记正文。"""
    n = name.strip()
    if not n:
        raise ObsidianError("笔记名不能为空")
    if n.lower().endswith(".md"):
        n = n[:-3]
    lines = _run_cli(["read", f"file={n}", "silent"], timeout=30)
    if not lines:
        raise ObsidianError("没读到内容——请确认 Obsidian 正在运行且笔记存在")
    return "\n".join(lines)


def send_note_to_obsidian(filename: str, content: str) -> dict[str, str]:
    """把一篇笔记以新文件形式写进知识库收集箱；重名自动加序号。"""
    cli = _find_obsidian_cli()
    if cli is None:
        raise ObsidianError("未检测到 Obsidian——请先安装 Obsidian 1.12.7+（自带 CLI）")
    name = filename[:-3] if filename.lower().endswith(".md") else filename
    name = "".join(ch for ch in name.strip() if ch not in '/\\:*?"<>|').strip() or "云宝笔记"
    last_error = ""
    for attempt in range(3):
        candidate = name if attempt == 0 else f"{name} {attempt + 1}"
        rel = f"{OBSIDIAN_INBOX}/{candidate}.md"
        try:
            proc = subprocess.run(
                [cli, "create", f"path={rel}", f"content={content}", "silent"],
                capture_output=True,
                text=True,
                timeout=60,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ObsidianError(f"Obsidian CLI 调用失败：{exc}") from exc
        if proc.returncode == 0:
            return {"path": rel}
        last_error = (proc.stderr or proc.stdout or "").strip()[-300:]
        # 仅重名类失败值得换名重试，其它错误直接透传
        if "exist" not in last_error.lower() and "存在" not in last_error:
            break
    raise ObsidianError(f"Obsidian 写入失败：{last_error or '未知错误'}")
