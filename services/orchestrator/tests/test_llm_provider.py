"""M1-08 — LLM Provider Router tests."""

from __future__ import annotations

import pytest

from src.llm import DEFAULT_MODEL_ID, LLMProviderRouter, ModelSpec, extract_content
from src.llm.model_request_policy import resolve_runtime_connection
from src.orchestrator.routing import route_next


def _runtime_connection_router() -> LLMProviderRouter:
    router = LLMProviderRouter(_models={})
    for model_id in ("lead-connection", "builder-connection"):
        router.register_model(ModelSpec(
            id=model_id, name="Same visible model", provider_id="custom",
            api_model="kimi-k3", base_url=f"http://{model_id}.invalid/v1",
            capabilities=("text", "tools"),
        ))
    router.set_active_model("lead-connection")
    router.set_api_key("custom", "TEST_RUNTIME_CREDENTIAL")
    return router


def test_runtime_connections_keep_configuration_identity_and_do_not_switch_active():
    router = _runtime_connection_router()
    lead = resolve_runtime_connection(router, "lead-connection")
    builder = resolve_runtime_connection(router, "builder-connection")

    assert lead.model.id == "lead-connection"
    assert builder.model.id == "builder-connection"
    assert lead.model.provider_id == builder.model.provider_id == "custom"
    assert lead.api_model == builder.api_model == "kimi-k3"
    assert lead.base_url != builder.base_url
    assert lead.transport == builder.transport == "chat_completions"
    assert router.active_model_id == "lead-connection"
    assert "TEST_RUNTIME_CREDENTIAL" not in repr(builder)


@pytest.mark.parametrize("model_id", [None, "", " ", "unknown-connection", "kimi-k3"])
def test_runtime_connection_requires_an_exact_selection_without_active_fallback(model_id):
    router = _runtime_connection_router()
    with pytest.raises((ValueError, KeyError)):
        resolve_runtime_connection(router, model_id)


def test_runtime_connection_uses_existing_credential_resolver_only_on_execution(monkeypatch):
    router = _runtime_connection_router()
    lookups = []
    monkeypatch.setattr(router, "get_api_key", lambda provider: lookups.append(provider) or "TEST_LATE_KEY")
    assert len(router.list_models()) == 2
    assert lookups == []

    connection = resolve_runtime_connection(router, "builder-connection")
    assert lookups == ["custom"]
    assert connection.api_key == "TEST_LATE_KEY"
    assert "TEST_LATE_KEY" not in repr(connection)


def test_runtime_connection_preserves_normalized_transport_model_and_credential(monkeypatch):
    router = _runtime_connection_router()
    calls = []

    def normalize(provider, base_url, api_model, api_key):
        calls.append((provider, base_url, api_model, api_key))
        return "anthropic_messages", "http://resolved.invalid/v1", "resolved-model", "TEST_NORMALIZED_KEY"

    monkeypatch.setattr("src.llm.model_request_policy.resolve_http_target", normalize)
    connection = resolve_runtime_connection(router, "builder-connection")
    assert len(calls) == 1
    assert connection.transport == "anthropic_messages"
    assert connection.base_url == "http://resolved.invalid/v1"
    assert connection.api_model == "resolved-model"
    assert connection.api_key == "TEST_NORMALIZED_KEY"
    assert connection.model.api_model == "kimi-k3"
    assert "TEST_NORMALIZED_KEY" not in repr(connection)


def test_runtime_connection_captures_existing_member_reasoning_scope_without_mutating_config():
    from dataclasses import replace
    from src.llm.router import model_execution_scope

    router = _runtime_connection_router()
    declared = {"toggle_supported": True, "efforts_supported": ["low", "high"]}
    with model_execution_scope("builder-connection", {
        "reasoning": "enabled", "reasoning_effort": "low", "reasoning_capabilities": declared,
    }):
        connection = resolve_runtime_connection(router, "builder-connection")
        lead = resolve_runtime_connection(router, "lead-connection")
    declared["efforts_supported"].append("max")
    router.register_model(replace(router._models["builder-connection"], reasoning_effort="high"))

    assert connection.model.reasoning == "enabled"
    assert connection.model.reasoning_effort == "low"
    assert connection.model.reasoning_capabilities["efforts_supported"] == ["low", "high"]
    assert lead.model.reasoning_effort == ""
    assert resolve_runtime_connection(router, "builder-connection").model.reasoning_effort == "high"


