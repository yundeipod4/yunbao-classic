"""Tests for agent skill resolution (P2-14)."""

from __future__ import annotations


def test_explicit_all_disabled_does_not_reenable_catalog(skills_data_dir, tmp_path):
    from src.agent_skills import resolve_effective_skill_keys

    skills = [{"key": "source/one", "source": str(tmp_path), "isActiveGlobally": False},
              {"key": "source/two", "source": str(tmp_path), "isActiveGlobally": False}]
    save_registry(skills=skills)
    assert resolve_effective_skill_keys(workspace_path=str(tmp_path)) == []
    assert resolve_effective_skill_keys({"skills": ["source/one"]}, workspace_path=str(tmp_path)) == ["source/one"]
    save_registry(skills=[{"key": "legacy/one", "source": str(tmp_path)}])
    assert resolve_effective_skill_keys(workspace_path=str(tmp_path)) == ["legacy/one"]

from pathlib import Path

import pytest

from src.agent_skills import compose_skills_section, load_skill_body
from src.skills_storage import save_registry


def test_user_skill_invocations_resolve_exact_identity_not_display_label(skills_data_dir, tmp_path):
    from src.agent_skills import SkillInvocationError, resolve_user_skill_invocations

    mount = tmp_path / "methods"
    for name in ("evidence", "review"):
        folder = mount / name
        folder.mkdir(parents=True)
        (folder / "SKILL.md").write_text(f"# {name}")
    save_registry(mounted_directories=[str(mount)], skills=[{
        "key": f"exact/{name}", "source": str(mount), "label": "共同显示名",
    } for name in ("evidence", "review")])
    assert resolve_user_skill_invocations(["exact/evidence", "review", "exact/evidence"]) == (
        "exact/evidence", "exact/review",
    )
    with pytest.raises(SkillInvocationError, match="共同显示名"):
        resolve_user_skill_invocations(["共同显示名"])
    with pytest.raises(SkillInvocationError, match="missing/evidence"):
        resolve_user_skill_invocations(["missing/evidence"])


@pytest.mark.parametrize("value", ["exact/evidence", {"userInvoked": True}, [True], [" "]])
def test_user_skill_invocations_reject_invalid_external_payload(value, skills_data_dir):
    from src.agent_skills import SkillInvocationError, resolve_user_skill_invocations

    with pytest.raises(SkillInvocationError):
        resolve_user_skill_invocations(value)



def test_expert_required_binding_never_uses_same_named_registered_skill(
    skills_data_dir, tmp_path,
) -> None:
    from src.agent_skills import resolve_expert_skill_dependencies

    folder = tmp_path / "mount" / "review"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text("# Review\nUNRELATED_BODY")
    save_registry(mounted_directories=[str(folder.parent)], skills=[{
        "key": "other/review", "source": str(folder.parent), "label": "Review",
    }])
    expert = {"skills": ["original/review"], "skillUsage": {
        "original/review": {"required": True, "when": "Review"},
    }}
    with pytest.raises(ValueError, match="original/review"):
        resolve_expert_skill_dependencies(expert)
    # An unambiguous short alias is still not the bound registry identity.
    expert["skills"] = ["review"]
    expert["skillUsage"] = {"review": {"required": True, "when": "Review"}}
    with pytest.raises(ValueError, match="review"):
        resolve_expert_skill_dependencies(expert)


def test_expert_optional_binding_and_no_bindings_are_valid(skills_data_dir) -> None:
    from src.agent_skills import resolve_expert_skill_dependencies

    save_registry(mounted_directories=[], skills=[])
    assert resolve_expert_skill_dependencies({"skills": []}) == {}
    assert resolve_expert_skill_dependencies({
        "skills": ["missing/review"],
        "skillUsage": {"missing/review": {"required": False, "when": "Review"}},
    }) == {"missing/review": False}


def test_expert_registered_but_removed_skill_file_is_unavailable(skills_data_dir, tmp_path) -> None:
    from src.agent_skills import resolve_expert_skill_dependencies

    save_registry(mounted_directories=[str(tmp_path)], skills=[{
        "key": "exact/review", "source": str(tmp_path), "label": "Review",
    }])
    with pytest.raises(ValueError, match="exact/review"):
        resolve_expert_skill_dependencies({"skills": ["exact/review"], "skillUsage": {
            "exact/review": {"required": True, "when": "Review"},
        }})


def test_expert_method_shows_exact_call_when_display_name_differs(skills_data_dir, tmp_path):
    from src.agent_skills import compose_expert_skill_usage

    folder = tmp_path / "methods" / "evidence"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text("# Evidence\nMETHOD_BODY_NOT_PRELOADED")
    key = "%2Fprivate%2Ftmp%2Fexample%2Fmethods/evidence"
    save_registry(mounted_directories=[str(folder.parent)], skills=[{
        "key": key, "source": str(folder.parent), "relativePath": "evidence",
        "label": "native-evidence-check",
    }])
    section = compose_expert_skill_usage({"skills": [key], "skillUsage": {
        key: {"required": True, "when": "核对实际证据"},
    }})
    assert f"read_skill(key={key!r})" in section
    assert "display name" in section
    assert "Required means available, not unconditional execution" in section
    assert "METHOD_BODY_NOT_PRELOADED" not in section
    missing = compose_expert_skill_usage({"skills": ["missing/evidence"]})
    assert "read_skill(key='missing/evidence')" not in missing


