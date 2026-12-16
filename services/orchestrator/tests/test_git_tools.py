from __future__ import annotations

import json
import subprocess


def _git(cwd, *args: str) -> None:
    subprocess.run(
        ["git", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )


def test_git_tools_are_registered_risk_classified_and_workspace_bound(tmp_path) -> None:
    from src.builtin_tools import execute_builtin_tool, list_builtin_tools
    from src.mcp_risk import is_risky_mcp_tool
    from src.workspace import bind_effective_workspace_root, release_effective_workspace_root

    _git(tmp_path, "init")
    _git(tmp_path, "config", "user.email", "yunbao@test.invalid")
    _git(tmp_path, "config", "user.name", "Yunbao Test")
    target = tmp_path / "hello.txt"
    target.write_text("hello\n", encoding="utf-8")
    _git(tmp_path, "add", "hello.txt")
    _git(tmp_path, "commit", "-m", "initial")
    target.write_text("hello\nworld\n", encoding="utf-8")

    names = {tool["name"] for tool in list_builtin_tools()}
    assert {"git_status", "git_diff", "git_commit"} <= names
    assert is_risky_mcp_tool("git_commit") is True
    assert is_risky_mcp_tool("git_status") is False
    assert is_risky_mcp_tool("git_diff") is False

    token = bind_effective_workspace_root(tmp_path)
    try:
        assert "hello.txt" in execute_builtin_tool("git_status", {})
        assert "+world" in execute_builtin_tool(
            "git_diff", {"paths": ["hello.txt"]}
        )
        committed = execute_builtin_tool(
            "git_commit",
            {"message": "add world", "paths": ["hello.txt"]},
        )
    finally:
        release_effective_workspace_root(token)

    payload = json.loads(committed)
    assert payload["ok"] is True
    assert payload["sha"]
