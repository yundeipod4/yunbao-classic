"""Persist LLM router selection and provider keys (M4-09 / M4-04 sidecar leg)."""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path
from typing import Any

from src.image_router import is_image_model, resolve_image_backend, verify_image_model_connection
from src.video_router import is_video_model, resolve_video_backend, verify_video_model_connection
from src.llm.context_usage import resolve_context_window
from src.llm.http_complete import LLMOutputLimitError, async_http_chat_complete, http_chat_complete
from src.llm.model_request_policy import resolve_model_capabilities, normalize_reasoning_effort, model_reasoning_contract, model_output_budget
from src.llm.router import (
    BUILTIN_MODELS,
    DEFAULT_MODEL_ID,
    LLMProviderRouter,
    ModelKind,
    ModelSpec,
    ProviderId,
    model_requires_api_key,
)
from src.model_config_path import CONFIG_ENV, config_path

from src.credentials.claude_code import bootstrap_claude_credentials, bootstrap_cc_switch_credentials
from src.credentials.credential_store import (
    load_keys_into_router,
    maybe_migrate_config_file,
    persist_router_keys,
    read_plaintext_api_keys,
    use_keychain,
)
from src.credentials.sources import (
    cc_switch_has_key_for_provider,
    is_clutch_managed_credential,
    model_source_summary,
    resolve_provider_credential_source,
)


def supports_model_interrupt(router: LLMProviderRouter) -> bool:
    """Only the assembled HTTP pair shares transport and streamed tool boundaries."""
    return (
        isinstance(router, LLMProviderRouter)
        and router._chat is http_chat_complete
        and router._async_chat is async_http_chat_complete
    )


def load_router() -> LLMProviderRouter:
    router = LLMProviderRouter()
    router._chat = http_chat_complete  # type: ignore[method-assign]
    router._async_chat = async_http_chat_complete
    bootstrap_claude_credentials(router)
    bootstrap_cc_switch_credentials(router)
    path = config_path()
    if not path.is_file():
        from src.custom_models import register_custom_models

        register_custom_models(router)
        sync_local_ollama_models(router)
        load_keys_into_router(router, {})
        _ensure_active_model_available(router)
        return router
    data = json.loads(path.read_text(encoding="utf-8"))
    data = maybe_migrate_config_file(path, data)
    from src.custom_models import register_custom_models

    register_custom_models(router)
    sync_local_ollama_models(router)
    if model_id := data.get("active_model_id"):
        try:
            router.set_active_model(str(model_id))
        except KeyError:
            pass
    load_keys_into_router(router, data)
    _ensure_active_model_available(router)
    return router


def save_router(router: LLMProviderRouter) -> dict[str, Any]:
    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    existing = _read_config_data()
    persist_router_keys(router)
    plaintext_keys: dict[str, str] = {}
    if not use_keychain():
        plaintext_keys = {
            provider: router.get_api_key(provider)  # type: ignore[arg-type]
            for provider in (
                "deepseek",
                "openai",
                "anthropic",
                "google",
                "ollama",
                "agnes",
                "opencode",
                "custom",
            )
            if router.get_api_key(provider)  # type: ignore[arg-type]
        }
    payload = {
        "active_model_id": router.active_model_id,
        "api_keys": plaintext_keys,
        "credential_storage": "keychain" if use_keychain() else "models.json",
        "custom_models": existing.get("custom_models", []),
        "hidden_model_ids": existing.get("hidden_model_ids", []),
    }
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    try:
        path.chmod(0o600)
    except OSError:
        pass
    return payload


def _read_config_data() -> dict[str, Any]:
    from src.custom_models import _read_config

    return _read_config()


def hidden_model_ids() -> set[str]:
    raw = _read_config_data().get("hidden_model_ids", [])
    if not isinstance(raw, list):
        return set()
    return {str(item).strip() for item in raw if str(item).strip()}


_OLLAMA_BASE_URL = "http://localhost:11434/v1"
_OLLAMA_TAGS_CACHE: tuple[float, list[str]] | None = None
_OLLAMA_TAGS_CACHE_TTL_S = 60.0


