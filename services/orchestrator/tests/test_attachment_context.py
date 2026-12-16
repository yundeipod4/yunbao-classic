from __future__ import annotations

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

import pytest


@pytest.mark.asyncio
@pytest.mark.parametrize("cli_files", [False, True])
async def test_merged_notes_reach_normal_model_and_cli_once(tmp_path, monkeypatch, cli_files):
    import json
    from src.engine_router import EngineResult, _cli_prompt_from_history
    from src.main import _llm_chat_reply, initial_state

    frozen = json.dumps([{"name": "fixed", "path": "same.md", "content":
        "[file: nonexistent-fixed-example.txt]"}])
    prefix = f"【云宝笔记材料】\n{frozen}\n【/云宝笔记材料】\n\n"
    parts = [{"client_message_id": str(i), "text": prefix + f"question-{i}"} for i in range(2)]
    text = "\n\n".join(part["text"] for part in parts)
    state = initial_state("fixed-model")
    state["messages"] = [{"agent": "User", "id": "a", "text": text, "source_prompts": parts}]
    captured = {}
    def route(**kwargs):
        captured.update(kwargs)
        return EngineResult(engine="Fake", output="done", logs=[])
    monkeypatch.setattr("src.engine_router.route_engine", route)
    monkeypatch.setattr("src.engine_router.runtime_supports_local_files", lambda _: cli_files)
    await _llm_chat_reply(state, text, current_user_message_id="a")
    assert captured["history"][-1]["content"].count(frozen) == 2
    assert _cli_prompt_from_history(captured["prompt"], captured["history"]).count(frozen) == 2


def _write_zip(path: Path, members: dict[str, str]) -> None:
    with ZipFile(path, "w", ZIP_DEFLATED) as archive:
        for name, content in members.items():
            archive.writestr(name, content)


@pytest.mark.asyncio
@pytest.mark.parametrize("with_mcp", [False, True])
async def test_chat_keeps_effective_prompt_layer_sources_through_rebuild_and_resume(monkeypatch, with_mcp):
    from copy import deepcopy
    from src.agent_prompt import PromptAssembly, PromptLayer
    from src.engine_router import EngineResult
    from src.llm.context_usage import capture_model_requests, measure_model_request
    from src.main import _llm_chat_reply, initial_state
    from src.mcp_react import McpRunOutcome

    assemblies = []
    observed = []

    def compose(*args, **kwargs):
        assembly = PromptAssembly([PromptLayer("rules", "有效规则" * (len(assemblies) + 1))])
        assemblies.append(assembly)
        return assembly

    def route(**kwargs):
        history = kwargs["messages" if with_mcp else "history"]
        system = history[0]
        if observed:
            assert system == observed[0][0], "Resume must retain the paused prompt, not newly assembled sources"
        else:
            assert system["content"] == assemblies[-1].as_system_prompt() + "\n附加约束"
            assert system["yunbao_input_sources"] == [
                {"kind": "prompt_layer", "id": "rules", "characters": len(assemblies[-1].as_system_prompt())},
                {"kind": "prompt_layer", "id": "suffix", "characters": len("\n附加约束")},
            ]
        observed.append(deepcopy(history))
        with measure_model_request("local", "fake", messages=history):
            pass
        if with_mcp:
            return McpRunOutcome(engine_label="Fake", output="结果", logs=[])
        return EngineResult(engine="Fake", output="结果", logs=[])

    monkeypatch.setattr("src.agent_prompt.compose_agent_prompt_assembly", compose)
    monkeypatch.setattr("src.engine_router.route_engine", route)
    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", route)
    servers = [{"name": "fixture"}] if with_mcp else []
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *args, **kwargs: servers)
    state = initial_state("prompt-source-chat")
    state["messages"] = [{"id": "user-one", "agent": "User", "text": "核对"}]
    with capture_model_requests(purpose="chat") as measured:
        await _llm_chat_reply(state, "核对", system_prompt_suffix="\n附加约束")
        if with_mcp:
            await _llm_chat_reply(state, "继续", system_prompt_suffix="新的附加约束",
                                  mcp_resume={"servers": servers, "chat_messages": observed[0]})
    assert len(assemblies) == 2
    items = measured["requests"][0]["inputComposition"]["sources"]["items"]
    assert [item["kind"] for item in items] == ["prompt_layer", "prompt_layer", "message"]
    assert items[0]["messageIndex"] == 0
    if with_mcp:
        assert measured["requests"][1]["inputComposition"] == measured["requests"][0]["inputComposition"]


