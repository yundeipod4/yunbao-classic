"""Configured budgets and model defaults must agree at real consumers."""

import asyncio
import json
from dataclasses import replace

import pytest

from src import task_notes_service as service, task_notes_store as store
from src.llm.http_complete import async_http_chat_complete, http_chat_complete
from src.llm.router import LLMProviderRouter, ModelSpec
from src.models_config import serialize_models_config
from src.task_notes import TaskNoteError
from test_http_complete_async import local_response
from test_task_note_experience_comparisons import setup_comparison
from test_task_note_experiences import extract_request, setup_record
from test_task_notes_service import request, router_for


@pytest.mark.parametrize("mode", ["chat", "readonly", "json"])
async def test_unknown_connection_does_not_invent_an_output_cap(monkeypatch, mode):
    from src.llm.model_request_policy import task_record_output_reserve

    monkeypatch.setattr("src.models_config.local_ollama_tags", lambda: [])
    async with local_response() as (url, _, _, calls):
        model = ModelSpec(id="unknown", name="Gateway", provider_id="custom",
                          api_model="kimi-k3", base_url=url, reasoning_effort="max")
        router = LLMProviderRouter(_chat=http_chat_complete, _async_chat=async_http_chat_complete)
        router.register_model(model)
        router.set_api_key("custom", "local-test")
        messages = [{"role": "user", "content": "Small request"}]
        if mode == "chat":
            result = await asyncio.to_thread(router.chat, messages, model_id=model.id)
        elif mode == "readonly":
            result = await router.chat_readonly_async(messages, model_id=model.id)
        else:
            result = await async_http_chat_complete(provider_id="custom", base_url=url,
                api_model=model.api_model, api_key="local-test", messages=messages,
                reasoning_effort=model.reasoning_effort)
        assert result == "记录结果"
        assert len(calls) == 1
        assert "max_tokens" not in calls[0][1]
        assert calls[0][1]["reasoning_effort"] == "max"
        projected = next(m for m in serialize_models_config(router)["models"] if m["id"] == model.id)
        assert projected["default_max_output_tokens"] is None
        assert projected["max_output_tokens"] == 0
        assert task_record_output_reserve(model) == 4096


@pytest.mark.parametrize("mode", ["chat", "readonly", "json"])
@pytest.mark.parametrize("api_model, configured, declared, expected", [
    ("kimi-k3", 0, False, 131072),
    ("kimi-k3-latest", 0, True, 131072),
    ("glm-5.3", 0, False, 131072),
    ("deepseek-v4-pro-0813", 0, False, 131072),
    ("deepseek-v4-flash", 0, False, 131072),
    ("kimi-k3", 4096, False, 4096),
    ("glm-5.3", 32768, False, 32768),
    ("unlisted-model", 0, False, 131072),
    ("deepseek-chat", 0, False, 131072),
])
async def test_default_budget_reaches_wire_and_model_projection(
    monkeypatch, mode, api_model, configured, declared, expected,
):
    monkeypatch.setattr("src.models_config.local_ollama_tags", lambda: [])
    async with local_response() as (url, _, _, calls):
        model = ModelSpec(
            id="selected", name="Selected", provider_id="custom", api_model=api_model,
            base_url=url, context_window=1_024_000, max_output_tokens=configured,
            reasoning_capabilities={"toggle_supported": False, "efforts_supported": ["max"]}
            if declared else {},
        )
        router = LLMProviderRouter()
        router.register_model(model)
        router.set_api_key("custom", "local-test")
        router._chat = http_chat_complete
        router._async_chat = async_http_chat_complete
        messages = [{"role": "user", "content": "Small request"}]
        if mode == "chat":
            result = await asyncio.to_thread(router.chat, messages, model_id=model.id)
        elif mode == "readonly":
            result = await router.chat_readonly_async(messages, model_id=model.id)
        else:
            result = await async_http_chat_complete(
                provider_id="custom", base_url=url, api_model=api_model, api_key="local-test",
                messages=messages, **({"max_tokens": configured} if configured else {}),
                context_window=model.context_window,
                reasoning_capabilities=model.reasoning_capabilities,
            )
        assert result == "记录结果"
        assert len(calls) == 1
        assert calls[0][1]["max_tokens"] == expected
        assert "context_window" not in calls[0][1]
        projected = next(item for item in serialize_models_config(router)["models"] if item["id"] == model.id)
        assert (projected["max_output_tokens"] or projected["default_max_output_tokens"]) == expected
        assert projected["max_output_tokens"] == configured
        assert router.resolve_for_model(model.id)[0] == model


