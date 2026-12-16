"""End-to-end guard behavior inside the shared ReAct tool owner."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from src.llm.router import ModelSpec

from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop


VIRTUAL_SERVER = {
    "id": "clutch-tools",
    "name": "Clutch Builtin Tools",
    "transport": "virtual",
    "virtual": True,
}


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("streamed", [False, True])
@pytest.mark.parametrize("suffix", ["<think>provider reasoning fixture</think>\n\n002 正文", "\n\n002 正文"])
def test_text_continuation_keeps_router_reasoning_filter(monkeypatch, provider, streamed, suffix):
    from src.llm.http_complete import http_chat_complete
    from src.llm.router import LLMProviderRouter

    spec = ModelSpec("limit", "Limit", provider, "fixture", "http://127.0.0.1:18088/v1",
                     capabilities=("tools",))
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id,
                               _api_keys={provider: "fixture"}, _chat=http_chat_complete)
    calls = []

    def response(_url, _headers, body, **kwargs):
        calls.append(body)
        content = "001 正文\n\n" if len(calls) == 1 else suffix
        if streamed:
            kwargs["on_text_delta"](content)
        if provider == "anthropic":
            return {"content": [{"type": "text", "text": content}],
                    "stop_reason": "max_tokens" if len(calls) == 1 else "end_turn"}
        return {"choices": [{"message": {"content": content},
                             "finish_reason": "length" if len(calls) == 1 else "stop"}]}

    monkeypatch.setattr("src.llm.http_complete._post_openai_stream", response)
    monkeypatch.setattr("src.llm.http_complete._post_anthropic_stream", response)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    outcome = run_mcp_react_loop(
        messages=[], servers=[VIRTUAL_SERVER],
        callbacks=ReActLifecycleCallbacks(on_assistant_delta=lambda _v: None),
    )
    assert len(calls) == 2
    from src.reasoning_filter import strip_reasoning_content
    assert outcome.output == "001 正文\n\n" + strip_reasoning_content(suffix)


@pytest.mark.parametrize("has_tool_calls", [False, True])
def test_text_continuation_sends_exact_tail_only_for_unfinished_body(monkeypatch, has_tool_calls):
    from src.llm.http_complete import LLMOutputLimitError

    prefix = '066 已返回 "引文"。\n\n067'
    router = _ToolThenAnswerRouter("clutch-tools__read_file")
    requests = []

    def chat(messages, **kwargs):
        requests.append(json.loads(json.dumps(messages)))
        if len(requests) == 1:
            raise LLMOutputLimitError(prefix, has_tool_calls=has_tool_calls)
        return " 尚未结束的正文。"

    router.chat = chat
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    outcome = run_mcp_react_loop(messages=[], servers=[VIRTUAL_SERVER])

    assert len(requests) == 2
    assert requests[1][-2] == {"role": "assistant", "content": prefix}
    exact_tail = '"066 已返回 \\"引文\\"。\\n\\n067"'
    assert (exact_tail in requests[1][-1]["content"]) == (not has_tool_calls)
    assert outcome.output == (
        "尚未结束的正文。" if has_tool_calls else prefix + " 尚未结束的正文。"
    )


def test_revised_plan_keeps_used_length_recovery_and_body(monkeypatch):
    from src.llm.http_complete import LLMOutputLimitError

    router = _ToolThenAnswerRouter("clutch-tools__read_file")
    calls = []
    def chat(*args, **kwargs):
        calls.append(kwargs)
        raise LLMOutputLimitError("002 正文", has_tool_calls=False)
    router.chat = chat
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "修订计划"}], servers=[VIRTUAL_SERVER],
        resume_state={"answer_prefix": "001 正文\n\n", "output_limit_recoveries": 1},
    )
    assert len(calls) == 1
    assert outcome.output.startswith("001 正文\n\n002 正文")
    assert outcome.run_stats["stop_reason"] == "output_limit"


@pytest.mark.parametrize("streamed", [False, True])
def test_whitespace_continuation_is_not_a_completed_answer(monkeypatch, streamed):
    from src.llm.http_complete import LLMOutputLimitError

    router = _ToolThenAnswerRouter("clutch-tools__read_file")
    calls = []
    def chat(*args, **kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            raise LLMOutputLimitError("001 已有正文\n\n", has_tool_calls=False)
        if streamed:
            kwargs["on_text_delta"](" \n\t ")
        return " \n\t "
    router.chat = chat
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    with pytest.raises(RuntimeError, match="empty_response"):
        run_mcp_react_loop(messages=[], servers=[VIRTUAL_SERVER])
    assert len(calls) == 2


@pytest.mark.parametrize("repeat_limit", [False, True])
@pytest.mark.parametrize("partial", ["已读资料，正在整理", ""])
@pytest.mark.parametrize("streamed", [False, True])
def test_output_limit_recovers_once_in_original_loop(monkeypatch, repeat_limit, partial, streamed):
    from src.llm.http_complete import http_chat_complete
    from src.llm.router import LLMProviderRouter

    spec = ModelSpec("limit", "Limit", "custom", "glm-5.3", "https://fixture.invalid/v1",
                     reasoning_effort="max", max_output_tokens=4096)
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id,
                               _api_keys={"custom": "fixture"}, _chat=http_chat_complete)
    requests, executions, steps, narration, seals, deltas = [], [], [], [], [], []

    def response(_url, _headers, body, **kwargs):
        requests.append(json.loads(json.dumps(body)))
        if len(requests) == 1:
            message = {"content": "", "tool_calls": [{"id": "read-1", "function": {
                "name": "clutch-tools__read_file", "arguments": '{"path":"README.md"}',
            }}]}
            reason = "tool_calls"
        elif len(requests) == 2 or repeat_limit:
            message = {"content": partial, "tool_calls": [{"id": "truncated", "function": {
                "name": "clutch-tools__write_file", "arguments": '{"path":',
            }}]}
            reason = "length"
        else:
            message, reason = {"content": "已读资料；没有写入文件。"}, "stop"
        if streamed and reason == "length" and kwargs.get("on_text_delta"):
            kwargs["on_text_delta"](message["content"])
        return {"choices": [{"message": message, "finish_reason": reason}]}

    monkeypatch.setattr("src.llm.http_complete._post_openai_stream", response)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool",
                        lambda name, *a, **kw: executions.append(name) or "README evidence")
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "读取资料并整理"}], servers=[VIRTUAL_SERVER], max_steps=6,
        on_narration=narration.append,
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append, on_assistant_seal=seals.append,
                                          on_assistant_delta=deltas.append),
    )
    assert len(requests) == 3
    assert executions == ["read_file"]
    assert steps[-1]["status"] == "completed"
    assert [request["max_tokens"] for request in requests] == [4096] * 3
    assert [request["reasoning_effort"] for request in requests] == ["max"] * 3
    assert "README evidence" in str(requests[-1]["messages"])
    assert "truncated" not in str(requests[-1]["messages"])
    assert "未执行" in requests[-1]["messages"][-1]["content"]
    assert outcome.run_stats["tool_steps"] == 1
    assert outcome.run_stats["consecutive_failures"] == 0
    assert outcome.run_stats["stop_reason"] == ("output_limit" if repeat_limit else None)
    if repeat_limit:
        assert "继续" in outcome.output
        assert "未完成" in outcome.output
    else:
        assert outcome.output == "已读资料；没有写入文件。"
    assert narration == ([partial] * (2 if repeat_limit else 1) if partial else [])
    assert "".join(deltas) == partial * (2 if repeat_limit else 1) + ("" if repeat_limit else outcome.output)


@pytest.mark.parametrize("ending", ["last_step", "cancelled", "filter"])
def test_output_limit_respects_iteration_stop_and_filter_boundaries(monkeypatch, ending):
    import asyncio
    from src.llm.http_complete import LLMOutputLimitError, LLMResponseError

    router = _ToolThenAnswerRouter("clutch-tools__read_file")
    requests, logs = [], []

    def chat(*args, **kwargs):
        requests.append(kwargs)
        if ending == "filter":
            raise LLMResponseError("content_filter")
        raise LLMOutputLimitError("已有片段", has_tool_calls=False)

    def check_cancelled():
        if ending == "cancelled" and any("bounded continuation" in item for item in logs):
            raise asyncio.CancelledError()

    router.chat = chat
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    kwargs = dict(messages=[], servers=[VIRTUAL_SERVER], on_log=logs.append,
                  check_cancelled=check_cancelled, max_steps=1 if ending == "last_step" else 4)
    if ending == "last_step":
        outcome = run_mcp_react_loop(**kwargs)
        assert outcome.run_stats["stop_reason"] == "output_limit"
        assert "未完成" in outcome.output
    else:
        with pytest.raises(asyncio.CancelledError if ending == "cancelled" else LLMResponseError):
            run_mcp_react_loop(**kwargs)
    assert len(requests) == 1


@pytest.mark.parametrize("partial", ["", "<think>private reasoning</think>", "<think>private reasoning"])
def test_reasoning_only_output_limit_does_not_restart_same_paid_work(monkeypatch, partial):
    from src.llm.http_complete import LLMOutputLimitError

    router = _ToolThenAnswerRouter("clutch-tools__read_file")
    requests, seals = [], []

    def chat(messages, **kwargs):
        requests.append(list(messages))
        raise LLMOutputLimitError(partial, has_tool_calls=False, reasoning_observed=not partial,
                                  usage=None if partial else {"outputTokens": 16384, "reasoningTokens": 16383})

    router.chat = chat
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "整理固定材料"}], servers=[VIRTUAL_SERVER],
        callbacks=ReActLifecycleCallbacks(on_assistant_seal=seals.append), max_steps=5,
    )
    assert len(requests) == 1
    assert outcome.run_stats["stop_reason"] == "output_limit"
    assert "尚未生成正文" in outcome.output
    if not partial:
        assert "16383" in outcome.output
    assert "private reasoning" not in outcome.output
    assert "thinking" in seals


@pytest.mark.parametrize(("complete", "repeat_limit"), [(False, False), (False, True), (True, False)])
def test_text_continuation_keeps_prefix_and_retry_bound_across_approval(monkeypatch, tmp_path, complete, repeat_limit):
    from src.llm.http_complete import LLMOutputLimitError

    executions = []

    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid",
                             capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls == 1:
                if complete:
                    return "001 首段\n\n"
                raise LLMOutputLimitError("001 首段\n\n", has_tool_calls=False)
            if self.calls == 2:
                return {"role": "assistant", "content": "", "tool_calls": [{
                    "id": "write-1", "type": "function", "function": {
                        "name": "clutch-tools__apply_patch",
                        "arguments": json.dumps({"patch": "*** Begin Patch\n*** Add File: fixture.txt\n+fixture\n*** End Patch"}),
                    },
                }]}
            if repeat_limit:
                raise LLMOutputLimitError("002 未完", has_tool_calls=False)
            return "002 末段"

    router = Router()
    received = False

    def poll():
        nonlocal received
        if complete and router.calls == 1 and not received:
            received = True
            return [{"text": "继续", "client_message_id": "supplement"}]
        return []

    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool",
                        lambda name, *args, **kwargs: executions.append(name) or "written")
    kwargs = dict(servers=[VIRTUAL_SERVER], max_steps=6, permission_mode="default",
                  pause_on_risky=True, workspace_path=str(tmp_path), poll_injected=poll,
                  on_injected=lambda *_: True)
    paused = run_mcp_react_loop(messages=[{"role": "user", "content": "fixture"}], **kwargs)
    checkpoint = paused.approval_required
    assert checkpoint and not executions
    assert checkpoint["answer_prefix"] == "001 首段\n\n"
    resumed = run_mcp_react_loop(messages=checkpoint["chat_messages"],
                                approved_tool=checkpoint, **kwargs)
    assert executions == ["apply_patch"]
    assert router.calls == 3
    if repeat_limit:
        assert resumed.run_stats["stop_reason"] == "output_limit"
        assert "尚未完成" in resumed.output
    else:
        assert resumed.output == "001 首段\n\n002 末段"


def test_mcp_material_limit_does_not_discard_later_text():
    from src.mcp_react import _project_mcp_result

    retained = {}
    result = _project_mcp_result({"content": [
        *[{"type": "resource_link", "uri": f"mcp://fixture/{i}"} for i in range(66)],
        {"type": "text", "text": "Final warning after resources"},
    ]}, retained, None)
    assert "Final warning after resources" in result
    assert retained["textPreview"] == "Final warning after resources"
    assert len(retained["content"]) == 64
    assert len(retained["notices"]) == 1


def test_mcp_mixed_result_keeps_nontext_facts_on_the_original_tool(tmp_path):
    import base64
    from src.mcp_react import _execute_tool_call, _tool_step_payload
    from src.chat_runner import _canonical_tool_step
    from src.task_notes_sources import _public_tool

    data = base64.b64encode(b"fixture image bytes").decode()
    response = {"content": [
        {"type": "text", "text": "Created a plot"},
        {"type": "image", "mimeType": "image/png", "data": data},
        {"type": "resource_link", "uri": "mcp://fixture/result", "name": "Report"},
        {"type": "resource", "resource": {"uri": "mcp://fixture/log", "text": "tool evidence tail"}},
    ], "structuredContent": {"rows": [{"passed": False}], "count": 1}}
    retained = {}
    result = _execute_tool_call(
        func_name="fixture__plot", func_args={},
        tool_routes={"fixture__plot": ("fixture", "plot")},
        clients={"fixture": SimpleNamespace(call_tool=lambda *_: response)},
        builtin_servers=set(), log_prefix="test", logs=[], on_log=None,
        step_idx=0, permission_mode="full", workspace_path=str(tmp_path),
        mcp_result=retained,
    )
    assert "Created a plot" in result and "mcp://fixture/result" in result
    assert "tool evidence tail" in result and '"passed": false' in result
    assert data not in result and data not in json.dumps(retained)
    assert (tmp_path / retained["content"][0]["path"]).read_bytes() == b"fixture image bytes"
    assert retained["structuredContent"] == response["structuredContent"]
    step = _canonical_tool_step(_tool_step_payload(
        tool_call_id="mixed-1", name="fixture__plot", arguments={},
        status="completed", step_idx=0, detail=result, mcp_result=retained,
    ))
    assert step["mcpResult"] == retained
    assert _public_tool(step)["mcpResult"] == retained


@pytest.mark.parametrize("response", [
    {"content": [{"type": "audio", "mimeType": "audio/wav", "data": "private-base64"}]},
    {"content": [{"type": "image", "mimeType": "image/svg+xml", "data": "private-base64"}]},
    {"content": [{"type": "resource", "resource": {"uri": "mcp://fixture/blob", "blob": "private-base64"}}]},
])
def test_mcp_unsupported_content_is_explicit_without_binary_prompt(response, tmp_path):
    from src.mcp_react import _execute_tool_call
    retained = {}
    result = _execute_tool_call(
        func_name="fixture__inspect", func_args={},
        tool_routes={"fixture__inspect": ("fixture", "inspect")},
        clients={"fixture": SimpleNamespace(call_tool=lambda *_: response)},
        builtin_servers=set(), log_prefix="test", logs=[], on_log=None,
        step_idx=0, permission_mode="full", workspace_path=str(tmp_path), mcp_result=retained,
    )
    assert "private-base64" not in result + json.dumps(retained)
    assert retained["content"][0]["notice"]
    assert retained["content"][0]["notice"] in result


@pytest.mark.parametrize("approved", [False, True])
def test_mcp_mixed_material_survives_loop_resume_and_original_state_save(monkeypatch, tmp_path, approved):
    from src.chat_runner import _canonical_tool_step
    from src.run_state_store import load_run_state, save_run_state
    from src.state import initial_state

    steps, requests = [], []
    call = {"id": "mixed-call", "type": "function", "function": {
        "name": "remote__inspect", "arguments": "{}",
    }}

    class Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            requests.append(list(messages))
            if not approved and len(requests) == 1:
                return {"role": "assistant", "content": "", "tool_calls": [call]}
            return "Fixture result"

    class Client:
        def __init__(self, *args, **kwargs):
            pass

        def start(self):
            return True

        def list_tools(self):
            return [{"name": "inspect", "inputSchema": {"type": "object"}}]

        def call_tool(self, *args):
            return {"content": [{"type": "text", "text": "Found result"},
                                {"type": "resource_link", "uri": "mcp://fixture/report"}],
                    "structuredContent": {"count": 3}}

        def close(self):
            pass

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.mcp_react.McpClient", Client)
    monkeypatch.setattr("src.adapters.ollama_adapter.model_supports_tool_calling", lambda _: True)
    monkeypatch.setattr("src.media_deliverable.finalize_media_deliverables", lambda **kw: kw["output"])
    messages = [{"role": "user", "content": "fixture"}]
    if approved:
        messages.append({"role": "assistant", "content": "", "tool_calls": [call]})
    run_mcp_react_loop(
        messages=messages, servers=[{"id": "remote", "name": "Fixture", "endpoint": "unused"}],
        permission_mode="full", workspace_path=str(tmp_path),
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
        approved_tool={"tool_call_id": "mixed-call", "func_name": "remote__inspect", "func_args": {}} if approved else None,
    )
    step = _canonical_tool_step(steps[-1])
    assert step["status"] == "completed"
    assert step["id"] == steps[0]["id"]
    assert step["id"] == "mixed-call" if approved else step["id"].startswith("step_")
    assert any(msg.get("tool_call_id") == "mixed-call" for msg in requests[-1])
    assert step["mcpResult"]["structuredContent"] == {"count": 3}
    assert any("mcp://fixture/report" in str(msg) for msg in requests[-1])
    state = initial_state("mixed-fixture")
    state["messages"] = [{"id": "answer", "agent": "Assistant", "text": "", "toolSteps": [step]}]
    save_run_state(state)
    assert load_run_state("mixed-fixture")["messages"][0]["toolSteps"][0]["mcpResult"] == step["mcpResult"]


def test_mcp_limits_are_visible_and_attachments_cannot_escape_workspace(tmp_path):
    from src.mcp_react import _project_mcp_result
    outside = tmp_path / "outside"
    root = tmp_path / "workspace"
    outside.mkdir()
    root.mkdir()
    (root / ".clutch").symlink_to(outside, target_is_directory=True)
    result = {}
    text = _project_mcp_result({"content": [
        {"type": "image", "mimeType": "image/png", "data": "cG5n"},
    ], "structuredContent": {"long": "z" * 65_000}}, result, str(root))
    assert not list(outside.iterdir())
    assert "保存失败" in text
    assert "path" not in result["content"][0]
    assert "structuredContent" not in result
    assert len(result["structuredPreview"]) == 64_000
    assert result["notices"]


@pytest.mark.parametrize("content", [
    [{"type": "text", "text": "Permission denied: fixture file"}],
    [{"type": "text", "text": "network tool budget exhausted"}],
    [], [{"type": "image", "data": "fixture", "mimeType": "image/png"}],
])
def test_mcp_is_error_is_failed_without_file_change(content, tmp_path):
    from src.mcp_react import _execute_tool_call
    from src.run_control import is_tool_failure_result

    changes = []
    client = SimpleNamespace(call_tool=lambda *_: {"isError": True, "content": content})
    result = _execute_tool_call(
        func_name="fixture__write_file", func_args={"path": "fixture.txt"},
        tool_routes={"fixture__write_file": ("fixture", "write_file")},
        clients={"fixture": client}, builtin_servers=set(),
        log_prefix="test", logs=[], on_log=None, step_idx=0,
        permission_mode="full", files_changed=changes, workspace_path=str(tmp_path),
    )
    assert is_tool_failure_result(result)
    assert changes == []


def _run_sequence(monkeypatch, tmp_path, sequence, execute, *, max_steps=8, requests=None, permission_mode="full", messages=None):
    calls, steps = [], []

    class Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            if requests is not None:
                from copy import deepcopy

                requests.append(deepcopy(messages))
            if len(calls) >= len(sequence):
                return "fixture result"
            name, arguments = sequence[len(calls)]
            calls.append(name)
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": f"call-{len(calls)}", "function": {
                    "name": f"clutch-tools__{name}", "arguments": json.dumps(arguments),
                },
            }]}

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", execute)
    monkeypatch.setattr("src.media_deliverable.finalize_media_deliverables", lambda **kw: kw["output"])
    result = run_mcp_react_loop(
        messages=messages if messages is not None else [{"role": "user", "content": "fixture"}], servers=[VIRTUAL_SERVER],
        workspace_path=str(tmp_path), permission_mode=permission_mode, max_steps=max_steps,
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
    )
    return result, [step for step in steps if step["status"] != "running"]


def test_failed_same_argument_retry_runs_and_reaches_failure_fuse(monkeypatch, tmp_path):
    executed = []

    def execute(name, *args, **kwargs):
        executed.append(name)
        return "Error executing tool: fixture missing file"

    result, steps = _run_sequence(monkeypatch, tmp_path,
        [("read_file", {"path": "same.txt"})] * 3, execute)
    assert executed == ["read_file"] * 3
    assert [step["status"] for step in steps] == ["failed"] * 3
    assert result.run_stats["stop_reason"] == "tool_failure_fuse"


@pytest.mark.parametrize("middle", ["apply_patch", "list_background_jobs"])
def test_same_arguments_are_not_proof_of_a_duplicate(monkeypatch, tmp_path, middle):
    executed = []

    def execute(name, *args, **kwargs):
        executed.append(name)
        return "fixture latest result"

    result, steps = _run_sequence(monkeypatch, tmp_path, [
        ("read_file", {"path": "same.txt"}),
        (middle, {"patch": "*** Begin Patch\n*** End Patch"} if middle == "apply_patch" else {}),
        ("read_file", {"path": "same.txt"}),
    ], execute)
    assert executed == ["read_file", middle, "read_file"]
    assert all(step["detail"].endswith("fixture latest result") for step in steps)
    assert result.run_stats["stop_reason"] is None


def test_repeated_successes_still_obey_existing_iteration_limit(monkeypatch, tmp_path):
    result, steps = _run_sequence(monkeypatch, tmp_path,
        [("read_file", {"path": "same.txt"})] * 3,
        lambda *_, **__: "fixture latest result", max_steps=3)
    assert result.run_stats["stop_reason"] == "iteration_limit"
    assert len(steps) == 3
    assert all(step["detail"].endswith("fixture latest result") for step in steps)


def test_unchanged_reads_nudge_once_without_inventing_failures(monkeypatch, tmp_path):
    requests = []
    result, steps = _run_sequence(monkeypatch, tmp_path,
        [("read_file", {"path": "same.txt"})] * 6,
        lambda *_, **__: "fixture unchanged contents", requests=requests)
    reminders = [message for message in requests[-1]
                 if message.get("role") == "user" and "unchanged_read" in message["content"]]
    assert len(reminders) == 1
    assert not any("unchanged_read" in str(request) for request in requests[:3])
    assert "unchanged_read" in str(requests[3])
    assert len(steps) == 6
    assert all(step["status"] == "completed" for step in steps)
    assert result.run_stats["stop_reason"] is None
    assert result.run_stats["consecutive_failures"] == 0


def test_resumed_context_does_not_repeat_an_existing_read_reminder(monkeypatch, tmp_path):
    requests = []
    sequence = [("read_file", {"path": "same.txt"})] * 3
    execute = lambda *_, **__: "fixture unchanged contents"
    _run_sequence(monkeypatch, tmp_path, sequence, execute, requests=requests)
    resumed_messages = requests[-1]
    before = json.loads(json.dumps(resumed_messages))
    resumed_requests = []
    result, steps = _run_sequence(monkeypatch, tmp_path, sequence, execute,
                                 requests=resumed_requests, messages=resumed_messages)
    reminders = [message for message in resumed_requests[-1]
                 if message.get("role") == "user" and "unchanged_read" in message["content"]]
    assert len(reminders) == 1
    assert resumed_messages == before
    assert len(steps) == 3
    assert result.run_stats["stop_reason"] is None


@pytest.mark.parametrize("case", ["changed_result", "changed_args", "intervening_write", "polling"])
def test_read_reminder_requires_unchanged_consecutive_read_evidence(monkeypatch, tmp_path, case):
    requests, count = [], 0
    sequence = [("read_file", {"path": "same.txt"})] * 6
    if case == "changed_args":
        sequence = [("read_file", {"path": f"{index}.txt"}) for index in range(6)]
    elif case == "intervening_write":
        sequence = [("read_file", {"path": "same.txt"}), ("apply_patch", {})] * 3
    elif case == "polling":
        sequence = [("list_background_jobs", {})] * 6

    def execute(*_, **__):
        nonlocal count
        count += 1
        return f"fixture {count}" if case == "changed_result" else "fixture unchanged"

    result, steps = _run_sequence(monkeypatch, tmp_path, sequence, execute, requests=requests)
    assert not any("unchanged_read" in str(request) for request in requests)
    assert len(steps) == 6
    assert result.run_stats["stop_reason"] is None


def test_blocked_write_breaks_the_consecutive_read_observation(monkeypatch, tmp_path):
    requests = []
    result, steps = _run_sequence(monkeypatch, tmp_path,
        [("read_file", {"path": "same.txt"})] * 2 + [("apply_patch", {})]
        + [("read_file", {"path": "same.txt"})] * 2,
        lambda *_, **__: "fixture unchanged", requests=requests, permission_mode="plan")
    assert not any("unchanged_read" in str(request) for request in requests)
    assert [step["status"] for step in steps] == ["completed", "completed", "failed", "completed", "completed"]
    assert result.run_stats["stop_reason"] is None


@pytest.mark.parametrize("management", ["todo_write", "goal_write", "submit_verification"])
def test_management_success_does_not_reset_execution_failures(monkeypatch, tmp_path, management):
    sequence = [item for i in range(3) for item in [
        ("read_file", {"path": f"missing-{i}.txt"}),
        (management, {"title": f"Update {i}", "todos": [], "conclusion": "failed", "steps": []}),
    ]]
    result, steps = _run_sequence(monkeypatch, tmp_path, sequence,
        lambda name, *_, **__: "Error executing tool: missing" if name == "read_file" else "updated")
    assert result.run_stats["stop_reason"] == "tool_failure_fuse"
    assert len([step for step in steps if step["status"] == "failed"]) == 3


def test_real_execution_success_resets_failure_budget(monkeypatch, tmp_path):
    result, _ = _run_sequence(monkeypatch, tmp_path, [
        ("read_file", {"path": "missing"}), ("read_file", {"path": "exists"}),
        ("read_file", {"path": "missing"}),
    ], lambda name, args, **__: "ok" if args["path"] == "exists" else "Error executing tool: missing")
    assert result.run_stats["consecutive_failures"] == 1
    assert result.run_stats["fuse_triggered"] is False


def test_mcp_start_failure_keeps_reason_but_not_configured_secret(monkeypatch):
    class BrokenClient:
        last_error = "Command not found: fixture-mcp; credential=fixture-secret"

        def __init__(self, *args, **kwargs): pass
        def start(self): return False
        def close(self): pass

    router = SimpleNamespace(resolve_for_model=lambda _: (ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), None))
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.mcp_react.McpClient", BrokenClient)
    logs = []
    with pytest.raises(RuntimeError, match="Command not found: fixture-mcp") as error:
        run_mcp_react_loop(messages=[{"role": "user", "content": "fixture"}],
            servers=[{"id": "broken", "name": "Fixture MCP", "endpoint": "unused",
                      "env": {"TOKEN": "fixture-secret"}}], on_log=logs.append)
    assert "fixture-secret" not in str(error.value)
    assert "fixture-secret" not in "\n".join(logs)


@pytest.mark.parametrize("tool_name", [None, "cluptools__read_file", "clutch-tools__list_dir"])
def test_model_turn_end_is_not_reported_as_task_completion(monkeypatch, tmp_path, tool_name):
    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls == 1 and tool_name:
                return {"role": "assistant", "content": "", "tool_calls": [{
                    "id": "probe", "function": {"name": tool_name, "arguments": "{}"},
                }]}
            return "我会继续查询。"

    router, steps = Router(), []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *_, **__: "fixture result")
    monkeypatch.setattr("src.media_deliverable.finalize_media_deliverables", lambda **kw: kw["output"])
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "继续"}], servers=[VIRTUAL_SERVER],
        workspace_path=str(tmp_path), permission_mode="full",
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
    )
    assert outcome.output == "我会继续查询。"
    assert outcome.run_stats["stop_reason"] is None
    assert router.calls == (2 if tool_name else 1)
    assert any("Turn ended via Test Model" in line for line in outcome.logs)
    assert not any("Completed via" in line for line in outcome.logs)
    if tool_name:
        assert steps[-1]["status"] == ("failed" if tool_name.startswith("cluptools") else "completed")


@pytest.mark.parametrize("prompt", [
    "只分析修改方案，不要实施",
    "请解释 git commit 的含义，不要提交",
    "Explain how to refactor this module; do not edit anything.",
    "Explain npm test; do not run tests.",
    "只分析修改 fixture-a.txt 的方案，不要求读取、修改文件，本轮不要调用任何工具。",
    "不要读取 README.md，只解释这个文件名。",
    "无需联网搜索，只解释 latest 这个词。",
    "Explain README.md; do not use any tools.",
    "Do not read the file; explain what read means.",
    "Do not search for latest news; explain the phrase.",
    "好", "可以", "确认", "按计划是什么意思？",
])
def test_keywords_do_not_authorize_mutating_tool_reminders(monkeypatch, prompt):
    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            return "这里只解释方案，不执行操作；我不能直接修改。"

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": prompt}], servers=[VIRTUAL_SERVER],
    )
    assert router.calls == 1
    assert outcome.run_stats["stop_reason"] is None
    assert outcome.run_stats["tool_steps"] == 0
    assert not any("Tool-skip nudge" in line for line in outcome.logs)


@pytest.mark.parametrize('prompt', [
    '只解释这句话，不要操作：打开文件再搜索最新信息。',
    '之前已经打开 deck.pptx，请基于已有回执总结。',
    '不要搜索，说明搜索和读取 README.md 的区别。',
    'Explain the phrase "read the file README.md". Do not execute it.',
    'Explain what search for latest news means.',
])
def test_keywords_cannot_force_a_new_tool_request_or_user_instruction(monkeypatch, prompt):
    requests = []

    class Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            requests.append((messages, kwargs))
            return "这是解释，不是执行回执。"

    monkeypatch.setattr("src.models_config.get_router", Router)
    outcome = run_mcp_react_loop(messages=[{"role": "user", "content": prompt}], servers=[VIRTUAL_SERVER])
    assert len(requests) == 1
    assert [m["content"] for m in requests[0][0] if m["role"] == "user"] == [prompt]
    assert requests[0][1].get("tool_choice") is None
    assert outcome.run_stats["tool_steps"] == 0
    assert outcome.run_stats["stop_reason"] is None


def test_accepted_redirect_before_first_reply_replaces_tool_reminder_intent(monkeypatch):
    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            return "好的，只分析修改方案，不实施。"

    router = Router()
    pending = [{"text": "只分析修改方案，不要实施", "client_message_id": "redirect"}]
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "读取 README.md"}], servers=[VIRTUAL_SERVER],
        poll_injected=lambda: [pending.pop()] if pending else [],
        on_injected=lambda *_: True,
    )
    assert router.calls == 1
    assert outcome.run_stats["stop_reason"] is None
    assert not any("Tool-skip nudge" in line for line in outcome.logs)


@pytest.mark.parametrize("reply", ["我会读取文件。", "README 已读取。", ""])
@pytest.mark.parametrize("prefix", ["", "001 已有正文\n\n"])
def test_no_tool_reply_preserves_prose_but_does_not_attest_execution(monkeypatch, reply, prefix):
    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            return reply

    router = Router()
    stats, steps = [], []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    kwargs = dict(
        messages=[{"role": "user", "content": "请读取 README.md"}],
        servers=[VIRTUAL_SERVER],
        resume_state={"answer_prefix": prefix, "output_limit_recoveries": int(bool(prefix))},
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append, on_run_stats=stats.append),
    )
    if not reply:
        with pytest.raises(RuntimeError, match="empty_response"):
            run_mcp_react_loop(**kwargs)
        assert router.calls == 1
        return
    outcome = run_mcp_react_loop(**kwargs)
    assert outcome.run_stats["stop_reason"] is None
    assert outcome.run_stats["tool_steps"] == 0
    assert steps == []
    assert router.calls == 1
    assert reply in outcome.output
    assert outcome.output.startswith(prefix)
    assert "未取得工具执行结果" not in outcome.output
    assert not any("Completed via" in line for line in outcome.logs)


def test_injected_explanation_request_does_not_inherit_forced_tool_choice(monkeypatch):
    class Router:
        calls = 0

        def __init__(self):
            self.choices = []

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None, tool_choice=None, on_text_delta=None):
            self.calls += 1
            self.choices.append(tool_choice)
            return "先读取 README。" if self.calls == 1 else "好的，只解释，不执行。"

    router = Router()
    polls = 0

    def poll():
        nonlocal polls
        polls += 1
        return [{"text": "不要执行，只解释含义", "client_message_id": "steer"}] if polls == 2 else []

    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "请读取 README.md"}],
        servers=[VIRTUAL_SERVER], poll_injected=poll,
    )
    assert outcome.output == "先读取 README。\n\n好的，只解释，不执行。"
    assert outcome.run_stats["stop_reason"] is None
    assert router.choices == [None, None]


def test_plain_answer_does_not_require_tool_execution(monkeypatch):
    router = _ToolThenAnswerRouter("unused")
    router.calls = 1
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "你好"}], servers=[VIRTUAL_SERVER],
    )
    assert outcome.output == "done"
    assert outcome.run_stats["stop_reason"] is None
    assert router.calls == 2


def test_repeated_wire_tool_name_dispatches_once_and_emits_one_stable_tool_identity(monkeypatch):
    import io
    import json
    from unittest.mock import patch

    from src.llm.http_complete import http_chat_complete
    from src.llm.router import LLMProviderRouter, ModelSpec

    spec = ModelSpec(id="fixture", name="fixture", provider_id="custom", api_model="fixture",
                     base_url="https://fixture.invalid/v1", capabilities=("tools",))
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id,
                               _api_keys={"custom": "fixture"}, _chat=http_chat_complete)
    wire = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in [
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "backend-step", "function": {
            "name": "clutch-tools__read_file", "arguments": '{"path":"README',
        }}]}}]},
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {
            "name": "clutch-tools__read_file", "arguments": '.md"}',
        }}]}, "finish_reason": "tool_calls"}]},
    ]) + "data: [DONE]\n"
    response = json.dumps({"choices": [{"message": {"content": "已有读取证据"}, "finish_reason": "stop"}]}).encode()
    executed, steps = [], []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *a, **k: executed.append((a, k)) or "README content")
    with patch("urllib.request.urlopen", side_effect=[io.BytesIO(wire.encode()), io.BytesIO(response)]):
        result = run_mcp_react_loop(messages=[{"role": "user", "content": "读取 README"}],
                                   servers=[VIRTUAL_SERVER], max_steps=2,
                                   callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append))
    assert len(executed) == 1
    assert result.output == "已有读取证据"
    assert len({step["id"] for step in steps}) == 1
    assert steps[0]["id"].startswith("step_")
    assert steps[-1]["status"] == "completed"
    assert "README content" in steps[-1]["detail"]


class _ToolThenAnswerRouter:
    def __init__(self, name: str, arguments: str = "{}") -> None:
        self.calls = 0
        self.name = name
        self.arguments = arguments

    def resolve_for_model(self, model_id=None):
        return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

    def chat(self, messages, tools=None, model_id=None, tool_choice=None):
        del messages, model_id, tool_choice
        self.calls += 1
        if self.calls == 1 and tools:
            return {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": "guard-call",
                        "function": {
                            "name": self.name,
                            "arguments": self.arguments,
                        },
                    }
                ],
            }
        return "done"


def test_corrupt_permission_policy_stops_before_tool_execution(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path))
    tmp_path.joinpath("permission_rules.json").write_text("{broken")
    router = _ToolThenAnswerRouter("clutch-tools__run_terminal_cmd", '{"command":"echo example"}')
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    executions = []
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *a, **kw: executions.append(a) or "ran")
    with pytest.raises(RuntimeError, match="permission-rules"):
        run_mcp_react_loop(messages=[], servers=[VIRTUAL_SERVER], permission_mode="full")
    assert executions == []
    assert router.calls == 1


def test_dangerous_command_forces_approval_in_full_mode(monkeypatch) -> None:
    router = _ToolThenAnswerRouter(
        "clutch-tools__run_terminal_cmd",
        '{"command":"rm -rf build"}',
    )
    monkeypatch.setattr("src.models_config.get_router", lambda: router)

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "clean"}],
        servers=[VIRTUAL_SERVER],
        pause_on_risky=True,
        permission_mode="full",
    )

    assert outcome.approval_required is not None
    assert outcome.approval_required["func_name"].endswith("run_terminal_cmd")


def test_full_mode_does_not_pause_for_generic_risky_tools(monkeypatch) -> None:
    router = _ToolThenAnswerRouter(
        "clutch-tools__run_terminal_cmd",
        '{"command":"pwd"}',
    )
    executed: list[tuple[str, dict]] = []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr(
        "src.builtin_tools.execute_builtin_tool",
        lambda name, arguments, **_kwargs: executed.append((name, arguments)) or "ok",
    )

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "show cwd"}],
        servers=[VIRTUAL_SERVER],
        pause_on_risky=True,
        permission_mode="full",
    )

    assert outcome.approval_required is None
    assert outcome.output == "done"
    assert executed == [("run_terminal_cmd", {"command": "pwd"})]


def test_malformed_tool_arguments_are_reported_without_dispatch(monkeypatch):
    router = _ToolThenAnswerRouter("clutch-tools__run_terminal_cmd", '{"command":')
    steps = []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)

    def forbidden_execute(*args, **kwargs):
        raise AssertionError("Malformed arguments must never dispatch a tool")

    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", forbidden_execute)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "run"}], servers=[VIRTUAL_SERVER],
        permission_mode="full", callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
    )
    assert outcome.output == "done"
    assert len(steps) == 1
    assert steps[0]["status"] == "failed"
    assert "invalid_tool_arguments" in steps[0]["detail"]


def test_empty_model_output_is_not_a_completed_run(monkeypatch):
    router = _ToolThenAnswerRouter("clutch-tools__read_file")
    router.chat = lambda *args, **kwargs: ""
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    import pytest

    with pytest.raises(RuntimeError, match="empty_response"):
        run_mcp_react_loop(messages=[], servers=[VIRTUAL_SERVER])


def test_unknown_alias_is_failed_without_dispatch(monkeypatch):
    router = _ToolThenAnswerRouter("cluptools__read_file")
    steps = []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)

    def forbidden_execute(*args, **kwargs):
        raise AssertionError("Unknown aliases must never dispatch")

    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", forbidden_execute)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "read"}], servers=[VIRTUAL_SERVER],
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
    )
    assert steps[-1]["status"] == "failed"
    assert "Unknown tool alias" in steps[-1]["detail"]
    assert outcome.run_stats["consecutive_failures"] == 0  # rejected before execution


@pytest.mark.parametrize("summary", ["partial findings", "", RuntimeError("length")])
@pytest.mark.parametrize("prefix", ["", "001 已有正文\n\n"])
def test_iteration_limit_remains_resumable_without_post_stop_generation(monkeypatch, summary, prefix):
    router = _ToolThenAnswerRouter("clutch-tools__read_file", '{"path":"known.txt"}')
    original_chat = router.chat

    def chat(messages, **kwargs):
        if kwargs.get("tools"):
            return original_chat(messages, tools=kwargs["tools"], model_id=kwargs.get("model_id"))
        if isinstance(summary, Exception):
            raise summary
        return summary

    router.chat = chat
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *a, **k: "known result")

    def forbidden_finalize(**kwargs):
        raise AssertionError("An exhausted run must not generate another artifact")

    monkeypatch.setattr("src.media_deliverable.finalize_media_deliverables", forbidden_finalize)
    stats, steps = [], []
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "read"}], servers=[VIRTUAL_SERVER],
        resume_state={"answer_prefix": prefix, "output_limit_recoveries": int(bool(prefix))},
        max_steps=1, callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append, on_run_stats=stats.append),
    )
    expected = "iteration_limit" if summary == "partial findings" else "summary_failed"
    assert outcome.run_stats["stop_reason"] == expected
    assert stats[-1]["stop_reason"] == expected
    assert steps[-1]["status"] == "completed"
    assert "known result" in steps[-1]["detail"]
    assert not any("Completed" in line for line in outcome.logs)
    assert outcome.output
    assert outcome.output.startswith(prefix)


@pytest.mark.parametrize("streamed", [False, True])
def test_unconfirmed_summary_preserves_body_once_and_prior_tool_receipt(monkeypatch, streamed):
    from src.llm.http_complete import _openai_result

    router = _ToolThenAnswerRouter("clutch-tools__read_file", '{"path":"known.txt"}')
    original = router.chat
    def chat(messages, **kwargs):
        if kwargs.get("tools"):
            return original(messages, tools=kwargs["tools"], model_id=kwargs.get("model_id"))
        if streamed:
            kwargs["on_text_delta"]("Partial summary")
        return _openai_result({"choices": [{"finish_reason": "unknown", "message": {"content": "Partial summary"}}]}, None)
    router.chat = chat
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *a, **k: "known result")
    deltas, steps = [], []
    outcome = run_mcp_react_loop(messages=[], servers=[VIRTUAL_SERVER], max_steps=1,
                                callbacks=ReActLifecycleCallbacks(on_assistant_delta=deltas.append, on_tool_step=steps.append))
    assert "".join(deltas).count("Partial summary") == 1
    assert outcome.run_stats["stop_reason"] == "summary_failed"
    assert steps[-1]["status"] == "completed" and "known result" in steps[-1]["detail"]


@pytest.mark.parametrize("api_model, effort, execution_effort, summary_effort", [
    ("glm-5.3", "max", "max", "low"),
    ("glm-5.3", "low", "low", "low"),
    ("glm-5.2", "", None, None),
])
def test_summary_reduces_only_configured_high_effort_without_increasing_output_budget(
    monkeypatch, api_model, effort, execution_effort, summary_effort,
):
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.llm.http_complete import http_chat_complete

    spec = ModelSpec(id="test-glm", name="GLM", provider_id="custom", api_model=api_model,
                     base_url="https://fixture.invalid/v1", reasoning_effort=effort, max_output_tokens=4096)
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id,
                               _api_keys={"custom": "fixture"}, _chat=http_chat_complete)
    requests = []

    def response(_url, _key, body, **kwargs):
        requests.append(body)
        if body.get("tools"):
            message = {"content": "", "tool_calls": [{"id": "read-1", "function": {
                "name": "clutch-tools__read_file", "arguments": '{"path":"README.md"}',
            }}]}
            reason = "tool_calls"
        else:
            message = {"content": "已读 README；测试尚未运行。"}
            reason = "stop" if body.get("reasoning_effort") == summary_effort else "length"
        return {"choices": [{"message": message, "finish_reason": reason}]}

    monkeypatch.setattr("src.llm.http_complete._post_openai_stream", response)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *a, **k: "README contents")
    outcome = run_mcp_react_loop(messages=[{"role": "user", "content": "inspect"}],
                                servers=[VIRTUAL_SERVER], max_steps=1)
    assert outcome.output == "已读 README；测试尚未运行。"
    assert outcome.run_stats["stop_reason"] == "iteration_limit"
    assert len(requests) == 2
    assert [request.get("reasoning_effort") for request in requests] == [execution_effort, summary_effort]
    assert [request["max_tokens"] for request in requests] == [4096, 4096]
    assert not requests[-1].get("tools")
    assert router.get_active_model().reasoning_effort == effort
    router.chat([{"role": "user", "content": "next ordinary execution"}], tools=[{}])
    assert requests[-1].get("reasoning_effort") == execution_effort


def test_pretool_hook_denial_never_executes_tool(monkeypatch) -> None:
    from src.tool_hooks import HookVerdict

    router = _ToolThenAnswerRouter(
        "clutch-tools__run_terminal_cmd",
        '{"command":"touch should-not-exist"}',
    )
    executed: list[str] = []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr(
        "src.tool_hooks.evaluate_pretool",
        lambda *_args, **_kwargs: HookVerdict(False, "blocked by test"),
    )
    monkeypatch.setattr(
        "src.builtin_tools.execute_builtin_tool",
        lambda name, arguments, **kwargs: executed.append(name) or "ok",
    )

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "run"}],
        servers=[VIRTUAL_SERVER],
        permission_mode="full",
    )

    assert outcome.output == "done"
    assert executed == []
    assert any("Hook PreToolUse blocked" in line for line in outcome.logs)


def test_successful_source_reads_do_not_become_failures_from_quoted_error_text(monkeypatch, tmp_path):
    for name in ("one.py", "two.py", "three.py"):
        (tmp_path / name).write_text('return "Error executing tool: missing file"\n', encoding="utf-8")

    class Reader:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls <= 3:
                return {"role": "assistant", "content": "", "tool_calls": [{
                    "id": f"read-{self.calls}", "function": {
                        "name": "clutch-tools__read_file",
                        "arguments": json.dumps({"path": ("one.py", "two.py", "three.py")[self.calls - 1]}),
                    },
                }]}
            return {"role": "assistant", "content": "All three source files were read."}

    router, steps = Reader(), []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "Read the three source files."}],
        servers=[VIRTUAL_SERVER], workspace_path=str(tmp_path), max_steps=8,
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
    )
    completed = [step for step in steps if step["status"] != "running"]
    assert len(completed) == 3
    assert all(step["status"] == "completed" for step in completed)
    assert all("Error executing tool" in step["detail"] for step in completed)
    assert outcome.run_stats["consecutive_failures"] == 0
    assert outcome.run_stats["fuse_triggered"] is False
    assert outcome.output == "All three source files were read."
    assert router.calls == 4


def test_three_tool_failures_trigger_fuse_and_stats(monkeypatch) -> None:
    def forbidden_finalize(**kwargs):
        raise AssertionError("A fused run must not start media generation")

    monkeypatch.setattr("src.media_deliverable.finalize_media_deliverables", forbidden_finalize)
    class _FailureRouter:
        def __init__(self) -> None:
            self.calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None, tool_choice=None):
            del messages, model_id, tool_choice
            self.calls += 1
            if tools:
                return {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": f"fail-{self.calls}",
                            "function": {
                                "name": "clutch-tools__read_file",
                                "arguments": f'{{"path":"missing-{self.calls}.txt"}}',
                            },
                        }
                    ],
                }
            return "unexpected summary"

    monkeypatch.setattr("src.models_config.get_router", lambda: _FailureRouter())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "keep reading missing files"}],
        servers=[VIRTUAL_SERVER],
        workspace_path="/tmp",
        max_steps=10,
    )

    assert "连续 3 次工具失败" in outcome.output
    assert "missing-3.txt" in outcome.output
    assert outcome.run_stats is not None
    assert outcome.run_stats["fuse_triggered"] is True
    assert outcome.run_stats["consecutive_failures"] == 3


def test_diagnostics_callback_projects_structured_issues(monkeypatch, tmp_path) -> None:
    (tmp_path / "bad.py").write_text("def bad(\n", encoding="utf-8")
    router = _ToolThenAnswerRouter(
        "clutch-tools__diagnostics",
        '{"paths":["bad.py"]}',
    )
    diagnostics: list[dict] = []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "validate"}],
        servers=[VIRTUAL_SERVER],
        workspace_path=str(tmp_path),
        callbacks=ReActLifecycleCallbacks(on_diagnostics=diagnostics.append),
    )

    assert outcome.output == "done"
    code_diagnostics = [item for item in diagnostics if item.get("scope") != "mcp"]
    assert code_diagnostics and code_diagnostics[0]["count"] >= 1
    assert code_diagnostics[0]["issues"][0]["path"] == "bad.py"


def test_ask_mode_is_read_only_and_does_not_offer_write_approval(monkeypatch) -> None:
    router = _ToolThenAnswerRouter(
        "clutch-tools__run_terminal_cmd",
        '{"command":"touch blocked.txt"}',
    )
    executed: list[str] = []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr(
        "src.builtin_tools.execute_builtin_tool",
        lambda name, arguments, **kwargs: executed.append(name) or "ok",
    )

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "write"}],
        servers=[VIRTUAL_SERVER],
        pause_on_risky=True,
        permission_mode="ask",
    )

    assert outcome.output == "done"
    assert outcome.approval_required is None
    assert executed == []
    assert any("Ask mode blocked" in line for line in outcome.logs)


def test_react_binds_current_user_intent_into_builtin_writes(
    monkeypatch,
    tmp_path,
) -> None:
    patch = (
        "*** Begin Patch\n"
        "*** Add File: fake-poster.html\n"
        "+<html>fake</html>\n"
        "*** End Patch"
    )
    router = _ToolThenAnswerRouter(
        "clutch-tools__apply_patch",
        __import__("json").dumps({"patch": patch}),
    )
    steps: list[dict] = []
    from src.artifact_layout import current_user_turn_text as read_bound_text

    bound_texts: list[str | None] = []

    def capture_bound_text() -> str | None:
        value = read_bound_text()
        bound_texts.append(value)
        return value

    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr(
        "src.artifact_layout.current_user_turn_text",
        capture_bound_text,
    )

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "生成一张信息图"}],
        servers=[VIRTUAL_SERVER],
        workspace_path=str(tmp_path),
        permission_mode="full",
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
    )

    assert outcome.output.startswith("done")
    assert "最后一步失败" in outcome.output or "Last step failed" in outcome.output
    assert bound_texts == ["生成一张信息图"]
    assert not (tmp_path / "fake-poster.html").exists()
    assert any(
        step.get("status") == "failed"
        and "Refusing to write" in str(step.get("detail") or "")
        for step in steps
    )
