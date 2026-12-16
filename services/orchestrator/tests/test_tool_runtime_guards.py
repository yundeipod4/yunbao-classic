"""Permission rules, hooks and loop-fuse contracts from Clutch v1.3.0."""

from __future__ import annotations

import json
from pathlib import Path

import pytest


@pytest.fixture
def project_hooks(tmp_path):
    from src.workspace import add_workspace, bind_effective_workspace_root, release_effective_workspace_root

    add_workspace(str(tmp_path))
    tmp_path.joinpath(".clutch").mkdir()
    token = bind_effective_workspace_root(tmp_path)
    try:
        yield tmp_path
    finally:
        release_effective_workspace_root(token)


@pytest.mark.parametrize("origin", ["user", "project", "pack"])
@pytest.mark.parametrize("content", ["{broken", "[]", '{"PreToolUse":"deny"}', '{"PreToolUse":["deny"]}'])
def test_invalid_configured_hook_is_visible_denial(tmp_path, monkeypatch, origin, content):
    from src import tool_hooks

    path = tmp_path / "configured-hooks.json"
    path.write_text(content)
    monkeypatch.setattr(tool_hooks, "_user_hooks_path", lambda: path if origin == "user" else tmp_path / "missing.json")
    monkeypatch.setattr(tool_hooks, "_project_hooks_path", lambda: path if origin == "project" else None)
    monkeypatch.setattr(tool_hooks, "_pack_hooks_paths", lambda: [path] if origin == "pack" else [])
    verdict = tool_hooks.evaluate_pretool("write_file", {"path": "file.txt"})
    assert not verdict.allowed
    assert str(path) in verdict.reason


def test_pack_hook_discovery_failure_does_not_allow_tool(monkeypatch):
    from src.tool_hooks import evaluate_pretool

    def unavailable():
        raise PermissionError('registered pack inaccessible')

    monkeypatch.setattr('src.capability_pack.installed_pack_hooks_paths', unavailable)
    verdict = evaluate_pretool('write_file', {'path': 'test.txt'})
    assert not verdict.allowed
    assert 'registered pack inaccessible' in verdict.reason


def test_unreadable_hook_is_not_treated_as_missing(tmp_path, monkeypatch):
    from src import tool_hooks

    path = tmp_path / "hooks.json"
    path.write_text("{}")
    monkeypatch.setattr(tool_hooks, "_user_hooks_path", lambda: path)
    monkeypatch.setattr(tool_hooks, "_project_hooks_path", lambda: None)
    monkeypatch.setattr(tool_hooks, "_pack_hooks_paths", lambda: [])
    monkeypatch.setattr(Path, "read_text", lambda *_a, **_kw: (_ for _ in ()).throw(PermissionError("denied")))
    verdict = tool_hooks.evaluate_pretool("write_file", {})
    assert not verdict.allowed
    assert "denied" in verdict.reason


@pytest.mark.parametrize("tool", ["apply_patch", "clutch-tools__apply_patch"])
@pytest.mark.parametrize("body, allowed", [
    ("*** Add File: public.txt\n+public", True),
    ("*** Add File\npublic.txt\n+public", True),
    ("*** Add File: public.txt\n+public\n*** Delete File: secret.txt", False),
    ("*** Update File: public.txt\n*** Move to: secret.txt\n@@\n-old\n+new", False),
    ("*** Update File: secret.txt\n*** Move to: public.txt\n@@\n-old\n+new", False),
])
def test_project_hook_matches_all_actual_patch_targets(project_hooks, tool, body, allowed):
    from src.tool_hooks import evaluate_pretool

    project_hooks.joinpath(".clutch/hooks.json").write_text(json.dumps({"PreToolUse": [
        {"tool": "apply_patch", "path_pattern": r"secret\.txt$", "reason": "protected file"},
    ]}))
    verdict = evaluate_pretool(tool, {"patch": f"*** Begin Patch\n{body}\n*** End Patch"})
    assert verdict.allowed is allowed
    if not allowed:
        assert verdict.reason == "protected file"


