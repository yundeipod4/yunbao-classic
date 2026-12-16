"""Rich ``read_file`` contracts for image and PDF workspace assets."""

from __future__ import annotations

from pathlib import Path

import pytest

from src.builtin_tools import execute_builtin_tool


def _activate_workspace(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> Path:
    monkeypatch.setenv("CLUTCH_WORKSPACES_FILE", str(tmp_path / "ws.json"))
    from src import workspace as workspace_mod

    workspace_mod.clear_workspace_for_tests()
    workspace = tmp_path / "repo"
    workspace.mkdir()
    workspace_mod.add_workspace(str(workspace))
    return workspace


def test_read_file_routes_images_through_local_analysis(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace = _activate_workspace(tmp_path, monkeypatch)
    (workspace / "shot.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    monkeypatch.setattr(
        "src.design.image_analysis.image_analysis_prompt_fragment_for_chat",
        lambda _url: "[Attached image — local analysis]\nVisible text (OCR): hello",
    )

    output = execute_builtin_tool("read_file", {"path": "shot.png"})

    assert "Visible text (OCR): hello" in output


def test_read_file_reports_pdf_extraction_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace = _activate_workspace(tmp_path, monkeypatch)
    (workspace / "doc.pdf").write_bytes(b"%PDF-1.4")
    from src.rich_read_util import PdfTextError

    def fail(_path):
        raise PdfTextError("PDF 已加密")

    monkeypatch.setattr("src.rich_read_util.extract_pdf_text", fail)

    output = execute_builtin_tool("read_file", {"path": "doc.pdf"})

    assert "Error executing tool: PDF 已加密" in output
