"""#56 批次A：笔记写作上下文 holder + apply 写盘。"""

from __future__ import annotations

import pytest

from src.yunbao_notes_context import (
    clear_all_notes_context_for_tests,
    clear_notes_context,
    notes_prompt_addition,
    update_notes_context,
)


@pytest.fixture(autouse=True)
def _reset_holder():
    clear_all_notes_context_for_tests()
    yield
    clear_all_notes_context_for_tests()


def test_inactive_returns_empty() -> None:
    assert notes_prompt_addition("run-main") == ""


def test_update_injects_doc_and_protocol() -> None:
    update_notes_context(
        run_id="run-note",
        vault="云宝统一笔记库",
        filename="方案.md",
        storage_path="/tmp/notes/方案.md",
        content="# 方案\n正文",
        file_list=["方案.md", "读书.md"],
    )
    text = notes_prompt_addition("run-note")
    assert "当前活动笔记（最高优先级）" in text
    assert "「云宝统一笔记库」" in text
    assert "「方案.md」" in text
    assert "「/tmp/notes/方案.md」" in text
    assert "# 方案\n正文" in text
    assert "方案.md、读书.md" in text
    assert "不要调用目录搜索、find、glob 或文件读取工具" in text
    assert "````note:方案.md|base-sha256=" in text
    assert "四反引号是强制协议" in text
    assert "用户点「应用」确认后才真正写入文件" in text


def test_no_open_doc_variant() -> None:
    update_notes_context(
        run_id="run-note", vault="ws", filename="", content="", file_list=[]
    )
    text = notes_prompt_addition("run-note")
    assert "还没打开任何文档" in text
    assert "（暂无其它文档）" in text


def test_long_content_is_not_silently_truncated() -> None:
    content = "x" * 9000
    update_notes_context(
        run_id="run-note", vault="ws", filename="a.md", content=content, file_list=[]
    )
    text = notes_prompt_addition("run-note")
    assert content in text
    assert "已截断" not in text


def test_clear_stops_injection() -> None:
    update_notes_context(
        run_id="run-note", vault="ws", filename="a.md", content="c", file_list=[]
    )
    clear_notes_context()
    assert notes_prompt_addition("run-note") == ""


def test_each_window_clears_only_its_own_context_and_focus_can_reactivate() -> None:
    update_notes_context(
        owner="main",
        run_id="run-main-note",
        vault="全局笔记",
        filename="主窗口.md",
        content="main",
        file_list=["主窗口.md", "独立窗口.md"],
    )
    update_notes_context(
        owner="standalone",
        run_id="run-standalone-note",
        vault="全局笔记",
        filename="独立窗口.md",
        content="standalone",
        file_list=["主窗口.md", "独立窗口.md"],
    )
    assert "主窗口.md" in notes_prompt_addition("run-main-note")
    assert "独立窗口.md" in notes_prompt_addition("run-standalone-note")
    assert notes_prompt_addition("run-normal-chat") == ""

    clear_notes_context(owner="standalone")
    assert notes_prompt_addition("run-standalone-note") == ""
    assert "主窗口.md" in notes_prompt_addition("run-main-note")

    update_notes_context(
        owner="standalone",
        run_id="run-standalone-note",
        vault="全局笔记",
        filename="独立窗口.md",
        content="standalone",
        file_list=[],
    )
    update_notes_context(
        owner="main",
        run_id="run-main-note",
        vault="全局笔记",
        filename="主窗口.md",
        content="main latest",
        file_list=[],
    )
    assert "main latest" in notes_prompt_addition("run-main-note")
    assert "standalone" in notes_prompt_addition("run-standalone-note")


def test_owner_switching_run_does_not_leave_context_on_previous_conversation() -> None:
    update_notes_context(
        owner="main-window",
        run_id="run-note-a",
        vault="全局笔记",
        filename="A.md",
        content="A",
        file_list=[],
    )
    update_notes_context(
        owner="main-window",
        run_id="run-note-b",
        vault="全局笔记",
        filename="B.md",
        content="B",
        file_list=[],
    )
    assert notes_prompt_addition("run-note-a") == ""
    assert "B.md" in notes_prompt_addition("run-note-b")


def test_system_prompt_carries_notes_context() -> None:
    """注入挂钩：写作模式期间 compose_agent_system_prompt 带文档上下文，clear 后不带。"""
    from src.agent_prompt import compose_agent_system_prompt

    agent = {"name": "云宝助手", "markdownDoc": ""}
    update_notes_context(
        run_id="run-note",
        vault="ws",
        filename="笔记.md",
        content="hello",
        file_list=["笔记"],
    )
    prompt = compose_agent_system_prompt(
        agent, model_name="m", model_api="m-api", run_id="run-note"
    )
    assert "当前活动笔记（最高优先级）" in prompt
    main_prompt = compose_agent_system_prompt(
        agent, model_name="m", model_api="m-api", run_id="run-main"
    )
    assert "当前活动笔记" not in main_prompt
    clear_notes_context()
    prompt2 = compose_agent_system_prompt(
        agent, model_name="m", model_api="m-api", run_id="run-note"
    )
    assert "当前活动笔记" not in prompt2


def test_apply_workspace_note_overwrite_and_save_as_new(tmp_path, monkeypatch) -> None:
    from src import workspace as ws

    monkeypatch.setattr(ws, "require_workspace", lambda: tmp_path)
    first = ws.apply_workspace_note("计划.md", "# v1", save_as_new=False)
    assert first["path"] == "计划.md"
    assert (tmp_path / "notes" / "计划.md").read_text(encoding="utf-8") == "# v1"
    # 覆盖同名
    ws.apply_workspace_note("计划", "# v2", save_as_new=False)
    assert (tmp_path / "notes" / "计划.md").read_text(encoding="utf-8") == "# v2"
    # 另存为 → 加序号新文件
    second = ws.apply_workspace_note("计划.md", "# v3", save_as_new=True)
    assert second["path"] == "计划 2.md"
    assert (tmp_path / "notes" / "计划 2.md").read_text(encoding="utf-8") == "# v3"
    # 非法文件名清洗后兜底：#77 起从内容首行派生（原「未命名笔记」仅剩空内容兜底）
    fallback = ws.apply_workspace_note("///", "x", save_as_new=False)
    assert fallback["path"] == "x.md"
