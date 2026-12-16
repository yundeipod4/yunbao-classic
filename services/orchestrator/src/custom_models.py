"""Persist user-defined models in models.json (image generation first)."""

from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urlparse

from src.image_router import resolve_image_backend
from src.llm.model_request_policy import normalize_reasoning_effort, reasoning_request_fields, resolve_model_capabilities, validate_reasoning_capabilities
from src.llm.router import BUILTIN_MODELS, DEFAULT_MODEL_ID, LLMProviderRouter, ModelKind, ModelSpec, ProviderId
from src.model_config_path import CONFIG_ENV, config_path
from src.preferences_storage import tr
from src.video_router import resolve_video_backend

_VALID_IMAGE_BACKENDS = frozenset({"", "agnes", "openai_images"})
_VALID_VIDEO_BACKENDS = frozenset({"", "agnes"})
_VALID_PROVIDERS: frozenset[str] = frozenset(
    {"deepseek", "openai", "anthropic", "google", "ollama", "agnes", "opencode", "custom"}
)


def _read_config() -> dict[str, Any]:
    path = config_path()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_config(data: dict[str, Any]) -> None:
    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    try:
        path.chmod(0o600)
    except OSError:
        pass


def custom_model_ids() -> set[str]:
    return {
        str(entry.get("id", "")).strip()
        for entry in _read_config().get("custom_models", [])
        if isinstance(entry, dict) and entry.get("id")
    }


def is_custom_model_id(model_id: str) -> bool:
    return model_id in custom_model_ids()


