"""Side-chat disconnect must close its provider socket, not just its UI."""

import asyncio
import json
import socket
import struct
import sys
from contextlib import asynccontextmanager, nullcontext
from urllib.parse import urlsplit

import pytest
from starlette.requests import ClientDisconnect, Request

from src.llm.http_complete import LLMResponseError, async_http_chat_complete
from src.llm.router import LLMProviderRouter, ModelSpec
from src.routes.collaboration import ScratchDiscussionRequest, yunbao_chat_scratch_stream
from src.scratch_discussion import scratch_discussion_event_stream


def wire_events(provider):
    if provider == "anthropic":
        return [
            {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "核查"}},
            {"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "回答"}},
            {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 2}},
            {"type": "message_stop"},
        ]
    return [
        {"choices": [{"delta": {"reasoning_content": "核查"}}]},
        {"choices": [{"delta": {"content": "回答"}, "finish_reason": "stop"}]},
        {"choices": [], "usage": {"prompt_tokens": 3, "completion_tokens": 2}},
    ]


@asynccontextmanager
async def provider_socket(provider="custom", phase="complete", events=None, frame_interval=0):
    received, disconnected, finished = asyncio.Event(), asyncio.Event(), asyncio.Event()
    calls = []
    frames = [f"data: {json.dumps(event)}\n\n".encode() for event in (events if events is not None else wire_events(provider))]

    async def serve(reader, writer):
        try:
            header = await reader.readuntil(b"\r\n\r\n")
            length = next(int(line.split(b":", 1)[1]) for line in header.split(b"\r\n") if line.lower().startswith(b"content-length:"))
            calls.append(json.loads(await reader.readexactly(length)))
            if phase != "headers":
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n")
                for frame in (frames if phase == "complete" else frames[:1]):
                    if frame_interval:
                        await asyncio.sleep(frame_interval)
                    writer.write(frame)
                    await writer.drain()
            received.set()
            if phase != "complete":
                try:
                    remainder = await reader.read()
                except ConnectionResetError:
                    # Cancellation may close an unread SSE socket with RST, not FIN.
                    disconnected.set()
                else:
                    if remainder == b"":
                        disconnected.set()
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except ConnectionResetError:
                # The reset has already closed the socket; teardown must still finish.
                pass
            finally:
                finished.set()

    server = await asyncio.start_server(serve, "127.0.0.1", 0)
    try:
        yield f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}", received, disconnected, calls
    finally:
        server.close()
        await server.wait_closed()
        if received.is_set():
            await asyncio.wait_for(finished.wait(), 2)


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
async def test_readonly_stream_preserves_incremental_callbacks_and_result(provider):
    deltas = []
    async with provider_socket(provider) as (url, _, _, calls):
        result = await async_http_chat_complete(
            provider_id=provider, base_url=url, api_model="test-model", api_key="test-key",
            messages=[{"role": "user", "content": "核查"}],
            on_reasoning_delta=lambda delta: deltas.append(("thinking", delta)),
            on_text_delta=lambda delta: deltas.append(("text", delta)),
        )
        assert result == "回答"
        assert deltas == [("thinking", "核查"), ("text", "回答")]
        assert len(calls) == 1 and calls[0]["stream"] is True
        assert "tools" not in calls[0]


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
async def test_readonly_completion_aggregates_original_stream_without_ui_callbacks(monkeypatch, provider):
    from src.llm import http_complete

    monkeypatch.setattr(http_complete, "_RETRY_DELAYS", ())
    async with provider_socket(provider) as (url, _, _, calls):
        router = LLMProviderRouter()
        router.register_model(ModelSpec(id="read-only", name="Read only", provider_id=provider,
                                        api_model="test-model", base_url=url))
        router.set_api_key(provider, "test-key")
        router._async_chat = async_http_chat_complete
        assert await router.chat_readonly_async([], model_id="read-only") == "回答"
        assert len(calls) == 1 and calls[0]["stream"] is True
        assert "tools" not in calls[0]


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
async def test_readonly_completion_rejects_partial_stream_without_json_fallback(monkeypatch, provider):
    from src.llm import http_complete

    monkeypatch.setattr(http_complete, "_RETRY_DELAYS", ())
    async with provider_socket(provider, events=wire_events(provider)[:1]) as (url, _, _, calls):
        router = LLMProviderRouter()
        router.register_model(ModelSpec(id="read-only", name="Read only", provider_id=provider,
                                        api_model="test-model", base_url=url))
        router.set_api_key(provider, "test-key")
        router._async_chat = async_http_chat_complete
        with pytest.raises(LLMResponseError, match="incomplete_stream"):
            await router.chat_readonly_async([], model_id="read-only")
        assert len(calls) == 1


