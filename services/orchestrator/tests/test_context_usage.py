"""#73 context 徽标数据链路：分母三层解析 + 分子估算兜底（云宝 TokenEstimator port）。"""

from __future__ import annotations

import pytest

import src.llm.context_usage as cu


def test_failed_attempt_keeps_safe_reason_without_private_text():
    with cu.capture_model_requests(purpose="chat") as measured:
        with cu.measure_model_request("fixture", "model"):
            with pytest.raises(TimeoutError):
                with cu.measure_transport_attempt("stream"):
                    raise TimeoutError("PRIVATE_URL_AND_TOKEN")
    attempt = measured["requests"][0]["attempts"][0]
    assert attempt["status"] == "failed"
    assert attempt["errorType"] == "TimeoutError"
    assert attempt["failurePhase"] == "unknown"
    assert "PRIVATE_URL_AND_TOKEN" not in str(measured)


def test_capture_checkpoints_are_detached_and_include_inflight_requests():
    snapshots = []
    with cu.capture_model_requests(purpose="workflow", on_update=snapshots.append) as measured:
        with cu.measure_model_request("fixture", "model"):
            assert snapshots[-1]["incomplete"] == 1
            assert snapshots[-1]["requests"] == []
            with cu.measure_transport_attempt("fixture") as attempt:
                attempt["usage"] = {"inputTokens": 7}
        assert snapshots[-1]["incomplete"] == 0
        assert len(snapshots[-1]["requests"]) == 1
        update = cu.begin_cli_turn("cli-a", "codex")
        assert snapshots[-1]["cliTurns"][0]["outcome"] == "not_reported"
        update({"outcome": "reported_completed", "usage": {"inputTokens": 9}})
        saved = len(snapshots)
        update({"outcome": "reported_completed", "usage": {"inputTokens": 9}})
        assert len(snapshots) == saved
    assert snapshots[-1] == measured
    assert snapshots[0]["requests"] == []
    saved = len(snapshots)
    update({"outcome": "reported_failed", "usage": None})
    assert len(snapshots) == saved
    assert snapshots[-1]["cliTurns"][0]["usage"] == {"inputTokens": 9}


def test_cli_turn_usage_is_not_an_http_request_or_latest_context():
    from src.claude_hybrid_output_parser import normalize_cli_turn_usage

    with cu.capture_model_requests(purpose="chat") as measured:
        update = cu.begin_cli_turn("shell-turn-a", "codex")
        event = normalize_cli_turn_usage({"type": "turn.completed", "usage": {
            "input_tokens": 100, "cached_input_tokens": 80,
            "output_tokens": 12, "reasoning_output_tokens": 0,
        }}, engine="codex")
        update(event)
        update(event)  # Replayed terminal event replaces, never accumulates.
    assert measured["requests"] == []
    assert measured["cliTurns"] == [{
        "id": "shell-turn-a", "engine": "codex", "scope": "cli_turn",
        "outcome": "reported_completed", "usage": {
            "inputTokens": 100, "cacheReadTokens": 80,
            "outputTokens": 12, "reasoningTokens": 0,
        },
    }]
    update({"outcome": "reported_failed", "usage": None})
    assert measured["cliTurns"][0]["outcome"] == "reported_completed"


