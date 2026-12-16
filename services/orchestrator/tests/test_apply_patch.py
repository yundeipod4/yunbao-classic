"""Tests for Codex-compatible apply_patch."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from src.apply_patch import (
    ApplyPatchError,
    apply_patch_in_workspace,
    extract_patch_paths,
    parse_patch,
)
from src.builtin_tools import execute_builtin_tool
from src.mcp_risk import extract_mcp_file_path, is_risky_mcp_tool


def test_parse_patch_add_and_delete() -> None:
    patch = (
        "*** Begin Patch\n"
        "*** Add File: path/add.py\n"
        "+abc\n"
        "+def\n"
        "*** Delete File: path/delete.py\n"
        "*** End Patch"
    )
    hunks = parse_patch(patch)
    assert len(hunks) == 2
    assert hunks[0].kind == "add"
    assert hunks[0].path == "path/add.py"
    assert hunks[0].contents == "abc\ndef\n"
    assert hunks[1].kind == "delete"
    assert hunks[1].path == "path/delete.py"


def test_parse_patch_update_with_move() -> None:
    patch = (
        "*** Begin Patch\n"
        "*** Update File: path/update.py\n"
        "*** Move to: path/update2.py\n"
        "@@ def f():\n"
        "-    pass\n"
        "+    return 123\n"
        "*** End Patch"
    )
    hunks = parse_patch(patch)
    assert len(hunks) == 1
    hunk = hunks[0]
    assert hunk.kind == "update"
    assert hunk.path == "path/update.py"
    assert hunk.move_path == "path/update2.py"
    assert hunk.chunks[0].old_lines == ["    pass"]
    assert hunk.chunks[0].new_lines == ["    return 123"]


def test_extract_patch_paths_lists_all_targets() -> None:
    patch = (
        "*** Begin Patch\n"
        "*** Delete File: test.txt\n"
        "*** Add File: other.txt\n"
        "*** End Patch"
    )
    assert extract_patch_paths(patch) == ["test.txt", "other.txt"]
    assert extract_mcp_file_path("apply_patch", {"patch": patch}) == "test.txt"
    assert is_risky_mcp_tool("apply_patch")


def test_apply_patch_add_update_delete(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("CLUTCH_WORKSPACES_FILE", str(tmp_path / "ws.json"))
    from src import workspace as workspace_mod

    workspace_mod._loaded = False
    workspace_mod._workspaces = {}
    workspace_mod._active_id = None
    workspace_mod.add_workspace(str(tmp_path))

    target = tmp_path / "hello.txt"
    target.write_text("old line\n", encoding="utf-8")

    update_patch = (
        "*** Begin Patch\n"
        "*** Update File: hello.txt\n"
        "@@\n"
        "-old line\n"
        "+new line\n"
        "*** End Patch"
    )
    result = apply_patch_in_workspace(update_patch)
    assert result.ok
    assert target.read_text(encoding="utf-8") == "new line\n"
    assert "hello.txt" in result.changed_paths

    delete_patch = "*** Begin Patch\n*** Delete File: hello.txt\n*** End Patch"
    result = apply_patch_in_workspace(delete_patch)
    assert result.ok
    assert not target.exists()
    assert "hello.txt" in result.changed_paths

    add_patch = "*** Begin Patch\n*** Add File: fresh.txt\n+created\n*** End Patch"
    result = apply_patch_in_workspace(add_patch)
    assert (tmp_path / "fresh.txt").read_text(encoding="utf-8") == "created\n"


def test_apply_patch_delete_missing_file_is_ok(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("CLUTCH_WORKSPACES_FILE", str(tmp_path / "ws.json"))
    from src import workspace as workspace_mod

    workspace_mod._loaded = False
    workspace_mod._workspaces = {}
    workspace_mod._active_id = None
    workspace_mod.add_workspace(str(tmp_path))

    patch = "*** Begin Patch\n*** Delete File: missing.txt\n*** End Patch"
    result = apply_patch_in_workspace(patch)
    assert result.ok


def test_builtin_apply_patch_tool(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("CLUTCH_WORKSPACES_FILE", str(tmp_path / "ws.json"))
    from src import workspace as workspace_mod

    workspace_mod._loaded = False
    workspace_mod._workspaces = {}
    workspace_mod._active_id = None
    workspace_mod.add_workspace(str(tmp_path))

    patch = "*** Begin Patch\n*** Add File: via-tool.txt\n+ok\n*** End Patch"
    raw = execute_builtin_tool("apply_patch", {"patch": patch})
    payload = json.loads(raw)
    assert payload["ok"] is True
    assert (tmp_path / "via-tool.txt").exists()


def test_builtin_patch_enforces_deliverable_intent_and_artifact_layout(
    tmp_path: Path,
) -> None:
    from src.artifact_layout import bind_user_turn_text, release_user_turn_text

    image_patch = (
        "*** Begin Patch\n"
        "*** Add File: poster.html\n"
        "+<html>fake image</html>\n"
        "*** End Patch"
    )
    token = bind_user_turn_text("生成一张信息图")
    try:
        blocked = execute_builtin_tool(
            "apply_patch",
            {"patch": image_patch},
            workspace_path=str(tmp_path),
        )
    finally:
        release_user_turn_text(token)
    assert blocked.startswith("Error executing tool:")
    assert not (tmp_path / "poster.html").exists()

    page_patch = (
        "*** Begin Patch\n"
        "*** Add File: page.html\n"
        "+<html>real page</html>\n"
        "*** End Patch"
    )
    token = bind_user_turn_text("做一个可以打开看的网页")
    try:
        relocated = execute_builtin_tool(
            "apply_patch",
            {"patch": page_patch},
            workspace_path=str(tmp_path),
        )
    finally:
        release_user_turn_text(token)
    assert ".clutch/artifacts/page.html" in relocated
    assert (tmp_path / ".clutch" / "artifacts" / "page.html").is_file()
    assert not (tmp_path / "page.html").exists()


def test_parse_patch_delete_file_path_on_next_line() -> None:
    patch = (
        "*** Begin Patch\n"
        "*** Delete File\n"
        ".deleted_test.txt\n"
        "*** End Patch"
    )
    hunks = parse_patch(patch)
    assert len(hunks) == 1
    assert hunks[0].kind == "delete"
    assert hunks[0].path == ".deleted_test.txt"
    assert extract_patch_paths(patch) == [".deleted_test.txt"]


def test_parse_patch_rejects_empty_hunks() -> None:
    patch = "*** Begin Patch\n*** End Patch"
    with pytest.raises(ApplyPatchError, match="no file changes"):
        parse_patch(patch)


    with pytest.raises(ApplyPatchError):
        parse_patch("not a patch")


def test_normalize_auto_appends_missing_end_patch() -> None:
    from src.apply_patch import normalize_patch_text

    truncated = (
        "*** Begin Patch\n"
        "*** Add File: recovered.txt\n"
        "+recovered\n"
    )

    healed = normalize_patch_text(truncated)
    assert healed.rstrip().endswith("*** End Patch")
    hunks = parse_patch(truncated)
    assert len(hunks) == 1
    assert hunks[0].path == "recovered.txt"
    assert hunks[0].contents == "recovered\n"


@pytest.mark.parametrize("first_write", [False, True])
def test_failed_patch_retains_only_completed_changes(tmp_path: Path, first_write: bool) -> None:
    from src.run_control import is_tool_failure_result

    tmp_path.joinpath("existing.txt").write_text("original\n")
    patch = "*** Begin Patch\n"
    if first_write:
        patch += "*** Add File: earlier.txt\n+completed\n"
    patch += (
        "*** Update File: existing.txt\n@@\n-not present\n+replacement\n"
        "*** Add File: later.txt\n+not executed\n*** End Patch"
    )
    raw = execute_builtin_tool("apply_patch", {"patch": patch}, workspace_path=str(tmp_path))
    result = json.loads(raw)
    assert result["ok"] is False
    assert "Failed to find replacement target in existing.txt" in result["summary"]
    assert result["changed_paths"] == (["earlier.txt"] if first_write else [])
    assert is_tool_failure_result(raw, builtin_tool_name="apply_patch")
    assert tmp_path.joinpath("existing.txt").read_text() == "original\n"
    assert not tmp_path.joinpath("later.txt").exists()
    assert tmp_path.joinpath("earlier.txt").exists() is first_write


@pytest.mark.parametrize("source", [None, "read_file", "run_command", "apply_patch"])
def test_partial_write_failure_requires_builtin_executor_identity(source: str | None) -> None:
    from src.run_control import is_tool_failure_result

    receipt = json.dumps({
        "ok": False, "summary": "Error executing tool: missing target",
        "changed_paths": ["earlier.txt"],
    })
    assert is_tool_failure_result(receipt, builtin_tool_name=source) is (source == "apply_patch")


def test_partial_patch_keeps_original_executor_file_evidence(tmp_path: Path) -> None:
    from src.builtin_tools import CLUTCH_TOOLS_SERVER_ID
    from src.mcp_react import _execute_tool_call
    from src.run_control import is_tool_failure_result

    patch = (
        "*** Begin Patch\n*** Add File: earlier.txt\n+completed\n"
        "*** Update File: missing.txt\n@@\n-old\n+new\n*** End Patch"
    )
    changed = []
    result = _execute_tool_call(
        func_name="apply_patch", func_args={"patch": patch},
        tool_routes={"apply_patch": (CLUTCH_TOOLS_SERVER_ID, "apply_patch")},
        clients={}, builtin_servers={CLUTCH_TOOLS_SERVER_ID}, log_prefix="TEST",
        logs=[], on_log=None, step_idx=0, permission_mode="ask", approval_confirmed=True,
        files_changed=changed, workspace_path=str(tmp_path),
    )
    assert tmp_path.joinpath("earlier.txt").read_text() == "completed\n"
    assert is_tool_failure_result(result, builtin_tool_name="apply_patch")
    assert changed == ["earlier.txt"]
    assert json.loads(result)["ok"] is False


def test_move_unlink_failure_keeps_written_destination_evidence(tmp_path: Path, monkeypatch) -> None:
    original = tmp_path / "original.txt"
    original.write_text("original\n")
    unlink = Path.unlink

    def denied_unlink(path, *args, **kwargs):
        if path == original:
            raise PermissionError("original.txt cannot be removed")
        return unlink(path, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", denied_unlink)
    result = apply_patch_in_workspace(
        "*** Begin Patch\n*** Update File: original.txt\n*** Move to: moved.txt\n"
        "@@\n-original\n+changed\n*** End Patch", workspace_path=str(tmp_path),
    )
    assert not result.ok
    assert result.changed_paths == ["moved.txt"]
    assert "cannot be removed" in result.summary
    assert original.read_text() == "original\n"
    assert tmp_path.joinpath("moved.txt").read_text() == "changed\n"


def test_patch_workspace_failure_preserves_earlier_changes(tmp_path: Path) -> None:
    result = apply_patch_in_workspace(
        "*** Begin Patch\n*** Add File: allowed.txt\n+completed\n"
        "*** Add File: ../outside.txt\n+denied\n*** End Patch", workspace_path=str(tmp_path),
    )
    assert not result.ok
    assert result.changed_paths == ["allowed.txt"]
    assert tmp_path.joinpath("allowed.txt").read_text() == "completed\n"
    assert not tmp_path.parent.joinpath("outside.txt").exists()


def test_missing_delete_has_no_changed_file_evidence(tmp_path: Path) -> None:
    result = apply_patch_in_workspace(
        "*** Begin Patch\n*** Delete File: missing.txt\n*** End Patch", workspace_path=str(tmp_path),
    )
    assert result.ok
    assert result.changed_paths == []


def test_partial_patch_retains_artifact_relocation(tmp_path: Path) -> None:
    from src.artifact_layout import bind_user_turn_text, release_user_turn_text
    from src.run_control import is_tool_failure_result

    token = bind_user_turn_text("整理调研报告")
    try:
        raw = execute_builtin_tool("apply_patch", {"patch": (
            "*** Begin Patch\n*** Add File: report.md\n+# Report\n"
            "*** Update File: missing.txt\n@@\n-old\n+new\n*** End Patch"
        )}, workspace_path=str(tmp_path))
    finally:
        release_user_turn_text(token)
    result = json.loads(raw)
    assert not result["ok"]
    assert result["changed_paths"] == [".clutch/artifacts/report.md"]
    assert result["relocated_paths"] == ["report.md → .clutch/artifacts/report.md"]
    assert is_tool_failure_result(raw, builtin_tool_name="apply_patch")
    assert tmp_path.joinpath(".clutch/artifacts/report.md").read_text() == "# Report\n"
    assert not tmp_path.joinpath("report.md").exists()


def test_patch_invalid_syntax_is_rejected_before_any_file_write(tmp_path: Path) -> None:
    raw = execute_builtin_tool("apply_patch", {"patch": (
        "*** Begin Patch\n*** Add File: first.txt\n+not written\n"
        "*** Update File: existing.txt\n*** End Patch"
    )}, workspace_path=str(tmp_path))
    assert raw.startswith("Error executing tool:")
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize(
    "body",
    [
        "*** Add File: report.md\n# 中文报告\n正文",
        "*** Add File: report.md\n+第一行\n没有前缀的第二行",
        "*** Delete File: report.md\nnot a delete directive",
        "*** Add File: valid.md\n+valid\n*** Add File:",
        "*** Add File:\n+not a path",
        "*** Add File: valid.md\n+valid\n*** Unknown File: report.md\n+bad",
        "*** Add File: valid.md\n+valid\n*** End Patch\n*** Add File: report.md\n+bad",
        "*** Update File: report.md\n@@ heading",
        "*** Update File: report.md\n@@\n-old\n+new\n@@ unused context",
        "*** Update File: report.md\n*** Move to: \n-old\n+new",
    ],
)
def test_malformed_patch_is_rejected_before_any_write(tmp_path: Path, body: str) -> None:
    target = tmp_path / "report.md"
    target.write_text("original\n", encoding="utf-8")
    patch = f"*** Begin Patch\n{body}\n*** End Patch"

    with pytest.raises(ApplyPatchError):
        apply_patch_in_workspace(patch, workspace_path=str(tmp_path))

    assert target.read_text(encoding="utf-8") == "original\n"
    assert sorted(path.name for path in tmp_path.iterdir()) == ["report.md"]


def test_update_context_that_looks_like_directives_is_not_executed(tmp_path: Path) -> None:
    target = tmp_path / "guide.md"
    original = "*** Delete File: victim.txt\n*** Move to: elsewhere.txt\nold\n"
    target.write_text(original, encoding="utf-8")
    victim = tmp_path / "victim.txt"
    victim.write_text("keep\n", encoding="utf-8")
    patch = (
        "*** Begin Patch\n*** Update File: guide.md\n@@\n"
        " *** Delete File: victim.txt\n *** Move to: elsewhere.txt\n"
        "-old\n+new\n*** End Patch"
    )

    assert extract_patch_paths(patch) == ["guide.md"]
    result = apply_patch_in_workspace(patch, workspace_path=str(tmp_path))
    assert result.changed_paths == ["guide.md"]
    assert target.read_text(encoding="utf-8") == original.replace("old", "new")
    assert victim.read_text(encoding="utf-8") == "keep\n"
    assert not (tmp_path / "elsewhere.txt").exists()


def test_valid_empty_files_blank_lines_and_next_line_paths(tmp_path: Path) -> None:
    patch = (
        "*** Begin Patch\n*** Add File: empty.txt\n\n"
        "*** Add File: blank.txt\n+\n\n"
        "*** Add File\nreport.md\n+中文正文\n*** End Patch"
    )
    result = apply_patch_in_workspace(patch, workspace_path=str(tmp_path))
    assert result.ok
    assert (tmp_path / "empty.txt").read_bytes() == b""
    assert (tmp_path / "blank.txt").read_bytes() == b"\n"
    assert (tmp_path / "report.md").read_text(encoding="utf-8") == "中文正文\n"
    assert extract_patch_paths(patch) == ["empty.txt", "blank.txt", "report.md"]
    assert extract_patch_paths("*** Begin Patch\n*** Add File\n+body\n*** End Patch") == []


def test_builtin_rejects_invalid_patch_before_rewind_snapshot(tmp_path: Path, monkeypatch) -> None:
    from unittest.mock import Mock

    from src.run_control import is_tool_failure_result
    from src.structured_tools import build_inline_edit_diff_cards

    snapshot = Mock()
    monkeypatch.setattr("src.builtin_tools._background_run_id", lambda: "run_patch_test")
    monkeypatch.setattr("src.file_rewind.snapshot_paths_before_write", snapshot)
    result = execute_builtin_tool(
        "apply_patch",
        {"patch": "*** Begin Patch\n*** Add File: report.md\n# 中文正文\n*** End Patch"},
        workspace_path=str(tmp_path),
    )

    assert result.startswith("Error executing tool:")
    assert "prefix" in result
    assert is_tool_failure_result(result)
    assert build_inline_edit_diff_cards(
        tool_name="apply_patch", func_args={}, result_str=result
    ) == []
    snapshot.assert_not_called()
    assert list(tmp_path.iterdir()) == []


def test_indented_end_marker_is_not_a_patch_terminator(tmp_path: Path) -> None:
    patch = "*** Begin Patch\n*** Add File: report.md\n *** End Patch"
    with pytest.raises(ApplyPatchError, match="prefix"):
        apply_patch_in_workspace(patch, workspace_path=str(tmp_path))
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("marker", ["*** End Patch", "*** End", "*** End of Patch"])
def test_auto_close_preserves_last_update_context(tmp_path: Path, marker: str) -> None:
    target = tmp_path / "guide.md"
    target.write_text(f"old\n{marker}\n", encoding="utf-8")
    patch = f"*** Begin Patch\n*** Update File: guide.md\n@@\n-old\n+new\n {marker}"
    hunk = parse_patch(patch)[0]
    assert hunk.chunks[0].old_lines == ["old", marker]
    result = apply_patch_in_workspace(patch, workspace_path=str(tmp_path))
    assert result.ok
    assert target.read_text(encoding="utf-8") == f"new\n{marker}\n"
