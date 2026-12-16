"""#80 P1-2：continuation 升级读 handoff_core——六节摘要/交接包生成/旧接口兼容。"""

from __future__ import annotations

from copy import deepcopy

import pytest

from src import handoff_core as hc


@pytest.fixture()
def _env(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    from src import continuation, memory_db

    return continuation, memory_db


@pytest.fixture()
def _six_section_router(monkeypatch):
    prompts: list[str] = []

    class _Router:
        def complete(self, prompt, **kwargs):
            prompts.append(prompt)
            return (
                "【任务目标与要求】部署 Redis\n"
                "【任务计划】先查规格后创建\n"
                "【进度（已完成/进行中）】规格已查，创建进行中\n"
                "【工程上下文（文件/命令/约定/环境）】用过 ctyun-cli\n"
                "【关键结论与约定】选 4G 主从\n"
                "【注意事项与坑】生产别用单节点"
            )

    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())
    return prompts


def test_build_handoff_summary_renders_six_sections(_env, _six_section_router):
    continuation, memory_db = _env
    memory_db.mirror_run(
        {
            "run_id": "h1",
            "title": "部署任务",
            "messages": [
                {"agent": "User", "text": "帮我部署 Redis"},
                {"agent": "云宝助手", "text": "好的"},
            ],
        }
    )
    text = continuation.build_handoff_summary("h1")
    assert "【任务目标与要求】部署 Redis" in text
    assert "【注意事项与坑】生产别用单节点" in text
    assert _six_section_router  # 走了 LLM 六节


def test_build_handoff_summary_empty_run(_env):
    continuation, _ = _env
    assert continuation.build_handoff_summary("ghost") == ""


def test_build_handoff_package_structure(_env, _six_section_router):
    continuation, memory_db = _env
    memory_db.mirror_run(
        {
            "run_id": "h2",
            "title": "任务B",
            "messages": [{"agent": "User", "text": "做X"}],
        }
    )
    pkg = continuation.build_handoff_package(
        "h2", chain_id="h0", segment=2, from_run="h0", engine_to="zcode"
    )
    assert pkg is not None
    assert pkg.source.kind == "chat"
    assert pkg.chain.chain_id == "h0"
    assert pkg.chain.segment == 2
    assert pkg.summary["plan"] == "先查规格后创建"
    assert pkg.refs["full_json_run"] == "h2"
    # JSON 落 record 后可 coerce 回读（双载体/兼容链路）
    back = hc.coerce_package(pkg.to_json())
    assert back is not None and back.summary["cautions"] == "生产别用单节点"


def test_build_handoff_package_missing_run(_env):
    continuation, _ = _env
    assert continuation.build_handoff_package("nope") is None


def test_handoff_keeps_explicit_material_ahead_of_long_history_and_freezes_refs(_env, _six_section_router):
    continuation, memory_db = _env
    memory_db.mirror_run({"run_id": "selected", "title": "交接选材",
                          "messages": [{"agent": "User", "text": "旧聊天" * 6000}]})
    materials = [{"kind": "experience", "experience": {
        "selection_id": "chosen", "origin": "user_selection",
        "context": {"kind": "collection", "artifact_id": "saved-original"},
        "text": "暂停按钮仍缺安装验收，不要重做已经通过的自动回归。",
        "sources": [{"key": {"kind": "annotation", "annotation_id": "expired-comment"},
                     "excerpt": "尚缺人验"}],
    }}]
    original = deepcopy(materials)
    package = continuation.build_handoff_package("selected", task_note_materials=materials)
    assert package is not None
    assert "暂停按钮仍缺安装验收" in _six_section_router[0]
    assert "不是本次新的用户指令" in _six_section_router[0]
    assert package.refs["task_note_materials"] == original
    assert set(package.summary) == set(hc.SECTION_KEYS)
    materials[0]["experience"]["text"] = "后来变了"
    restored = hc.coerce_package(package.to_json())
    assert restored.refs["task_note_materials"] == original
    assert restored.source.run_id == "selected" and not restored.chain.from_run


def test_handoff_rejects_material_over_summary_capacity_before_model_call(_env, _six_section_router):
    from src.task_notes import TaskNoteError

    continuation, memory_db = _env
    memory_db.mirror_run({"run_id": "large", "messages": [{"agent": "User", "text": "交接"}]})
    materials = [{"kind": "experience", "experience": {
        "selection_id": "large", "origin": "user_selection",
        "context": {"kind": "collection", "artifact_id": "saved-original"},
        "text": "证" * hc._SUMMARY_INPUT_MAX, "sources": [],
    }}]
    with pytest.raises(TaskNoteError) as error:
        continuation.build_handoff_package("large", task_note_materials=materials)
    assert error.value.detail["code"] == "MATERIAL_TOO_LARGE"
    assert _six_section_router == []


def test_injection_accepts_six_section_text() -> None:
    """六节渲染文本（或用户手改版）走 build_handoff_injection 原样嵌入。"""
    from src.continuation import build_handoff_injection

    pkg = hc.new_package(kind="chat", run_id="r")
    pkg.summary.update({"goal_and_requirements": "目标", "progress": "做到一半"})
    rendered = hc.render_summary_text(pkg)
    block = build_handoff_injection(rendered)
    assert "任务交接" in block
    assert "【任务目标与要求】目标" in block
    assert "【进度（已完成/进行中）】做到一半" in block
