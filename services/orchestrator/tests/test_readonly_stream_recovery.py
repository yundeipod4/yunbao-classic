"""Read-only recovery must never expose/replay partial output or save twice."""

import asyncio
import json

import httpx
import pytest

from src.llm import http_complete as transport
from src.llm.context_usage import capture_model_requests


def sse(text, reason=None):
    return ('data: ' + json.dumps({'choices': [{'delta': {'content': text},
                                               'finish_reason': reason}]}) + '\n\n').encode()


class BrokenStream(httpx.AsyncByteStream):
    def __init__(self, failure):
        self.failure = failure

    async def __aiter__(self):
        if self.failure == 'empty_stop':
            yield sse('', 'stop') + b'data: [DONE]\n\n'
            return
        if self.failure != 'empty':
            yield sse('{"discard":')
        if self.failure not in ('eof', 'empty'):
            raise self.failure('PRIVATE_TOKEN in upstream message')


def install_transport(monkeypatch, failure=httpx.RemoteProtocolError, *, always=False):
    calls = []
    async def handle(request):
        calls.append(json.loads(request.content))
        if len(calls) == 1 or always:
            return httpx.Response(200, stream=BrokenStream(failure))
        return httpx.Response(200, content=sse('{"answer":"complete"}', 'stop') + b'data: [DONE]\n\n')
    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    monkeypatch.setattr(transport, '_RETRY_DELAYS', (0,))
    return calls


async def complete(**kwargs):
    return await transport.async_http_chat_complete(
        provider_id='custom', base_url='https://fixture.invalid/v1', api_model='fixture',
        api_key='private-key', messages=[{'role': 'user', 'content': 'synthetic'}],
        max_tokens=1024, prefer_json=True, stream=True, **kwargs,
    )


@pytest.mark.parametrize('failure', [httpx.ReadTimeout, httpx.ReadError, httpx.RemoteProtocolError, 'eof', 'empty'])
async def test_unpublished_readonly_stream_recovers_same_request(monkeypatch, failure):
    calls = install_transport(monkeypatch, failure)
    with capture_model_requests(purpose='task_record_update') as measured:
        answer = await complete()
    assert answer == '{"answer":"complete"}'
    assert len(calls) == 2 and calls[0] == calls[1]
    assert calls[0]['response_format'] == {'type': 'json_object'}
    assert 'tools' not in calls[0]
    assert len(measured['requests']) == 1
    attempts = measured['requests'][0]['attempts']
    assert [a['status'] for a in attempts] == ['failed', 'completed']
    assert attempts[0]['retryReason'] == 'readonly_stream_interrupted'
    assert 'PRIVATE_TOKEN' not in str(measured)


@pytest.mark.parametrize('always', [False, True])
async def test_empty_completed_record_request_uses_existing_attempt_budget(monkeypatch, always):
    calls = install_transport(monkeypatch, 'empty_stop', always=always)
    with capture_model_requests(purpose='task_record_update') as measured:
        if always:
            with pytest.raises(transport.LLMResponseError, match='empty_response'):
                await complete()
        else:
            assert await complete() == '{"answer":"complete"}'
    assert len(calls) == 2 and calls[0] == calls[1]
    attempts = measured['requests'][0]['attempts']
    assert attempts[0]['retryReason'] == 'readonly_empty_response'
    assert attempts[-1]['status'] == ('failed' if always else 'completed')


@pytest.mark.parametrize('callback', ['on_text_delta', 'on_reasoning_delta'])
async def test_published_output_is_not_replayed_and_partial_text_is_retained(monkeypatch, callback):
    calls = install_transport(monkeypatch)
    with pytest.raises(transport.LLMResponseError) as failed:
        await complete(**{callback: lambda _text: None})
    assert len(calls) == 1
    assert failed.value.partial_text == '{"discard":'
    assert isinstance(failed.value.__cause__, httpx.RemoteProtocolError)
    assert 'PRIVATE_TOKEN' not in str(failed.value)


