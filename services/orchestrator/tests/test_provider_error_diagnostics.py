"""Actual HTTP errors retain safe evidence without retrying or dispatching tools."""

import asyncio
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest

from src.llm import context_usage as cu
from src.llm import http_complete as http
from src.main import _friendly_error_reply
from src.task_notes_sources import _public_model_requests


@pytest.mark.parametrize("value", ["sk-private-value", "eyJprivate-value", "https://private.invalid/key", "password=private"])
def test_error_request_identity_does_not_retain_credentials_or_urls(value):
    with cu.capture_model_requests(purpose="chat") as measured:
        with cu.measure_model_request("fixture", "fixture"):
            with pytest.raises(http.LLMProviderError):
                with cu.measure_transport_attempt("stream"):
                    raise http.LLMProviderError({"request_id": value}, source="stream")
    assert value not in json.dumps(measured)


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("mode", ["sync-stream", "async-stream", "async-json", "sync-json-response", "sync-json"])
async def test_http_error_survives_save_and_source_reader_without_replaying(provider, mode, tmp_path, monkeypatch):
    monkeypatch.setattr("src.llm.model_request_policy.resolve_anthropic_transport", lambda **kw: (
        kw["base_url"], kw["api_model"], kw["api_key"],
    ))
    error = {"code": 500002, "type": "PARAM_ERROR", "status": 400, "request_id": "gateway-fixture",
             "message": "password=PRIVATE_VALUE https://private.invalid/prompt", "prompt": "PRIVATE_PROMPT"}
    calls = []
    if provider == "custom":
        chunks = [{"id": "response-fixture", "choices": [{"delta": {"tool_calls": [{
            "id": "call-fixture", "index": 0, "function": {"name": "write_file", "arguments": '{"text":"科研"}'},
        }]}}]}, {"error": error}]
    else:
        chunks = [{"type": "content_block_start", "index": 0, "content_block": {
            "type": "tool_use", "id": "call-fixture", "name": "write_file", "input": {},
        }}, {"type": "error", "error": error}]
    wire = ("".join(f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n" for chunk in chunks)
            + "data: [DONE]\n\n").encode()
    if "json" in mode:
        wire = json.dumps({"type": "error", "error": error}).encode()

    class Gateway(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(200)
            self.send_header("Content-Type", "application/json" if "json" in mode else "text/event-stream")
            self.send_header("X-Request-ID", "http-fixture")
            self.send_header("Content-Length", str(len(wire)))
            self.end_headers()
            self.wfile.write(wire)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Gateway)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with cu.capture_model_requests(purpose="chat") as measured:
            with pytest.raises(http.LLMProviderError) as caught:
                args = dict(provider_id=provider, base_url=f"http://127.0.0.1:{server.server_port}/v1",
                            api_model="fixture", api_key="", messages=[])
                if mode == "sync-json":
                    with cu.measure_model_request(provider, "fixture"):
                        http._post_json(f"{args['base_url']}/messages", {}, {})
                elif mode.startswith("sync"):
                    # Receiving a complete tool argument must still not return a dispatchable batch.
                    http.http_chat_complete(**args, tools=[{"type": "function", "function": {
                        "name": "write_file", "parameters": {"type": "object"},
                    }}])
                else:
                    await http.async_http_chat_complete(**args, stream=mode == "async-stream")
        assert len(calls) == 1
        attempt = measured["requests"][0]["attempts"][0]
        assert attempt["status"] == "failed"
        assert attempt["httpStatus"] == 200
        assert attempt["providerError"] == {
            "source": "json" if "json" in mode else "stream",
            "code": "500002", "type": "PARAM_ERROR", "category": "invalid_request", "reportedStatus": 400,
        }
        assert "gateway-fixture" in attempt["providerResponseIds"]
        assert attempt["providerResponseHeaders"]["x-request-id"] == "http-fixture"
        assert "retryReason" not in attempt
        saved = tmp_path / "measurements.json"
        saved.write_text(json.dumps(measured))
        public = _public_model_requests(json.loads(saved.read_text()))
        assert public["requests"][0]["attempts"][0]["providerError"] == attempt["providerError"]
        wrapped = RuntimeError("generic wrapper")
        wrapped.__cause__ = caught.value
        reply = _friendly_error_reply(wrapped)
        assert "请求参数" in reply and "本轮未完成" in reply
        if "stream" in mode:
            assert "本批工具未执行" in reply
        assert "PRIVATE" not in json.dumps(public) + str(caught.value) + reply
        assert "https://private" not in json.dumps(public)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


@pytest.mark.parametrize("value", ["sk-secret", "Bearer secret", "https://private.invalid", "password=secret", "x" * 81, {"secret": "x"}, True])
def test_untrusted_error_identifiers_are_not_retained(value):
    error = http.LLMProviderError({"code": value, "type": value, "status": value}, source="stream")
    assert error.provider_error == {"source": "stream", "category": "unknown"}
    assert "具体原因尚未确认" in _friendly_error_reply(error)


@pytest.mark.parametrize("payload,category", [
    ({"type": "overloaded_error"}, "unavailable"),
    ({"code": "insufficient_quota", "status": 429}, "quota"),
    ({"status": 429}, "rate_limit"),
    ({"status_code": 503}, "unavailable"),
    ({"type": "authentication_error"}, "authentication"),
    ({"code": "unfamiliar"}, "unknown"),
])
def test_service_classification_does_not_claim_model_root_cause_or_retries(payload, category):
    error = http.LLMProviderError(payload, source="stream")
    assert error.provider_error["category"] == category
    reply = _friendly_error_reply(error)
    assert "自动重试" not in reply and "模型自身" not in reply
    assert "执行失败：provider_error" not in reply


async def test_cancelled_request_does_not_acquire_provider_error_or_retry():
    with cu.capture_model_requests(purpose="chat") as measured:
        with pytest.raises(asyncio.CancelledError):
            with cu.measure_model_request("custom", "fixture"):
                with cu.measure_transport_attempt("stream"):
                    raise asyncio.CancelledError()
    attempt = measured["requests"][0]["attempts"][0]
    assert attempt["status"] == "cancelled"
    assert "providerError" not in attempt and "retryReason" not in attempt