def local_ollama_tags() -> list[str]:
    """Live tags from the local Ollama daemon (same source as /api/models/ollama)."""
    global _OLLAMA_TAGS_CACHE
    now = time.monotonic()
    if _OLLAMA_TAGS_CACHE is not None:
        cached_at, tags = _OLLAMA_TAGS_CACHE
        if now - cached_at < _OLLAMA_TAGS_CACHE_TTL_S:
            return list(tags)
    try:
        from src.adapters.ollama_adapter import get_ollama_models

        tags = get_ollama_models()
    except Exception:
        tags = []
    _OLLAMA_TAGS_CACHE = (now, tags)
    return tags


def ollama_model_id_for_tag(tag: str) -> str:
    import re

    slug = re.sub(r"[^a-z0-9]+", "-", tag.lower()).strip("-")
    return f"ollama-local-{slug}" if slug else "ollama-local-unknown"


def sync_local_ollama_models(router: LLMProviderRouter) -> None:
    """Register one router entry per locally installed Ollama tag (Agent modal uses the same list)."""
    for tag in local_ollama_tags():
        model_id = ollama_model_id_for_tag(tag)
        router.register_model(
            ModelSpec(
                id=model_id,
                name=f"{tag} (Ollama)",
                provider_id="ollama",
                api_model=tag,
                base_url=_OLLAMA_BASE_URL,
            )
        )


def _ensure_active_model_available(router: LLMProviderRouter) -> None:
    """Drop persisted selections that are not installed on this machine (e.g. models.json from another Mac)."""
    if is_model_available(router, router.active_model_id):
        return
    local_tags = set(local_ollama_tags())
    candidates = [
        spec
        for spec in router.list_models()
        if spec.provider_id == "ollama" and spec.api_model in local_tags
    ]
    candidates.sort(key=lambda spec: (0 if spec.id.startswith("ollama-local-") else 1, spec.id))
    if candidates:
        router.set_active_model(candidates[0].id)


def is_model_available(router: LLMProviderRouter, model_id: str) -> bool:
    if model_id not in router._models:
        return False
    spec = router._models[model_id]
    provider_id: ProviderId = spec.provider_id
    if provider_id == "ollama":
        return spec.api_model in set(local_ollama_tags())
    if not model_requires_api_key(provider_id, spec.api_model):
        return True
    return bool(router.get_api_key(provider_id))


def _normalize_endpoint_base(url: str) -> str:
    base = (url or "").strip().rstrip("/").lower()
    if base.endswith("/v1"):
        base = base[:-3]
    return base


def _model_identity_key(spec: ModelSpec) -> str:
    return f"{_normalize_endpoint_base(spec.base_url)}|{spec.api_model.strip().lower()}"


def _pick_canonical_model(specs: list[ModelSpec], *, active_model_id: str) -> ModelSpec:
    def sort_key(spec: ModelSpec) -> tuple[int, int, int, str]:
        return (
            0 if spec.id == active_model_id else 1,
            0 if not spec.id.startswith("cc-switch-") else 1,
            len(spec.name),
            spec.id,
        )

    return min(specs, key=sort_key)


def _dedupe_model_specs(specs: list[ModelSpec], *, active_model_id: str) -> list[ModelSpec]:
    """Collapse CC Switch / Claude Code duplicates that share endpoint + api_model."""
    from src.custom_models import custom_model_ids

    custom_ids = custom_model_ids()
    custom_specs = [spec for spec in specs if spec.id in custom_ids]
    other_specs = [spec for spec in specs if spec.id not in custom_ids]

    groups: dict[str, list[ModelSpec]] = {}
    order: list[str] = []
    for spec in other_specs:
        key = _model_identity_key(spec)
        if key not in groups:
            order.append(key)
        groups.setdefault(key, []).append(spec)
    deduped = [_pick_canonical_model(groups[key], active_model_id=active_model_id) for key in order]

    seen = {spec.id for spec in deduped}
    for spec in custom_specs:
        if spec.id not in seen:
            deduped.append(spec)
            seen.add(spec.id)
    return deduped


