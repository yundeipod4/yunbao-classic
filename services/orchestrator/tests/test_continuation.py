"""#30 阶段③ @接续：自适应上下文构建（短对话全文 / 长对话 LLM 摘要 / 不存在返回空）。"""

from __future__ import annotations

import pytest


@pytest.fixture()
def _env(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    from src import continuation, memory_db

    return continuation, memory_db


def test_short_conversation_injected_as_full_text(_env):
    continuation, memory_db = _env
    memory_db.mirror_run(
        {
            "run_id": "c1",
            "messages": [
                {"agent": "User", "text": "帮我部署 Redis"},
                {"agent": "云宝助手", "text": "好的，用天翼云 CCE"},
            ],
        }
    )
    ctx = continuation.build_continuation_context("c1")
    assert "接续的历史对话" in ctx
    assert "帮我部署 Redis" in ctx  # 短对话全文注入
    assert "用户：" in ctx


def test_long_conversation_uses_llm_summary(_env, monkeypatch):
    continuation, memory_db = _env
    long_text = "这是很长的历史内容。" * 500  # > 3000 字 → 走摘要
    memory_db.mirror_run({"run_id": "c2", "messages": [{"agent": "User", "text": long_text}]})

    called: list[str] = []

    class _FakeRouter:
        def complete(self, prompt, **kwargs):
            called.append(prompt)
            return "摘要：用户在讨论一个长话题"

    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    ctx = continuation.build_continuation_context("c2")
    assert len(called) == 1  # 长对话走 LLM 摘要
    assert "摘要：用户在讨论一个长话题" in ctx


def test_missing_conversation_returns_empty(_env):
    continuation, _ = _env
    assert continuation.build_continuation_context("nope") == ""


def test_continuation_includes_blocks_only_prose_from_durable_history(_env):
    continuation, memory_db = _env
    memory_db.mirror_run({
        "run_id": "canonical", "messages": [
            {"id": "u1", "agent": "User", "text": "核对结果"},
            {"id": "a1", "agent": "Assistant", "text": "", "contentBlocks": [
                {"id": "n1", "kind": "narration", "text": "执行检查"},
                {"id": "s1", "kind": "thinking", "text": "内部思考"},
                {"id": "b1", "kind": "answer", "text": "原始回答"},
            ]},
        ],
    })

    context = continuation.build_continuation_context("canonical")

    assert "Assistant：执行检查\n原始回答" in context
    assert context.count("原始回答") == 1
    assert "内部思考" not in context


def test_note_companion_cannot_be_injected_into_a_task(_env):
    continuation, memory_db = _env
    from src import run_history

    run_history.upsert_session(
        {
            "run_id": "note-private",
            "title": "笔记陪写",
            "conversation_scope": "note_companion",
            "is_notes": True,
            "open": True,
        }
    )
    memory_db.mirror_run(
        {
            "run_id": "note-private",
            "messages": [{"agent": "User", "text": "只属于笔记的私有讨论"}],
        }
    )

    assert continuation.build_continuation_context("note-private") == ""
