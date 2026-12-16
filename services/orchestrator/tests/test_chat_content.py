"""Tests for chat image marker parsing."""

from __future__ import annotations

from src.chat_content import extract_image_data_urls, user_message_content_for_llm


def test_malformed_note_is_visible_without_reactivating_previous_frozen_markers():
    import json
    from src.chat_content import partition_prompt_context

    frozen = "【云宝笔记材料】\n" + json.dumps([{
        "name": "frozen", "path": "frozen.md", "content": "[image: data:image/png;base64,RklYRUQ=]",
    }]) + "\n【/云宝笔记材料】\n"
    malformed = '【云宝笔记材料】\n["not a snapshot", "[image: data:image/png;base64,TElWRQ==]"]\n【/云宝笔记材料】\nQuestion'
    assert partition_prompt_context(frozen + malformed) == (frozen, malformed)
    plain, images = extract_image_data_urls(frozen + malformed)
    assert plain.startswith(frozen)
    assert images == ["data:image/png;base64,TElWRQ=="]


def test_unknown_image_capability_is_not_reported_as_unsupported():
    content = user_message_content_for_llm("[image:data:image/png;base64,AAAA]", vision_enabled=None)
    assert "能力未确认" in content
    assert "不支持" not in content
    assert "base64" not in content

_DATA_URL = "data:image/png;base64,abc123"


def test_extract_image_data_urls() -> None:
    text = f"[image: {_DATA_URL}]\n这个图片写了什么"
    plain, urls = extract_image_data_urls(text)
    assert plain == "这个图片写了什么"
    assert urls == [_DATA_URL]


def test_user_message_content_for_llm_with_vision() -> None:
    text = f"[image: {_DATA_URL}]\n描述图片"
    content = user_message_content_for_llm(text, vision_enabled=True)
    assert isinstance(content, list)
    assert content[0] == {"type": "text", "text": "描述图片"}
    assert content[1]["type"] == "image_url"
    assert content[1]["image_url"]["url"] == _DATA_URL


def test_user_message_content_for_llm_without_vision() -> None:
    text = f"[image: {_DATA_URL}]\n描述图片"
    content = user_message_content_for_llm(text, vision_enabled=False)
    assert isinstance(content, str)
    assert "不支持识图" in content  # 中文指引（#68）：引导切换视觉模型
    assert "描述图片" in content


def test_history_for_llm_preserves_image_parts() -> None:
    """#68：多模态 parts 必须原样入 history——clutch 上游把 parts 打平成 [image omitted]。"""
    from src.main import _history_for_llm

    messages = [
        {"agent": "User", "text": f"[image: {_DATA_URL}]\n看看这张图"},
        {"agent": "云宝", "text": "好的"},
    ]
    history = _history_for_llm(messages, vision_enabled=True)
    assert isinstance(history[0]["content"], list)
    assert history[0]["content"][1]["image_url"]["url"] == _DATA_URL
    assert history[1]["content"] == "好的"


def test_history_for_llm_flattens_without_vision() -> None:
    from src.main import _history_for_llm

    messages = [{"agent": "User", "text": f"[image: {_DATA_URL}]\n看看这张图"}]
    history = _history_for_llm(messages, vision_enabled=False)
    assert isinstance(history[0]["content"], str)
    assert "不支持识图" in history[0]["content"]