@pytest.mark.parametrize("model_kind", ["image", "video"])
def test_runtime_connection_rejects_non_generation_models_before_credential_resolution(monkeypatch, model_kind):
    from dataclasses import replace

    router = _runtime_connection_router()
    router.register_model(replace(router._models["builder-connection"], model_kind=model_kind))
    monkeypatch.setattr(router, "get_api_key", lambda _: pytest.fail("Non-chat model resolved credentials"))
    with pytest.raises(ValueError, match="chat"):
        resolve_runtime_connection(router, "builder-connection")


def test_runtime_connection_reports_missing_credentials_without_model_fallback(monkeypatch):
    router = _runtime_connection_router()
    monkeypatch.setattr(router, "get_api_key", lambda _: None)
    with pytest.raises(RuntimeError, match="No API key configured"):
        resolve_runtime_connection(router, "builder-connection")


@pytest.mark.parametrize("model_id", ["opencode-deepseek-v4-flash-free", "qwen2.5vl-7b"])
def test_runtime_connection_preserves_existing_keyless_model_routes(monkeypatch, model_id):
    router = LLMProviderRouter()
    monkeypatch.setattr(router, "get_api_key", lambda _: None)
    connection = resolve_runtime_connection(router, model_id)
    assert connection.api_key == ""
    assert connection.transport == "chat_completions"
    assert connection.model.id == model_id
    if model_id == "qwen2.5vl-7b":
        assert connection.base_url == "http://localhost:11434/v1"


def test_scoped_reasoning_uses_snapshot_not_shared_model_settings():
    from dataclasses import replace
    from src.llm.router import capture_execution_model, model_execution_scope

    router = LLMProviderRouter()
    original = replace(router.get_active_model(), reasoning="enabled", reasoning_effort="high",
                       reasoning_capabilities={"supported_efforts": ["low", "high"]})
    router.register_model(original)
    captured = capture_execution_model(original)
    requests = []
    router._chat = lambda **kwargs: requests.append(kwargs) or "done"
    router.register_model(replace(original, reasoning="disabled", reasoning_effort="low"))
    original.reasoning_capabilities["supported_efforts"].append("max")

    with model_execution_scope(original.id, captured):
        router.chat([], model_id=original.id)
        assert requests[-1]["reasoning"] == "enabled"
        assert requests[-1]["reasoning_effort"] == "high"
        assert requests[-1]["reasoning_capabilities"]["supported_efforts"] == ["low", "high"]
        router.chat([], model_id=original.id, reasoning_effort="low")
        assert requests[-1]["reasoning_effort"] == "low"
        other, _ = router.resolve_for_model("gpt-4o")
        assert other == router._models["gpt-4o"]
    router.chat([], model_id=original.id)
    assert requests[-1]["reasoning"] == "disabled"


@pytest.mark.asyncio
async def test_reasoning_scopes_do_not_leak_between_async_calls_or_worker_threads():
    import asyncio
    from src.llm.router import model_execution_scope

    router = LLMProviderRouter()
    model_id = router.active_model_id

    async def request(effort):
        with model_execution_scope(model_id, {"reasoning": "", "reasoning_effort": effort,
                                             "reasoning_capabilities": {}}):
            await asyncio.sleep(0)
            return await asyncio.to_thread(lambda: router.resolve_for_model(model_id)[0].reasoning_effort)

    assert await asyncio.gather(request("high"), request("low")) == ["high", "low"]
    assert router.resolve_for_model(model_id)[0].reasoning_effort == ""


def test_default_model_is_opencode_deepseek_free() -> None:
    router = LLMProviderRouter()
    assert router.active_model_id == DEFAULT_MODEL_ID
    model = router.get_active_model()
    assert model.name == "DeepSeek V4 Flash Free (OpenCode Zen)"
    assert model.provider_id == "opencode"


