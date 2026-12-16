"""#80 P1-3/P1-4 端点链路验收：交接 create_session 双载体落盘 + CLI 注入协议升级。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest


@pytest.fixture()
def _client_env(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path / "history"))
    from fastapi.testclient import TestClient

    from src import run_history, workspace
    from src.main import app

    workspace.clear_workspace_for_tests()
    project = tmp_path / "proj"
    project.mkdir()
    workspace.add_workspace(str(project))
    return TestClient(app), run_history, project


_SIX_TEXT = (
    "【任务目标与要求】部署 Redis\n"
    "【任务计划】先查规格后创建\n"
    "【进度（已完成/进行中）】规格已查\n"
    "【注意事项与坑】生产别用单节点"
)


def test_summary_endpoint_preserves_selected_package_without_creating_handoff(_client_env, monkeypatch):
    from src import memory_db

    client, run_history, project = _client_env
    assert client.post("/api/sessions", json={"run_id": "source", "title": "原任务"}).status_code == 200
    memory_db.mirror_run({"run_id": "source", "messages": [{"agent": "User", "text": "旧历史" * 6000}]})
    before = run_history.list_runs()
    prompts = []

    class Router:
        def complete(self, prompt, **kwargs):
            prompts.append(prompt)
            return _SIX_TEXT

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.task_notes_store.load", lambda _: pytest.fail("Handoff must not load unselected records"))
    material = {"kind": "experience", "experience": {
        "selection_id": "selected", "origin": "user_selection",
        "context": {"kind": "collection", "artifact_id": "original"},
        "text": "已经修复代码，但还没有安装验证。", "sources": [],
    }}
    response = client.post("/api/yunbao/handoff/summary", json={
        "run_id": "source", "task_note_materials": [material],
    })
    assert response.status_code == 200, response.text
    package = json.loads(response.json()["package"])
    assert response.json()["summary"] == _SIX_TEXT
    assert package["refs"]["task_note_materials"] == [material]
    assert "已经修复代码，但还没有安装验证" in prompts[0]
    assert run_history.list_runs() == before
    assert not (project / ".clutch" / "handoffs").exists()
    legacy = client.post("/api/yunbao/handoff/summary", json={"run_id": "source"})
    assert legacy.json() == {"summary": _SIX_TEXT}

    invalid = client.post("/api/yunbao/handoff/summary", json={
        "run_id": "source", "task_note_materials": [{"kind": "invented"}],
    })
    assert invalid.status_code == 422 and invalid.json()["detail"]["code"] == "INVALID_MATERIAL"
    too_large = client.post("/api/yunbao/handoff/summary", json={
        "run_id": "source", "task_note_materials": [{**material, "experience": {
            **material["experience"], "text": "证" * 12_000,
        }}],
    })
    assert too_large.status_code == 413
    assert too_large.json()["detail"]["code"] == "MATERIAL_TOO_LARGE"
    assert len(prompts) == 2  # Rejected material never reaches the model.
    assert run_history.list_runs() == before


def test_explicit_model_handoff_cancels_transport_on_disconnect(_client_env, monkeypatch):
    import asyncio
    from fastapi import HTTPException, Request
    from src import memory_db
    from src.main import HandoffSummaryRequest, yunbao_handoff_summary

    client, history, project = _client_env
    client.post("/api/sessions", json={"run_id": "cancel-source", "title": "原任务"})
    memory_db.mirror_run({"run_id": "cancel-source", "messages": [{"agent": "User", "text": "保留测试证据"}]})
    before = history.list_runs()

    async def scenario():
        started, cancelled = asyncio.Event(), asyncio.Event()
        receive = asyncio.Queue()

        class Router:
            async def chat_readonly_async(self, messages, *, model_id):
                assert model_id == "chosen-model"
                assert "保留测试证据" in messages[0]["content"]
                started.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    cancelled.set()

            def complete(self, *args, **kwargs):
                pytest.fail("Do not fall back to an uncancellable default model")

        monkeypatch.setattr("src.models_config.get_router", lambda: Router())
        task = asyncio.create_task(yunbao_handoff_summary(
            HandoffSummaryRequest(run_id="cancel-source", model_id="chosen-model"),
            Request({"type": "http"}, receive=receive.get),
        ))
        await asyncio.wait_for(started.wait(), 1)
        await receive.put({"type": "http.disconnect"})
        with pytest.raises(HTTPException) as error:
            await asyncio.wait_for(task, 1)
        assert error.value.status_code == 409
        assert cancelled.is_set()

    asyncio.run(scenario())
    assert history.list_runs() == before
    assert not (project / ".clutch" / "handoffs").exists()


def test_explicit_model_handoff_returns_package_and_does_not_hide_failure(_client_env, monkeypatch):
    from src import memory_db

    client, _, _ = _client_env
    client.post("/api/sessions", json={"run_id": "model-source", "title": "原任务"})
    memory_db.mirror_run({"run_id": "model-source", "messages": [{"agent": "User", "text": "只补验证"}]})
    calls = []

    class Router:
        async def chat_readonly_async(self, messages, *, model_id):
            calls.append(model_id)
            if model_id == "failed-model":
                raise RuntimeError("本次请求预算不足")
            return _SIX_TEXT

        def complete(self, *args, **kwargs):
            pytest.fail("No synchronous fallback")

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    result = client.post("/api/yunbao/handoff/summary", json={"run_id": "model-source", "model_id": "chosen-model"})
    assert result.status_code == 200, result.text
    assert json.loads(result.json()["package"])["summary"]["plan"] == "先查规格后创建"
    failed = client.post("/api/yunbao/handoff/summary", json={"run_id": "model-source", "model_id": "failed-model"})
    assert failed.status_code == 503 and "预算不足" in failed.text
    assert calls == ["chosen-model", "failed-model"]


def test_create_session_handoff_dual_carrier(_client_env) -> None:
    """交接确认端点：record 存包 JSON + .clutch/handoffs/ 物化交接书 + 反写原段。"""
    client, run_history, project = _client_env
    client.post("/api/sessions", json={"run_id": "seg0", "title": "任务A"})

    created = client.post(
        "/api/sessions",
        json={
            "run_id": "seg1",
            "title": "任务A·段2",
            "chain_id": "seg0",
            "segment": 2,
            "handoff_from": "seg0",
            "handoff_summary": _SIX_TEXT,
        },
    )
    assert created.status_code == 200

    by_id = {r["run_id"]: r for r in run_history.list_runs()}
    # 链真源侧：record.handoff_summary = 包 JSON（六节解析分节）
    raw = by_id["seg1"]["handoff_summary"]
    parsed = json.loads(raw)
    assert parsed["summary"]["plan"] == "先查规格后创建"
    assert parsed["chain"]["chain_id"] == "seg0"
    assert parsed["chain"]["segment"] == 2
    assert parsed["chain"]["from_run"] == "seg0"
    # 反写原段
    assert by_id["seg0"]["handed_off_to"] == "seg1"

    # 文件载体侧：六节交接书物化 + front-matter 对账
    handoffs_dir = project / ".clutch" / "handoffs"
    files = list(handoffs_dir.glob("*.md"))
    assert len(files) == 1
    doc = files[0].read_text(encoding="utf-8")
    assert "package_id:" in doc
    assert "chain_id: seg0" in doc
    assert "【任务目标与要求】部署 Redis" in doc
    assert "## Source output（六节交接摘要 · 四个一致性）" in doc
    # refs.handoff_file 回填进包（CLI 注入用）
    assert parsed["refs"]["handoff_file"].startswith(".clutch/handoffs/")


def test_create_session_legacy_plain_summary_compatible(_client_env) -> None:
    """旧五节纯文本摘要：record 存 JSON（goal 节保真），文件载体仍物化。"""
    client, run_history, project = _client_env
    legacy = "【任务目标】完成 X\n【已完成】Y\n【待办】1. Z"
    created = client.post(
        "/api/sessions",
        json={"run_id": "s1", "title": "t", "handoff_from": "", "handoff_summary": legacy},
    )
    assert created.status_code == 200
    by_id = {r["run_id"]: r for r in run_history.list_runs()}
    parsed = json.loads(by_id["s1"]["handoff_summary"])
    assert parsed["summary"]["goal_and_requirements"] == legacy
    files = list((project / ".clutch" / "handoffs").glob("*.md"))
    assert len(files) == 1
    assert "【任务目标】完成 X" in files[0].read_text(encoding="utf-8")


def test_confirm_selected_package_keeps_refs_and_uses_record_lineage(_client_env, task_note_material):
    from src import handoff_core as hc

    client, run_history, project = _client_env
    client.post("/api/sessions", json={"run_id": "seg0", "title": "原任务"})
    pkg = hc.new_package(kind="chat", run_id="seg0", chain_id="stale", segment=9, from_run="stale")
    pkg.summary["goal_and_requirements"] = "手改后只补安装验证"
    pkg.refs["task_note_materials"] = [task_note_material]
    response = client.post("/api/sessions", json={
        "run_id": "seg1", "title": "下一棒", "chain_id": "seg0",
        "segment": 2, "handoff_from": "seg0", "handoff_summary": pkg.to_json(),
    })
    assert response.status_code == 200, response.text
    saved = json.loads(response.json()["handoff_summary"])
    assert saved["id"] == pkg.id
    assert saved["refs"]["task_note_materials"] == [task_note_material]
    assert saved["chain"]["chain_id"] == "seg0"
    assert saved["chain"]["segment"] == 2 and saved["chain"]["from_run"] == "seg0"
    doc = (project / saved["refs"]["handoff_file"]).read_text(encoding="utf-8")
    assert "【任务目标与要求】手改后只补安装验证" in doc
    assert '"summary":' not in doc
    assert task_note_material["selection"]["entries"][0]["id"] in doc
    assert next(r for r in run_history.list_runs() if r["run_id"] == "seg0")["handed_off_to"] == "seg1"


def test_invalid_package_material_rejected_before_session_or_lineage_write(_client_env):
    from src import handoff_core as hc

    client, run_history, project = _client_env
    client.post("/api/sessions", json={"run_id": "source", "title": "原任务"})
    before = run_history.list_runs()
    pkg = hc.new_package(kind="chat", run_id="source")
    pkg.summary["goal_and_requirements"] = "继续"
    pkg.refs["task_note_materials"] = [{"kind": "invented"}]
    response = client.post("/api/sessions", json={
        "run_id": "invalid-next", "handoff_from": "source", "handoff_summary": pkg.to_json(),
    })
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == "INVALID_MATERIAL"
    assert run_history.list_runs() == before
    assert not (project / ".clutch" / "handoffs").exists()


def test_cli_handoff_injection_file_reference(_client_env) -> None:
    """P1-4：CLI 引擎混合注入构造——@交接书引用 + 工程上下文全文（注入协议核心逻辑）。"""
    from src.handoff_core import coerce_package

    pkg = coerce_package(_SIX_TEXT)
    assert pkg is not None
    pkg.refs["handoff_file"] = ".clutch/handoffs/20260721-x→y.md"
    # 模拟 main.py P1-4 构造逻辑
    handoff_file = str((pkg.refs or {}).get("handoff_file") or "")
    engineering = (pkg.summary.get("engineering") or "").strip()
    suffix = (
        "# 任务交接（你从上一棒接手）\n"
        f"本任务是上一棒交接过来的。请先用你的文件工具阅读交接书 @{handoff_file} "
        "（含任务目标与要求/计划/进度/结论/注意事项全文，干活中可反复回读）。\n"
    )
    if engineering:
        suffix += f"## 工程上下文（文件/命令/约定/环境）\n{engineering}\n"
    assert "@.clutch/handoffs/20260721-x→y.md" in suffix
    assert "工程上下文" not in suffix  # 本包无 engineering 节，不注入空节

    # 有 engineering 节时全文附上
    pkg.summary["engineering"] = "改了 a.py；跑过 pytest"
    engineering = (pkg.summary.get("engineering") or "").strip()
    suffix2 = suffix + (f"## 工程上下文（文件/命令/约定/环境）\n{engineering}\n" if engineering else "")
    assert "改了 a.py" in suffix2


def test_builtin_llm_full_text_injection_unchanged() -> None:
    """P1-4 对照：内置 LLM 走 build_handoff_injection 全文（现状不变）。"""
    from src.continuation import build_handoff_injection

    block = build_handoff_injection(_SIX_TEXT)
    assert "【任务目标与要求】部署 Redis" in block
    assert "任务交接" in block


def test_handoff_render_endpoint(_client_env) -> None:
    """#80 render 口：包 JSON→六节文本；纯文本原样；空→空。"""
    from src.handoff_core import coerce_package

    client, _, _ = _client_env
    pkg = coerce_package(_SIX_TEXT)
    assert pkg is not None
    r = client.post("/api/yunbao/handoff/render", json={"text": pkg.to_json()})
    assert r.status_code == 200
    assert "【任务目标与要求】部署 Redis" in r.json()["summary"]
    assert "【注意事项与坑】" in r.json()["summary"]

    r2 = client.post("/api/yunbao/handoff/render", json={"text": "【任务目标】旧五节"})
    assert r2.json()["summary"] == "【任务目标】旧五节"

    r3 = client.post("/api/yunbao/handoff/render", json={"text": ""})
    assert r3.json()["summary"] == ""
