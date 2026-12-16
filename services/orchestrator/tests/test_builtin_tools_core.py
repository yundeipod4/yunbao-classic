from __future__ import annotations

import json

import pytest


@pytest.mark.parametrize("name,payload", [
    ("deck.pptx", b"PK\x03\x04\x14\x00SYNTHETIC_BINARY"),
    ("document.docx", b"PK\x03\x04\x14\x00SYNTHETIC_BINARY"),
    ("sheet.xlsx", b"PK\x03\x04\x14\x00SYNTHETIC_BINARY"),
    ("data.txt", b"readable prefix\n\x00SYNTHETIC_BINARY"),
    ("legacy.txt", b"readable prefix\n\xffSYNTHETIC_BINARY"),
])
def test_read_file_does_not_report_binary_or_lossy_text_as_success(tmp_path, name, payload):
    from src.builtin_tools import execute_builtin_tool
    from src.run_control import is_tool_failure_result

    target = tmp_path / name
    target.write_bytes(payload)
    result = execute_builtin_tool("read_file", {"path": name, "limit": 1},
                                  workspace_path=str(tmp_path))
    assert is_tool_failure_result(result)
    assert name in result and "UTF-8" in result
    assert "SYNTHETIC_BINARY" not in result
    assert target.read_bytes() == payload


def test_read_file_preserves_valid_unicode_line_range_and_empty_text(tmp_path):
    from src.builtin_tools import execute_builtin_tool

    (tmp_path / "text.data").write_text("一行\n合法替换字符：\ufffd，云🌥\n末行\n", encoding="utf-8")
    result = execute_builtin_tool("read_file", {"path": "text.data", "offset": 2, "limit": 1},
                                  workspace_path=str(tmp_path))
    assert result == "2|合法替换字符：\ufffd，云🌥"
    (tmp_path / "empty").write_bytes(b"")
    assert execute_builtin_tool("read_file", {"path": "empty"},
                                workspace_path=str(tmp_path)) == "(empty file)"


@pytest.mark.parametrize("payload", [b"old\x00binary", b"old\xffencoded"])
def test_search_replace_rejects_lossy_or_binary_input_without_mutation(tmp_path, payload):
    from src.builtin_tools import execute_builtin_tool
    from src.run_control import is_tool_failure_result

    target = tmp_path / "note.data"
    target.write_bytes(payload)
    result = execute_builtin_tool("search_replace", {
        "path": "note.data", "old_string": "old", "new_string": "new",
    }, workspace_path=str(tmp_path))
    assert is_tool_failure_result(result)
    assert "UTF-8" in result
    assert target.read_bytes() == payload


def test_foreground_timeout_reports_deadline_and_keeps_partial_output(tmp_path):
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool

    token = bind_bg_job_context({"run_id": "timeout-receipt-test"})
    try:
        result = execute_builtin_tool("run_terminal_cmd", {
            "command": "printf 'partial evidence\\n'; exec sleep 30", "timeout_sec": 1,
        }, workspace_path=str(tmp_path))
    finally:
        release_bg_job_context(token)
    assert "timed out after 1s" in result
    assert "partial evidence" in result
    assert "exit_code=-9" not in result


def test_background_launch_failure_is_not_an_ok_receipt(tmp_path, monkeypatch):
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool
    from src.run_control import is_tool_failure_result

    monkeypatch.setattr("src.bg_jobs.start_job", lambda _run_id, _command, _cwd, *, tool_source=None: {
        "id": "failed-launch", "status": "failed", "output": "[job error] shell unavailable",
    })
    token = bind_bg_job_context({"run_id": "failed-launch-test"})
    try:
        result = execute_builtin_tool("run_terminal_cmd", {
            "command": "fixture", "background": True,
        }, workspace_path=str(tmp_path))
    finally:
        release_bg_job_context(token)
    assert is_tool_failure_result(result)
    assert "shell unavailable" in result


def test_unbound_shell_timeout_preserves_partial_output(tmp_path):
    import shlex
    import subprocess
    import sys

    from src.builtin_tools import execute_builtin_tool

    child = "import time; time.sleep(30)"
    parent = (
        "import subprocess,sys,time; "
        f"p=subprocess.Popen([sys.executable,'-c',{child!r}]); "
        "print('unbound evidence',p.pid,flush=True); time.sleep(30)"
    )
    result = execute_builtin_tool("run_terminal_cmd", {
        "command": f"exec {shlex.quote(sys.executable)} -u -c {shlex.quote(parent)}",
        "timeout_sec": 1,
    }, workspace_path=str(tmp_path))
    assert "timed out after 1s" in result
    assert "unbound evidence" in result
    child_pid = int(result.split("unbound evidence ", 1)[1].strip())
    state = subprocess.run(
        ["/bin/ps", "-p", str(child_pid), "-o", "stat="],
        text=True, capture_output=True, check=False,
    ).stdout.strip()
    assert not state or state.startswith("Z")


