"""云宝定制（#30 记忆融合 · 阶段①）· port 自云宝 ConversationHistoryStore.swift。

工作台**统一记忆底座** ``sessions/memory.sqlite`` —— 对话的**永久归档库**，区别于 clutch 的
per-run JSON 工作集（后者放大小/并发免锁/dev-prod 隔离，是短期态；本库是长期态）。

- **mirror-on-commit**：``_commit_run_state`` 单收口在此镜像落库（幂等，实际镜像内容未变则跳过）。
- 支撑后续阶段：云图（``all_for_graph``）/ 全文搜索（``body_lower``）/ 回访计数（``open_count``）/
  @接续（读 ``full_json`` 摘要）。这些是 JSON 工作集给不了的（索引查询/单行 UPDATE/归档不删）。
- 关键词走现成的 :func:`src.yunbao_data._top_keywords`（零依赖中英分词）。

**独立-维护**：工作台自建、port 自云宝跨语言设计，不引入 clutch 原生、不碰 ``com.ctyun.pet``。
镜像失败一律静默吞异常——**记忆绝不影响主对话**。
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import sqlite3
import time
from pathlib import Path
from typing import Any

from src.chat_message_blocks import message_prose_blocks

logger = logging.getLogger(__name__)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS conversations (
    id            TEXT PRIMARY KEY,
    title         TEXT    NOT NULL DEFAULT '',
    workspace_id  TEXT    NOT NULL DEFAULT '',
    created_at    REAL    NOT NULL DEFAULT 0,
    updated_at    REAL    NOT NULL DEFAULT 0,
    message_count INTEGER NOT NULL DEFAULT 0,
    preview       TEXT    NOT NULL DEFAULT '',
    body          TEXT    NOT NULL DEFAULT '',
    body_lower    TEXT    NOT NULL DEFAULT '',
    title_lower   TEXT    NOT NULL DEFAULT '',
    keywords      TEXT    NOT NULL DEFAULT '',
    full_json     TEXT    NOT NULL DEFAULT '',
    open_count    INTEGER NOT NULL DEFAULT 0,
    last_opened_at REAL,
    archived      INTEGER NOT NULL DEFAULT 0,
    sig           TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_conv_updated ON conversations(updated_at);
"""

_MESSAGE_QUOTE_BLOCK_RE = re.compile(
    r"【云宝跨对话引用】(?P<body>[\s\S]*?)【/云宝跨对话引用】"
)
_MESSAGE_QUOTE_SOURCE_ID_RE = re.compile(r"来源会话ID：(?P<run_id>[^\s】]+)")


def _reference_source_ids(body: str) -> list[str]:
    source_ids: list[str] = []
    for block in _MESSAGE_QUOTE_BLOCK_RE.finditer(body or ""):
        source_ids.extend(
            match.group("run_id").strip()
            for match in _MESSAGE_QUOTE_SOURCE_ID_RE.finditer(block.group("body"))
            if match.group("run_id").strip()
        )
    return source_ids


def _db_path() -> Path:
    from src.session_paths import sessions_data_dir

    directory = sessions_data_dir()
    directory.mkdir(parents=True, exist_ok=True)
    return directory / "memory.sqlite"


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(_db_path()))
    conn.executescript(_SCHEMA)
    # #59/#44：旧库兼容迁移——starred（星标恒入云图）+ mode（引擎上色，为 #53 Swift 图谱铺路）
    # P4：title_manual（手动改名 sticky 位）——置位后镜像不再用消息派生名覆盖
    for ddl in (
        "ALTER TABLE conversations ADD COLUMN starred INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE conversations ADD COLUMN mode TEXT NOT NULL DEFAULT 'chat'",
        "ALTER TABLE conversations ADD COLUMN title_manual INTEGER NOT NULL DEFAULT 0",
    ):
        try:
            conn.execute(ddl)
        except sqlite3.OperationalError:
            pass  # 列已存在
    return conn


def _note_companion_run_ids() -> set[str]:
    """IDs that must never appear in task continuation/history surfaces."""
    try:
        from src.run_history import is_note_companion_record, list_runs

        return {
            str(record.get("run_id") or "")
            for record in list_runs()
            if is_note_companion_record(record)
            and str(record.get("run_id") or "").strip()
        }
    except Exception:
        return set()


