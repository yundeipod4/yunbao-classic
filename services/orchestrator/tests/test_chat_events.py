"""Chat event builder tests."""

from __future__ import annotations

from datetime import datetime
from unittest.mock import patch
from zoneinfo import ZoneInfo

from src.chat_events import chat_message, chat_time


def test_chat_time_matches_terminal_timezone() -> None:
    fixed = datetime(2026, 6, 26, 17, 13, 9, tzinfo=ZoneInfo("Asia/Shanghai"))
    with patch("src.terminal_logs.datetime") as mock_dt:
        mock_dt.now.return_value = fixed
        assert chat_time() == "17:13"


def test_chat_message_carries_runtime_and_background_evidence() -> None:
    from src.chat_events import chat_message

    payload = chat_message(
        "Builder",
        "done",
        runtime_engine="Claude CLI",
        raw_output="raw shell",
        output_events=[{"type": "result", "content": "done"}],
        bg_job={"id": "job-1", "status": "completed"},
    )

    assert payload["runtimeEngine"] == "Claude CLI"
    assert payload["rawOutput"] == "raw shell"
    assert payload["outputEvents"] == [{"type": "result", "content": "done"}]
    assert "bgJob" not in payload
    assert payload["contentBlocks"] == [
        {
            "id": f"block:{payload['id']}:answer",
            "seq": 0,
            "kind": "answer",
            "lifecycle": "sealed",
            "text": "done",
        },
        {
            "id": f"block:{payload['id']}:background-job",
            "seq": 1,
            "kind": "background-job",
            "lifecycle": "sealed",
            "payload": {"id": "job-1", "status": "completed"},
        }
    ]


def test_chat_message_does_not_own_frontend_agent_avatars() -> None:
    payload = chat_message("Builder", "done")

    assert "avatar" not in payload


def test_chat_message_includes_china_time() -> None:
    fixed = datetime(2026, 6, 26, 9, 13, 0, tzinfo=ZoneInfo("Asia/Shanghai"))
    with patch("src.terminal_logs.datetime") as mock_dt:
        mock_dt.now.return_value = fixed
        payload = chat_message("The Artist", "![img](https://example.com/a.png)")
    assert payload["time"] == "09:13"
    assert payload["agent"] == "The Artist"


def test_chat_message_sanitizes_binary_payload() -> None:
    binary_payload = (
        "PK\x03\x04\x14\x08\x08\x00\x00\x00\x00!\xadM\x02\x00"
        "\x00\x00\x00\x00\x10\x00\x00\x00docProps/app.xmlM\x8eMOj\x93\x10..."
    )

    payload = chat_message("Builder", binary_payload)
    assert payload["text"] != binary_payload
    assert payload["text"] == "[该回复包含二进制附件内容，已自动阻断显示，请查看附件或重新生成可读文案。]"
