"""云宝定制（#30 阶段③ @接续）：把过去某段对话拉进当前会话续聊。

**壳层机制**（引擎无关——不靠引擎 resume，因默认 opencode Zen 无状态、resume 也跨不了引擎）：
读统一底座 memory.sqlite 里目标对话的 messages（full_json）→ **自适应**（短对话全文 / 长对话
LLM 摘要，复用 handoff_summarizer 的 LLM+fallback 骨架）→ 拼成注入片段，前置进当前对话的
system prompt（走 scenario 同款 system_prompt_suffix 通道）。

载体走全局统一底座（跨 workspace，不污染项目目录），呼应"@ 从全局对话池选一个→读摘要→壳层注入"。
借鉴 clutch handoff 的"摘要+壳层注入"设计，但数据源从 PTY transcript 换成对话 messages。
"""

from __future__ import annotations

import logging
from typing import Any

from src.chat_message_blocks import message_prose_blocks
from src.task_notes import TaskNoteError

logger = logging.getLogger(__name__)

_FULL_TEXT_MAX_CHARS = 3000  # 短对话全文注入上限；超过走 LLM 摘要
_SUMMARY_INPUT_MAX = 12000  # 喂给摘要 LLM 的原文上限


def _render_messages(messages: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for msg in messages:
        role = str(msg.get("agent") or msg.get("role") or "")
        # Continuation includes visible process prose as well as the answer.
        text = "\n".join(
            str(block.get("text") or "") for block in message_prose_blocks(msg)
        ).strip()
        if not text:
            continue
        who = "用户" if role.strip().lower() in ("user", "用户") else (role or "助手")
        lines.append(f"{who}：{text}")
    return "\n".join(lines)


def _summarize(full: str, title: str) -> str:
    """长对话 LLM 摘要；失败 fallback 到清洗截断（复用 handoff_summarizer 骨架）。"""
    try:
        from src.models_config import get_router

        router = get_router()
        prompt = (
            f"下面是一段历史对话「{title}」。请压缩成简洁的上下文摘要"
            "（背景要点 + 已达成结论 + 未尽事项），供另一轮对话接续用；第三人称、≤600 字，"
            "直接输出摘要正文：\n\n" + full[:_SUMMARY_INPUT_MAX]
        )
        text = router.complete(prompt)
        if isinstance(text, str) and text.strip():
            return text.strip()
    except Exception as exc:  # 借鉴 handoff_summarizer：记录失败便于诊断，再走截断兜底
        logger.warning("@接续摘要 LLM 失败，用清洗截断兜底: %s", exc)
    try:
        from src.handoff_summarizer import truncate_transcript_fallback

        return truncate_transcript_fallback(full)
    except Exception:
        return full[:_FULL_TEXT_MAX_CHARS]


def build_handoff_package(
    run_id: str,
    *,
    chain_id: str = "",
    segment: int = 0,
    from_run: str = "",
    engine_from: str = "",
    engine_to: str = "",
    task_note_materials: list[dict[str, Any]] | None = None,
) -> "Any | None":
    """#80 P1：交接包生成（handoff_core 六节引擎层）——端点/前端要结构化产物时走这里。

    与 build_handoff_summary 的关系：同一引擎两种取态——本函数返回 HandoffPackage
    （双载体落盘/record JSON 用），build_handoff_summary 返回六节渲染文本（交接卡编辑态用）。
    """
    try:
        from src.handoff_core import package_from_chat

        return package_from_chat(
            run_id,
            chain_id=chain_id,
            segment=segment,
            from_run=from_run,
            engine_from=engine_from,
            engine_to=engine_to,
            task_note_materials=task_note_materials,
        )
    except TaskNoteError:
        raise
    except Exception as exc:
        logger.warning("handoff 交接包生成失败 run_id=%s: %s", run_id, exc)
        return None


def build_handoff_summary(run_id: str) -> str:
    """#65 H1：交接视角摘要——#80 P1 升级为 handoff_core 六节（四个一致性），
    输出渲染为【标题】正文供交接卡编辑修剪（结构与旧五节一致，体验无感升级）。
    阻塞（调 LLM）——调用方放 to_thread。"""
    try:
        pkg = build_handoff_package(run_id)
        if pkg is None:
            return ""
        from src.handoff_core import render_summary_text

        return render_summary_text(pkg)
    except Exception:
        return ""


def build_handoff_injection(summary: str) -> str:
    """#65 H1：把（可能被用户修剪过的）交接摘要拼成新段注入片段。
    #80 P1：summary 为 handoff_core 六节渲染文本（或旧五节/用户手改版）——原样嵌入，
    头部说明对齐四一致性叙事；注入块结构锚点见 handoff_core.render_injection_block。"""
    body = summary.strip()
    if not body:
        return ""
    from src.handoff_core import HandoffPackage, render_injection_block

    package = HandoffPackage.from_json(body)
    if package is not None:
        return render_injection_block(package)
    return (
        "# 任务交接（你从上一棒接手）\n"
        "以下是上一棒工作的交接摘要（按任务要求/计划/进度/工程执行四一致性组织）。"
        "你已了解全部背景，直接按未尽事项继续推进，不用复述：\n"
        f"{body}"
    )


def build_continuation_context(run_id: str) -> str:
    """构建 @接续注入片段（空/不存在 → 返回空串，调用方跳过）。

    阻塞（长对话会调 LLM）——调用方须放 ``asyncio.to_thread``。
    """
    try:
        from src.run_history import is_note_companion_record, list_runs

        record = next(
            (
                item
                for item in list_runs()
                if str(item.get("run_id") or "") == run_id
            ),
            None,
        )
        if is_note_companion_record(record):
            return ""

        from src.memory_db import load_conversation

        conv = load_conversation(run_id)
        if not conv or not conv.get("messages"):
            return ""
        title = str(conv.get("title") or "历史对话")
        full = _render_messages(conv["messages"])
        if not full.strip():
            return ""
        body = full if len(full) <= _FULL_TEXT_MAX_CHARS else _summarize(full, title)
        return (
            f"# 接续的历史对话「{title}」\n"
            "用户想在这段历史对话的基础上继续。以下是它的上下文，你已了解，自然接续即可，不用复述：\n"
            f"{body}"
        )
    except Exception:
        return ""
