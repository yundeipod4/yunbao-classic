"""#80 P1-3 双载体落盘：交接确认 → 六节交接书物化 + record 链真源 JSON（旧文本兼容）。"""

from __future__ import annotations

import json

import pytest

from src import handoff_core as hc


@pytest.fixture()
def _env(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path / "history"))
    from src import run_history

    return run_history


_SIX_TEXT = (
    "【任务目标与要求】部署 Redis\n"
    "【任务计划】先查规格后创建\n"
    "【进度（已完成/进行中）】规格已查\n"
    "【注意事项与坑】生产别用单节点"
)


def test_materialize_handoff_file_six_sections(tmp_path) -> None:
    """六节交接书物化：front-matter 对账 + Source output 六节 + 沿用上游骨架。"""
    pkg = hc.new_package(
        kind="chat", run_id="seg1", chain_id="seg0", segment=2, from_run="seg0",
        engine_from="opencode", engine_to="zcode",
    )
    pkg.summary.update(
        {
            "goal_and_requirements": "部署 Redis",
            "plan": "先查规格后创建",
            "progress": "规格已查",
            "cautions": "生产别用单节点",
        }
    )
    result = hc.materialize_handoff_file(str(tmp_path), pkg, summary_text=None, prompt="继续部署")
    assert result is not None
    rel_path, file_name = result
    assert rel_path.startswith(".clutch/handoffs/")
    assert "→" in file_name  # 沿用上游文件名骨架
    doc = (tmp_path / rel_path).read_text(encoding="utf-8")
    # front-matter 与 record 对账
    assert f"package_id: {pkg.id}" in doc
    assert "chain_id: seg0" in doc
    assert "segment: 2" in doc
    # Source output 六节结构
    assert "## Source output（六节交接摘要 · 四个一致性）" in doc
    assert "【任务目标与要求】部署 Redis" in doc
    assert "【注意事项与坑】生产别用单节点" in doc
    assert "## Subtask for receiver" in doc
    # refs 回填（注入器/record 可用）
    assert pkg.refs["handoff_file"] == rel_path


def test_materialize_handoff_file_user_edited_text_wins(tmp_path) -> None:
    """仲裁：用户手改版 summary_text 优先于包渲染（内容以文件为权威）。"""
    pkg = hc.new_package(kind="chat", run_id="r", engine_to="zcode")
    pkg.summary["goal_and_requirements"] = "原始目标"
    result = hc.materialize_handoff_file(str(tmp_path), pkg, summary_text="【任务目标】用户改过的版本")
    assert result is not None
    doc = (tmp_path / result[0]).read_text(encoding="utf-8")
    assert "用户改过的版本" in doc
    assert "原始目标" not in doc


def test_selected_material_survives_readable_file_and_injection(tmp_path, task_note_material) -> None:
    """Selection stays evidence, not a seventh summary or a new instruction."""
    from src.continuation import build_handoff_injection

    pkg = hc.new_package(kind="chat", run_id="source")
    pkg.summary["goal_and_requirements"] = "原始目标"
    pkg.refs["task_note_materials"] = [task_note_material]
    result = hc.materialize_handoff_file(
        str(tmp_path), pkg, summary_text="【任务目标与要求】只补安装验证",
    )
    assert result is not None
    doc = (tmp_path / result[0]).read_text(encoding="utf-8")
    entry = task_note_material["selection"]["entries"][0]
    for value in (entry["id"], entry["title"], "agent_claim", "reported",
                  task_note_material["selection"]["source"]["document_id"]):
        assert value in doc
    assert "只补安装验证" in doc and "原始目标" not in doc
    assert "历史引用" in doc and "不代表本次指令" in doc
    assert '"summary":' not in doc and "{'kind':" not in doc
    assert set(pkg.summary) == set(hc.SECTION_KEYS)
    # Built-in/fallback consumers receive the same fixed material, not raw JSON.
    injection = build_handoff_injection(pkg.to_json())
    assert entry["id"] in injection and "历史引用" in injection
    assert '"summary":' not in injection


