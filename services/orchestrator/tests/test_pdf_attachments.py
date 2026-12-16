"""Real PDFs exercise the same packaged parser for tools and attachments."""

from pathlib import Path
import subprocess

import pytest
from pypdf import PdfWriter
from pypdf.generic import (
    ArrayObject, DictionaryObject, NameObject, DecodedStreamObject,
    TextStringObject, NumberObject,
)

from src.attachment_context import (
    AttachmentContextError,
    expand_attachment_history,
    prepare_attachment_context,
)
from src.rich_read_util import read_pdf_workspace_file


def make_pdf(path: Path, texts: list[str], *, encrypted: bool = False) -> None:
    writer = PdfWriter()
    for text in texts:
        page = writer.add_blank_page(width=600, height=800)
        font = DictionaryObject({
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        })
        is_unicode = not text.isascii()
        if is_unicode:
            font = DictionaryObject({
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type0"),
                NameObject("/BaseFont"): NameObject("/STSong-Light"),
                NameObject("/Encoding"): NameObject("/UniGB-UCS2-H"),
                NameObject("/DescendantFonts"): ArrayObject([DictionaryObject({
                    NameObject("/Type"): NameObject("/Font"),
                    NameObject("/Subtype"): NameObject("/CIDFontType0"),
                    NameObject("/BaseFont"): NameObject("/STSong-Light"),
                    NameObject("/CIDSystemInfo"): DictionaryObject({
                        NameObject("/Registry"): TextStringObject("Adobe"),
                        NameObject("/Ordering"): TextStringObject("GB1"),
                        NameObject("/Supplement"): NumberObject(0),
                    }),
                })]),
            })
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
        })
        stream = DecodedStreamObject()
        operand = f"<{text.encode('utf-16-be').hex()}>" if is_unicode else f"({text})"
        stream.set_data(f"BT /F1 12 Tf 50 750 Td {operand} Tj ET".encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
    if encrypted:
        writer.encrypt("required-password")
    writer.write(path)


def test_pdf_text_reaches_attachment_history_and_tool_without_external_binary(tmp_path, monkeypatch):
    path = tmp_path / "接口 文档(1).PDF"
    make_pdf(path, ["POST /gpu", "资源池编码 GPU型号"])
    monkeypatch.setenv("PATH", "")
    prompt = f"[file: {path}]\n解释字段"
    prepared = prepare_attachment_context(prompt)
    assert prepared.visible_prompt == prompt
    assert prepared.paths == [str(path)]
    assert "POST /gpu" in prepared.prompt_with_context
    assert "资源池编码 GPU型号" in prepared.prompt_with_context
    assert "第 1 页" in prepared.prompt_with_context
    assert "第 2 页" in prepared.prompt_with_context
    history = expand_attachment_history([{"role": "user", "content": prompt}], with_sources=True)
    assert "POST /gpu" in history[0]["content"]
    assert history[0]["yunbao_input_sources"][0]["id"] == str(path)
    assert "POST /gpu" in read_pdf_workspace_file(path)


@pytest.mark.parametrize("kind,expected", [("encrypted", "加密"), ("empty", "OCR"), ("broken", "损坏")])
def test_pdf_failures_are_not_injected_as_context(tmp_path, kind, expected):
    path = tmp_path / "bad.pdf"
    if kind == "broken":
        path.write_bytes(b"not a PDF")
    else:
        make_pdf(path, ["" if kind == "empty" else "private"], encrypted=kind == "encrypted")
    with pytest.raises(AttachmentContextError, match=expected):
        prepare_attachment_context(f"[file: {path}]")
    assert read_pdf_workspace_file(path).startswith("Error executing tool:")


def test_pdf_text_and_file_limits_remain_explicit(tmp_path):
    path = tmp_path / "large.pdf"
    make_pdf(path, ["x" * 300])
    with pytest.raises(AttachmentContextError, match="超过"):
        prepare_attachment_context(f"[file: {path}]", max_file_chars=100)
    with pytest.raises(AttachmentContextError, match="超过"):
        prepare_attachment_context(f"[file: {path}]", max_file_bytes=10)


def test_pdf_reader_timeout_is_not_success(tmp_path, monkeypatch):
    path = tmp_path / "slow.pdf"
    make_pdf(path, ["Hello"])
    def timeout(*args, **kwargs):
        assert kwargs["timeout"] == 30
        raise subprocess.TimeoutExpired(args[0], 30)
    monkeypatch.setattr("src.rich_read_util.subprocess.run", timeout)
    with pytest.raises(AttachmentContextError, match="超时"):
        prepare_attachment_context(f"[file: {path}]")


def test_mixed_pdf_marks_unreadable_page_without_claiming_full_content(tmp_path):
    path = tmp_path / "mixed.pdf"
    make_pdf(path, ["API field", ""])
    result = prepare_attachment_context(f"[file: {path}]").prompt_with_context
    assert "API field" in result
    assert "第 2 页" in result and "未提取" in result


def test_frozen_parser_reuses_sidecar_worker_without_starting_server(tmp_path, monkeypatch):
    import sys
    import sidecar_entry
    from src.rich_read_util import extract_pdf_text
    path = tmp_path / "packaged.pdf"
    make_pdf(path, ["packaged content"])
    commands = []
    def run(command, **kwargs):
        commands.append(command)
        return subprocess.CompletedProcess(command, 0, '{"text":"packaged content"}', '')
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr("src.rich_read_util.subprocess.run", run)
    assert extract_pdf_text(path) == "packaged content"
    assert commands[0] == [sys.executable, "--extract-pdf", str(path), "120000"]
    calls = []
    monkeypatch.setattr(sys, "argv", commands[0])
    monkeypatch.setattr("src.rich_read_util.pdf_worker_main", lambda args: calls.append(args))
    monkeypatch.setattr(sidecar_entry.uvicorn, "run", lambda *a, **k: pytest.fail("must not start a server"))
    sidecar_entry.main()
    assert calls == [[str(path), "120000"]]


@pytest.mark.asyncio
@pytest.mark.parametrize("check_responsiveness", [False, True])
async def test_pdf_attachment_reaches_http_engine_once_without_changing_visible_message(tmp_path, monkeypatch, check_responsiveness):
    from src.main import _llm_chat_reply, initial_state
    from src.engine_router import EngineResult
    if check_responsiveness:
        import asyncio
        import threading
        loop = asyncio.get_running_loop()
        def responsive_extract(*args, **kwargs):
            acknowledged = threading.Event()
            loop.call_soon_threadsafe(acknowledged.set)
            assert acknowledged.wait(1), "PDF extraction blocked the server event loop"
            return prepare_attachment_context(*args, **kwargs)
        monkeypatch.setattr("src.attachment_context.prepare_attachment_context", responsive_extract)
    path = tmp_path / "api.pdf"
    make_pdf(path, ["API field unique"])
    prompt = f"[file: {path}]\n说明字段"
    state = initial_state("pdf-fixture")
    state["messages"] = [{"id": "pdf-user", "agent": "User", "text": prompt}]
    captured = {}
    def route(**kwargs):
        captured.update(kwargs)
        return EngineResult(engine="Mock", output="已读取", logs=[])
    monkeypatch.setattr("src.engine_router.route_engine", route)
    monkeypatch.setattr("src.engine_router.runtime_supports_local_files", lambda _: False)
    await _llm_chat_reply(state, prompt)
    assert "API field unique" in captured["prompt"]
    assert captured["history"][-1]["content"].count("API field unique") == 1
    assert state["messages"][0]["text"] == prompt

@pytest.mark.parametrize("body", ["actual PDF source", ""])
def test_selected_pdf_import_uses_the_same_text_extraction(tmp_path, monkeypatch, body):
    import base64

    from src.workspace_attachments import save_run_document_attachment

    original = tmp_path / "source.pdf"
    make_pdf(original, [body])
    monkeypatch.setattr("src.workspace.resolve_run_workspace_path", lambda _: tmp_path)
    imported = save_run_document_attachment(
        "saved", original.name, base64.b64encode(original.read_bytes()).decode()
    )
    prompt = f"[file: {imported['path']}]"
    if body:
        assert body in prepare_attachment_context(prompt, cwd=tmp_path).prompt_with_context
    else:
        with pytest.raises(AttachmentContextError):
            prepare_attachment_context(prompt, cwd=tmp_path)
