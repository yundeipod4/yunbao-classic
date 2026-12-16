"""Real local sockets verify cancellation, not merely an asyncio task flag."""
import asyncio
import json
import socket
import struct
from contextlib import asynccontextmanager

import pytest

from src.llm import http_complete


@pytest.mark.parametrize("case, phase, error_type", [
    ("connect", "connect", "ConnectTimeout"),
    ("headers", "response_headers", "ReadTimeout"),
    ("stream_read", "stream_read", "ReadTimeout"),
    ("json_read", "json_read", "ReadTimeout"),
    ("bad_sse", "parse", "LLMResponseError"),
    ("bad_json", "parse", "LLMResponseError"),
    ("403", "response_headers", "HTTPError"),
    ("429", "response_headers", "HTTPError"),
    ("503", "response_headers", "HTTPError"),
])
async def test_attempt_diagnostics_follow_actual_transport_boundaries(case, phase, error_type, monkeypatch):
    import httpx
    from src.llm.context_usage import capture_model_requests, measure_model_request

    class Interrupted(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"t","function":{"name":"read","arguments":"{"}}]}}]}\n\n'
            raise httpx.ReadTimeout("PRIVATE_TOKEN")

    calls = []

    async def handle(request):
        calls.append(request)
        if case in {"connect", "headers"}:
            raise (httpx.ConnectTimeout if case == "connect" else httpx.ReadTimeout)("PRIVATE_TOKEN")
        if case in {"stream_read", "json_read"}:
            return httpx.Response(200, stream=Interrupted())
        if case in {"bad_sse", "bad_json"}:
            return httpx.Response(200, content=b'data: {broken}\n' if case == "bad_sse" else b'{broken}')
        return httpx.Response(int(case), json={"error": "private response"})

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    monkeypatch.setattr(http_complete, "_RETRY_DELAYS", [])
    with capture_model_requests(purpose="chat") as captured:
        with measure_model_request("fixture", "model"):
            with pytest.raises(RuntimeError):
                if case in {"json_read", "bad_json"}:
                    await http_complete._async_post_json("https://fixture.invalid", {}, {}, timeout_sec=1)
                else:
                    await http_complete._async_post_stream("https://fixture.invalid", {}, {}, timeout_sec=1,
                                                          anthropic=False, on_text_delta=None, on_reasoning_delta=None)
    attempts = captured["requests"][0]["attempts"]
    assert len(calls) == len(attempts) == 1
    assert attempts[0]["errorType"] == error_type
    assert attempts[0]["failurePhase"] == phase
    assert "retryReason" not in attempts[0]
    assert "PRIVATE_TOKEN" not in str(captured)
    assert "private response" not in str(captured)


@asynccontextmanager
async def local_response(phase="complete", status=200, payload=None):
    received = asyncio.Event()
    disconnected = asyncio.Event()
    finished = asyncio.Event()
    calls = []
    body = json.dumps(payload or {"choices": [{"message": {"content": "记录结果"}, "finish_reason": "stop"}]}).encode()

    async def serve(reader, writer):
        header = await reader.readuntil(b"\r\n\r\n")
        length = next(int(line.split(b":", 1)[1]) for line in header.split(b"\r\n") if line.lower().startswith(b"content-length:"))
        data = json.loads(await reader.readexactly(length))
        calls.append((header.decode(), data))
        if phase != "headers":
            writer.write(f"HTTP/1.1 {status} Test\r\nContent-Length: {len(body)}\r\nContent-Type: application/json\r\nRetry-After: 2\r\nConnection: close\r\n\r\n".encode())
            if phase != "body":
                writer.write(body)
            await writer.drain()
        received.set()
        try:
            if phase in {"headers", "body"}:
                if await reader.read() == b"":
                    disconnected.set()
        except ConnectionResetError:
            # TCP reset is also evidence that the cancelling peer released it.
            disconnected.set()
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except ConnectionResetError:
                pass  # The already-reset peer cannot complete a FIN handshake.
            finished.set()

    server = await asyncio.start_server(serve, "127.0.0.1", 0)
    try:
        yield f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}", received, disconnected, calls
    finally:
        server.close()
        await server.wait_closed()
        if received.is_set():
            await asyncio.wait_for(finished.wait(), 2)


