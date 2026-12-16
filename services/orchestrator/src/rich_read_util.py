"""Rich ``read_file`` helpers for image OCR and PDF text extraction."""

from __future__ import annotations

import base64
import mimetypes
import json
import subprocess
import sys
from pathlib import Path

_IMAGE_EXTENSIONS = frozenset(
    {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff"}
)
_PDF_EXTENSIONS = frozenset({".pdf"})
_MAX_PDF_CHARS = 120_000
_MAX_PDF_BYTES = 12 * 1024 * 1024


class PdfTextError(ValueError):
    """PDF extraction failed; the message is not document content."""


def is_rich_read_path(path: Path) -> bool:
    return path.suffix.lower() in _IMAGE_EXTENSIONS | _PDF_EXTENSIONS


def read_image_workspace_file(path: Path) -> str:
    data = path.read_bytes()
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    encoded = base64.b64encode(data).decode("ascii")
    from src.design.image_analysis import (
        image_analysis_prompt_fragment_for_chat,
    )

    fragment = image_analysis_prompt_fragment_for_chat(
        f"data:{mime};base64,{encoded}"
    ).strip()
    if fragment:
        return fragment
    return (
        f"[Image file: {path.name}] Local OCR/vision analysis unavailable. "
        "Do not infer text that was not extracted."
    )


def extract_pdf_text(path: Path, *, max_chars: int = _MAX_PDF_CHARS) -> str:
    """Use the bundled reader in a bounded child, not a system Poppler install."""
    if path.stat().st_size > _MAX_PDF_BYTES:
        raise PdfTextError("PDF 超过 12 MB 安全限制，请拆分后重试")
    command = [sys.executable]
    if not getattr(sys, "frozen", False):
        command += ["-m", "src.rich_read_util"]
    command += ["--extract-pdf", str(path.resolve()), str(max_chars)]
    try:
        process = subprocess.run(
            command,
            cwd=Path(__file__).resolve().parent.parent,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=30,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise PdfTextError("PDF 解析超时（30 秒），请拆分后重试") from exc
    except OSError as exc:
        raise PdfTextError(f"PDF 解析器无法启动：{exc}") from exc
    if process.returncode != 0:
        raise PdfTextError(f"PDF 解析进程异常退出（{process.returncode}），未加入正文")
    result = json.loads(process.stdout)
    if "error" in result:
        raise PdfTextError(result["error"])
    return result["text"]


def _extract_pdf_in_worker(path: Path, max_chars: int) -> str:
    from pypdf import PdfReader
    from pypdf.errors import PyPdfError

    try:
        with PdfReader(path) as reader:
            if reader.is_encrypted:
                raise PdfTextError("PDF 已加密，请先提供解密后的副本")
            if len(reader.pages) > 300:
                raise PdfTextError("PDF 超过 300 页限制，请拆分后重试")
            sections = []
            has_text = False
            total = 0
            for number, page in enumerate(reader.pages, 1):
                contents = page.get_contents()
                if contents is not None and len(contents.get_data()) > 16 * 1024 * 1024:
                    raise PdfTextError(f"PDF 第 {number} 页内容超过解析限制，请拆分后重试")
                text = (page.extract_text() or "").strip()
                has_text |= bool(text)
                section = f"## 第 {number} 页\n{text or '（未提取到文字；如为扫描页需 OCR，图像内容未读取）'}"
                total += len(section) + (2 if sections else 0)
                if total > max_chars:
                    raise PdfTextError(f"PDF 正文超过 {max_chars} 字符限制，请拆分后重试")
                sections.append(section)
            if not has_text:
                raise PdfTextError("PDF 未提取到可读文字；如为扫描件请先 OCR 后重试")
            return "\n\n".join(sections)
    except PdfTextError:
        raise
    except (PyPdfError, OSError, ValueError, NotImplementedError, RecursionError) as exc:
        raise PdfTextError(f"PDF 损坏或无法解析：{type(exc).__name__}") from exc


def pdf_worker_main(args: list[str]) -> None:
    try:
        result = {"text": _extract_pdf_in_worker(Path(args[0]), int(args[1]))}
    except PdfTextError as exc:
        result = {"error": str(exc)}
    print(json.dumps(result, ensure_ascii=True))


def read_pdf_workspace_file(path: Path) -> str:
    try:
        return extract_pdf_text(path)
    except (PdfTextError, OSError) as exc:
        return f"Error executing tool: {exc}"


if __name__ == "__main__":
    if sys.argv[1:2] != ["--extract-pdf"] or len(sys.argv) != 4:
        raise SystemExit("Usage: --extract-pdf PATH MAX_CHARS")
    pdf_worker_main(sys.argv[2:])
