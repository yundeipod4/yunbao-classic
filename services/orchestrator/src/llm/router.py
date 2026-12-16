"""LLM Provider Router — D4 default Agnes 2.0 Flash, switchable per provider keys (M1-08)."""

from __future__ import annotations

import os
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from copy import deepcopy
from dataclasses import asdict, dataclass, field, replace
from threading import RLock
from typing import TYPE_CHECKING, Any, Awaitable, Callable, Literal, Protocol

if TYPE_CHECKING:
    from src.llm.model_interrupt import ModelRequestInterrupt

ProviderId = Literal[
    "deepseek", "openai", "anthropic", "google", "ollama", "agnes", "opencode", "custom"
]
ModelKind = Literal["chat", "image", "video"]

DEFAULT_MODEL_ID = "opencode-deepseek-v4-flash-free"  # 云宝工作台默认引擎=opencode(OpenCode Zen 零配置)，替换 Agnes
ENV_KEY_PREFIX = "CLUTCH_"


class MissingModelCredentialError(RuntimeError):
    """The selected provider needs a credential from its existing owner."""


class ModelCredentialEndpointChangedError(MissingModelCredentialError):
    """A frozen request no longer targets the service authorized for this credential."""


@dataclass(frozen=True)
class ModelSpec:
    id: str
    name: str
    provider_id: ProviderId
    api_model: str
    base_url: str
    model_kind: ModelKind = "chat"
    image_backend: str = ""
    video_backend: str = ""
    # 云宝定制（#36）：思考开关（GLM thinking 二态；""=不传参跟随网关默认）+ 输出上限覆盖（0=模型默认）
    reasoning: str = ""
    # Empty follows the connection default. Legal values and transport encoding
    # come from model_request_policy; unsupported explicit choices are rejected.
    reasoning_effort: str = ""
    max_output_tokens: int = 0
    # 云宝定制（#73）：上下文窗口手动覆盖（0=自动：models.dev → 家族兜底表），中转/自部署校正入口
    context_window: int = 0
    # 云宝定制（多模态拍板 2026-07-21）：用户显式声明的输入能力集（text/image/video/audio…）。
    # 空=未声明；有效能力由 model_request_policy 和协议元数据解析。
    capabilities: tuple[str, ...] = ()
    # Per-connection declaration; {} uses the central profile, not a generic fallback.
    reasoning_capabilities: dict[str, Any] = field(default_factory=dict)
    # Accepted expert allocation, captured with the existing execution model.
    # None preserves ordinary requests and historical execution semantics.
    execution_output_budget: dict[str, Any] | None = None


_execution_model: ContextVar[tuple[str, dict[str, Any]] | None] = ContextVar(
    "execution_model", default=None,
)


def capture_execution_model(spec: ModelSpec) -> dict[str, Any]:
    """Capture ModelSpec fields only; credentials remain owned by the router."""
    return asdict(spec)


@contextmanager
def model_execution_scope(model_id: str, options: dict[str, Any] | None) -> Iterator[None]:
    """Bind one execution without mutating shared connection configuration."""
    if options is None:
        yield
        return
    if "id" in options and options["id"] != model_id:
        raise ValueError("Accepted model must retain the exact configuration ID")
    token = _execution_model.set((model_id, deepcopy(options)))
    try:
        yield
    finally:
        _execution_model.reset(token)