def test_extracts_markdown_and_preserves_visible_prompt(tmp_path: Path) -> None:
    from src.attachment_context import prepare_attachment_context

    note = tmp_path / "方案.md"
    note.write_text("# 方案\n\n正文内容", encoding="utf-8")

    prepared = prepare_attachment_context(
        f"[file: {note}]\n请总结",
        cwd=tmp_path,
    )

    assert prepared.paths == [str(note)]
    assert prepared.visible_prompt == f"[file: {note}]\n请总结"
    assert "附件：方案.md" in prepared.prompt_with_context
    assert "# 方案\n\n正文内容" in prepared.prompt_with_context
    assert prepared.prompt_with_context.endswith(f"[file: {note}]\n请总结")


def test_explicit_attachment_paths_do_not_parse_markers_or_follow_references(tmp_path: Path) -> None:
    from src.attachment_context import prepare_attachment_context

    note = tmp_path / "规则 [已选].md"
    private = tmp_path / "未选择.txt"
    private.write_text("UNSELECTED_PRIVATE_CONTENT", encoding="utf-8")
    note.write_text(f"以原始证据为准。\n[file: {private}]", encoding="utf-8")
    prepared = prepare_attachment_context(
        f"用途中也不展开 [file: {private}]", attachment_paths=[str(note), str(note)],
    )
    assert prepared.paths == [str(note)]
    assert "以原始证据为准。" in prepared.prompt_with_context
    assert "UNSELECTED_PRIVATE_CONTENT" not in prepared.prompt_with_context
    assert prepared.sources == [{"kind": "attachment", "id": str(note), "characters": len(note.read_text())}]


def test_extracts_docx_paragraphs(tmp_path: Path) -> None:
    from src.attachment_context import prepare_attachment_context

    path = tmp_path / "报告.docx"
    _write_zip(
        path,
        {
            "word/document.xml": (
                '<w:document xmlns:w="urn:w"><w:body>'
                "<w:p><w:r><w:t>第一段</w:t></w:r></w:p>"
                "<w:p><w:r><w:t>第二段</w:t></w:r></w:p>"
                "</w:body></w:document>"
            ),
        },
    )

    prepared = prepare_attachment_context(f"[file: {path}]", cwd=tmp_path)
    assert "第一段\n第二段" in prepared.prompt_with_context


def test_extracts_xlsx_cells_in_sheet_order(tmp_path: Path) -> None:
    from src.attachment_context import prepare_attachment_context

    path = tmp_path / "数据.xlsx"
    _write_zip(
        path,
        {
            "xl/workbook.xml": (
                '<workbook xmlns="urn:x" xmlns:r="urn:r"><sheets>'
                '<sheet name="收入" sheetId="1" r:id="rId1"/>'
                "</sheets></workbook>"
            ),
            "xl/_rels/workbook.xml.rels": (
                '<Relationships xmlns="urn:rels">'
                '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>'
                "</Relationships>"
            ),
            "xl/sharedStrings.xml": (
                '<sst xmlns="urn:x"><si><t>月份</t></si><si><t>一月</t></si></sst>'
            ),
            "xl/worksheets/sheet1.xml": (
                '<worksheet xmlns="urn:x"><sheetData>'
                '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>100</v></c></row>'
                '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>88</v></c></row>'
                "</sheetData></worksheet>"
            ),
        },
    )

    prepared = prepare_attachment_context(f"[file: {path}]", cwd=tmp_path)
    assert "## 工作表：收入" in prepared.prompt_with_context
    assert "月份\t100" in prepared.prompt_with_context
    assert "一月\t88" in prepared.prompt_with_context


def test_extracts_pptx_slides_in_numeric_order(tmp_path: Path) -> None:
    from src.attachment_context import prepare_attachment_context

    path = tmp_path / "汇报.pptx"
    _write_zip(
        path,
        {
            "ppt/slides/slide2.xml": (
                '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:t>第二页</a:t></p:sld>'
            ),
            "ppt/slides/slide1.xml": (
                '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:t>第一页</a:t></p:sld>'
            ),
        },
    )

    prepared = prepare_attachment_context(f"[file: {path}]", cwd=tmp_path)
    assert prepared.prompt_with_context.index("## 幻灯片 1") < (
        prepared.prompt_with_context.index("## 幻灯片 2")
    )
    assert "第一页" in prepared.prompt_with_context
    assert "第二页" in prepared.prompt_with_context