@pytest.mark.parametrize("path, result, allowed", [
    ("public.txt", "public content", True),
    ("public.txt", "PRIVATE_TOKEN", True),
    ("secret.txt", "public content", True),
    ("secret.txt", "PRIVATE_TOKEN", False),
])
def test_posttool_matches_path_and_output_in_the_same_rule(project_hooks, path, result, allowed):
    from src.tool_hooks import evaluate_posttool

    project_hooks.joinpath(".clutch/hooks.json").write_text(json.dumps({"PostToolUse": [
        {"tool": "read_file", "path_pattern": r"secret\.txt$",
         "result_pattern": "PRIVATE_TOKEN", "reason": "restricted output"},
    ]}))
    verdict = evaluate_posttool("read_file", {"path": path}, result)
    assert verdict.allowed is allowed
    assert verdict.phase == "PostToolUse"
    if not allowed:
        assert verdict.reason == "restricted output"


@pytest.mark.parametrize("pattern, allowed", [
    (r"^\.clutch/artifacts/private\.md$", False),
    (r"^private\.md$", True),
])
def test_patch_hook_checks_original_artifact_layout_destination(project_hooks, pattern, allowed):
    from src.artifact_layout import bind_user_turn_text, release_user_turn_text
    from src.tool_hooks import evaluate_posttool, evaluate_pretool

    rule = {"tool": "apply_patch", "path_pattern": pattern, "reason": "protected destination"}
    project_hooks.joinpath(".clutch/hooks.json").write_text(json.dumps({
        "PreToolUse": [rule], "PostToolUse": [rule],
    }))
    args = {"patch": "*** Begin Patch\n*** Add File: private.md\n+research\n*** End Patch"}
    token = bind_user_turn_text("整理一份调研笔记")
    try:
        assert evaluate_pretool("apply_patch", args).allowed is allowed
        assert evaluate_posttool("apply_patch", args, "written").allowed is allowed
    finally:
        release_user_turn_text(token)


@pytest.mark.parametrize("phase", ["PreToolUse", "PostToolUse"])
def test_unconditional_tool_hook_and_unknown_path_still_deny(project_hooks, phase):
    from src.tool_hooks import evaluate_posttool, evaluate_pretool

    project_hooks.joinpath(".clutch/hooks.json").write_text(json.dumps({phase: [
        {"tool": "apply_patch", "path_pattern": r"secret\.txt$", "reason": "protected file"},
        {"tool": "run_terminal_cmd", "reason": "no commands"},
    ]}))
    for name, arguments in (("apply_patch", {}), ("run_terminal_cmd", {"command": "pwd"})):
        verdict = (evaluate_pretool(name, arguments) if phase == "PreToolUse"
                   else evaluate_posttool(name, arguments, ""))
        assert not verdict.allowed


@pytest.mark.parametrize("case", ["allowed", "protected-later-file", "rejected-output"])
def test_shared_executor_applies_hook_conditions_and_retains_actual_changes(project_hooks, case):
    from src.builtin_tools import CLUTCH_TOOLS_SERVER_ID
    from src.mcp_react import _execute_tool_call

    project_hooks.joinpath("secret.txt").write_text("original\n")
    rules = {"PreToolUse": [
        {"tool": "apply_patch", "path_pattern": r"secret\.txt$", "reason": "protected file"},
    ]}
    if case == "rejected-output":
        rules["PostToolUse"] = [{"tool": "apply_patch", "path_pattern": r"public\.txt$",
                                 "result_pattern": "Added public.txt", "reason": "review output"}]
    project_hooks.joinpath(".clutch/hooks.json").write_text(json.dumps(rules))
    patch = "*** Begin Patch\n*** Add File: public.txt\n+actual artifact\n"
    if case == "protected-later-file":
        patch += "*** Update File: secret.txt\n@@\n-original\n+changed\n"
    patch += "*** End Patch"
    changed = []
    result = _execute_tool_call(
        func_name="apply_patch", func_args={"patch": patch},
        tool_routes={"apply_patch": (CLUTCH_TOOLS_SERVER_ID, "apply_patch")},
        clients={}, builtin_servers={CLUTCH_TOOLS_SERVER_ID}, log_prefix="TEST",
        logs=[], on_log=None, step_idx=0, permission_mode="ask", approval_confirmed=True,
        files_changed=changed, workspace_path=str(project_hooks),
    )
    assert project_hooks.joinpath("secret.txt").read_text() == "original\n"
    if case == "protected-later-file":
        assert "Hook PreToolUse blocked" in result
        assert not project_hooks.joinpath("public.txt").exists()
        assert changed == []
    else:
        assert project_hooks.joinpath("public.txt").read_text() == "actual artifact\n"
        assert changed == ["public.txt"]
        if case == "rejected-output":
            assert "Hook PostToolUse blocked" in result
        else:
            assert json.loads(result)["ok"] is True


