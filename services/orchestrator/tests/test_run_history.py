"""Run history persistence tests — M2-07."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from src import run_history


@pytest.fixture(autouse=True)
def isolated_history_dir(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))


def _persist_session_state(
    run_id: str,
    *,
    messages: list[dict[str, str]] | None = None,
    dispatch_log: list[dict[str, str]] | None = None,
) -> None:
    from src.run_state_store import save_run_state
    from src.state import initial_state

    state = initial_state(run_id, "")
    if messages is not None:
        state["messages"] = messages
    if dispatch_log is not None:
        state["dispatch_log"] = dispatch_log
    save_run_state(state)


def test_read_one_record_does_not_prune_or_load_conversation(monkeypatch) -> None:
    from unittest.mock import Mock

    record = {"run_id": "empty-source", "workspace_id": "project-a", "workspace_name": "项目 A"}
    run_history.upsert_session(record)
    before = run_history._history_file().read_bytes()
    monkeypatch.setattr(run_history, "_prune_empty_records", Mock(side_effect=AssertionError("no prune")))
    monkeypatch.setattr("src.run_state_store.load_run_state", Mock(side_effect=AssertionError("no transcript")))
    assert run_history.get_run_record("empty-source") == record
    assert run_history.get_run_record("missing") is None
    assert run_history._history_file().read_bytes() == before


def test_append_and_list_run_records() -> None:
    _persist_session_state("run_abc123", messages=[{"id": "m1", "text": "hello"}])
    run_history.append_run_record(
        {
            "run_id": "run_abc123",
            "workspace_id": "ws_test",
            "title": "Video production",
            "workflow_id": "video-production",
            "status": "passed",
            "started_at": "2026-06-23T10:00:00+00:00",
        }
    )

    records = run_history.list_runs()
    assert len(records) == 1
    assert records[0]["run_id"] == "run_abc123"
    assert records[0]["workspace_id"] == "ws_test"


def test_history_never_drops_old_tasks_when_record_count_exceeds_legacy_cap() -> None:
    for index in range(205):
        run_history.upsert_session(
            {
                "run_id": f"run_{index:03d}",
                "workspace_id": "ws_test",
                "title": f"Task {index:03d}",
                "workflow_id": "",
                "status": "idle",
                "started_at": f"2026-06-23T10:{index % 60:02d}:00+00:00",
            }
        )

    persisted = run_history._load_records()

    assert len(persisted) == 205
    assert {record["run_id"] for record in persisted} == {
        f"run_{index:03d}" for index in range(205)
    }


def test_update_run_record_status() -> None:
    _persist_session_state("run_update_me", messages=[{"id": "m1", "text": "hello"}])
    run_history.append_run_record(
        {
            "run_id": "run_update_me",
            "workspace_id": "ws_test",
            "title": "Retry flow",
            "workflow_id": "video-production",
            "status": "running",
            "started_at": "2026-06-23T10:00:00+00:00",
        }
    )

    updated = run_history.update_run_record("run_update_me", {"status": "failed"})
    assert updated is not None
    assert updated["status"] == "failed"
    assert run_history.list_runs()[0]["status"] == "failed"


def test_archive_time_tracks_the_transition_without_rewriting_conversation() -> None:
    original = {"run_id": "archive-time", "title": "保留原文", "started_at": "2026-01-01T00:00:00Z"}
    run_history.upsert_session(original)
    before = datetime.now(UTC)
    saved = run_history.update_run_record("archive-time", {"archived": True})
    timestamp = saved["archived_at"]
    assert before <= datetime.fromisoformat(timestamp) <= datetime.now(UTC)
    assert {key: saved[key] for key in original} == original
    assert run_history.update_run_record("archive-time", {"archived": True})["archived_at"] == timestamp
    restored = run_history.update_run_record("archive-time", {"archived": False})
    assert restored["archived_at"] is None
    assert {key: restored[key] for key in original} == original
    rearchived = run_history.update_run_record("archive-time", {"archived": True})
    assert rearchived["archived_at"] > timestamp


def test_legacy_archive_time_is_not_fabricated_by_read_or_idempotent_update() -> None:
    original = {"run_id": "legacy-archive", "title": "原归档", "archived": True}
    run_history.upsert_session(original)
    assert run_history.get_run_record("legacy-archive") == original
    assert run_history.update_run_record("legacy-archive", {"archived": True}) == original


def test_list_runs_filters_by_workspace() -> None:
    _persist_session_state("run_a", messages=[{"id": "m1", "text": "ecc"}])
    _persist_session_state("run_b", messages=[{"id": "m2", "text": "other"}])
    run_history.upsert_session(
        {
            "run_id": "run_a",
            "workspace_id": "ws_ecc",
            "title": "ECC chat",
            "workflow_id": "",
            "status": "idle",
            "started_at": "2026-06-23T10:00:00+00:00",
        }
    )
    run_history.upsert_session(
        {
            "run_id": "run_b",
            "workspace_id": "ws_other",
            "title": "Other",
            "workflow_id": "",
            "status": "idle",
            "started_at": "2026-06-23T10:00:00+00:00",
        }
    )

    ecc_runs = run_history.list_runs(workspace_id="ws_ecc")
    assert len(ecc_runs) == 1
    assert ecc_runs[0]["run_id"] == "run_a"


def test_list_runs_prunes_empty_sessions() -> None:
    run_history.upsert_session(
        {
            "run_id": "run_empty",
            "workspace_id": "ws_ecc",
            "title": "New session",
            "workflow_id": "",
            "status": "idle",
            "started_at": "2026-06-23T10:00:00+00:00",
        }
    )
    _persist_session_state("run_with_chat", messages=[{"id": "m1", "text": "hello"}])
    run_history.upsert_session(
        {
            "run_id": "run_with_chat",
            "workspace_id": "ws_ecc",
            "title": "Real chat",
            "workflow_id": "",
            "status": "idle",
            "started_at": "2026-06-23T10:00:00+00:00",
        }
    )

    records = run_history.list_runs()
    assert [record["run_id"] for record in records] == ["run_with_chat"]


def test_list_runs_keeps_running_session_before_first_reply() -> None:
    run_history.upsert_session(
        {
            "run_id": "run_inflight",
            "workspace_id": "ws_ecc",
            "title": "你好",
            "workflow_id": "",
            "status": "running",
            "started_at": "2026-06-23T10:00:00+00:00",
        }
    )

    records = run_history.list_runs()
    assert [record["run_id"] for record in records] == ["run_inflight"]


def test_list_runs_repairs_legacy_punctuation_title_without_mutating_history() -> None:
    _persist_session_state(
        "run_bad_title",
        messages=[
            {"id": "m1", "agent": "User", "text": "。"},
            {"id": "m2", "agent": "云宝助手", "text": "请继续"},
            {"id": "m3", "agent": "User", "text": "病理云费用明细优化"},
        ],
    )
    run_history.upsert_session(
        {
            "run_id": "run_bad_title",
            "workspace_id": "ws_ecc",
            "title": "。",
            "workflow_id": "",
            "status": "idle",
            "started_at": "2026-06-23T10:00:00+00:00",
        }
    )

    records = run_history.list_runs()

    assert records[0]["title"] == "病理云费用明细优化"
    assert run_history._load_records()[0]["title"] == "。"


def test_create_session_api_requires_workspace(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient

    from src.main import app
    from src import workspace

    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    workspace.clear_workspace_for_tests()
    client = TestClient(app)

    denied = client.post("/api/sessions", json={"run_id": "run_new", "title": "Hello"})
    assert denied.status_code == 400

    project = tmp_path / "ecc"
    project.mkdir()
    workspace.add_workspace(str(project))

    created = client.post("/api/sessions", json={"run_id": "run_new", "title": "Hello"})
    assert created.status_code == 200
    body = created.json()
    assert body["workspace_id"]
    assert body["title"] == "Hello"
    assert body["status"] == "running"
    records = run_history.list_runs()
    assert len(records) == 1
    assert records[0]["run_id"] == "run_new"
    assert records[0]["title"] == "Hello"


def test_history_api_returns_records() -> None:
    from fastapi.testclient import TestClient

    from src.main import app

    _persist_session_state("run_api", messages=[{"id": "m1", "text": "hello"}])
    run_history.append_run_record(
        {
            "run_id": "run_api",
            "workspace_id": "ws_api",
            "title": "API session",
            "workflow_id": "video-production",
            "status": "passed",
            "started_at": "2026-06-23T11:00:00+00:00",
        }
    )

    response = TestClient(app).get("/api/runs/history")
    assert response.status_code == 200
    body = response.json()
    assert body["runs"][0]["run_id"] == "run_api"


def test_freeze_session_persists_visible_state_and_restores() -> None:
    from fastapi.testclient import TestClient

    from src.main import app

    _persist_session_state("run_freeze_api", messages=[{"id": "m1", "text": "hello"}])
    run_history.append_run_record(
        {
            "run_id": "run_freeze_api",
            "workspace_id": "ws_api",
            "title": "Freeze me",
            "workflow_id": "",
            "status": "idle",
            "started_at": "2026-06-23T11:00:00+00:00",
        }
    )
    client = TestClient(app)

    frozen = client.post(
        "/api/sessions/freeze",
        json={"run_id": "run_freeze_api", "frozen": True},
    )
    assert frozen.status_code == 200
    frozen_record = run_history.list_runs()[0]
    assert frozen_record["frozen"] is True
    assert frozen_record["status"] == "frozen"

    blocked = client.post(
        "/api/runs/run_freeze_api/start",
        json={"workflow_id": "", "instruction": "continue"},
    )
    assert blocked.status_code == 409

    injected = client.post(
        "/api/yunbao/chat/inject",
        json={"run_id": "run_freeze_api", "text": "continue in background"},
    )
    assert injected.status_code == 409

    approved = client.post(
        "/api/runs/run_freeze_api/human-decision",
        json={"decision": "approve"},
    )
    assert approved.status_code == 409

    reassigned = client.post(
        "/api/runs/run_freeze_api/reassign",
        json={"instructions": "continue with builder"},
    )
    assert reassigned.status_code == 409

    restored = client.post(
        "/api/sessions/freeze",
        json={"run_id": "run_freeze_api", "frozen": False},
    )
    assert restored.status_code == 200
    restored_record = run_history.list_runs()[0]
    assert restored_record["frozen"] is False
    assert restored_record["status"] == "idle"


def test_delete_session_api(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient
    from src.main import app
    from src import run_history

    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    client = TestClient(app)

    _persist_session_state("run_delete_api", messages=[{"id": "m1", "text": "hello"}])
    run_history.append_run_record(
        {
            "run_id": "run_delete_api",
            "workspace_id": "ws_api",
            "title": "API session to delete",
            "workflow_id": "video-production",
            "status": "passed",
            "started_at": "2026-06-23T11:00:00+00:00",
        }
    )

    assert len(run_history.list_runs()) == 1

    response = client.delete("/api/runs/run_delete_api")
    assert response.status_code == 200
    assert response.json()["status"] == "deleted"

    assert len(run_history.list_runs()) == 0


def test_delete_session_releases_shell_session(monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient
    from src.main import app
    from src.shell_session import get_shell_session_manager

    manager = get_shell_session_manager()
    released: list[str] = []

    def fake_release(run_id: str) -> None:
        released.append(run_id)

    monkeypatch.setattr(manager, "release", fake_release)
    client = TestClient(app)

    response = client.delete("/api/runs/run_shell_release")
    assert response.status_code == 200
    assert released == ["run_shell_release"]


def test_corrupt_state_file_keeps_record_and_atomic_write(tmp_path, monkeypatch) -> None:
    """Image#75 回归：state 读失败绝不删记录（fail-open）+ save_run_state 原子写。

    任务执行中并发写 state 时读到半截 JSON → 曾被 fail-delete 永久剔除运行中的对话。
    """
    from src.run_state_store import _state_path, save_run_state
    from src.state import initial_state

    # 有内容的正常会话
    save_run_state(initial_state("run_keep", ""))
    run_history.upsert_session(
        {"run_id": "run_keep", "workflow_id": "", "status": "running", "started_at": "2026-07-16T00:00:00"}
    )
    # 把 state 文件写坏（模拟并发写半截）
    _state_path("run_keep").write_text("{oops", encoding="utf-8")
    runs = run_history.list_runs()
    assert any(r["run_id"] == "run_keep" for r in runs), "读坏 state 不能删记录"

    # 原子写：save 后同目录不残留 .tmp
    save_run_state(initial_state("run_keep", ""))
    leftovers = list(_state_path("run_keep").parent.glob("*.tmp"))
    assert leftovers == []


def test_corrupt_history_file_backs_up_and_recovers() -> None:
    """同类自检：history.json 损坏 → 备份改名 + 从空恢复（不炸不静默丢）；保存原子无 .tmp 残留。"""
    from src.run_history import _history_file

    run_history.upsert_session(
        {"run_id": "run_x", "workflow_id": "", "status": "idle", "started_at": "2026-07-16T00:00:00", "open": True}
    )
    path = _history_file()
    path.write_text("{broken", encoding="utf-8")
    assert run_history.list_runs() == []                      # 从空恢复，不抛
    assert list(path.parent.glob("*.corrupt-*")), "损坏文件应被备份"
    # 恢复后可正常写入，且原子无 tmp 残留
    run_history.upsert_session(
        {"run_id": "run_y", "workflow_id": "", "status": "idle", "started_at": "2026-07-16T00:00:01", "open": True}
    )
    assert any(r["run_id"] == "run_y" for r in run_history.list_runs())
    assert not list(path.parent.glob("*.json.tmp"))


@pytest.mark.parametrize("activity", ["running", "awaiting_human", "refining", "queue", "background"])
def test_archive_rejects_live_execution_without_hiding_session(activity: str) -> None:
    from fastapi.testclient import TestClient
    from src.main import app, _run_states
    from src.state import initial_state

    run_id = "run_archive_busy"
    run_history.upsert_session({"run_id": run_id, "workflow_id": "", "status": "idle", "title": "测试"})
    state = initial_state(run_id, "")
    state["status"] = "idle"
    if activity == "queue":
        state["pending_chat_queue"] = [{"id": "queued"}]
    elif activity == "background":
        state["bg_jobs"] = [{"id": "job", "status": "running"}]
    else:
        state["status"] = activity
    _run_states[run_id] = state
    response = TestClient(app).post("/api/sessions/archive", json={"run_id": run_id, "archived": True})
    assert response.status_code == 409
    assert not run_history.list_runs()[0].get("archived", False)


def test_archive_restore_preserves_execution_status_and_missing_session_is_not_written(monkeypatch) -> None:
    from fastapi.testclient import TestClient
    from src.main import app

    writes = []
    monkeypatch.setattr("src.memory_db.set_archived", lambda *args: writes.append(args))
    client = TestClient(app)
    assert client.post("/api/sessions/archive", json={"run_id": "missing", "archived": True}).status_code == 404
    assert writes == []
    run_history.upsert_session({"run_id": "idle", "workflow_id": "", "status": "failed", "title": "测试"})
    for archived in (True, False):
        assert client.post("/api/sessions/archive", json={"run_id": "idle", "archived": archived}).status_code == 200
        assert run_history.list_runs()[0]["status"] == "failed"


def test_rename_session_api(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    """#72 会话重命名：改 title 后非默认形态 → autoTitle 门控（#50）不再覆盖。"""
    from fastapi.testclient import TestClient
    from src.main import app

    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    client = TestClient(app)

    _persist_session_state("run_rename_api", messages=[{"id": "m1", "text": "hello"}])
    run_history.append_run_record(
        {
            "run_id": "run_rename_api",
            "workspace_id": "ws_api",
            "title": "新建会话",
            "workflow_id": "",
            "status": "passed",
            "started_at": "2026-07-20T10:00:00+00:00",
        }
    )

    response = client.post(
        "/api/sessions/rename", json={"run_id": "run_rename_api", "title": "  部署方案讨论  "}
    )
    assert response.status_code == 200
    assert response.json()["title"] == "部署方案讨论"
    record = run_history.list_runs()[0]
    assert record["title"] == "部署方案讨论"
    assert not run_history.is_default_session_title(record["title"])  # 手动定名后门控关闭

    # 空标题 400；不存在 404
    assert client.post("/api/sessions/rename", json={"run_id": "run_rename_api", "title": "  "}).status_code == 400
    assert client.post("/api/sessions/rename", json={"run_id": "run_ghost", "title": "x"}).status_code == 404


