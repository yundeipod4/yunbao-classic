"""Clutch v1.3.0 D24 diagnostics runtime integration."""

from __future__ import annotations

import json
from pathlib import Path


def test_py_compile_diagnostic_is_structured(tmp_path: Path) -> None:
    from src.code_diagnostics import format_diagnostics_for_prompt, run_code_diagnostics

    (tmp_path / "broken.py").write_text("def broken(\n", encoding="utf-8")

    issues = run_code_diagnostics(tmp_path, ["broken.py"])

    assert any(item.get("tool") == "py_compile" for item in issues)
    assert "broken.py" in format_diagnostics_for_prompt(issues)


def test_builtin_diagnostics_stores_run_owned_result(tmp_path: Path) -> None:
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool
    from src.code_diagnostics import peek_pending_diagnostics
    from src.workspace import bind_effective_workspace_root, release_effective_workspace_root

    workspace = tmp_path / "workspace"
    workspace.mkdir()
    (workspace / "broken.py").write_text("syntax (\n", encoding="utf-8")
    run_id = "run-diagnostics"
    context_token = bind_bg_job_context(
        {"run_id": run_id, "workspace_path": str(workspace)}
    )
    workspace_token = bind_effective_workspace_root(workspace)
    try:
        payload = json.loads(
            execute_builtin_tool(
                "diagnostics",
                {"paths": ["broken.py"]},
                workspace_path=str(workspace),
            )
        )
    finally:
        release_effective_workspace_root(workspace_token)
        release_bg_job_context(context_token)

    assert payload["count"] >= 1
    assert peek_pending_diagnostics(run_id) == payload["issues"]
