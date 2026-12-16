"""Parse embedded chat image markers for multimodal LLM requests."""

from __future__ import annotations

import json
import re
from typing import Any

_CONTEXT_BLOCKS = (
    ("【云宝侧聊上下文】", "【/云宝侧聊上下文】"),
    ("【云宝评论上下文】", "【/云宝评论上下文】"),
    ("【云宝跨对话引用】", "【/云宝跨对话引用】"),
    ("【云宝整篇笔记上下文】", "【/云宝整篇笔记上下文】"),
    ("【云宝笔记材料】", "【/云宝笔记材料】"),
)
_NOTE_NAME_RE = re.compile(r"^\d+\.\s+笔记：(.*)$", re.MULTILINE)


def unwrap_prompt_context(text: str) -> tuple[str, str]:
    """Remove leading composer context blocks and keep a semantic fallback."""
    visible = text
    note_fallback = ""
    changed = True
    while changed:
        changed = False
        for start, end in _CONTEXT_BLOCKS:
            if not visible.startswith(start):
                continue
            is_note_material = start == "【云宝笔记材料】"
            end_index = visible.find(end)
            if is_note_material:
                body_start = visible.find("\n") + 1
                body_end = visible.find("\n", body_start)
                if body_start == 0 or body_end < body_start or not visible[body_end + 1:].startswith(end):
                    return visible, note_fallback
                end_index = body_end + 1
            if end_index < 0:
                return visible, note_fallback
            block = visible[:end_index]
            if is_note_material:
                try:
                    materials = json.loads(visible[body_start:body_end])
                    if not isinstance(materials, list) or not all(
                        isinstance(material, dict) and all(isinstance(material.get(key), str)
                            for key in ("name", "path", "content")) for material in materials
                    ):
                        return visible, note_fallback
                    if materials and not note_fallback:
                        note_fallback = materials[0]["name"].strip()
                except (ValueError, IndexError):
                    return visible, note_fallback
            if start == "【云宝整篇笔记上下文】" and not note_fallback:
                match = _NOTE_NAME_RE.search(block)
                if match:
                    note_fallback = match.group(1).strip()
            visible = visible[end_index + len(end) :].lstrip()
            changed = True
            break
    return visible, note_fallback


def partition_prompt_context(
    text: str, source_prompts: list[dict[str, Any]] | None = None,
) -> tuple[str, str]:
    """Separate frozen composer contexts from the actual attachment-bearing body.

    Only persisted source boundaries or a recognized leading envelope qualify;
    arbitrary markers inside user prose are not guessed as extra submissions.
    """
    fixed: list[str] = []
    bodies: list[str] = []
    for part in source_prompts or [{"text": text}]:
        raw = part["text"]
        visible, _ = unwrap_prompt_context(raw)
        prefix = raw[:len(raw) - len(visible)]
        if prefix:
            fixed.append(prefix)
        bodies.append(visible)
    return "".join(fixed), "\n\n".join(bodies)


IMAGE_MARKER_RE = re.compile(
    r"\[image:\s*(data:image/[^\]]+)\]\s*",
    re.IGNORECASE,
)


def extract_image_data_urls(
    text: str, *, source_prompts: list[dict[str, Any]] | None = None,
) -> tuple[str, list[str]]:
    """Strip `[image: data:...]` markers and return remaining text plus image URLs."""
    fixed, body = partition_prompt_context(text, source_prompts)
    urls = [url.strip() for url in IMAGE_MARKER_RE.findall(body)]
    plain = IMAGE_MARKER_RE.sub("", body).strip()
    return fixed + plain, urls


def user_message_content_for_llm(
    text: str,
    *,
    vision_enabled: bool | None,
    source_prompts: list[dict[str, Any]] | None = None,
) -> str | list[dict[str, Any]]:
    """Build OpenAI-compatible user content (plain text or text + image_url parts)."""
    fixed, body = partition_prompt_context(text, source_prompts)
    plain, image_urls = extract_image_data_urls(body)
    if not image_urls:
        return fixed + plain or text
    if vision_enabled is None:
        note = "[当前连接的图片能力未确认，图片未传入。请告知用户：在模型设置中确认此连接支持图片，或切换已确认的视觉模型后重发。]"
        return fixed + (f"{note}\n{plain}".strip() if plain else note)
    if not vision_enabled:
        # 云宝定制（#68）：告知模型图片被略去并给出可行动指引，让它引导用户切换视觉模型
        note = (
            "[用户附了图片，但当前模型不支持识图，图片未传入。请告知用户："
            "在底部「模型」菜单添加/切换视觉模型（如 GLM-4.6V-Flash，免费）后重发图片即可识别。]"
        )
        return fixed + (f"{note}\n{plain}".strip() if plain else note)
    parts: list[dict[str, Any]] = []
    if fixed or plain:
        parts.append({"type": "text", "text": fixed + plain})
    for url in image_urls:
        parts.append({"type": "image_url", "image_url": {"url": url}})
    return parts


def normalize_text_content(content: Any) -> str:
    """Flatten OpenAI-style multimodal content to plain text for local CLIs."""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if not isinstance(item, dict):
                continue
            if item.get("type") == "text":
                text = str(item.get("text", "")).strip()
                if text:
                    parts.append(text)
            elif item.get("type") == "image_url":
                parts.append("[image omitted]")
        return "\n".join(parts).strip()
    return str(content or "").strip()