def complete(url, **kwargs):
    fn = getattr(http_complete, "async_http_chat_complete", None)
    assert callable(fn), "Original HTTP owner lacks a cancellable read-only completion"
    return fn(provider_id="custom", base_url=url, api_model="glm-5.3", api_key="local-test",
              messages=[{"role": "user", "content": "整理固定来源"}], **kwargs)


@pytest.mark.parametrize("phase", ["headers", "body"])
async def test_local_peer_reset_is_observed_as_disconnected(phase):
    async with local_response(phase) as (url, received, disconnected, calls):
        _, writer = await asyncio.open_connection("127.0.0.1", int(url.rsplit(":", 1)[1]))
        writer.write(b"POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n{}")
        await writer.drain()
        await asyncio.wait_for(received.wait(), 2)
        # Cancelling with unread response bytes can close TCP with RST, not FIN.
        writer.get_extra_info("socket").setsockopt(
            socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0),
        )
        writer.transport.abort()
        await writer.wait_closed()
        await asyncio.wait_for(disconnected.wait(), 1)
        assert len(calls) == 1


@pytest.mark.parametrize("phase", ["headers", "body"])
async def test_cancel_closes_peer_before_any_response_is_released(phase):
    from src.llm.context_usage import record_context_usage, take_context_tokens

    async def measured_request(url):
        record_context_usage({"usage": {"prompt_tokens": 999}})
        try:
            await complete(url)
        finally:
            assert take_context_tokens() is None

    async with local_response(phase) as (url, received, disconnected, calls):
        task = asyncio.create_task(measured_request(url))
        try:
            await asyncio.wait_for(received.wait(), 2)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            await asyncio.wait_for(disconnected.wait(), 1)
            assert len(calls) == 1
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def test_concurrent_requests_keep_missing_zero_and_measured_usage_separate():
    from src.llm.context_usage import record_context_usage, take_context_tokens

    async def request(usage):
        payload = {"choices": [{"message": {"content": "answer"}, "finish_reason": "stop"}], "usage": usage}
        async with local_response(payload=payload) as (url, _, _, calls):
            assert await complete(url) == "answer"
            assert len(calls) == 1
            return take_context_tokens()

    record_context_usage({"usage": {"prompt_tokens": 999}})
    try:
        assert await asyncio.gather(
            request(None), request({"prompt_tokens": 0}), request({"prompt_tokens": 12}),
        ) == [None, 0, 12]
        assert take_context_tokens() == 999, "Child requests must not change the parent context"
    finally:
        take_context_tokens()


async def test_async_request_measurements_keep_purpose_usage_and_concurrent_scope():
    from src.llm.context_usage import capture_model_requests

    async def request(purpose, usage):
        payload = {"choices": [{"message": {"content": "answer"}, "finish_reason": "stop"}], "usage": usage}
        with capture_model_requests(purpose=purpose) as measured:
            async with local_response(payload=payload) as (url, _, _, _):
                assert await complete(url) == "answer"
        assert len(measured["requests"]) == 1
        record = measured["requests"][0]
        assert record["purpose"] == purpose
        assert record["provider"] == "custom" and record["model"] == "glm-5.3"
        assert record["status"] == "completed" and record["sequence"] == 1
        assert record["inputComposition"]["parts"] == [
            {"kind": "user", "items": 1, "characters": 6, "estimatedTokens": 6},
        ]
        assert len(record["attempts"]) == 1
        attempt = record["attempts"][0]
        assert attempt["transport"] == "json" and attempt["elapsedMs"] >= 0
        assert "local-test" not in json.dumps(measured)
        assert "整理固定来源" not in json.dumps(measured)
        return record

    measured, unknown = await asyncio.gather(
        request("task_note_update", {"prompt_tokens": 12, "completion_tokens": 4,
                                    "completion_tokens_details": {"reasoning_tokens": 2}}),
        request("handoff_summary", None),
    )
    assert measured["id"] != unknown["id"]
    assert measured["attempts"][0]["usage"] == {
        "format": "openai", "inputTokens": 12, "outputTokens": 4, "reasoningTokens": 2,
    }
    assert unknown["attempts"][0]["usage"] is None