@pytest.mark.parametrize("engine,event,expected", [
    ("codex", {"type": "turn.completed", "usage": {"input_tokens": 0, "output_tokens": 0}},
     {"outcome": "reported_completed", "usage": {"inputTokens": 0, "outputTokens": 0}}),
    ("codex", {"type": "turn.failed", "error": {"message": "PRIVATE"}},
     {"outcome": "reported_failed", "usage": None}),
    ("codex", {"type": "turn.completed", "usage": {"input_tokens": True, "output_tokens": -1}},
     {"outcome": "reported_completed", "usage": None}),
    ("claude", {"type": "result", "subtype": "success", "usage": {
        "input_tokens": 10, "cache_read_input_tokens": 30,
        "cache_creation_input_tokens": 5, "output_tokens": 7}},
     {"outcome": "reported_completed", "usage": {
         "inputTokens": 45, "cacheReadTokens": 30, "cacheWriteTokens": 5, "outputTokens": 7}}),
    ("claude", {"type": "result", "subtype": "error_during_execution", "usage": {
        "input_tokens": 0, "output_tokens": 0}},
     {"outcome": "reported_failed", "usage": None, "limitation": "crash_usage_unreliable"}),
    ("claude", {"type": "assistant", "message": {"usage": {"output_tokens": 1}}}, None),
    ("codex", {"type": "item.completed", "item": {"usage": {"input_tokens": 100}}}, None),
])
def test_cli_protocol_usage_scope(engine, event, expected):
    from src.claude_hybrid_output_parser import normalize_cli_turn_usage

    assert normalize_cli_turn_usage(event, engine=engine) == expected


def test_cli_capture_is_bounded_resumes_and_keeps_unreported_unknown():
    with cu.capture_model_requests(purpose="chat") as measured:
        for index in range(130):
            cu.begin_cli_turn(f"shell-{index}", "codex")
    assert len(measured["cliTurns"]) == 128
    assert measured["cliOmitted"] == 2
    assert measured["cliTurns"][0]["usage"] is None
    assert measured["cliTurns"][0]["outcome"] == "not_reported"
    with cu.capture_model_requests(purpose="chat", previous=measured) as resumed:
        cu.begin_cli_turn("shell-next", "codex")
    assert resumed["cliOmitted"] == 3
    assert measured["cliOmitted"] == 2


def test_claude_input_messages_deduplicate_and_survive_crash_without_output_placeholders():
    from src.claude_hybrid_output_parser import normalize_cli_turn_usage
    from src.task_notes_sources import _public_model_requests

    def report(message_id, usage, **extra):
        return normalize_cli_turn_usage({"type": "assistant", "message": {
            "id": message_id, "model": "claude-fixture", "usage": usage,
            "content": "PRIVATE", **extra,
        }}, engine="claude")

    with cu.capture_model_requests(purpose="chat") as measured:
        update = cu.begin_cli_turn("shell-a", "claude")
        event = report("msg-a", {"input_tokens": 10, "cache_read_input_tokens": 30,
                                 "cache_creation_input_tokens": 5, "output_tokens": 999})
        update(event)
        update(event)
        update(report("msg-a", {"output_tokens": 1}))
        update(report("msg-b", {"input_tokens": 0}))
        update(normalize_cli_turn_usage({"type": "assistant", "parent_tool_use_id": "tool-child",
                                        "message": {"id": "child", "usage": {"input_tokens": 9}}},
                                       engine="claude"))
        update(normalize_cli_turn_usage({"type": "result", "subtype": "error_during_execution"},
                                       engine="claude"))
    expected = {"items": [
        {"messageId": "msg-a", "model": "claude-fixture", "usage": {
            "inputTokens": 45, "cacheReadTokens": 30, "cacheWriteTokens": 5}},
        {"messageId": "msg-b", "model": "claude-fixture", "usage": {"inputTokens": 0}},
    ], "omittedReports": 0}
    assert measured["cliTurns"][0]["inputMessages"] == expected
    assert measured["cliTurns"][0]["usage"] is None
    assert measured["requests"] == []
    assert _public_model_requests(measured)["cliTurns"][0]["inputMessages"] == expected
    assert "PRIVATE" not in str(measured)
    update(report("late", {"input_tokens": 4}))
    assert measured["cliTurns"][0]["inputMessages"] == expected
    measured["cliTurns"][0]["inputMessages"]["items"][0]["body"] = "PRIVATE"
    measured["cliTurns"][0]["inputMessages"]["items"][0]["usage"]["outputTokens"] = 999
    assert _public_model_requests(measured)["cliTurns"][0]["inputMessages"] == expected