def test_clean_title_fragment() -> None:
    """#72 自动命名清洗：剥 [file:]/URL 取有意义片段；附件/URL-only 回退文件名/域名。"""
    from src.session_titles import clean_title_fragment

    # 附件打头 → 跳过标记行取正文
    assert clean_title_fragment("[file: /Users/x/报告.md]\n帮我总结这份报告") == "帮我总结这份报告"
    # 同行混排 → 剥标记留正文
    assert clean_title_fragment("[file: /tmp/a.py] 看看这段代码") == "看看这段代码"
    # 附件-only → 回退文件名
    assert clean_title_fragment("[file: /Users/x/季度报告.md]") == "季度报告.md"
    # URL 混排 → 剥 URL 留正文
    assert clean_title_fragment("https://example.com/very/long 帮我分析这个页面") == "帮我分析这个页面"
    # URL-only → 回退域名
    assert clean_title_fragment("https://example.com/very/long/path") == "example.com"
    # 普通文本不受影响
    assert clean_title_fragment("普通问题") == "普通问题"
    image = "[image: data:image/png;base64,YQ==]"
    assert clean_title_fragment(f"{image}\n比较两张图") == "比较两张图"
    assert clean_title_fragment(image) == ""
    assert clean_title_fragment("[video: /api/workspace/media?id=demo]\n请看演示") == "请看演示"
    assert clean_title_fragment("@云宝助手") == ""
    assert clean_title_fragment("云宝助手") == ""
    assert clean_title_fragment("@云宝助手 请优化左侧笔记树") == "请优化左侧笔记树"
    # 纯标点不是任务标题；继续查找下一条有语义的行
    assert clean_title_fragment("。\n……\n病理云费用明细优化") == "病理云费用明细优化"
    assert clean_title_fragment("。") == ""
    hidden_note = (
        "【云宝整篇笔记上下文】 1 篇\n"
        "1. 笔记：云宝工作台架构.md\n"
        "   路径：/notes/云宝工作台架构.md\n"
        "   完整内容：\n# 隐藏正文\n"
        "【/云宝整篇笔记上下文】\n\n请审查终端接入边界"
    )
    assert clean_title_fragment(hidden_note) == "请审查终端接入边界"
    assert clean_title_fragment(
        hidden_note.rsplit("\n\n", 1)[0]
    ) == "云宝工作台架构.md"
    nested_context = (
        "【云宝侧聊上下文】 1 条\n隐藏侧聊\n【/云宝侧聊上下文】\n\n"
        "【云宝评论上下文】 1 条\n隐藏评论\n【/云宝评论上下文】\n\n"
        f"{hidden_note}"
    )
    assert clean_title_fragment(nested_context) == "请审查终端接入边界"
    quoted_context = (
        "【云宝跨对话引用】 1 条\n\n"
        "1. 来源：架构讨论\n\n"
        "隐藏引用正文\n\n"
        "【/云宝跨对话引用】\n\n"
        "继续验证会话边界"
    )
    assert clean_title_fragment(quoted_context) == "继续验证会话边界"
    # 空/全附件无名 → 空串（上游回退 existing/New session）
    assert clean_title_fragment("") == ""


