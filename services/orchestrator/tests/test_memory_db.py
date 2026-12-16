"""memory_db 阶段①（#30 记忆融合 · mirror-on-commit）单测：落库 / 幂等 / 增量 / 回访 / 空对话跳过。"""

from __future__ import annotations

import sqlite3
from copy import deepcopy

import pytest


@pytest.fixture()
def _isolated_db(tmp_path, monkeypatch):
    """把记忆库隔离到临时目录（CLUTCH_RUN_HISTORY_DIR 覆盖 sessions/ 根）。"""
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    from src import memory_db

    memory_db._backfilled = False  # 复位一次性回填标志，避免测试间污染
    return memory_db


def _rows(memory_db):
    conn = sqlite3.connect(str(memory_db._db_path()))
    try:
        return conn.execute(
            "SELECT id, title, message_count, open_count, body_lower FROM conversations"
        ).fetchall()
    except sqlite3.OperationalError:
        return []  # mirror_run 对空对话/无 run_id 正确跳过 → 表未建即视为 0 行
    finally:
        conn.close()


def test_backfill_isolates_unreadable_session_and_keeps_healthy_mirrors(_isolated_db, monkeypatch, caplog):
    from src.run_state_store import _state_path, save_run_state
    from src.state import initial_state
    records = [{"run_id": name} for name in ("healthy-before", "bad", "healthy-after")]
    monkeypatch.setattr("src.run_history.list_runs", lambda: records)
    for record in records:
        state = initial_state(record["run_id"])
        state["messages"] = [{"id": "u", "agent": "User", "text": "preserve"}]
        save_run_state(state)
    path = _state_path("bad")
    path.write_text("{broken")
    assert _isolated_db.backfill_from_history() == 2
    assert {row[0] for row in _rows(_isolated_db)} == {"healthy-before", "healthy-after"}
    assert "bad" in caplog.text
    assert path.read_text() == "{broken"


def test_mirror_inserts_conversation(_isolated_db):
    memory_db = _isolated_db
    memory_db.mirror_run(
        {
            "run_id": "run_A",
            "messages": [
                {"agent": "User", "text": "帮我查最便宜的 GPU 开发机"},
                {"agent": "云宝助手", "text": "好，我看看各区 GPU 规格和价格"},
            ],
        }
    )
    rows = _rows(memory_db)
    assert len(rows) == 1
    assert rows[0][0] == "run_A"
    assert rows[0][2] == 2
    assert "gpu" in rows[0][4]  # body_lower 小写化


def test_mirror_is_idempotent(_isolated_db, monkeypatch):
    from types import SimpleNamespace

    memory_db = _isolated_db
    clock = SimpleNamespace(time=lambda: 100.0)
    monkeypatch.setattr(memory_db, "time", clock)
    state = {
        "run_id": "run_A",
        "messages": [{"id": "u1", "agent": "User", "text": "你好"}],
    }
    memory_db.mirror_run(state)
    clock.time = lambda: 200.0
    # JSON property order is not a content change and must not bump recency.
    state["messages"][0] = {"text": "你好", "agent": "User", "id": "u1"}
    memory_db.mirror_run(state)
    assert len(_rows(memory_db)) == 1
    assert memory_db.load_conversation("run_A")["updated_at"] == 100.0


def test_mirror_updates_on_new_message(_isolated_db):
    memory_db = _isolated_db
    base = [{"agent": "User", "text": "部署 Redis"}]
    memory_db.mirror_run({"run_id": "run_A", "messages": base})
    memory_db.mirror_run(
        {"run_id": "run_A", "messages": base + [{"agent": "User", "text": "只要广州区"}]}
    )
    rows = _rows(memory_db)
    assert len(rows) == 1 and rows[0][2] == 2


