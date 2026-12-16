"""Natural-language goals select a real deliverable instead of a fake webpage."""

from __future__ import annotations
from src.llm.router import ModelSpec

from src.deliverable_intent import (
    allows_html_feature_plan,
    classify_deliverable_intent,
    decompose_user_goals,
    forbids_html_substitute,
    wants_browser_preview,
)
from src.mcp_react import run_mcp_react_loop


_VIRTUAL_SERVER = {
    "id": "clutch-tools",
    "name": "Clutch Builtin Tools",
    "transport": "virtual",
    "virtual": True,
}


def test_visual_polish_and_diagram_discussion_do_not_request_media() -> None:
    for text in (
        "基于ctyun-ppt，对 AGE产品与解决方案培训.pptx 进行优化，提升视觉设计，页面布局优化，增加必要的架构图",
        "检查界面视觉和动画卡顿问题",
        "分析这张图片里的错误",
        "优化 Python chart 渲染性能",
    ):
        assert classify_deliverable_intent(text) not in {"image", "mixed", "video"}


def test_image_request_is_not_reclassified_as_html() -> None:
    text = "搜索一下关于金华的介绍，总结一下，再画一张好看的"

    goals = decompose_user_goals(text)
    assert {"search", "summarize", "visualize"} <= goals
    assert "present" not in goals
    assert classify_deliverable_intent(text) == "image"
    assert forbids_html_substitute(text)
    assert not wants_browser_preview(text)


def test_browsable_page_request_allows_html_preview() -> None:
    text = "帮我做个能打开看的金华介绍"

    assert classify_deliverable_intent(text) == "html"
    assert wants_browser_preview(text)
    assert allows_html_feature_plan(text)


def test_plain_answer_and_code_do_not_trigger_html() -> None:
    assert classify_deliverable_intent("金华怎么样") == "answer"
    assert classify_deliverable_intent("用 Python 算一下金华 GDP 增速") == "code"
    assert not allows_html_feature_plan("金华怎么样")


def test_html_write_injects_wrapup_nudge_and_reports_real_path(
    monkeypatch,
    tmp_path,
) -> None:
    from types import SimpleNamespace

    class _PageRouter:
        def __init__(self) -> None:
            self.calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec(name="Test Model", id="test-model", provider_id="custom", api_model="fixture", base_url="https://fixture.invalid", capabilities=("text", "tools")), model_id

        def chat(self, messages, tools=None, model_id=None, tool_choice=None):
            del model_id, tool_choice
            self.calls += 1
            if self.calls == 1 and tools:
                return {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": "page-write",
                            "function": {
                                "name": "clutch-tools__apply_patch",
                                "arguments": {
                                    "patch": (
                                        "*** Begin Patch\n"
                                        "*** Add File: page.html\n"
                                        "+<html>page</html>\n"
                                        "*** End Patch"
                                    )
                                },
                            },
                        }
                    ],
                }
            assert any(
                "HTML deliverable ready" in str(message.get("content") or "")
                for message in messages
            )
            return "done"

    monkeypatch.setattr("src.models_config.get_router", lambda: _PageRouter())
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "做一个可以打开看的网页"}],
        servers=[_VIRTUAL_SERVER],
        workspace_path=str(tmp_path),
        permission_mode="full",
    )

    assert outcome.output == "done"
    assert outcome.files_changed == [".clutch/artifacts/page.html"]


def test_react_finalizes_unfulfilled_media_intent(monkeypatch) -> None:
    from types import SimpleNamespace

    class _AnswerRouter:
        def resolve_for_model(self, model_id=None):
            return ModelSpec(name="Test Model", id="test-model", provider_id="custom", api_model="fixture", base_url="https://fixture.invalid", capabilities=("text", "tools")), model_id

        def chat(self, messages, tools=None, model_id=None, tool_choice=None):
            del messages, tools, model_id, tool_choice
            return "research complete"

    captured: dict = {}

    def finalize(**kwargs):
        captured.update(kwargs)
        return "REAL_MEDIA_RESULT"

    monkeypatch.setattr("src.models_config.get_router", lambda: _AnswerRouter())
    monkeypatch.setattr(
        "src.media_deliverable.finalize_media_deliverables",
        finalize,
    )
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "调研并生成一张信息图"}],
        servers=[_VIRTUAL_SERVER],
        permission_mode="full",
    )

    assert outcome.output == "REAL_MEDIA_RESULT"
    assert captured["user_text"] == "调研并生成一张信息图"
    assert captured["output"] == "research complete"