@pytest.mark.parametrize("name", ["run_command", "run_terminal_cmd"])
def test_concurrent_builtin_calls_wait_on_their_own_process(tmp_path, monkeypatch, name):
    import os
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from src import foreground_shell as fg
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool
    from src.subprocess_isolation import stop_owned_process

    run_id = f"concurrent-builtin-{name}"
    started = threading.Barrier(2)
    commands = []
    original_start = fg.start_foreground

    def start(*args):
        command = original_start(*args)
        commands.append(command)
        started.wait(timeout=3)
        return command

    def execute(marker):
        token = bind_bg_job_context({"run_id": run_id})
        try:
            return execute_builtin_tool(
                name, {"command": f"printf {marker}"}, workspace_path=str(tmp_path),
            )
        finally:
            release_bg_job_context(token)

    monkeypatch.setattr(fg, "start_foreground", start)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(execute, "first-call-evidence")
            second = pool.submit(execute, "second-call-evidence")
            first_result, second_result = first.result(timeout=5), second.result(timeout=5)
        assert "first-call-evidence" in first_result
        assert "second-call-evidence" not in first_result
        assert "second-call-evidence" in second_result
        assert "first-call-evidence" not in second_result
        assert fg.get_foreground(run_id) is None
    finally:
        for command in commands:
            stop_owned_process(command.proc, command.proc.pid if os.name != "nt" else None)
            command._reader.join(3)
        fg.clear_foreground(run_id)


def test_builtin_transfer_receipt_is_not_the_last_background_job(tmp_path, monkeypatch):
    import os

    from src import bg_jobs, foreground_shell as fg
    from src.builtin_tools import execute_builtin_tool
    from src.subprocess_isolation import stop_owned_process

    run_id = "builtin-exact-transfer-receipt"
    commands, transferred = [], []
    original_start, original_wait = fg.start_foreground, fg.wait_foreground

    def start(*args):
        foreground = original_start(*args)
        commands.append(foreground)
        return foreground

    def wait(*args, **kwargs):
        transferred.append(fg.transfer_to_background(run_id))
        # Another real background command arrives before the original waiter
        # returns. List position cannot be used as the transfer identity.
        bg_jobs.start_job(run_id, "printf unrelated", str(tmp_path))
        return original_wait(*args, **kwargs)

    monkeypatch.setattr(fg, "start_foreground", start)
    monkeypatch.setattr(fg, "wait_foreground", wait)
    token = bg_jobs.bind_bg_job_context({"run_id": run_id})
    try:
        result = json.loads(execute_builtin_tool(
            "run_command", {"command": "sleep 30"}, workspace_path=str(tmp_path),
        ))
        assert result["transferred_to_background"] is True
        assert result["job_id"] == transferred[0]["id"]
        assert result["job_id"] != bg_jobs.list_jobs(run_id)[-1]["id"]
    finally:
        bg_jobs.release_bg_job_context(token)
        for job in bg_jobs.list_jobs(run_id):
            bg_jobs.kill_job(run_id, job["id"])
        for command in commands:
            stop_owned_process(command.proc, command.proc.pid if os.name != "nt" else None)
            command._reader.join(3)
        fg.clear_foreground(run_id)


@pytest.mark.parametrize("name", ["run_command", "run_terminal_cmd"])
def test_shell_alias_uses_registered_foreground_owner(tmp_path, monkeypatch, name):
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool
    from src.run_control import is_tool_failure_result

    starts = []
    monkeypatch.setattr("src.foreground_shell.start_foreground",
                        lambda *args: starts.append(args))
    monkeypatch.setattr("src.foreground_shell.wait_foreground",
                        lambda *a, **kw: ("test failed", None, 7))
    monkeypatch.setattr("subprocess.run", lambda *a, **kw: pytest.fail("bypassed foreground owner"))
    token = bind_bg_job_context({"run_id": "original-run"})
    try:
        result = execute_builtin_tool(name, {"command": "fixture"}, workspace_path=str(tmp_path))
    finally:
        release_bg_job_context(token)
    assert starts == [("original-run", "fixture", str(tmp_path))]
    assert is_tool_failure_result(result)
    assert "exit_code=7" in result


def test_legacy_shell_obeys_strict_sandbox(tmp_path, monkeypatch):
    from src.builtin_tools import execute_builtin_tool
    from src.preferences_storage import save_strict_sandbox

    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path / "prefs"))
    save_strict_sandbox(True)
    monkeypatch.setattr("subprocess.run", lambda *a, **kw: pytest.fail("escaped sandbox"))
    result = execute_builtin_tool("run_command", {"command": "cat /etc/passwd"},
                                  workspace_path=str(tmp_path))
    assert result.startswith("Error executing tool:")