BUILTIN_MODELS: dict[str, ModelSpec] = {
    "deepseek-v4pro": ModelSpec(
        id="deepseek-v4pro",
        name="DeepSeek V4 Pro",
        provider_id="deepseek",
        api_model="deepseek-chat",
        base_url="https://api.deepseek.com",
    ),
    "claude-3-7-sonnet": ModelSpec(
        id="claude-3-7-sonnet",
        name="Claude 3.7 Sonnet",
        provider_id="anthropic",
        api_model="claude-3-7-sonnet-latest",
        base_url="https://api.anthropic.com/v1",
    ),
    "gpt-4o": ModelSpec(
        id="gpt-4o",
        name="GPT-4o",
        provider_id="openai",
        api_model="gpt-4o",
        base_url="https://api.openai.com/v1",
    ),
    "gemini-2.5-flash": ModelSpec(
        id="gemini-2.5-flash",
        name="Gemini 2.5 Flash",
        provider_id="google",
        api_model="gemini-2.5-flash",
        base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
    ),
    "qwen2.5vl-7b": ModelSpec(
        id="qwen2.5vl-7b",
        name="Qwen 2.5 VL 7B (Ollama)",
        provider_id="ollama",
        api_model="qwen2.5vl:7b",
        base_url="http://localhost:11434/v1",
    ),
    # Legacy id kept so existing models.json selections keep working.
    "qwen2.5-coder-7b": ModelSpec(
        id="qwen2.5-coder-7b",
        name="Qwen 2.5 VL 7B (Ollama)",
        provider_id="ollama",
        api_model="qwen2.5vl:7b",
        base_url="http://localhost:11434/v1",
    ),
    "agnes-2.0-flash": ModelSpec(
        id="agnes-2.0-flash",
        name="Agnes 2.0 Flash",
        provider_id="agnes",
        api_model="agnes-2.0-flash",
        base_url="https://apihub.agnes-ai.com/v1",
    ),
    # OpenCode Zen free models — https://opencode.ai/docs/zen
    "opencode-deepseek-v4-flash-free": ModelSpec(
        id="opencode-deepseek-v4-flash-free",
        name="DeepSeek V4 Flash Free (OpenCode Zen)",
        provider_id="opencode",
        api_model="deepseek-v4-flash-free",
        base_url="https://opencode.ai/zen/v1",
    ),
    "opencode-big-pickle": ModelSpec(
        id="opencode-big-pickle",
        name="Big Pickle Free (OpenCode Zen)",
        provider_id="opencode",
        api_model="big-pickle",
        base_url="https://opencode.ai/zen/v1",
    ),
    "opencode-mimo-v2.5-free": ModelSpec(
        id="opencode-mimo-v2.5-free",
        name="MiMo-V2.5 Free (OpenCode Zen)",
        provider_id="opencode",
        api_model="mimo-v2.5-free",
        base_url="https://opencode.ai/zen/v1",
    ),
    "opencode-north-mini-code-free": ModelSpec(
        id="opencode-north-mini-code-free",
        name="North Mini Code Free (OpenCode Zen)",
        provider_id="opencode",
        api_model="north-mini-code-free",
        base_url="https://opencode.ai/zen/v1",
    ),
    "opencode-nemotron-3-ultra-free": ModelSpec(
        id="opencode-nemotron-3-ultra-free",
        name="Nemotron 3 Ultra Free (OpenCode Zen)",
        provider_id="opencode",
        api_model="nemotron-3-ultra-free",
        base_url="https://opencode.ai/zen/v1",
    ),
    "agnes-image-2.1-flash": ModelSpec(
        id="agnes-image-2.1-flash",
        name="Agnes Image 2.1 Flash",
        provider_id="agnes",
        api_model="agnes-image-2.1-flash",
        base_url="https://apihub.agnes-ai.com",
        model_kind="image",
        image_backend="agnes",
    ),
    "agnes-video-v2.0": ModelSpec(
        id="agnes-video-v2.0",
        name="Agnes Video V2.0",
        provider_id="agnes",
        api_model="agnes-video-v2.0",
        base_url="https://apihub.agnes-ai.com",
        model_kind="video",
        video_backend="agnes",
    ),
}


class CompletionFn(Protocol):
    def __call__(
        self, *, base_url: str, api_model: str, api_key: str, prompt: str
    ) -> str: ...


class ChatFn(Protocol):
    def __call__(
        self,
        *,
        provider_id: ProviderId,
        base_url: str,
        api_model: str,
        api_key: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | None = None,
    ) -> dict[str, Any] | str: ...