@pytest.mark.parametrize("message,expected", [
    ({"id": "a", "usage": {"input_tokens": True, "cache_read_input_tokens": -1}}, None),
    ({"id": "a", "usage": {"input_tokens": 5, "cache_read_input_tokens": None}}, None),
    ({"id": "a", "usage": {"cache_read_input_tokens": 4}}, {"cacheReadTokens": 4}),
    ({"id": "a"}, None),
])
def test_claude_message_usage_keeps_invalid_and_partial_input_unknown(message, expected):
    from src.claude_hybrid_output_parser import normalize_cli_turn_usage

    assert normalize_cli_turn_usage({"type": "assistant", "message": message}, engine="claude") == {
        "inputMessage": {"messageId": "a", "usage": expected},
    }


def test_claude_input_message_capacity_counts_reports_not_invented_unique_steps():
    from src.claude_hybrid_output_parser import normalize_cli_turn_usage

    with cu.capture_model_requests(purpose="chat") as measured:
        update = cu.begin_cli_turn("shell-a", "claude")
        for index in [*range(130), 129, 0]:
            update(normalize_cli_turn_usage({"type": "assistant", "message": {
                "id": f"msg-{index}", "usage": {"input_tokens": index},
            }}, engine="claude"))
    data = measured["cliTurns"][0]["inputMessages"]
    assert len(data["items"]) == 128
    assert data["omittedReports"] == 3
    assert data["items"][0]["usage"] == {"inputTokens": 0}


def test_claude_model_usage_is_latest_whole_tree_snapshot_not_main_loop_sum():
    from src.claude_hybrid_output_parser import normalize_cli_turn_usage
    from src.task_notes_sources import _public_model_requests

    def report(value):
        return normalize_cli_turn_usage({"type": "result", "subtype": "success",
            "usage": {"input_tokens": 7}, "modelUsage": {
                "main": {"inputTokens": value, "cacheReadInputTokens": 30,
                         "cacheCreationInputTokens": 5, "outputTokens": 9, "costUSD": 999},
                "child": {"inputTokens": 0, "outputTokens": 0},
            }}, engine="claude")

    with cu.capture_model_requests(purpose="chat") as measured:
        update = cu.begin_cli_turn("shell-models", "claude")
        update(report(10))
        update(report(20))
        update(report(20))
        update(normalize_cli_turn_usage({"type": "result", "subtype": "error_during_execution",
            "modelUsage": {"main": {"inputTokens": 0}}}, engine="claude"))
    expected = {"scope": "cli_call_snapshot", "items": [
        {"model": "main", "usage": {"inputTokens": 55, "cacheReadTokens": 30,
                                    "cacheWriteTokens": 5, "outputTokens": 9}},
        {"model": "child", "usage": {"inputTokens": 0, "outputTokens": 0}},
    ], "omittedModels": 0}
    turn = measured["cliTurns"][0]
    assert turn["modelUsage"] == expected
    assert turn["usage"] is None
    assert measured["requests"] == []
    update(report(999))
    assert turn["modelUsage"] == expected
    turn["modelUsage"]["items"][0]["command"] = "PRIVATE"
    turn["modelUsage"]["items"][0]["usage"]["costUSD"] = 999
    assert _public_model_requests(measured)["cliTurns"][0]["modelUsage"] == expected
    assert "PRIVATE" not in str(_public_model_requests(measured))


@pytest.mark.parametrize("raw,expected", [
    ({"inputTokens": True, "outputTokens": -1}, None),
    ({"inputTokens": 4, "cacheReadInputTokens": None}, None),
    ({"cacheReadInputTokens": 3}, {"cacheReadTokens": 3}),
    (None, None),
])
def test_claude_model_usage_invalid_values_stay_unknown(raw, expected):
    from src.claude_hybrid_output_parser import normalize_cli_turn_usage

    result = normalize_cli_turn_usage({"type": "result", "subtype": "success",
                                      "modelUsage": {"model": raw}}, engine="claude")
    assert result["modelUsage"]["items"] == [{"model": "model", "usage": expected}]