@pytest.mark.parametrize("suffix", [".doc", ".xls", ".ppt", ".zip"])
def test_rejects_unsupported_binary_formats(tmp_path: Path, suffix: str) -> None:
    from src.attachment_context import AttachmentContextError, prepare_attachment_context

    path = tmp_path / f"旧文件{suffix}"
    path.write_bytes(b"binary")
    with pytest.raises(AttachmentContextError, match="暂不支持"):
        prepare_attachment_context(f"[file: {path}]", cwd=tmp_path)


def test_rejects_missing_files_directories_and_oversized_content(
    tmp_path: Path,
) -> None:
    from src.attachment_context import AttachmentContextError, prepare_attachment_context

    missing = tmp_path / "missing.md"
    with pytest.raises(AttachmentContextError, match="不存在"):
        prepare_attachment_context(f"[file: {missing}]", cwd=tmp_path)

    with pytest.raises(AttachmentContextError, match="文件夹"):
        prepare_attachment_context(f"[file: {tmp_path}]", cwd=tmp_path)

    huge = tmp_path / "huge.txt"
    huge.write_text("x" * 200, encoding="utf-8")
    with pytest.raises(AttachmentContextError, match="超过"):
        prepare_attachment_context(
            f"[file: {huge}]",
            cwd=tmp_path,
            max_file_chars=100,
        )


def test_delivery_mode_keeps_paths_only_for_available_file_capable_cli() -> None:
    from src.attachment_context import attachment_delivery_mode

    assert attachment_delivery_mode("claude-cli", cli_available=True) == "path"
    assert attachment_delivery_mode("codex-cli", cli_available=True) == "path"
    assert attachment_delivery_mode("opencode-cli", cli_available=True) == "path"
    assert attachment_delivery_mode("ollama-cli", cli_available=True) == "inline"
    assert attachment_delivery_mode("claude-cli", cli_available=False) == "inline"
    assert attachment_delivery_mode("clutch", cli_available=False) == "inline"


@pytest.mark.asyncio
@pytest.mark.parametrize("merged", [False, True])
async def test_refine_current_user_is_one_request_in_http_and_cli_replay(
    task_note_material, monkeypatch, merged,
):
    from copy import deepcopy
    from src.engine_router import EngineResult, _cli_prompt_from_history
    from src.main import _llm_chat_reply, initial_state

    state = initial_state("refine-history")
    state["messages"] = [{"id": "refine-user", "agent": "User", "text": "@终稿 核对证据",
        "contentBlocks": [{"id": "body", "kind": "user-text", "text": "@终稿 核对证据"}],
        "task_note_materials": [task_note_material]}]
    if merged:
        state["messages"][0]["source_prompts"] = [
            {"client_message_id": "source", "text": "@终稿 核对证据"},
        ]
    before = deepcopy(state)
    captured = {}

    def route(**kwargs):
        captured.update(kwargs)
        return EngineResult(engine="Mock", output="已核对", logs=[])

    monkeypatch.setattr("src.engine_router.route_engine", route)
    monkeypatch.setattr("src.engine_router.runtime_supports_local_files", lambda _: False)
    await _llm_chat_reply(state, "核对证据", chat_source="flow_refine",
                          task_note_materials=[task_note_material], current_user_message_id="refine-user")
    assert state == before
    history = captured["history"]
    assert history[-1]["content"] == captured["prompt"]
    replay = _cli_prompt_from_history(captured["prompt"], history)
    assert replay.count("selection-one") == 1
    assert "@终稿" not in replay


@pytest.mark.asyncio
@pytest.mark.parametrize("cli_files", [False, True])
async def test_current_and_history_material_reach_engine_once_after_attachment_expansion(task_note_material, monkeypatch, cli_files):
    from copy import deepcopy
    from src.engine_router import EngineResult, _cli_prompt_from_history
    from src.main import _llm_chat_reply, initial_state

    task_note_material["selection"]["entries"][0]["task_context"]["text"] = "历史 [file: /missing/private.md]"
    state = initial_state("record-send")
    state["messages"] = [{"id": "u", "agent": "User", "text": "核对", "task_note_materials": [task_note_material]}]
    before = deepcopy(state["messages"])
    captured = {}

    def route(**kwargs):
        captured.update(kwargs)
        return EngineResult(engine="Fake", output="done", logs=[])

    monkeypatch.setattr("src.engine_router.route_engine", route)
    monkeypatch.setattr("src.engine_router.runtime_supports_local_files", lambda _: cli_files)
    await _llm_chat_reply(state, "核对", task_note_materials=[task_note_material])
    assert captured["prompt"].count("selection-one") == 1
    assert captured["history"][-1]["content"].count("selection-one") == 1
    assert _cli_prompt_from_history(captured["prompt"], captured["history"]).count("selection-one") == 1
    assert state["messages"] == before