@pytest.fixture
def skills_data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    target = tmp_path / "skills"
    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(target))
    return target


def test_compose_skills_section_includes_linked_skill_md(
    skills_data_dir: Path, tmp_path: Path
) -> None:
    mount = tmp_path / "my-skills"
    skill_dir = mount / "secure-review"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text(
        "# Secure Review\n\nAlways check for secrets before commit.\n",
        encoding="utf-8",
    )
    save_registry(
        mounted_directories=[str(mount)],
        skills=[
            {
                "key": "my-skills/secure-review",
                "label": "Secure Review",
                "source": str(mount.resolve()),
                "desc": "Security checklist",
                "isActiveGlobally": True,
            }
        ],
    )

    section = compose_skills_section(
        ["my-skills/secure-review"], include_bodies=True
    )
    assert "## Attached Skills" in section
    assert "Always check for secrets" in section


def test_compose_skills_catalog_uses_progressive_read(
    skills_data_dir: Path, tmp_path: Path
) -> None:
    mount = tmp_path / "my-skills"
    skill_dir = mount / "secure-review"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text(
        "# Secure Review\n\nAlways check for secrets before commit.\n",
        encoding="utf-8",
    )
    save_registry(
        mounted_directories=[str(mount)],
        skills=[
            {
                "key": "my-skills/secure-review",
                "label": "Secure Review",
                "source": str(mount.resolve()),
                "desc": "Security checklist",
                "isActiveGlobally": True,
            }
        ],
    )

    catalog = compose_skills_section(["my-skills/secure-review"])
    assert "## Skills catalog" in catalog
    assert "Security checklist" in catalog
    assert "Always check for secrets" not in catalog
    assert "read_skill" in catalog


def test_compose_skills_section_ignores_unknown_keys(skills_data_dir: Path) -> None:
    save_registry(mounted_directories=[], skills=[])
    assert compose_skills_section(["missing/key"]) == ""


def test_skill_components_distinguish_catalog_from_injected_body(skills_data_dir, tmp_path):
    folder = tmp_path / "mounted" / "review"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text("  PRIVATE_SKILL_BODY  ")
    save_registry(mounted_directories=[str(folder.parent)], skills=[{
        "key": "mounted/review", "label": "Review", "desc": "Check tests", "source": str(folder.parent),
    }])
    for include_body in (False, True):
        components = []
        text = compose_skills_section(["missing", "mounted/review"], include_bodies=include_body, components=components)
        assert text == compose_skills_section(["missing", "mounted/review"], include_bodies=include_body)
        expected = "PRIVATE_SKILL_BODY" if include_body else "- **Review** (`mounted/review`): Check tests"
        assert components == [{"kind": "skill_body" if include_body else "skill_catalog",
                               "id": "mounted/review", "characters": len(expected), "truncated": False}]


def test_skill_read_captures_actual_file_without_reloading_or_inventing_version(
    skills_data_dir: Path, tmp_path: Path,
) -> None:
    from datetime import datetime

    mount = tmp_path / "skills-source"
    folder = mount / "review"
    folder.mkdir(parents=True)
    path = folder / "SKILL.md"
    body = '---\nname: Review\nversion: "2.1.0"\n---\n# Review\nCheck tests.\n'
    path.write_text(body, encoding="utf-8")
    save_registry(mounted_directories=[str(mount)], skills=[{
        "key": "skills-source/review", "label": "Review", "source": str(mount),
    }])
    read = {}
    result = load_skill_body("skills-source/review", read_metadata=read)
    assert result == compose_skills_section(["skills-source/review"], include_bodies=True)
    assert read == {
        "key": "skills-source/review", "path": str(path.resolve()),
        "readAt": read["readAt"], "declaredVersion": "2.1.0",
        "bodyCharacters": len(body.strip()), "source": "registered_skill_file",
    }
    assert datetime.fromisoformat(read["readAt"]).utcoffset() is not None
    path.write_text("# Changed, no version", encoding="utf-8")
    assert read["declaredVersion"] == "2.1.0"
    later = {}
    load_skill_body("skills-source/review", read_metadata=later)
    assert later["declaredVersion"] is None
    assert later["bodyCharacters"] == len("# Changed, no version")
    missing = {}
    assert load_skill_body("missing/key", read_metadata=missing) == ""
    assert missing == {}
    path.write_text("   ", encoding="utf-8")
    empty = {}
    assert load_skill_body("skills-source/review", read_metadata=empty) == ""
    assert empty == {}


@pytest.mark.parametrize("version", ["x" * 257, "|\n  first\n  second"])
def test_skill_version_metadata_does_not_copy_unbounded_or_multiline_content(
    skills_data_dir: Path, tmp_path: Path, version: str,
) -> None:
    mount = tmp_path / "skills"
    folder = mount / "review"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text(f"---\nversion: {version}\n---\n# Review", encoding="utf-8")
    save_registry(mounted_directories=[str(mount)], skills=[{
        "key": "skills/review", "label": "Review", "source": str(mount),
    }])
    read = {}
    assert load_skill_body("skills/review", read_metadata=read)
    assert read["declaredVersion"] is None