def test_mirror_indexes_canonical_answer_and_equal_length_revision(_isolated_db):
    memory_db = _isolated_db
    state = {"run_id": "canonical", "messages": [
        {"id": "u1", "agent": "User", "text": "核对结果"},
        {"id": "a1", "agent": "Assistant", "text": "", "contentBlocks": [
            {"id": "b1", "seq": 0, "kind": "answer", "text": "原始回答"},
        ]},
    ]}
    original = deepcopy(state)
    memory_db.mirror_run(state)
    assert [hit["run_id"] for hit in memory_db.search("原始回答")] == ["canonical"]
    assert state == original

    state["messages"][1]["contentBlocks"][0]["text"] = "修订回答"
    memory_db.mirror_run(state)

    assert memory_db.search("原始回答") == []
    assert [hit["run_id"] for hit in memory_db.search("修订回答")] == ["canonical"]
    assert memory_db.load_conversation("canonical")["messages"] == state["messages"]


def test_mirror_preserves_same_length_prose_edits_and_tool_enrichment(_isolated_db):
    memory_db = _isolated_db
    state = {"run_id": "enrichment", "messages": [
        {"id": "u1", "agent": "User", "text": "核对结果"},
        {"id": "a1", "agent": "Assistant", "text": "原始回答", "contentBlocks": [
            {"id": "v1", "seq": 0, "kind": "verification",
             "payload": {"conclusion": "pending"}},
        ]},
    ]}
    memory_db.mirror_run(state)
    state["messages"][1]["text"] = "修订回答"
    memory_db.mirror_run(state)
    assert memory_db.load_conversation("enrichment")["messages"] == state["messages"]

    state["messages"][1]["contentBlocks"][0]["payload"]["conclusion"] = "passed"
    memory_db.mirror_run(state)

    assert memory_db.load_conversation("enrichment")["messages"] == state["messages"]


def test_mirror_updates_metadata_without_losing_manual_title(_isolated_db):
    memory_db = _isolated_db
    state = {
        "run_id": "metadata", "workspace_id": "ws_a", "engine_mode": "direct_api",
        "messages": [{"id": "u1", "agent": "User", "text": "核对结果"}],
    }
    memory_db.mirror_run(state)
    memory_db.set_title("metadata", "人工标题")
    state.update({"workspace_id": "ws_b", "engine_mode": "codex"})
    memory_db.mirror_run(state)

    assert memory_db.load_conversation("metadata")["title"] == "人工标题"
    assert memory_db.recent_conversations_for_workspace("ws_a") == []
    assert [
        row["run_id"] for row in memory_db.recent_conversations_for_workspace("ws_b")
    ] == ["metadata"]
    with sqlite3.connect(str(memory_db._db_path())) as conn:
        row = conn.execute(
            "SELECT mode FROM conversations WHERE id='metadata'"
        ).fetchone()
        assert row[0] == "codex"


def test_mirror_waits_for_running_state_to_settle(_isolated_db):
    memory_db = _isolated_db
    state = {"run_id": "running", "status": "running", "messages": [
        {"id": "u1", "agent": "User", "text": "核对结果"},
        {"id": "a1", "agent": "Assistant", "text": "", "contentBlocks": [
            {"id": "b1", "kind": "answer", "text": "已保留的回答"},
        ]},
    ]}
    memory_db.mirror_run(state)
    assert _rows(memory_db) == []
    state["status"] = "idle"
    memory_db.mirror_run(state)
    assert [row["run_id"] for row in memory_db.search("已保留的回答")] == ["running"]


def test_mirror_preserves_disjoint_recovered_history(_isolated_db):
    """A reused run id must not let a short new state erase recovered history."""
    memory_db = _isolated_db
    recovered = [
        {"id": "old_user", "agent": "User", "text": "先阅读这个文档"},
        {"id": "old_agent", "agent": "云宝助手", "text": "已经读完"},
    ]
    resumed = [
        {"id": "new_user", "agent": "User", "text": "你好"},
        {"id": "new_agent", "agent": "云宝助手", "text": "你好，需要什么帮助"},
    ]

    memory_db.mirror_run({"run_id": "run_A", "messages": recovered})
    memory_db.mirror_run({"run_id": "run_A", "messages": resumed})

    conversation = memory_db.load_conversation("run_A")
    assert conversation is not None
    assert [message["id"] for message in conversation["messages"]] == [
        "old_user",
        "old_agent",
        "new_user",
        "new_agent",
    ]
    assert _rows(memory_db)[0][2] == 4