async def test_recovery_exhaustion_retains_actual_failure_and_stops(monkeypatch):
    calls = install_transport(monkeypatch, httpx.ReadTimeout, always=True)
    with capture_model_requests(purpose='task_record_update') as measured:
        with pytest.raises(transport.LLMResponseError) as failed:
            await complete(timeout_sec=0.05)
    assert len(calls) == 2
    assert isinstance(failed.value.__cause__, httpx.ReadTimeout)
    assert '读取超时' in str(failed.value)
    assert '内容保留' not in str(failed.value)
    assert measured['requests'][0]['status'] == 'failed'
    assert [a['errorType'] for a in measured['requests'][0]['attempts']] == ['ReadTimeout', 'ReadTimeout']


async def test_cancel_during_backoff_does_not_start_another_request(monkeypatch):
    calls = install_transport(monkeypatch)
    backoff = asyncio.Event()
    async def wait(_delay):
        backoff.set()
        await asyncio.Event().wait()
    monkeypatch.setattr(transport, '_async_retry_sleep', wait)
    task = asyncio.create_task(complete())
    await asyncio.wait_for(backoff.wait(), 1)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert len(calls) == 1


@pytest.mark.parametrize('payload', [
    b'data: {invalid}\n\n',
    sse('{"answer":', 'length') + b'data: [DONE]\n\n',
    sse('', 'content_filter') + b'data: [DONE]\n\n',
])
async def test_deterministic_response_failures_never_retry(monkeypatch, payload):
    calls = []
    async def handle(request):
        calls.append(request)
        return httpx.Response(200, content=payload)
    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    monkeypatch.setattr(transport, '_RETRY_DELAYS', (0,))
    with pytest.raises(transport.LLMResponseError):
        await complete()
    assert len(calls) == 1


@pytest.mark.parametrize('cancel', [False, True])
async def test_organization_deadline_or_user_cancel_preserves_saved_record(monkeypatch, cancel):
    from src import task_notes_service as service, task_notes_store as store
    from src.task_notes import TaskNoteError
    from test_task_notes_service import organization_candidate, request, router_for, state

    async def initial(**kwargs):
        return json.dumps(organization_candidate())

    doc = await service.generate_note_update(state(), request(), router=router_for(initial), model_id='chosen')
    original = store.record_path('run-a').read_bytes()
    started, stopped = asyncio.Event(), asyncio.Event()
    calls = []

    class ContinuousStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            started.set()
            while True:
                yield b'data: {"choices":[{"delta":{"reasoning_content":"thinking"},"finish_reason":null}]}\n\n'
                await asyncio.sleep(0.005)

        async def aclose(self):
            stopped.set()

    async def handle(req):
        calls.append(req)
        return httpx.Response(200, stream=ContinuousStream())

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kw: client(transport=httpx.MockTransport(handle), **kw))
    monkeypatch.setattr(service, '_NOTE_GENERATION_TIMEOUT_SEC', 1 if cancel else 0.05)
    router = router_for(transport.async_http_chat_complete)
    task = asyncio.create_task(service.generate_note_update(state(), request(doc, 'waiting'), router=router, model_id='chosen'))
    await asyncio.wait_for(started.wait(), 1)
    if cancel:
        task.cancel()
    with pytest.raises(asyncio.CancelledError if cancel else TaskNoteError) as failed:
        await task
    if not cancel:
        assert failed.value.detail['code'] == 'MODEL_TIMEOUT'
        assert len(failed.value.detail['model_requests']['requests']) == 1
    assert stopped.is_set() and len(calls) == 1
    assert store.record_path('run-a').read_bytes() == original