def test_claude_model_usage_capacity_and_missing_are_explicit():
    from src.claude_hybrid_output_parser import normalize_cli_turn_usage

    payload = {"type": "result", "subtype": "error_max_budget_usd", "modelUsage": {
        f"model-{index}": {"inputTokens": index} for index in range(130)}}
    result = normalize_cli_turn_usage(payload, engine="claude")
    assert len(result["modelUsage"]["items"]) == 128
    assert result["modelUsage"]["omittedModels"] == 2
    assert result["limitation"] == "budget_crossing_response_excluded"
    assert normalize_cli_turn_usage({**payload, "parent_tool_use_id": "child"}, engine="claude") is None
    assert "modelUsage" not in normalize_cli_turn_usage({"type": "result", "subtype": "success"}, engine="claude")
    assert normalize_cli_turn_usage({"type": "result", "subtype": "success", "modelUsage": {}},
                                   engine="claude")["modelUsage"] == {
                                       "scope": "cli_call_snapshot", "items": [], "omittedModels": 0}


def test_prompt_components_flow_through_measurement_and_public_source_without_body():
    from src.task_notes_sources import _public_model_requests

    components = {"items": [{"kind": "rule_file", "id": "AGENTS.md", "characters": 4,
                              "truncated": True, "body": "PRIVATE_RULE"}], "omitted": 0}
    with cu.capture_model_requests(purpose="chat") as measured:
        with cu.measure_model_request("fixture", "model", messages=[{
            "role": "system", "content": "rule", "yunbao_input_sources": [
                {"kind": "prompt_layer", "id": "rules", "characters": 4, "components": components},
            ],
        }]):
            pass
    measured["requests"][0]["inputComposition"]["sources"]["items"][0]["components"]["items"][0]["body"] = "PRIVATE_RULE"
    public = _public_model_requests(measured)
    source = public["requests"][0]["inputComposition"]["sources"]["items"][0]
    assert source["characters"] == 4
    assert source["components"] == {"items": [{"kind": "rule_file", "id": "AGENTS.md", "characters": 4,
                                               "truncated": True}], "omitted": 0}
    assert "PRIVATE_RULE" not in str(public)


@pytest.mark.parametrize("response,expected", [
    ({"done": True, "prompt_eval_count": 100, "eval_count": 20,
      "prompt_eval_cached_count": 60},
     {"format": "ollama", "inputTokens": 100, "outputTokens": 20, "cacheReadTokens": 60}),
    ({"done": True, "prompt_eval_count": 0, "eval_count": 0},
     {"format": "ollama", "inputTokens": 0, "outputTokens": 0}),
    ({"done": True, "prompt_eval_count": True, "eval_count": -1}, None),
    ({"done": True, "prompt_eval_count": "100", "eval_count": 1.5}, None),
    ({"done": False, "prompt_eval_count": 100, "eval_count": 20}, None),
    ({"prompt_eval_count": 100}, None),
    ({"done": True}, None),
    ({"done": True, "eval_count": 20}, {"format": "ollama", "outputTokens": 20}),
])
def test_ollama_usage_keeps_native_counts_and_unknown_input(response, expected):
    assert cu.normalize_request_usage(response) == expected
    cu.record_context_usage({"usage": {"prompt_tokens": 999}})
    cu.record_context_usage(response)
    assert cu.take_context_tokens() == (expected or {}).get("inputTokens")


def test_input_sources_bound_metadata_and_leave_untracked_messages_unknown():
    messages = [
        {"role": "system", "content": "private instructions"},
        {"role": "tool", "tool_call_id": "call-one", "content": "结果"},
        *[{"role": "user", "content": "text", "yunbao_input_sources": [
            {"kind": "message", "id": f"u-{index}", "characters": 4},
        ]} for index in range(130)],
    ]
    with cu.capture_model_requests(purpose="chat") as measured:
        with cu.measure_model_request("custom", "test", messages=messages):
            pass
    sources = measured["requests"][0]["inputComposition"]["sources"]
    assert len(sources["items"]) == 128
    assert sources["omitted"] == 3
    assert sources["unattributedMessages"] == 1
    assert sources["items"][0] == {
        "kind": "tool_result", "id": "call-one", "characters": 2, "messageIndex": 1,
    }


