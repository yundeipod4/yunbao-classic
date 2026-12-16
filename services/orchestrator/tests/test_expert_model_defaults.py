"""Expert defaults reach the accepted request without rewriting old Missions."""

from copy import deepcopy
from dataclasses import asdict, replace
from types import SimpleNamespace

import pytest

from src.llm.router import ModelSpec
from src.llm import model_request_policy as policy
from src.pragma_task_host import bound_request_fields, resolve_bound_provider
from test_pragma_task_host import bindings


@pytest.fixture(autouse=True)
def no_external_catalog(monkeypatch):
    monkeypatch.setattr("src.llm.context_usage.connection_token_limits", lambda *_: {})


@pytest.mark.parametrize("model", ["deepseek-flash", "deepseek-v4.1-flash-1017"])
def test_current_deepseek_version_has_its_actual_efforts(model):
    caps = policy.model_reasoning_contract(model)
    assert caps.efforts_supported == ("low", "high", "max")
    assert caps.toggle_supported
    assert policy.reasoning_request_fields(api_model=model, reasoning="enabled",
                                          reasoning_effort="max") == {
        "thinking": {"type": "enabled"}, "reasoning_effort": "max"}


@pytest.mark.parametrize("model,expected", [("glm-5.3", 131072),
    ("deepseek-v4.1-flash-1017", 393216), ("deepseek-v4-pro-0813", 393216),
    ("kimi-k3", 1048576)])
def test_new_expert_defaults_use_model_maximum_not_connection_answer_override(model, expected):
    original = ModelSpec("selected", "label", "custom", model, "https://gateway.example/v1",
                         max_output_tokens=8192, reasoning_effort="low")
    selected, budget = policy.expert_execution_defaults(original)
    assert selected.max_output_tokens == budget.max_tokens == expected
    assert selected.reasoning_effort == "max"
    assert budget.source == "model_profile"
    assert original.max_output_tokens == 8192 and original.reasoning_effort == "low"


def test_actual_connection_catalog_takes_precedence_over_model_profile(monkeypatch):
    monkeypatch.setattr("src.llm.context_usage.connection_token_limits",
                        lambda *_: {"context": 200000, "output": 65536})
    spec = ModelSpec("selected", "label", "custom", "glm-5.3", "https://gateway.example/v1")
    selected, budget = policy.expert_execution_defaults(spec)
    assert selected.max_output_tokens == 65536
    assert budget.context_window == 200000 and budget.source == "catalog"


def test_unknown_model_context_is_not_an_output_cap():
    spec = ModelSpec("selected", "label", "custom", "unlisted", "https://gateway.example/v1",
                     context_window=1000000)
    selected, budget = policy.expert_execution_defaults(spec)
    assert budget.max_tokens is None
    assert selected.max_output_tokens == 0 and selected.reasoning_effort == ""


def test_unknown_model_explicit_unsupported_reasoning_is_not_silently_erased():
    from src.pragma_task_host import _expert_provider

    spec = ModelSpec("selected", "label", "custom", "unlisted", "https://gateway.example/v1",
                     reasoning_effort="high", capabilities=("text", "tools"))
    with pytest.raises(policy.ModelCapabilityError, match="不支持思考档位"):
        _expert_provider(spec)


def test_unknown_model_keeps_explicit_connection_cap_and_highest_declared_effort():
    spec = ModelSpec("selected", "label", "custom", "unlisted", "https://gateway.example/v1",
                     max_output_tokens=200000,
                     reasoning_capabilities={"toggle_supported": False,
                                             "efforts_supported": ["max", "low", "high"]})
    selected, budget = policy.expert_execution_defaults(spec)
    assert selected.reasoning_effort == "max"
    assert budget.max_tokens == 200000 and budget.source == "configured"


def test_new_team_accepts_maximum_and_keeps_it_after_catalog_and_settings_change(bindings, monkeypatch):
    request, router, prepare, *_ = bindings
    spec = replace(router.resolve_model_spec("connection-b"), api_model="deepseek-v4.1-flash-1017",
                   max_output_tokens=512000, context_window=1048576)
    router.register_model(spec)
    accepted = prepare(request, router)
    assert accepted["modelConfigs"][spec.id]["max_output_tokens"] == 393216
    assert accepted["members"][0]["modelSelection"]["thinkingLevel"] == "max"
    assert accepted["modelConfigs"][spec.id]["execution_output_budget"]["max_tokens"] == 393216
    assert router.resolve_model_spec(spec.id) == spec
    router.register_model(replace(spec, max_output_tokens=1024, reasoning_effort="low"))
    monkeypatch.setattr("src.llm.context_usage.connection_token_limits",
                        lambda *_: {"context": 32768, "output": 8192})
    restored = deepcopy(accepted)
    fields = bound_request_fields(restored, spec.id, "max", messages=[{"role": "user", "content": "核对"}])
    assert fields["max_tokens"] == 393216 and fields["reasoning_effort"] == "max"
    assert resolve_bound_provider(restored, router, spec.id)["models"][0]["maxTokens"] == 393216


def test_old_mission_retains_512000_config_with_original_128k_request_ceiling(bindings):
    request, router, prepare, *_ = bindings
    accepted = prepare(request, router)
    spec = replace(router.resolve_model_spec("connection-b"), api_model="deepseek-v4.1-flash-1017",
                   max_output_tokens=512000, reasoning_effort="", context_window=1048576)
    accepted["modelConfigs"][spec.id] = asdict(spec)
    accepted["modelConfigs"][spec.id].pop("execution_output_budget")
    provider = next(value for value in accepted["providers"] if value["id"] == spec.id)
    provider["models"][0].update(id=spec.api_model, maxTokens=131072)
    fields = bound_request_fields(accepted, spec.id, None, messages=[{"role": "user", "content": "continue"}])
    assert fields["max_tokens"] == 131072
    assert "reasoning_effort" not in fields
    assert resolve_bound_provider(accepted, router, spec.id)["models"][0]["maxTokens"] == 131072