def _slugify_id(name: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", name.strip().lower()).strip("-")
    slug = slug[:48] or "model"
    candidate = f"custom-{slug}"
    taken = set(BUILTIN_MODELS) | custom_model_ids()
    if candidate not in taken:
        return candidate
    index = 2
    while f"{candidate}-{index}" in taken:
        index += 1
    return f"{candidate}-{index}"


def _spec_from_entry(entry: dict[str, Any]) -> ModelSpec:
    provider_id = str(entry.get("provider_id", "custom")).strip()
    if provider_id not in _VALID_PROVIDERS:
        raise ValueError(tr(f"Unsupported provider: {provider_id}", f"不支持的提供商：{provider_id}"))
    model_kind = str(entry.get("model_kind", "image")).strip()
    if model_kind not in {"chat", "image", "video"}:
        raise ValueError(tr("model_kind must be chat, image, or video", "model_kind 必须是 chat、image 或 video"))
    image_backend = str(entry.get("image_backend", "")).strip()
    if image_backend not in _VALID_IMAGE_BACKENDS:
        raise ValueError(tr("Unsupported image backend", "不支持的生图后端"))
    video_backend = str(entry.get("video_backend", "")).strip()
    if video_backend not in _VALID_VIDEO_BACKENDS:
        raise ValueError(tr("Unsupported video backend", "不支持的视频后端"))
    base_url = str(entry.get("base_url", "")).strip().rstrip("/")
    if not base_url:
        raise ValueError(tr("base_url is required", "base_url 不能为空"))
    parsed = urlparse(base_url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError(tr("base_url must be a valid http(s) URL", "base_url 必须是有效的 http(s) URL"))
    api_model = str(entry.get("api_model", "")).strip()
    if not api_model:
        raise ValueError(tr("api_model is required", "api_model 不能为空"))
    model_id = str(entry.get("id", "")).strip() or _slugify_id(str(entry.get("name", api_model)))
    name = str(entry.get("name", "")).strip() or api_model
    # 云宝定制（#36）：思考开关（GLM thinking 二态）+ 输出上限覆盖
    reasoning = str(entry.get("reasoning", "")).strip()
    if reasoning not in {"", "enabled", "disabled"}:
        raise ValueError(tr("reasoning must be enabled/disabled or empty", "reasoning 只能是 enabled/disabled 或留空"))
    # Image#208：思考程度档（low/medium/high/xhigh/max，""=未设置）
    reasoning_effort = str(entry.get("reasoning_effort", "")).strip().lower()
    if not entry.get("reasoning_capabilities"):
        reasoning_effort = normalize_reasoning_effort(api_model, reasoning_effort)
    if reasoning_effort not in {"", "low", "medium", "high", "xhigh", "max"}:
        raise ValueError(tr("reasoning_effort must be low/medium/high/xhigh/max or empty", "思考程度只能是 low/medium/high/xhigh/max 或留空"))
    try:
        max_output_tokens = max(0, int(entry.get("max_output_tokens") or 0))
    except (TypeError, ValueError):
        max_output_tokens = 0
    try:
        context_window = max(0, int(entry.get("context_window") or 0))
    except (TypeError, ValueError):
        context_window = 0
    # 云宝定制（多模态拍板）：用户勾选的能力集（text/image/video/audio）——空=自动判定
    capabilities_raw = entry.get("capabilities")
    capabilities = (
        tuple(str(c).strip().lower() for c in capabilities_raw if str(c).strip())
        if isinstance(capabilities_raw, list)
        else ()
    )
    if "tools" in capabilities and "no_tools" in capabilities:
        raise ValueError("工具调用能力不能同时声明支持和不支持")
    return ModelSpec(
        id=model_id,
        name=name,
        provider_id=provider_id,  # type: ignore[arg-type]
        api_model=api_model,
        base_url=base_url,
        model_kind=model_kind,  # type: ignore[arg-type]
        image_backend=image_backend,
        video_backend=video_backend,
        reasoning=reasoning,
        reasoning_effort=reasoning_effort,
        max_output_tokens=max_output_tokens,
        context_window=context_window,
        capabilities=capabilities,
        reasoning_capabilities=validate_reasoning_capabilities(entry.get("reasoning_capabilities") or {}),
    )


def register_custom_models(router: LLMProviderRouter) -> None:
    for raw in _read_config().get("custom_models", []):
        if not isinstance(raw, dict):
            continue
        try:
            spec = _spec_from_entry(raw)
        except ValueError:
            continue
        router.register_model(spec)


def add_custom_model(
    router: LLMProviderRouter,
    *,
    name: str,
    api_model: str,
    base_url: str,
    provider_id: str = "custom",
    model_kind: ModelKind = "image",
    image_backend: str = "",
    video_backend: str = "",
    model_id: str = "",
    api_key: str | None = None,
    reasoning: str = "",
    max_output_tokens: int = 0,
    context_window: int = 0,
    capabilities: list[str] | None = None,
    reasoning_effort: str = "",
    reasoning_capabilities: dict[str, Any] | None = None,
) -> ModelSpec:
    if model_kind not in {"chat", "image", "video"}:
        raise ValueError(
            tr(
                "Only chat, image, or video models can be added from the UI.",
                "当前 UI 仅支持添加对话、图像或视频模型。",
            )
        )
    entry = {
        "id": model_id.strip() or _slugify_id(name),
        "name": name.strip(),
        "api_model": api_model.strip(),
        "base_url": base_url.strip().rstrip("/"),
        "provider_id": provider_id.strip() or "custom",
        "model_kind": model_kind,
        "image_backend": image_backend.strip(),
        "video_backend": video_backend.strip(),
        "reasoning": reasoning.strip(),
        "reasoning_effort": reasoning_effort.strip().lower(),
        "reasoning_capabilities": reasoning_capabilities or {},
        "max_output_tokens": max(0, int(max_output_tokens or 0)),
        "context_window": max(0, int(context_window or 0)),
        "capabilities": [str(c).strip().lower() for c in (capabilities or []) if str(c).strip()],
    }
    spec = _spec_from_entry(entry)
    entry["reasoning_effort"] = spec.reasoning_effort
    if model_kind == "chat":
        effective = resolve_model_capabilities(spec, api_key=api_key or router.get_api_key(spec.provider_id) or "")
        reasoning_request_fields(
            api_model=effective.api_model,
            reasoning=spec.reasoning,
            reasoning_effort=spec.reasoning_effort,
            transport=effective.transport, declared=spec.reasoning_capabilities,
        )
    if spec.id in BUILTIN_MODELS:
        raise ValueError(tr("Model id conflicts with a built-in model.", "模型 id 与内置模型冲突。"))
    if spec.id in custom_model_ids():
        raise ValueError(tr("A custom model with this id already exists.", "已存在相同 id 的自定义模型。"))
    if model_kind == "image":
        resolve_image_backend(spec)
    elif model_kind == "video":
        resolve_video_backend(spec)

    data = _read_config()
    custom_models = [item for item in data.get("custom_models", []) if isinstance(item, dict)]
    custom_models.append(entry)
    data["custom_models"] = custom_models
    if api_key and api_key.strip():
        from src.credentials.keychain_store import set_provider_key, use_keychain

        if use_keychain():
            set_provider_key(spec.provider_id, api_key.strip())
        else:
            keys = data.get("api_keys")
            if not isinstance(keys, dict):
                keys = {}
            keys[spec.provider_id] = api_key.strip()
            data["api_keys"] = keys
    _write_config(data)
    router.register_model(spec, api_key=(api_key or "").strip())
    return spec


def update_custom_model(
    router: LLMProviderRouter,
    model_id: str,
    *,
    name: str | None = None,
    api_model: str | None = None,
    base_url: str | None = None,
    api_key: str | None = None,
    reasoning: str | None = None,
    reasoning_effort: str | None = None,
    max_output_tokens: int | None = None,
    context_window: int | None = None,
    capabilities: list[str] | None = None,
    reasoning_capabilities: dict[str, Any] | None = None,
) -> ModelSpec:
    if not is_custom_model_id(model_id):
        raise ValueError(tr("Only custom models can be updated here.", "只能更新自定义模型。"))
    data = _read_config()
    custom_models = [item for item in data.get("custom_models", []) if isinstance(item, dict)]
    updated_entry: dict[str, Any] | None = None
    next_models: list[dict[str, Any]] = []
    for item in custom_models:
        if str(item.get("id")) == model_id:
            updated_entry = {**item}
            if name is not None:
                updated_entry["name"] = name.strip()
            if api_model is not None:
                updated_entry["api_model"] = api_model.strip()
            if base_url is not None:
                updated_entry["base_url"] = base_url.strip().rstrip("/")
            if reasoning is not None:
                updated_entry["reasoning"] = reasoning.strip()
            if reasoning_effort is not None:
                updated_entry["reasoning_effort"] = reasoning_effort.strip().lower()
            if reasoning_capabilities is not None:
                updated_entry["reasoning_capabilities"] = reasoning_capabilities
            if max_output_tokens is not None:
                updated_entry["max_output_tokens"] = max(0, int(max_output_tokens or 0))
            if context_window is not None:
                updated_entry["context_window"] = max(0, int(context_window or 0))
            if capabilities is not None:
                updated_entry["capabilities"] = [
                    str(c).strip().lower() for c in capabilities if str(c).strip()
                ]
            next_models.append(updated_entry)
        else:
            next_models.append(item)
    if updated_entry is None:
        raise ValueError(tr("Custom model not found.", "未找到自定义模型。"))
    spec = _spec_from_entry(updated_entry)
    updated_entry["reasoning_effort"] = spec.reasoning_effort
    model_kind = spec.model_kind
    if model_kind == "chat":
        effective = resolve_model_capabilities(spec, api_key=api_key or router.get_api_key(spec.provider_id) or "")
        reasoning_request_fields(
            api_model=effective.api_model,
            reasoning=spec.reasoning,
            reasoning_effort=spec.reasoning_effort,
            transport=effective.transport, declared=spec.reasoning_capabilities,
        )
    if model_kind == "image":
        resolve_image_backend(spec)
    elif model_kind == "video":
        resolve_video_backend(spec)
    data["custom_models"] = next_models
    if api_key and api_key.strip():
        from src.credentials.keychain_store import set_provider_key, use_keychain

        if use_keychain():
            set_provider_key(spec.provider_id, api_key.strip())
        else:
            keys = data.get("api_keys")
            if not isinstance(keys, dict):
                keys = {}
            keys[spec.provider_id] = api_key.strip()
            data["api_keys"] = keys
    _write_config(data)
    router.register_model(spec, api_key=(api_key or "").strip())
    return spec


def delete_custom_model(router: LLMProviderRouter, model_id: str) -> None:
    if not is_custom_model_id(model_id):
        raise ValueError(tr("Only custom models can be removed here.", "只能删除自定义模型。"))
    data = _read_config()
    custom_models = [
        item
        for item in data.get("custom_models", [])
        if isinstance(item, dict) and str(item.get("id")) != model_id
    ]
    data["custom_models"] = custom_models
    if router.active_model_id == model_id:
        data["active_model_id"] = DEFAULT_MODEL_ID
        router._active_model_id = DEFAULT_MODEL_ID
    _write_config(data)
    router._models.pop(model_id, None)


def unhide_model_from_list(model_id: str) -> bool:
    """Remove a built-in model from hidden_model_ids so it appears in the catalog again."""
    data = _read_config()
    hidden = [str(item) for item in data.get("hidden_model_ids", []) if isinstance(item, str)]
    if model_id not in hidden:
        return False
    data["hidden_model_ids"] = [item for item in hidden if item != model_id]
    _write_config(data)
    return True


def hide_model_from_list(router: LLMProviderRouter, model_id: str) -> None:
    if model_id not in router._models:
        raise ValueError(tr("Unknown model.", "未知模型。"))
    if is_custom_model_id(model_id):
        delete_custom_model(router, model_id)
        return

    data = _read_config()
    hidden = [str(item) for item in data.get("hidden_model_ids", []) if isinstance(item, str)]
    if model_id not in hidden:
        hidden.append(model_id)
    data["hidden_model_ids"] = hidden
    if router.active_model_id == model_id:
        data["active_model_id"] = DEFAULT_MODEL_ID
        router._active_model_id = DEFAULT_MODEL_ID
    _write_config(data)


def remove_model_from_list(router: LLMProviderRouter, model_id: str) -> None:
    """Delete custom models or hide built-in / imported catalog entries."""
    hide_model_from_list(router, model_id)