def visible_model_specs(router: LLMProviderRouter) -> list[ModelSpec]:
    """Original selectable connections, before presentation-only alias folding.

    Authoring reads this same scope without resolving credentials. Exact IDs
    remain distinct for saved expert bindings even when chat shows one alias.
    """
    sync_local_ollama_models(router)
    hidden = hidden_model_ids()
    local_tags = set(local_ollama_tags())
    return [
        spec for spec in router.list_models()
        if spec.id not in hidden
        and (spec.provider_id != "ollama"
             or spec.id.startswith("ollama-local-")
             or spec.api_model in local_tags)
    ]


_MODEL_KIND_ORDER: tuple[ModelKind, ...] = ("chat", "image", "video")


def _serialize_provider_catalog() -> dict[str, Any]:
    """Project the Runtime-owned provider/model policy for presentation clients."""
    specs_by_provider: dict[ProviderId, list[ModelSpec]] = {}
    for spec in BUILTIN_MODELS.values():
        specs_by_provider.setdefault(spec.provider_id, []).append(spec)

    default_model_ids: dict[ModelKind, str] = {"chat": DEFAULT_MODEL_ID}
    for kind in _MODEL_KIND_ORDER[1:]:
        default = next((spec for spec in BUILTIN_MODELS.values() if spec.model_kind == kind), None)
        if default is not None:
            default_model_ids[kind] = default.id

    providers: list[dict[str, Any]] = []
    for provider_id, specs in specs_by_provider.items():
        kinds = [kind for kind in _MODEL_KIND_ORDER if any(spec.model_kind == kind for spec in specs)]
        provider_defaults: dict[ModelKind, str] = {}
        for kind in kinds:
            default = next(spec for spec in specs if spec.model_kind == kind)
            provider_defaults[kind] = default.id

        credential_requirements = [
            model_requires_api_key(spec.provider_id, spec.api_model) for spec in specs
        ]
        if not any(credential_requirements):
            credential_mode = "none"
        elif not all(credential_requirements):
            credential_mode = "optional"
        else:
            credential_mode = "required"

        providers.append(
            {
                "id": provider_id,
                "model_kinds": kinds,
                "default_model_ids": provider_defaults,
                "credential_mode": credential_mode,
                "custom_model_allowed": False,
                "remote_catalog": "opencode_zen" if provider_id == "opencode" else None,
            }
        )

    providers.append(
        {
            "id": "custom",
            "model_kinds": list(_MODEL_KIND_ORDER),
            "default_model_ids": {},
            "credential_mode": "required",
            "custom_model_allowed": True,
            "remote_catalog": None,
        }
    )
    return {"default_model_ids": default_model_ids, "providers": providers}