def test_switch_active_model() -> None:
    router = LLMProviderRouter()
    router.set_active_model("claude-3-7-sonnet")
    assert router.get_active_model().provider_id == "anthropic"


def test_api_keys_stored_per_provider() -> None:
    router = LLMProviderRouter()
    router.set_api_key("deepseek", "sk-ds")
    router.set_api_key("anthropic", "sk-ant")
    assert router.get_api_key("deepseek") == "sk-ds"
    assert router.get_api_key("anthropic") == "sk-ant"
    assert router.get_api_key("openai") is None


def test_env_fallback_api_key(monkeypatch) -> None:
    monkeypatch.setenv("CLUTCH_DEEPSEEK_API_KEY", "from-env")
    router = LLMProviderRouter()
    assert router.get_api_key("deepseek") == "from-env"


def test_model_api_key_requirement_is_one_runtime_policy() -> None:
    from src.llm.router import model_requires_api_key

    assert model_requires_api_key("ollama", "qwen2.5vl:7b") is False
    assert model_requires_api_key("opencode", "deepseek-v4-flash-free") is False
    assert model_requires_api_key("opencode", "big-pickle") is True
    assert model_requires_api_key("custom", "glm-5.3") is True


def test_complete_uses_active_provider() -> None:
    calls: list[dict[str, str]] = []

    def fake_complete(**kwargs: str) -> str:
        calls.append(kwargs)
        return "ok"

    router = LLMProviderRouter()
    router._complete = fake_complete  # type: ignore[method-assign]

    assert router.complete("hello") == "ok"
    assert calls[0]["api_model"] == "deepseek-v4-flash-free"
    assert calls[0]["base_url"] == "https://opencode.ai/zen/v1"


def test_complete_after_model_switch() -> None:
    calls: list[str] = []

    def fake_complete(**kwargs: str) -> str:
        calls.append(kwargs["api_model"])
        return "ok"

    router = LLMProviderRouter()
    router.set_api_key("anthropic", "key-ant")
    router._complete = fake_complete  # type: ignore[method-assign]
    router.set_active_model("claude-3-7-sonnet")

    router.complete("route me")
    assert calls[-1] == "claude-3-7-sonnet-latest"


def test_chat_strips_reasoning_from_text_reply() -> None:
    # 内置 LLM 唯一出口：文本回复要剥 </think>（用户实测泄漏进正文）
    def fake_chat(**_kwargs):
        return "先查开发机列表：</think>当前账户下没有开发机"

    router = LLMProviderRouter()
    router._chat = fake_chat  # type: ignore[method-assign]

    assert router.chat([{"role": "user", "content": "hi"}]) == "当前账户下没有开发机"


def test_chat_preserves_tool_call_dict() -> None:
    # tool_calls 决策轮返回 dict，绝不能被 reasoning 剥离碰到
    payload = {"tool_calls": [{"id": "1", "function": {"name": "run_command"}}], "content": None}

    def fake_chat(**_kwargs):
        return payload

    router = LLMProviderRouter()
    router._chat = fake_chat  # type: ignore[method-assign]

    result = router.chat([{"role": "user", "content": "hi"}], tools=[{"type": "function"}])
    assert result is payload


def test_chat_forwards_required_tool_choice() -> None:
    captured: dict[str, object] = {}

    def fake_chat(**kwargs):
        captured.update(kwargs)
        return "ok"

    router = LLMProviderRouter()
    router._chat = fake_chat  # type: ignore[method-assign]

    assert router.chat(
        [{"role": "user", "content": "read README"}],
        tools=[{"type": "function"}],
        tool_choice="required",
    ) == "ok"
    assert captured["tool_choice"] == "required"