def _derive_title(messages: list[dict[str, Any]], state: dict[str, Any]) -> str:
    from src.session_titles import clean_title_fragment, derive_title_from_messages

    explicit = str(state.get("title") or "").strip()
    if candidate := clean_title_fragment(explicit):
        return candidate[:80]
    return derive_title_from_messages(messages, limit=80) or "对话"


def _current_workspace_id(state: dict[str, Any]) -> str:
    wid = str(state.get("workspace_id") or "").strip()
    if wid:
        return wid
    run_id = str(state.get("run_id") or "").strip()
    if run_id:
        try:
            from src.run_history import list_runs

            record = next(
                (
                    row
                    for row in list_runs()
                    if str(row.get("run_id") or "").strip() == run_id
                ),
                None,
            )
            record_workspace_id = str((record or {}).get("workspace_id") or "").strip()
            if record_workspace_id:
                return record_workspace_id
        except Exception:
            pass
    try:
        from src.workspace import get_workspace

        ws = get_workspace() or {}
        return str(ws.get("id") or ws.get("workspace_id") or "").strip()
    except Exception:
        return ""


def _message_identity(message: dict[str, Any]) -> str:
    for key in ("id", "message_id"):
        value = str(message.get(key) or "").strip()
        if value:
            return f"{key}:{value}"
    stable = json.dumps(message, ensure_ascii=False, sort_keys=True)
    return f"sha256:{hashlib.sha256(stable.encode('utf-8')).hexdigest()}"


def _preserve_disjoint_recovered_messages(
    stored_json: str,
    incoming: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], bool]:
    """Keep a recovered archive when a reused run starts a disjoint timeline.

    Normal append, rewind and explicit message deletion all retain at least one
    message identity and continue to use the incoming canonical state. A fully
    disjoint list under the same run id is a recovery/collision boundary: using
    the short state as an UPSERT would irreversibly replace durable history.
    """
    try:
        payload = json.loads(stored_json or "{}")
        stored = [
            dict(message)
            for message in payload.get("messages", [])
            if isinstance(message, dict)
        ]
    except (TypeError, ValueError):
        return incoming, False
    if not stored or not incoming:
        return incoming, False

    stored_ids = {_message_identity(message) for message in stored}
    incoming_ids = {_message_identity(message) for message in incoming}
    if not stored_ids.isdisjoint(incoming_ids):
        return incoming, False

    merged = list(stored)
    seen = set(stored_ids)
    for message in incoming:
        identity = _message_identity(message)
        if identity in seen:
            continue
        merged.append(message)
        seen.add(identity)
    return merged, True


