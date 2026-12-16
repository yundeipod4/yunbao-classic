from __future__ import annotations

from src.session_tree import descendant_ids, next_segment, task_records, task_root_id


def _records() -> list[dict[str, object]]:
    return [
        {"run_id": "root", "segment": 1},
        {"run_id": "second", "chain_id": "root", "segment": 2, "handoff_from": "root"},
        {"run_id": "third", "chain_id": "root", "segment": 3, "handoff_from": "second"},
        {"run_id": "fourth", "chain_id": "root", "segment": 4, "handoff_from": "root"},
        {"run_id": "fork", "branch_of": "second"},
        {"run_id": "other"},
    ]


def test_task_tree_supports_multiple_children() -> None:
    records = _records()
    assert task_root_id(records, "third") == "root"
    assert {row["run_id"] for row in task_records(records, "fourth")} == {
        "root",
        "second",
        "third",
        "fourth",
        "fork",
    }
    assert descendant_ids(records, "second") == ["second", "third", "fork"]
    assert next_segment(records, "root") == 5


def test_legacy_chain_id_finds_root() -> None:
    records = [{"run_id": "legacy-root"}, {"run_id": "legacy-child", "chain_id": "legacy-root"}]
    assert task_root_id(records, "legacy-child") == "legacy-root"