def test_toggle_only_expert_enables_thinking_without_inventing_an_effort(bindings):
    request, router, prepare, *_ = bindings
    spec = replace(router.resolve_model_spec("connection-b"), api_model="glm-5.2",
                   reasoning="disabled")
    router.register_model(spec)
    accepted = prepare(request, router)
    fields = bound_request_fields(accepted, spec.id, "high")
    assert fields["thinking"] == {"type": "enabled"}
    assert "reasoning_effort" not in fields


@pytest.mark.parametrize("explicit", [None, "low", "off"])
def test_native_profile_default_and_explicit_choice_match_accepted_request(bindings, explicit):
    from test_pragma_native_experts import native_request, native_snapshot

    request, router, prepare, *_ = bindings
    spec = replace(router.resolve_model_spec("connection-b"), api_model="deepseek-v4.1-flash-1017")
    router.register_model(spec)
    snapshot = native_snapshot()
    config = snapshot["resources"][0]["spec"]["config"]
    config["model"] = spec.api_model
    config.pop("thinkingLevel")
    if explicit is not None:
        config["thinkingLevel"] = explicit
    accepted = prepare(native_request(request), router, project_snapshot=snapshot)
    selected = accepted["members"][0]["modelSelection"].get("thinkingLevel")
    assert selected == explicit  # Keep the original compiled profile's default semantics.
    provider = next(item for item in accepted["providers"] if item["id"] == spec.id)
    assert provider["selectedThinking"] == "max"
    fields = bound_request_fields(accepted, spec.id, selected)
    assert fields["max_tokens"] == 393216
    assert fields["thinking"] == {"type": "disabled" if explicit == "off" else "enabled"}
    if explicit == "off":
        assert "reasoning_effort" not in fields
    else:
        assert fields["reasoning_effort"] == (explicit or "max")


def test_accepted_output_is_limited_by_current_input_without_mutating_budget(bindings):
    request, router, prepare, *_ = bindings
    router.register_model(replace(router.resolve_model_spec("connection-b"),
                                  api_model="deepseek-v4.1-flash-1017", context_window=1000))
    accepted = prepare(request, router)
    fields = bound_request_fields(accepted, "connection-b", "max",
                                  messages=[{"role": "user", "content": "测" * 400}])
    assert fields["max_tokens"] == 271
    assert accepted["modelConfigs"]["connection-b"]["execution_output_budget"]["max_tokens"] == 393216


async def test_deepseek_maximum_reaches_real_sdk_http_and_same_mission_continuation(bindings, monkeypatch, tmp_path):
    from test_pragma_task_host import test_packaged_production_host_delegation_and_original_source

    _, router, *_ = bindings
    for spec in router.list_models():
        router.register_model(replace(spec, api_model="deepseek-v4.1-flash-1017",
                                      reasoning_effort="low", max_output_tokens=8192))
    await test_packaged_production_host_delegation_and_original_source(
        bindings, monkeypatch, tmp_path, "continuation", expected_output=393216)


@pytest.mark.parametrize("async_transport", [False, True])
async def test_summoned_expert_snapshot_reaches_http_without_changing_ordinary_chat(bindings, monkeypatch, async_transport):
    from src import main
    from src.llm import http_complete
    from src.llm.router import model_execution_scope

    _, router, *_ = bindings
    spec = replace(router.resolve_model_spec("connection-b"), api_model="deepseek-v4.1-flash-1017",
                   max_output_tokens=8192, reasoning_effort="low")
    router.register_model(spec)
    router._chat = http_complete.http_chat_complete
    router._async_chat = http_complete.async_http_chat_complete
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    request = SimpleNamespace(agent_id="clutch-agent", model_id=spec.id,
                              expert_snapshot={"profileKind": "expert"})
    captured = main._capture_chat_execution_model(request)
    ordinary = main._capture_chat_execution_model(SimpleNamespace(**{**vars(request), "expert_snapshot": None}))
    assert ordinary["max_output_tokens"] == 8192 and ordinary["execution_output_budget"] is None
    assert captured["execution_output_budget"]["max_tokens"] == 393216
    # Another window's model edit must not rewrite an accepted expert turn.
    router.register_model(replace(spec, max_output_tokens=2048, reasoning_effort="high"))
    wires = []

    def receive(_url, _headers, body, **_kwargs):
        wires.append(body)
        return {"choices": [{"finish_reason": "stop", "message": {"content": "verified"}}]}

    async def receive_async(*args, **kwargs):
        return receive(*args, **kwargs)

    monkeypatch.setattr(http_complete, "_post_openai_stream", receive)
    monkeypatch.setattr(http_complete, "_async_post_json", receive_async)
    monkeypatch.setattr(http_complete, "_async_post_stream", receive_async)
    for snapshot in (captured, ordinary):
        with model_execution_scope(spec.id, snapshot):
            if async_transport:
                assert await router.chat_readonly_async([{"role": "user", "content": "check"}], model_id=spec.id) == "verified"
            else:
                assert router.chat([{"role": "user", "content": "check"}], model_id=spec.id) == "verified"
    assert wires[0]["reasoning_effort"] == "max" and wires[0]["max_tokens"] == 393216
    assert wires[1]["reasoning_effort"] == "low" and wires[1]["max_tokens"] == 8192
    assert router.resolve_model_spec(spec.id).max_output_tokens == 2048