async def test_async_retry_measurements_separate_attempts_and_exclude_backoff(monkeypatch):
    from types import SimpleNamespace

    from src.llm import context_usage
    from src.llm.context_usage import capture_model_requests

    clock = [0.0]
    def monotonic():
        clock[0] += 0.001
        return clock[0]
    async def no_wait(_delay):
        clock[0] += 1000
    monkeypatch.setattr(context_usage, "time", SimpleNamespace(perf_counter=monotonic))
    monkeypatch.setattr(http_complete, "_async_retry_sleep", no_wait)
    monkeypatch.setattr(http_complete, "_RETRY_DELAYS", [0.01])
    with capture_model_requests(purpose="task_note_update") as measured:
        async with local_response(status=503) as (url, _, _, calls):
            with pytest.raises(RuntimeError, match="503"):
                await complete(url)
    assert len(calls) == 2
    assert len(measured["requests"]) == 1
    record = measured["requests"][0]
    assert record["status"] == "failed"
    assert [attempt["number"] for attempt in record["attempts"]] == [1, 2]
    assert all(attempt["status"] == "failed" and attempt["httpStatus"] == 503
               and attempt["usage"] is None for attempt in record["attempts"])
    assert [attempt["elapsedMs"] for attempt in record["attempts"]] == [1, 1]
    assert [attempt["failurePhase"] for attempt in record["attempts"]] == ["response_headers"] * 2
    assert record["attempts"][0]["retryReason"] == "retryable_http_status"
    assert "retryReason" not in record["attempts"][1]


@pytest.mark.parametrize("phase", ["headers", "body"])
async def test_async_cancel_records_one_cancelled_attempt_not_success(phase):
    from src.llm.context_usage import capture_model_requests

    with capture_model_requests(purpose="task_note_update") as measured:
        async with local_response(phase) as (url, received, disconnected, calls):
            task = asyncio.create_task(complete(url))
            try:
                await asyncio.wait_for(received.wait(), 2)
                task.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await task
                await asyncio.wait_for(disconnected.wait(), 1)
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
    assert len(calls) == 1 and len(measured["requests"]) == 1
    record = measured["requests"][0]
    assert record["status"] == "cancelled"
    assert len(record["attempts"]) == 1
    assert record["attempts"][0]["status"] == "cancelled"
    assert record["attempts"][0]["usage"] is None
    assert record["attempts"][0]["errorType"] == "CancelledError"
    assert record["attempts"][0]["failurePhase"] == "cancel"


async def test_completion_preserves_original_model_policy_without_tools():
    async with local_response() as (url, _, _, calls):
        assert await complete(url, max_tokens=2048, reasoning_effort="high") == "记录结果"
        header, body = calls[0]
        assert "/chat/completions" in header
        assert "Authorization: Bearer local-test" in header
        assert body["max_tokens"] == 2048
        assert body["reasoning_effort"] == "high"
        assert "thinking" not in body
        assert "tools" not in body
        assert "stream" not in body


@pytest.mark.parametrize("prefer_json", [False, True])
async def test_readonly_json_preference_is_explicit_on_compatible_wire(prefer_json):
    answer = '{"items": []}'
    async with local_response(payload={"choices": [{"message": {"content": answer}, "finish_reason": "stop"}]}) as (url, _, _, calls):
        result = await complete(url, prefer_json=prefer_json, max_tokens=1024)
        assert result == answer
        assert len(calls) == 1
        body = calls[0][1]
        if prefer_json:
            assert body["response_format"] == {"type": "json_object"}
        else:
            assert "response_format" not in body
        assert body["max_tokens"] == 1024
        assert "tools" not in body


async def test_unsupported_json_preference_is_not_retried_as_plain_text():
    async with local_response(status=400, payload={"error": "response_format unsupported"}) as (url, _, _, calls):
        with pytest.raises(RuntimeError, match="response_format unsupported"):
            await complete(url, prefer_json=True)
        assert len(calls) == 1
        assert calls[0][1]["response_format"] == {"type": "json_object"}