@pytest.mark.parametrize("api_model", ["kimi-k3", "glm-5.3", "deepseek-v4-pro-0813"])
@pytest.mark.parametrize("purpose", ["organize", "check", "extract", "compare"])
@pytest.mark.parametrize("capacity_source", ["configured", "connection_catalog"])
async def test_task_record_reserves_model_default_before_admitting_input(
    monkeypatch, tmp_path, api_model, purpose, capacity_source,
):
    from src.llm import context_usage as usage

    # The same model name exists at a larger provider. Only the selected
    # endpoint's capacity may admit this request, for every task-record action.
    cache = tmp_path / "modelsdev.json"
    cache.write_text(json.dumps({
        "small": {"api": "https://small.example/v1", "models": {
            api_model: {"limit": {"context": 20000, "output": 8192}}}},
        "large": {"api": "https://large.example/v1", "models": {
            api_model: {"limit": {"context": 1000000, "output": 131072}}}},
    }))
    monkeypatch.setattr(usage, "_catalog_cache_path", lambda: cache)
    monkeypatch.setattr(usage, "_catalog", None)
    monkeypatch.setattr(usage, "_connection_limits", {})
    if purpose == "compare":
        state, document, _, body, _ = setup_comparison(monkeypatch)
    else:
        state, document, material = setup_record()
    before = store.record_path(state["run_id"]).read_bytes()

    async def never(**kwargs):
        pytest.fail("19000 input leaves less than the task record's 4096 minimum output headroom")

    router = router_for(never)
    router.register_model(replace(
        router.resolve_for_model("chosen")[0], api_model=api_model,
        base_url="https://small.example/v1", max_output_tokens=0,
        context_window=20000 if capacity_source == "configured" else 0,
    ))
    # Fix input size at the boundary; leave real admission, selection and store intact.
    monkeypatch.setattr(service, "estimate_request_budget_tokens", lambda messages, tools: 19000)
    with pytest.raises(TaskNoteError) as failure:
        if purpose == "extract":
            await service.generate_note_experiences(state, extract_request(document, material), router=router)
        elif purpose == "compare":
            await service.generate_note_experience_comparisons(state, body, router=router)
        else:
            await service.generate_note_update(
                state, request(document, purpose=purpose), router=router, model_id="chosen",
            )
    assert failure.value.detail["code"] == "MATERIAL_TOO_LARGE"
    assert store.record_path(state["run_id"]).read_bytes() == before


@pytest.mark.parametrize("endpoint, override, expected", [
    ("small", 0, 20000), ("large", 0, 1000000), ("small", 32000, 32000),
])
def test_watch_uses_selected_endpoint_capacity(tmp_path, monkeypatch, endpoint, override, expected):
    from src.llm import context_usage as usage

    cache = tmp_path / "modelsdev.json"
    cache.write_text(json.dumps({
        "small": {"api": "https://small.example/v1", "models": {
            "shared": {"limit": {"context": 20000, "output": 8192}}}},
        "large": {"api": "https://large.example/v1", "models": {
            "shared": {"limit": {"context": 1000000, "output": 8192}}}},
    }))
    monkeypatch.setattr(usage, "_catalog_cache_path", lambda: cache)
    monkeypatch.setattr(usage, "_catalog", None)
    monkeypatch.setattr(usage, "_connection_limits", {})
    router = router_for(None)
    router.register_model(replace(router.resolve_for_model("chosen")[0], api_model="shared",
                                  base_url=f"https://{endpoint}.example/v1",
                                  context_window=override, max_output_tokens=0))
    limits = service.note_watch_limits("chosen", router)
    assert limits.input_tokens == expected - 4096
    assert limits.output_tokens == 8192


@pytest.mark.parametrize("mode", ["chat", "readonly"])
@pytest.mark.parametrize("configured", [0, 100, 5000])
async def test_current_input_constrains_output_without_changing_saved_cap(monkeypatch, mode, configured):
    async with local_response() as (url, _, _, calls):
        model = ModelSpec(id="small", name="Small", provider_id="custom", api_model="unlisted",
                          base_url=url, context_window=1000, max_output_tokens=configured)
        router = LLMProviderRouter()
        router.register_model(model)
        router.set_api_key("custom", "local-test")
        router._chat = http_chat_complete
        router._async_chat = async_http_chat_complete
        messages = [{"role": "user", "content": "测" * 400}]
        if mode == "chat":
            await asyncio.to_thread(router.chat, messages, model_id=model.id)
        else:
            await router.chat_readonly_async(messages, model_id=model.id)
        # Conservative estimate 600, framing 4, small-window margin 125.
        assert calls[0][1]["max_tokens"] == (100 if configured == 100 else 271)
        assert router.resolve_for_model(model.id)[0].max_output_tokens == configured