def mirror_run(state: dict[str, Any]) -> None:
    """把一个 run 的对话镜像进 memory.sqlite（实际内容未变即跳过）。失败静默。"""
    try:
        run_id = str(state.get("run_id") or "").strip()
        if not run_id:
            return
        if run_id in _note_companion_run_ids():
            # Notes collaboration is a disposable, private context domain. It
            # must not enter the durable task-memory database at all; removing
            # an older row also heals data written by previous versions.
            delete_conversation(run_id)
            return
        # 云宝对齐（ConversationHistoryStore.mirror guard）：正在流式输出（status=running）
        # 先不镜像，等结束翻 idle 再写最终态——避免流式中每次 commit 重复镜像/写半截态。
        if str(state.get("status") or "").strip().lower() == "running":
            return
        messages = [m for m in (state.get("messages") or []) if isinstance(m, dict)]
        # 云宝对齐：必须含 user 消息才镜像（无用户消息的空壳/纯系统态不进库）。
        if not any(str(m.get("agent") or "") == "User" for m in messages):
            return
        workspace_id = _current_workspace_id(state)
        # #59：引擎 mode（direct_api/claude_code/codex…）——云图节点上色 + #53 Swift 图谱数据
        mode = str(state.get("engine_mode") or "chat").strip() or "chat"

        conn = _connect()
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                """SELECT created_at, title, title_manual, full_json, workspace_id,
                          message_count, preview, body, body_lower, title_lower,
                          keywords, mode FROM conversations WHERE id=?""",
                (run_id,),
            ).fetchone()
            messages, preserved_history = _preserve_disjoint_recovered_messages(
                str(row["full_json"] or "") if row else "",
                messages,
            )
            # Search indexes visible prose; the full archive keeps every source
            # block and tool result for later scoped evidence lookup.
            texts = [
                str(block.get("text") or "")
                for message in messages
                for block in message_prose_blocks(message)
            ]
            body = "\n".join(text for text in texts if text.strip())
            if not body.strip():
                return  # 只镜像有实质内容的对话

            title = (
                str(row["title"] or "").strip()
                if row and (
                    row["title_manual"]
                    or (preserved_history and str(row["title"] or "").strip())
                )
                else _derive_title(messages, state)
            )
            msg_count = len(messages)

            from src.yunbao_data import _top_keywords

            keywords = " ".join(_top_keywords(body, limit=8))
            full_json = json.dumps(
                {"run_id": run_id, "messages": messages},
                ensure_ascii=False,
                sort_keys=True,
            )
            projection = {
                "title": title,
                "workspace_id": workspace_id,
                "message_count": msg_count,
                "preview": body[:120],
                "body": body,
                "body_lower": body.lower(),
                "title_lower": title.lower(),
                "keywords": keywords,
                "full_json": full_json,
                "mode": mode,
            }
            if row and all(row[key] == value for key, value in projection.items()):
                return
            updated_at = time.time()
            created_at = float(row["created_at"]) if row else updated_at
            conn.execute(
                """
                INSERT INTO conversations
                    (id, title, workspace_id, created_at, updated_at, message_count,
                     preview, body, body_lower, title_lower, keywords, full_json, mode)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    title=CASE WHEN conversations.title_manual=1 THEN conversations.title ELSE excluded.title END,
                    title_lower=CASE WHEN conversations.title_manual=1 THEN conversations.title_lower ELSE excluded.title_lower END,
                    workspace_id=excluded.workspace_id,
                    updated_at=excluded.updated_at, message_count=excluded.message_count,
                    preview=excluded.preview, body=excluded.body, body_lower=excluded.body_lower,
                    keywords=excluded.keywords,
                    full_json=excluded.full_json, mode=excluded.mode
                """,
                (
                    run_id,
                    title,
                    workspace_id,
                    created_at,
                    updated_at,
                    msg_count,
                    body[:120],
                    body,
                    body.lower(),
                    title.lower(),
                    keywords,
                    full_json,
                    mode,
                ),
            )
            conn.commit()
        finally:
            conn.close()
    except Exception:
        pass  # 记忆镜像绝不影响主对话（呼应「联动失败不阻断」原则）


_backfilled = False


def backfill_from_history() -> int:
    """一次性把 run 历史里已有对话补镜像进 memory.sqlite（幂等）。

    mirror-on-commit 只捕获**新** commit；#30 之前产生的、或未再 commit 的历史对话不在库里
    → 云图初见几乎为空（用户报 Image#28 看不到节点，虽侧栏有对话）。本函数遍历 run 历史补齐，
    mirror_run 比较实际内容，重复回填不更新未变化的记录。返回尝试镜像的条数；失败静默。
    """
    try:
        from src.run_history import list_runs
        from src.run_state_store import RunStateReadError, load_run_state

        count = 0
        for record in list_runs():
            rid = str(record.get("run_id") or "").strip()
            if not rid:
                continue
            try:
                state = load_run_state(rid)
            except RunStateReadError:
                logger.warning("Skipping unreadable session in memory backfill: %s", rid, exc_info=True)
                continue
            if state is None:
                continue
            mirror_run(dict(state))  # 内容未变即跳过；guard 过滤空壳/无 user 消息
            count += 1
        return count
    except Exception:
        return 0


def remap_workspace_ids(id_map: dict[str, str]) -> int:
    """Remap durable conversation workspace references in one transaction."""
    if not id_map:
        return 0
    db = _db_path()
    if not db.is_file():
        return 0
    conn = sqlite3.connect(str(db))
    try:
        changed = 0
        for old_id, new_id in id_map.items():
            cursor = conn.execute(
                "UPDATE conversations SET workspace_id=? WHERE workspace_id=?",
                (new_id, old_id),
            )
            changed += max(0, int(cursor.rowcount))
        conn.commit()
        return changed
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def reconcile_workspace_bindings(records: list[dict[str, Any]]) -> int:
    """Make durable conversation rows follow their authoritative run records."""
    db = _db_path()
    if not db.is_file():
        return 0
    bindings = [
        (
            str(record.get("workspace_id") or "").strip(),
            str(record.get("run_id") or "").strip(),
        )
        for record in records
        if str(record.get("workspace_id") or "").strip()
        and str(record.get("run_id") or "").strip()
    ]
    if not bindings:
        return 0
    conn = sqlite3.connect(str(db))
    try:
        changed = 0
        for workspace_id, run_id in bindings:
            cursor = conn.execute(
                "UPDATE conversations SET workspace_id=? WHERE id=? AND workspace_id<>?",
                (workspace_id, run_id, workspace_id),
            )
            changed += max(0, int(cursor.rowcount))
        conn.commit()
        return changed
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _ensure_backfilled() -> None:
    """进程内首次读图前补齐历史镜像（只跑一次；失败不重试、不阻断读图）。"""
    global _backfilled
    if _backfilled:
        return
    _backfilled = True  # 先置位：失败也不重试，避免每次读图都全量遍历
    backfill_from_history()


