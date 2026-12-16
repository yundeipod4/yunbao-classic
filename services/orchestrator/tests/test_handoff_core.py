"""handoff_core（#80 P1 交接统一引擎层）单元测试：六节 schema/解析/渲染/兼容/三源适配器。"""

from __future__ import annotations

import pytest

from src import handoff_core as hc


@pytest.fixture()
def mock_router(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """get_router 打桩：记录 prompt，返回固定六节输出。"""
    prompts: list[str] = []

    class _Router:
        def complete(self, prompt: str, *, model_id: str | None = None) -> str:
            prompts.append(prompt)
            return (
                "【任务目标与要求】做一个登录页\n"
                "【任务计划】先设计后实现\n"
                "【进度（已完成/进行中）】设计稿已出，实现进行中\n"
                "【工程上下文（文件/命令/约定/环境）】改了 a.py，跑过 pytest\n"
                "【关键结论与约定】用 JWT\n"
                "【注意事项与坑】别动 main.py"
            )

    monkeypatch.setattr("src.models_config.get_router", lambda: _Router(), raising=False)
    return prompts


class TestSchemaRoundTrip:
    def test_package_json_round_trip(self) -> None:
        pkg = hc.new_package(
            kind="chat", run_id="run_1", chain_id="run_0", segment=2, from_run="run_0",
            engine_from="opencode", engine_to="zcode",
        )
        pkg.summary["goal_and_requirements"] = "目标X"
        pkg.refs["handoff_file"] = ".clutch/handoffs/x.md"
        raw = pkg.to_json()
        back = hc.HandoffPackage.from_json(raw)
        assert back is not None
        assert back.id == pkg.id
        assert back.summary["goal_and_requirements"] == "目标X"
        assert back.chain.chain_id == "run_0"
        assert back.chain.segment == 2
        assert back.chain.engine_to == "zcode"
        assert back.refs["handoff_file"] == ".clutch/handoffs/x.md"

    def test_from_json_rejects_garbage(self) -> None:
        assert hc.HandoffPackage.from_json("not json") is None
        assert hc.HandoffPackage.from_json('{"no_summary": 1}') is None
        assert hc.HandoffPackage.from_json("") is None

    def test_coerce_package_legacy_text(self) -> None:
        """旧五节纯文本 → goal_and_requirements 原样保留（用户手改版保真）。"""
        legacy = "【任务目标】做X\n【已完成】Y\n【待办】1. Z"
        pkg = hc.coerce_package(legacy)
        assert pkg is not None
        assert pkg.summary["goal_and_requirements"] == legacy
        assert pkg.summary["plan"] == ""
        assert hc.coerce_package("") is None
        assert hc.coerce_package("   ") is None

    def test_coerce_package_json(self) -> None:
        pkg = hc.new_package(kind="chat", run_id="r")
        pkg.summary["cautions"] = "坑"
        back = hc.coerce_package(pkg.to_json())
        assert back is not None and back.summary["cautions"] == "坑"


def test_chat_render_reads_canonical_process_and_answer_once() -> None:
    messages = [
        {"agent": "User", "text": "核对结果"},
        {"agent": "Assistant", "text": "旧回答", "contentBlocks": [
            {"id": "n1", "kind": "narration", "text": "执行检查"},
            {"id": "s1", "kind": "thinking", "text": "内部思考"},
            {"id": "t1", "kind": "tool", "text": "工具协议"},
            {"id": "b1", "kind": "answer", "text": "修订回答"},
        ]},
        {"role": "assistant", "content": "兼容旧内容"},
    ]

    assert hc._render_messages(messages) == (
        "用户：核对结果\nAssistant：执行检查\n修订回答\nassistant：兼容旧内容"
    )


class TestParseSixSections:
    def test_full_six(self) -> None:
        text = (
            "【任务目标与要求】目标\n【任务计划】计划\n【进度（已完成/进行中）】进度\n"
            "【工程上下文（文件/命令/约定/环境）】工程\n【关键结论与约定】结论\n【注意事项与坑】坑"
        )
        s = hc.parse_six_sections(text)
        assert s == {
            "goal_and_requirements": "目标",
            "plan": "计划",
            "progress": "进度",
            "engineering": "工程",
            "conclusions": "结论",
            "cautions": "坑",
        }

    def test_tolerance_variants(self) -> None:
        """LLM 输出容忍：简写标题/全角括号/冒号。"""
        text = "【任务目标】目标【进度】进度【工程上下文】工程【注意事项】：注意"
        s = hc.parse_six_sections(text)
        assert s["goal_and_requirements"] == "目标"
        assert s["progress"] == "进度"
        assert s["engineering"] == "工程"
        assert s["cautions"] == "注意"

    def test_prefix_match(self) -> None:
        text = "【任务目标与要求（要求一致）】目标"
        s = hc.parse_six_sections(text)
        assert s["goal_and_requirements"] == "目标"

    def test_fallback_single_body(self) -> None:
        """无标题单块 → goal 节兜底。"""
        s = hc.parse_six_sections("一段没有标题的摘要正文")
        assert s["goal_and_requirements"] == "一段没有标题的摘要正文"
        assert s["plan"] == ""

    def test_empty(self) -> None:
        assert hc.parse_six_sections("") == {key: "" for key in hc.SECTION_KEYS}


class TestRender:
    def _pkg(self) -> hc.HandoffPackage:
        pkg = hc.new_package(kind="chat", run_id="run_1")
        pkg.summary.update(
            {
                "goal_and_requirements": "目标",
                "plan": "计划",
                "progress": "进度",
                "engineering": "工程",
                "conclusions": "结论",
                "cautions": "坑",
            }
        )
        return pkg

    def test_render_summary_text_skips_empty(self) -> None:
        pkg = self._pkg()
        pkg.summary["plan"] = ""
        text = hc.render_summary_text(pkg)
        assert "【任务目标与要求】目标" in text
        assert "任务计划" not in text
        assert "【注意事项与坑】坑" in text

    def test_render_injection_block_anchors(self) -> None:
        pkg = self._pkg()
        block = hc.render_injection_block(pkg)
        assert block.startswith("# 任务交接")
        assert "## 任务目标与要求" in block
        assert "## 工程上下文（文件/命令/约定/环境）" in block
        # 六节标题锚点全部在（防 compact 早期丢弃的结构化标题）
        for key in hc.SECTION_KEYS:
            assert hc.SECTION_TITLES[key] in block


class TestSummarizeSixSections:
    def test_llm_path(self, mock_router: list[str]) -> None:
        s = hc.summarize_six_sections("用户：做登录页\n助手：好", title="登录页任务")
        assert s["goal_and_requirements"] == "做一个登录页"
        assert s["engineering"] == "改了 a.py，跑过 pytest"
        assert mock_router and "登录页任务" in mock_router[0]
        assert "【任务目标与要求】" in mock_router[0]

    def test_hint_in_prompt(self, mock_router: list[str]) -> None:
        hc.summarize_six_sections("x", title="t", handoff_hint="本任务将交接给 zcode 继续执行。")
        assert "zcode" in mock_router[0]

    def test_long_chat_keeps_goal_and_late_correction_with_real_prompt_cap(self, mock_router):
        raw = "原目标：保留安装验收\n" + "常规中段执行\n" * 4000 + "末尾纠偏：自动回归不代表安装通过"
        refs = "显式选材：中段用户确认不得删除未解项"
        hc.summarize_six_sections(raw, title="长任务", reference_text=refs)
        prompt = mock_router[0]
        assert len(prompt) <= hc._SUMMARY_INPUT_MAX
        assert refs in prompt and "原目标：保留安装验收" in prompt
        assert prompt.endswith("末尾纠偏：自动回归不代表安装通过")
        assert "中段未纳入" in prompt

    @pytest.mark.parametrize("size", [11900, hc._SUMMARY_INPUT_MAX])
    def test_selected_material_must_leave_room_for_wrapper_and_raw(self, mock_router, size):
        from src.task_notes import TaskNoteError

        with pytest.raises(TaskNoteError, match="交接选材"):
            hc.summarize_six_sections("原任务", title="长任务", reference_text="选" * size)
        assert mock_router == []

    def test_llm_failure_fallback(self, monkeypatch: pytest.MonkeyPatch) -> None:
        class _BadRouter:
            def complete(self, prompt: str, *, model_id: str | None = None) -> str:
                raise RuntimeError("boom")

        monkeypatch.setattr("src.models_config.get_router", lambda: _BadRouter(), raising=False)
        s = hc.summarize_six_sections("用户：" + "很长的对话" * 100, title="t")
        assert s["goal_and_requirements"]  # 兜底非空
        assert s["plan"] == ""

    def test_empty_source(self) -> None:
        assert hc.summarize_six_sections("", title="t") == {key: "" for key in hc.SECTION_KEYS}


class TestChatAdapter:
    def test_package_from_chat(self, monkeypatch: pytest.MonkeyPatch, mock_router: list[str]) -> None:
        monkeypatch.setattr(
            "src.memory_db.load_conversation",
            lambda run_id: {
                "title": "任务A",
                "messages": [
                    {"agent": "User", "text": "做登录页"},
                    {"agent": "助手", "text": "已完成设计"},
                ],
            },
            raising=False,
        )
        pkg = hc.package_from_chat(
            "run_1", chain_id="run_0", segment=2, from_run="run_0", engine_to="zcode"
        )
        assert pkg is not None
        assert pkg.source.kind == "chat"
        assert pkg.source.run_id == "run_1"
        assert pkg.chain.chain_id == "run_0"
        assert pkg.chain.segment == 2
        assert pkg.summary["goal_and_requirements"] == "做一个登录页"
        assert pkg.refs["full_json_run"] == "run_1"
        # prompt 里带了对话全文与交接 hint
        assert "做登录页" in mock_router[0]
        assert "zcode" in mock_router[0]

    def test_package_from_chat_missing(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr("src.memory_db.load_conversation", lambda run_id: None, raising=False)
        assert hc.package_from_chat("ghost") is None

    def test_package_from_chat_extra_context(
        self, monkeypatch: pytest.MonkeyPatch, mock_router: list[str]
    ) -> None:
        """终端混合源：extra_context（PTY 清洗文本）并入 prompt（2.1 双源合并）。"""
        monkeypatch.setattr(
            "src.memory_db.load_conversation",
            lambda run_id: {"title": "t", "messages": [{"agent": "User", "text": "hi"}]},
            raising=False,
        )
        hc.package_from_chat("r", extra_context="npm test passed")
        assert "终端执行记录" in mock_router[0]
        assert "npm test passed" in mock_router[0]


class TestTerminalAdapter:
    def test_package_from_terminal(self, mock_router: list[str]) -> None:
        transcripts = [
            {"agent": "opencode", "transcript": "━━━━━\n$ pytest\n10 passed\n切换模式 ctrl+p"},
        ]
        pkg = hc.package_from_terminal(
            transcripts,
            sources_label="opencode",
            target="zcode",
            task_focus="跑测试",
            chat_history="用户：帮我跑下测试",
        )
        assert pkg.source.kind == "terminal"
        assert pkg.chain.engine_to == "zcode"
        prompt = mock_router[0]
        assert "10 passed" in prompt  # 清洗后正文进 prompt
        assert "切换模式" not in prompt  # TUI 噪声被滤
        assert "帮我跑下测试" in prompt  # chat 历史双源并入

    def test_package_from_terminal_empty(self, mock_router: list[str]) -> None:
        pkg = hc.package_from_terminal(None, sources_label="a", target="b")
        assert pkg.summary == {key: "" for key in hc.SECTION_KEYS}
        assert not mock_router  # 空源不调 LLM


class TestWorkflowAdapter:
    def test_package_from_workflow_node(self, mock_router: list[str]) -> None:
        pkg = hc.package_from_workflow_node(
            "node_b",
            "节点B产出：接口文档",
            upstream_outputs={"node_a": "节点A产出：需求"},
            engine_to="node_c",
        )
        assert pkg.source.kind == "workflow_node"
        assert pkg.source.node_id == "node_b"
        prompt = mock_router[0]
        assert "节点A产出：需求" in prompt
        assert "节点B产出：接口文档" in prompt
