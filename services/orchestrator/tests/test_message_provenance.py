from __future__ import annotations

from src.message_provenance import (
    is_compaction_summary_message,
    is_failed_chat_message,
    is_legacy_operational_message,
)


def test_compaction_provenance_prefers_explicit_origin_with_legacy_fallback() -> None:
    assert is_compaction_summary_message(
        {
            "id": "summary-current",
            "agent": "System",
            "text": "摘要",
            "metadata": {"origin": {"kind": "compaction_summary"}},
        }
    )
    assert is_compaction_summary_message(
        {
            "id": "system_digest_old",
            "agent": "System",
            "text": "旧摘要",
        }
    )
    assert not is_compaction_summary_message(
        {
            "id": "assistant-badge",
            "agent": "云宝助手",
            "text": "不是摘要",
            "badgeText": "COMPACTION",
        }
    )


def test_legacy_operational_message_requires_old_monitor_transport_shape() -> None:
    job = {
        "id": "job-1",
        "command": "pnpm test",
        "title": "pnpm test",
        "status": "done",
    }
    assert is_legacy_operational_message(
        {
            "id": "monitor-1",
            "agent": "Monitor",
            "text": "[Monitor] Background job finished: pnpm test",
            "bgJob": job,
        }
    )
    assert not is_legacy_operational_message(
        {
            "id": "monitor-content",
            "agent": "Monitor",
            "text": "The job produced a report.",
            "bgJob": job,
        }
    )


def test_failed_message_contains_badge_fallback_at_provenance_boundary() -> None:
    assert is_failed_chat_message({"status": "FAILED"})
    assert is_failed_chat_message({"badgeText": "NEEDS REVIEW"})
    assert not is_failed_chat_message({"status": "COMPLETED"})