def _sweep_orphans() -> int:
    """存量孤儿点清扫（Image#216 追问）：memory.sqlite 有镜像但 run_history 已删的 id 批量清除。

    背景：delete_conversation 只清「本端点之后」的新删除；上轮之前删的会话镜像残留成
    云图上点开报错的孤儿点。mirror_run 不会复活它们（mirror 只随活跃 run 的 commit 触发）。
    graph_conversations 每次读图前对账一次——一次清扫，终身免疫。失败静默返回 0。
    """
    try:
        from src.run_history import list_runs

        live_ids = {str(r.get("run_id") or "") for r in list_runs() if r.get("run_id")}
        if not live_ids:
            # 空 history 不做判据（异常/测试环境误清风险）——宁可留孤儿不可误删
            return 0
        conn = _connect()
        try:
            mem_ids = [
                row[0]
                for row in conn.execute("SELECT id FROM conversations").fetchall()
            ]
            orphans = [mid for mid in mem_ids if mid not in live_ids]
            if not orphans:
                return 0
            conn.executemany(
                "DELETE FROM conversations WHERE id=?", [(o,) for o in orphans]
            )
            conn.commit()
            return len(orphans)
        finally:
            conn.close()
    except Exception:
        return 0


def graph_conversations(limit: int = 150, since_days: int = 90) -> dict[str, Any]:
    """云图数据（#30 阶段②）——读工作台**统一底座** memory.sqlite。

    结构对齐 :func:`src.yunbao_data.graph_conversations`（前端零改）：
    - nodes：对话（id/title/mode/kind/created_at/updated_at/message_count/preview/starred/keywords/open_count）
    - topic_edges：两对话共享关键词 ≥3（先剔高文档频泛词）才连，权重=共享数——绝不瞎连。

    数据源从 ``~/.ctyunpet``（标准版云宝）切到本库 = 工作台记忆独立（桌宠历史不导入，只收工作台对话）。
    只读打开，缺库返回空图，读取异常由云图接口呈现。``open_count`` 已随本库回访计数落地。
    """
    from src.yunbao_data import _top_keywords

    _ensure_backfilled()  # 首次读图补齐历史对话镜像（修「侧栏有对话但云图空」）
    _sweep_orphans()  # Image#216：清存量孤儿（memory 有镜像但会话已删）——云图点开不再报错
    db = _db_path()
    if not db.is_file():
        return {"conversations": [], "topic_edges": [], "edges": []}
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=3)
    try:
        # #59：时间窗（云宝 周/月/季/全部 4 档，默认近 90 天）——since_days<=0 = 全部
        where = "archived = 0"
        params: list[Any] = []
        excluded = sorted(_note_companion_run_ids())
        if excluded:
            where += f" AND id NOT IN ({','.join('?' for _ in excluded)})"
            params.extend(excluded)
        if since_days > 0:
            where += " AND updated_at >= ?"
            params.append(time.time() - since_days * 86400)
        rows = conn.execute(
            f"""
            SELECT id, title, created_at, updated_at, message_count,
                   COALESCE(preview, ''), COALESCE(body, ''), open_count,
                   COALESCE(starred, 0), COALESCE(mode, 'chat')
            FROM conversations
            WHERE {where}
            ORDER BY updated_at DESC
            LIMIT 600
            """,
            params,
        ).fetchall()
    finally:
        conn.close()

    body_by_id = {str(row[0]): str(row[6] or "") for row in rows}

    conversations = [
        {
            "id": row[0],
            "title": row[1],
            "mode": row[9] or "chat",  # #59：引擎上色（direct_api/claude_code/codex…）
            "kind": "chat",
            "created_at": row[2],
            "updated_at": row[3],
            "message_count": row[4],
            "preview": row[5][:120],
            "starred": bool(row[8]),
            "keywords": _top_keywords(f"{row[1]}\n{row[6]}"),
            "open_count": row[7],
        }
        for row in rows
    ]

    # #59：显著度截断（对齐云宝 NebulaLayout.salience 三信号预截断：新鲜度/深度/回访；
    # cluster 项在布局层才可得故不参与预截断）——top-N + 加星恒入，替代"按最近硬切"。
    if len(conversations) > limit:
        now = time.time()
        span = max(1.0, now - min(float(c["updated_at"] or now) for c in conversations))

        def _salience(c: dict[str, Any]) -> float:
            rec = 1.0 - (now - float(c["updated_at"] or now)) / span
            depth = min(1.0, float(c["message_count"] or 0) / 20.0)
            revisit = min(1.0, float(c["open_count"] or 0) / 3.0)
            return 0.40 * rec + 0.24 * depth + 0.36 * revisit

        starred_convs = [c for c in conversations if c["starred"]]
        rest = sorted(
            (c for c in conversations if not c["starred"]), key=_salience, reverse=True
        )[: max(0, limit - len(starred_convs))]
        keep_ids = {c["id"] for c in starred_convs} | {c["id"] for c in rest}
        conversations = [c for c in conversations if c["id"] in keep_ids]

    # H2 存储配套（用户原则：功能必须与底层存储机制关联）：链字段从 run_history 主真源
    # join 进云图数据——不冗余存副本，谱系可视化/未来 #53 Swift 图谱直接可用。
    by_id: dict[str, dict[str, Any]] = {}
    try:
        from src.run_history import list_runs

        by_id = {
            str(record.get("run_id")): record
            for record in list_runs()
            if str(record.get("run_id") or "").strip()
        }
        for c in conversations:
            rec = by_id.get(c["id"]) or {}
            if rec.get("chain_id"):
                c["chain_id"] = rec["chain_id"]
                c["segment"] = rec.get("segment") or 1
            if rec.get("handoff_from"):
                c["handoff_from"] = rec["handoff_from"]
            if rec.get("branch_of"):
                c["branch_of"] = rec["branch_of"]
    except Exception:
        pass

    # 话题连线（同 yunbao_data 逻辑）：先按文档频率剔「口头禅」泛词（>30% 对话出现的无区分度），
    # 再取共享 ≥3 才连，避免全图糊成一团。
    kw_sets = [set(c["keywords"]) for c in conversations]
    doc_freq: dict[str, int] = {}
    for kws in kw_sets:
        for kw in kws:
            doc_freq[kw] = doc_freq.get(kw, 0) + 1
    df_cap = max(3, int(len(conversations) * 0.3))
    link_sets = [{kw for kw in kws if doc_freq[kw] <= df_cap} for kws in kw_sets]

    topic_edges: list[dict[str, Any]] = []
    for i in range(len(conversations)):
        if not link_sets[i]:
            continue
        for j in range(i + 1, len(conversations)):
            shared = len(link_sets[i] & link_sets[j])
            if shared >= 3:
                topic_edges.append(
                    {
                        "from": conversations[i]["id"],
                        "to": conversations[j]["id"],
                        "weight": shared,
                    }
                )

    edges: list[dict[str, Any]] = [{**edge, "kind": "topic"} for edge in topic_edges]
    node_ids = {str(conversation["id"]) for conversation in conversations}
    for target_id in sorted(node_ids):
        record = by_id.get(target_id) or {}
        handoff_from = str(record.get("handoff_from") or "").strip()
        branch_of = str(record.get("branch_of") or "").strip()
        if handoff_from in node_ids:
            edges.append(
                {
                    "from": handoff_from,
                    "to": target_id,
                    "kind": "handoff",
                    "weight": 1,
                }
            )
        if branch_of in node_ids:
            edges.append(
                {
                    "from": branch_of,
                    "to": target_id,
                    "kind": "branch",
                    "weight": 1,
                }
            )

    reference_counts: dict[tuple[str, str], int] = {}
    for target_id in sorted(node_ids):
        for source_id in _reference_source_ids(body_by_id.get(target_id, "")):
            if source_id not in node_ids or source_id == target_id:
                continue
            key = (source_id, target_id)
            reference_counts[key] = reference_counts.get(key, 0) + 1
    edges.extend(
        {
            "from": source_id,
            "to": target_id,
            "kind": "reference",
            "weight": weight,
        }
        for (source_id, target_id), weight in sorted(reference_counts.items())
    )
    return {
        "conversations": conversations,
        "topic_edges": topic_edges,
        "edges": edges,
    }


