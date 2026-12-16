"""HTTP API for model, credential, and native CLI configuration."""

from __future__ import annotations

import asyncio
import json
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from src.preferences_storage import tr

router = APIRouter(tags=["models"])

class ModelsConfigRequest(BaseModel):
    active_model_id: str | None = None
    provider_id: str | None = None
    api_key: str | None = None


class OpenCodeZenListRequest(BaseModel):
    api_key: str | None = None


class ModelTestRequest(BaseModel):
    model_id: str


class CustomImageModelRequest(BaseModel):
    name: str
    api_model: str
    base_url: str
    provider_id: str = Field(default="custom")
    image_backend: str = Field(default="")
    api_key: str | None = None


class CustomChatModelRequest(BaseModel):
    name: str
    api_model: str
    base_url: str
    provider_id: str = Field(default="custom")
    api_key: str | None = None
    # 多模态拍板：能力勾选（text/image/video/audio…，空=自动判定）
    capabilities: list[str] | None = None
    reasoning_capabilities: dict[str, Any] | None = None


class CustomGatewayProbeRequest(BaseModel):
    base_url: str | None = None
    api_key: str | None = None
    model_id: str | None = Field(default=None, min_length=1)


class CustomVideoModelRequest(BaseModel):
    name: str
    api_model: str
    base_url: str
    provider_id: str = Field(default="custom")
    video_backend: str = Field(default="agnes")
    api_key: str | None = None


class CustomModelUpdateRequest(BaseModel):
    name: str | None = None
    api_model: str | None = None
    base_url: str | None = None
    api_key: str | None = None
    # 未传字段保留原值；输出上限 0 恢复模型自动预算。
    reasoning: str | None = None
    # Image#208：思考程度档（low/medium/high/xhigh/max，None=不动原值）
    reasoning_effort: str | None = None
    max_output_tokens: int | None = None
    # #73：上下文窗口手动覆盖（0=自动：models.dev → 家族兜底表）
    context_window: int | None = None
    # 多模态拍板：能力勾选（text/image/video/audio…，None=不动原值）
    capabilities: list[str] | None = None
    reasoning_capabilities: dict[str, Any] | None = None

class CliActivateProviderRequest(BaseModel):
    provider_id: str


class CliActivateModelRequest(BaseModel):
    model_ref: str

@router.get("/api/models/credentials")
async def get_models_credentials() -> dict[str, Any]:
    from src.credentials.claude_code import credential_status
    from src.models_config import get_router

    return credential_status(get_router())


@router.get("/api/models/config")
async def get_models_config(response: Response) -> dict[str, Any]:
    from src.models_config import get_router, serialize_models_config

    response.headers["Cache-Control"] = "no-store"
    return serialize_models_config(get_router())


@router.post("/api/models/config")
async def update_models_config(body: ModelsConfigRequest) -> dict[str, str]:
    from src.adapters.opencode_zen_adapter import (
        ZEN_DEFAULT_MODEL_ID,
        validate_opencode_zen_save,
    )
    from src.models_config import (
        get_router,
        is_model_available,
        save_router,
        sync_local_ollama_models,
    )

    router = get_router()
    if body.provider_id is not None or (
        body.active_model_id and str(body.active_model_id).startswith("ollama")
    ):
        sync_local_ollama_models(router)
    if body.provider_id == "opencode" and body.api_key is not None:
        key = body.api_key.strip()
        model_id = body.active_model_id
        if not model_id:
            active = router._models.get(router.active_model_id)
            model_id = (
                router.active_model_id
                if active and active.provider_id == "opencode"
                else ZEN_DEFAULT_MODEL_ID
            )
        try:
            validate_opencode_zen_save(key, str(model_id), router)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
        router.set_api_key("opencode", key)
    elif body.provider_id and body.api_key is not None:
        router.set_api_key(body.provider_id, body.api_key.strip())  # type: ignore[arg-type]
    if body.active_model_id:
        if not is_model_available(router, body.active_model_id):
            raise HTTPException(
                status_code=400,
                detail={
                    "message": "Model is not available — configure provider API key first"
                },
            )
        from src.custom_models import unhide_model_from_list

        unhide_model_from_list(body.active_model_id)
        router.set_active_model(body.active_model_id)
    save_router(router)
    return {"status": "saved", "active_model_id": router.active_model_id}