@pytest.mark.parametrize("name", ["run_command", "run_terminal_cmd"])
def test_foreground_timeout_retains_output_evidence(tmp_path, monkeypatch, name):
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool
    from src.run_control import is_tool_failure_result

    monkeypatch.setattr("src.foreground_shell.start_foreground", lambda *args: None)
    monkeypatch.setattr("src.foreground_shell.wait_foreground",
                        lambda *a, **kw: ("remote request accepted; result unknown\n", None, None))
    monkeypatch.setattr("src.builtin_tools._CMD_TIMEOUT_SEC", 1)
    token = bind_bg_job_context({"run_id": "timeout-tool-evidence"})
    try:
        result = execute_builtin_tool(name, {"command": "fixture", "timeout_sec": 1},
                                      workspace_path=str(tmp_path))
    finally:
        release_bg_job_context(token)
    assert is_tool_failure_result(result)
    assert "timed out after 1s" in result
    assert "remote request accepted; result unknown" in result


@pytest.mark.parametrize("name", ["run_command", "run_terminal_cmd"])
def test_builtin_timeout_runs_the_original_process_and_returns_evidence(tmp_path, monkeypatch, name):
    import os
    import shlex
    import sys

    from src import foreground_shell as fg
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool
    from src.subprocess_isolation import stop_owned_process

    run_id = f"real-timeout-{name}"
    owned = []
    original_start = fg.start_foreground

    def record_start(*args):
        command = original_start(*args)
        owned.append(command)
        return command

    monkeypatch.setattr(fg, "start_foreground", record_start)
    monkeypatch.setattr("src.builtin_tools._CMD_TIMEOUT_SEC", 1)
    code = "import time; print('request started; outcome unknown', flush=True); time.sleep(30)"
    token = bind_bg_job_context({"run_id": run_id})
    try:
        result = execute_builtin_tool(
            name, {"command": f"{shlex.quote(sys.executable)} -u -c {shlex.quote(code)}"},
            workspace_path=str(tmp_path),
        )
        assert result.startswith("Error executing tool: command timed out after 1s")
        assert "request started; outcome unknown" in result
        assert len(owned) == 1
        assert owned[0].proc.poll() is not None
        assert owned[0]._reader_done.is_set()
        assert fg.get_foreground(run_id) is None
    finally:
        release_bg_job_context(token)
        for command in owned:
            stop_owned_process(command.proc, command.proc.pid if os.name != "nt" else None)
            command._reader.join(timeout=3)
        fg.clear_foreground(run_id)


def test_file_tools_share_bound_workspace_and_ignore_rules(tmp_path) -> None:
    from src.builtin_tools import (
        execute_builtin_tool,
        list_builtin_tools,
        resolve_clutch_tools_server,
    )
    from src.workspace import (
        bind_effective_workspace_root,
        release_effective_workspace_root,
    )

    (tmp_path / ".gitignore").write_text("secret/\n*.env\n", encoding="utf-8")
    (tmp_path / "README.md").write_text("hello world\n", encoding="utf-8")
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "app.py").write_text("print('hello')\n", encoding="utf-8")
    (tmp_path / "secret").mkdir()
    (tmp_path / "secret" / "token.env").write_text("TOKEN=x\n", encoding="utf-8")

    names = {tool["name"] for tool in list_builtin_tools()}
    assert {"read_file", "list_dir", "grep", "search_replace"} <= names
    assert (
        resolve_clutch_tools_server({"workspace_path": str(tmp_path)})["name"]
        == "云宝内置工具"
    )

    token = bind_effective_workspace_root(tmp_path)
    try:
        assert "README.md" in execute_builtin_tool("list_dir", {"path": "."})
        assert "secret/" not in execute_builtin_tool("list_dir", {"path": "."})
        assert "hello world" in execute_builtin_tool("read_file", {"path": "README.md"})
        assert "app.py" in execute_builtin_tool(
            "grep", {"pattern": "print", "path": "src"}
        )
        ignored = execute_builtin_tool("read_file", {"path": "secret/token.env"})
        assert ignored.startswith("Error executing tool:")
        replaced = json.loads(
            execute_builtin_tool(
                "search_replace",
                {
                    "path": "README.md",
                    "old_string": "hello world",
                    "new_string": "hello yunbao",
                },
            )
        )
        assert replaced["changed_paths"] == ["README.md"]
        assert (tmp_path / "README.md").read_text() == "hello yunbao\n"
    finally:
        release_effective_workspace_root(token)