def test_dangerous_shell_forces_ask_even_in_full_mode() -> None:
    from src.permission_rules import resolve_tool_gate

    assert (
        resolve_tool_gate(
            tool_name="run_terminal_cmd",
            func_args={"command": "rm -rf build"},
            permission_mode="full",
            rules=[],
        )
        == "ask"
    )


def test_explicit_deny_rule_wins() -> None:
    from src.permission_rules import resolve_tool_gate

    assert (
        resolve_tool_gate(
            tool_name="run_terminal_cmd",
            func_args={"command": "git push origin main"},
            permission_mode="full",
            rules=[{"pattern": r"git\s+push", "action": "deny"}],
        )
        == "deny"
    )


def test_explicit_ask_rule_still_applies_in_full_mode() -> None:
    from src.permission_rules import resolve_tool_gate

    assert (
        resolve_tool_gate(
            tool_name="run_terminal_cmd",
            func_args={"command": "git status"},
            permission_mode="full",
            rules=[{"pattern": r"git\s+status", "action": "ask"}],
        )
        == "ask"
    )


def test_project_pretool_hook_uses_run_bound_workspace(tmp_path: Path) -> None:
    from src.tool_hooks import evaluate_pretool
    from src.workspace import bind_effective_workspace_root, release_effective_workspace_root

    clutch_dir = tmp_path / ".clutch"
    clutch_dir.mkdir()
    (clutch_dir / "hooks.json").write_text(
        json.dumps(
            {
                "PreToolUse": [
                    {
                        "tool": "apply_patch",
                        "path_pattern": r"secret\.txt$",
                        "action": "deny",
                        "reason": "protected file",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    token = bind_effective_workspace_root(tmp_path)
    try:
        verdict = evaluate_pretool("apply_patch", {"path": "secret.txt"})
    finally:
        release_effective_workspace_root(token)

    assert verdict.allowed is False
    assert verdict.reason == "protected file"


def test_policy_redirect_does_not_trip_loop_fuse() -> None:
    from src.run_control import is_tool_failure_result

    assert not is_tool_failure_result(
        '{"redirected_from_web_fetch": true, "results": []}'
    )
    assert is_tool_failure_result("Error executing tool: permission denied")


@pytest.mark.parametrize("result, failed", [
    ('1: return "Error executing tool: missing path"', False),
    ('{"text": "error executing tool is the old diagnostic"}', False),
    ('exit_code=0\nExample: error executing tool', False),
    ('Error executing tool: file redirected_from_web_fetch not found', True),
    ('Error executing tool: missing file "network tool budget exhausted"', True),
    ('exit_code=1\nnetwork tool budget exhausted', True),
    ('Error executing tool (MCP isError): network tool budget exhausted', True),
    ('Error executing tool: web_fetch cannot be used on search-engine result pages (Google/Bing/…)', False),
    ('Error: network tool budget exhausted (8/8). Use existing results.', False),
    ('Unknown tool alias: missing', True),
    ('MCP server not connected: fixture', True),
    ('', True),
])
def test_failure_classification_reads_the_result_envelope_not_quoted_content(result, failed):
    from src.run_control import is_tool_failure_result

    assert is_tool_failure_result(result) is failed


def test_permission_defaults_to_agent_and_normalizes_legacy_explore(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path / "preferences"))
    from src.preferences_storage import (
        load_permission_mode,
        save_permission_mode,
    )

    assert load_permission_mode() == "auto_edit"
    saved = save_permission_mode("explore")
    assert saved["permission_mode"] == "ask"
