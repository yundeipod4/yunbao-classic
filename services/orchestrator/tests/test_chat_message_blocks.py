"""Canonical Runtime-to-Presentation message block contract tests."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path

import pytest

from src.chat_message_blocks import (
    attach_semantic_message_blocks,
    build_semantic_message_blocks,
    interaction_receipt_payload,
    message_prose_blocks,
    serialize_message_compatibility_aliases,
)


def test_prose_reader_preserves_source_order_and_ignores_non_prose() -> None:
    message = {"id": "m1", "text": "旧正文", "contentBlocks": [
        {"id": "b2", "seq": 2, "kind": "text", "text": "正文"},
        {"id": "t1", "seq": 3, "kind": "tool", "text": "工具协议"},
        {"id": "s1", "seq": 4, "kind": "system", "text": "隐藏材料"},
        {"id": "b1", "seq": 1, "kind": "answer", "text": "正文"},
        {"id": "n1", "seq": 5, "kind": "narration", "text": "执行过程"},
    ]}
    original = deepcopy(message)

    assert message_prose_blocks(message) == [
        {"id": "b2", "seq": 2, "kind": "text", "text": "正文"},
        {"id": "b1", "seq": 1, "kind": "answer", "text": "正文"},
        {"id": "n1", "seq": 5, "kind": "narration", "text": "执行过程"},
    ]
    assert message == original


@pytest.mark.parametrize("message, expected", [
    ({"text": "旧正文"}, [{"kind": "text", "text": "旧正文"}]),
    ({"role": "assistant", "content": "旧内容"},
     [{"kind": "text", "text": "旧内容"}]),
    ({"text": "", "contentBlocks": [{"kind": "tool", "text": "工具协议"}]}, []),
    ({"text": "旧正文", "contentBlocks": [{"kind": "answer", "text": ""}]},
     [{"kind": "answer", "text": ""}]),
])
def test_prose_reader_uses_legacy_only_when_canonical_prose_is_absent(
    message, expected,
) -> None:
    assert message_prose_blocks(message) == expected


def test_semantic_blocks_cover_runtime_entities_without_ui_card_kinds() -> None:
    fields = {
        "planCard": {"title": "Plan", "steps": ["One"], "status": "approved"},
        "questionCard": {
            "question": "Continue?",
            "options": [{"id": "yes", "label": "Yes"}],
            "status": "answered",
        },
        "todoList": [{"id": "todo-1", "content": "Audit", "status": "completed"}],
        "verificationReport": {
            "title": "Checks",
            "conclusion": "passed",
            "steps": [],
        },
        "diffSummary": {"title": "Diff", "files": []},
        "subtaskCards": [
            {"id": "subtask-1", "title": "Audit", "type": "explore", "status": "done"}
        ],
        "bgJob": {"id": "job-1", "command": "pytest", "title": "Tests", "status": "done"},
        "filesChanged": ["src/app.ts"],
    }

    blocks = build_semantic_message_blocks(
        message_id="message-1",
        content_blocks=[{"id": "answer-1", "kind": "text", "text": "Done"}],
        compatibility_fields=fields,
        lifecycle="sealed",
    )

    assert [block["kind"] for block in blocks] == [
        "text",
        "interaction-receipt",
        "interaction-receipt",
        "todo-receipt",
        "verification",
        "diff",
        "subtask",
        "background-job",
        "artifact-ref",
    ]
    assert [block["seq"] for block in blocks] == list(range(len(blocks)))
    assert all(block["lifecycle"] == "sealed" for block in blocks)
    assert all("card" not in str(block["kind"]).lower() for block in blocks)
    assert build_semantic_message_blocks(
        message_id="message-1",
        content_blocks=[{"id": "answer-1", "kind": "text", "text": "Done"}],
        compatibility_fields=fields,
        lifecycle="sealed",
    ) == blocks


def test_existing_canonical_entity_suppresses_legacy_alias_duplicate() -> None:
    canonical = {
        "id": "receipt-plan",
        "kind": "interaction-receipt",
        "interaction": "plan",
        "payload": {"title": "Plan", "steps": ["One"], "status": "approved"},
        "seq": 0,
        "lifecycle": "sealed",
    }

    blocks = build_semantic_message_blocks(
        message_id="message-2",
        content_blocks=[canonical],
        compatibility_fields={"planCard": canonical["payload"]},
        lifecycle="sealed",
    )

    assert blocks == [canonical]


def test_message_attachment_normalizes_runner_blocks_after_field_merge() -> None:
    message = attach_semantic_message_blocks(
        {
            "id": "message-3",
            "text": "",
            "contentBlocks": [
                {
                    "id": "tool-block:step-1",
                    "kind": "tool",
                    "toolStepId": "step-1",
                }
            ],
        },
        lifecycle="failed",
    )

    assert message["contentBlocks"] == [
        {
            "id": "tool-block:step-1",
            "seq": 0,
            "kind": "tool",
            "lifecycle": "failed",
            "toolStepId": "step-1",
        }
    ]


def test_canonical_message_drops_ui_card_alias_and_wire_serializer_restores_it() -> None:
    plan = {"title": "Plan", "steps": ["One"], "status": "pending"}

    message = attach_semantic_message_blocks(
        {"id": "message-4", "text": "", "planCard": plan},
        lifecycle="awaiting",
    )

    assert "planCard" not in message
    assert interaction_receipt_payload(message, interaction="plan") == plan
    assert serialize_message_compatibility_aliases(message)["planCard"] == plan


@pytest.mark.parametrize("canonical", [False, True])
def test_transport_repairs_known_stringified_plan_steps_without_changing_storage(
    canonical: bool,
) -> None:
    plan = {
        "title": "修订计划",
        "steps": [
            "{'content': '重写 workflow.md\\n保留引用', 'label': '改进澄清'}",
            "保留普通步骤",
            "{'example': '这是代码示例，不是损坏的步骤'}",
            "{'content': __import__('os').getcwd(), 'label': '不能执行'}",
        ],
        "stepComments": ["补充验证", "", "", ""],
        "status": "approved",
        "toolCallId": "plan-1",
    }
    message = {"id": "plan-message", "text": ""}
    if canonical:
        message["contentBlocks"] = [{
            "id": "receipt-plan", "seq": 4, "kind": "interaction-receipt",
            "interaction": "plan", "lifecycle": "sealed", "payload": plan,
        }]
    else:
        message["planCard"] = plan
    original = deepcopy(message)

    serialized = serialize_message_compatibility_aliases(message)

    expected = {**plan, "steps": ["重写 workflow.md\n保留引用", *plan["steps"][1:]]}
    assert serialized["planCard"] == expected
    if canonical:
        assert serialized["contentBlocks"] == [{
            **original["contentBlocks"][0], "payload": expected,
        }]
    assert message == original
    assert serialize_message_compatibility_aliases(serialized) == serialized


def test_canonical_payload_wins_over_stale_historical_alias() -> None:
    canonical = {"title": "Current", "steps": ["One"], "status": "approved"}
    message = {
        "id": "message-5",
        "planCard": {"title": "Stale", "status": "pending"},
        "contentBlocks": [
            {
                "id": "receipt-plan",
                "seq": 0,
                "kind": "interaction-receipt",
                "lifecycle": "sealed",
                "payload": canonical,
            }
        ],
    }

    assert interaction_receipt_payload(message, interaction="plan") == canonical
    assert serialize_message_compatibility_aliases(message)["planCard"] == canonical


def test_ui_card_aliases_exist_only_in_the_compatibility_owner() -> None:
    source_root = Path(__file__).parents[1] / "src"
    aliases = ("planCard", "questionCard", "todoList", "subtaskCards", "bgJob")
    offenders = []
    for path in source_root.rglob("*.py"):
        if path.name == "chat_message_blocks.py":
            continue
        source = path.read_text(encoding="utf-8")
        if any(alias in source for alias in aliases):
            offenders.append(path.relative_to(source_root).as_posix())

    assert offenders == []
    wire_source = (source_root / "chat_ws_events.py").read_text(encoding="utf-8")
    assert "serialize_message_compatibility_aliases" in wire_source
