from __future__ import annotations

from pathlib import Path


def test_missing_deliverables_produce_a_failed_verification_report(tmp_path: Path) -> None:
    from src.deliverable_contract import verify_agent_deliverables

    (tmp_path / "present.txt").write_text("ready", encoding="utf-8")
    result = verify_agent_deliverables(
        {
            "deliverables": [
                {"name": "present.txt", "content": "plain text"},
                {"name": "reports/result.json", "content": "JSON result"},
            ]
        },
        workspace_path=str(tmp_path),
    )

    assert result is not None
    assert result.passed is False
    assert result.missing == ("reports/result.json",)
    assert result.report["conclusion"] == "failed"
    assert result.report["steps"] == [
        {
            "id": "deliverable-1",
            "name": "present.txt",
            "status": "passed",
            "detail": "Required output exists.",
        },
        {
            "id": "deliverable-2",
            "name": "reports/result.json",
            "status": "failed",
            "detail": "Required output is missing.",
        },
    ]


def test_deliverable_contract_never_resolves_outside_workspace(tmp_path: Path) -> None:
    from src.deliverable_contract import verify_agent_deliverables

    outside = tmp_path.parent / "outside-secret.txt"
    outside.write_text("must not satisfy contract", encoding="utf-8")
    result = verify_agent_deliverables(
        {"deliverables": [{"name": "../outside-secret.txt", "content": ""}]},
        workspace_path=str(tmp_path),
    )

    assert result is not None
    assert result.passed is False
    assert result.missing == ("../outside-secret.txt",)
    assert result.report["steps"][0]["detail"] == "Invalid output path."