def load_conversation(run_id: str) -> dict[str, Any] | None:
    """按 id 读回整段对话（full_json → messages）。给 #30③ @接续用。失败返回 None。"""
    try:
        rid = str(run_id or "").strip()
        if not rid:
            return None
        db = _db_path()
        if not db.is_file():
            return None
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=3)
        try:
            row = conn.execute(
                "SELECT title, full_json, message_count, updated_at FROM conversations WHERE id=?",
                (rid,),
            ).fetchone()
        finally:
            conn.close()
        if not row:
            return None
        try:
            data = json.loads(row[1]) if row[1] else {}
        except Exception:
            data = {}
        messages = data.get("messages") if isinstance(data, dict) else None
        return {
            "run_id": rid,
            "title": row[0],
            "messages": messages if isinstance(messages, list) else [],
            "message_count": row[2],
            "updated_at": row[3],
        }
    except Exception:
        return None


def recent_conversations(limit: int = 50) -> list[dict[str, Any]]:
    """最近对话列表（id/title/preview/updated_at/message_count）——给 @接续选择器用。"""
    try:
        db = _db_path()
        if not db.is_file():
            return []
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=3)
        excluded = sorted(_note_companion_run_ids())
        excluded_clause = (
            f" AND id NOT IN ({','.join('?' for _ in excluded)})" if excluded else ""
        )
        try:
            rows = conn.execute(
                f"""
                SELECT id, title, COALESCE(preview, ''), updated_at, message_count
                FROM conversations WHERE archived = 0{excluded_clause}
                ORDER BY updated_at DESC LIMIT ?
                """,
                [*excluded, limit],
            ).fetchall()
        finally:
            conn.close()
        return [
            {
                "run_id": r[0],
                "title": r[1],
                "preview": r[2][:120],
                "updated_at": r[3],
                "message_count": r[4],
            }
            for r in rows
        ]
    except sqlite3.Error:
        return []


