"""Read the existing request-policy owner; never load settings or credentials."""

import json
import sys

sys.path.insert(0, sys.argv[1])

from src.llm.model_request_policy import (
    ModelCapabilityError,
    model_reasoning_contract,
    reasoning_request_fields,
    resolve_output_budget,
)

fixtures = []
for model in ("kimi-k3", "deepseek-v4-pro-0813", "glm-5.3", "glm-5.2", "unknown-model"):
    contract = model_reasoning_contract(model)
    levels = list(contract.efforts_supported)
    if contract.toggle_supported:
        levels.insert(0, "off")
        if not contract.efforts_supported:
            levels.append("high")
    requests = {}
    for level in ("default", "off", "low", "medium", "high", "xhigh", "max"):
        try:
            requests[level] = {"fields": reasoning_request_fields(
                api_model=model,
                reasoning="disabled" if level == "off" else "enabled" if not contract.efforts_supported and level == "high" else "",
                reasoning_effort=level if level not in {"default", "off"} and contract.efforts_supported else "",
            )}
            requests[level]["fields"]["max_tokens"] = resolve_output_budget(
                provider_id="custom", base_url="https://unknown.example/v1",
                api_model=model, max_tokens=2048 if level == "max" else None,
            ).max_tokens
            if level not in {"default", "off"} and not contract.efforts_supported and level != "high":
                requests[level] = {"error": "Not a declared level"}
        except ModelCapabilityError as error:
            requests[level] = {"error": str(error)}
    fixtures.append({"id": model, "levels": levels, "requests": requests})
print(json.dumps(fixtures, ensure_ascii=False))