def test_agent_only_title_stays_mutable_and_discussion_derives_real_title() -> None:
    from src.session_titles import derive_title_from_messages

    assert run_history.is_default_session_title("@云宝助手")
    assert run_history.is_default_session_title("云宝助手")
    assert derive_title_from_messages(
        [
            {"agent": "User", "text": "@云宝助手"},
            {"agent": "Assistant", "text": "你好，我是云宝助手。"},
            {"agent": "User", "text": "请优化左侧笔记树的层级和间距"},
        ],
        limit=24,
    ) == "请优化左侧笔记树的层级和间距"


def test_discussion_title_falls_back_to_meaningful_assistant_content() -> None:
    from src.session_titles import derive_title_from_messages

    assert derive_title_from_messages(
        [
            {"agent": "User", "text": "@云宝助手"},
            {"agent": "Assistant", "text": "Finder 拖入需要接入原生窗口事件。"},
        ],
        limit=24,
    ) == "Finder 拖入需要接入原生窗口事件"


def test_create_session_is_notes_flag(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    """#76：笔记陪写会话 is_notes 持久标记落 record（主真源），普通会话无该字段。"""
    from fastapi.testclient import TestClient
    from src.main import app
    from src import workspace

    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    workspace.clear_workspace_for_tests()
    project = tmp_path / "proj"
    project.mkdir()
    workspace.add_workspace(str(project))
    client = TestClient(app)

    created = client.post(
        "/api/sessions",
        json={"run_id": "run_note_chat", "title": "📝 笔记陪写", "open": True, "status": "idle", "is_notes": True},
    )
    assert created.status_code == 200
    plain = client.post("/api/sessions", json={"run_id": "run_plain", "title": "普通会话", "open": True})
    assert plain.status_code == 200

    records = {r["run_id"]: r for r in run_history.list_runs()}
    assert records["run_note_chat"].get("is_notes") is True
    assert "is_notes" not in records["run_plain"]


def test_fork_session_api(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    """#81 分支：全量/截到选定消息双模式；原线不动不封棒；链字段落 record。"""
    from fastapi.testclient import TestClient
    from src.main import app
    from src.run_state_store import load_run_state, save_run_state
    from src.state import initial_state

    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    client = TestClient(app)

    src_state = initial_state("run_fork_src", "")
    src_state["messages"] = [
        {"id": "m1", "agent": "User", "text": "问题A"},
        {"id": "m2", "agent": "云宝助手", "text": "回答A"},
        {"id": "m3", "agent": "User", "text": "问题B"},
    ]
    save_run_state(src_state)
    run_history.append_run_record(
        {"run_id": "run_fork_src", "workspace_id": "ws_f", "title": "原任务",
         "workflow_id": "", "status": "idle", "open": True,
         "started_at": "2026-07-20T10:00:00+00:00"}
    )

    # 全量分支
    full = client.post("/api/sessions/fork", json={"source_run_id": "run_fork_src"})
    assert full.status_code == 200
    fork1 = full.json()
    assert fork1["record"]["branch_of"] == "run_fork_src"
    assert fork1["record"]["title"] == "原任务 · 分支"
    assert len(load_run_state(fork1["run_id"])["messages"]) == 3

    # 截到 m2 的分支
    part = client.post(
        "/api/sessions/fork", json={"source_run_id": "run_fork_src", "at_message_id": "m2"}
    )
    assert part.status_code == 200
    fork2 = part.json()
    assert fork2["record"]["forked_at"] == "m2"
    forked_msgs = load_run_state(fork2["run_id"])["messages"]
    assert [m["id"] for m in forked_msgs] == ["m1", "m2"]

    # 原线不动：messages 原样、record 无已交接类标记
    assert len(load_run_state("run_fork_src")["messages"]) == 3
    src_rec = next(r for r in run_history.list_runs() if r["run_id"] == "run_fork_src")
    assert "handed_off_to" not in src_rec and "branch_of" not in src_rec

    # 边界：源不存在 404；消息不存在 400
    assert client.post("/api/sessions/fork", json={"source_run_id": "run_ghost"}).status_code == 404
    assert client.post(
        "/api/sessions/fork", json={"source_run_id": "run_fork_src", "at_message_id": "m99"}
    ).status_code == 400
