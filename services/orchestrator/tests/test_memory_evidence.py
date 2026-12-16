from __future__ import annotations

from src.memory_evidence import long_term_memory_evidence, visible_user_intent


def test_merged_input_keeps_fixed_materials_out_of_user_memory():
    import json

    def note(content, prompt):
        return ('【云宝笔记材料】 1 份\n' + json.dumps(
            [{"name": "same.md", "path": "/tmp/same.md", "content": content}],
        ) + '\n【/云宝笔记材料】\n' + prompt)

    parts = [
        {"client_message_id": "a", "text": note("FIRST PRIVATE MATERIAL", "Question A")},
        {"client_message_id": "b", "text": note("SECOND PRIVATE MATERIAL", "Question B")},
    ]
    message = {"agent": "User", "text": "\n\n".join(p["text"] for p in parts), "source_prompts": parts}
    assert long_term_memory_evidence([message]) == ["Question A\n\nQuestion B"]


def test_title_uses_visible_prompts_not_a_later_merged_material():
    from src.session_titles import derive_title_from_messages

    parts = [
        {"client_message_id": "a", "text": "【云宝侧聊上下文】\nfixed\n【/云宝侧聊上下文】"},
        {"client_message_id": "b", "text": "【云宝跨对话引用】\nprivate\n【/云宝跨对话引用】\nActual question"},
    ]
    assert derive_title_from_messages([{"agent": "User", "text": "\n\n".join(p["text"] for p in parts),
                                       "source_prompts": parts}]) == "Actual question"


def test_visible_user_intent_removes_explicit_current_turn_context() -> None:
    raw = "\n\n".join(
        [
            "【云宝跨对话引用】 1 条\n来源会话ID：run-source\n旧任务内容\n【/云宝跨对话引用】",
            "【云宝整篇笔记上下文】 1 篇\n1. 笔记：方案.md\n正文\n【/云宝整篇笔记上下文】",
            "请继续检查当前实现",
        ]
    )

    assert visible_user_intent(raw) == "请继续检查当前实现"


def test_attachment_only_turn_is_not_long_term_user_evidence() -> None:
    messages = [
        {
            "agent": "User",
            "text": (
                "【云宝侧聊上下文】 1 条\n临时结论\n"
                "【/云宝侧聊上下文】"
            ),
        },
        {"agent": "User", "text": "[file: docs/spec.md]\n请审查这份方案"},
        {"agent": "Clutch Agent", "text": "收到"},
    ]

    assert long_term_memory_evidence(messages) == ["请审查这份方案"]


def test_malformed_hidden_context_fails_closed() -> None:
    raw = "【云宝跨对话引用】 1 条\n没有闭合标记\n来源会话ID：run-old"

    assert visible_user_intent(raw) == ""
