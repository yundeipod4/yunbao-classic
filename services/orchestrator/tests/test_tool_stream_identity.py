"""Provider fragments must keep call identity before reaching the executor."""
import io
import json
from unittest.mock import patch

import pytest

from src.llm.http_complete import http_chat_complete, LLMResponseError


TOOLS = [{"type": "function", "function": {"name": "apply_patch", "parameters": {"type": "object"}}}]


def fragment(identifier=None, index=None, name=None, arguments=None):
    part = {"function": {}}
    if identifier is not None:
        part["id"] = identifier
    if index is not None:
        part["index"] = index
    if name is not None:
        part["function"]["name"] = name
    if arguments is not None:
        part["function"]["arguments"] = arguments
    return part


def wire(batches, finish="tool_calls", done=True):
    chunks = [{"id": "provider-fixture", "choices": [{"delta": {"tool_calls": batch}}]} for batch in batches]
    if finish is not None:
        chunks.append({"id": "provider-fixture", "choices": [{"delta": {}, "finish_reason": finish}]})
    return ("".join("data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n" for chunk in chunks)
            + ("data: [DONE]\n\n" if done else "")).encode()


def complete(batches, **kwargs):
    with patch("urllib.request.urlopen", return_value=io.BytesIO(wire(batches, **kwargs))):
        return http_chat_complete(provider_id="custom", base_url="https://fixture.invalid/v1",
                                  api_model="fixture", api_key="", messages=[], tools=TOOLS)


def test_two_unindexed_complete_calls_keep_independent_ids_and_arguments():
    result = complete([[fragment("a", name="apply_patch", arguments='{"patch":"A"}'),
                        fragment("b", name="apply_patch", arguments='{"patch":"B"}')]])
    assert [(c["id"], json.loads(c["function"]["arguments"])) for c in result["tool_calls"]] == [
        ("a", {"patch": "A"}), ("b", {"patch": "B"}),
    ]


@pytest.mark.parametrize("conflict", [fragment("b", 0, arguments='"B"}'),
    fragment("a", 1, arguments='"B"}'), fragment(arguments='"B"}')])
def test_identity_conflict_or_missing_target_fails_before_tool_delivery(conflict):
    with pytest.raises(LLMResponseError, match="tool_stream_identity"):
        complete([[fragment("a", 0, "apply_patch", '{"patch":')], [conflict]])


@pytest.mark.parametrize("width", [1, 2, 7, 1000])
def test_arbitrary_unicode_escape_fragments_with_late_name_and_id(width):
    raw = json.dumps({"patch": '中文\\目录\n"引号" 😀'}, ensure_ascii=False)
    parts = [[fragment(index=3, arguments=raw[i:i + width])] for i in range(0, len(raw), width)]
    parts.append([fragment("late", 3, "apply_patch")])
    item = complete(parts)["tool_calls"][0]
    assert item["id"] == "late"
    assert item["function"]["arguments"] == raw


def test_id_only_interleaving_and_late_index():
    result = complete([[fragment("a", name="apply_patch", arguments='{"patch":"'),
                        fragment("b", name="apply_patch", arguments='{"patch":"')],
                       [fragment("b", 4, arguments='B"}')], [fragment("a", arguments='A"}')]])
    assert [(item["id"], json.loads(item["function"]["arguments"])) for item in result["tool_calls"]] == [
        ("a", {"patch": "A"}), ("b", {"patch": "B"})]


@pytest.mark.parametrize("late_index", [False, True])
def test_all_indexed_calls_keep_provider_order_even_when_first_frames_are_reversed(late_index):
    from src.llm.context_usage import capture_model_requests

    batches = [[fragment("second", None if late_index else 1, "apply_patch", '{"patch":"B"}')],
               [fragment("first", None if late_index else 0, "apply_patch", '{"patch":"A"}')]]
    if late_index:
        batches.extend([[fragment("second", 1)], [fragment("first", 0)]])
    with capture_model_requests(purpose="chat") as measured:
        result = complete(batches)
    assert [call["id"] for call in result["tool_calls"]] == ["first", "second"]
    evidence = measured["requests"][0]["attempts"][0]["toolStream"]["evidence"]["text"]
    assert json.loads(evidence.splitlines()[-1])["assembledCalls"] == result["tool_calls"]


def test_two_established_slots_cannot_be_joined_by_a_later_id():
    with pytest.raises(LLMResponseError, match="tool_stream_identity"):
        complete([[fragment("a", name="apply_patch", arguments="{"), fragment(index=1, arguments="{")],
                  [fragment("a", 1, arguments="}")]])


@pytest.mark.parametrize("index", [True, -1, 0.5, "1.0", "invalid"])
def test_invalid_index_is_not_coerced_to_a_call(index):
    with pytest.raises(LLMResponseError, match="tool_stream_identity"):
        complete([[fragment("a", index, "apply_patch", "{}")]])


