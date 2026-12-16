"""Agent runtime type (Clutch / CLI) and per-agent model resolution."""

from __future__ import annotations

from typing import Any

from src.llm.router import LLMProviderRouter, ModelSpec
from src.terminal_cli_catalog import CLI_ROUTING_CONFIGS

_BUILTIN_AGENT_ID = "clutch-agent"

AGENT_TYPES = frozenset(
    {
        "clutch",
        "claude-cli",
        "ollama-cli",
        "antigravity-cli",
        "codex-cli",
        "aider-cli",
        "rivet-cli",
        "opencode-cli",
        "mimo-cli",
        "codebuddy-cli",
        "cursor-cli",
        "zcode-cli",
        "qoder-cli",
        "comate-cli",
        "devin-cli",
        "copilot-cli",
        "trae-cli",
        "grok-cli",
    }
)

_LEGACY_AI_ENGINE_TO_TYPE: dict[str, str] = {
    "configured llm": "clutch",
    "clutch": "clutch",
    "claude code (local cli)": "claude-cli",
    "claude code cli": "claude-cli",
    "claude-cli": "claude-cli",
    "claude cli": "claude-cli",
    "antigravity cli": "antigravity-cli",
    "antigravity-cli": "antigravity-cli",
    "agy-cli": "antigravity-cli",
    "agy cli": "antigravity-cli",
    "codex cli": "codex-cli",
    "codex-cli": "codex-cli",
    "openai codex cli": "codex-cli",
    "ollama": "ollama-cli",
    "ollama-cli": "ollama-cli",
    "ollama (cli)": "ollama-cli",
    "deepseek api": "clutch",
    "aider": "aider-cli",
    "aider-cli": "aider-cli",
    "aider (cli)": "aider-cli",
    "rivet cli": "rivet-cli",
    "rivet-cli": "rivet-cli",
    "tianshu": "rivet-cli",
    "t9-cli": "rivet-cli",
    "opencode cli": "opencode-cli",
    "opencode-cli": "opencode-cli",
    "open code cli": "opencode-cli",
    "mimo code cli": "mimo-cli",
    "mimo-cli": "mimo-cli",
    "mimo cli": "mimo-cli",
    "mimocode": "mimo-cli",
    "codebuddy cli": "codebuddy-cli",
    "codebuddy-cli": "codebuddy-cli",
    "workbuddy cli": "codebuddy-cli",
    "cbc": "codebuddy-cli",
    "cursor": "cursor-cli",
    "cursor cli": "cursor-cli",
    "cursor-cli": "cursor-cli",
    "cursor agent cli": "cursor-cli",
    "cursor-agent": "cursor-cli",
    "zcode": "zcode-cli",
    "zcode cli": "zcode-cli",
    "zcode-cli": "zcode-cli",
    "z.ai zcode": "zcode-cli",
    "z.ai zcode cli": "zcode-cli",
    "qoder": "qoder-cli",
    "qoder cli": "qoder-cli",
    "qoder-cli": "qoder-cli",
    "qodercli": "qoder-cli",
    "comate": "comate-cli",
    "comate-cli": "comate-cli",
    "baidu comate": "comate-cli",
    "devin": "devin-cli",
    "devin-cli": "devin-cli",
    "devin cli": "devin-cli",
    "copilot": "copilot-cli",
    "copilot-cli": "copilot-cli",
    "github copilot cli": "copilot-cli",
    "trae": "trae-cli",
    "trae-cli": "trae-cli",
    "traecli": "trae-cli",
    "trae cli": "trae-cli",
    "trae-agent": "trae-cli",
    "grok": "grok-cli",
    "grok cli": "grok-cli",
    "grok-cli": "grok-cli",
}


class UnknownAgentTypeError(ValueError):
    """Raised when a new/edited agent declares an unsupported runtime type."""


def validate_agent_type(raw: str) -> str:
    key = raw.strip().lower()
    if key in AGENT_TYPES:
        return key
    legacy = _LEGACY_AI_ENGINE_TO_TYPE.get(key)
    if legacy:
        return legacy
    if key in CLI_ROUTING_CONFIGS:
        return key
    for agent_type, cfg in CLI_ROUTING_CONFIGS.items():
        if isinstance(cfg, dict) and str(cfg.get("tool_id", "")).lower() == key:
            return agent_type
    raise UnknownAgentTypeError(f"Unknown agentType: {raw!r}")


def normalize_agent_type(raw: str) -> str:
    """Read-time compatibility normalizer for historical persisted records."""
    try:
        return validate_agent_type(raw)
    except UnknownAgentTypeError:
        return "clutch"


def agent_type_from_record(agent: dict[str, Any] | None) -> str:
    if not agent:
        return "clutch"
    explicit = str(agent.get("agentType", "")).strip()
    if explicit:
        return normalize_agent_type(explicit)
    legacy = str(agent.get("aiEngine", "")).strip()
    if legacy:
        return normalize_agent_type(legacy)
    return "clutch"


def is_clutch_agent(agent: dict[str, Any] | None) -> bool:
    return agent_type_from_record(agent) == "clutch"


def agent_model_id(agent: dict[str, Any] | None) -> str:
    if not agent or not is_clutch_agent(agent):
        return ""
    if agent.get("builtin") or str(agent.get("id", "")).strip() == _BUILTIN_AGENT_ID:
        return ""
    return str(agent.get("modelId") or agent.get("model_id") or "").strip()


def resolve_model_for_agent(
    router: LLMProviderRouter,
    agent: dict[str, Any] | None,
    *,
    session_model_id: str | None = None,
    resume_model_id: str | None = None,
) -> tuple[ModelSpec, str]:
    if resume_model_id:
        try:
            return router.resolve_for_model(resume_model_id)[0], resume_model_id
        except KeyError as exc:
            raise ValueError("原回合使用的模型已不可用，请恢复该模型或拒绝本次执行。") from exc
    if session_model_id:
        try:
            return router.resolve_for_model(session_model_id)[0], session_model_id
        except KeyError:
            pass
    model_id = agent_model_id(agent)
    if model_id and model_id in router._models:
        return router.resolve_for_model(model_id)[0], model_id
    active = router.get_active_model()
    fallback_id = active.id
    return active, fallback_id


def migrate_agent_record(agent: dict[str, Any]) -> dict[str, Any]:
    """Normalize persisted agent dict to agentType + modelId; drop legacy aiEngine."""
    out = dict(agent)
    out["agentType"] = agent_type_from_record(agent)
    out.pop("aiEngine", None)
    model_id = agent_model_id(agent)
    if model_id:
        out["modelId"] = model_id
    elif "modelId" in out and not str(out.get("modelId", "")).strip():
        out.pop("modelId", None)
    agent_type = out["agentType"]
    if agent_type != "ollama-cli":
        out.pop("ollamaModel", None)
    return out