def recent_conversations_for_workspace(
    workspace_id: str,
    limit: int = 8,
) -> list[dict[str, Any]]:
    """Return bounded archive metadata for exactly one project workspace."""
    scoped_id = str(workspace_id or "").strip()
    if not scoped_id:
        return []
    try:
        db = _db_path()
        if not db.is_file():
            return []
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=3)
        excluded = sorted(_note_companion_run_ids())
        excluded_clause = (
            f" AND id NOT IN ({','.join('?' for _ in excluded)})" if excluded else ""
        )
        try:
            rows = conn.execute(
                f"""
                SELECT id, title, workspace_id, COALESCE(preview, ''),
                       updated_at, message_count
                FROM conversations
                WHERE archived = 0 AND workspace_id = ?{excluded_clause}
                ORDER BY updated_at DESC LIMIT ?
                """,
                [scoped_id, *excluded, max(1, min(int(limit), 50))],
            ).fetchall()
        finally:
            conn.close()
        return [
            {
                "run_id": row[0],
                "title": row[1],
                "workspace_id": row[2],
                "preview": str(row[3] or "")[:240],
                "updated_at": row[4],
                "message_count": row[5],
            }
            for row in rows
        ]
    except (sqlite3.Error, TypeError, ValueError):
        return []


def search(query: str, limit: int = 50) -> list[dict[str, Any]]:
    """#44 全文搜索——port 自云宝 ConversationHistoryStore.search 语义：

    多词 tokens 任一命中即入选（OR），排序=标题命中数 desc → 总命中词数 desc → updated_at desc；
    LIKE 通配符转义（%_\\），大小写不敏感走预小写化的 title_lower/body_lower。失败静默返回空。
    """
    raw = str(query or "").strip()
    if not raw:
        return []
    terms = [t.lower() for t in raw.split() if t.strip()] or [raw.lower()]
    try:
        db = _db_path()
        if not db.is_file():
            return []

        def _like(term: str) -> str:
            escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            return f"%{escaped}%"

        n = len(terms)
        title_hits = " + ".join(
            f"(CASE WHEN title_lower LIKE ?{i} ESCAPE '\\' THEN 1 ELSE 0 END)"
            for i in range(1, n + 1)
        )
        match_count = " + ".join(
            f"(CASE WHEN title_lower LIKE ?{i} ESCAPE '\\' OR body_lower LIKE ?{i} ESCAPE '\\' THEN 1 ELSE 0 END)"
            for i in range(1, n + 1)
        )
        where = " OR ".join(
            f"title_lower LIKE ?{i} ESCAPE '\\' OR body_lower LIKE ?{i} ESCAPE '\\'"
            for i in range(1, n + 1)
        )
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=3)
        excluded = sorted(_note_companion_run_ids())
        excluded_clause = (
            f" AND id NOT IN ({','.join('?' for _ in excluded)})" if excluded else ""
        )
        try:
            rows = conn.execute(
                f"""
                SELECT id, title, COALESCE(preview, ''), updated_at, message_count,
                       ({title_hits}) AS t_hits, ({match_count}) AS m_count
                FROM conversations
                WHERE archived = 0 AND ({where}){excluded_clause}
                ORDER BY t_hits DESC, m_count DESC, updated_at DESC
                LIMIT ?{n + len(excluded) + 1}
                """,
                [_like(t) for t in terms] + excluded + [limit],
            ).fetchall()
        finally:
            conn.close()
        return [
            {
                "run_id": r[0],
                "title": r[1],
                "preview": r[2][:120],
                "updated_at": r[3],
                "message_count": r[4],
            }
            for r in rows
        ]
    except sqlite3.Error:
        return []


