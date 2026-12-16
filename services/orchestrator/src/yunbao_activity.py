"""工作台早报 / 回顾 —— 行为记忆消费端（port 自云宝 MorningBriefingService / PeriodicReviewService）。

架构（docs/ARCHITECTURE-STORAGE.md §1.5/§4-G，用户定：早报/意图保留 + 优化）：
- **采集**（沿用云宝）：内嵌桌宠 ActivityRecorder/UserIntentRecorder 写
  ``get_storage_dir()/companion/activity.sqlite``（工作台命名空间，零 ~/.ctyunpet）。
  读表：``app_usage_stats``（app 用时）/ ``user_intents``（屏幕关注/文档）。
- **话题**（工作台优化处按工作台机制调整）：云宝读 activity 的 ``user_questions``
  （对话在桌宠）；工作台对话在主窗口 → 改读工作台统一底座 ``memory.sqlite`` 最近对话。
- **蒸馏**（沿用云宝三级降维）：生成的早报写回 ``daily_journal``（schema 与桌宠
  ActivityStore 完全一致，date 主键一天一行）；回顾/周报只读蒸馏层不回查原始数据。

同步文件 I/O + LLM 调用，**调用方（main.py 端点）必须 asyncio.to_thread**。
"""

from __future__ import annotations

import json
import sqlite3
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any


def _activity_db_path() -> Path:
    from src.storage_helper import get_storage_dir

    return get_storage_dir() / "companion" / "activity.sqlite"


