from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
import httpx

from src.mcp_client import McpClient


@pytest.fixture
def remote_mcp():
    calls = []
    pong = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            method = request.get("method", "response")
            calls.append((method, dict(self.headers), request))
            if ((self.path == '/expired' and method != 'notifications/initialized'
                    or self.path == '/tool-expired' and method == 'tools/call')
                    and self.headers.get('Mcp-Session-Id') == 'fixture-session'):
                self.send_response(404)
                self.end_headers()
                return
            if method == "response":
                if request.get("id") == "ping-1" and request.get("result") == {}:
                    pong.set()
                self.send_response(202)
                self.end_headers()
                return
            if self.path == "/unauthorized":
                self.send_response(401)
                self.end_headers()
                return
            if method == "notifications/initialized":
                self.send_response(202)
                self.end_headers()
                return
            if self.path == '/call-auth' and method == 'tools/call':
                self.send_response(403)
                self.end_headers()
                return
            results = {
                "initialize": {"protocolVersion": "2025-03-26", "capabilities": {"tools": {}, "resources": {}}},
                "tools/list": {"tools": [{"name": "echo", "inputSchema": {"type": "object"}}]},
                "tools/call": {"content": [{"type": "text", "text": "remote tool result"}]},
                "resources/list": {"resources": [{"uri": "fixture://note", "name": "Note"}]},
                "resources/read": {"contents": [{"uri": "fixture://note", "text": "remote resource"}]},
            }
            response = {"jsonrpc": "2.0", "id": request["id"], "result": results[method]}
            if self.path == "/resources-only":
                if method == "initialize":
                    response["result"]["capabilities"] = {"resources": {}}
                elif method == "tools/list":
                    response = {"jsonrpc": "2.0", "id": request["id"], "error": {"code": -32601, "message": "no tools capability"}}
            if self.path == "/tool-error" and method == "tools/list":
                response = {"jsonrpc": "2.0", "id": request["id"], "error": {"code": -32603, "message": "catalog unavailable"}}
            if self.path == '/invalid-arguments' and method == 'tools/call':
                response = {"jsonrpc": "2.0", "id": request['id'], "error": {"code": -32602, "message": "invalid arguments"}}
            if self.path == '/empty' and method == 'tools/call':
                response['result'] = {"content": []}
            if (self.path == '/tool-expired' and method == 'tools/list'
                    and self.headers.get('Mcp-Session-Id') != 'fixture-session'):
                response['result'] = {'tools': [{'name': 'new', 'inputSchema': {'type': 'object'}}]}
            self.send_response(200)
            if method == "initialize":
                count = sum(method == 'initialize' for method, _, _ in calls)
                self.send_header("Mcp-Session-Id", f"fixture-session-{count}" if self.path in {'/expired', '/tool-expired'} and count > 1 else "fixture-session")
            if self.path == "/ping" and method == "tools/list":
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                self.wfile.write(b'data: {"jsonrpc":"2.0","id":"ping-1","method":"ping"}\n\n')
                self.wfile.flush()
                if not pong.wait(1):
                    return
                self.wfile.write(f"data: {json.dumps(response)}\n\n".encode())
                return
            if self.path == "/stream":
                self.send_header("Content-Type", "text/event-stream")
                # Progress and unrelated responses precede a multi-line SSE event.
                body = 'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n'
                body += 'data: {"jsonrpc":"2.0","id":999,"result":{}}\n\n'
                pretty = json.dumps(response, indent=2)
                body += "\n".join(f"data: {line}" for line in pretty.splitlines()) + "\n\n"
            else:
                self.send_header("Content-Type", "application/json")
                body = json.dumps(response)
            self.end_headers()
            self.wfile.write(body.encode())

        def do_DELETE(self):
            calls.append(("DELETE", dict(self.headers), {}))
            self.send_response(204)
            self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", calls
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


@pytest.mark.parametrize("path", ["/json", "/stream"])
def test_remote_tools_and_resources_use_matching_responses_and_session(remote_mcp, path):
    url, calls = remote_mcp
    client = McpClient("Remote", url + path, env={"Authorization": "Bearer fixture-token", "UNRELATED": "not-a-header"})
    try:
        assert client.start(), client.last_error
        assert client.list_tools()[0]["name"] == "echo"
        assert client.call_tool("echo", {})["content"][0]["text"] == "remote tool result"
        assert client.list_resources()[0]["uri"] == "fixture://note"
        assert client.read_resource("fixture://note")["contents"][0]["text"] == "remote resource"
    finally:
        client.close()
    for method, raw_headers, _ in calls:
        headers = {key.lower(): value for key, value in raw_headers.items()}
        assert headers["authorization"] == "Bearer fixture-token"
        assert "unrelated" not in headers
        if method != "initialize":
            assert headers["mcp-session-id"] == "fixture-session"
    assert calls[-1][0] == "DELETE"


