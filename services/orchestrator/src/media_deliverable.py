"""Finalize visual turns with a configured image or video model."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

from src.deliverable_intent import classify_deliverable_intent
from src.preferences_storage import tr


def _tool_ok_with_path(content: str, *, fragment: str) -> bool:
    try:
        payload = json.loads(content)
    except json.JSONDecodeError:
        return False
    if not isinstance(payload, dict) or not payload.get("ok"):
        return False
    path = str(payload.get("local_media_path") or "").replace("\\", "/")
    return fragment in path


def _already_has_media(
    files_changed: list[str],
    chat_messages: list[dict[str, Any]],
    *,
    fragment: str,
) -> bool:
    if any(fragment in str(path).replace("\\", "/") for path in files_changed):
        return True
    return any(
        message.get("role") == "tool"
        and _tool_ok_with_path(
            str(message.get("content") or ""),
            fragment=fragment,
        )
        for message in chat_messages
    )


def _media_prompt(user_text: str, chat_messages: list[dict[str, Any]]) -> str:
    base = (user_text or "").strip()
    for message in reversed(chat_messages):
        if message.get("role") != "assistant":
            continue
        content = message.get("content")
        if not isinstance(content, str) or not content.strip().lstrip().startswith("{"):
            if isinstance(content, str) and content.strip():
                return f"{base}\n\nContext for the visual:\n{content.strip()[:1200]}"
    return base[:2000] or "Create a clear, high-quality visual."


def _missing_model(kind: str) -> str:
    if kind == "image":
        return tr(
            "**Last step failed: could not generate the image.**\n\n"
            "No image-model API key is configured. Open Settings → Models, save "
            "a key for an image model, then ask again.",
            "**最后一步失败：未能生成图片。**\n\n"
            "未配置可用的图像模型 API Key。请打开设置 → 模型，为图像模型保存 Key 后重试。",
        )
    return tr(
        "**Last step failed: could not generate the video.**\n\n"
        "No video-model API key is configured. Open Settings → Models, save "
        "a key for a video model, then ask again.",
        "**最后一步失败：未能生成视频。**\n\n"
        "未配置可用的视频模型 API Key。请打开设置 → 模型，为视频模型保存 Key 后重试。",
    )


def _generation_error(kind: str, exc: BaseException) -> str:
    if kind == "image":
        return tr(
            f"**Last step failed: image generation error.**\n\n{exc}",
            f"**最后一步失败：图片生成出错。**\n\n{exc}",
        )
    return tr(
        f"**Last step failed: video generation error.**\n\n{exc}",
        f"**最后一步失败：视频生成出错。**\n\n{exc}",
    )


def finalize_media_deliverables(
    *,
    output: str,
    user_text: str | None,
    chat_messages: list[dict[str, Any]],
    files_changed: list[str],
    logs: list[str],
    log_prefix: str,
    on_log: Callable[[str], None] | None = None,
    check_cancelled: Callable[[], None] | None = None,
    on_append: Callable[[str], None] | None = None,
) -> str:
    """Ensure image/video intent ends with real media or an explicit setup error."""
    def check_active() -> None:
        if check_cancelled is not None:
            check_cancelled()

    check_active()
    kind = classify_deliverable_intent(user_text)
    needs_image = kind in {"image", "mixed"}
    needs_video = kind == "video"
    if not needs_image and not needs_video:
        return output

    def emit(line: str) -> None:
        logs.append(line)
        if on_log:
            on_log(line)

    text_output = (output or "").strip()
    def append_result(text: str) -> str:
        addition = ("\n\n" if text_output else "") + text
        if on_append is not None:
            on_append(addition)
        return text_output + addition
    prompt = _media_prompt(user_text or "", chat_messages)

    if needs_image and not _already_has_media(
        files_changed,
        chat_messages,
        fragment="generated/images",
    ):
        from src.image_router import (
            format_image_reply,
            generate_image_for_model,
            persist_generated_image,
            resolve_configured_image_model,
        )

        from src.models_config import get_router

        resolved = resolve_configured_image_model(get_router())
        if resolved is None:
            emit(f"[{log_prefix}] Media finalize: image model not configured")
            failure = _missing_model("image")
            return append_result(failure)
        spec, api_key = resolved
        emit(f"[{log_prefix}] Media finalize: calling image model {spec.id}")
        try:
            check_active()
            result = generate_image_for_model(spec, prompt, api_key=api_key)
            check_active()
            result = persist_generated_image(result, filename_stem="deliverable")
        except Exception as exc:
            check_active()
            emit(f"[{log_prefix}] Media finalize: image error {exc}")
            failure = _generation_error("image", exc)
            return append_result(failure)
        local_path = str(result.get("local_media_path") or "").strip()
        if local_path and local_path not in files_changed:
            files_changed.append(local_path)
        rendered = format_image_reply(result)
        return append_result(rendered)

    if needs_video and not _already_has_media(
        files_changed,
        chat_messages,
        fragment="generated/videos",
    ):
        from src.video_router import (
            format_video_reply,
            generate_video_for_model,
            persist_generated_video,
            resolve_configured_video_model,
        )

        from src.models_config import get_router

        resolved = resolve_configured_video_model(get_router())
        if resolved is None:
            emit(f"[{log_prefix}] Media finalize: video model not configured")
            failure = _missing_model("video")
            return append_result(failure)
        spec, api_key = resolved
        emit(f"[{log_prefix}] Media finalize: calling video model {spec.id}")
        try:
            check_active()
            result = generate_video_for_model(spec, prompt, api_key=api_key)
            check_active()
            result = persist_generated_video(result, check_cancelled=check_active)
        except Exception as exc:
            check_active()
            emit(f"[{log_prefix}] Media finalize: video error {exc}")
            failure = _generation_error("video", exc)
            return append_result(failure)
        local_path = str(result.get("local_media_path") or "").strip()
        if local_path and local_path not in files_changed:
            files_changed.append(local_path)
        rendered = format_video_reply(result, check_cancelled=check_active)
        return append_result(rendered)

    return output