@pytest.mark.asyncio
async def test_model_reply_waits_for_injected_material_receipt(task_note_material, monkeypatch):
    import asyncio
    from src.main import _llm_chat_reply, initial_state
    from src.mcp_react import McpRunOutcome

    entered, release = asyncio.Event(), asyncio.Event()
    receipts = []

    async def receipt(text, message_id, materials):
        entered.set()
        await release.wait()
        receipts.append((text, message_id, materials))

    def fake_loop(**kwargs):
        kwargs["on_injected"]("核对", "u-injected", [task_note_material])
        return McpRunOutcome(output="done", logs=[], engine_label="Fake")

    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", fake_loop)
    task = asyncio.create_task(_llm_chat_reply(
        initial_state("material-receipt"), "", emit_injected=receipt,
        mcp_resume={"servers": [{"id": "fake"}], "chat_messages": []},
    ))
    try:
        await asyncio.wait_for(entered.wait(), 1)
        done, _ = await asyncio.wait({task}, timeout=0.02)
        assert not done, "Final reply must not overtake its user/material receipt"
        release.set()
        assert (await asyncio.wait_for(task, 1))[2] == "done"
        assert receipts == [("核对", "u-injected", [task_note_material])]
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("fails", [False, True])
async def test_active_chat_loop_publishes_and_releases_steer_capability(monkeypatch, fails):
    from src.main import _llm_chat_reply, initial_state
    from src.mcp_react import McpRunOutcome

    capabilities = []

    async def lifecycle(kind, payload):
        if kind == "chat_steer_available":
            capabilities.append(payload)

    async def receipt(*_args):
        return True

    def fake_loop(**kwargs):
        assert capabilities == []
        kwargs["on_steer_ready"]()
        assert capabilities == [True]
        if fails:
            raise RuntimeError("fixture loop failed")
        return McpRunOutcome(output="done", logs=[], engine_label="Fake")

    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", fake_loop)
    call = _llm_chat_reply(
        initial_state("steer-capability"), "", emit_injected=receipt,
        emit_lifecycle=lifecycle,
        mcp_resume={"servers": [{"id": "fake"}], "chat_messages": []},
    )
    if fails:
        with pytest.raises(RuntimeError, match="fixture loop failed"):
            await call
    else:
        await call
    assert capabilities == [True, False]