async def test_readonly_completion_keeps_receiving_across_total_generation_time():
    import time

    async def bounded_completion(**kwargs):
        return await async_http_chat_complete(**kwargs, timeout_sec=0.5)

    # Three frames 0.2s apart exceed the read window in total, but no individual
    # read is idle for 0.5s. The caller still receives only the complete answer.
    async with provider_socket(frame_interval=0.2) as (url, _, _, calls):
        router = LLMProviderRouter()
        router.register_model(ModelSpec(id="slow", name="Slow", provider_id="custom",
                                        api_model="test-model", base_url=url))
        router.set_api_key("custom", "test-key")
        router._async_chat = bounded_completion
        started = time.monotonic()
        assert await router.chat_readonly_async([], model_id="slow") == "回答"
        assert time.monotonic() - started > 0.5
        assert len(calls) == 1 and calls[0]["stream"] is True


async def test_provider_fixture_observes_an_abrupt_tcp_reset_as_disconnection():
    async with provider_socket(phase="body") as (url, received, disconnected, calls):
        address = urlsplit(url)
        _, writer = await asyncio.open_connection(address.hostname, address.port)
        writer.write(b"POST / HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}")
        await writer.drain()
        await asyncio.wait_for(received.wait(), 2)
        writer.get_extra_info("socket").setsockopt(
            socket.SOL_SOCKET, socket.SO_LINGER,
            struct.pack("hh" if sys.platform == "win32" else "ii", 1, 0),
        )
        writer.transport.abort()
        await asyncio.wait_for(disconnected.wait(), 1)
        assert calls == [{}]


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
async def test_readonly_stream_incomplete_response_is_not_retried(provider):
    async with provider_socket(provider, events=wire_events(provider)[:1]) as (url, _, _, calls):
        with pytest.raises(LLMResponseError, match="incomplete_stream"):
            await async_http_chat_complete(
                provider_id=provider, base_url=url, api_model="test-model", api_key="test-key",
                messages=[], on_text_delta=lambda _delta: None,
            )
        assert len(calls) == 1


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("phase", ["headers", "body"])
async def test_side_chat_disconnect_closes_provider_socket(monkeypatch, provider, phase):
    from src.state import initial_state

    async with provider_socket(provider, phase) as (url, received, disconnected, calls):
        router = LLMProviderRouter()
        router.register_model(ModelSpec(id="local", name="Local", provider_id=provider,
                                        api_model="test-model", base_url=url))
        router.set_api_key(provider, "test-key")
        router.set_active_model("local")
        router._async_chat = async_http_chat_complete
        monkeypatch.setattr("src.models_config.get_router", lambda: router)
        monkeypatch.setattr("src.run_state_store.load_run_state", lambda _run: initial_state("cancel-scratch"))
        response = await yunbao_chat_scratch_stream(ScratchDiscussionRequest(run_id="cancel-scratch", text="核查"))
        lost = asyncio.Event()
        sent = []

        async def receive():
            await lost.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            sent.append(message)

        # Match the installed Uvicorn HTTP host's ASGI spec version.
        task = asyncio.create_task(response(Request({"type": "http", "asgi": {"spec_version": "2.3"}}).scope, receive, send))
        try:
            await asyncio.wait_for(received.wait(), 2)
            lost.set()
            await asyncio.wait_for(task, 2)
            await asyncio.wait_for(disconnected.wait(), 1)
            assert len(calls) == 1
            assert not any(b'"lifecycle":"sealed"' in item.get("body", b"") for item in sent)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def test_closing_one_side_chat_does_not_cancel_another():
    release = asyncio.Event()
    cancelled = []

    async def chat(messages, *, on_text_delta, on_reasoning_delta):
        name = messages[0]["content"]
        on_reasoning_delta(name)
        try:
            await release.wait()
            return name
        except asyncio.CancelledError:
            cancelled.append(name)
            raise

    a, b = [scratch_discussion_event_stream([{"role": "user", "content": name}],
                                            request_id=name, chat=chat) for name in ["a", "b"]]
    try:
        for stream in [a, b]:
            await anext(stream)
            assert (await anext(stream))["kind"] == "reasoning_delta"
        await a.aclose()
        assert cancelled == ["a"]
        release.set()
        assert (await anext(b))["reply"] == "b"
        assert cancelled == ["a"]
    finally:
        await a.aclose()
        await b.aclose()