def test_materialize_handoff_file_failure_returns_none() -> None:
    """落盘失败=None 不炸主链。"""
    pkg = hc.new_package(kind="chat", run_id="r")
    assert hc.materialize_handoff_file("/nonexistent/readonly/\x00path", pkg) is None


def test_distinct_packages_do_not_overwrite_files_and_retry_keeps_manual_edits(tmp_path, monkeypatch):
    first = hc.new_package(kind="chat", run_id="source")
    first.summary["goal_and_requirements"] = "第一次明确交出"
    second = hc.new_package(kind="chat", run_id="source")
    second.summary["goal_and_requirements"] = "第二次明确交出"
    one = hc.materialize_handoff_file(str(tmp_path), first)
    assert one is not None
    path = tmp_path / one[0]
    edited = path.read_text(encoding="utf-8").replace("第一次明确交出", "用户在文件补充的要求")
    path.write_text(edited, encoding="utf-8")
    two = hc.materialize_handoff_file(str(tmp_path), second)
    assert two is not None and one[0] != two[0]
    # Retrying after midnight must still address the original package's file.
    monkeypatch.setattr("src.handoff_writer.handoff_filename", lambda *args: "20990101-workspace→next.md")
    assert hc.materialize_handoff_file(str(tmp_path), first) == one
    assert path.read_text(encoding="utf-8") == edited
    assert "第二次明确交出" in (tmp_path / two[0]).read_text(encoding="utf-8")


def test_carrier_publication_failure_leaves_no_partial_file(tmp_path, monkeypatch):
    def fail_publish(*args):
        raise OSError("disk write failed")

    monkeypatch.setattr("os.link", fail_publish)
    pkg = hc.new_package(kind="chat", run_id="source")
    assert hc.materialize_handoff_file(str(tmp_path), pkg) is None
    assert list((tmp_path / ".clutch" / "handoffs").iterdir()) == []
    assert "handoff_file" not in pkg.refs


def test_record_dual_carrier_roundtrip(_env, tmp_path) -> None:
    """record 侧：coerce→JSON 落 record→读回 coerce→包结构完整（旧纯文本兼容）。"""
    run_history = _env
    # 新链路：六节文本 → coerce 包 → JSON 落 record
    pkg = hc.coerce_package(_SIX_TEXT)
    assert pkg is not None
    pkg.chain.chain_id = "seg0"
    pkg.chain.segment = 2
    pkg.chain.from_run = "seg0"
    run_history.upsert_session(
        {
            "run_id": "seg1",
            "workspace_id": "ws",
            "title": "任务A·段2",
            "chain_id": "seg0",
            "segment": 2,
            "handoff_from": "seg0",
            "handoff_summary": pkg.to_json(),
        }
    )
    by_id = {r["run_id"]: r for r in run_history.list_runs()}
    raw = by_id["seg1"]["handoff_summary"]
    # record 里存的是 JSON（双载体链真源侧）
    assert json.loads(raw)["summary"]["plan"] == "先查规格后创建"
    back = hc.coerce_package(raw)
    assert back is not None
    assert back.summary["goal_and_requirements"] == "部署 Redis"
    assert back.chain.segment == 2


def test_record_legacy_plain_text_still_coercible(_env) -> None:
    """旧记录：五节纯文本 handoff_summary 读回不炸（goal 节原样保留）。"""
    run_history = _env
    legacy = "【任务目标】完成 X\n【已完成】Y\n【待办】1. Z"
    run_history.upsert_session(
        {"run_id": "old1", "workspace_id": "ws", "title": "旧任务", "handoff_summary": legacy[:4000]}
    )
    by_id = {r["run_id"]: r for r in run_history.list_runs()}
    pkg = hc.coerce_package(by_id["old1"]["handoff_summary"])
    assert pkg is not None
    assert pkg.summary["goal_and_requirements"] == legacy