async def test_total_deadline_includes_retry_backoff(monkeypatch):
    from src import task_notes_service as service, task_notes_store as store
    from src.task_notes import TaskNoteError
    from test_task_notes_service import request, router_for, state

    calls = install_transport(monkeypatch, always=True)
    monkeypatch.setattr(transport, '_RETRY_DELAYS', (5,))
    monkeypatch.setattr(service, '_NOTE_GENERATION_TIMEOUT_SEC', 0.05)
    with pytest.raises(TaskNoteError) as failed:
        await service.generate_note_update(state(), request(), router=router_for(transport.async_http_chat_complete), model_id='chosen')
    assert failed.value.detail['code'] == 'MODEL_TIMEOUT'
    assert len(calls) == 1 and store.load('run-a') is None


@pytest.mark.parametrize('recover', [False, True])
@pytest.mark.parametrize('empty', [False, True], ids=['partial-stream', 'finished-empty'])
async def test_task_record_socket_recovery_saves_once_or_preserves_failure_evidence(monkeypatch, recover, empty):
    from src import task_notes_service as service, task_notes_store as store
    from src.llm.router import LLMProviderRouter, ModelSpec
    from test_task_notes_service import merge, organization_candidate, request, state

    calls = []
    async def serve(reader, writer):
        header = await reader.readuntil(b'\r\n\r\n')
        size = next(int(line.split(b':', 1)[1]) for line in header.split(b'\r\n') if line.lower().startswith(b'content-length:'))
        calls.append(json.loads(await reader.readexactly(size)))
        try:
            writer.write(b'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/event-stream\r\n\r\n')
            complete = recover and len(calls) > 1
            if complete or empty:
                payload = sse(json.dumps(organization_candidate()) if complete else '', 'stop') + b'data: [DONE]\n\n'
            else:
                payload = sse('{"discard":')
            writer.write(f'{len(payload):X}\r\n'.encode() + payload + b'\r\n')
            if complete or empty:
                writer.write(b'0\r\n\r\n')
            await writer.drain()
        finally:
            # Missing final chunk is a genuine HTTP framing failure, even
            # though the model endpoint already returned 200 and some JSON.
            writer.close()
            await writer.wait_closed()

    server = await asyncio.start_server(serve, '127.0.0.1', 0)
    async with server:
        url = f'http://127.0.0.1:{server.sockets[0].getsockname()[1]}/v1'
        router = LLMProviderRouter()
        router.register_model(ModelSpec(id='chosen', name='Synthetic', provider_id='custom', api_model='fixture',
                                        base_url=url, max_output_tokens=2048, context_window=64000))
        router.set_api_key('custom', 'private-key')
        router._async_chat = transport.async_http_chat_complete
        monkeypatch.setattr(transport, '_RETRY_DELAYS', (0,))
        if recover:
            saved = await service.generate_note_update(state(), request(), router=router, model_id='chosen')
            assert saved.revision == 1
            assert await service.generate_note_update(state(), request(), router=router, model_id='chosen') == saved
            measured = store.read_view('run-a')['last_update_measurement']['measured']
        else:
            from src.task_notes import TaskNoteError
            previous = merge()
            store.save(previous, None, 0)
            saved_bytes = store.record_path('run-a').read_bytes()
            with pytest.raises(TaskNoteError) as failed:
                await service.generate_note_update(state(), request(previous, 'failed-update'), router=router, model_id='chosen')
            assert store.record_path('run-a').read_bytes() == saved_bytes
            assert failed.value.detail['code'] == ('MODEL_EMPTY_RESPONSE' if empty else 'MODEL_STREAM_INTERRUPTED')
            assert '本次结果未保存' in failed.value.detail['message']
            assert '自动重试 1 次' in failed.value.detail['message']
            measured = failed.value.detail['model_requests']
        assert len(calls) == 2 and calls[0] == calls[1]
        expected_error = 'LLMEmptyResponseError' if empty else 'RemoteProtocolError'
        assert measured['requests'][0]['attempts'][0]['errorType'] == expected_error
        assert 'private-key' not in str(measured)
