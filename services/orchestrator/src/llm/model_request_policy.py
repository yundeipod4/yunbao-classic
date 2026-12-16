"""Canonical per-model request controls for OpenAI-compatible chat backends."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import asdict, dataclass, field, replace
from typing import Any, TYPE_CHECKING
from urllib.parse import urlparse
import re

from src.credentials.claude_code import resolve_anthropic_transport
from src.opencode_zen_transport import ZEN_BASE_URL, resolve_transport

if TYPE_CHECKING:
    from src.llm.router import LLMProviderRouter, ModelSpec

REQUIRED_OUTPUT_BUDGET_FALLBACK = 32000
GENERIC_REASONING_EFFORTS = ("low", "medium", "high", "xhigh", "max")
GLM_53_REASONING_EFFORTS = ("low", "high", "max")


class ModelCapabilityError(ValueError):
    """An explicit connection control cannot be represented by this request."""


@dataclass(frozen=True)
class OutputBudget:
    max_tokens: int | None
    context_window: int
    source: str


def resolve_output_budget(
    *, provider_id: str, base_url: str, api_model: str,
    transport: str = "chat_completions", max_tokens: int | None = None,
    context_window: int = 0, messages: list[dict[str, Any]] | None = None,
    tools: list[dict[str, Any]] | None = None,
    execution_output_budget: dict[str, Any] | None = None,
) -> OutputBudget:
    """Prefer a declared budget; unknown chat connections use provider default.

    The chat-completions adapter ceiling is 128 Ki tokens, not a model claim.
    Only a configured window or an endpoint-matched catalog entry is trusted
    for allocation; a same-name model on another provider is not a capability.
    """
    from src.llm.context_usage import connection_token_limits

    if execution_output_budget is not None:
        return fit_output_budget(OutputBudget(**execution_output_budget), messages=messages, tools=tools, transport=transport)
    limits = connection_token_limits(base_url, api_model)
    window = context_window or limits.get("context", 0)
    cap = max_tokens or limits.get("output") or window or None
    source = "configured" if max_tokens else "catalog" if limits.get("output") else "context" if window else "provider_default"
    if window < 0 or (cap is not None and cap <= 0):
        raise ModelCapabilityError("输出预算和上下文窗口必须为正数")
    if cap is None:
        # Like Kimi 2.1.1's completion-budget adapter, omit an unknown optional
        # cap instead of truncating reasoning at an invented 32K limit.
        if transport == "chat_completions":
            return OutputBudget(None, window, source)
        # Anthropic Messages requires a numeric max_tokens on the wire.
        cap = REQUIRED_OUTPUT_BUDGET_FALLBACK
        source = "required_fallback"
    if transport == "chat_completions":
        cap = min(cap, 128 * 1024)
    return fit_output_budget(OutputBudget(cap, window, source), messages=messages, tools=tools, transport=transport)


def fit_output_budget(
    budget: OutputBudget, *, messages: list[dict[str, Any]] | None = None,
    tools: list[dict[str, Any]] | None = None, transport: str | None = None,
) -> OutputBudget:
    """Fit an already resolved allowance to this request, without a catalog lookup."""
    from src.llm.context_usage import estimate_request_budget_tokens

    cap, window = budget.max_tokens, budget.context_window
    if cap is None:
        return budget
    if messages is not None:
        used = estimate_request_budget_tokens(messages, tools, transport=transport)
        if window:
            # Unlike Kimi's history anchor, this backend only has a current
            # request estimate. Keep PI-style 4K slack, scaled for tiny windows,
            # instead of claiming all estimated free space as output.
            remaining = window - used - min(4096, window // 8)
            estimated_remaining = window - estimate_request_budget_tokens(messages, tools, conservative=False, transport=transport)
            if budget.source == "configured" and cap <= estimated_remaining:
                # A deliberate small cap is not an instruction to reserve a
                # second, larger margin. Do not reject it from a rough bound.
                pass
            else:
                if remaining <= 0 < estimated_remaining:
                    # Near the window, retain ordinary small-output capacity
                    # rather than turn a conservative estimate into a refusal.
                    remaining = min(4096, estimated_remaining)
                cap = min(cap, max(1, remaining))
    return OutputBudget(cap, window, budget.source)


def model_output_budget(
    spec: ModelSpec, *, configured: bool = True,
    messages: list[dict[str, Any]] | None = None, tools: list[dict[str, Any]] | None = None,
) -> OutputBudget:
    transport, base_url, api_model, _ = resolve_http_target(spec.provider_id, spec.base_url, spec.api_model, "")
    return resolve_output_budget(provider_id=spec.provider_id, base_url=base_url, api_model=api_model,
                                 transport=transport, context_window=spec.context_window,
                                 max_tokens=spec.max_output_tokens if configured else None,
                                 messages=messages, tools=tools,
                                 execution_output_budget=spec.execution_output_budget)


def expert_execution_defaults(spec: ModelSpec) -> tuple[ModelSpec, OutputBudget]:
    """Resolve new expert defaults once; accepted Missions keep the result.

    Connection-specific output declarations take precedence over the named
    model profile. A profile is a request default, not proof that a custom
    gateway honors it. Unknown models never derive an output cap from context.
    """
    from src.llm.context_usage import connection_token_limits

    caps = resolve_model_capabilities(spec)
    _, base_url, api_model, _ = resolve_http_target(spec.provider_id, spec.base_url, spec.api_model, "")
    limits = connection_token_limits(base_url, api_model)
    normalized = api_model.strip().lower()
    documented: dict[str, int] = {}
    if caps.transport == "chat_completions":
        # Official API maxima, distinct from their smaller omitted-parameter defaults.
        # https://api-docs.deepseek.com/api/create-chat-completion/ (393216)
        if (normalized in {"deepseek-flash", "deepseek-v4-pro", "deepseek-v4-pro-0813"}
                or normalized == "deepseek-v4.1-flash" or normalized.startswith("deepseek-v4.1-flash-")):
            documented = {"context": 1048576, "output": 393216}
        # https://docs.bigmodel.cn/cn/guide/models/text/glm-5.3
        elif normalized == "glm-5.3":
            documented = {"context": 1048576, "output": 131072}
        # https://www.kimi.com/help/kimi-api/api-troubleshooting
        elif normalized == "kimi-k3":
            documented = {"context": 1048576, "output": 1048576}
    cap = limits.get("output") or documented.get("output") or spec.max_output_tokens or None
    source = ("catalog" if limits.get("output") else "model_profile" if documented.get("output")
              else "configured" if spec.max_output_tokens else "provider_default")
    window = spec.context_window or limits.get("context") or documented.get("context", 0)
    if cap is None and caps.transport == "anthropic_messages":
        cap, source = REQUIRED_OUTPUT_BUDGET_FALLBACK, "required_fallback"
    supported = caps.reasoning.efforts_supported
    effort = next((level for level in reversed(GENERIC_REASONING_EFFORTS) if level in supported), "")
    budget = OutputBudget(cap, window, source)
    selected = replace(spec,
                       reasoning=(spec.reasoning if caps.reasoning.source == "unknown"
                                  else "enabled" if caps.reasoning.toggle_supported else ""),
                       reasoning_effort=spec.reasoning_effort if caps.reasoning.source == "unknown" else effort,
                       max_output_tokens=cap or 0, context_window=window,
                       execution_output_budget=asdict(budget))
    return selected, budget


def task_record_context_window(spec: ModelSpec) -> int:
    """Use the selected connection's known capacity before legacy estimates.

    Manual checks retain their existing estimate when capacity is unknown;
    watch admission still requires declared limits and never uses that fallback.
    """
    from src.llm.context_usage import resolve_context_window

    return model_output_budget(spec).context_window or resolve_context_window(
        api_model=spec.api_model, name=spec.name, override=spec.context_window,
    )


def task_record_output_reserve(spec: ModelSpec) -> int:
    """Admission headroom is not the maximum the model may generate.

    Keep the task-record path's ordinary 4K minimum room; the HTTP owner can
    allocate more from the actual remaining context without discarding input.
    """
    cap = model_output_budget(spec).max_tokens
    return min(4096, cap) if cap is not None else 4096


@dataclass(frozen=True)
class RuntimeModelConnection:
    """One selected execution connection, never a second credential store.

    The host's configuration identity stays in ``model.id``; ``api_model`` is
    the normalized wire name. Keep credentials in request memory only, out of
    task metadata and the normal dataclass representation.
    """

    model: ModelSpec
    transport: str
    base_url: str
    api_model: str
    api_key: str = field(repr=False)


def resolve_runtime_connection(
    router: LLMProviderRouter, model_id: str, *, accepted_model: ModelSpec | None = None,
) -> RuntimeModelConnection:
    """Bind an explicit member through the original router and HTTP policy.

    No active-model fallback, global selection mutation or credential copy to
    another store. This higher-level port must not become a Router dependency.
    """
    if not isinstance(model_id, str) or not model_id.strip():
        raise ValueError("Runtime execution requires an explicit model configuration ID")
    if accepted_model is not None and accepted_model.id != model_id:
        raise ValueError("Accepted model must retain the exact configuration ID")
    if (accepted_model or router.resolve_model_spec(model_id)).model_kind != "chat":
        raise ValueError("Runtime generation requires a chat model")
    if accepted_model is None:
        spec, api_key = router.resolve_for_model(model_id)
    else:
        # The task pins configuration, not credentials. Rotation remains with
        # the original router; a later catalog edit cannot change its endpoint.
        spec, api_key = accepted_model, router.api_key_for_model(accepted_model)
    key = router.require_api_key(spec.provider_id, api_key, api_model=spec.api_model)
    transport, base_url, api_model, key = resolve_http_target(
        spec.provider_id, spec.base_url, spec.api_model, key,
    )
    return RuntimeModelConnection(
        model=deepcopy(spec), transport=transport, base_url=base_url,
        api_model=api_model, api_key=key,
    )


def resolve_http_target(provider_id: str, base_url: str, api_model: str, api_key: str) -> tuple[str, str, str, str]:
    """Resolve the existing wire route once for capability projection and sending."""
    if provider_id == "ollama":
        base_url = base_url.rstrip("/")
        if not base_url.endswith("/v1"):
            base_url = f"{base_url}/v1"
    if provider_id == "opencode":
        transport = resolve_transport(api_model)
        if transport == "unsupported":
            raise RuntimeError(
                f"Model {api_model!r} uses an OpenCode Zen endpoint Yunbao Workstation does not support yet "
                "(GPT Responses / Gemini). Pick a chat-completions or Claude/Qwen model."
            )
        return transport, ZEN_BASE_URL, api_model, api_key
    if provider_id == "anthropic":
        base_url, api_model, api_key = resolve_anthropic_transport(
            base_url=base_url, api_model=api_model, api_key=api_key,
        )
        host = urlparse(base_url.rstrip("/")).netloc.lower()
        if host == "api.anthropic.com" or host.startswith(("127.0.0.1", "localhost")):
            return "anthropic_messages", base_url, api_model, api_key
    return "chat_completions", base_url, api_model, api_key


def _is_deepseek_v4(api_model: str) -> bool:
    normalized = api_model.strip().lower()
    return normalized == "deepseek-flash" or any(
        normalized == model or normalized.startswith(f"{model}-")
        for model in ("deepseek-v4-pro", "deepseek-v4-flash", "deepseek-v4.1-flash")
    )


def normalize_reasoning_effort(api_model: str, effort: str) -> str:
    """Resolve previously selectable aliases without rewriting stored settings."""
    normalized = effort.strip().lower()
    # V4 GA (2026-08-13): medium and xhigh both mean high, not max.
    # https://api-docs.deepseek.com/guides/thinking_mode/
    if _is_deepseek_v4(api_model) and normalized in {"medium", "xhigh"}:
        return "high"
    return normalized


@dataclass(frozen=True)
class ModelReasoningContract:
    toggle_supported: bool
    efforts_supported: tuple[str, ...]
    default_effort: str = ""
    source: str = "model_profile"
    note: str = ""


def model_reasoning_contract(
    api_model: str, *, transport: str = "chat_completions",
    declared: dict[str, Any] | None = None,
) -> ModelReasoningContract:
    """Return the one capability contract shared by API serialization and requests."""
    if transport != "chat_completions":
        return ModelReasoningContract(False, (), source="transport", note="当前协议未实现思考参数映射")
    normalized = api_model.strip().lower()
    if declared:
        checked = validate_reasoning_capabilities(declared)
        return ModelReasoningContract(
            checked["toggle_supported"], tuple(checked["efforts_supported"]),
            source="configured", note="当前连接的显式声明，尚不代表网关实测",
        )
    if _is_deepseek_v4(api_model):
        return ModelReasoningContract(
            toggle_supported=True,
            efforts_supported=("low", "high", "max"),
            default_effort="high",
        )
    if normalized == "kimi-k3" or normalized.startswith("kimi-k3-"):
        return ModelReasoningContract(
            toggle_supported=False,
            efforts_supported=("low", "high", "max"),
            default_effort="max",
        )
    if "glm-5.3" in normalized:
        return ModelReasoningContract(
            toggle_supported=False,
            efforts_supported=GLM_53_REASONING_EFFORTS,
        )
    if "glm" in normalized:
        # GLM 5.2 and earlier compatible gateways use thinking.type; they must
        # not receive a generic reasoning_effort field.
        return ModelReasoningContract(toggle_supported=True, efforts_supported=())
    return ModelReasoningContract(False, (), source="unknown", note="思考能力未确认，请配置当前连接的能力")


def validate_reasoning_capabilities(value: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ModelCapabilityError("思考能力声明必须为对象")
    if not value:
        return {}
    if set(value) != {"toggle_supported", "efforts_supported"}:
        raise ModelCapabilityError("思考能力声明需要 toggle_supported 和 efforts_supported")
    if not isinstance(value["toggle_supported"], bool):
        raise ModelCapabilityError("思考开关能力必须为布尔值")
    efforts = value["efforts_supported"]
    if (not isinstance(efforts, list) or any(not isinstance(e, str) or e not in GENERIC_REASONING_EFFORTS for e in efforts)
            or len(set(efforts)) != len(efforts)):
        raise ModelCapabilityError("思考档位声明必须为不重复的 low/medium/high/xhigh/max 列表")
    return {"toggle_supported": value["toggle_supported"], "efforts_supported": efforts}


@dataclass(frozen=True)
class ModelCapabilities:
    api_model: str
    transport: str
    reasoning: ModelReasoningContract
    vision: bool | None
    tools: bool | None
    input_source: str


def resolve_model_capabilities(spec: ModelSpec, *, api_key: str = "") -> ModelCapabilities:
    if spec.provider_id == "opencode" and resolve_transport(spec.api_model) == "unsupported":
        return ModelCapabilities(spec.api_model, "unsupported", model_reasoning_contract(spec.api_model, transport="unsupported"),
                                 None, None, "transport")
    transport, _base, api_model, _key = resolve_http_target(spec.provider_id, spec.base_url, spec.api_model, api_key)
    reasoning = model_reasoning_contract(
        api_model, transport=transport, declared=spec.reasoning_capabilities,
    )
    # Existing documented families, centralized here instead of optimistic adapter defaults.
    model = api_model.lower()
    vision: bool | None = None
    tools: bool | None = None
    if model == "deepseek-flash" or model == "deepseek-v4.1-flash" or model.startswith("deepseek-v4.1-flash-"):
        vision, tools = True, True
    elif re.match(r"deepseek-(?:chat|reasoner|v[34](?:[.-]|$))", model):
        vision, tools = False, True
    elif re.match(r"deepseek-vl", model):
        vision = True
    elif re.match(r"glm-[\d.]", model):
        vision, tools = bool(re.match(r"glm-[\d.]+v\b", model)), True
    elif re.match(r"(?:kimi-k(?:2\.[67]|3)(?:-|$)|gpt-4o(?:-|$)|claude-(?:3|sonnet|opus|haiku)-|gemini-2\.5-)", model):
        vision, tools = True, True
    if any(item in spec.capabilities for item in ("text", "image", "audio", "video")):
        vision = "image" in spec.capabilities
    if spec.capabilities:
        if "tools" in spec.capabilities:
            tools = True
        elif "no_tools" in spec.capabilities:
            tools = False
    return ModelCapabilities(api_model, transport, reasoning, vision, tools, "configured" if spec.capabilities else
                             "model_profile" if vision is not None or tools is not None else "unknown")


def reasoning_request_fields(
    *,
    api_model: str,
    reasoning: str,
    reasoning_effort: str,
    transport: str = "chat_completions",
    declared: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build only controls accepted by the selected model family."""
    contract = model_reasoning_contract(api_model, transport=transport, declared=declared)
    fields: dict[str, Any] = {}
    if transport != "chat_completions" and declared and (
        declared.get("toggle_supported") or declared.get("efforts_supported")
    ):
        raise ModelCapabilityError("当前协议不支持声明的思考参数，请清除连接能力声明")
    if reasoning not in {"", "enabled", "disabled"}:
        raise ModelCapabilityError("思考开关必须为默认、enabled 或 disabled")
    if reasoning and not contract.toggle_supported:
        raise ModelCapabilityError(f"{api_model} 当前连接不支持思考开关；{contract.note}")
    if contract.toggle_supported and reasoning in {"enabled", "disabled"}:
        fields["thinking"] = {"type": reasoning}
    normalized_effort = reasoning_effort.strip().lower() if declared else normalize_reasoning_effort(api_model, reasoning_effort)
    if (normalized_effort
            and normalized_effort not in contract.efforts_supported):
        raise ModelCapabilityError(
            f"{api_model} 不支持思考档位 {normalized_effort}；"
            f"请选择默认或 {' / '.join(contract.efforts_supported)}。"
        )
    if _is_deepseek_v4(api_model) and reasoning == "disabled":
        # Sending a non-none effort also enables thinking on DeepSeek. Preserve
        # the explicit off switch; the saved effort is reusable when re-enabled.
        return fields
    if normalized_effort in contract.efforts_supported:
        fields["reasoning_effort"] = normalized_effort
    return fields
