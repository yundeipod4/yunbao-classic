"""云宝定制（#56 批次A）：笔记写作上下文 holder。

port 自云宝 NotesWritingContext.swift（NotesWritingContextHolder）——写作模式下把
「当前打开的文档 + 同夹文档清单 + ```note 围栏协议」注入对话 system prompt 末尾。

与云宝同语义：**时间性全局 holder**——进入笔记模式 update、编辑防抖刷新、退出 clear；
笔记模式期间的对话都带文档上下文，正常模式零注入。线程安全（注入发生在请求线程）。
"""

from __future__ import annotations

import hashlib
import threading
import time

_MAX_CONTENT_BYTES = 1_000_000
_MAX_FILES = 40

_lock = threading.Lock()
_owners: dict[str, dict[str, object]] = {}


def update_notes_context(
    *,
    run_id: str,
    vault: str,
    filename: str,
    content: str,
    file_list: list[str],
    storage_path: str = "",
    owner: str = "legacy",
) -> None:
    """写作画布把当前文档实时灌进来（打开的文件名 + 完整内容 + 同夹文档清单）。"""
    owner = owner.strip() or "legacy"
    run_id = run_id.strip()
    if not run_id:
        return
    with _lock:
        _owners[owner] = {
            "run_id": run_id,
            "vault": vault,
            "filename": filename,
            "storage_path": storage_path,
            "content": content,
            "file_list": list(file_list),
            "updated_at": time.monotonic(),
        }


def clear_notes_context(*, owner: str = "legacy") -> None:
    """Remove one window's context without clearing another active window."""
    owner = owner.strip() or "legacy"
    with _lock:
        _owners.pop(owner, None)


def clear_notes_context_for_run(run_id: str) -> int:
    """Remove every window context owned by one deleted companion conversation."""
    target = run_id.strip()
    if not target:
        return 0
    with _lock:
        owners = [
            owner
            for owner, state in _owners.items()
            if str(state.get("run_id") or "") == target
        ]
        for owner in owners:
            _owners.pop(owner, None)
        return len(owners)


def clear_all_notes_context_for_tests() -> None:
    """Test-only reset so owner-aware cases cannot leak into another test."""
    with _lock:
        _owners.clear()


def notes_prompt_addition(run_id: str) -> str:
    """Return only the note context explicitly bound to this conversation."""
    run_id = run_id.strip()
    if not run_id:
        return ""
    with _lock:
        candidates = [
            state
            for state in _owners.values()
            if str(state.get("run_id") or "") == run_id
        ]
        if not candidates:
            return ""
        state = max(
            candidates,
            key=lambda item: float(item.get("updated_at") or 0),
        )
        vault = str(state["vault"])
        filename = str(state["filename"])
        storage_path = str(state["storage_path"])
        content = str(state["content"])
        file_list = list(state["file_list"])  # type: ignore[arg-type]

    content_bytes = content.encode("utf-8")
    content_complete = len(content_bytes) <= _MAX_CONTENT_BYTES
    content_sha256 = hashlib.sha256(content_bytes).hexdigest()
    others = "、".join(str(f) for f in file_list[:_MAX_FILES]) or "（暂无其它文档）"
    doc_part = (
        "用户现在还没打开任何文档。"
        if not filename
        else (
            f"当前活动笔记 ID 是「{filename}」。"
            f"它的真实存储位置是「{storage_path or '由应用托管'}」。"
            f"当前编辑器快照 SHA-256 是「{content_sha256}」。"
            "下面内容是应用直接提供的当前编辑器最新快照，应作为当前笔记的权威正文：\n"
            + (
                f"---\n{content}\n---"
                if content_complete
                else "当前笔记超过 1MB，应用没有把不完整正文交给模型；"
                "本轮禁止生成整篇替换块，请先提醒用户拆分或缩短笔记。"
            )
        )
    )
    exact_current_header = (
        f"````note:{filename}|base-sha256={content_sha256}"
        if filename and content_complete
        else "````note:目标文件名.md|base-sha256=new"
    )
    return (
        "# 笔记模式 · 当前活动笔记（最高优先级）\n"
        f"你正在帮用户编辑「{vault}」中的文档。{doc_part}\n"
        "当前活动笔记已经由应用识别并载入。不要调用目录搜索、find、glob 或文件读取工具"
        "去定位、确认或重新读取当前活动笔记；也不要因为它不在工作区 notes/ 下就声称文件不存在。"
        "直接依据上面的编辑器快照回答。只有用户明确要求查找另一篇文件、跨文档比较或读取外部资料时，"
        "才可以使用文件工具。\n"
        f"文件夹里的文档有：{others}。\n\n"
        "当你要新建或修改某个文档时，把该文档的【完整新内容】（要整篇，不是 diff、不是片段）"
        "放进下面这样的四反引号围栏块里输出。四反引号是强制协议，"
        "因为正文内部允许包含普通三反引号代码块：\n"
        f"{exact_current_header}\n"
        "<完整 markdown 内容>\n"
        "````\n"
        "app 会把这个块渲染成一张卡片，由用户点「应用」确认后才真正写入文件——"
        "所以你不要假装已经保存了，产出 ````note 块就行。你可以照常用文字解释你做了什么改动。"
        "修改当前这篇必须逐字复制上面给出的文件 ID 和 base-sha256；"
        "新建文档则使用 `base-sha256=new`。一次只在一个 ````note 块里放一个文件。\n"
        "⚠️ 判断标准：这条回复的目的是【把一篇文档内容写进文件】吗？"
        "是 → 必须给 ````note 块（完整全文，不是修改说明）；否（审视意见/问题清单/讨论）→ "
        "直接普通 markdown，别用围栏。**只要你说了「点应用确认」，同一条回复里就必须带 "
        "````note 块**——只给修改说明不给块，用户会没有东西可点。"
        "文件名必须是简短真实的文件名（不超过 30 字，不是一句话）。"
        "用户已点过「应用」的内容，不要在后续回复里原样重发一遍 note 块。"
    )
