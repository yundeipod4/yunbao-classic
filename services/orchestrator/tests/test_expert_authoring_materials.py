"""Creation references reuse pure Skill readers, not invocation rendering."""
import pytest
import json
from pathlib import Path

from src.expert_authoring_materials import AuthoringMethodSelection, read_selected_authoring_methods
from test_pragma_authoring import catalog_source


@pytest.fixture
def fixed_authoring_inputs():
    document = json.loads((Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/task-notes.json").read_text())["document"]
    return {"note_selections": [{"kind": "note_selection", "id": "selected-note", "name": "业务判断",
        "path": "/private/not-readable.md", "content": "NOTE_SELECTED_RULE：核对当次证据。", "from": 0, "to": 25,
        "captured_at": "2026-10-24T01:00:00Z"}], "task_note_materials": [{"kind": "task_note_selection", "selection": {
        "selection_id": "selected-record", "source": {"kind": "live", "run_id": document["run_id"],
            "document_id": document["id"], "revision": document["revision"]}, "entries": document["entries"][:1],
        "selected_at": "2026-10-24T01:00:00Z"}}]}


def test_fixed_inputs_preserve_sources_without_rereading_or_granting_permissions(fixed_authoring_inputs, monkeypatch):
    monkeypatch.setattr("src.skills_storage.load_registry", lambda: {"skills": []})
    monkeypatch.setattr("src.agent_skills.load_skill_body", lambda *_a, **_k: pytest.fail("Unselected Skill read"))
    result = read_selected_authoring_methods(AuthoringMethodSelection(**fixed_authoring_inputs))
    for key in ("note_selections", "task_note_materials"):
        assert result[key] == fixed_authoring_inputs[key]
    assert [item["kind"] for item in result["materials"]] == ["note_selection", "task_record"]
    assert result["methods"] == [] and result["skill_references"] == []


def test_fixed_inputs_reject_conflicts_and_shared_overflow_before_reads(fixed_authoring_inputs, monkeypatch):
    monkeypatch.setattr("src.skills_storage.load_registry", lambda: pytest.fail("Invalid materials reached Skill reads"))
    note = fixed_authoring_inputs["note_selections"][0]
    with pytest.raises(ValueError, match="不同内容"):
        read_selected_authoring_methods(AuthoringMethodSelection(note_selections=[note, {**note, "content": "changed"}]))
    with pytest.raises(ValueError, match="48,000"):
        read_selected_authoring_methods(AuthoringMethodSelection(note_selections=[
            {**note, "id": str(index), "content": "x" * 12000, "to": 12000} for index in range(4)]))
    with pytest.raises(ValueError, match="结构不正确"):
        read_selected_authoring_methods(AuthoringMethodSelection(task_note_materials=[{"kind": "experience"}]))


def test_selected_bodies_and_direct_references_only(catalog_source, monkeypatch):
    _, methods = catalog_source
    marker = methods / "executed"
    (methods / "first" / "SKILL.md").write_text(
        f"---\nname: same\n---\nBusiness judgment. !`touch {marker}`\n[Not selected](secret.md)"
    )
    (methods / "first" / "business.md").write_text("DIRECT_BUSINESS_REFERENCE")
    (methods / "first" / "secret.md").write_text("UNSELECTED_SECRET")
    from src.agent_skills import load_skill_body

    reads = []

    def selected_only(key, **kwargs):
        reads.append(key)
        return load_skill_body(key, **kwargs)

    monkeypatch.setattr("src.agent_skills.load_skill_body", selected_only)
    result = read_selected_authoring_methods(AuthoringMethodSelection(
        skill_keys=["original/first"],
        skill_references=[{"key": "original/first", "path": "business.md"}],
    ))
    assert reads == ["original/first"]
    assert "Business judgment" in result["methods"][0]["body"]
    assert result["materials"][0]["status"] == "read"
    assert result["skill_references"][0]["content"].endswith("1|DIRECT_BUSINESS_REFERENCE")
    assert "UNSELECTED_SECRET" not in str(result)
    assert "DO_NOT_READ" not in str(result)
    assert not marker.exists()


def test_unavailable_or_unselected_methods_are_not_silently_ignored(catalog_source):
    for key in ("first", "original/unknown", "original/missing"):
        with pytest.raises(ValueError):
            read_selected_authoring_methods(AuthoringMethodSelection(skill_keys=[key]))
    with pytest.raises(ValueError, match="只能属于"):
        AuthoringMethodSelection(skill_keys=["original/first"],
            skill_references=[{"key": "original/second", "path": "SKILL.md"}])
    with pytest.raises(ValueError):
        read_selected_authoring_methods(AuthoringMethodSelection(skill_keys=["original/first"],
            skill_references=[{"key": "original/first", "path": "../second/SKILL.md"}]))


def test_bounded_reads_report_partial_content_and_reject_exhausted_body_budget(catalog_source):
    _, methods = catalog_source
    (methods / "first" / "SKILL.md").write_text("A" * 13000)
    result = read_selected_authoring_methods(AuthoringMethodSelection(skill_keys=["original/first"]))
    assert result["materials"][0]["status"] == "truncated"
    assert result["materials"][0]["characters"] == 12000
    for number in range(4):
        (methods / "first" / f"reference-{number}.md").write_text("R" * 12000)
    with pytest.raises(ValueError, match="未完整准备"):
        read_selected_authoring_methods(AuthoringMethodSelection(skill_keys=["original/first"],
            skill_references=[{"key": "original/first", "path": f"reference-{number}.md"} for number in range(4)]))