@pytest.mark.parametrize("provider,reason,tool,expected", [
    ("custom", None, False, "incomplete_response"),
    ("custom", "unknown", False, "incomplete_response"),
    ("custom", "stop", True, "unexpected_tool_call"),
    ("anthropic", None, False, "incomplete_response"),
    ("anthropic", "pause_turn", False, "incomplete_response"),
    ("anthropic", "end_turn", True, "unexpected_tool_call"),
])
async def test_readonly_rejects_missing_semantic_completion_and_unsolicited_tools(
    monkeypatch, provider, reason, tool, expected,
):
    monkeypatch.setattr("src.llm.model_request_policy.resolve_anthropic_transport",
                        lambda **kw: (kw["base_url"], kw["api_model"], kw["api_key"]))
    if provider == "anthropic":
        payload = {"content": [{"type": "text", "text": "apparently complete"}], "stop_reason": reason}
        if tool:
            payload["content"].append({"type": "tool_use", "id": "t", "name": "write", "input": {}})
    else:
        message = {"content": "apparently complete"}
        if tool:
            message["tool_calls"] = [{"id": "t", "type": "function", "function": {"name": "write", "arguments": "{}"}}]
        payload = {"choices": [{"message": message, "finish_reason": reason}]}
    async with local_response(payload=payload) as (url, _, _, calls):
        with pytest.raises(http_complete.LLMResponseError, match=expected):
            await http_complete.async_http_chat_complete(
                provider_id=provider, base_url=url, api_model="fixture", api_key="local-test",
                messages=[{"role": "user", "content": "readonly"}], max_tokens=1024,
            )
        assert len(calls) == 1
        assert "tools" not in calls[0][1]


@pytest.mark.parametrize("phase,stream,expected", [
    ("headers", False, "等待模型响应超时"),
    ("body", False, "incomplete_response"),
    ("headers", True, "等待模型响应超时"),
    ("body", True, "incomplete_stream"),
])
async def test_response_timeout_is_not_mislabeled_connection_failure(
    monkeypatch, phase, stream, expected,
):
    import httpx

    monkeypatch.setattr(http_complete, "_RETRY_DELAYS", ())
    callbacks = {"on_text_delta": lambda _text: None} if stream else {}
    async with local_response(phase) as (url, _, disconnected, calls):
        with pytest.raises(RuntimeError, match=expected) as failed:
            await complete(url, timeout_sec=0.05, **callbacks)
        assert isinstance(failed.value.__cause__, httpx.ReadTimeout)
        assert "unreachable" not in str(failed.value)
        assert "local-test" not in str(failed.value)
        await asyncio.wait_for(disconnected.wait(), 1)
        assert len(calls) == 1


async def test_wallet_failure_is_not_retried_or_mislabeled_credentials():
    from src.llm.context_usage import record_context_usage, take_context_tokens

    record_context_usage({"usage": {"prompt_tokens": 999}})
    async with local_response(status=403, payload={"error": "insufficient_user_quota"}) as (url, _, _, calls):
        with pytest.raises(http_complete.LLMProviderError, match="预扣额度超过当前 API 钱包") as caught:
            await complete(url)
        assert caught.value.provider_error["category"] == "quota"
        assert take_context_tokens() is None
        assert len(calls) == 1


@pytest.mark.parametrize("prefer_json", [False, True])
async def test_native_anthropic_uses_shared_messages_and_result_shape(monkeypatch, prefer_json):
    monkeypatch.setattr("src.llm.model_request_policy.resolve_anthropic_transport", lambda **kw: (kw["base_url"], kw["api_model"], kw["api_key"]))
    async with local_response(payload={"content": [{"type": "text", "text": "原样正文"}], "stop_reason": "end_turn"}) as (url, _, _, calls):
        result = await http_complete.async_http_chat_complete(
            provider_id="anthropic", base_url=url, api_model="claude-test", api_key="local-test",
            messages=[{"role": "system", "content": "只读"}, {"role": "user", "content": "证据"}], max_tokens=1024,
            prefer_json=prefer_json,
        )
        assert result == "原样正文"
        header, body = calls[0]
        assert "/messages" in header
        assert "x-api-key: local-test" in header
        assert body == {"model": "claude-test", "max_tokens": 1024,
                        "messages": [{"role": "user", "content": "证据"}], "system": "只读"}