def test_input_composition_is_bounded_estimate_not_a_payload_copy():
    import json

    messages = [
        {"role": "system", "content": "私有规则"},
        {"role": "user", "content": [
            {"type": "text", "text": "你好世界"},
            {"type": "image_url", "image_url": {"url": "private-image-url"}},
        ]},
        {"role": "assistant", "content": "abcdefgh", "tool_calls": [
            {"function": {"name": "read", "arguments": '{"path":"private-path"}'}}
        ]},
        {"role": "tool", "content": "工具结果"},
    ]
    with cu.capture_model_requests(purpose="chat") as measured:
        with cu.measure_model_request("custom", "model", messages=messages, tools=[{"type": "function", "function": {"name": "read"}}]):
            pass
    composition = measured["requests"][0]["inputComposition"]
    assert composition["measurement"] == "text_heuristic_v1"
    assert composition["unmeasuredBlocks"] == 1
    parts = {part["kind"]: part for part in composition["parts"]}
    assert parts["user"] == {"kind": "user", "items": 1, "characters": 4, "estimatedTokens": 4}
    assert parts["assistant"]["estimatedTokens"] == 2
    assert parts["tool"]["characters"] == 4
    assert parts["tool_calls"]["items"] == 1
    assert parts["tool_definitions"]["items"] == 1
    assert len(parts) <= 7
    assert not any(text in json.dumps(composition, ensure_ascii=False) for text in (
        "私有规则", "private-image-url", "private-path", "你好世界", "工具结果",
    ))


def test_input_composition_is_not_captured_without_the_original_capture_owner(monkeypatch):
    def forbidden(*args):
        raise AssertionError("uncaptured calls must not calculate composition")

    monkeypatch.setattr(cu, "estimate_text_tokens", forbidden)
    with cu.measure_model_request("custom", "model", messages=[{"role": "user", "content": "text"}]):
        pass


def test_capture_closing_during_input_measurement_retains_incomplete_count(monkeypatch):
    capture = cu.capture_model_requests(purpose="chat")
    measured = capture.__enter__()

    def close_before_transport(text):
        capture.__exit__(None, None, None)
        return 1

    monkeypatch.setattr(cu, "estimate_text_tokens", close_before_transport)
    with cu.measure_model_request("custom", "model", messages=[{"role": "user", "content": "text"}]):
        pass
    assert measured == {"requests": [], "omitted": 0, "incomplete": 1}


def test_family_rules_glm_versions():
    # GLM 精确版本：5.2=1M（官方 glm-5.2[1m]）、5.1/5=200K、其余 glm 家族 200K
    assert cu.context_window_for("glm-5.2") == 1_000_000
    assert cu.context_window_for("glm-5.1") == 200_000
    assert cu.context_window_for("glm-5") == 200_000
    assert cu.context_window_for("glm-4.6v") == 200_000
    assert cu.context_window_for("zhipu-something") == 200_000


def test_family_rules_other_families_and_default():
    assert cu.context_window_for("kimi-k2") == 256_000
    assert cu.context_window_for("deepseek-v4pro") == 1_000_000
    assert cu.context_window_for("claude-sonnet-5") == 200_000
    assert cu.context_window_for("totally-unknown-model") == 128_000
    assert cu.context_window_for("") == 128_000


def test_resolve_override_wins(monkeypatch):
    # ① 手动覆盖优先于一切（中转限窗校正入口）
    monkeypatch.setattr(cu, "_catalog_window", lambda api_model: 1_000_000)
    assert cu.resolve_context_window(api_model="glm-5.2", override=65_536) == 65_536


