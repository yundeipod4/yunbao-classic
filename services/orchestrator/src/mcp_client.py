"""Synchronous MCP JSON-RPC client over stdio or Streamable HTTP."""

from __future__ import annotations

import json
import os
import queue
import shlex
import subprocess
import threading
import time
from collections.abc import Callable
from contextlib import contextmanager
from typing import Any
from urllib.parse import urlsplit

import httpx


class McpSessionExpiredError(RuntimeError):
    """The peer rejected this session; this does not prove a tool's outcome."""


class McpAuthenticationError(RuntimeError):
    """Credentials require user action, never a reconnect loop."""


class McpTransportError(RuntimeError):
    """A lost response cannot establish whether a remote operation took effect."""


class McpClient:
    def __init__(self, name: str, endpoint: str, env: dict[str, str] | None = None):
        self.name = name
        self.endpoint = endpoint.strip()
        self.env = env
        self.proc: subprocess.Popen | None = None
        self._next_id = 1
        self._responses: queue.Queue[dict[str, Any]] = queue.Queue()
        self._reader_thread: threading.Thread | None = None
        self.last_error: str | None = None
        self._http: httpx.Client | None = None
        self._headers: dict[str, str] = {}
        self._capabilities: dict[str, Any] | None = None
        self._call_lock = threading.RLock()
        self.check_cancelled: Callable[[], None] | None = None
        self.connection_state = "closed"
        self.connection_generation = 0

    def _check_active(self) -> None:
        if self.check_cancelled is not None:
            self.check_cancelled()

    @contextmanager
    def _serialized_call(self):
        # The stdio response queue and HTTP session share this client owner.
        # Waiters join the completed recovery instead of opening more sessions.
        self._check_active()
        while not self._call_lock.acquire(timeout=0.05):
            self._check_active()
        try:
            self._check_active()
            yield
        finally:
            self._call_lock.release()

    def start(self) -> bool:
        self._check_active()
        self.last_error = None
        self._capabilities = None
        self.connection_state = "connecting"
        if self.endpoint.lower().startswith(("http://", "https://")):
            return self._start_http()
        try:
            args = shlex.split(self.endpoint, posix=os.name != "nt")
        except ValueError as exc:
            self.last_error = f"Invalid MCP command: {exc}"
            self.connection_state = "failed"
            return False
        if os.name == "nt":
            args = [part.strip('"') for part in args]
        if not args:
            self.last_error = "Empty MCP endpoint / command"
            self.connection_state = "failed"
            return False
        env_vars = os.environ.copy()
        env_vars["NPM_CONFIG_UPDATE_NOTIFIER"] = "false"
        env_vars["NPM_CONFIG_AUDIT"] = "false"
        env_vars["NPM_CONFIG_FUND"] = "false"
        env_vars["NO_UPDATE_NOTIFIER"] = "1"
        if self.env:
            env_vars.update(self.env)
        try:
            self.proc = subprocess.Popen(
                args,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                env=env_vars,
                text=True,
                bufsize=1,
            )
            self._reader_thread = threading.Thread(target=self._read_loop, daemon=True)
            self._reader_thread.start()
            # Handshake
            result = self.call(
                "initialize",
                {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "clientInfo": {"name": "clutch-client", "version": "1.0.0"},
                },
                timeout=5.0,
            )
            self._capabilities = result.get("capabilities")
            self.notify("notifications/initialized")
            self._check_active()
            self.connection_state = "connected"
            self.connection_generation += 1
            return True
        except FileNotFoundError as exc:
            self.last_error = f"Command not found: {exc.filename or args[0]}"
            self.close()
            self.connection_state = "failed"
            self._check_active()
            return False
        except Exception as exc:
            self.last_error = str(exc).strip() or exc.__class__.__name__
            self.close()
            self.connection_state = "failed"
            self._check_active()
            return False

    def _start_http(self) -> bool:
        self._headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        # The existing MCP Env field carries explicit remote request headers.
        # Never forward the process environment or follow credentialed redirects.
        for key, value in (self.env or {}).items():
            if key.lower() in {"authorization", "x-api-key"}:
                self._headers[key] = value
            elif key.lower().startswith("header_"):
                header = key[7:].replace("_", "-")
                if header.lower() not in {"host", "content-length", "mcp-session-id", "mcp-protocol-version", "accept", "content-type"}:
                    self._headers[header] = value
        try:
            self._http = httpx.Client(timeout=30.0, follow_redirects=False)
            result = self.call("initialize", {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "yunbao-client", "version": "1.0.0"},
            }, timeout=15.0)
            protocol = result.get("protocolVersion")
            if protocol not in {"2025-03-26", "2025-06-18", "2025-11-25"}:
                raise RuntimeError(f"Unsupported MCP HTTP protocol version: {protocol}")
            self._headers["MCP-Protocol-Version"] = protocol
            self._capabilities = result.get("capabilities")
            self.notify("notifications/initialized")
            self._check_active()
            self.connection_state = "connected"
            self.connection_generation += 1
            return True
        except (httpx.HTTPError, RuntimeError, ValueError, OSError) as exc:
            self.last_error = str(exc).strip() or type(exc).__name__
            self.close()
            self.connection_state = "needs-auth" if isinstance(exc, McpAuthenticationError) else "failed"
            self._check_active()
            return False

    def _http_message(self, payload: dict[str, Any], timeout: float) -> dict[str, Any]:
        try:
            return self._http_request(payload, timeout)
        except httpx.HTTPError as exc:
            status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else type(exc).__name__
            # httpx exception text contains the full URL, including query credentials.
            message = f"MCP HTTP {status} ({urlsplit(self.endpoint).hostname})"
            if not isinstance(exc, httpx.HTTPStatusError) or exc.response.status_code >= 500:
                self.connection_state = "failed"
                self.last_error = message
                raise McpTransportError(message) from None
            raise RuntimeError(message) from None

    def _http_request(self, payload: dict[str, Any], timeout: float) -> dict[str, Any]:
        assert self._http is not None
        deadline = time.monotonic() + timeout
        with self._http.stream("POST", self.endpoint, headers=self._headers, json=payload, timeout=timeout) as response:
            if response.status_code in {401, 403}:
                self.connection_state = "needs-auth"
                self.last_error = f"MCP HTTP {response.status_code}: configure Authorization or X-API-Key in the server headers; no automatic login was started"
                raise McpAuthenticationError(self.last_error)
            if response.status_code in {404, 405} and payload.get("method") == "initialize":
                raise RuntimeError(f"MCP HTTP {response.status_code}: use a Streamable HTTP MCP endpoint; legacy HTTP+SSE endpoints are not supported")
            if response.status_code == 404 and "Mcp-Session-Id" in self._headers:
                self.connection_state = "failed"
                self.last_error = "MCP HTTP session expired (404). The tool was not replayed."
                raise McpSessionExpiredError(self.last_error)
            response.raise_for_status()
            session_id = response.headers.get("mcp-session-id")
            if session_id and payload.get("method") == "initialize":
                self._headers["Mcp-Session-Id"] = session_id
            if "id" not in payload or "method" not in payload:
                return {}
            if "text/event-stream" in response.headers.get("content-type", ""):
                data: list[str] = []
                for line in response.iter_lines():
                    self._check_active()
                    if time.monotonic() >= deadline:
                        raise TimeoutError("Timeout waiting for MCP HTTP response")
                    if line.startswith("data:"):
                        data.append(line[5:].lstrip(" "))
                    elif not line and data:
                        event = json.loads("\n".join(data))
                        data = []
                        messages = event if isinstance(event, list) else [event]
                        for message in messages:
                            if isinstance(message, dict) and "method" in message and "id" in message:
                                reply = {"jsonrpc": "2.0", "id": message["id"]}
                                if message["method"] == "ping":
                                    reply["result"] = {}
                                else:
                                    reply["error"] = {"code": -32601, "message": "Client method not supported"}
                                self._http_message(reply, max(0.01, deadline - time.monotonic()))
                                continue
                            if (isinstance(message, dict)
                                    and message.get("id") == payload["id"]
                                    and ("result" in message or "error" in message)):
                                return message
                raise RuntimeError("MCP HTTP stream ended without the matching response")
            response.read()
            self._check_active()
            message = response.json()
            if (not isinstance(message, dict) or message.get("id") != payload["id"]
                    or not ("result" in message or "error" in message)):
                raise RuntimeError("MCP HTTP response did not match the request id")
            return message

    def _read_loop(self) -> None:
        if not self.proc or not self.proc.stdout:
            return
        for line in self.proc.stdout:
            try:
                self._responses.put(json.loads(line.strip()))
            except (json.JSONDecodeError, TypeError):
                continue

    def _read_response(self, req_id: int, timeout: float = 5.0) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while True:
            self._check_active()
            if not self.proc:
                raise RuntimeError("Process terminated")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Timeout waiting for MCP response")
            try:
                data = self._responses.get(timeout=min(remaining, 0.05))
            except queue.Empty:
                continue
            if data.get("id") == req_id:
                return data
            if self.proc.poll() is not None and self._responses.empty():
                raise TimeoutError("Timeout waiting for MCP response")

    def call(
        self, method: str, params: dict[str, Any] | None = None, timeout: float = 5.0
    ) -> dict[str, Any]:
        with self._serialized_call():
            if method != "initialize" and self.connection_state in {"failed", "needs-auth", "disabled", "removed"}:
                raise RuntimeError(self.last_error or f"MCP connection {self.connection_state}")
            req = {"jsonrpc": "2.0", "id": self._next_id, "method": method, "params": params or {}}
            self._next_id += 1
            try:
                return self._call_once(req, timeout)
            except McpSessionExpiredError:
                if method == "initialize":
                    raise
                self._check_active()
                self.close()
                self._check_active()
                if not self.start():
                    raise RuntimeError(f"MCP session recovery failed: {self.last_error}; tool not replayed") from None
                # Only protocol reads can be safely repeated. Tool annotations
                # are advisory and cannot establish a remote write's outcome.
                if method not in {"tools/list", "resources/list", "resources/read", "ping"}:
                    raise McpSessionExpiredError("MCP session restored; tool not replayed. Its result is unconfirmed.") from None
                self._check_active()
                return self._call_once(req, timeout)
            except McpTransportError as exc:
                if method == "tools/call":
                    raise McpTransportError(f"{exc}; tool result is unconfirmed; not replayed") from exc
                raise

    def _call_once(self, req: dict[str, Any], timeout: float) -> dict[str, Any]:
        if self._http is not None:
            res = self._http_message(req, timeout)
        elif self.proc and self.proc.stdin:
            self.proc.stdin.write(json.dumps(req) + "\n")
            self.proc.stdin.flush()
            res = self._read_response(req["id"], timeout=timeout)
        else:
            raise RuntimeError("Client not connected")
        self._check_active()
        if "error" in res:
            raise RuntimeError(f"MCP protocol error: {res['error']}")
        result = res.get("result")
        if not isinstance(result, dict):
            raise RuntimeError("MCP result must be an object")
        return result

    def notify(self, method: str, params: dict[str, Any] | None = None) -> None:
        if self._http is not None:
            self._http_message({"jsonrpc": "2.0", "method": method, "params": params or {}}, 5.0)
            return
        if not self.proc or not self.proc.stdin:
            raise RuntimeError("Client not connected")
        notif = {
            "jsonrpc": "2.0",
            "method": method,
            "params": params or {},
        }
        self.proc.stdin.write(json.dumps(notif) + "\n")
        self.proc.stdin.flush()

    def list_tools(self) -> list[dict[str, Any]]:
        if self._capabilities is not None and "tools" not in self._capabilities:
            return []
        res = self.call("tools/list", timeout=5.0)
        tools = res.get("tools", []) if isinstance(res, dict) else None
        if not isinstance(tools, list) or any(
            not isinstance(tool, dict)
            or not isinstance(tool.get("name"), str) or not tool["name"].strip()
            or not isinstance(tool.get("inputSchema", {}), dict)
            for tool in tools
        ):
            raise RuntimeError("Invalid MCP tools/list response: expected tool objects with name and inputSchema")
        return tools

    def list_resources(self) -> list[dict[str, Any]]:
        """Return resources exposed by the connected MCP server."""
        if self._capabilities is not None and "resources" not in self._capabilities:
            return []
        result = self.call("resources/list", timeout=5.0)
        return result.get("resources") or []

    def read_resource(self, uri: str) -> dict[str, Any]:
        """Read one MCP resource by URI."""
        return self.call("resources/read", {"uri": uri}, timeout=15.0)

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        return self.call("tools/call", {"name": name, "arguments": arguments}, timeout=30.0)

    def close(self) -> None:
        self.connection_state = "closed"
        if self._http is not None:
            try:
                if "Mcp-Session-Id" in self._headers:
                    response = self._http.delete(self.endpoint, headers=self._headers, timeout=2.0)
                    if response.status_code not in {404, 405}:
                        response.raise_for_status()
            except httpx.HTTPError as exc:
                # Teardown failure must not hide the original request error.
                import logging
                logging.getLogger(__name__).warning("MCP HTTP session cleanup failed: %s", type(exc).__name__)
            finally:
                self._http.close()
                self._http = None
                self._headers = {}
        if self.proc:
            try:
                if self.proc.stdin:
                    req = {"jsonrpc": "2.0", "id": self._next_id, "method": "shutdown"}
                    self.proc.stdin.write(json.dumps(req) + "\n")
                    self.proc.stdin.flush()
                    notif = {"jsonrpc": "2.0", "method": "notifications/exit"}
                    self.proc.stdin.write(json.dumps(notif) + "\n")
                    self.proc.stdin.flush()
            except Exception:
                pass
            try:
                self.proc.terminate()
                self.proc.wait(timeout=1.0)
            except Exception:
                try:
                    self.proc.kill()
                except Exception:
                    pass
            self.proc = None
            self._reader_thread = None