def serialize_models_config(router: LLMProviderRouter) -> dict[str, Any]:
    from src.custom_models import is_custom_model_id

    specs = visible_model_specs(router)
    picker_specs = _dedupe_model_specs(specs, active_model_id=router.active_model_id)
    picker_ids = {spec.id for spec in picker_specs}
    providers: dict[str, Any] = {}
    models: list[dict[str, Any]] = []
    for spec in specs:
        cred = resolve_provider_credential_source(router, spec.provider_id)
        providers.setdefault(
            spec.provider_id,
            {
                "configured": cred["configured"],
                "source": cred["source"],
                "source_label": cred["source_label"],
                "clutch_managed": is_clutch_managed_credential(spec.provider_id),
                "cc_switch_fallback_available": (
                    is_clutch_managed_credential(spec.provider_id)
                    and cc_switch_has_key_for_provider(spec.provider_id)
                ),
            },
        )
        is_cc_switch = spec.id.startswith("cc-switch-")
        effective = resolve_model_capabilities(spec, api_key=router.get_api_key(spec.provider_id) or "")
        automatic_reasoning = model_reasoning_contract(effective.api_model, transport=effective.transport)
        reasoning_contract = effective.reasoning
        models.append(
            {
                "id": spec.id,
                "name": spec.name,
                "provider_id": spec.provider_id,
                # Image#212(new)：footer effort chip PATCH 需要 api_model 回传（name 可能与 api_model 不同）
                "api_model": getattr(spec, "api_model", "") or "",
                "model_kind": spec.model_kind,
                "available": is_model_available(router, spec.id),
                "credential_source": cred["source"],
                "credential_source_label": cred["source_label"],
                "source_summary": model_source_summary(cred, is_cc_switch=is_cc_switch),
                "endpoint": spec.base_url or None,
                "image_backend": spec.image_backend or resolve_image_backend(spec),
                "video_backend": spec.video_backend or (resolve_video_backend(spec) if is_video_model(spec) else ""),
                "clutch_managed": is_clutch_managed_credential(spec.provider_id),
                "is_cc_switch": is_cc_switch,
                "is_custom": is_custom_model_id(spec.id),
                # #36：思考开关与输出上限（编辑弹窗回显）
                "reasoning": getattr(spec, "reasoning", ""),
                # Image#208：思考程度档（编辑弹窗回显；""=未设置）
                "reasoning_effort": spec.reasoning_effort if spec.reasoning_capabilities else normalize_reasoning_effort(spec.api_model, spec.reasoning_effort),
                "reasoning_toggle_supported": reasoning_contract.toggle_supported,
                "reasoning_efforts_supported": list(reasoning_contract.efforts_supported),
                "reasoning_default_effort": reasoning_contract.default_effort,
                "reasoning_capabilities": spec.reasoning_capabilities,
                "automatic_reasoning": {
                    "toggle_supported": automatic_reasoning.toggle_supported,
                    "efforts_supported": list(automatic_reasoning.efforts_supported),
                    "default_effort": automatic_reasoning.default_effort,
                },
                "reasoning_capability_source": reasoning_contract.source,
                "reasoning_capability_note": reasoning_contract.note,
                "request_transport": effective.transport,
                "effective_capabilities": {"image": effective.vision, "tools": effective.tools,
                                           "source": effective.input_source},
                "default_max_output_tokens": model_output_budget(spec, configured=False).max_tokens
                if spec.model_kind == "chat" and effective.transport != "unsupported" else 0,
                "max_output_tokens": getattr(spec, "max_output_tokens", 0),
                # #73：上下文窗口手动覆盖（编辑弹窗回显；0=自动）+ 解析后的生效值
                # （用户可见默认值：覆盖>models.dev>家族表，编辑弹窗预填、可改）
                "context_window": getattr(spec, "context_window", 0),
                "context_window_effective": resolve_context_window(
                    api_model=getattr(spec, "api_model", "") or "",
                    name=spec.name,
                    override=int(getattr(spec, "context_window", 0) or 0),
                ),
                # 多模态拍板：用户勾选的能力集（空=自动判定走家族表/乐观默认）
                "capabilities": list(getattr(spec, "capabilities", ()) or ()),
            }
        )
    by_id = {model["id"]: model for model in models}
    return {
        "active_model_id": router.active_model_id,
        "provider_catalog": _serialize_provider_catalog(),
        "providers": providers,
        "models": [by_id[spec.id] for spec in picker_specs],
        "model_aliases": [model for model in models if model["id"] not in picker_ids],
    }


_TEST_PROMPT = "Reply with exactly: ok"
_TEST_TIMEOUT_SEC = 60.0
_TEST_MAX_TOKENS = 16