def test_chat_never_projects_context_window_as_output_budget() -> None:
    captured: dict[str, object] = {}

    def fake_chat(**kwargs):
        captured.update(kwargs)
        return "ok"

    router = LLMProviderRouter()
    router.register_model(
        ModelSpec(
            id="custom-glm-5-3",
            name="GLM 5.3",
            provider_id="custom",
            api_model="glm-5.3",
            base_url="https://gw.example.com/v1",
            context_window=1_024_000,
            max_output_tokens=0,
        )
    )
    router.set_api_key("custom", "sk-test")
    router._chat = fake_chat  # type: ignore[method-assign]

    assert router.chat(
        [{"role": "user", "content": "small request"}],
        model_id="custom-glm-5-3",
    ) == "ok"
    assert "max_tokens" not in captured
    # Internal context metadata reaches the HTTP budget owner, not the wire.
    assert captured["context_window"] == 1_024_000


def test_chat_forwards_provider_text_delta_callback() -> None:
    captured: dict[str, object] = {}
    deltas: list[str] = []

    def fake_chat(**kwargs):
        captured.update(kwargs)
        callback = kwargs["on_text_delta"]
        callback("real ")
        callback("chunk")
        return "real chunk"

    router = LLMProviderRouter()
    router._chat = fake_chat  # type: ignore[method-assign]
    callback = deltas.append

    assert router.chat(
        [{"role": "user", "content": "stream"}],
        on_text_delta=callback,
    ) == "real chunk"
    assert captured["on_text_delta"] is callback
    assert deltas == ["real ", "chunk"]


def test_chat_forwards_provider_reasoning_delta_callback() -> None:
    captured: dict[str, object] = {}
    reasoning: list[str] = []

    def fake_chat(**kwargs):
        captured.update(kwargs)
        callback = kwargs["on_reasoning_delta"]
        callback("inspect ")
        callback("owner")
        return "done"

    router = LLMProviderRouter()
    router._chat = fake_chat  # type: ignore[method-assign]
    callback = reasoning.append

    assert router.chat(
        [{"role": "user", "content": "stream reasoning"}],
        on_reasoning_delta=callback,
    ) == "done"
    assert captured["on_reasoning_delta"] is callback
    assert reasoning == ["inspect ", "owner"]


def test_extract_content_supports_provider_response_shapes() -> None:
    assert extract_content(" plain ") == "plain"
    assert extract_content({"content": " direct "}) == "direct"
    assert extract_content({"message": {"content": " nested "}}) == "nested"
    assert extract_content(
        {"choices": [{"message": {"content": " openai "}}]}
    ) == "openai"
    assert extract_content(
        {"content": [{"type": "text", "text": "one"}, {"text": "two"}]}
    ) == "one\ntwo"


def test_extract_content_never_stringifies_tool_payloads() -> None:
    assert extract_content({"tool_calls": [{"id": "call_1"}]}) == ""


def test_route_suggester_integrates_with_orchestrator() -> None:
    workflow = {
        "nodes": [{"id": "n1", "type": "check"}],
        "edges": [
            {"source": "n1", "target": "n2", "data": {"when": "passed"}},
            {"source": "n1", "target": "n3", "data": {"when": "failed"}},
        ],
    }
    state = {"check_result": "unknown_branch"}

    router = LLMProviderRouter()
    router.set_api_key("agnes", "key-agnes")
    router._complete = lambda **_kw: "failed"  # type: ignore[method-assign]

    target, method = route_next(
        workflow, "n1", state, llm_suggest=router.as_route_suggester()
    )
    assert method == "llm"
    assert target == "failed"


def test_route_suggester_extracts_structured_completion() -> None:
    router = LLMProviderRouter()
    router._chat = lambda **_kw: {"choices": [{"message": {"content": "failed"}}]}  # type: ignore[method-assign]
    workflow = {
        "nodes": [{"id": "n1", "type": "check"}],
        "edges": [
            {"source": "n1", "target": "n2", "data": {"when": "passed"}},
            {"source": "n1", "target": "n3", "data": {"when": "failed"}},
        ],
    }

    target, method = route_next(
        workflow,
        "n1",
        {"check_result": "unknown_branch"},
        llm_suggest=router.as_route_suggester(),
    )

    assert method == "llm"
    assert target == "failed"
