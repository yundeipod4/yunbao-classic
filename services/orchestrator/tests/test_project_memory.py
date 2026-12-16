"""Workspace-scoped project-memory projection tests."""

from __future__ import annotations


def test_project_memory_projection_excludes_other_workspaces_and_current_run(monkeypatch) -> None:
    from src.project_memory import build_project_memory_projection

    monkeypatch.setattr(
        "src.memory_db.recent_conversations_for_workspace",
        lambda workspace_id, limit=8: [
            {
                "run_id": "run_current",
                "workspace_id": "ws_current",
                "title": "Current conversation",
                "preview": "Do not repeat live conversation",
                "updated_at": 30,
            },
            {
                "run_id": "run_same",
                "workspace_id": "ws_current",
                "title": "Runtime migration",
                "preview": "State contract completed; compaction remains",
                "updated_at": 20,
            },
            {
                "run_id": "run_other",
                "workspace_id": "ws_other",
                "title": "Foreign project",
                "preview": "Must not leak",
                "updated_at": 10,
            },
        ],
    )
    monkeypatch.setattr(
        "src.run_history.list_runs",
        lambda workspace_id=None: [
            {
                "run_id": "run_same",
                "workspace_id": "ws_current",
                "handoff_summary": "已完成状态契约；下一步迁移 compaction。",
            }
        ],
    )

    projection = build_project_memory_projection(
        "ws_current",
        current_run_id="run_current",
    )

    assert projection.workspace_id == "ws_current"
    assert projection.sources == ("handoff:run_same",)
    assert "已完成状态契约" in projection.content
    assert "Do not repeat live conversation" not in projection.content
    assert "Must not leak" not in projection.content


def test_project_memory_projection_is_empty_without_matching_workspace(monkeypatch) -> None:
    from src.project_memory import build_project_memory_projection

    monkeypatch.setattr(
        "src.memory_db.recent_conversations_for_workspace",
        lambda workspace_id, limit=8: [
            {
                "run_id": "run_other",
                "workspace_id": "ws_other",
                "title": "Foreign project",
                "preview": "Must not leak",
                "updated_at": 10,
            }
        ],
    )
    monkeypatch.setattr("src.run_history.list_runs", lambda workspace_id=None: [])

    projection = build_project_memory_projection("ws_current")

    assert projection.content == ""
    assert projection.sources == ()
