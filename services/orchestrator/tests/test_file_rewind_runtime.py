"""Clutch v1.3.0 D23 file rewind integration."""

from __future__ import annotations

from pathlib import Path


def _bind_workspace(workspace: Path):
    from src.workspace import bind_effective_workspace_root

    return bind_effective_workspace_root(workspace)


def test_search_replace_snapshots_and_rewinds(tmp_path: Path) -> None:
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool
    from src.file_rewind import rewind_last_writes, snapshot_count
    from src.workspace import release_effective_workspace_root

    workspace = tmp_path / "workspace"
    workspace.mkdir()
    target = workspace / "note.txt"
    target.write_text("old value\n", encoding="utf-8")
    run_id = "run-search-replace"
    context_token = bind_bg_job_context(
        {"run_id": run_id, "workspace_path": str(workspace)}
    )
    workspace_token = _bind_workspace(workspace)
    try:
        result = execute_builtin_tool(
            "search_replace",
            {"path": "note.txt", "old_string": "old", "new_string": "new"},
            workspace_path=str(workspace),
        )
        assert "Error executing tool" not in result
        assert snapshot_count(run_id) == 1
        assert rewind_last_writes(run_id, 1) == [
            {"path": "note.txt", "restored": True}
        ]
    finally:
        release_effective_workspace_root(workspace_token)
        release_bg_job_context(context_token)

    assert target.read_text(encoding="utf-8") == "old value\n"


def test_apply_patch_snapshots_new_file_and_rewind_removes_it(tmp_path: Path) -> None:
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool
    from src.file_rewind import rewind_last_writes, snapshot_count
    from src.workspace import release_effective_workspace_root

    workspace = tmp_path / "workspace"
    workspace.mkdir()
    run_id = "run-apply-patch"
    context_token = bind_bg_job_context(
        {"run_id": run_id, "workspace_path": str(workspace)}
    )
    workspace_token = _bind_workspace(workspace)
    try:
        result = execute_builtin_tool(
            "apply_patch",
            {
                "patch": (
                    "*** Begin Patch\n"
                    "*** Add File: generated.txt\n"
                    "+generated\n"
                    "*** End Patch"
                )
            },
            workspace_path=str(workspace),
        )
        assert "Error executing tool" not in result
        assert (workspace / "generated.txt").is_file()
        assert snapshot_count(run_id) == 1
        rewind_last_writes(run_id, 1)
    finally:
        release_effective_workspace_root(workspace_token)
        release_bg_job_context(context_token)

    assert not (workspace / "generated.txt").exists()
