"""Isolated original Yunbao ports for the public Pragma Local Host probe.

Test configuration and test credentials only. Never load models_config, user
registries, Keychain or actual settings. Zero prices are fixture values, not
production pricing. The real router, capability policy and Skill reader execute.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

owner_path, fixture_root, action, encoded = sys.argv[1:]
sys.path.insert(0, owner_path)
root = Path(fixture_root)
os.environ["CLUTCH_SKILLS_DIR"] = str(root / "registry")
os.environ["CLUTCH_RUN_HISTORY_DIR"] = str(root / "product-sessions")
os.environ["YUNBAO_STORAGE_DIR"] = str(root / "product-storage")
os.environ["CLUTCH_MODELS_CONFIG"] = str(root / "product-storage" / "models.json")
os.environ["YUNBAO_USE_KEYCHAIN"] = "0"

from src.agent_skills import compose_expert_skill_usage, resolve_user_skill_invocations
from src.builtin_tools import execute_builtin_tool
from src.llm.context_usage import resolve_context_window
from src.llm.model_request_policy import (
    REQUIRED_OUTPUT_BUDGET_FALLBACK,
    model_output_budget,
    reasoning_request_fields,
    resolve_http_target,
    resolve_model_capabilities,
    resolve_runtime_connection,
    RuntimeModelConnection,
)
from src.llm.router import LLMProviderRouter, ModelSpec
from src.skills_storage import save_registry

request = json.loads(encoded)
read_metadata: dict = {}


def provider(
    spec: ModelSpec, key: str = "", connection: RuntimeModelConnection | None = None,
) -> dict:
    if connection is None:
        transport, base_url, api_model, _ = resolve_http_target(
            spec.provider_id, spec.base_url, spec.api_model, key,
        )
    else:
        transport, base_url, api_model = (
            connection.transport, connection.base_url, connection.api_model,
        )
    capabilities = resolve_model_capabilities(spec, api_key=key)
    contract = capabilities.reasoning
    levels = list(contract.efforts_supported)
    if contract.toggle_supported:
        levels.insert(0, "off")
        if not contract.efforts_supported:
            levels.append("high")
    model = {
        "kind": "generation", "id": api_model, "name": spec.name,
        "reasoning": bool(levels),
        "input": ["text", "image"] if capabilities.vision else ["text"],
        "contextWindow": resolve_context_window(
            api_model=api_model, name=spec.name, override=spec.context_window,
        ),
        "maxTokens": model_output_budget(spec).max_tokens or REQUIRED_OUTPUT_BUDGET_FALLBACK,
        "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0},
    }
    if levels:
        model["thinking"] = {"supportedLevels": [
            {"value": level, "label": level} for level in levels
        ]}
    return {
        # Configuration identity is not the HTTP model name or vendor identity.
        "id": spec.id, "catalogId": spec.provider_id, "displayName": spec.name,
        "api": "openai-completions" if transport == "chat_completions"
        else "anthropic-messages",
        "baseUrl": base_url, "models": [model],
    }


def model_operation() -> dict:
    router = LLMProviderRouter(_models={})
    for config_id, endpoint in request["endpoints"].items():
        router.register_model(ModelSpec(
            id=config_id, name=config_id, provider_id="custom", api_model="kimi-k3",
            base_url=endpoint, context_window=128_000, max_output_tokens=1024,
            capabilities=("text", "tools"),
        ))
    router.set_api_key("custom", "LOCAL_SCRIPTED_TEST_KEY_NOT_A_REAL_CREDENTIAL")
    if action == "catalog":
        # A role/model picker must not resolve credentials merely to list models.
        def forbidden_lookup(_provider_id):
            raise AssertionError("Catalog attempted credential resolution")
        router.get_api_key = forbidden_lookup
        return {"providers": [provider(spec) for spec in router.list_models()],
                "pricingSource": "fixture-only"}
    connection = resolve_runtime_connection(router, request["id"])
    spec, key = connection.model, connection.api_key
    if action == "resolve":
        return {**provider(spec, key, connection), "apiKey": key,
                "credentialFingerprint": "isolated-fixture-only"}
    level = request.get("level")
    return {"fields": reasoning_request_fields(
        api_model=connection.api_model,
        transport=connection.transport,
        reasoning="disabled" if level == "off" else spec.reasoning,
        reasoning_effort=level if level not in {None, "off"} else spec.reasoning_effort,
        declared=spec.reasoning_capabilities,
    )}


if action == "init":
    mount = root / "methods"
    for name in ("evidence", "other", "manual"):
        folder = mount / name
        (folder / "references").mkdir(parents=True, exist_ok=True)
        invocation_flag = "disable-model-invocation: true\n" if name == "manual" else ""
        (folder / "SKILL.md").write_text(
            f"---\nname: shared-display-name\nversion: 1.0\n{invocation_flag}---\n"
            f"{name.upper()}_METHOD_BODY\nRead the check reference before building.\n",
            encoding="utf-8",
        )
        (folder / "references" / "check.md").write_text(
            "EXACT_REFERENCE_CHECK\n", encoding="utf-8",
        )
    save_registry(mounted_directories=[str(mount)], skills=[
        {"key": "accepted/evidence", "source": str(mount),
         "relativePath": "evidence", "label": "shared-display-name"},
        {"key": "unselected/evidence", "source": str(mount),
         "relativePath": "other", "label": "shared-display-name"},
        {"key": "accepted/manual", "source": str(mount),
         "relativePath": "manual", "label": "shared-display-name"},
    ])
    result = {"usage": compose_expert_skill_usage({
        "skills": ["accepted/evidence"], "skillUsage": {
            "accepted/evidence": {"required": True, "when": "Verify the scoped artifact"},
        },
    }), "resources": [
        {"key": "accepted/evidence", "path": str(mount / "evidence" / "SKILL.md")},
        {"key": "accepted/manual", "path": str(mount / "manual" / "SKILL.md")},
    ]}
elif action == "accept_skill_invocations":
    result = {"skill_invocations": list(resolve_user_skill_invocations(request["keys"]))}
elif action == "read_skill":
    result = {"text": execute_builtin_tool(
        "read_skill", request["arguments"], workspace_path=str(root / "workspace"),
        skill_read=read_metadata,
        skill_keys=tuple(request["skill_keys"]),
        skill_invocations=tuple(request["skill_invocations"]),
        explicit_skill_keys=tuple(request["explicit_skill_keys"]),
    ), "reads": [read_metadata] if read_metadata else []}
elif action == "register_task":
    from src.run_history import register_pragma_task
    from src.run_state_runtime import run_states
    from src.workspace import stable_workspace_id

    path = Path(request["workspacePath"])
    result = register_pragma_task(
        request["runId"], mission_id=request["missionId"], title=request["title"],
        workspace={"id": stable_workspace_id(path), "name": path.name,
                   "workspace_path": str(path)},
        active_clutch_ids=run_states.keys(),
    )
elif action == "task_record":
    from src.run_history import get_run_record

    result = get_run_record(request["runId"])
elif action == "api_source":
    from urllib.parse import quote

    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from src.routes.runtime_sources import router as source_router

    assert "src.models_config" not in sys.modules, (
        "Native source reads must not initialize the credential-backed model catalog"
    )

    os.environ["YUNBAO_PRAGMA_HOME"] = str(root)
    app = FastAPI()
    app.include_router(source_router)
    params = {"invocation_id": request["invocationId"]} if "invocationId" in request else {}
    if "executionId" in request:
        params["execution_id"] = request["executionId"]
    response = TestClient(app).get(
        f"/api/runs/{quote(request['runId'], safe='')}/runtime/source", params=params,
    )
    result = {"status": response.status_code, "body": response.json()}
else:
    try:
        result = model_operation()
    except (KeyError, ValueError, RuntimeError) as error:
        result = {"error": type(error).__name__, "message": str(error)}
print(json.dumps(result, ensure_ascii=False))