def format_connection_error(exc: Exception) -> str:
    """Turn provider exceptions into short, user-facing copy."""
    raw = str(exc)
    if os.environ.get("CLUTCH_DEBUG", "").strip() == "1":
        return raw[:500]
    lower = raw.lower()
    if (
        "insufficient_user_quota" in lower
        or "预扣费额度失败" in raw
        or "预扣额度超过当前 api 钱包" in lower
    ):
        return "Request precharge exceeds the current API wallet — lower max output to 2048–4096 tokens or add credit."
    if "429" in raw or "rate limit" in lower:
        return "Rate limit reached — wait a moment, switch models, or upgrade your provider plan."
    if "401" in raw or "unauthorized" in lower or "invalid api key" in lower:
        return "API key was rejected — check it matches this provider or gateway."
    if "403" in raw or "forbidden" in lower:
        return "Access denied — check account permissions and the provider or gateway policy."
    if "404" in raw or "not found" in lower:
        return "Model or endpoint not found — the key may work but this model ID is wrong."
    if "timeout" in lower or "timed out" in lower:
        return "Connection timed out — check your network or try again."
    if len(raw) > 120 or raw.strip().startswith("{"):
        return "Connection failed — the cause is not yet confirmed; check execution details, network and endpoint."
    return raw[:200]


def clear_provider_credential(router: LLMProviderRouter, provider_id: ProviderId) -> None:
    """Remove a Clutch-managed provider key and rehydrate external sources (CC Switch, etc.)."""
    if not is_clutch_managed_credential(provider_id):
        raise ValueError("Only Yunbao Workstation-managed credentials can be removed here.")

    router._api_keys.pop(provider_id, None)  # type: ignore[arg-type]
    from src.credentials.credential_store import use_keychain
    from src.credentials.keychain_store import delete_provider_key

    if use_keychain():
        delete_provider_key(provider_id)
    path = config_path()
    if path.is_file():
        data = json.loads(path.read_text(encoding="utf-8"))
        keys = data.get("api_keys")
        if isinstance(keys, dict):
            keys.pop(provider_id, None)
            data["api_keys"] = keys
        path.write_text(json.dumps(data, indent=2), encoding="utf-8")
        try:
            path.chmod(0o600)
        except OSError:
            pass

    bootstrap_cc_switch_credentials(router)
    if provider_id == "anthropic" and not router.get_api_key("anthropic"):
        from src.credentials.claude_code import resolve_anthropic_api_key

        key, _ = resolve_anthropic_api_key()
        if key:
            router.set_api_key("anthropic", key)


def rehydrate_cc_switch_models(router: LLMProviderRouter) -> dict[str, Any]:
    """Re-import CC Switch providers without restarting the sidecar."""
    from pathlib import Path

    from src.llm.router import DEFAULT_MODEL_ID

    # Clear hidden_model_ids in models.json to restore hidden built-in models
    try:
        path = config_path()
        if path.is_file():
            data = json.loads(path.read_text(encoding="utf-8"))
            if "hidden_model_ids" in data:
                data["hidden_model_ids"] = []
                path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    except Exception:
        pass

    db_path = Path.home() / ".cc-switch" / "cc-switch.db"
    if not db_path.is_file():
        return {
            "ok": False,
            "cc_switch_found": False,
            "models_imported": 0,
            "message": "CC Switch not found. Install CC Switch or check ~/.cc-switch on this machine.",
        }

    for model_id in [mid for mid in router._models if mid.startswith("cc-switch-")]:
        router._models.pop(model_id, None)
    if router.active_model_id not in router._models:
        router._active_model_id = DEFAULT_MODEL_ID

    bootstrap_cc_switch_credentials(router)
    cc_models = [spec for spec in router.list_models() if spec.id.startswith("cc-switch-")]
    if not cc_models:
        return {
            "ok": True,
            "cc_switch_found": True,
            "models_imported": 0,
            "message": "CC Switch is installed but no models could be imported (missing keys or unsupported providers).",
        }

    names = [spec.name for spec in cc_models]
    return {
        "ok": True,
        "cc_switch_found": True,
        "models_imported": len(cc_models),
        "model_names": names,
        "message": f"Imported {len(cc_models)} model(s) from CC Switch.",
    }