def test_catalog_output_is_bound_to_endpoint_not_same_named_model(tmp_path, monkeypatch):
    from src.llm import context_usage as usage
    from src.llm import model_request_policy as policy

    cache = tmp_path / "modelsdev.json"
    cache.write_text(json.dumps({
        "small": {"api": "https://small.example/v1", "models": {
            "shared": {"limit": {"context": 200000, "output": 8192}}}},
        "large": {"api": "https://large.example/v1", "models": {
            "shared": {"limit": {"context": 1000000, "output": 131072}}}},
    }))
    monkeypatch.setattr(usage, "_catalog_cache_path", lambda: cache)
    monkeypatch.setattr(usage, "_catalog", None)
    # Exercise the same policy used by HTTP, settings, and team consumers.
    assert hasattr(policy, "resolve_output_budget"), "No connection-owned output budget policy"
    for base, context, expected in [
        ("https://small.example/v1/", 0, 8192),
        ("https://large.example/v1", 0, 131072),
        ("https://unknown.example/v1", 0, None),
        ("https://unknown.example/v1", 1024000, 131072),
    ]:
        budget = policy.resolve_output_budget(provider_id="custom", base_url=base,
                                               api_model="shared", context_window=context)
        assert budget.max_tokens == expected
    assert policy.resolve_output_budget(provider_id="custom", base_url="https://small.example/v1",
                                        api_model="shared", max_tokens=2000).max_tokens == 2000


def test_required_anthropic_budget_is_not_removed_with_optional_chat_cap():
    from src.llm.model_request_policy import resolve_output_budget

    budget = resolve_output_budget(provider_id="custom", base_url="https://unknown.example",
                                   api_model="unlisted", transport="anthropic_messages")
    assert budget.max_tokens == 32000
    assert budget.source == "required_fallback"


async def test_estimated_exhaustion_is_not_claimed_as_provider_rejection():
    async with local_response() as (url, _, _, calls):
        await async_http_chat_complete(provider_id="custom", base_url=url, api_model="unlisted",
                                       api_key="local-test", context_window=100,
                                       messages=[{"role": "user", "content": "测" * 100}])
        assert len(calls) == 1
        assert calls[0][1]["max_tokens"] == 1


@pytest.mark.parametrize("window, characters, explicit", [(1000, 600, 100), (20000, 12000, 4096)])
def test_conservative_margin_does_not_reject_a_small_explicit_cap(window, characters, explicit):
    from src.llm.model_request_policy import resolve_output_budget

    budget = resolve_output_budget(provider_id="custom", base_url="https://unknown.example/v1",
                                   api_model="unlisted", context_window=window, max_tokens=explicit,
                                   messages=[{"role": "user", "content": "测" * characters}])
    assert budget.max_tokens == explicit


def test_low_character_per_token_input_does_not_consume_all_estimated_space():
    from src.llm.model_request_policy import resolve_output_budget

    budget = resolve_output_budget(provider_id="custom", base_url="https://unknown.example/v1",
                                   api_model="unlisted", context_window=20000,
                                   messages=[{"role": "user", "content": "a " * 10000}])
    # Independently tokenized fixture: 10001 text tokens before chat framing.
    # Old chars/4 allocated 14996, exceeding the window by over 4997 tokens.
    assert 4096 < budget.max_tokens < 9500


def test_tools_and_media_reduce_the_same_request_budget():
    from src.llm.model_request_policy import resolve_output_budget

    args = dict(provider_id="custom", base_url="https://unknown.example/v1",
                api_model="unlisted", context_window=20000)
    plain = [{"role": "user", "content": "hi"}]
    text_cap = resolve_output_budget(**args, messages=plain).max_tokens
    media_cap = resolve_output_budget(**args, messages=[{"role": "user", "content": [
        {"type": "text", "text": "hi"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
    ]}]).max_tokens
    assert text_cap - media_cap == 2000
    with_tools = resolve_output_budget(**args, messages=plain, tools=[{
        "type": "function", "function": {"name": "long_schema", "description": "x" * 4000},
    }]).max_tokens
    assert with_tools < text_cap - 2000
