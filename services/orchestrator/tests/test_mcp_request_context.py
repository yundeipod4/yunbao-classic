"""The request view bounds tool text without rewriting execution evidence."""

from copy import deepcopy
from types import SimpleNamespace

import pytest

from src.mcp_react import _router_chat, ReActLifecycleCallbacks, run_mcp_react_loop
from src.llm.router import ModelSpec


def tool_history():
    messages = [{"role": "user", "content": "Keep the task and all original evidence."}]
    for index in range(6):
        messages.extend([
            {"role": "assistant", "content": "", "reasoning_content": "original reasoning",
             "tool_calls": [{"id": f"call-{index}", "type": "function", "function": {
                 "name": "clutch-tools__read_file", "arguments": '{"path":"fixture.md"}',
             }}]},
            {"role": "tool", "tool_call_id": f"call-{index}",
             "content": f"HEAD-{index}\n" + "正文证据\n" * 9000 + f"\nTAIL-{index}"},
        ])
    messages.extend([
        {"role": "assistant", "content": "", "tool_calls": [{
            "id": "small", "type": "function", "function": {
                "name": "clutch-tools__list_dir", "arguments": "{}",
            },
        }]},
        {"role": "tool", "tool_call_id": "small", "content": "ok"},
    ])
    return messages


def assert_bounded_request(actual, original):
    assert len(actual) == len(original)
    tools = [message for message in actual if message["role"] == "tool"]
    assert sum(len(message["content"]) for message in tools) <= 64_000
    for sent, raw in zip(actual, original):
        if raw["role"] != "tool" or raw["content"] == "ok":
            assert sent == raw
            continue
        assert sent["tool_call_id"] == raw["tool_call_id"]
        assert len(sent["content"]) <= 32_000
        assert sent["content"].startswith(raw["content"].splitlines()[0])
        assert sent["content"].endswith(raw["content"].splitlines()[-1])
        assert "omitted" in sent["content"]
        assert "not the complete result" in sent["content"]


@pytest.mark.parametrize("fallback", [False, True])
def test_each_request_and_tools_fallback_bounds_only_tool_text(fallback):
    messages = tool_history()
    original = deepcopy(messages)
    sent = []

    def chat(view, **kwargs):
        sent.append(deepcopy(view))
        if fallback and len(sent) == 1:
            raise RuntimeError("This model does not support tools")
        return "answer"

    answer, uses_tools = _router_chat(
        SimpleNamespace(chat=chat), messages, openai_tools=[], use_tools=True,
        model_id="fixture", logs=[], log_prefix="test", on_log=None,
    )
    assert answer == "answer"
    assert uses_tools is (not fallback)
    assert len(sent) == (2 if fallback else 1)
    for request in sent:
        assert request[0]["role"] == "system"
        assert "Current tool availability" in request[0]["content"]
        assert_bounded_request(request[1:], original)
    assert messages == original


@pytest.mark.parametrize("max_steps", [3, 5])
def test_real_file_results_are_bounded_for_normal_and_summary_requests(monkeypatch, tmp_path, max_steps):
    files = [tmp_path / f"file-{i}.txt" for i in range(3)]
    for index, path in enumerate(files):
        path.write_text(f"HEAD-{index}\n" + ("evidence " * 11000) + f"\nTAIL-{index}", encoding="utf-8")
    requests, steps = [], []

    class Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid",
                             capabilities=("tools",)), model_id

        def chat(self, messages, **kwargs):
            requests.append(deepcopy(messages))
            index = len(requests) - 1
            if index < 3:
                return {"role": "assistant", "content": "", "tool_calls": [{
                    "id": f"read-{index}", "function": {"name": "clutch-tools__read_file",
                    "arguments": '{"path":"file-' + str(index) + '.txt"}'},
                }]}
            return "Partial evidence only, not task completion."

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    result = run_mcp_react_loop(
        messages=[{"role": "user", "content": "Read these files."}],
        servers=[{"id": "clutch-tools", "name": "Builtin", "transport": "virtual", "virtual": True}],
        workspace_path=str(tmp_path), permission_mode="full", max_steps=max_steps,
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
    )
    assert len(requests) == 4
    for request in requests:
        request_tools = [message for message in request if message["role"] == "tool"]
        assert sum(len(message["content"]) for message in request_tools) <= 64_000
        assert all(len(message["content"]) <= 32_000 for message in request_tools)
    tools = [message for message in requests[-1] if message["role"] == "tool"]
    assert sum(len(message["content"]) for message in tools) <= 64_000
    assert all("omitted" in message["content"] for message in tools)
    completed = [step for step in steps if step["status"] == "completed"]
    assert len(completed) == 3
    assert all(step["result"]["retainedCharacters"] == 64_000 for step in completed)
    assert all(step["result"]["characters"] > 90_000 for step in completed)
    assert result.run_stats["stop_reason"] == ("iteration_limit" if max_steps == 3 else None)


def test_no_tool_model_also_bounds_inherited_tool_messages(monkeypatch):
    messages = tool_history()
    original, requests = deepcopy(messages), []
    spec = ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid")
    router = SimpleNamespace(resolve_for_model=lambda _: (spec, None),
                             chat=lambda view, **_: requests.append(deepcopy(view)) or "answer")
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.adapters.ollama_adapter.model_supports_tool_calling", lambda _: False)
    run_mcp_react_loop(messages=messages, servers=[{"id": "fixture"}])
    assert requests[0][0]["role"] == "system"
    assert "No MCP tools are bound" in requests[0][0]["content"]
    assert_bounded_request(requests[0][1:], original)
    assert messages == original