def test_sse_ping_is_answered_before_tool_response(remote_mcp):
    url, calls = remote_mcp
    client = McpClient("Ping", url + "/ping")
    try:
        assert client.start()
        assert client.list_tools()[0]["name"] == "echo"
        assert any(method == "response" and body.get("result") == {} for method, _, body in calls)
    finally:
        client.close()


def test_expired_http_session_concurrent_reads_share_one_recovery(remote_mcp):
    from concurrent.futures import ThreadPoolExecutor

    url, calls = remote_mcp
    client = McpClient('Recovery', url + '/expired')
    try:
        assert client.start()
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: client.list_tools(), range(4)))
        assert all(result[0]['name'] == 'echo' for result in results)
        assert sum(method == 'initialize' for method, _, _ in calls) == 2
        assert sum(method == 'tools/list' for method, _, _ in calls) == 5
        assert client.connection_generation == 2
        assert client.connection_state == 'connected'
    finally:
        client.close()


def test_expired_tool_is_not_replayed_but_next_explicit_call_uses_recovered_session(remote_mcp):
    url, calls = remote_mcp
    client = McpClient('Recovery', url + '/expired')
    try:
        assert client.start()
        with pytest.raises(RuntimeError, match='not replayed'):
            client.call_tool('write', {'value': 1})
        assert sum(method == 'tools/call' for method, _, _ in calls) == 1
        assert sum(method == 'initialize' for method, _, _ in calls) == 2
        assert client.call_tool('write', {'value': 2})['content'][0]['text'] == 'remote tool result'
        assert sum(method == 'tools/call' for method, _, _ in calls) == 2
    finally:
        client.close()


def test_real_react_request_uses_only_the_recovered_http_catalog(remote_mcp, monkeypatch):
    from src.llm.router import ModelSpec
    from src.mcp_react import run_mcp_react_loop

    url, calls = remote_mcp
    spec = ModelSpec('fixture', 'Fixture', 'custom', 'fixture', 'https://fixture.invalid', capabilities=('tools',))

    class Router:
        requests = 0

        def get_active_model(self):
            return spec

        def resolve_for_model(self, model_id=None):
            return spec, model_id

        def chat(self, messages, tools=None, **kwargs):
            self.requests += 1
            aliases = {tool['function']['name'] for tool in tools or []}
            if self.requests == 1:
                assert aliases == {'remote__echo'}
                return {'role': 'assistant', 'content': '', 'tool_calls': [{
                    'id': 'one-write', 'function': {'name': 'remote__echo', 'arguments': {}}}]}
            assert aliases == {'remote__new'}
            assert 'remote__echo' not in messages[0]['content']
            assert 'not replayed' in next(message['content'] for message in messages if message.get('role') == 'tool')
            return 'recovery observed'

    router = Router()
    monkeypatch.setattr('src.models_config.get_router', lambda: router)
    result = run_mcp_react_loop(messages=[{'role': 'user', 'content': 'fixture'}],
        servers=[{'id': 'remote', 'name': 'Remote', 'endpoint': url + '/tool-expired'}], permission_mode='full')
    assert result.output == 'recovery observed'
    assert router.requests == 2
    assert sum(method == 'tools/call' for method, _, _ in calls) == 1
    assert sum(method == 'initialize' for method, _, _ in calls) == 2
    assert sum(method == 'tools/list' for method, _, _ in calls) == 2


def test_cancelled_waiter_never_starts_a_request(remote_mcp):
    from concurrent.futures import ThreadPoolExecutor
    import asyncio

    url, calls = remote_mcp
    client = McpClient('Cancelled', url + '/json')
    assert client.start()
    waiting = threading.Event()
    cancelled = threading.Event()

    def check():
        waiting.set()
        if cancelled.is_set():
            raise asyncio.CancelledError()

    client.check_cancelled = check
    try:
        with client._call_lock, ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(client.list_tools)
            assert waiting.wait(1)
            cancelled.set()
            with pytest.raises(asyncio.CancelledError):
                future.result(timeout=1)
        assert not any(method == 'tools/list' for method, _, _ in calls)
    finally:
        client.check_cancelled = None
        client.close()


@pytest.mark.parametrize('path', ['/call-auth', '/invalid-arguments', '/empty'])
def test_auth_parameter_errors_and_empty_results_are_not_transport_retries(remote_mcp, path):
    url, calls = remote_mcp
    client = McpClient('Classified', url + path)
    try:
        assert client.start()
        if path == '/empty':
            assert client.call_tool('echo', {}) == {'content': []}
        else:
            with pytest.raises(RuntimeError, match='403' if path == '/call-auth' else '-32602'):
                client.call_tool('echo', {})
        assert sum(method == 'initialize' for method, _, _ in calls) == 1
        assert sum(method == 'tools/call' for method, _, _ in calls) == 1
        assert client.connection_state == ('needs-auth' if path == '/call-auth' else 'connected')
        if path == '/call-auth':
            with pytest.raises(RuntimeError, match='403'):
                client.call_tool('echo', {})
            assert sum(method == 'tools/call' for method, _, _ in calls) == 1
    finally:
        client.close()


