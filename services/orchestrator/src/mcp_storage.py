"""User MCP server registry persistence (P2-02)."""

from __future__ import annotations

import asyncio
import json
import os
import shlex
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from src.preferences_storage import tr

MCP_ENV = "CLUTCH_MCP_DIR"
VALID_TRANSPORTS = frozenset({"stdio", "http", "sse"})
LOCAL_FS_SERVER_ID = "local-fs"


def resolve_local_fs_server(
    workspace: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    from src.workspace import get_workspace

    workspace = workspace or get_workspace()
    if not workspace:
        return None
    workspace_path = str(workspace.get("workspace_path", "")).strip()
    if not workspace_path:
        return None
    args = ["npx", "-y", "@modelcontextprotocol/server-filesystem", workspace_path]
    return {
        "id": LOCAL_FS_SERVER_ID,
        "name": "Local Filesystem MCP Server",
        "type": "local",
        "transport": "stdio",
        "endpoint": subprocess.list2cmdline(args) if os.name == "nt" else shlex.join(args),
        "enabled": True,
        "builtin": True,
    }


def mcp_dir() -> Path:
    override = os.environ.get(MCP_ENV)
    if override:
        return Path(override)
    from src.storage_helper import get_storage_dir
    return get_storage_dir() / "mcp"


def _servers_file() -> Path:
    path = mcp_dir()
    path.mkdir(parents=True, exist_ok=True)
    return path / "servers.json"


def load_servers() -> list[dict[str, Any]]:
    path = _servers_file()
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    return list(data.get("servers") or [])


def save_servers(servers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    _servers_file().write_text(
        json.dumps({"servers": servers}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    return servers


def validate_server_payload(
    *,
    name: str,
    transport: str,
    endpoint: str,
) -> dict[str, Any]:
    label = name.strip()
    cmd = endpoint.strip()
    mode = transport.strip().lower()
    if not label:
        raise ValueError(tr("Name cannot be empty", "名称不能为空"))
    if mode not in VALID_TRANSPORTS:
        raise ValueError(tr("Transport type must be stdio or http", "传输类型须为 stdio 或 http"))
    if not cmd:
        raise ValueError(tr("Endpoint cannot be empty", "端点不能为空"))
    if mode in {"http", "sse"}:
        parsed = urlparse(cmd)
        if parsed.scheme not in {"http", "https"}:
            raise ValueError(tr("HTTP endpoint must be an http(s) URL", "HTTP 端点须为 http(s) URL"))
    server_type = "remote" if mode in {"http", "sse"} else "local"
    return {
        "name": label,
        "type": server_type,
        "transport": mode,
        "endpoint": cmd,
    }


def register_server(
    *,
    name: str,
    transport: str,
    endpoint: str,
    env: dict[str, str] | None = None,
) -> dict[str, Any]:
    payload = validate_server_payload(name=name, transport=transport, endpoint=endpoint)
    servers = load_servers()
    entry = {
        "id": f"mcp_{uuid.uuid4().hex[:8]}",
        "enabled": True,
        **payload,
    }
    if env:
        entry["env"] = {
            str(key): str(value)
            for key, value in env.items()
            if str(key).strip()
        }
    servers.append(entry)
    save_servers(servers)
    return entry


def remove_server(server_id: str) -> list[dict[str, Any]]:
    servers = load_servers()
    next_servers = [item for item in servers if item.get("id") != server_id]
    if len(next_servers) == len(servers):
        raise ValueError(tr("MCP server not found", "未找到该 MCP 服务器"))
    return save_servers(next_servers)


def toggle_server(server_id: str, *, enabled: bool) -> list[dict[str, Any]]:
    servers = load_servers()
    updated = False
    next_servers: list[dict[str, Any]] = []
    for item in servers:
        if item.get("id") == server_id:
            next_servers.append({**item, "enabled": enabled})
            updated = True
        else:
            next_servers.append(item)
    if not updated:
        raise ValueError(tr("MCP server not found", "未找到该 MCP 服务器"))
    return save_servers(next_servers)


_cached_tools: dict[tuple[str, str], list[dict[str, Any]]] = {}


async def get_server_tools(
    endpoint: str,
    env: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    if not endpoint:
        return []
    env_key = json.dumps(env or {}, ensure_ascii=False, sort_keys=True)
    cache_key = (endpoint, env_key)
    if cache_key in _cached_tools:
        return _cached_tools[cache_key]

    def _query():
        from src.mcp_client import McpClient
        client = McpClient("temp", endpoint, env=env)
        if not client.start():
            raise RuntimeError(client.last_error or "Failed to start MCP server")
        try:
            return client.list_tools()
        finally:
            client.close()

    tools = await asyncio.to_thread(_query)
    if tools:
        _cached_tools[cache_key] = tools
    return tools


def clear_tools_cache(endpoint: str | None = None) -> None:
    """Clear all cached catalogs, or every environment variant for an endpoint."""
    if endpoint is None:
        _cached_tools.clear()
        return
    for cache_key in list(_cached_tools):
        if cache_key[0] == endpoint:
            _cached_tools.pop(cache_key, None)


def _probe_endpoint_sync(
    endpoint: str,
    *,
    env: dict[str, str] | None = None,
    name: str = "probe",
) -> dict[str, Any]:
    """Connect once and expose a truthful tools/list result."""
    from src.mcp_client import McpClient

    command = (endpoint or "").strip()
    if not command:
        return {
            "ok": False,
            "toolsCount": 0,
            "tools": [],
            "error": "Missing MCP endpoint / command",
        }
    client = McpClient(name, command, env=env)
    if not client.start():
        return {
            "ok": False,
            "toolsCount": 0,
            "tools": [],
            "error": client.last_error or "Failed to start MCP server",
        }
    try:
        tools = client.list_tools()
    except Exception as exc:
        return {
            "ok": False,
            "toolsCount": 0,
            "tools": [],
            "error": str(exc).strip() or "tools/list failed",
        }
    finally:
        client.close()
    env_key = json.dumps(env or {}, ensure_ascii=False, sort_keys=True)
    clear_tools_cache(command)
    _cached_tools[(command, env_key)] = tools
    return {
        "ok": True,
        "toolsCount": len(tools),
        "tools": tools,
        "error": None,
    }


async def probe_server_by_id(server_id: str) -> dict[str, Any]:
    """Probe a registered server, including the run-scoped filesystem entry."""
    from src.workspace import get_workspace

    resolved_id = (server_id or "").strip()
    if not resolved_id:
        raise ValueError(tr("MCP server id is required", "需要 MCP 服务器 id"))
    if resolved_id == "local-fs":
        workspace = get_workspace()
        if not workspace:
            return {
                "id": resolved_id,
                "name": "Local Filesystem MCP Server",
                "ok": False,
                "toolsCount": 0,
                "tools": [],
                "error": "Authorize a workspace first",
            }
        endpoint = resolve_local_fs_server(workspace)["endpoint"]
        result = await asyncio.to_thread(
            _probe_endpoint_sync,
            endpoint,
            name="local-fs",
        )
        return {
            "id": resolved_id,
            "name": "Local Filesystem MCP Server",
            **result,
        }

    for server in load_servers():
        if server.get("id") != resolved_id:
            continue
        raw_env = server.get("env")
        env = (
            {str(key): str(value) for key, value in raw_env.items()}
            if isinstance(raw_env, dict)
            else None
        )
        result = await asyncio.to_thread(
            _probe_endpoint_sync,
            str(server.get("endpoint") or ""),
            env=env,
            name=str(server.get("name") or resolved_id),
        )
        return {
            "id": resolved_id,
            "name": server.get("name") or resolved_id,
            **result,
        }
    raise ValueError(tr("MCP server not found", "未找到该 MCP 服务器"))



def save_raw_config(servers_list: list[dict[str, Any]]) -> list[dict[str, Any]]:
    existing = {server["id"]: server for server in load_servers()}
    validated = []
    for s in servers_list:
        if s.get("id") == "local-fs" or s.get("builtin"):
            continue
        payload = validate_server_payload(
            name=s.get("name", ""),
            transport=s.get("transport", "stdio"),
            endpoint=s.get("endpoint", "")
        )
        server_id = s.get("id") or f"mcp_{uuid.uuid4().hex[:8]}"
        enabled = s.get("enabled", True)
        env = s.get("env") if "env" in s else existing.get(server_id, {}).get("env")
        if "env" in s and not isinstance(env, dict):
            raise ValueError("env must be an object; use {} to clear it")
        entry = {
            "id": server_id,
            "enabled": enabled,
            **payload
        }
        if isinstance(env, dict):
            entry["env"] = env
        validated.append(entry)
    save_servers(validated)
    return validated


def import_from_claude() -> list[dict[str, Any]]:
    imported_count = 0
    servers = load_servers()
    paths = []
    if sys.platform == "darwin":
        paths.append(Path.home() / "Library/Application Support/Claude/claude_desktop_config.json")
    elif sys.platform == "win32":
        appdata = os.environ.get("APPDATA")
        if appdata:
            paths.append(Path(appdata) / "Claude" / "claude_desktop_config.json")
    paths.append(Path.home() / ".claude.json")

    for path in paths:
        if not path.is_file():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            mcp_servers = data.get("mcpServers") or {}
            for name, cfg in mcp_servers.items():
                cmd = cfg.get("command")
                args = cfg.get("args") or []
                env = cfg.get("env") or {}
                if not cmd:
                    continue
                endpoint_cmd = cmd
                if args:
                    import shlex
                    endpoint_cmd = cmd + " " + " ".join(shlex.quote(arg) for arg in args)
                exists = any(s.get("endpoint") == endpoint_cmd for s in servers)
                if not exists:
                    entry = {
                        "id": f"mcp_{uuid.uuid4().hex[:8]}",
                        "name": f"Claude {name}",
                        "type": "local",
                        "transport": "stdio",
                        "endpoint": endpoint_cmd,
                        "enabled": True,
                    }
                    if env:
                        entry["env"] = env
                    servers.append(entry)
                    imported_count += 1
        except Exception:
            continue
    if imported_count > 0:
        save_servers(servers)
    return servers


async def serialize_server_status(server: dict[str, Any]) -> dict[str, Any]:
    enabled = bool(server.get("enabled", True))
    if not enabled:
        return {
            **server,
            "status": "failed",
            "toolsCount": 0,
            "lastHeartbeat": "Disabled",
            "tools": [],
        }
    raw_env = server.get("env")
    env = (
        {str(key): str(value) for key, value in raw_env.items()}
        if isinstance(raw_env, dict)
        else None
    )
    try:
        tools = await get_server_tools(server["endpoint"], env=env)
    except RuntimeError as exc:
        return {
            **server, "status": "failed", "toolsCount": 0,
            "lastHeartbeat": str(exc), "tools": [],
        }
    return {
        **server,
        "status": "connected",
        "toolsCount": len(tools),
        "lastHeartbeat": "Connected",
        "tools": tools,
    }


async def build_mcp_status_payload() -> dict[str, Any]:
    from src.workspace import get_workspace

    workspace = get_workspace()
    connected = workspace is not None
    endpoint = ""
    if workspace:
        endpoint = resolve_local_fs_server(workspace)["endpoint"]

    tools = []
    connection_error = ""
    if connected and endpoint:
        try:
            tools = await get_server_tools(endpoint)
        except RuntimeError as exc:
            connection_error = str(exc)
        connected = bool(tools)

    filesystem = {
        "id": "local-fs",
        "name": "Local Filesystem MCP Server",
        "type": "local",
        "transport": "stdio",
        "endpoint": endpoint or "npx -y @modelcontextprotocol/server-filesystem",
        "status": "connected" if connected else "failed",
        "toolsCount": len(tools) if connected else 0,
        "lastHeartbeat": connection_error or ("Connected" if connected else "Authorize a workspace first"),
        "builtin": True,
        "tools": tools,
    }
    user_servers = []
    for item in load_servers():
        serialized = await serialize_server_status(item)
        user_servers.append(serialized)
    return {
        "filesystem": {
            "connected": connected,
            "tools": filesystem["toolsCount"],
            "workspace_path": workspace["workspace_path"] if workspace else None,
        },
        "servers": [filesystem, *user_servers],
    }
