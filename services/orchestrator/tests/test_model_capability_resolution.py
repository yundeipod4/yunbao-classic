from dataclasses import replace
from unittest.mock import patch

import pytest

from src.llm.router import ModelSpec
from src.llm.model_request_policy import model_reasoning_contract, reasoning_request_fields


def test_unknown_model_does_not_advertise_generic_controls():
    contract = model_reasoning_contract("unlisted-proxy-model")
    assert not contract.toggle_supported
    assert contract.efforts_supported == ()
    with pytest.raises(ValueError, match="未确认|不支持"):
        reasoning_request_fields(api_model="unlisted-proxy-model", reasoning="", reasoning_effort="high")


def test_legacy_glm_effort_cannot_be_silently_dropped():
    with pytest.raises(ValueError, match="不支持思考档位"):
        reasoning_request_fields(api_model="glm-5.2", reasoning="", reasoning_effort="max")


def test_explicit_connection_declaration_is_not_global():
    from src.llm.model_request_policy import resolve_model_capabilities
    spec = ModelSpec("a", "custom", "custom", "unlisted-proxy-model", "https://a.test/v1",
                     reasoning_capabilities={"toggle_supported": False, "efforts_supported": ["low", "high"]},
                     capabilities=("text", "image", "tools"))
    result = resolve_model_capabilities(spec)
    assert result.reasoning.efforts_supported == ("low", "high")
    assert result.reasoning.source == "configured"
    assert result.vision is True and result.tools is True
    other = resolve_model_capabilities(replace(spec, base_url="https://b.test/v1", reasoning_capabilities={}, capabilities=()))
    assert other.reasoning.efforts_supported == ()
    assert other.vision is None and other.tools is None


def test_native_protocol_cannot_advertise_unimplemented_effort():
    from src.llm.model_request_policy import resolve_model_capabilities
    spec = ModelSpec("a", "native", "anthropic", "claude-test", "https://api.anthropic.com/v1")
    with patch("src.llm.model_request_policy.resolve_http_target", return_value=("anthropic_messages", spec.base_url, spec.api_model, "")):
        result = resolve_model_capabilities(spec)
    assert not result.reasoning.toggle_supported
    assert result.reasoning.efforts_supported == ()


def test_stale_native_declaration_remains_readable_but_cannot_be_sent():
    declaration = {"toggle_supported": True, "efforts_supported": ["high"]}
    assert not model_reasoning_contract("claude-test", transport="anthropic_messages", declared=declaration).toggle_supported
    with pytest.raises(ValueError, match="清除连接能力声明"):
        reasoning_request_fields(api_model="claude-test", transport="anthropic_messages",
                                 declared=declaration, reasoning="", reasoning_effort="")


def test_tool_declaration_does_not_override_image_profile():
    from src.llm.model_request_policy import resolve_model_capabilities
    spec = ModelSpec("a", "custom", "custom", "kimi-k3", "https://a.test/v1", capabilities=("no_tools",))
    result = resolve_model_capabilities(spec)
    assert result.vision is True
    assert result.tools is False


def test_runtime_consumers_preserve_unknown_and_explicit_capabilities():
    from src.adapters.ollama_adapter import model_supports_tool_calling, model_supports_vision
    spec = ModelSpec("a", "custom", "custom", "unlisted-model", "https://a.test/v1")
    assert model_supports_vision(spec) is None
    assert model_supports_tool_calling(spec) is None
    declared = replace(spec, capabilities=("image", "tools"))
    assert model_supports_vision(declared) is True
    assert model_supports_tool_calling(declared) is True
    assert model_supports_tool_calling(replace(spec, capabilities=("no_tools",))) is False


def test_missing_local_metadata_is_unknown_and_explicit_config_still_works(monkeypatch):
    from src.adapters.ollama_adapter import model_supports_tool_calling, model_supports_vision
    monkeypatch.setattr("src.adapters.ollama_adapter._fetch_ollama_tags", lambda: [{"name": "local"}])
    spec = ModelSpec("a", "local", "ollama", "local", "http://localhost:11434")
    assert model_supports_vision(spec) is None
    assert model_supports_tool_calling(spec) is None
    declared = replace(spec, capabilities=("image", "tools"))
    assert model_supports_vision(declared) is True
    assert model_supports_tool_calling(declared) is True


def test_unknown_tools_cannot_silently_become_an_agent_answer(monkeypatch):
    from src.llm.router import LLMProviderRouter
    from src.mcp_react import run_mcp_react_loop
    spec = ModelSpec("a", "custom", "custom", "unlisted-model", "https://a.test/v1")
    def must_not_send(**kwargs):
        pytest.fail("unknown tool capability must be resolved before execution")
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id, _chat=must_not_send)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    with pytest.raises(RuntimeError, match="工具调用能力未确认"):
        run_mcp_react_loop(messages=[{"role": "user", "content": "inspect"}], servers=[{"id": "fixture"}])


@pytest.mark.parametrize("declaration", [[], "invalid", {"toggle_supported": "true", "efforts_supported": []}])
def test_invalid_declaration_rejected(declaration):
    from src.llm.model_request_policy import validate_reasoning_capabilities
    with pytest.raises(ValueError):
        validate_reasoning_capabilities(declaration)


@pytest.mark.parametrize("asynchronous", [False, True])
def test_native_selected_effort_is_not_silently_dropped(asynchronous):
    import asyncio
    from src.llm.http_complete import http_chat_complete, async_http_chat_complete
    kwargs = dict(provider_id="anthropic", base_url="https://api.anthropic.com/v1",
                  api_model="claude-test", api_key="test", messages=[], reasoning_effort="high")
    with patch("src.llm.http_complete._http_target", return_value=("anthropic_messages", kwargs["base_url"], "claude-test", "test")), \
         patch("src.llm.http_complete._anthropic_chat", return_value="must not send"), \
         patch("src.llm.http_complete._async_post_json", return_value={"content": [{"type": "text", "text": "must not send"}]}):
        with pytest.raises(ValueError, match="未确认|不支持"):
            if asynchronous:
                asyncio.run(async_http_chat_complete(**kwargs))
            else:
                http_chat_complete(**kwargs)


@pytest.mark.parametrize("asynchronous", [False, True])
def test_declared_controls_reach_both_transports(asynchronous):
    import asyncio
    from src.llm.http_complete import http_chat_complete, async_http_chat_complete
    declared = {"toggle_supported": False, "efforts_supported": ["medium"]}
    kwargs = dict(provider_id="custom", base_url="https://fixture.invalid/v1", api_key="",
                  api_model="deepseek-v4-pro-0813", messages=[], reasoning_effort="medium",
                  reasoning_capabilities=declared)
    result = {"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}]}
    with patch("src.llm.http_complete._post_openai_stream", return_value=result) as sync, \
         patch("src.llm.http_complete._async_post_json", return_value=result) as async_post:
        if asynchronous:
            assert asyncio.run(async_http_chat_complete(**kwargs)) == "ok"
            body = async_post.call_args.args[2]
        else:
            assert http_chat_complete(**kwargs) == "ok"
            body = sync.call_args.args[2]
    # The connection declaration overrides the family's legacy medium->high alias.
    assert body["reasoning_effort"] == "medium"