def test_mirror_keeps_explicit_deletion_semantics_when_ids_overlap(_isolated_db):
    memory_db = _isolated_db
    messages = [
        {"id": "keep", "agent": "User", "text": "保留"},
        {"id": "delete", "agent": "云宝助手", "text": "删除"},
    ]
    memory_db.mirror_run({"run_id": "run_A", "messages": messages})
    memory_db.mirror_run({"run_id": "run_A", "messages": messages[:1]})

    conversation = memory_db.load_conversation("run_A")
    assert conversation is not None
    assert [message["id"] for message in conversation["messages"]] == ["keep"]


def test_bump_open_count(_isolated_db):
    memory_db = _isolated_db
    memory_db.mirror_run({"run_id": "run_A", "messages": [{"agent": "User", "text": "你好"}]})
    memory_db.bump_open_count("run_A")
    assert _rows(memory_db)[0][3] == 1


def test_empty_conversation_skipped(_isolated_db):
    memory_db = _isolated_db
    memory_db.mirror_run({"run_id": "run_empty", "messages": [{"agent": "系统", "text": ""}]})
    assert len(_rows(memory_db)) == 0


def test_missing_run_id_is_noop(_isolated_db):
    memory_db = _isolated_db
    memory_db.mirror_run({"messages": [{"agent": "User", "text": "无 run_id"}]})
    assert len(_rows(memory_db)) == 0


@pytest.mark.asyncio
async def test_graph_star_receipt_matches_persisted_conversation(_isolated_db):
    from fastapi import HTTPException

    from src.main import MemoryStarRequest, yunbao_graph, yunbao_memory_star

    _isolated_db.mirror_run({"run_id": "visible", "messages": [{"agent": "User", "text": "read"}]})
    for selected in (True, True, False):
        body = MemoryStarRequest(run_id="visible", starred=selected)
        assert await yunbao_memory_star(body) == {"ok": True, "run_id": "visible", "starred": selected}
        assert (await yunbao_graph())["conversations"][0]["starred"] is selected
    with pytest.raises(HTTPException) as failure:
        await yunbao_memory_star(MemoryStarRequest(run_id="gone", starred=True))
    assert failure.value.status_code == 404


@pytest.mark.asyncio
async def test_graph_storage_failure_is_not_an_empty_graph_or_a_successful_star(_isolated_db, monkeypatch):
    from fastapi import HTTPException

    from src.main import MemoryStarRequest, yunbao_graph, yunbao_memory_star

    _isolated_db.mirror_run({"run_id": "visible", "messages": [{"agent": "User", "text": "read"}]})
    assert (await yunbao_graph())["conversations"]

    def locked(*_args, **_kwargs):
        raise sqlite3.OperationalError("locked fixture")

    with monkeypatch.context() as patch:
        patch.setattr(_isolated_db.sqlite3, "connect", locked)
        with pytest.raises(HTTPException) as write:
            await yunbao_memory_star(MemoryStarRequest(run_id="visible", starred=True))
        assert write.value.status_code == 503
        with pytest.raises(HTTPException) as read:
            await yunbao_graph()
        assert read.value.status_code == 503
    assert (await yunbao_graph())["conversations"][0]["starred"] is False


def test_graph_empty_when_no_data(_isolated_db):
    memory_db = _isolated_db
    graph = memory_db.graph_conversations()
    assert graph == {"conversations": [], "topic_edges": [], "edges": []}


def test_load_conversation_roundtrip(_isolated_db):
    memory_db = _isolated_db
    memory_db.mirror_run(
        {
            "run_id": "c1",
            "messages": [
                {"agent": "User", "text": "查最便宜的 GPU"},
                {"agent": "云宝助手", "text": "好，我看看"},
            ],
        }
    )
    conv = memory_db.load_conversation("c1")
    assert conv is not None and conv["run_id"] == "c1"
    assert len(conv["messages"]) == 2
    assert conv["messages"][0]["text"] == "查最便宜的 GPU"


