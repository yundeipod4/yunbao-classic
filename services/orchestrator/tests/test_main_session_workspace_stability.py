"""Main session persistence stability across active workspace switch."""

from __future__ import annotations

from pathlib import Path

import pytest


def test_touch_session_preserves_persisted_run_workspace_when_active_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src import run_history, workspace
    from src.main import _touch_session

    first = tmp_path / "first"
    second = tmp_path / "second"
    first.mkdir()
    second.mkdir()

    first_ws = workspace.add_workspace(str(first))
    second_ws = workspace.add_workspace(str(second))

    run_history.upsert_session(
        {
            "run_id": "run-task",
            "title": "后台任务",
            "workspace_id": first_ws["id"],
            "workspace_name": first_ws["name"],
            "conversation_scope": "task",
        }
    )

    active = {"id": second_ws["id"], "name": second_ws["name"]}
    monkeypatch.setattr("src.workspace.get_workspace", lambda: active)

    _touch_session("run-task", status="running")

    record = next(
        (row for row in run_history.list_runs() if row.get("run_id") == "run-task"), None
    )
    assert record is not None
    assert record["workspace_id"] == first_ws["id"]
    assert record["workspace_name"] == first_ws["name"]

    # Active workspace should be used for records that have never been fixed.
    run_history.upsert_session(
        {
            "run_id": "run-new",
            "title": "新建任务",
            "conversation_scope": "task",
        }
    )
    _touch_session("run-new", status="running")
    fresh = next(
        (row for row in run_history.list_runs() if row.get("run_id") == "run-new"), None
    )
    assert fresh is not None
    assert fresh["workspace_id"] == second_ws["id"]