def test_resolve_catalog_then_family(monkeypatch):
    # ② models.dev 命中用真实规格；③ 未命中落家族表
    monkeypatch.setattr(cu, "_catalog_window", lambda api_model: 1_048_576 if api_model == "glm-5.2" else None)
    assert cu.resolve_context_window(api_model="glm-5.2", name="glm-5.2") == 1_048_576
    assert cu.resolve_context_window(api_model="my-private-glm-5.1", name="内网模型") == 200_000


def test_parse_models_dev_takes_max_across_providers():
    raw = (
        b'{"provA": {"models": {"glm-5.2": {"limit": {"context": 1000000}}}},'
        b' "provB": {"models": {"glm-5.2": {"limit": {"context": 1048576}}}}}'
    )
    table = cu._parse_models_dev(raw)
    assert table["glm-5.2"] == 1_048_576


def test_estimate_tokens_cjk_weighting():
    # CJK ≈ 1 token/字；ASCII ≈ 0.25/字符；每条 +4 结构开销
    assert cu.estimate_text_tokens("你好世界") == 4
    assert cu.estimate_text_tokens("abcdefgh") == 2
    assert cu.estimate_context_tokens(["你好世界", "abcdefgh"]) == 4 + 4 + 2 + 4
    assert cu.estimate_context_tokens([]) == 0


def test_record_context_usage_anthropic_cache_fields():
    cu._ctx_tokens.set(None)
    cu.record_context_usage(
        {"usage": {"input_tokens": 100, "cache_read_input_tokens": 50, "cache_creation_input_tokens": 25}}
    )
    assert cu.take_context_tokens() == 175
    assert cu.take_context_tokens() is None  # 取后清空


def test_stash_pop_window_pairing():
    cu.stash_run_window("run_x", 200_000)
    cu.stash_run_context("run_x", 36_000)
    assert cu.pop_run_context("run_x") == 36_000
    assert cu.pop_run_window("run_x") == 200_000
    assert cu.pop_run_window("run_x") is None


@pytest.mark.parametrize("usage,expected", [
    (None, None), ({}, None), ("invalid", None),
    ({"prompt_tokens": 0}, 0),
    ({"prompt_tokens": True}, None),
    ({"prompt_tokens": -1}, None),
    ({"prompt_tokens": "12"}, None),
    ({"prompt_tokens": 1.5}, None),
    ({"prompt_tokens": 100, "prompt_tokens_details": {"cached_tokens": 60},
      "completion_tokens": 20, "completion_tokens_details": {"reasoning_tokens": 10}}, 100),
    ({"input_tokens": 100}, 100),
    ({"input_tokens": 100, "cache_read_input_tokens": 50,
      "cache_creation_input_tokens": 25, "output_tokens": 20}, 175),
    ({"input_tokens": 0, "cache_read_input_tokens": 0,
      "cache_creation_input_tokens": 0}, 0),
    ({"input_tokens": 10, "cache_read_input_tokens": -1}, None),
    ({"input_tokens": 10, "cache_read_input_tokens": "invalid"}, None),
    ({"input_tokens": True}, None),
])
def test_latest_usage_replaces_old_fact_without_coercion_or_double_count(usage, expected):
    cu.record_context_usage({"usage": {"prompt_tokens": 999}})
    cu.record_context_usage({"usage": usage})
    assert cu.take_context_tokens() == expected
    assert cu.take_context_tokens() is None


@pytest.mark.parametrize("tokens,expected", [(None, None), (0, 0), (True, None), (-1, None)])
def test_run_context_missing_and_zero_do_not_reuse_previous_turn(tokens, expected):
    cu.stash_run_context("usage-a", 999)
    cu.stash_run_context("usage-b", 321)
    cu.stash_run_context("usage-a", tokens)
    assert cu.pop_run_context("usage-a") == expected
    assert cu.pop_run_context("usage-b") == 321
