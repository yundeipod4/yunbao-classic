"""Live authoring choices from Yunbao's existing model and Skill owners.

This is a read adapter, not another registry. Configuration readiness is not a
credential check, model invocation, Skill read, or permission grant.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Any

from src.agent_skills import resolve_skill_file
from src.agent_storage import list_agents
from src.llm.router import LLMProviderRouter, ModelSpec
from src.skills_storage import load_registry


def read_authoring_bindings(
    router: LLMProviderRouter,
    *,
    describe_model: Callable[[ModelSpec], dict[str, Any]],
    tool_names: Sequence[str],
) -> dict[str, Any]:
    # Loading the catalog owner also initializes its credential-backed router.
    # Native source reads import this adapter but do not request that catalog.
    from src.models_config import visible_model_specs

    # The Host supplies its actual model interpreter and tool names; this
    # read adapter must not import the execution owner back.
    models, skills, unavailable = [], [], []
    for spec in visible_model_specs(router):
        try:
            provider = describe_model(spec)
        except ValueError as error:
            unavailable.append({"kind": "model", "key": spec.id, "reason": str(error)})
            continue
        model = provider["models"][0]
        models.append({
            "key": spec.id, "name": spec.name, "providerName": spec.provider_id,
            "runtimeId": "cloud-pi-agent", "providerId": spec.id, "modelId": model["id"],
            "isDefault": spec.id == router.active_model_id,
            "thinkingLevels": model.get("thinking", {}).get("supportedLevels", []),
            **({"thinkingLevel": provider["selectedThinking"]}
               if provider["selectedThinking"] is not None else {}),
        })
    for item in load_registry().get("skills", []):
        key = item["key"]
        resolved, path = resolve_skill_file(key)
        if resolved != key or path is None:
            unavailable.append({"kind": "skill", "key": key, "reason": "原 Skill 文件不可用。"})
            continue
        skills.append({"key": key, "name": (item.get("label") or key)[:200],
                       "description": (item.get("desc") or "")[:2000]})
    return {"models": models, "skills": skills,
            "toolNames": list(tool_names), "unavailable": unavailable,
            "externalRefs": ["expert:" + item["pragmaResourceId"] for item in list_agents()
                             if item.get("profileKind") == "expert" and item.get("pragmaResourceId")]}