def test_load_missing_conversation_returns_none(_isolated_db):
    assert _isolated_db.load_conversation("nope") is None


def test_recent_conversations(_isolated_db):
    memory_db = _isolated_db
    memory_db.mirror_run({"run_id": "a", "messages": [{"agent": "User", "text": "第一个"}]})
    memory_db.mirror_run({"run_id": "b", "messages": [{"agent": "User", "text": "第二个"}]})
    recent = memory_db.recent_conversations()
    assert {c["run_id"] for c in recent} == {"a", "b"}
    assert all("title" in c and "preview" in c for c in recent)


def test_recent_conversations_for_workspace_never_crosses_project_scope(_isolated_db):
    memory_db = _isolated_db
    memory_db.mirror_run(
        {
            "run_id": "project_a",
            "workspace_id": "ws_a",
            "messages": [{"agent": "User", "text": "A 项目运行时迁移"}],
        }
    )
    memory_db.mirror_run(
        {
            "run_id": "project_b",
            "workspace_id": "ws_b",
            "messages": [{"agent": "User", "text": "B 项目私有内容"}],
        }
    )

    scoped = memory_db.recent_conversations_for_workspace("ws_a")

    assert [item["run_id"] for item in scoped] == ["project_a"]
    assert scoped[0]["workspace_id"] == "ws_a"
    assert memory_db.recent_conversations_for_workspace("") == []


def test_mirror_uses_run_workspace_instead_of_current_active_workspace(
    _isolated_db, monkeypatch
):
    memory_db = _isolated_db
    from src import run_history, workspace

    monkeypatch.setattr(
        run_history,
        "list_runs",
        lambda **kwargs: [
            {
                "run_id": "background_run",
                "workspace_id": "ws_original",
                "conversation_scope": "task",
            }
        ],
    )
    monkeypatch.setattr(
        workspace,
        "get_workspace",
        lambda: {
            "id": "ws_current",
            "workspace_path": "/tmp/current-project",
            "name": "current-project",
        },
    )

    memory_db.mirror_run(
        {
            "run_id": "background_run",
            "messages": [{"agent": "User", "text": "原项目的后台任务"}],
        }
    )

    assert [
        item["run_id"]
        for item in memory_db.recent_conversations_for_workspace("ws_original")
    ] == ["background_run"]
    assert memory_db.recent_conversations_for_workspace("ws_current") == []


def test_task_continuation_lists_exclude_note_companion_memory(_isolated_db):
    memory_db = _isolated_db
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
    run_history.upsert_session(
        {
            "run_id": "task-public",
            "title": "云宝任务",
            "conversation_scope": "task",
            "open": True,
        }
    )
    memory_db.mirror_run(
        {
            "run_id": "note-private",
            "messages": [{"agent": "User", "text": "共同关键词：云宝隔离"}],
        }
    )
    memory_db.mirror_run(
        {
            "run_id": "task-public",
            "messages": [{"agent": "User", "text": "共同关键词：云宝任务"}],
        }
    )

    assert {row[0] for row in _rows(memory_db)} == {"task-public"}
    assert [item["run_id"] for item in memory_db.recent_conversations()] == [
        "task-public"
    ]
    assert [item["run_id"] for item in memory_db.search("共同关键词")] == [
        "task-public"
    ]
    assert [
        item["id"] for item in memory_db.graph_conversations()["conversations"]
    ] == ["task-public"]