def bump_open_count(run_id: str) -> None:
    """回访计数 +1（显著度金标准信号，阶段②云图用）。失败静默。"""
    try:
        rid = str(run_id or "").strip()
        if not rid:
            return
        conn = _connect()
        try:
            conn.execute(
                "UPDATE conversations SET open_count=open_count+1, last_opened_at=? WHERE id=?",
                (time.time(), rid),
            )
            conn.commit()
        finally:
            conn.close()
    except Exception:
        pass


def set_title(run_id: str, title: str) -> None:
    """P4 关联缺口修（#72 遗漏面）：会话重命名同步进永久底座——云图/@接续/搜索跟着显新名。

    此前 rename 只改 history.json record，memory.sqlite 标题仍是消息派生旧名（archive 有
    set_archived 双写先例，rename 漏了）。title_lower 一并更新保搜索命中。失败静默。
    """
    try:
        rid = str(run_id or "").strip()
        clean = str(title or "").strip()
        if not rid or not clean:
            return
        conn = _connect()
        try:
            conn.execute(
                "UPDATE conversations SET title=?, title_lower=?, title_manual=1 WHERE id=?",
                (clean, clean.lower(), rid),
            )
            conn.commit()
        finally:
            conn.close()
    except Exception:
        pass


def set_starred(run_id: str, starred: bool) -> bool:
    """星标由用户主动写入，提交完成后才回执。与后台镜像的容错边界分开。"""
    conn = _connect()
    try:
        cursor = conn.execute(
            "UPDATE conversations SET starred=? WHERE id=?",
            (int(starred), run_id),
        )
        conn.commit()
        return cursor.rowcount == 1
    finally:
        conn.close()


def set_archived(run_id: str, archived: bool) -> None:
    """归档/取消归档（#51，沿用云宝 setArchived 语义：云图/最近列表按 archived=0 过滤，
    数据永久保留可恢复）。失败静默——run_history 的 archived 标记是主真源。"""
    try:
        rid = str(run_id or "").strip()
        if not rid:
            return
        conn = _connect()
        try:
            conn.execute(
                "UPDATE conversations SET archived=? WHERE id=?",
                (1 if archived else 0, rid),
            )
            conn.commit()
        finally:
            conn.close()
    except Exception:
        pass


def delete_conversation(run_id: str) -> None:
    """删除会话镜像行（Image#216）：会话删除后云图/@接续/搜索同步消失。

    语义拍板：memory.sqlite 镜像行存在的唯一目的是「点回原会话」——原会话都删了，
    镜像留着的唯一效果是云图上漂一个点开报错的孤儿点。删除=彻底（镜像行同删），
    与 run_history.delete_session 同调用点。失败静默——record 删除是主真源已成功。
    """
    try:
        rid = str(run_id or "").strip()
        if not rid:
            return
        conn = _connect()
        try:
            conn.execute("DELETE FROM conversations WHERE id=?", (rid,))
            conn.commit()
        finally:
            conn.close()
    except Exception:
        pass