@pytest.mark.parametrize("extra", ['{}', '{"patch":"A"}', '{"patch":"AB"}'])
def test_complete_arguments_cannot_be_repeated_or_replaced(extra):
    with pytest.raises(LLMResponseError, match="tool_stream_arguments"):
        complete([[fragment("a", 0, "apply_patch", '{"patch":"A"}')],
                  [fragment(index=0, arguments=extra)]])


def test_repeated_characters_and_nested_objects_are_not_deduplicated():
    parts = ['{"patch": {"nested": "', 'a', 'a', 'a', '"}', '} ', '\n']
    result = complete([[fragment("a", 0, "apply_patch", parts[0])]] +
                      [[fragment(index=0, arguments=part)] for part in parts[1:]])
    assert result["tool_calls"][0]["function"]["arguments"] == ''.join(parts)


@pytest.mark.parametrize("finish,done,error", [(None, False, "incomplete_stream"),
    (None, True, "incomplete_response"), ("length", True, "length")])
def test_incomplete_or_truncated_batch_is_not_delivered(finish, done, error):
    with pytest.raises(LLMResponseError, match=error):
        complete([[fragment("a", 0, "apply_patch", '{"patch":')]], finish=finish, done=done)


def test_same_request_evidence_keeps_received_fragments_and_assembled_arguments():
    from src.llm.context_usage import capture_model_requests
    from src.task_notes_sources import _public_model_requests

    parts = [fragment(index=0, arguments='{"patch":"中'), fragment("a", 0, "apply_patch", '文"}')]
    with capture_model_requests(purpose="chat") as measured:
        result = complete([[part] for part in parts])
    request = measured["requests"][0]
    assert result["yunbao_model_request_id"] == request["id"]
    attempt = request["attempts"][0]
    assert attempt["providerResponseIds"] == ["provider-fixture"]
    stream = attempt["toolStream"]
    assert stream["complete"] is True
    events = [json.loads(line) for line in stream["evidence"]["text"].splitlines()]
    assert [entry["received"] for entry in events[:-1]] == parts
    assert events[-1]["assembledCalls"] == result["tool_calls"]
    public = _public_model_requests(measured)
    assert "received" not in json.dumps(public)
    assert "中文" not in json.dumps(public, ensure_ascii=False)
    assert public["requests"][0]["attempts"][0]["toolStream"]["fragmentCount"] == 2


def test_conflict_keeps_both_received_ids_without_claiming_execution():
    from src.llm.context_usage import capture_model_requests

    with capture_model_requests(purpose="chat") as measured:
        with pytest.raises(LLMResponseError):
            complete([[fragment("a", 0, "apply_patch", '{"patch":')], [fragment("b", 0, arguments='"B"}')]])
    request = measured["requests"][0]
    assert request["status"] == "failed"
    assert "toolExecutorInputs" not in request
    trace = request["attempts"][0]["toolStream"]
    assert trace["complete"] is False
    events = [json.loads(line) for line in trace["evidence"]["text"].splitlines()]
    assert [row["received"]["id"] for row in events[:-1]] == ["a", "b"]


def test_sensitive_marker_split_between_fragments_is_withheld():
    from src.llm.context_usage import capture_model_requests

    with capture_model_requests(purpose="chat") as measured:
        complete([[fragment("a", 0, "apply_patch", '{"api_')], [fragment(index=0, arguments='key":"synthetic"}')]])
    evidence = measured["requests"][0]["attempts"][0]["toolStream"]["evidence"]
    assert evidence["status"] == "withheld"
    assert "text" not in evidence


def test_diagnostic_capacity_does_not_truncate_executable_arguments():
    from src.llm.context_usage import capture_model_requests

    raw = json.dumps({"patch": "a" * 80000})
    with capture_model_requests(purpose="chat") as measured:
        result = complete([[fragment("a", 0, "apply_patch", raw)]])
    trace = measured["requests"][0]["attempts"][0]["toolStream"]
    assert trace["evidence"]["status"] == "truncated"
    assert trace["evidence"]["retainedCharacters"] == 64000
    assert trace["omittedFragments"] == 1
    assert result["tool_calls"][0]["function"]["arguments"] == raw