@pytest.mark.parametrize("prefer_json", [False, True])
async def test_router_readonly_completion_requires_explicit_model_and_existing_policy(prefer_json):
    from src.llm.router import LLMProviderRouter, ModelSpec
    router = LLMProviderRouter()
    router.register_model(ModelSpec(id="selected", name="Chosen", provider_id="custom",
                                    base_url="http://localhost", api_model="glm-5.3",
                                    max_output_tokens=2048, reasoning_effort="high"))
    calls = []
    async def capture(**kwargs):
        calls.append(kwargs)
        return "<think>private</think>记录"
    router._async_chat = capture
    fn = getattr(router, "chat_readonly_async", None)
    assert callable(fn), "Router must expose the existing model policy to read-only async requests"
    with pytest.raises(RuntimeError, match="No API key"):
        await fn([], model_id="selected")
    assert not calls
    router.set_api_key("custom", "local-test")
    assert await fn([{"role": "user", "content": "固定输入"}], model_id="selected", prefer_json=prefer_json) == "记录"
    assert calls[0]["api_model"] == "glm-5.3"
    assert calls[0]["max_tokens"] == 2048
    assert calls[0]["reasoning_effort"] == "high"
    assert calls[0]["stream"] is True
    assert "tools" not in calls[0]
    assert calls[0].get("prefer_json", False) is prefer_json
    with pytest.raises(RuntimeError, match="explicit model"):
        await fn([], model_id="")
    assert len(calls) == 1


async def test_cancel_during_retry_backoff_stops_further_requests(monkeypatch):
    sleeping = asyncio.Event()
    async def backoff(delay):
        assert delay == 2
        sleeping.set()
        await asyncio.Event().wait()
    # Narrow seam: original owner uses this for asynchronous backoff only.
    monkeypatch.setattr(http_complete, "_async_retry_sleep", backoff, raising=False)
    async with local_response(status=503) as (url, _, _, calls):
        task = asyncio.create_task(complete(url))
        try:
            await asyncio.wait_for(sleeping.wait(), 2)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert len(calls) == 1
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def test_cancelling_one_request_does_not_cancel_another():
    async with local_response("body") as (slow, received, disconnected, _):
        task = asyncio.create_task(complete(slow))
        try:
            await asyncio.wait_for(received.wait(), 2)
            async with local_response() as (fast, _, _, calls):
                task.cancel()
                assert await complete(fast) == "记录结果"
                assert len(calls) == 1
            with pytest.raises(asyncio.CancelledError):
                await task
            await asyncio.wait_for(disconnected.wait(), 1)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize("status", [400, 401, 403, 422])
async def test_non_retryable_errors_never_fallback_or_change_budget(status):
    async with local_response(status=status, payload={"error": "invalid request"}) as (url, _, _, calls):
        with pytest.raises(RuntimeError, match=f"LLM API error {status}"):
            await complete(url, max_tokens=1024, reasoning_effort="high")
        assert len(calls) == 1
        assert calls[0][1]["max_tokens"] == 1024