def _connect(readonly: bool = True) -> sqlite3.Connection:
    """连桌宠采集库。WAL 多进程并读安全；写 daily_journal 靠 busy timeout。"""
    db = _activity_db_path()
    if readonly:
        return sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=3)
    db.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db), timeout=3)
    # 与桌宠 ActivityStore 完全一致的 daily_journal schema（幂等）
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS daily_journal (
            date TEXT PRIMARY KEY,
            created_at REAL NOT NULL,
            summary_markdown TEXT NOT NULL,
            structured_json TEXT,
            backend TEXT
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_journal_date ON daily_journal(date)")
    return conn


# ── 采集数据收集（port collectData）────────────────────────────────────


def collect_briefing_data(target: date) -> dict[str, Any]:
    """收集某天的行为数据 + 工作台对话话题（早报原料）。库缺失/表缺失返回空原料。"""
    day = target.isoformat()
    stats: list[dict[str, Any]] = []
    focus: list[str] = []
    documents: list[str] = []
    if _activity_db_path().is_file():
        try:
            conn = _connect(readonly=True)
            try:
                rows = conn.execute(
                    """
                    SELECT app_name, total_seconds, session_count
                    FROM app_usage_stats WHERE date = ?
                    ORDER BY total_seconds DESC LIMIT 8
                    """,
                    (day,),
                ).fetchall()
                stats = [
                    {"app_name": r[0], "total_seconds": int(r[1]), "session_count": int(r[2])}
                    for r in rows
                ]
                # 屏幕关注（意图采样，默认关则为空）：app · 窗口 去重取样
                start = datetime.fromisoformat(day).timestamp()
                end = start + 86400
                irows = conn.execute(
                    """
                    SELECT DISTINCT app_name, window_title, document_path
                    FROM user_intents
                    WHERE timestamp >= ? AND timestamp < ? AND is_blacklisted = 0
                    ORDER BY timestamp DESC LIMIT 40
                    """,
                    (start, end),
                ).fetchall()
                seen: set[str] = set()
                for app, title, doc in irows:
                    label = " · ".join(x for x in (app, title) if x)
                    if label and label not in seen and len(focus) < 8:
                        seen.add(label)
                        focus.append(label)
                    # #61：已删除/挪走的文档不进早报（Path.is_file 校验）
                    if doc and doc not in documents and len(documents) < 6 and Path(doc).is_file():
                        documents.append(doc)
            finally:
                conn.close()
        except sqlite3.Error:
            pass

    # 工作台对话话题（云宝 user_questions 的工作台等价物：memory.sqlite 最近对话）
    topics: list[str] = []
    try:
        from src.memory_db import recent_conversations

        cutoff = datetime.fromisoformat(day).timestamp()
        for conv in recent_conversations(limit=30):
            if float(conv.get("updated_at") or 0) >= cutoff and len(topics) < 8:
                title = str(conv.get("title") or "").strip()
                if title and title not in topics:
                    topics.append(title)
    except Exception:  # noqa: BLE001 — 话题只是增益，缺了不挡早报
        pass

    # #61：近 7 天 app 用量参考（对比语境——"比平时晚/久"这类话有据可依）
    week: list[dict[str, Any]] = []
    if _activity_db_path().is_file():
        try:
            conn = _connect(readonly=True)
            try:
                week_start = (target - timedelta(days=7)).isoformat()
                wrows = conn.execute(
                    """
                    SELECT app_name, SUM(total_seconds) AS total
                    FROM app_usage_stats WHERE date >= ? AND date < ?
                    GROUP BY app_name ORDER BY total DESC LIMIT 5
                    """,
                    (week_start, day),
                ).fetchall()
                week = [{"app_name": r[0], "total_seconds": int(r[1] or 0)} for r in wrows]
            finally:
                conn.close()
        except sqlite3.Error:
            pass

    return {
        "date": day,
        "stats": stats,
        "focus": focus,
        "documents": documents,
        "topics": topics,
        "week": week,
    }


def _has_material(data: dict[str, Any]) -> bool:
    return bool(data["stats"] or data["focus"] or data["topics"])


# ── 提示词（port 云宝 buildPrompt 温暖口吻）───────────────────────────


def build_briefing_prompt(data: dict[str, Any]) -> str:
    lines: list[str] = [
        "# 角色",
        "你是用户桌面上一只可爱的小云宝，也是最懂他的伙伴。现在基于他昨天的电脑活动，跟他温温地聊一聊「昨天过得怎么样」，并自然地把今天接上。",
        "",
        "## 口吻（最重要）",
        "- 温暖、自然、像朋友，不油腻不夸张。",
        "- **绝不要像系统在报数据，更不要像监工。** 真正找出对 TA 有用的点。",
        "- 第二人称「你」。**不要只盯工作**：他昨天忙到很晚、在某件事上耗了很久、或者今天可以松口气……这些关心都可以聊。",
        "- markdown 格式，篇幅适中（约 250-450 字）。别长篇大论、别把下面的数据原样复述出来。",
        "",
        "## 结构（灵活参考，不必死板套用）",
        "1. 一句暖暖的问候",
        "2. 昨天你大概在忙些什么 —— 综合活动和关注的主题，提炼成「我懂你」的话，别照搬窗口标题或原话",
        "3. 如果有看起来还没收尾的事，**用很软的语气**提一句。**绝对不要武断断定他『没做完』**，只是温柔地问一句。",
        "4. 基于昨天，温柔地建议今天可以做的 1-2 件小事；或者就鼓励他轻松一点",
        "5. 一句暖心收尾",
        "",
        f"## 你昨天观察到的数据（{data['date']}）",
        "",
    ]
    if data["stats"]:
        lines.append(f"### 用了哪些 App（Top {min(5, len(data['stats']))}）")
        for s in data["stats"][:5]:
            h, m = s["total_seconds"] // 3600, (s["total_seconds"] % 3600) // 60
            lines.append(f"- {s['app_name']}：{f'{h}h{m}m' if h else f'{m}m'}，{s['session_count']} 次会话")
        lines.append("")
    if data["focus"]:
        lines.append("### 在屏幕上具体关注的（app · 窗口）")
        lines.extend(f"- {f[:80]}" for f in data["focus"])
        lines.append("")
    if data["documents"]:
        lines.append("### 昨天碰过的文档（完整路径）")
        lines.extend(f"- {p}" for p in data["documents"])
        lines.append("")
        lines.append(
            "> 想让用户一键打开某几份文档时：在早报**末尾**加一个 ```docs 围栏，"
            "每行一个上面给出的完整路径（最多 4 个）；**正文里绝不要出现任何文件路径**，"
            "只用自然语言提文件名。不值得提就不加 docs 围栏。"
        )
        lines.append("")
    if data.get("week"):
        lines.append("### 近 7 天参考（对比用，别复述）")
        for w in data["week"]:
            h, m = w["total_seconds"] // 3600, (w["total_seconds"] % 3600) // 60
            lines.append(f"- {w['app_name']}：7 天共 {f'{h}h{m}m' if h else f'{m}m'}")
        lines.append("")
    if data["topics"]:
        lines.append("### 在工作台聊过的话题")
        lines.extend(f"- {t[:60]}" for t in data["topics"])
        lines.append("")
    lines.append("现在请写这份早报（直接输出正文，不要任何解释）：")
    return "\n".join(lines)


# ── 早报（蒸馏层写回 daily_journal）──────────────────────────────────


def get_briefing(force: bool = False) -> dict[str, Any]:
    """今日早报：daily_journal 已有今天的且非 force → 直接回缓存；否则收集→LLM→写回。"""
    today = date.today().isoformat()
    if not force and _activity_db_path().is_file():
        try:
            conn = _connect(readonly=True)
            try:
                row = conn.execute(
                    "SELECT summary_markdown, created_at, backend FROM daily_journal WHERE date = ?",
                    (today,),
                ).fetchone()
            finally:
                conn.close()
            if row:
                return {"date": today, "summary": row[0], "cached": True, "generated_at": row[1]}
        except sqlite3.Error:
            pass

    yesterday = date.today() - timedelta(days=1)
    data = collect_briefing_data(yesterday)
    if not _has_material(data):
        raise ValueError("昨天还没有可回顾的活动数据（桌宠活动采集刚启用时需要积累一天）")

    from src.yunbao_artifacts import _llm_complete

    summary = _llm_complete(build_briefing_prompt(data)).strip()
    if not summary:
        raise ValueError("早报生成为空，请稍后重试")

    conn = _connect(readonly=False)
    try:
        conn.execute(
            """
            INSERT INTO daily_journal(date, created_at, summary_markdown, structured_json, backend)
            VALUES (?, ?, ?, ?, 'workstation')
            ON CONFLICT(date) DO UPDATE SET
              created_at=excluded.created_at,
              summary_markdown=excluded.summary_markdown,
              structured_json=excluded.structured_json,
              backend=excluded.backend
            """,
            (today, time.time(), summary, json.dumps(data, ensure_ascii=False)),
        )
        conn.commit()
    finally:
        conn.close()
    return {"date": today, "summary": summary, "cached": False, "generated_at": time.time()}


# ── 回顾（只读蒸馏层，port PeriodicReviewService）─────────────────────


def recent_journals(limit: int = 14) -> list[dict[str, Any]]:
    if not _activity_db_path().is_file():
        return []
    try:
        conn = _connect(readonly=True)
        try:
            rows = conn.execute(
                "SELECT date, summary_markdown, created_at FROM daily_journal ORDER BY date DESC LIMIT ?",
                (max(1, min(limit, 60)),),
            ).fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return []
    return [{"date": r[0], "summary": r[1], "created_at": r[2]} for r in rows]


def generate_review(days: int = 7) -> str:
    """这阵子的回顾：读最近 N 天 daily_journal 蒸馏层 → LLM 温柔总结（不落库，即时呈现）。"""
    journals = recent_journals(limit=max(2, min(days, 30)))
    if not journals:
        raise ValueError("还没有积累的日报可回顾——先生成几天早报吧")
    parts = [
        "# 角色",
        "你是用户桌面上一只可爱的小云宝。下面是最近几天的每日回顾存档，请把这阵子串起来，写一段温柔的阶段回顾：节奏怎么样、主要在忙什么主线、有没有值得肯定的坚持、接下来可以怎么安排。",
        "第二人称「你」，markdown，300 字左右，别报数据腔。",
        "",
    ]
    for j in reversed(journals):
        parts.append(f"## {j['date']}\n{j['summary'][:800]}\n")
    parts.append("现在请写这段阶段回顾（直接输出正文）：")

    from src.yunbao_artifacts import _llm_complete

    review = _llm_complete("\n".join(parts)).strip()
    if not review:
        raise ValueError("回顾生成为空，请稍后重试")
    return review
