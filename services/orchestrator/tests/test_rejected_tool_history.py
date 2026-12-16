"""A rejected argument must not poison the next strict-provider request."""
from copy import deepcopy
import json

import pytest

from src.llm.http_complete import _openai_body, _anthropic_body


REJECTION = "Tool call not executed: invalid_tool_arguments: JSON parse failed at position 10. Correct the arguments using the declared schema."


def call(identifier, arguments):
    return {"id": identifier, "type": "function", "function": {
        "name": "apply_patch", "arguments": arguments,
    }}


def receipt(identifier, content):
    return {"role": "tool", "tool_call_id": identifier, "content": content}


@pytest.mark.parametrize("arguments", ['{"patch": broken}', '["not an object"]', 'null'])
@pytest.mark.parametrize("formatter", [_openai_body, _anthropic_body])
def test_rejected_arguments_become_feedback_without_mutating_audit(formatter, arguments):
    messages = [{"role": "assistant", "content": "Preparing", "reasoning_content": "retained reasoning",
                 "tool_calls": [call("bad", arguments)]}, receipt("bad", REJECTION)]
    original = deepcopy(messages)
    body = formatter("model", messages, 131072)
    assert messages == original
    assert len(body["messages"]) == 1
    encoded = json.dumps(body, ensure_ascii=False)
    assert "rejected_tool_call" in encoded
    assert "executor_feedback" in encoded
    assert "Tool call not executed" in encoded
    assert "tool_use_id" not in encoded
    assert '"tool_calls"' not in encoded
    if formatter is _openai_body:
        assert body["messages"][0]["reasoning_content"] == "retained reasoning"


@pytest.mark.parametrize("order", [("ok", "bad"), ("bad", "ok")])
def test_mixed_batch_retains_executed_call_and_exact_receipt(order):
    records = {"bad": receipt("bad", REJECTION), "ok": receipt("ok", "File already written")}
    messages = [{"role": "assistant", "content": "", "tool_calls": [
        call("bad", '{"patch": broken}'), call("ok", '{"patch":"valid"}'),
    ]}, *[records[key] for key in order]]
    body = _openai_body("model", messages, 131072)
    assert body["messages"][0]["tool_calls"] == [messages[0]["tool_calls"][1]]
    assert body["messages"][1:] == [records["ok"]]
    assert "File already written" not in body["messages"][0]["content"]


@pytest.mark.parametrize("tail", [[], [receipt("bad", "Tool failed after executing")],
    [receipt("other", REJECTION)], [receipt("bad", REJECTION), receipt("bad", REJECTION)],
    [{"role": "user", "content": "new turn"}, receipt("bad", REJECTION)]])
def test_unconfirmed_or_ambiguous_rejections_are_not_rewritten(tail):
    messages = [{"role": "assistant", "content": "", "tool_calls": [call("bad", '{"patch": broken}')]}] + tail
    body = _openai_body("model", messages, 131072)
    assert body["messages"] == messages


def test_valid_json_schema_rejection_keeps_normal_tool_protocol():
    messages = [{"role": "assistant", "content": "", "tool_calls": [call("bad", '{}')]}, receipt("bad", REJECTION)]
    assert _openai_body("model", messages, 131072)["messages"] == messages


def test_invalid_tool_recovers_through_actual_http_request_builder(monkeypatch):
    from src.llm.http_complete import http_chat_complete
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    spec = ModelSpec("test", "Test", "custom", "glm-5.3", "https://fixture.invalid/v1", capabilities=("tools",))
    router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id,
                              _api_keys={"custom": "fixture"}, _chat=http_chat_complete)
    requests, executed, steps = [], [], []

    def strict_gateway(_url, _headers, body, **kwargs):
        requests.append(deepcopy(body))
        for message in body["messages"]:
            for item in message.get("tool_calls", []):
                assert isinstance(json.loads(item["function"]["arguments"]), dict)
        if len(requests) < 3:
            item = call("bad" if len(requests) == 1 else "corrected", '{"patch": broken}' if len(requests) == 1 else '{"patch":"fixture"}')
            item["function"]["name"] = "clutch-tools__apply_patch"
            return {"choices": [{"message": {"role": "assistant", "content": "", "tool_calls": [item]}, "finish_reason": "tool_calls"}]}
        return {"choices": [{"message": {"content": "Done"}, "finish_reason": "stop"}]}

    def execute(name, args, **kwargs):
        executed.append((name, args))
        return "Synthetic patch completed"

    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.llm.http_complete._post_openai_stream", strict_gateway)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", execute)
    outcome = run_mcp_react_loop(messages=[{"role": "user", "content": "Write fixture"}],
        servers=[{"id": "clutch-tools", "name": "Builtin", "transport": "virtual", "virtual": True}],
        permission_mode="full", callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append))
    assert outcome.output == "Done"
    assert executed == [("apply_patch", {"patch": "fixture"})]
    assert len(requests) == 3
    assert steps[0]["status"] == "failed"
    assert "invalid_tool_arguments" in steps[0]["detail"]
    assert "executor_feedback" in json.dumps(requests[1])
    assert '{"patch": broken}' in steps[0]["result"]["text"]
    assert "not executed" in steps[0]["result"]["text"]
    assert steps[0]["arguments"] == {}
    # The successful call remains paired with its actual receipt.
    assert requests[2]["messages"][-2]["tool_calls"][0]["id"] == "corrected"
    assert requests[2]["messages"][-1]["tool_call_id"] == "corrected"


