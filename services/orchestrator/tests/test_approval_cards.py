"""Structured approval payloads adapted from upstream ApprovalCard."""

from __future__ import annotations

import pytest

from src.approval_cards import tool_approval_card
from src.chat_message_blocks import interaction_receipt_payload
from src.chat_runner import _approval_pause_message


@pytest.mark.parametrize(
    ("tool_name", "func_args", "expected_kind"),
    [
        (
            "clutch-tools__apply_patch",
            {"patch": "*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** End Patch"},
            "diff",
        ),
        ("clutch-tools__run_terminal_cmd", {"command": "pnpm test"}, "shell"),
        ("local-fs__write_file", {"path": "report.md", "content": "# Report"}, "file"),
        (
            "local-fs__move_file",
            {"source": "draft.md", "destination": "final.md"},
            "fileop",
        ),
        ("clutch-tools__web_fetch", {"url": "https://example.com", "method": "GET"}, "url"),
        ("clutch-tools__web_search", {"query": "current weather", "scope": "web"}, "search"),
        (
            "clutch-tools__delegate_subtask",
            {"type": "explore", "title": "Audit timeline", "prompt": "Inspect ownership"},
            "invocation",
        ),
        (
            "clutch-tools__todo_write",
            {"todos": [{"content": "Verify UI", "status": "in_progress"}]},
            "todo",
        ),
        ("vendor__custom_action", {"target": "runtime"}, "generic"),
    ],
)
def test_tool_approval_card_projects_every_upstream_kind(
    tool_name: str,
    func_args: dict[str, object],
    expected_kind: str,
) -> None:
    card = tool_approval_card(
        {
            "tool_call_id": f"{expected_kind}-1",
            "func_name": tool_name,
            "func_args": func_args,
        }
    )

    assert card is not None
    assert card["kind"] == expected_kind
    assert card["status"] == "pending"
    assert card["toolCallId"] == f"{expected_kind}-1"


def test_plan_pause_seals_plan_review_kind_without_losing_steps() -> None:
    message = _approval_pause_message(
        {
            "kind": "plan",
            "tool_call_id": "plan-1",
            "func_name": "clutch-tools__propose_plan",
            "func_args": {
                "title": "同步消息流",
                "steps": ["补测试", "迁结构"],
                "summary": "保持唯一状态所有者",
            },
        },
        "云宝助手",
    )

    assert message is not None
    card = interaction_receipt_payload(message, interaction="plan")
    assert card is not None
    assert card["kind"] == "plan_review"
    assert card["toolCallId"] == "plan-1"
    assert card["steps"] == ["补测试", "迁结构"]
    assert card["summary"] == "保持唯一状态所有者"
    assert "planCard" not in message
