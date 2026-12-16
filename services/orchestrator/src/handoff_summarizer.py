"""Summarize PTY lane transcripts for handoff markdown (Matt Pocock handoff skill)."""

from __future__ import annotations

import logging
import re
from typing import Any

from src.claude_hybrid_output_parser import _erase_backspaces, strip_ansi

logger = logging.getLogger(__name__)

# Matt Pocock handoff skill — ~/.claude/skills/handoff/SKILL.md
_HANDOFF_SKILL_SYSTEM = (
    "Write a handoff document summarising the current conversation so a fresh agent can continue the work.\n"
    "Include a brief \"Suggested skills\" subsection when relevant.\n"
    "Do not duplicate content already captured in other artifacts (PRDs, plans, ADRs, issues, commits, diffs). "
    "Reference them by path or URL instead.\n"
    "Redact any sensitive information, such as API keys, passwords, or personally identifiable information.\n"
    "Be concise and bulleted. Focus on decisions, file changes, commands run, test results, and open blockers.\n"
    "Respond in the same language as the source transcript (English or Chinese).\n"
    "Return only the summary body — no YAML frontmatter or outer markdown title."
)

_FALLBACK_MAX_CHARS = 2400
_WS_RE = re.compile(r"[ \t]+\n")
_BLANK_LINES_RE = re.compile(r"\n{3,}")

# P0-a（#80，借鉴上游 3d2fa4e 通用规则重写；剔除其品牌串硬编码——"Xiaomi/Mimo/DeepSeek"
# 类 TUI 头按引擎放进本表，可配可扩，不写死在清洗逻辑里）：
# 快捷键指南/状态栏等 TUI 噪声行（子串命中即滤）
_TUI_NOISE_SUBSTRINGS: tuple[str, ...] = (
    "切换模式",
    "ctrl+p",
    "添加文件",
    "唤起命令",
    "esc interrupt",
    "Background terminals",
)
# per-引擎 TUI 头模式表（品牌横幅行）；引擎接入时按需追加
_ENGINE_TUI_HEADER_PATTERNS: tuple[str, ...] = ()

_DEFAULT_TRANSCRIPT_MAX_CHARS = 12000


def clean_pty_transcript(raw: str, max_chars: int = _DEFAULT_TRANSCRIPT_MAX_CHARS) -> str:
    """Strip ANSI/PTY control noise, filter TUI draw/status lines, normalize whitespace.

    通用清洗四则（上游 3d2fa4e 借鉴重写）：①纯重复字符行（`━━━`/`████` 类边框）
    ②块字符剥离 ③TUI 噪声子串行 ④尾部截断 max_chars（保最近上下文——交接关心的是近况）。
    """
    text = _erase_backspaces(strip_ansi(raw)).replace("\r\n", "\n").replace("\r", "\n")
    filtered: list[str] = []
    for line in text.split("\n"):
        stripped = line.strip()
        if not stripped:
            continue
        # ① 纯重复字符边框/填充行（≥6 长且字符种类 ≤2）
        if len(stripped) > 5 and len(set(stripped)) <= 2:
            continue
        # ③ TUI 噪声子串（快捷键指南/状态栏）
        if any(token in stripped for token in _TUI_NOISE_SUBSTRINGS):
            continue
        if any(pat in stripped for pat in _ENGINE_TUI_HEADER_PATTERNS):
            continue
        # ② 行内块字符剥离
        cleaned_line = line.replace("█", "").replace("░", "").replace("▒", "").strip()
        if cleaned_line:
            filtered.append(cleaned_line)
    text = "\n".join(filtered)
    text = _WS_RE.sub("\n", text)
    text = _BLANK_LINES_RE.sub("\n\n", text)
    cleaned = text.strip()
    # ④ 尾部截断：超限保**最近**内容（掐头不去尾），首行对齐到换行边界
    if len(cleaned) > max_chars:
        truncated = cleaned[-max_chars:]
        if "\n" in truncated:
            truncated = truncated.split("\n", 1)[-1]
        return truncated.strip()
    return cleaned


def truncate_transcript_fallback(text: str, *, max_chars: int = _FALLBACK_MAX_CHARS) -> str:
    """Intelligent truncation when LLM summarization is unavailable."""
    cleaned = clean_pty_transcript(text, max_chars=999_999)
    if not cleaned:
        return "(no upstream session captured)"
    if len(cleaned) <= max_chars:
        return cleaned
    head = cleaned[: max_chars // 2].rsplit("\n", 1)[0]
    tail = cleaned[-(max_chars // 2) :].split("\n", 1)[-1]
    return f"{head}\n\n…\n\n{tail}"


def format_lane_transcripts_for_prompt(lane_transcripts: list[dict[str, Any]]) -> str:
    blocks: list[str] = []
    for item in lane_transcripts:
        agent = str(item.get("agent") or item.get("lane_id") or "Agent")
        transcript = clean_pty_transcript(str(item.get("transcript") or ""))
        if transcript:
            blocks.append(f"### {agent}\n{transcript}")
    return "\n\n".join(blocks)


def _format_chat_messages_for_prompt(chat_messages: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for item in chat_messages[-40:]:
        role = str(item.get("agent") or item.get("role") or "Message").strip()
        content = item.get("text")
        if content is None:
            content = item.get("content")
        text = clean_pty_transcript(str(content or ""), max_chars=4000)
        if text:
            lines.append(f"{role}: {text}")
    return "\n\n".join(lines)


def format_handoff_context(
    lane_transcripts: list[dict[str, Any]] | None,
    chat_messages: list[dict[str, Any]] | None = None,
) -> str:
    """Render bounded terminal and chat context for LLM or fallback handoffs."""
    sections: list[str] = []
    terminal_context = format_lane_transcripts_for_prompt(lane_transcripts or [])
    if terminal_context:
        sections.append(f"## Terminal sessions\n\n{terminal_context}")
    chat_context = _format_chat_messages_for_prompt(chat_messages or [])
    if chat_context:
        sections.append(f"## Workbench conversation\n\n{chat_context}")
    return "\n\n".join(sections)


def summarize_lane_transcripts(
    lane_transcripts: list[dict[str, object]] | None,
    *,
    sources_label: str,
    target: str,
    task_focus: str = "",
    chat_messages: list[dict[str, object]] | None = None,
) -> str:
    """Summarize terminal and workbench context; fall back to cleaned truncation."""
    combined = format_handoff_context(
        lane_transcripts,  # type: ignore[arg-type]
        chat_messages,  # type: ignore[arg-type]
    )
    if not combined.strip():
        return "(no upstream session captured)"

    user_focus = task_focus.strip() or f"Continue work in {target} after handoff from {sources_label}."
    user_content = (
        f"Handoff context: {sources_label} → {target}\n"
        f"Next session focus: {user_focus}\n\n"
        f"Source work context:\n\n{combined}"
    )

    try:
        from src.models_config import get_router

        router = get_router()
        messages = [
            {"role": "system", "content": _HANDOFF_SKILL_SYSTEM},
            {"role": "user", "content": user_content},
        ]
        from src.llm.router import extract_content

        response = router.chat(messages)
        summary = extract_content(response)
        if summary:
            return summary
    except Exception as exc:
        logger.warning("Handoff LLM summarization failed, using fallback: %s", exc)

    return truncate_transcript_fallback(combined)