def extract_content(result: object) -> str:
    """Extract user-visible text without stringifying structured model payloads."""
    if isinstance(result, str):
        return result.strip()
    if not isinstance(result, dict):
        return ""

    content = result.get("content")
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        joined = "\n".join(part.strip() for part in parts if part.strip())
        if joined:
            return joined

    message = result.get("message")
    if isinstance(message, dict):
        text = extract_content(message)
        if text:
            return text

    choices = result.get("choices")
    if isinstance(choices, list) and choices:
        first = choices[0]
        if isinstance(first, dict):
            text = extract_content(first.get("message", first))
            if text:
                return text

    text = result.get("text")
    return text.strip() if isinstance(text, str) else ""


def _env_key_for(provider_id: ProviderId) -> str:
    return f"{ENV_KEY_PREFIX}{provider_id.upper()}_API_KEY"


def model_requires_api_key(provider_id: ProviderId, api_model: str) -> bool:
    """Return the Runtime-owned credential requirement for one provider model."""
    if provider_id == "ollama":
        return False
    if provider_id == "opencode" and api_model.endswith("-free"):
        return False
    return True


@dataclass
class LLMProviderRouter:
    """Route LLM calls to the active model's provider; keys stored per provider."""

    _models: dict[str, ModelSpec] = field(default_factory=lambda: dict(BUILTIN_MODELS))
    _api_keys: dict[ProviderId, str] = field(default_factory=dict)
    _active_model_id: str = DEFAULT_MODEL_ID
    _complete: CompletionFn | None = None
    _chat: ChatFn | None = None
    _async_chat: Callable[..., Awaitable[dict[str, Any] | str]] | None = None
    _credential_defaults: dict[ProviderId, tuple[ModelSpec, Callable[[str], ModelSpec]]] = field(default_factory=dict)

    _connection_lock: RLock = field(default_factory=RLock, repr=False, compare=False)

    @property
    def active_model_id(self) -> str:
        return self._active_model_id

    def register_model(self, spec: ModelSpec, *, api_key: str | None = None) -> None:
        # Publish endpoint and credential together, including a gateway alias update.
        with self._connection_lock:
            if api_key:
                self.set_api_key(spec.provider_id, api_key)
            self._models[spec.id] = spec

    def list_models(self) -> list[ModelSpec]:
        return list(self._models.values())

    def set_active_model(self, model_id: str) -> None:
        if model_id not in self._models:
            raise KeyError(f"Unknown model: {model_id}")
        self._active_model_id = model_id

    def get_active_model(self) -> ModelSpec:
        return self.resolve_model_spec()

    def bind_credential_default(self, builtin: ModelSpec, resolve: Callable[[str], ModelSpec]) -> None:
        """Install a credential source's resolver for its built-in model."""
        self._credential_defaults[builtin.provider_id] = (builtin, resolve)
        self._refresh_credential_default(builtin.provider_id, self.get_api_key(builtin.provider_id) or "")

    def _refresh_credential_default(self, provider_id: ProviderId, api_key: str) -> None:
        binding = self._credential_defaults.get(provider_id)
        if binding is None:
            return
        prior, resolve = binding
        current = self._models.get(prior.id)
        if current and (current.base_url, current.api_model) == (prior.base_url, prior.api_model):
            updated = resolve(api_key)
            self.register_model(replace(current, name=updated.name, base_url=updated.base_url,
                                        api_model=updated.api_model))
            self._credential_defaults[provider_id] = (updated, resolve)

    def set_api_key(self, provider_id: ProviderId, api_key: str) -> None:
        with self._connection_lock:
            if self.get_api_key(provider_id) != api_key:
                self._refresh_credential_default(provider_id, api_key)
            self._api_keys[provider_id] = api_key

    def get_api_key(self, provider_id: ProviderId) -> str | None:
        if provider_id in self._api_keys:
            return self._api_keys[provider_id]
        env_key = os.environ.get(_env_key_for(provider_id))
        if env_key:
            return env_key
        # Legacy: Agnes keys were stored under custom before agnes provider existed.
        if provider_id == "agnes":
            legacy = self._api_keys.get("custom") or os.environ.get(_env_key_for("custom"))
            if legacy:
                return legacy
        return None

    def resolve_model_spec(self, model_id: str | None = None) -> ModelSpec:
        bound = _execution_model.get()
        selected = model_id or (bound[0] if bound else self._active_model_id)
        if bound is not None and bound[0] == selected and "id" in bound[1]:
            fields = deepcopy(bound[1])
            fields["capabilities"] = tuple(fields["capabilities"])
            spec = ModelSpec(**fields)
        else:
            spec = self._models[selected]
            if bound is not None and bound[0] == selected:
                # Read-only compatibility for already persisted SOP contexts
                # that captured reasoning only. New executions store ModelSpec.
                spec = replace(spec, **bound[1])
        return spec

    def resolve_for_model(self, model_id: str | None = None) -> tuple[ModelSpec, str | None]:
        spec = self.resolve_model_spec(model_id)
        return spec, self.api_key_for_model(spec)

    def api_key_for_model(self, spec: ModelSpec) -> str | None:
        with self._connection_lock:
            key = self.get_api_key(spec.provider_id)
            current = self._models.get(spec.id)
            if key and current and (spec.provider_id, spec.base_url) != (current.provider_id, current.base_url):
                raise ModelCredentialEndpointChangedError(
                    "模型服务地址或提供商已更改，旧任务无法使用当前凭据。"
                )
            return key

    def require_api_key(
        self, provider_id: ProviderId, api_key: str | None, *, api_model: str = ""
    ) -> str:
        if api_key:
            return api_key
        if not model_requires_api_key(provider_id, api_model):
            return ""
        raise MissingModelCredentialError(f"No API key configured for provider {provider_id!r}")

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        model_id: str | None = None,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | None = None,
        reasoning_effort: str | None = None,
        on_text_delta: Callable[[str], None] | None = None,
        on_reasoning_delta: Callable[[str], None] | None = None,
        model_interrupt: ModelRequestInterrupt | None = None,
        allow_steer: bool = False,
    ) -> dict[str, Any] | str:
        request = self._model_request(model_id)
        if reasoning_effort is not None:
            request["reasoning_effort"] = reasoning_effort
        if self._chat is None:
            raise RuntimeError("No chat backend configured")
        if on_text_delta is not None:
            request["on_text_delta"] = on_text_delta
        if on_reasoning_delta is not None:
            request["on_reasoning_delta"] = on_reasoning_delta
        if model_interrupt is not None:
            import asyncio

            from src.llm.context_usage import record_context_usage, take_context_tokens

            async_chat = self._async_chat
            assert async_chat is not None
            take_context_tokens()

            async def receive():
                result = await model_interrupt.request(
                    lambda on_tool_call: async_chat(
                        messages=messages, tools=tools, tool_choice=tool_choice,
                        on_tool_call=on_tool_call, **request,
                    ),
                    allow_steer=allow_steer,
                )
                return result, take_context_tokens()

            # This runs on the existing ReAct worker. Its bounded lifecycle
            # queue may block; the ASGI loop must remain free to consume it.
            result, context_tokens = asyncio.run(receive())
            if context_tokens is not None:
                record_context_usage({"usage": {"prompt_tokens": context_tokens}})
        else:
            result = self._chat(messages=messages, tools=tools, tool_choice=tool_choice, **request)
        # 纯文本回复才剥 reasoning/<think>（dict 是 tool_calls 决策轮，不能碰）。
        # 内置 LLM 的唯一出口，一处覆盖 route_engine 与 mcp_react ReAct 两条路径；
        # CLI agent 不走此方法，天然不受影响。修 </think> 泄漏进正文（用户实测）。
        if isinstance(result, str):
            from src.reasoning_filter import strip_reasoning_content

            return strip_reasoning_content(result)
        return result

    def _model_request(self, model_id: str | None) -> dict[str, Any]:
        spec, api_key = self.resolve_for_model(model_id)
        key = self.require_api_key(spec.provider_id, api_key, api_model=spec.api_model)
        request: dict[str, Any] = dict(
            provider_id=spec.provider_id, base_url=spec.base_url,
            api_model=spec.api_model, api_key=key,
        )
        if spec.reasoning:
            request["reasoning"] = spec.reasoning
        if spec.reasoning_effort:
            request["reasoning_effort"] = spec.reasoning_effort
        if spec.max_output_tokens:
            request["max_tokens"] = spec.max_output_tokens
        if spec.context_window:
            request["context_window"] = spec.context_window
        if spec.reasoning_capabilities:
            request["reasoning_capabilities"] = spec.reasoning_capabilities
        if spec.execution_output_budget is not None:
            request["execution_output_budget"] = spec.execution_output_budget
        return request

    async def chat_readonly_async(
        self, messages: list[dict[str, Any]], *, model_id: str, prefer_json: bool = False,
    ) -> str:
        """Explicit configured model, no tool capability and no synchronous fallback."""
        if not model_id:
            raise RuntimeError("Read-only completion requires an explicit model")
        request = self._model_request(model_id)
        if prefer_json:
            request["prefer_json"] = True
        if self._async_chat is None:
            raise RuntimeError("No async chat backend configured")
        from src.reasoning_filter import strip_reasoning_content

        # Keep receiving the original stream even without visible deltas.
        return strip_reasoning_content(await self._async_chat(messages=messages, stream=True, **request))

    async def chat_readonly_stream_async(
        self, messages: list[dict[str, Any]], *,
        on_text_delta: Callable[[str], None],
        on_reasoning_delta: Callable[[str], None],
    ) -> str:
        """Ephemeral side chat keeps the configured active-model policy."""
        request = self._model_request(None)
        if self._async_chat is None:
            raise RuntimeError("No async chat backend configured")
        from src.reasoning_filter import strip_reasoning_content

        return strip_reasoning_content(await self._async_chat(
            messages=messages, on_text_delta=on_text_delta,
            on_reasoning_delta=on_reasoning_delta, **request,
        ))

    def complete(
        self, prompt: str, *, model_id: str | None = None
    ) -> dict[str, Any] | str:
        if self._chat is not None:
            return self.chat([{"role": "user", "content": prompt}], model_id=model_id)
        spec, api_key = self.resolve_for_model(model_id)
        key = self.require_api_key(spec.provider_id, api_key, api_model=spec.api_model)
        if self._complete is None:
            raise RuntimeError("No completion backend configured")
        return self._complete(
            base_url=spec.base_url, api_model=spec.api_model, api_key=key, prompt=prompt
        )

    @staticmethod
    def extract_content(result: object) -> str:
        return extract_content(result)

    def as_route_suggester(self) -> Callable[[dict[str, Any], str, dict[str, Any]], str]:
        """Adapter for orchestrator routing LLM fallback (M1-04)."""

        def suggest(workflow: dict[str, Any], source: str, state: dict[str, Any]) -> str:
            edges = [edge for edge in workflow["edges"] if edge["source"] == source]
            options = [
                edge["data"]["when"]
                for edge in edges
                if edge.get("data", {}).get("when")
            ]
            if not options:
                return "passed"
            prompt = (
                f"Routing decision for workflow node {source!r}. "
                f"State keys: {sorted(state.keys())}. "
                f"Pick one branch: {options}. Reply with only the branch key."
            )
            choice = extract_content(self.complete(prompt)).strip('"')
            return choice if choice in options else options[0]

        return suggest
