"""#46 早报/回顾：采集读取 + 蒸馏写回 daily_journal + 缓存 + 回顾。"""

from __future__ import annotations

import importlib
import sqlite3
import time
from datetime import date, datetime, timedelta

import pytest

from src import yunbao_activity as ya


class _FakeRouter:
    def complete(self, prompt: str) -> str:  # noqa: ARG002
        return "早上好呀～昨天你主要在打磨工作台，今天记得歇口气。"


@pytest.fixture()
def activity_env(tmp_path, monkeypatch):
    """临时工作台存储 + 预置桌宠采集库（app_usage_stats/user_intents 用桌宠 schema）。"""
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    importlib.reload(ya)
    import src.models_config as mc

    monkeypatch.setattr(mc, "get_router", lambda: _FakeRouter())

    db = tmp_path / "companion" / "activity.sqlite"
    db.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db))
    conn.execute(
        """CREATE TABLE app_usage_stats (date TEXT NOT NULL, app_bundle_id TEXT NOT NULL,
           app_name TEXT NOT NULL, total_seconds INTEGER NOT NULL, session_count INTEGER NOT NULL,
           keyboard_events INTEGER DEFAULT 0, mouse_clicks INTEGER DEFAULT 0,
           PRIMARY KEY (date, app_bundle_id))"""
    )
    conn.execute(
        """CREATE TABLE user_intents (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp REAL NOT NULL,
           trigger_type TEXT NOT NULL, app_bundle_id TEXT, app_name TEXT, window_title TEXT,
           safari_url TEXT, ocr_text TEXT, ocr_text_compressed BLOB, screen_hash TEXT,
           followed_up INTEGER DEFAULT 0, is_blacklisted INTEGER DEFAULT 0, document_path TEXT)"""
    )
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    conn.execute(
        "INSERT INTO app_usage_stats VALUES (?, 'com.ghostty', 'Ghostty', 5400, 12, 0, 0)",
        (yesterday,),
    )
    # #61：documents 采集有 Path.is_file 校验——夹具造一个真实存在的文档
    doc_file = tmp_path / "arch.md"
    doc_file.write_text("# arch")
    ts = datetime.fromisoformat(yesterday).timestamp() + 3600
    conn.execute(
        "INSERT INTO user_intents(timestamp, trigger_type, app_name, window_title, document_path)"
        " VALUES (?, 'enter', 'VS Code', '工作台架构文档', ?)",
        (ts, str(doc_file)),
    )
    conn.commit()
    conn.close()
    return tmp_path


def test_collect_reads_pet_collector(activity_env) -> None:
    data = ya.collect_briefing_data(date.today() - timedelta(days=1))
    assert data["stats"][0]["app_name"] == "Ghostty"
    assert any("VS Code" in f for f in data["focus"])
    assert len(data["documents"]) == 1 and data["documents"][0].endswith("arch.md")


def test_briefing_generates_and_caches(activity_env) -> None:
    first = ya.get_briefing()
    assert first["cached"] is False and "早上好" in first["summary"]
    # 蒸馏层已落 daily_journal → 第二次直接缓存
    second = ya.get_briefing()
    assert second["cached"] is True and second["summary"] == first["summary"]
    # force 重新生成
    assert ya.get_briefing(force=True)["cached"] is False


def test_briefing_without_material_raises(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    importlib.reload(ya)
    with pytest.raises(ValueError):
        ya.get_briefing()


def test_review_reads_journal_layer(activity_env) -> None:
    ya.get_briefing()  # 先产一份日报
    # 再补一天，凑回顾原料
    conn = ya._connect(readonly=False)
    conn.execute(
        "INSERT OR REPLACE INTO daily_journal VALUES (?, ?, '昨天在收尾云图。', NULL, 'workstation')",
        ((date.today() - timedelta(days=1)).isoformat(), time.time()),
    )
    conn.commit()
    conn.close()
    assert ya.recent_journals(limit=5) and len(ya.recent_journals(limit=5)) == 2
    assert "早上好" in ya.generate_review(days=7) or ya.generate_review(days=7)