@pytest.mark.parametrize("mode", ["unindexed", "conflict", "duplicate", "cumulative", "truncated", "provider-error"])
def test_real_http_fragments_to_executor_and_temporary_files(monkeypatch, tmp_path, mode):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread
    from src.llm.context_usage import capture_model_requests
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    requests, steps = [], []
    arguments = [json.dumps({"patch": f"*** Begin Patch\n*** Add File: {name}.txt\n+中文 OK\n*** End Patch"}, ensure_ascii=False)
                 for name in ("first", "second")]
    name = "clutch-tools__apply_patch"
    if mode == "unindexed":
        batches = [[fragment("a", name=name, arguments=arguments[0]), fragment("b", name=name, arguments=arguments[1])]]
    elif mode == "conflict":
        batches = [[fragment("a", 0, name, arguments[0])], [fragment("b", 0, name, arguments[1])]]
    elif mode == "duplicate":
        batches = [[fragment("a", 0, name, arguments[0])], [fragment("a", 0, name, arguments[0])]]
    elif mode == "cumulative":
        batches = [[fragment("a", 0, name, '{"patch":')], [fragment(index=0, arguments=arguments[0])]]
    elif mode == "provider-error":
        batches = [[fragment("a", 0, name, arguments[0])]]
    else:
        batches = [[fragment("a", 0, name, arguments[0][:20])]]
    payload = wire(batches, finish=None if mode == "truncated" else "tool_calls", done=mode != "truncated")
    if mode == "provider-error":
        payload = wire(batches, finish=None, done=False) + b'data: {"error":{"code":"500002","type":"PARAM_ERROR"}}\n\ndata: [DONE]\n\n'

    class Gateway(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            requests.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            body = payload if len(requests) == 1 else b'data: {"choices":[{"delta":{"content":"Finished fixture"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Request-ID", "gateway-fixture-1")
            self.send_header("X-Private-Credential", "never-retain-this-header")
            self.end_headers()
            # Split actual HTTP bytes even within Chinese UTF-8 characters.
            for offset in range(0, len(body), 7):
                self.wfile.write(body[offset:offset + 7])
            self.wfile.flush()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Gateway)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        spec = ModelSpec("fixture", "Fixture", "custom", "fixture", f"http://127.0.0.1:{server.server_port}/v1", capabilities=("tools",))
        router = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id,
                                  _api_keys={"custom": "fixture"}, _chat=http_chat_complete)
        monkeypatch.setattr("src.models_config.get_router", lambda: router)
        with capture_model_requests(purpose="chat") as measured:
            def run():
                return run_mcp_react_loop(messages=[{"role": "user", "content": "Synthetic writes"}],
                    servers=[{"id": "clutch-tools", "name": "Builtin", "transport": "virtual", "virtual": True}],
                    workspace_path=str(tmp_path), permission_mode="full",
                    callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append))
            if mode in {"unindexed", "cumulative"}:
                run()
            else:
                with pytest.raises(LLMResponseError):
                    run()
        first = measured["requests"][0]
        attempt = first["attempts"][0]
        assert attempt["providerResponseHeaders"] == {"x-request-id": "gateway-fixture-1"}
        assert "never-retain-this-header" not in json.dumps(measured)
        assert attempt["toolStream"]["fragmentCount"] == sum(map(len, batches))
        if mode == "provider-error":
            assert attempt["providerError"]["category"] == "invalid_request"
            assert attempt["toolStream"]["complete"] is False
        if mode == "unindexed":
            inputs = [json.loads(line) for line in first["toolExecutorInputs"]["text"].splitlines()]
            assert [item["arguments"] for item in inputs] == arguments
            completed = [step for step in steps if step["status"] == "completed"]
            assert [item["stepId"] for item in inputs] == [step["id"] for step in completed]
            assert [step["arguments"] for step in completed] == list(map(json.loads, arguments))
            assert len(requests) == 2
            assert (tmp_path / "first.txt").read_text() == "中文 OK\n"
            assert (tmp_path / "second.txt").read_text() == "中文 OK\n"
        else:
            assert not (tmp_path / "first.txt").exists()
            assert not (tmp_path / "second.txt").exists()
            assert not any(step["status"] == "completed" for step in steps)
            if mode == "cumulative":
                assert any("JSON parse failed" in step["detail"] for step in steps)
            else:
                assert "toolExecutorInputs" not in first
                assert len(requests) == 1
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel", [False, True])
async def test_async_stream_keeps_received_evidence_and_allowed_headers(monkeypatch, cancel):
    import asyncio
    import httpx
    from src.llm.http_complete import _async_post_stream
    from src.llm.context_usage import capture_model_requests, measure_model_request

    received = asyncio.Event()
    closed = asyncio.Event()

    class Partial(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield wire([[fragment("a", 0, "apply_patch", '{"patch":' if cancel else '{}')]],
                       finish=None if cancel else "tool_calls", done=not cancel)
            received.set()
            if cancel:
                await asyncio.Event().wait()

        async def aclose(self):
            closed.set()

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, stream=Partial(), headers={
            "X-Request-ID": "async-fixture", "X-Private-Credential": "do-not-retain",
        })), **kwargs))
    with capture_model_requests(purpose="chat") as measured:
        async def request():
            with measure_model_request("fixture", "model"):
                return await _async_post_stream("https://fixture.invalid", {}, {}, timeout_sec=2,
                    anthropic=False, on_text_delta=None, on_reasoning_delta=None)
        task = asyncio.create_task(request())
        if cancel:
            await asyncio.wait_for(received.wait(), 2)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            await asyncio.wait_for(task, 2)
    assert closed.is_set()
    first = measured["requests"][0]
    assert first["status"] == ("cancelled" if cancel else "completed")
    assert first["attempts"][0]["toolStream"]["complete"] is not cancel
    assert first["attempts"][0]["providerResponseHeaders"] == {"x-request-id": "async-fixture"}
    assert "do-not-retain" not in json.dumps(measured)
    assert "toolExecutorInputs" not in first