@pytest.mark.parametrize("fault", [
    "disconnect_sending", "disconnect_waiting", "send_error", "task_cancel",
])
async def test_disconnect_after_delta_awaits_model_cleanup_before_returning(monkeypatch, fault):
    """Both waiting for and sending a chunk must own the provider's teardown."""
    from types import SimpleNamespace

    cleanup_finished = asyncio.Event()
    disconnected = asyncio.Event()
    workers = []
    events = []

    async def chat(_messages, *, on_text_delta, on_reasoning_delta):
        workers.append(asyncio.current_task())
        on_reasoning_delta("partial")
        try:
            await asyncio.Event().wait()
        finally:
            # Socket/context cleanup has suspension points in real httpx.
            await asyncio.sleep(0.01)
            cleanup_finished.set()

    from src.llm.router import LLMProviderRouter
    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(
        resolve_model_spec=LLMProviderRouter().resolve_model_spec, chat_readonly_stream_async=chat,
    ))
    response = await yunbao_chat_scratch_stream(ScratchDiscussionRequest(
        run_id="", request_id="disconnect-during-delta", text="synthetic",
    ))

    async def receive():
        await disconnected.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        for line in message.get("body", b"").splitlines():
            event = json.loads(line)
            events.append(event)
            if event["lifecycle"] == "delta":
                if fault == "send_error":
                    raise OSError("synthetic client disconnected")
                if fault == "task_cancel":
                    asyncio.current_task().cancel()
                disconnected.set()
                if fault == "disconnect_waiting":
                    # The stream enters queue.get() before the listener resumes.
                    return
        await asyncio.sleep(0)

    try:
        expected_error = {
            "send_error": ClientDisconnect, "task_cancel": asyncio.CancelledError,
        }.get(fault)
        with pytest.raises(expected_error) if expected_error else nullcontext():
            await asyncio.wait_for(response(
                Request({"type": "http", "asgi": {
                    "spec_version": "2.4" if expected_error else "2.3",
                }}).scope,
                receive, send,
            ), 2)
        assert cleanup_finished.is_set(), "ASGI returned before model cleanup finished"
        assert len(workers) == 1 and workers[0].done()
        assert response.body_iterator.ag_frame is None
        assert not any(event["lifecycle"] == "sealed" for event in events)
    finally:
        for worker in workers:
            if not worker.done():
                worker.cancel()
        await asyncio.gather(*workers, return_exceptions=True)


@pytest.mark.parametrize("phase", ["response_start", "started_event"])
async def test_side_chat_send_failure_before_worker_starts_does_not_request_model(monkeypatch, phase):
    from types import SimpleNamespace

    async def chat(*args, **kwargs):
        pytest.fail("A disconnected response must not start the model")

    from src.llm.router import LLMProviderRouter
    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(
        resolve_model_spec=LLMProviderRouter().resolve_model_spec, chat_readonly_stream_async=chat,
    ))
    response = await yunbao_chat_scratch_stream(ScratchDiscussionRequest(text="synthetic"))

    async def receive():
        pytest.fail("ASGI 2.4 observes disconnect through send")

    async def send(message):
        if phase == "response_start" or message["type"] == "http.response.body":
            raise OSError("synthetic send failure")

    with pytest.raises(ClientDisconnect):
        await response({"type": "http", "asgi": {"spec_version": "2.4"}}, receive, send)
    assert response.body_iterator.ag_frame is None


async def test_side_chat_failure_keeps_partial_events_without_a_success_terminal():
    async def chat(_messages, *, on_text_delta, on_reasoning_delta):
        on_reasoning_delta("核查")
        on_text_delta("部分答复")
        raise LLMResponseError("incomplete_stream")

    events = [event async for event in scratch_discussion_event_stream([], request_id="failed", chat=chat)]
    assert [event["kind"] for event in events] == ["started", "reasoning_delta", "text_delta", "error"]
    assert events[-1]["lifecycle"] == "failed"


@pytest.mark.parametrize("phase", ["headers", "body"])
async def test_cancelled_stream_records_cancelled_transport_not_success(phase):
    from src.llm.context_usage import capture_model_requests

    with capture_model_requests(purpose="scratch_discussion") as measured:
        async with provider_socket(phase=phase) as (url, received, disconnected, calls):
            task = asyncio.create_task(async_http_chat_complete(
                provider_id="custom", base_url=url, api_model="test-model", api_key="test-key",
                messages=[], on_text_delta=lambda _delta: None,
            ))
            try:
                await asyncio.wait_for(received.wait(), 2)
                task.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await task
                await asyncio.wait_for(disconnected.wait(), 1)
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
    assert len(calls) == 1
    assert len(measured["requests"]) == 1
    request = measured["requests"][0]
    assert request["status"] == "cancelled"
    assert request["attempts"][0]["status"] == "cancelled"
    assert request["attempts"][0]["usage"] is None


async def test_side_chat_retains_active_model_policy_and_never_admits_tools():
    router = LLMProviderRouter()
    router.register_model(ModelSpec(id="selected", name="Selected", provider_id="custom",
                                    api_model="glm-5.3", base_url="http://localhost",
                                    max_output_tokens=2048, reasoning_effort="high"))
    router.set_active_model("selected")
    calls = []

    async def capture(**kwargs):
        calls.append(kwargs)
        return "<think>内部片段</think>答复"

    router._async_chat = capture
    with pytest.raises(RuntimeError, match="No API key"):
        await router.chat_readonly_stream_async([], on_text_delta=lambda _: None, on_reasoning_delta=lambda _: None)
    assert calls == []
    router.set_api_key("custom", "test-key")
    assert await router.chat_readonly_stream_async([], on_text_delta=lambda _: None, on_reasoning_delta=lambda _: None) == "答复"
    assert len(calls) == 1
    assert calls[0]["api_model"] == "glm-5.3"
    assert calls[0]["max_tokens"] == 2048
    assert calls[0]["reasoning_effort"] == "high"
    assert "tools" not in calls[0]