@pytest.mark.parametrize("phase", ["headers", "body"])
async def test_task_record_generation_cancellation_closes_socket_without_saving(phase):
    from src import task_notes_store
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.task_notes import TaskNoteUpdateRequest
    from src.task_notes_service import generate_note_update

    async with local_response(phase) as (url, received, disconnected, calls):
        router = LLMProviderRouter()
        router.register_model(ModelSpec(
            id="local-model", name="Local", provider_id="custom", api_model="glm-5.3",
            base_url=url, max_output_tokens=1024, context_window=32000,
        ))
        router.set_api_key("custom", "local-test")
        router._async_chat = http_complete.async_http_chat_complete
        task = asyncio.create_task(generate_note_update(
            {"run_id": "run-a", "messages": [{"id": "m1", "agent": "User", "text": "核对暂停"}]},
            TaskNoteUpdateRequest(request_id="once", document_id=None,
                                  expected_revision=0, range=None, entry_ids=None),
            router=router, model_id="local-model",
        ))
        try:
            await asyncio.wait_for(received.wait(), 2)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            await asyncio.wait_for(disconnected.wait(), 1)
            assert len(calls) == 1
            assert task_notes_store.load("run-a") is None
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize("phase", ["headers", "body"])
@pytest.mark.parametrize("action", ["cancel", "disconnect", "shutdown"])
@pytest.mark.parametrize("accept", ["application/json", "application/x-ndjson"])
async def test_task_record_route_lifecycle_closes_real_provider_socket(monkeypatch, phase, action, accept):
    from fastapi import HTTPException, Request, Response
    from src import main, task_notes_service, task_notes_store
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.routes.task_notes import cancel_task_notes, update_task_notes
    from src.run_state_store import load_run_state, save_run_state
    from src.state import initial_state
    from src.task_notes import TaskNoteCancelRequest, TaskNoteUpdateRequest

    # This test enters the real lifespan. Restore its original queue/PTY loop
    # bindings on exit; later non-lifespan clients must not inherit a closed loop.
    from src import plain_chat_pool_queue
    from src.interactive_pty_runtime import interactive_pty_manager
    for owner, names in (
        (plain_chat_pool_queue, ("_main_loop", "_resume_handler", "_refresh_handler")),
        (interactive_pty_manager, ("_loop", "_output_handler")),
    ):
        for name in names:
            monkeypatch.setattr(owner, name, getattr(owner, name))

    state = initial_state("run-a")
    state["messages"] = [{"id": "m1", "agent": "User", "text": "核对暂停"}]
    save_run_state(state)
    lost = asyncio.Event()
    async def receive():
        await lost.wait()
        return {"type": "http.disconnect"}

    async with local_response(phase) as (url, received, disconnected, calls):
        router = LLMProviderRouter()
        router.register_model(ModelSpec(
            id="local-model", name="Local", provider_id="custom", api_model="glm-5.3",
            base_url=url, max_output_tokens=1024, context_window=32000,
        ))
        router.set_api_key("custom", "local-test")
        router._async_chat = http_complete.async_http_chat_complete
        monkeypatch.setattr("src.models_config.get_router", lambda: router)
        sent = []
        scope = {"type": "http", "asgi": {"spec_version": "2.3"},
                 "headers": [(b"accept", accept.encode())]}

        async def send(message):
            sent.append(message)

        async def request_operation():
            result = await update_task_notes(
                "run-a", TaskNoteUpdateRequest(request_id="once", model_id="local-model",
                    document_id=None, expected_revision=0, range=None, entry_ids=None),
                Request(scope, receive=receive),
            )
            if accept == "application/x-ndjson":
                await result(scope, receive, send)

        # The real app lifespan, not merely cancelling the transport test task.
        async with main._lifespan(main.app):
            task = asyncio.create_task(request_operation())
            await asyncio.wait_for(received.wait(), 2)
            if action == "cancel":
                response = Response()
                assert cancel_task_notes("run-a", TaskNoteCancelRequest(request_id="once"), response) == {"status": "cancelling"}
                assert response.status_code == 202
            elif action == "disconnect":
                lost.set()
            if action != "shutdown":
                await asyncio.wait_for(disconnected.wait(), 2)
        try:
            if accept == "application/x-ndjson":
                await task
                body = b"".join(item.get("body", b"") for item in sent)
                if action == "disconnect":
                    assert not body.strip()
                else:
                    event = json.loads(body)
                    assert event["type"] == "error" and event["status"] == 409
                    assert event["detail"]["code"] == "UPDATE_CANCELLED"
            else:
                with pytest.raises(HTTPException) as error:
                    await task
                assert error.value.detail["code"] == "UPDATE_CANCELLED"
            await asyncio.wait_for(disconnected.wait(), 1)
            assert len(calls) == 1 and task_notes_store.load("run-a") is None
            assert load_run_state("run-a") == state
        finally:
            task_notes_service.resume_note_updates()
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