def test_raw_rejected_arguments_use_existing_sensitive_result_protection(monkeypatch):
    from test_mcp_react_runtime_guards import _ToolThenAnswerRouter, VIRTUAL_SERVER
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    router = _ToolThenAnswerRouter("clutch-tools__apply_patch", '{"patch": "api_key=synthetic')
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    steps = []
    outcome = run_mcp_react_loop(messages=[], servers=[VIRTUAL_SERVER],
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append))
    assert outcome.output == "done"
    assert steps[0]["result"]["status"] == "withheld"
    assert "text" not in steps[0]["result"]
    assert "api_key=synthetic" not in steps[0]["detail"]


def test_reused_id_in_later_turn_does_not_drop_a_successful_receipt():
    messages = [{"role": "assistant", "content": "", "tool_calls": [call("reused", '{broken')]},
                receipt("reused", REJECTION),
                {"role": "assistant", "content": "", "tool_calls": [call("reused", '{"patch":"ok"}')]},
                receipt("reused", "Executed exactly once")]
    body = _openai_body("model", messages, 131072)
    assert body["messages"][1:] == messages[2:]


def test_large_rejected_arguments_keep_explicit_retention_limit(monkeypatch):
    from test_mcp_react_runtime_guards import _ToolThenAnswerRouter, VIRTUAL_SERVER
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    raw = '{"patch": ' + 'x' * 70000
    router = _ToolThenAnswerRouter("clutch-tools__apply_patch", raw)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    steps = []
    run_mcp_react_loop(messages=[], servers=[VIRTUAL_SERVER],
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append))
    result = steps[0]["result"]
    assert result["status"] == "truncated"
    assert result["retainedCharacters"] == len(result["text"]) == 64000
    assert result["characters"] > len(raw)
    assert len(steps[0]["detail"]) < 1200


def test_real_http_sse_and_workspace_patch_recover_without_replaying_valid_write(monkeypatch, tmp_path):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread
    from src.llm.http_complete import http_chat_complete
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    requests, steps = [], []

    def patch_call(identifier, filename):
        item = call(identifier, json.dumps({"patch": f"*** Begin Patch\n*** Add File: {filename}\n+verified\n*** End Patch"}))
        item["function"]["name"] = "clutch-tools__apply_patch"
        return item

    class Gateway(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append(body)
            try:
                for message in body["messages"]:
                    for item in message.get("tool_calls", []):
                        json.loads(item["function"]["arguments"])
            except json.JSONDecodeError:
                self.send_response(400)
                self.end_headers()
                self.wfile.write(b'{"error":{"code":"500002","type":"PARAM_ERROR"}}')
                return
            if len(requests) == 1:
                broken = patch_call("bad", "second.txt")
                broken["function"]["arguments"] = '{"patch": broken}'
                calls = [patch_call("good", "first.txt"), broken]
            elif len(requests) == 2:
                calls = [patch_call("corrected", "second.txt")]
            else:
                calls = []
            delta = ({"role": "assistant", "tool_calls": [{**item, "index": i} for i, item in enumerate(calls)]}
                     if calls else {"role": "assistant", "content": "Done"})
            event = {"choices": [{"delta": delta, "finish_reason": "tool_calls" if calls else "stop"}]}
            wire = ("data: " + json.dumps(event) + "\n\ndata: [DONE]\n\n").encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(wire)))
            self.end_headers()
            self.wfile.write(wire)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Gateway)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        spec = ModelSpec("fixture", "Fixture", "custom", "glm-5.3",
                         f"http://127.0.0.1:{server.server_port}/v1", capabilities=("tools",))
        router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id,
                                  _api_keys={"custom": "fixture"}, _chat=http_chat_complete)
        monkeypatch.setattr("src.models_config.get_router", lambda: router)
        outcome = run_mcp_react_loop(messages=[{"role": "user", "content": "Write two test files"}],
            servers=[{"id": "clutch-tools", "name": "Builtin", "transport": "virtual", "virtual": True}],
            workspace_path=str(tmp_path), permission_mode="full",
            callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append))
        assert outcome.output == "Done"
        assert len(requests) == 3
        assert (tmp_path / "first.txt").read_text() == "verified\n"
        assert (tmp_path / "second.txt").read_text() == "verified\n"
        completed = [step for step in steps if step["status"] == "completed"]
        failed = [step for step in steps if step["status"] == "failed"]
        assert len(completed) == 2
        assert len(failed) == 1
        assert "JSON parse failed" in failed[0]["detail"]
        wire_calls = [item for message in requests[1]["messages"] for item in message.get("tool_calls", [])]
        assert [item["id"] for item in wire_calls] == ["good"]
        assert any(message.get("tool_call_id") == "good" for message in requests[1]["messages"])
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
