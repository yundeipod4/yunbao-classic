"""Chat-generated artifacts stay isolated from project source and product Notes."""

from __future__ import annotations

from src.artifact_layout import (
    CLUTCH_ARTIFACTS_DIR,
    block_html_for_non_page_intent,
    relocate_chat_deliverable_path,
    rewrite_apply_patch_paths,
)


def test_root_chat_artifact_moves_under_hidden_artifact_directory() -> None:
    assert relocate_chat_deliverable_path(
        "summary.md", user_text="总结一下金华"
    ) == f"{CLUTCH_ARTIFACTS_DIR}/summary.md"
    assert relocate_chat_deliverable_path(
        "src/main.py", user_text="实现一个函数"
    ) == "src/main.py"
    assert relocate_chat_deliverable_path(
        "docs/guide.md", user_text="总结一下"
    ) == "docs/guide.md"


def test_image_intent_blocks_html_substitute() -> None:
    error = block_html_for_non_page_intent(
        "poster.html", user_text="生成一张信息图"
    )
    assert error and "generate_image" in error


def test_apply_patch_artifact_paths_are_rewritten() -> None:
    patch = (
        "*** Begin Patch\n"
        "*** Add File: notes.md\n"
        "+hello\n"
        "*** End Patch\n"
    )
    rewritten, notes = rewrite_apply_patch_paths(
        patch, user_text="总结一下金华"
    )
    assert f"{CLUTCH_ARTIFACTS_DIR}/notes.md" in rewritten
    assert notes == ["notes.md → .clutch/artifacts/notes.md"]