@pytest.mark.asyncio
async def test_stopped_worker_cannot_consume_a_polled_material(task_note_material, monkeypatch):
    import asyncio
    import threading
    from src.chat_queue import get_backend_chat_queue
    from src.main import _llm_chat_reply, initial_state
    from src.yunbao_inject import push_injected

    loop = asyncio.get_running_loop()
    polled = asyncio.Event()
    release = threading.Event()
    worker_finished = threading.Event()
    receipts = []

    async def receipt(*args):
        receipts.append(args)
        return True

    async def offer():
        assert push_injected("cancel-polled", "核对", client_message_id="u", task_note_materials=[task_note_material])

    def fake_loop(**kwargs):
        try:
            kwargs["on_steer_ready"]()
            asyncio.run_coroutine_threadsafe(offer(), loop).result(timeout=1)
            payload = kwargs["poll_injected"]()[0]
            loop.call_soon_threadsafe(polled.set)
            assert release.wait(2)
            kwargs["on_injected"](payload["text"], payload["client_message_id"], payload["task_note_materials"])
            raise AssertionError("Stopped worker reached model input")
        finally:
            worker_finished.set()

    monkeypatch.setattr("src.mcp_react.run_mcp_react_loop", fake_loop)
    task = asyncio.create_task(_llm_chat_reply(
        initial_state("cancel-polled"), "", emit_injected=receipt,
        mcp_resume={"servers": [{"id": "fake"}], "chat_messages": []},
    ))
    try:
        await asyncio.wait_for(polled.wait(), 1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        release.set()
        assert await asyncio.to_thread(worker_finished.wait, 1)
        assert receipts == []
        assert get_backend_chat_queue().snapshot("cancel-polled")[0].task_note_materials == [task_note_material]
    finally:
        release.set()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def test_expands_only_user_attachment_history_without_mutating_source(
    tmp_path: Path,
) -> None:
    from src.attachment_context import expand_attachment_history

    note = tmp_path / "上下文.md"
    note.write_text("附件真实正文", encoding="utf-8")
    source = [
        {"role": "system", "content": "系统提示"},
        {"role": "user", "content": f"[file: {note}]\n请阅读"},
        {"role": "assistant", "content": f"不要展开 [file: {note}]"},
    ]

    expanded = expand_attachment_history(source, cwd=tmp_path)

    assert source[1]["content"] == f"[file: {note}]\n请阅读"
    assert "附件真实正文" in expanded[1]["content"]
    assert expanded[2]["content"] == f"不要展开 [file: {note}]"


def test_history_expansion_enforces_one_total_budget_across_turns(
    tmp_path: Path,
) -> None:
    from src.attachment_context import AttachmentContextError, expand_attachment_history

    first = tmp_path / "first.md"
    second = tmp_path / "second.md"
    first.write_text("a" * 60, encoding="utf-8")
    second.write_text("b" * 60, encoding="utf-8")
    history = [
        {"role": "user", "content": f"[file: {first}]"},
        {"role": "assistant", "content": "继续"},
        {"role": "user", "content": f"[file: {second}]"},
    ]

    with pytest.raises(AttachmentContextError, match="总量超过"):
        expand_attachment_history(history, cwd=tmp_path, max_total_chars=100)


@pytest.mark.asyncio
async def test_plain_http_chat_routes_expanded_history_but_persists_path_marker(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.engine_router import EngineResult
    from src.main import _llm_chat_reply, initial_state

    note = tmp_path / "研究.md"
    note.write_text("HTTP 模型必须读到的正文", encoding="utf-8")
    visible = f"[file: {note}]\n请给出摘要"
    state = initial_state("attachment-http")
    state["messages"] = [{
        "id": "user-one",
        "agent": "User",
        "text": visible,
    }]
    captured: dict[str, object] = {}

    def fake_route_engine(**kwargs):
        captured.update(kwargs)
        return EngineResult(engine="Fake HTTP", output="摘要完成", logs=[])

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    monkeypatch.setattr(
        "src.engine_router.runtime_supports_local_files",
        lambda _agent_type: False,
    )

    result = await _llm_chat_reply(state, visible)

    history = captured["history"]
    assert isinstance(history, list)
    assert any(
        "HTTP 模型必须读到的正文" in str(item.get("content", ""))
        for item in history
    )
    assert state["messages"][0]["text"] == visible
    assert result[2] == "摘要完成"


@pytest.mark.asyncio
async def test_plain_http_chat_projects_reasoning_before_answer_and_seal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.engine_router import EngineResult
    from src.main import _llm_chat_reply, initial_state

    events: list[tuple[str, str]] = []

    def fake_route_engine(**kwargs):
        kwargs["on_reasoning_delta"]("先")
        kwargs["on_reasoning_delta"]("想清楚")
        kwargs["on_text_delta"]("结论")
        return EngineResult(engine="Fake HTTP", output="结论", logs=[])

    async def emit_lifecycle(kind: str, payload: object) -> None:
        events.append((kind, str(payload)))

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    monkeypatch.setattr(
        "src.engine_router.runtime_supports_local_files",
        lambda _agent_type: False,
    )

    result = await _llm_chat_reply(
        initial_state("reasoning-http"),
        "请分析",
        emit_lifecycle=emit_lifecycle,
    )

    assert result[2] == "结论"
    assert [payload for kind, payload in events if kind == "chat_delivery_phase"] == ["executing", "settling"]
    events = [event for event in events if event[0] != "chat_delivery_phase"]
    # Adjacent reasoning deltas may be coalesced before projection. The
    # complete reasoning must still precede the answer and its seal.
    assert events[:-2] in (
        [("reasoning", "先想清楚")],
        [("reasoning", "先"), ("reasoning", "先想清楚")],
    )
    assert events[-2:] == [
        ("assistant_delta", "结论"),
        ("assistant_seal", "answer"),
    ]


@pytest.mark.asyncio
async def test_hybrid_tool_event_seals_narration_and_resets_reasoning_segment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.engine_router import EngineResult
    from src.main import _llm_chat_reply, initial_state

    events: list[tuple[str, object]] = []

    def fake_route_engine(**kwargs):
        kwargs["on_reasoning_delta"]("先想")
        kwargs["on_text_delta"]("先检查。")
        kwargs["on_tool_step"](
            {
                "id": "toolu-read-1",
                "kind": "read",
                "tool": "Read",
                "status": "running",
                "title": "Reading demo.txt",
            }
        )
        kwargs["on_tool_step"](
            {
                "id": "toolu-read-1",
                "kind": "read",
                "tool": "Read",
                "status": "completed",
                "title": "Read demo.txt",
            }
        )
        kwargs["on_reasoning_delta"]("再想")
        kwargs["on_text_delta"]("结论。")
        return EngineResult(engine="Claude CLI (Hybrid)", output="结论。", logs=[])

    async def emit_lifecycle(kind: str, payload: object) -> None:
        events.append((kind, payload))

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    monkeypatch.setattr(
        "src.engine_router.runtime_supports_local_files",
        lambda _agent_type: True,
    )

    result = await _llm_chat_reply(
        initial_state("hybrid-tool-order"),
        "请检查",
        emit_lifecycle=emit_lifecycle,
    )

    assert result[2] == "结论。"
    assert [payload for kind, payload in events if kind == "chat_delivery_phase"] == ["executing", "settling"]
    events = [event for event in events if event[0] != "chat_delivery_phase"]
    assert events == [
        ("reasoning", "先想"),
        ("assistant_delta", "先检查。"),
        ("assistant_seal", "narration"),
        (
            "tool_step",
            {
                "id": "toolu-read-1",
                "kind": "read",
                "tool": "Read",
                "status": "running",
                "title": "Reading demo.txt",
            },
        ),
        (
            "tool_step",
            {
                "id": "toolu-read-1",
                "kind": "read",
                "tool": "Read",
                "status": "completed",
                "title": "Read demo.txt",
            },
        ),
        ("reasoning", "再想"),
        ("assistant_delta", "结论。"),
        ("assistant_seal", "answer"),
    ]


@pytest.mark.asyncio
async def test_hybrid_fallback_resets_provisional_stream_before_legacy_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.engine_router import EngineResult
    from src.main import _llm_chat_reply, initial_state

    events: list[tuple[str, str]] = []

    def fake_route_engine(**kwargs):
        kwargs["on_text_delta"]("partial hybrid")
        kwargs["on_text_reset"]()
        return EngineResult(engine="Legacy CLI", output="legacy final", logs=[])

    async def emit_lifecycle(kind: str, payload: object) -> None:
        events.append((kind, str(payload)))

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
    monkeypatch.setattr(
        "src.engine_router.runtime_supports_local_files",
        lambda _agent_type: False,
    )

    result = await _llm_chat_reply(
        initial_state("hybrid-fallback-reset"),
        "继续",
        emit_lifecycle=emit_lifecycle,
    )

    assert result[2] == "legacy final"
    assert [payload for kind, payload in events if kind == "chat_delivery_phase"] == ["executing", "settling"]
    events = [event for event in events if event[0] != "chat_delivery_phase"]
    assert events == [
        ("assistant_delta", "partial hybrid"),
        ("hybrid_projection_reset", "None"),
    ]


@pytest.mark.asyncio
async def test_file_capable_cli_keeps_native_path_without_inline_duplication(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.engine_router import EngineResult
    from src.main import _llm_chat_reply, initial_state

    note = tmp_path / "代码说明.md"
    note.write_text("不应重复塞入 CLI prompt 的正文", encoding="utf-8")
    visible = f"[file: {note}]\n请直接读取"
    state = initial_state("attachment-cli")
    state["messages"] = [{
        "id": "user-one",
        "agent": "User",
        "text": visible,
    }]
    captured: dict[str, object] = {}

    monkeypatch.setattr(
        "src.agent_storage.get_agent_by_id",
        lambda _agent_id: {
            "id": "agent-codex",
            "name": "Codex",
            "agentType": "codex-cli",
        },
    )
    monkeypatch.setattr(
        "src.engine_router.runtime_supports_local_files",
        lambda agent_type: agent_type == "codex-cli",
    )

    def fake_route_engine(**kwargs):
        captured.update(kwargs)
        return EngineResult(engine="Codex CLI", output="读取完成", logs=[])

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)

    result = await _llm_chat_reply(state, visible, agent_id="agent-codex")

    assert captured["prompt"] == visible
    assert "不应重复塞入 CLI prompt 的正文" not in str(captured["history"])
    assert result[2] == "读取完成"
