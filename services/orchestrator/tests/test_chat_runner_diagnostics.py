"""Diagnostics and run-stats projection at the sole-owner Runner boundary."""

from __future__ import annotations

import asyncio


def test_runner_lifecycle_recovers_only_existing_output_from_office_lock(
    tmp_path,
) -> None:
    from src.chat_runner import RunnerLifecycleEvents

    workspace = tmp_path / "project"
    output_dir = workspace / "outputs"
    output_dir.mkdir(parents=True)
    (output_dir / "关于final-report.docx").write_bytes(b"document")
    patches: list[dict] = []

    async def apply(patch: dict) -> None:
        patches.append(patch)

    events = RunnerLifecycleEvents(apply, workspace_path=str(workspace))
    asyncio.run(events.files_changed(["outputs/.~final-report.docx"]))

    assert events.changed_paths == ("outputs/关于final-report.docx",)
    assert patches == [
        {"__files_changed__": ["outputs/关于final-report.docx"]}
    ]


def test_runner_lifecycle_projects_diagnostics_and_stats() -> None:
    from src.chat_runner import RunnerLifecycleEvents

    patches: list[dict] = []

    async def apply(patch: dict) -> None:
        patches.append(patch)

    events = RunnerLifecycleEvents(apply)
    issue = {
        "tool": "py_compile",
        "path": "bad.py",
        "line": "1",
        "message": "syntax error",
    }
    asyncio.run(events.diagnostics({"count": 1, "issues": [issue]}))
    asyncio.run(
        events.run_stats(
            {
                "tool_steps": 3,
                "max_steps": 24,
                "fuse_triggered": True,
                "consecutive_failures": 3,
            }
        )
    )

    assert patches[0] == {"chat_diagnostics": [issue], "__diagnostics_scope__": "code"}
    assert patches[1]["run_stats"]["fuse_triggered"] is True


def test_mcp_diagnostics_and_code_checks_have_independent_lifetimes():
    from src.chat_runner import ChatRunner, RunnerLifecycleEvents

    state = {}

    async def apply(patch):
        nonlocal state
        state, visible = ChatRunner._merge_event_patch(state, patch)
        assert "__diagnostics_scope__" not in visible

    events = RunnerLifecycleEvents(apply)
    connection = {"source": "mcp", "tool": "remote", "path": "", "line": "", "message": "offline"}
    code = {"tool": "python", "path": "bad.py", "line": "1", "message": "syntax"}
    asyncio.run(events.diagnostics({"scope": "mcp", "issues": [connection]}))
    asyncio.run(events.diagnostics({"issues": [code]}))
    assert state["chat_diagnostics"] == [connection, code]
    asyncio.run(events.diagnostics({"issues": []}))
    assert state["chat_diagnostics"] == [connection]
    asyncio.run(events.diagnostics({"scope": "mcp", "issues": []}))
    assert state["chat_diagnostics"] == []


def test_next_turn_system_suffix_consumes_pending_diagnostics() -> None:
    from src.code_diagnostics import peek_pending_diagnostics, store_pending_diagnostics
    from src.main import _plain_chat_system_suffix

    run_id = "run-next-diagnostics"
    issue = {
        "tool": "py_compile",
        "path": "broken.py",
        "line": "4",
        "message": "syntax error",
    }
    store_pending_diagnostics(run_id, [issue])

    suffix = asyncio.run(
        _plain_chat_system_suffix(
            run_id=run_id,
            agent=None,
            scenario=None,
            continue_from=None,
            handoff_summary=None,
            goal_objective="完成固定 G2 契约",
        )
    )

    assert "broken.py:4" in suffix
    assert "完成固定 G2 契约" in suffix
    assert "goal_write" in suffix
    assert peek_pending_diagnostics(run_id) == []