def test_grep_never_reads_symlink_targets_outside_the_run_workspace(tmp_path) -> None:
    from src.builtin_tools import execute_builtin_tool

    root = tmp_path / "workspace"
    root.mkdir()
    outside = tmp_path / "outside.txt"
    outside.write_text("PRIVATE_SYNTHETIC_MARKER", encoding="utf-8")
    (root / "link.txt").symlink_to(outside)
    (root / "safe.txt").write_text("PUBLIC_SYNTHETIC_MARKER", encoding="utf-8")

    result = execute_builtin_tool(
        "grep", {"pattern": "SYNTHETIC_MARKER"}, workspace_path=str(root)
    )

    assert result == "safe.txt:1:PUBLIC_SYNTHETIC_MARKER"
    direct = execute_builtin_tool(
        "grep", {"pattern": "SYNTHETIC_MARKER", "path": "link.txt"},
        workspace_path=str(root),
    )
    assert direct.startswith("Error executing tool:")


@pytest.mark.parametrize("tool", ["read_file", "grep"])
def test_file_readers_respect_ignore_rules_after_resolving_symlinks(tmp_path, tool) -> None:
    from src.builtin_tools import execute_builtin_tool

    (tmp_path / ".clutchignore").write_text("private.txt\n", encoding="utf-8")
    (tmp_path / "private.txt").write_text("IGNORED_SYNTHETIC_MARKER", encoding="utf-8")
    (tmp_path / "alias.txt").symlink_to(tmp_path / "private.txt")

    result = execute_builtin_tool(
        tool, {"path": "alias.txt", "pattern": "SYNTHETIC_MARKER"},
        workspace_path=str(tmp_path),
    )

    assert "IGNORED_SYNTHETIC_MARKER" not in result


def test_grep_respects_ignore_rules_for_symlinks_encountered_in_traversal(tmp_path) -> None:
    from src.builtin_tools import execute_builtin_tool

    (tmp_path / ".clutchignore").write_text("private.txt\n", encoding="utf-8")
    (tmp_path / "private.txt").write_text("IGNORED_SYNTHETIC_MARKER", encoding="utf-8")
    (tmp_path / "alias.txt").symlink_to(tmp_path / "private.txt")

    result = execute_builtin_tool(
        "grep", {"pattern": "SYNTHETIC_MARKER"}, workspace_path=str(tmp_path)
    )

    assert result == "(no matches)"


def test_strict_sandbox_rejects_shell_workspace_escape(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.builtin_tools import execute_builtin_tool
    from src.preferences_storage import save_strict_sandbox
    from src.workspace import (
        bind_effective_workspace_root,
        release_effective_workspace_root,
    )

    preferences = tmp_path / "preferences"
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(preferences))
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    token = bind_effective_workspace_root(workspace)
    try:
        save_strict_sandbox(True)
        parent_escape = execute_builtin_tool(
            "run_terminal_cmd", {"command": "cd ../outside && pwd"}
        )
        absolute_escape = execute_builtin_tool(
            "run_terminal_cmd", {"command": "cat /etc/passwd"}
        )
    finally:
        release_effective_workspace_root(token)

    assert parent_escape.startswith("Error executing tool:")
    assert "sandbox" in parent_escape.lower() or "沙箱" in parent_escape
    assert absolute_escape.startswith("Error executing tool:")
    assert "sandbox" in absolute_escape.lower() or "沙箱" in absolute_escape


def test_terminal_command_reports_a_nonzero_exit_as_tool_failure(tmp_path) -> None:
    from src.builtin_tools import execute_builtin_tool

    result = execute_builtin_tool(
        "run_terminal_cmd",
        {"command": "printf partial > changed.txt; false"},
        workspace_path=str(tmp_path),
    )

    assert result.startswith("Error executing tool:")
    assert "exit_code=1" in result
    assert tmp_path.joinpath("changed.txt").read_text(encoding="utf-8") == "partial"


def test_network_and_memory_preferences_are_backward_compatible(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.preferences_storage import (
        load_allow_network,
        load_cross_session_memory_enabled,
        load_preferences,
        load_strict_sandbox,
        save_allow_network,
        save_cross_session_memory_enabled,
    )

    preferences = tmp_path / "preferences"
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(preferences))

    initial = load_preferences()
    assert initial["strict_sandbox"] == "false"
    assert initial["allow_network"] == "true"
    assert initial["cross_session_memory_enabled"] == "false"
    assert load_strict_sandbox() is False
    assert load_allow_network() is True
    assert load_cross_session_memory_enabled() is False

    save_allow_network(False)
    save_cross_session_memory_enabled(True)
    assert load_allow_network() is False
    assert load_cross_session_memory_enabled() is True
