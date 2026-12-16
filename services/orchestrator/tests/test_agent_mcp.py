"""Tests for MCP server binding on agents (P2-17)."""

from __future__ import annotations

from src.agent_mcp import resolve_agent_mcp_servers


def test_local_filesystem_endpoint_preserves_one_workspace_argument():
    import shlex
    from src.agent_mcp import resolve_local_fs_server

    for path in ["/tmp/a workspace", "/tmp/中文 空间", "/tmp/a'quoted\" space"]:
        server = resolve_local_fs_server({"workspace_path": path})
        assert shlex.split(server["endpoint"]) == ["npx", "-y", "@modelcontextprotocol/server-filesystem", path]


def test_filesystem_resources_use_the_same_quoted_endpoint(monkeypatch):
    from src.agent_mcp import resolve_local_fs_server
    from src.mcp_resources import _resolve_server

    workspace = {"workspace_path": "/tmp/中文 空间 'quoted'"}
    monkeypatch.setattr("src.workspace.get_workspace", lambda: workspace)
    assert _resolve_server("local-fs")["endpoint"] == resolve_local_fs_server(workspace)["endpoint"]


def test_resolve_agent_mcp_servers_filters_enabled(monkeypatch) -> None:
    monkeypatch.setattr(
        "src.agent_mcp.load_servers",
        lambda: [
            {
                "id": "mcp_a",
                "name": "Filesystem",
                "endpoint": "npx -y @modelcontextprotocol/server-filesystem /tmp",
                "enabled": True,
            },
            {
                "id": "mcp_b",
                "name": "Disabled",
                "endpoint": "npx -y fake",
                "enabled": False,
            },
        ],
    )
    agent = {"mcpServerIds": ["mcp_a", "mcp_b", "missing"]}
    resolved = resolve_agent_mcp_servers(agent)
    assert len(resolved) == 1
    assert resolved[0]["id"] == "mcp_a"


def test_resolve_agent_mcp_servers_includes_builtin_local_fs(monkeypatch) -> None:
    monkeypatch.setattr("src.agent_mcp.load_servers", lambda: [])
    monkeypatch.setattr(
        "src.agent_mcp.resolve_local_fs_server",
        lambda: {
            "id": "local-fs",
            "name": "Local Filesystem MCP Server",
            "endpoint": "npx -y @modelcontextprotocol/server-filesystem /workspace",
            "enabled": True,
        },
    )
    monkeypatch.setattr("src.builtin_tools.resolve_clutch_tools_server", lambda: None)
    resolved = resolve_agent_mcp_servers({"mcpServerIds": ["local-fs"]})
    assert len(resolved) == 1
    assert resolved[0]["id"] == "local-fs"


def test_resolve_agent_mcp_servers_pairs_clutch_tools_with_local_fs(monkeypatch) -> None:
    monkeypatch.setattr("src.agent_mcp.load_servers", lambda: [])
    monkeypatch.setattr(
        "src.agent_mcp.resolve_local_fs_server",
        lambda: {"id": "local-fs", "name": "Local Filesystem MCP Server", "endpoint": "npx"},
    )
    monkeypatch.setattr(
        "src.builtin_tools.resolve_clutch_tools_server",
        lambda: {"id": "clutch-tools", "name": "Clutch Builtin Tools", "virtual": True},
    )
    resolved = resolve_agent_mcp_servers({"mcpServerIds": ["local-fs"]})
    assert [item["id"] for item in resolved] == ["local-fs", "clutch-tools"]


def test_builtin_clutch_agent_gets_clutch_tools_by_default(monkeypatch) -> None:
    """内置云宝助手（builtin/clutch）无需绑定即默认带 clutch-tools（含 run_command）。"""
    monkeypatch.setattr("src.agent_mcp.load_servers", lambda: [])
    monkeypatch.setattr(
        "src.builtin_tools.resolve_clutch_tools_server",
        lambda: {"id": "clutch-tools", "name": "Clutch Builtin Tools", "virtual": True},
    )
    # builtin 标记 → 默认带 clutch-tools（不带 local-fs，因为它需要 npx）
    resolved = resolve_agent_mcp_servers({"builtin": True, "mcpServerIds": []})
    assert [item["id"] for item in resolved] == ["clutch-tools"]
    # agentType=clutch 同样触发
    resolved2 = resolve_agent_mcp_servers({"agentType": "clutch"})
    assert [item["id"] for item in resolved2] == ["clutch-tools"]


def test_non_builtin_agent_without_binding_gets_nothing(monkeypatch) -> None:
    monkeypatch.setattr("src.agent_mcp.load_servers", lambda: [])
    assert resolve_agent_mcp_servers({"agentType": "claude-cli", "mcpServerIds": []}) == []


def test_run_command_builtin_tool_executes_shell(tmp_path) -> None:
    from src.builtin_tools import execute_builtin_tool, list_builtin_tools

    names = {t["name"] for t in list_builtin_tools()}
    assert "run_command" in names
    out = execute_builtin_tool("run_command", {"command": "echo 云宝OK"},
                               workspace_path=str(tmp_path))
    assert "云宝OK" in out


def test_run_command_without_workspace_cannot_bypass_authorization(monkeypatch) -> None:
    from src.builtin_tools import execute_builtin_tool

    monkeypatch.setattr("src.builtin_tools._workspace_root", lambda *_args: None)
    assert execute_builtin_tool("run_command", {"command": "echo ignored"}).startswith(
        "Error executing tool:"
    )


def test_run_command_is_risky() -> None:
    from src.mcp_risk import is_risky_mcp_tool

    # 走审批门（默认 ask 模式暂停）
    assert is_risky_mcp_tool("clutch-tools__run_command") is True
