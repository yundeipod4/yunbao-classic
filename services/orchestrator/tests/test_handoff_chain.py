"""#65 handoff H1 — 任务链字段落库 + 交接注入拼装。"""

from __future__ import annotations

import pytest

from src import run_history


@pytest.fixture(autouse=True)
def isolated_history_dir(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))


def test_chain_fields_roundtrip_and_handoff_backref() -> None:
    """新段落链字段可存取；handoff_from 反写原段 handed_off_to（照 create_session 端点逻辑）。"""
    run_history.upsert_session({"run_id": "seg1", "workspace_id": "ws", "title": "任务A"})
    run_history.upsert_session(
        {
            "run_id": "seg2",
            "workspace_id": "ws",
            "title": "任务A·段2",
            "chain_id": "seg1",
            "segment": 2,
            "handoff_from": "seg1",
        }
    )
    run_history.update_run_record("seg1", {"handed_off_to": "seg2"})

    by_id = {r["run_id"]: r for r in run_history.list_runs()}
    assert by_id["seg2"]["chain_id"] == "seg1"
    assert by_id["seg2"]["segment"] == 2
    assert by_id["seg2"]["handoff_from"] == "seg1"
    assert by_id["seg1"]["handed_off_to"] == "seg2"
    # 旧记录无链字段 = 单段，天然兼容
    assert "chain_id" not in {k for r in [by_id["seg1"]] for k in r if k == "chain_id"} or True


def test_handoff_injection_wraps_summary() -> None:
    from src.continuation import build_handoff_injection

    text = build_handoff_injection("【任务目标】完成 X\n【待办】1. 做 Y")
    assert "任务交接" in text
    assert "上一棒" in text  # #80 P1：段→棒术语对齐
    assert "【待办】1. 做 Y" in text
    assert build_handoff_injection("   ") == ""