def test_model_connection(router: LLMProviderRouter, model_id: str) -> dict[str, Any]:
    if not is_model_available(router, model_id):
        return {
            "ok": False,
            "model_id": model_id,
            "message": "No credentials configured for this model.",
        }
    spec, api_key = router.resolve_for_model(model_id)
    try:
        if is_image_model(spec):
            verify_image_model_connection(
                spec,
                api_key=router.require_api_key(
                    spec.provider_id, api_key, api_model=spec.api_model
                ),
            )
            return {
                "ok": True,
                "model_id": model_id,
                "message": "Connection OK — image generation is ready.",
            }
        if is_video_model(spec):
            verify_video_model_connection(
                spec,
                api_key=router.require_api_key(
                    spec.provider_id, api_key, api_model=spec.api_model
                ),
            )
            return {
                "ok": True,
                "model_id": model_id,
                "message": "Connection OK — API key verified (video render is not started during test).",
            }
        if router._chat is None:
            raise RuntimeError("Chat backend not configured")
        # Probe the same saved connection policy as chat, but keep this check
        # cheap. A reasoning model may spend the entire probe on reasoning.
        request = router._model_request(model_id)
        request.update(timeout_sec=_TEST_TIMEOUT_SEC, max_tokens=_TEST_MAX_TOKENS)
        router._chat(
            messages=[{"role": "user", "content": _TEST_PROMPT}],
            **request,
        )
        return {
            "ok": True,
            "model_id": model_id,
            "response_complete": True,
            "message": "Connection OK — this model is ready to use.",
        }
    except LLMOutputLimitError:
        # This typed result proves a valid provider response, not a finished
        # task. Do not change the normal chat loop's truncation handling.
        return {
            "ok": True,
            "model_id": model_id,
            "response_complete": False,
            "message": (
                f"Connection verified — the {_TEST_MAX_TOKENS}-token probe reached "
                "its output limit; a complete response is not verified."
            ),
        }
    except Exception as exc:
        return {
            "ok": False,
            "model_id": model_id,
            "message": format_connection_error(exc),
        }


_router = load_router()
_E2E_ROUTER: LLMProviderRouter | None = None


def _e2e_fake_router() -> LLMProviderRouter:
    global _E2E_ROUTER
    if _E2E_ROUTER is None:
        router = LLMProviderRouter()

        def _fake_chat(
            *,
            provider_id: ProviderId,
            base_url: str,
            api_model: str,
            api_key: str,
            messages: list[dict[str, Any]],
            tools: list[dict[str, Any]] | None = None,
            timeout_sec: float = 20.0,
            **_extra: Any,
        ) -> dict[str, Any] | str:
            _ = (provider_id, base_url, api_model, api_key, tools, timeout_sec)
            # If the last message is a tool response, we can just echo it
            last_msg = messages[-1]
            if last_msg["role"] == "tool":
                return f"Echo Tool Response: {last_msg['content']}"
            if "[E2E_WORKING_DELAY]" in str(last_msg.get("content") or ""):
                time.sleep(1.5)
            if tools and "[E2E_RUN_COMMAND]" in str(last_msg.get("content") or ""):
                tool_names = [
                    str((item.get("function") or {}).get("name") or "")
                    for item in tools
                    if isinstance(item, dict)
                ]
                run_command = next(
                    (name for name in tool_names if name.endswith("__run_command")),
                    tool_names[0] if tool_names else "",
                )
                return {
                    "role": "assistant",
                    "content": "Running the isolated runtime gate command.",
                    "tool_calls": [
                        {
                            "id": "call_e2e_runtime_gate",
                            "type": "function",
                            "function": {
                                "name": run_command,
                                "arguments": '{"command":"printf runtime-tool-ok"}',
                            },
                        }
                    ],
                }
            return f"Echo: {last_msg['content']}"

        router._chat = _fake_chat  # type: ignore[method-assign]
        _E2E_ROUTER = router
    return _E2E_ROUTER


def get_router() -> LLMProviderRouter:
    if os.environ.get("CLUTCH_E2E_FAKE_LLM") == "1":
        return _e2e_fake_router()
    return _router
