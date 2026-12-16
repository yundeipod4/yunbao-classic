"""A received failure must not become success or another chargeable request."""

import io
import json
import urllib.error

import httpx
import pytest

from src.llm import http_complete as http


@pytest.fixture(autouse=True)
def native_transport(monkeypatch):
    monkeypatch.setattr(
        "src.llm.model_request_policy.resolve_anthropic_transport",
        lambda **kw: (kw["base_url"], kw["api_model"], kw["api_key"]),
    )
    monkeypatch.setattr("time.sleep", lambda _: None)

    async def no_delay(_):
        pass

    monkeypatch.setattr(http, "_async_retry_sleep", no_delay)


def request(provider="custom", **kwargs):
    base = "https://api.anthropic.com/v1" if provider == "anthropic" else "https://fixture.invalid/v1"
    return dict(provider_id=provider, base_url=base,
                api_model="fixture", api_key="", messages=[], **kwargs)


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("mode", ["sync", "async", "async-stream"])
@pytest.mark.parametrize("partial", ["", "Partial answer"])
async def test_limit_reports_request_budget_separately_from_provider_usage(monkeypatch, provider, mode, partial):
    # A gateway can stop below our requested allowance. Do not infer its limit
    # or claim that the caller's allowance was exhausted from finish_reason alone.
    if provider == "custom":
        payload = {"choices": [{"finish_reason": "length", "message": {
            "content": partial, "reasoning_content": "private reasoning",
        }}], "usage": {"completion_tokens": 23}}
    else:
        payload = {"stop_reason": "max_tokens", "content": [
            {"type": "thinking", "thinking": "private reasoning"},
            {"type": "text", "text": partial},
        ], "usage": {"output_tokens": 23}}
    budgets = []

    def receive(req, **_):
        budgets.append(json.loads(req.data)["max_tokens"])
        return io.BytesIO(json.dumps(payload).encode())

    def receive_async(req):
        budgets.append(json.loads(req.content)["max_tokens"])
        return httpx.Response(200, json=payload)

    monkeypatch.setattr("urllib.request.urlopen", receive)
    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(
        **kw, transport=httpx.MockTransport(receive_async),
    ))
    with pytest.raises(http.LLMOutputLimitError) as failure:
        if mode == "sync":
            http.http_chat_complete(**request(provider, max_tokens=32768))
        else:
            await http.async_http_chat_complete(**request(
                provider, max_tokens=32768, stream=mode == "async-stream",
            ))
    error = failure.value
    assert error.requested_max_tokens == 32768
    assert error.output_tokens == 23
    assert error.partial_text == partial
    assert error.reasoning_only is (not partial)
    assert "32768" in str(error) and "23" in str(error)
    assert "推理达到本次输出上限" not in str(error)
    assert "private reasoning" not in str(error)
    assert budgets == [32768]


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("wire", [b"{broken", b"", b"null", b"[]", b"{}"])
def test_received_invalid_response_is_not_reissued(monkeypatch, provider, wire):
    calls = []

    def receive(req, **_):
        calls.append(req)
        return io.BytesIO(wire)

    monkeypatch.setattr("urllib.request.urlopen", receive)
    with pytest.raises(http.LLMResponseError):
        http.http_chat_complete(**request(provider))
    assert len(calls) == 1


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("wire", [b"{broken", b"", b"null", b"[]", b"{}"])
async def test_async_received_invalid_response_is_not_reissued(monkeypatch, provider, stream, wire):
    calls = []

    def receive(req):
        calls.append(req)
        return httpx.Response(200, content=wire)

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(
        **kw, transport=httpx.MockTransport(receive),
    ))
    with pytest.raises(http.LLMResponseError):
        await http.async_http_chat_complete(**request(
            provider, on_text_delta=(lambda _: None) if stream else None,
        ))
    assert len(calls) == 1


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("status", [400, 401, 403, 422])
@pytest.mark.parametrize("budget", [512, 16384])
def test_rejected_request_preserves_explicit_budget_without_resending(monkeypatch, provider, status, budget):
    budgets = []

    def reject(req, **_):
        budgets.append(json.loads(req.data)["max_tokens"])
        raise urllib.error.HTTPError(req.full_url, status, "rejected", {}, io.BytesIO(b"invalid message schema"))

    monkeypatch.setattr("urllib.request.urlopen", reject)
    with pytest.raises(RuntimeError, match=str(status)):
        http.http_chat_complete(**request(provider, max_tokens=budget))
    assert budgets == [budget]


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("content", [None, "", " \n\t", "<think>private reasoning</think>"])
def test_normal_finish_requires_displayable_content(provider, content):
    if provider == "custom":
        data = {"choices": [{"finish_reason": "stop", "message": {
            "content": content, "reasoning_content": "private reasoning",
        }}]}
        complete = http._openai_result
    else:
        data = {"stop_reason": "end_turn", "content": [
            {"type": "thinking", "thinking": "private reasoning"},
            {"type": "text", "text": content},
        ]}
        complete = http._anthropic_result
    with pytest.raises(http.LLMResponseError, match="empty_response") as failure:
        complete(data, None)
    assert "private reasoning" not in str(failure.value)