def test_backfill_from_history(_isolated_db, monkeypatch):
    """回填：遍历 run 历史把已有对话补镜像进 memory.sqlite；空壳/无 user 消息经 guard 跳过。"""
    memory_db = _isolated_db
    from src import run_history, run_state_store

    monkeypatch.setattr(
        run_history, "list_runs",
        lambda **k: [{"run_id": "h1"}, {"run_id": "h2"}, {"run_id": "hollow"}, {"run_id": "gone"}],
    )

    def _load(rid):
        if rid == "h1":
            return {"run_id": "h1", "messages": [{"agent": "User", "text": "历史对话一：查 GPU"}]}
        if rid == "h2":
            return {"run_id": "h2", "messages": [{"agent": "User", "text": "历史对话二：部署 Redis"}]}
        if rid == "hollow":
            return {"run_id": "hollow", "messages": [{"agent": "系统", "text": ""}]}  # 无 user → guard 跳过
        return None  # gone: 磁盘无状态 → 跳过

    monkeypatch.setattr(run_state_store, "load_run_state", _load)

    memory_db.backfill_from_history()
    ids = {r[0] for r in _rows(memory_db)}
    assert ids == {"h1", "h2"}, "只回填有 user 消息的历史对话，空壳/缺失跳过"


def test_backfill_is_idempotent(_isolated_db, monkeypatch):
    """回填幂等：重复调用不产生重复行（mirror sig 守护）。"""
    memory_db = _isolated_db
    from src import run_history, run_state_store

    monkeypatch.setattr(run_history, "list_runs", lambda **k: [{"run_id": "h1"}])
    monkeypatch.setattr(
        run_state_store, "load_run_state",
        lambda rid: {"run_id": "h1", "messages": [{"agent": "User", "text": "只此一条"}]},
    )
    memory_db.backfill_from_history()
    memory_db.backfill_from_history()
    assert len(_rows(memory_db)) == 1


def test_graph_nodes_and_shared_keyword_edge(_isolated_db):
    memory_db = _isolated_db
    # 两个共享 ≥3 关键词(deploy/redis/cluster/kubernetes)的对话 → 应连边
    memory_db.mirror_run(
        {"run_id": "c1", "messages": [{"agent": "User", "text": "deploy redis cluster kubernetes helm"}]}
    )
    memory_db.mirror_run(
        {"run_id": "c2", "messages": [{"agent": "User", "text": "deploy redis cluster kubernetes production"}]}
    )
    # 无关对话 → 不连边
    memory_db.mirror_run(
        {"run_id": "c3", "messages": [{"agent": "User", "text": "gpu pricing guangzhou region"}]}
    )
    graph = memory_db.graph_conversations()
    ids = {c["id"] for c in graph["conversations"]}
    assert ids == {"c1", "c2", "c3"}
    assert all("keywords" in c and isinstance(c["keywords"], list) for c in graph["conversations"])
    edge_pairs = {frozenset((e["from"], e["to"])) for e in graph["topic_edges"]}
    assert frozenset(("c1", "c2")) in edge_pairs, "共享关键词的对话应连边"
    assert frozenset(("c1", "c3")) not in edge_pairs, "无关对话不应连边"
    assert {
        (frozenset((edge["from"], edge["to"])), edge["kind"], edge["weight"])
        for edge in graph["edges"]
    } == {(frozenset(("c1", "c2")), "topic", 4)}


def test_graph_emits_handoff_branch_and_committed_reference_edges(_isolated_db):
    memory_db = _isolated_db
    from src import run_history

    for record in (
        {"run_id": "root", "title": "根任务", "conversation_scope": "task"},
        {
            "run_id": "handoff",
            "title": "交接任务",
            "conversation_scope": "task",
            "handoff_from": "root",
            "chain_id": "root",
            "segment": 2,
        },
        {
            "run_id": "branch",
            "title": "分支任务",
            "conversation_scope": "task",
            "branch_of": "root",
        },
        {"run_id": "reference", "title": "引用任务", "conversation_scope": "task"},
    ):
        run_history.upsert_session(record)

    memory_db.mirror_run(
        {"run_id": "root", "messages": [{"agent": "User", "text": "根任务内容 alpha"}]}
    )
    memory_db.mirror_run(
        {"run_id": "handoff", "messages": [{"agent": "User", "text": "交接内容 beta"}]}
    )
    memory_db.mirror_run(
        {"run_id": "branch", "messages": [{"agent": "User", "text": "分支内容 gamma"}]}
    )
    memory_db.mirror_run(
        {
            "run_id": "reference",
            "messages": [
                {
                    "agent": "User",
                    "text": (
                        "【云宝跨对话引用】\n"
                        "1. 来源：根任务\n"
                        "   来源会话ID：root\n"
                        "   引用内容：结论\n"
                        "【/云宝跨对话引用】\n继续"
                    ),
                }
            ],
        }
    )

    graph = memory_db.graph_conversations(since_days=0)
    edges = {
        (edge["from"], edge["to"], edge["kind"], edge["weight"])
        for edge in graph["edges"]
    }
    assert ("root", "handoff", "handoff", 1) in edges
    assert ("root", "branch", "branch", 1) in edges
    assert ("root", "reference", "reference", 1) in edges
    by_id = {item["id"]: item for item in graph["conversations"]}
    assert by_id["handoff"]["chain_id"] == "root"
    assert by_id["handoff"]["segment"] == 2
    assert by_id["handoff"]["handoff_from"] == "root"
    assert by_id["branch"]["branch_of"] == "root"