@router.get("/api/models/credentials/{provider_id}")
async def get_provider_credential(provider_id: str) -> dict[str, Any]:
    from src.credentials.sources import is_clutch_managed_credential
    from src.models_config import get_router

    router = get_router()
    if not is_clutch_managed_credential(provider_id):  # type: ignore[arg-type]
        raise HTTPException(
            status_code=404,
            detail={"message": "No Yunbao Workstation-managed key for this provider."},
        )
    api_key = router.get_api_key(provider_id)  # type: ignore[arg-type]
    return {
        "provider_id": provider_id,
        "configured": bool(api_key),
        "api_key": api_key or "",
    }


@router.delete("/api/models/credentials/{provider_id}")
async def delete_provider_credential(provider_id: str) -> dict[str, str]:
    from src.models_config import clear_provider_credential, get_router

    router = get_router()
    try:
        clear_provider_credential(router, provider_id)  # type: ignore[arg-type]
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    return {"status": "removed", "provider_id": provider_id}


@router.post("/api/models/rehydrate-cc-switch")
async def rehydrate_cc_switch_endpoint() -> dict[str, Any]:
    from src.models_config import get_router, rehydrate_cc_switch_models

    return rehydrate_cc_switch_models(get_router())


@router.get("/api/cli-config/{agent_type}/models")
async def get_cli_config_models(agent_type: str) -> dict[str, Any]:
    from src.cli_agent_config import normalize_cli_agent_type, scan_cli_models
    from src.workspace import get_workspace

    try:
        normalized = normalize_cli_agent_type(agent_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    workspace = get_workspace()
    workspace_path = workspace.get("workspace_path") if workspace else None
    return scan_cli_models(normalized, workspace_path=workspace_path)


@router.get("/api/cli-config/{agent_type}/skills")
async def get_cli_config_skills(agent_type: str) -> dict[str, Any]:
    from src.cli_agent_config import normalize_cli_agent_type, scan_cli_skills
    from src.workspace import get_workspace

    try:
        normalized = normalize_cli_agent_type(agent_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    workspace = get_workspace()
    workspace_path = workspace.get("workspace_path") if workspace else None
    # 同 /api/skills：扫 ~/.claude/skills 等大目录的 rglob 不能阻塞事件循环
    return await asyncio.to_thread(
        scan_cli_skills, normalized, workspace_path=workspace_path
    )


@router.get("/api/cli-config/{agent_type}/mcp")
async def get_cli_config_mcp(agent_type: str) -> dict[str, Any]:
    from src.cli_agent_config import normalize_cli_agent_type, scan_cli_mcp
    from src.workspace import get_workspace

    try:
        normalized = normalize_cli_agent_type(agent_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    workspace = get_workspace()
    workspace_path = workspace.get("workspace_path") if workspace else None
    return scan_cli_mcp(normalized, workspace_path=workspace_path)


@router.post("/api/cli-config/{agent_type}/repair-settings")
async def repair_cli_config_settings(agent_type: str) -> dict[str, Any]:
    from src.cli_agent_config import repair_cli_agent_config

    result = await asyncio.to_thread(repair_cli_agent_config, agent_type)
    if not result.get("ok"):
        raise HTTPException(
            status_code=400, detail={"message": result.get("message", "repair failed")}
        )
    return result


@router.post("/api/cli-config/{agent_type}/activate-provider")
async def activate_cli_config_provider(
    agent_type: str,
    body: CliActivateProviderRequest,
) -> dict[str, Any]:
    from src.cli_agent_config import activate_cli_provider, normalize_cli_agent_type

    try:
        normalized = normalize_cli_agent_type(agent_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    result = activate_cli_provider(normalized, body.provider_id)
    if not result.get("ok"):
        raise HTTPException(
            status_code=400,
            detail={"message": result.get("message", "activate failed")},
        )
    return result


@router.post("/api/cli-config/install-cc-switch-cli")
async def install_cc_switch_cli_endpoint() -> dict[str, Any]:
    from src.cli_agent_config import install_cc_switch_cli

    result = await asyncio.to_thread(install_cc_switch_cli)
    if not result.get("ok"):
        raise HTTPException(
            status_code=400, detail={"message": result.get("message", "install failed")}
        )
    return result


@router.post("/api/cli-config/prefetch-cc-switch-cli")
async def prefetch_cc_switch_cli_endpoint() -> dict[str, Any]:
    from src.cli_agent_config import prefetch_cc_switch_cli_bundle

    return await asyncio.to_thread(prefetch_cc_switch_cli_bundle)


@router.post("/api/cli-config/{agent_type}/activate-model")
async def activate_cli_config_model(
    agent_type: str,
    body: CliActivateModelRequest,
) -> dict[str, Any]:
    from src.cli_agent_config import activate_cli_model, normalize_cli_agent_type

    try:
        normalized = normalize_cli_agent_type(agent_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    result = activate_cli_model(normalized, body.model_ref)
    if not result.get("ok"):
        raise HTTPException(
            status_code=400,
            detail={"message": result.get("message", "activate failed")},
        )
    return result


@router.post("/api/models/test")
async def test_models_connection(body: ModelTestRequest) -> dict[str, Any]:
    from src.models_config import get_router, test_model_connection

    # 同步 HTTP 探活，不能阻塞事件循环（否则卡住所有会话的 WS 推送）
    return await asyncio.to_thread(test_model_connection, get_router(), body.model_id)


@router.post("/api/models/custom/image")
async def add_custom_image_model(body: CustomImageModelRequest) -> dict[str, Any]:
    from src.custom_models import add_custom_model
    from src.models_config import get_router, serialize_models_config

    router = get_router()
    try:
        spec = add_custom_model(
            router,
            name=body.name,
            api_model=body.api_model,
            base_url=body.base_url,
            provider_id=body.provider_id,
            model_kind="image",
            image_backend=body.image_backend,
            api_key=body.api_key,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    return {
        "status": "created",
        "model_id": spec.id,
        "config": serialize_models_config(router),
    }


@router.post("/api/models/custom/probe")
async def probe_custom_gateway(body: CustomGatewayProbeRequest) -> dict[str, Any]:
    """Read the gateway's model list; this does not verify chat generation."""
    import urllib.error
    import urllib.parse
    import urllib.request

    if body.model_id is not None:
        if body.base_url is not None or body.api_key is not None:
            raise HTTPException(status_code=400, detail={"message": tr(
                "Choose a saved connection or enter connection details, not both.",
                "请选择已保存的连接，或填写连接信息，不能混用。",
            )})
        from src.models_config import get_router

        try:
            spec, saved_key = get_router().resolve_for_model(body.model_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail={"message": tr(
                "Saved model no longer exists. Refresh settings and try again.",
                "已保存的模型不存在，请刷新设置后重试。",
            )}) from exc
        base_url = spec.base_url or ""
        key = (saved_key or "").strip()
    else:
        base_url = body.base_url or ""
        key = (body.api_key or "").strip()
    base = base_url.strip().rstrip("/")
    try:
        parsed = urllib.parse.urlsplit(base)
        valid_url = (
            parsed.scheme in ("http", "https") and bool(parsed.hostname)
            and not (parsed.username or parsed.password or parsed.query or parsed.fragment)
        )
        parsed.port  # Reject malformed ports before opening the request.
    except ValueError:
        valid_url = False
    if not valid_url or any(char in base_url for char in "\r\n") or any(char in key for char in "\r\n"):
        raise HTTPException(
            status_code=400,
            detail={
                "message": tr(
                    "Use an HTTP(S) API Base URL without credentials, query or fragment, and a single-line API key.",
                    "请填写不含凭据、查询参数或片段的 HTTP(S) API Base URL，API key 不得包含换行。",
                )
            },
        )

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            # Match Kimi's native discovery boundary: never forward the key.
            return None

    def _probe() -> dict[str, Any]:
        url = f"{base}/models"
        headers = {"User-Agent": "YunbaoWorkstation/1.0"}
        if key:
            headers["Authorization"] = f"Bearer {key}"
        req = urllib.request.Request(url, headers=headers)
        try:
            # 显式禁代理：网关多为内网/自部署地址，环境代理会误伤
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
            with opener.open(req, timeout=8) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            # Kimi 2.2.0 zve/Ove: auth, unavailable list and HTTP failure are
            # distinct from a successful list. None establishes chat readiness.
            if exc.code in (401, 403):
                message = tr(
                    f"Model list access denied (HTTP {exc.code}). Check the API key and list permissions; you can still enter model IDs manually.",
                    f"无法获取模型列表（HTTP {exc.code}）。请检查 API key 和列表访问权限；仍可手动填写模型 ID。",
                )
            elif exc.code in (404, 405):
                message = tr(
                    f"Model list unavailable (HTTP {exc.code}). Check the API Base URL or enter model IDs manually.",
                    f"模型列表接口不可用（HTTP {exc.code}）。请检查 API Base URL，或手动填写模型 ID。",
                )
            elif 300 <= exc.code < 400:
                message = tr(
                    f"Model list redirected (HTTP {exc.code}); the API key was not forwarded. Enter the final API Base URL.",
                    f"模型列表发生重定向（HTTP {exc.code}），未转发 API key。请填写最终 API Base URL。",
                )
            else:
                message = tr(f"Could not fetch model list (HTTP {exc.code}).", f"获取模型列表失败（HTTP {exc.code}）。")
            exc.close()
            return {"ok": False, "models": [], "message": message}
        except (json.JSONDecodeError, UnicodeDecodeError):
            data = None  # Handled as an invalid list below, not empty success.
        except (urllib.error.URLError, OSError) as exc:
            timed_out = isinstance(exc, TimeoutError) or (
                isinstance(exc, urllib.error.URLError) and isinstance(exc.reason, TimeoutError)
            )
            message = (
                tr("Fetching model list timed out. You can retry or enter model IDs manually.",
                   "获取模型列表超时，可重试或手动填写模型 ID。")
                if timed_out else
                tr("Could not reach the model list. Check the API Base URL, network and TLS configuration.",
                   "无法访问模型列表，请检查 API Base URL、网络和 TLS 配置。")
            )
            return {"ok": False, "models": [], "message": message}
        entries = data.get("data") if isinstance(data, dict) else None
        if not isinstance(entries, list) and isinstance(data, dict):
            entries = data.get("models")
        if not isinstance(entries, list):
            return {"ok": False, "models": [], "message": tr(
                "Invalid model list response. You can enter model IDs manually; chat has not been tested.",
                "返回内容不是有效模型列表。可手动填写模型 ID；尚未测试对话。",
            )}
        models: set[str] = set()
        for item in entries:
            if not isinstance(item, dict):
                continue
            model_id = item.get("slug")
            if model_id is None:
                model_id = item.get("id")
            if model_id is None:
                name = item.get("name")
                model_id = name.removeprefix("models/") if isinstance(name, str) else None
            # Keep opaque OpenAI IDs intact; the models/ prefix belongs to name.
            if isinstance(model_id, str) and model_id.strip():
                models.add(model_id.strip())
        message = (
            tr("Model list fetched; chat has not been tested.", "已获取模型列表；尚未测试对话。")
            if models else tr("Model list is empty. You can enter model IDs manually; chat has not been tested.",
                              "模型列表为空。可手动填写模型 ID；尚未测试对话。")
        )
        return {"ok": True, "models": sorted(models), "message": message}

    return await asyncio.to_thread(_probe)


@router.post("/api/models/custom/chat")
async def add_custom_chat_model(body: CustomChatModelRequest) -> dict[str, Any]:
    from src.custom_models import add_custom_model
    from src.models_config import get_router, serialize_models_config

    router = get_router()
    try:
        spec = add_custom_model(
            router,
            name=body.name,
            api_model=body.api_model,
            base_url=body.base_url,
            provider_id=body.provider_id,
            model_kind="chat",
            api_key=body.api_key,
            capabilities=body.capabilities,
            reasoning_capabilities=body.reasoning_capabilities,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    return {
        "status": "created",
        "model_id": spec.id,
        "config": serialize_models_config(router),
    }


@router.post("/api/models/custom/video")
async def add_custom_video_model(body: CustomVideoModelRequest) -> dict[str, Any]:
    from src.custom_models import add_custom_model
    from src.models_config import get_router, serialize_models_config

    router = get_router()
    try:
        spec = add_custom_model(
            router,
            name=body.name,
            api_model=body.api_model,
            base_url=body.base_url,
            provider_id=body.provider_id,
            model_kind="video",
            video_backend=body.video_backend or "agnes",
            api_key=body.api_key,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    return {
        "status": "created",
        "model_id": spec.id,
        "config": serialize_models_config(router),
    }


@router.patch("/api/models/custom/{model_id}")
async def update_custom_model_entry(
    model_id: str, body: CustomModelUpdateRequest
) -> dict[str, Any]:
    from src.custom_models import update_custom_model
    from src.models_config import get_router, serialize_models_config

    router = get_router()
    try:
        spec = update_custom_model(
            router,
            model_id,
            name=body.name,
            api_model=body.api_model,
            base_url=body.base_url,
            api_key=body.api_key,
            reasoning=body.reasoning,
            reasoning_effort=body.reasoning_effort,
            reasoning_capabilities=body.reasoning_capabilities,
            max_output_tokens=body.max_output_tokens,
            context_window=body.context_window,
            capabilities=body.capabilities,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    return {
        "status": "updated",
        "model_id": spec.id,
        "config": serialize_models_config(router),
    }


@router.delete("/api/models/custom/{model_id}")
async def delete_custom_image_model(model_id: str) -> dict[str, Any]:
    from src.custom_models import remove_model_from_list
    from src.models_config import get_router, serialize_models_config

    router = get_router()
    try:
        remove_model_from_list(router, model_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    return {
        "status": "deleted",
        "model_id": model_id,
        "config": serialize_models_config(router),
    }


@router.post("/api/models/opencode-zen/list")
async def list_opencode_zen_catalog(_body: OpenCodeZenListRequest) -> dict[str, Any]:
    from src.adapters.opencode_zen_adapter import fetch_opencode_zen_catalog

    try:
        models = fetch_opencode_zen_catalog()
        return {"ok": True, "models": models}
    except Exception as exc:
        return {"ok": False, "models": [], "message": str(exc)}


@router.get("/api/models/ollama")
async def list_local_ollama_models() -> dict[str, Any]:
    import shutil
    import urllib.error
    from pathlib import Path

    try:
        from src.adapters.ollama_adapter import get_ollama_models

        # 同步 urlopen 探测，不能阻塞事件循环
        models = await asyncio.to_thread(get_ollama_models)
        return {"ok": True, "models": models}
    except Exception as exc:
        reason = "unknown"
        inner = exc.__cause__ if hasattr(exc, "__cause__") else None
        if (
            "ConnectionRefusedError" in str(exc)
            or "connection refused" in str(exc).lower()
            or (inner and isinstance(inner, urllib.error.URLError))
        ):
            reason = "connection_refused"

        app_exists = (
            Path("/Applications/Ollama.app").is_dir()
            or Path("~/Applications/Ollama.app").expanduser().is_dir()
        )
        binary_exists = shutil.which("ollama") is not None

        return {
            "ok": False,
            "models": [],
            "error": str(exc),
            "reason": reason,
            "app_installed": app_exists,
            "binary_installed": binary_exists,
        }


@router.post("/api/models/ollama/start")
async def start_ollama_service() -> dict[str, Any]:
    import shutil
    import subprocess
    from pathlib import Path

    app_paths = [
        "/Applications/Ollama.app",
        str(Path.home() / "Applications/Ollama.app"),
    ]
    app_exists = any(Path(p).is_dir() for p in app_paths)

    if app_exists:
        try:
            subprocess.Popen(
                ["open", "-a", "Ollama"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return {"ok": True, "message": "Launching Ollama.app..."}
        except Exception as exc:
            pass

    binary = shutil.which("ollama")
    if binary:
        try:
            subprocess.Popen(
                [binary, "serve"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            return {"ok": True, "message": "Starting `ollama serve` in background..."}
        except Exception as exc:
            return {"ok": False, "error": f"Failed to run `ollama serve`: {exc}"}

    return {
        "ok": False,
        "error": "Ollama.app not found and `ollama` command not in PATH.",
    }