@pytest.mark.parametrize("usage", [None, {"completion_tokens": 512, "completion_tokens_details": {"reasoning_tokens": 511}}])
def test_reasoning_only_limit_retains_cause_without_exposing_thoughts(monkeypatch, usage):
    chunks = [
        {"choices": [{"delta": {"reasoning_content": "private reasoning"}}]},
        {"choices": [{"delta": {}, "finish_reason": "length"}]},
    ]
    if usage:
        chunks.append({"choices": [], "usage": usage})
    wire = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n"
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: io.BytesIO(wire.encode()))
    with pytest.raises(http.LLMOutputLimitError) as failure:
        http.http_chat_complete(**request(max_tokens=512))
    assert failure.value.reasoning_only is True
    assert failure.value.partial_text == ""
    assert "尚未生成正文" in str(failure.value)
    assert "private reasoning" not in str(failure.value)
    assert failure.value.output_tokens == (512 if usage else None)
    assert failure.value.reasoning_tokens == (511 if usage else None)
    assert failure.value.requested_max_tokens == 512


@pytest.mark.parametrize("tools", [None, [{}]])
def test_unusable_tool_response_cannot_masquerade_as_empty_success(tools):
    data = {"choices": [{"finish_reason": "tool_calls", "message": {
        "content": "", "tool_calls": [{"function": {"arguments": "{}"}}],
    }}]}
    with pytest.raises(http.LLMResponseError):
        http._openai_result(data, tools)


def test_local_stream_consumer_failure_does_not_repeat_paid_request(monkeypatch):
    calls = []

    def receive(req, **_):
        calls.append(req)
        return io.BytesIO(b'data: {"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}]}\n')

    def consume(_):
        raise OSError("local consumer failed")

    monkeypatch.setattr("urllib.request.urlopen", receive)
    with pytest.raises(http.LLMResponseError):
        http.http_chat_complete(**request(on_text_delta=consume))
    assert len(calls) == 1


async def test_async_json_body_disconnect_is_not_a_new_generation(monkeypatch):
    calls = []

    class Interrupted(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'{"choices":'
            raise httpx.ReadError("peer disconnected")

    def receive(req):
        calls.append(req)
        return httpx.Response(200, stream=Interrupted())

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(
        **kw, transport=httpx.MockTransport(receive),
    ))
    with pytest.raises(http.LLMResponseError, match="incomplete_response"):
        await http.async_http_chat_complete(**request())
    assert len(calls) == 1


@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("status", [400, 403])
async def test_rejected_async_request_with_broken_error_body_keeps_status(monkeypatch, stream, status):
    calls = []

    class Interrupted(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'{"error":'
            raise httpx.ReadError("error body disconnected")

    def receive(req):
        calls.append(req)
        return httpx.Response(status, stream=Interrupted())

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(
        **kw, transport=httpx.MockTransport(receive),
    ))
    with pytest.raises(RuntimeError, match=f"LLM API error {status}"):
        await http.async_http_chat_complete(**request(stream=stream))
    assert len(calls) == 1


@pytest.mark.parametrize("content", ["<think>private reasoning</think>", "<think>private reasoning"])
def test_inline_reasoning_limit_is_not_treated_as_recoverable_body(content):
    with pytest.raises(http.LLMOutputLimitError) as failure:
        http._openai_result({"choices": [{"finish_reason": "length", "message": {"content": content}}]}, None)
    assert failure.value.reasoning_only is True
    assert failure.value.partial_text == ""
    assert "private reasoning" not in str(failure.value)


MALFORMED_EVENTS = [
    ("custom", {"choices": [{"delta": 42}]}),
    ("custom", {"choices": [{"delta": {"tool_calls": [{"index": "x"}]}}]}),
    ("custom", {"choices": {"delta": {}}}),
    ("custom", {"choices": [42]}),
    ("custom", {"choices": [{"delta": {"content": {"invalid": "body"}}}]}),
    ("custom", {"choices": [], "usage": [42]}),
    ("anthropic", []),
    ("anthropic", {"type": "content_block_delta", "delta": 42}),
    ("anthropic", {"type": "content_block_start", "index": "x"}),
    ("anthropic", {"type": "message_start", "message": 42}),
]


@pytest.mark.parametrize("provider,event", MALFORMED_EVENTS)
def test_malformed_stream_structure_is_typed_and_not_retried(monkeypatch, provider, event):
    calls = []

    def receive(req, **_):
        calls.append(req)
        return io.BytesIO(f"data: {json.dumps(event)}\n".encode())

    monkeypatch.setattr("urllib.request.urlopen", receive)
    with pytest.raises(http.LLMResponseError, match="malformed_stream"):
        http.http_chat_complete(**request(provider))
    assert len(calls) == 1


@pytest.mark.parametrize("provider,event", MALFORMED_EVENTS)
async def test_async_malformed_stream_structure_is_typed_and_not_retried(monkeypatch, provider, event):
    calls = []

    def receive(req):
        calls.append(req)
        return httpx.Response(200, content=f"data: {json.dumps(event)}\n".encode())

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(
        **kw, transport=httpx.MockTransport(receive),
    ))
    with pytest.raises(http.LLMResponseError, match="malformed_stream"):
        await http.async_http_chat_complete(**request(provider, stream=True))
    assert len(calls) == 1