def test_graph_drops_relations_whose_endpoint_is_a_note_companion(_isolated_db):
    memory_db = _isolated_db
    from src import run_history

    run_history.upsert_session(
        {"run_id": "task", "conversation_scope": "task", "title": "任务"}
    )
    run_history.upsert_session(
        {
            "run_id": "note",
            "conversation_scope": "note_companion",
            "is_notes": True,
            "title": "笔记陪写",
            "branch_of": "task",
        }
    )
    memory_db.mirror_run(
        {"run_id": "task", "messages": [{"agent": "User", "text": "任务正文"}]}
    )
    memory_db.mirror_run(
        {
            "run_id": "note",
            "messages": [
                {
                    "agent": "User",
                    "text": "来源会话ID：task\n笔记陪写正文",
                }
            ],
        }
    )

    graph = memory_db.graph_conversations(since_days=0)
    assert [item["id"] for item in graph["conversations"]] == ["task"]
    assert graph["edges"] == []


def test_search_ports_yunbao_semantics(_isolated_db):
    """#44：多词 OR 命中 + 标题命中优先排序 + LIKE 通配符转义（port 云宝 search）。"""
    memory_db = _isolated_db
    memory_db.mirror_run({"run_id": "s1", "messages": [{"agent": "User", "text": "部署 GPU 训练集群方案"}]})
    memory_db.mirror_run({"run_id": "s2", "messages": [{"agent": "User", "text": "闲聊：今天天气"}]})
    memory_db.mirror_run({"run_id": "s3", "messages": [{"agent": "User", "text": "GPU 价格咨询"}]})

    hits = memory_db.search("GPU")
    assert {c["run_id"] for c in hits} == {"s1", "s3"}
    # 标题（首条消息派生）命中的排前
    assert hits[0]["run_id"] in {"s1", "s3"}
    assert memory_db.search("天气") and memory_db.search("天气")[0]["run_id"] == "s2"
    # 通配符按字面转义，不是 LIKE 元字符
    assert memory_db.search("100%") == []
    assert memory_db.search("") == []


def test_set_title_sticky_against_mirror(_isolated_db):
    """P4（#72 关联缺口）：手动改名双写底座且 sticky——后续镜像不得用派生名冲掉。"""
    memory_db = _isolated_db
    memory_db.mirror_run({"run_id": "t1", "messages": [{"agent": "User", "text": "原始问题内容"}]})
    memory_db.set_title("t1", "部署方案讨论")
    # 搜索按新名命中
    assert memory_db.search("部署方案")[0]["run_id"] == "t1"
    # 对话继续（消息变→sig 变→重镜像），手动名保留
    memory_db.mirror_run({
        "run_id": "t1",
        "messages": [
            {"agent": "User", "text": "原始问题内容"},
            {"agent": "云宝助手", "text": "好的，这是回答"},
        ],
    })
    recent = {c["run_id"]: c["title"] for c in memory_db.recent_conversations()}
    assert recent["t1"] == "部署方案讨论"