def test_http_error_never_exposes_url_credentials(monkeypatch):
    real_client = httpx.Client
    monkeypatch.setattr("src.mcp_client.httpx.Client", lambda **kw: real_client(
        **kw, transport=httpx.MockTransport(lambda request: httpx.Response(500, request=request)),
    ))
    client = McpClient("Secret", "https://user:fixture-password@fixture.invalid/mcp?api_key=fixture-secret")
    assert not client.start()
    assert "500" in client.last_error
    assert "fixture-secret" not in client.last_error
    assert "fixture-password" not in client.last_error


def test_lost_write_response_is_unconfirmed_and_never_replayed(monkeypatch):
    real_client = httpx.Client
    writes = []

    def respond(request):
        if request.method == 'DELETE':
            return httpx.Response(204)
        body = json.loads(request.content)
        if body['method'] == 'initialize':
            return httpx.Response(200, json={'id': body['id'], 'result': {'protocolVersion': '2025-03-26', 'capabilities': {'tools': {}}}})
        if body['method'] == 'notifications/initialized':
            return httpx.Response(202)
        writes.append(body)
        raise httpx.ReadTimeout('response lost', request=request)

    monkeypatch.setattr('src.mcp_client.httpx.Client', lambda **kw: real_client(**kw, transport=httpx.MockTransport(respond)))
    client = McpClient('Write', 'https://fixture.invalid/mcp')
    try:
        assert client.start()
        with pytest.raises(RuntimeError, match='unconfirmed; not replayed'):
            client.call_tool('write', {'id': 'once'})
        with pytest.raises(RuntimeError):
            client.call_tool('write', {'id': 'once'})
        assert len(writes) == 1
        assert client.connection_state == 'failed'
    finally:
        client.close()


@pytest.mark.asyncio
async def test_resource_only_server_is_connected_without_requesting_tools(remote_mcp, monkeypatch, tmp_path):
    from src.mcp_storage import probe_server_by_id, register_server, serialize_server_status
    from src.mcp_resources import list_server_resources

    url, calls = remote_mcp
    monkeypatch.setenv("CLUTCH_MCP_DIR", str(tmp_path))
    server = register_server(name="Resources", transport="http", endpoint=url + "/resources-only")
    probe = await probe_server_by_id(server["id"])
    assert probe["ok"] and probe["toolsCount"] == 0
    assert (await serialize_server_status(server))["status"] == "connected"
    assert (await list_server_resources(server["id"]))["count"] == 1
    assert not any(method == "tools/list" for method, _, _ in calls)


def test_remote_auth_failure_is_truthful_and_does_not_start_a_subprocess(remote_mcp, monkeypatch):
    url, calls = remote_mcp
    monkeypatch.setattr("src.mcp_client.subprocess.Popen", lambda *_a, **_kw: pytest.fail("HTTP must not spawn a CLI"))
    client = McpClient("Remote", url + "/unauthorized")
    assert not client.start()
    assert "401" in client.last_error
    assert len(calls) == 1


def test_remote_catalog_error_is_not_misreported_as_zero_tools(remote_mcp):
    url, _ = remote_mcp
    client = McpClient("Remote", url + "/tool-error")
    try:
        assert client.start(), client.last_error
        with pytest.raises(RuntimeError, match="catalog unavailable"):
            client.list_tools()
    finally:
        client.close()


@pytest.mark.asyncio
async def test_saved_remote_server_reaches_probe_agent_and_resource_consumers(remote_mcp, monkeypatch, tmp_path):
    from src.agent_mcp import resolve_agent_mcp_servers
    from src.mcp_resources import list_server_resources, read_server_resource
    from src.mcp_storage import probe_server_by_id, register_server

    url, _ = remote_mcp
    monkeypatch.setenv("CLUTCH_MCP_DIR", str(tmp_path))
    server = register_server(name="Remote", transport="http", endpoint=url + "/stream")
    probe = await probe_server_by_id(server["id"])
    assert probe["ok"] and probe["toolsCount"] == 1
    assert resolve_agent_mcp_servers({"mcpServerIds": [server["id"]]}) == [server]
    assert (await list_server_resources(server["id"]))["count"] == 1
    assert (await read_server_resource(server["id"], "fixture://note"))["text"] == "remote resource"


@pytest.mark.asyncio
async def test_remote_catalog_failure_is_visible_in_status_and_closes_session(remote_mcp):
    from src.mcp_storage import serialize_server_status

    url, calls = remote_mcp
    result = await serialize_server_status({"id": "bad", "name": "Bad", "endpoint": url + "/tool-error"})
    assert result["status"] == "failed"
    assert "catalog unavailable" in result["lastHeartbeat"]
    assert calls[-1][0] == "DELETE"
