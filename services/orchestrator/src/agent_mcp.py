"""Resolve MCP Hub servers bound to an agent profile (P2-17 / D19)."""

from __future__ import annotations

from typing import Any

from src.mcp_storage import LOCAL_FS_SERVER_ID, load_servers, resolve_local_fs_server

CLUTCH_TOOLS_SERVER_ID = "clutch-tools"


def resolve_agent_mcp_servers(
    agent: dict[str, Any] | None,
    *,
    workspace: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    if not agent:
        return []
    raw_ids = agent.get("mcpServerIds") or []
    wanted = {str(item).strip() for item in raw_ids if str(item).strip()}
    # 内置云宝助手（clutch）开箱即带 clutch-tools（run_command/apply_patch，纯 Python 零依赖）——
    # 对齐云宝 opencode runtime 的默认工具能力，让科研/运维/云原生场景能真执行 cli-kyzs / ctyun-cli。
    # 命令执行是 risky 工具，默认 ask 权限模式下会暂停等用户批准（见 mcp_react / mcp_risk）。
    is_builtin_clutch = bool(agent.get("builtin")) or str(agent.get("agentType", "")).strip() == "clutch"
    if not wanted and not is_builtin_clutch:
        return []
    resolved: list[dict[str, Any]] = []
    if LOCAL_FS_SERVER_ID in wanted:
        local_fs = (
            resolve_local_fs_server(workspace)
            if workspace is not None
            else resolve_local_fs_server()
        )
        if local_fs:
            resolved.append(local_fs)
    if LOCAL_FS_SERVER_ID in wanted or is_builtin_clutch:
        from src.builtin_tools import resolve_clutch_tools_server

        clutch_tools = (
            resolve_clutch_tools_server(workspace)
            if workspace is not None
            else resolve_clutch_tools_server()
        )
        if clutch_tools:
            resolved.append(clutch_tools)
    for server in load_servers():
        server_id = str(server.get("id", "")).strip()
        if server_id not in wanted:
            continue
        if not server.get("enabled", True):
            continue
        endpoint = str(server.get("endpoint", "")).strip()
        if not endpoint:
            continue
        resolved.append(server)
    return resolved
