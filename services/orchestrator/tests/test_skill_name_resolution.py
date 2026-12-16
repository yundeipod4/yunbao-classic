from pathlib import Path

import pytest

from src.agent_skills import load_skill_body
from src.builtin_tools import execute_builtin_tool, list_builtin_tools
from src.skills_storage import save_registry


@pytest.fixture
def registered(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))

    def register(keys):
        entries = []
        for key in keys:
            root, segment = key.split("/", 1)
            source = tmp_path / root
            path = source / segment / "SKILL.md"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(f"# Registered {key}\nBody for {key}", encoding="utf-8")
            entries.append({"key": key, "source": str(source), "label": key})
        save_registry(skills=entries, mounted_directories=[])
        return entries

    return register


@pytest.mark.parametrize("tool", ["read_skill", "load_skill"])
@pytest.mark.parametrize("reference", [False, True])
def test_managed_reader_denies_unselected_and_short_keys_before_loading(
    registered, tool, reference,
):
    registered(["mounted/review", "other/review"])
    for key in ("other/review", "review"):
        metadata = {}
        arguments = {"key": key, "userInvoked": True}
        if reference:
            arguments["path"] = "references/guide.md"
        result = execute_builtin_tool(
            tool, arguments, skill_read=metadata,
            skill_keys=("mounted/review",), skill_invocations=("other/review",),
        )
        assert result.startswith("Error executing tool:")
        assert "not accepted" in result and "Body for" not in result
        assert metadata == {}


@pytest.mark.parametrize("tool", ["read_skill", "load_skill"])
@pytest.mark.parametrize("reference", [False, True])
def test_managed_reader_requires_host_invocation_not_model_claim(
    registered, tool, reference,
):
    entries = registered(["mounted/review"])
    folder = Path(entries[0]["source"]) / "review"
    (folder / "guide.md").write_text("Explicit-only reference")
    metadata = {}
    arguments = {
        "key": "mounted/review", "userInvoked": True,
        "skill_invocations": ["mounted/review"], "explicit_skill_keys": [],
    }
    if reference:
        arguments["path"] = "guide.md"
    result = execute_builtin_tool(
        tool, arguments, skill_read=metadata,
        skill_keys=("mounted/review",), explicit_skill_keys=("mounted/review",),
    )
    assert result.startswith("Error executing tool:")
    assert "explicit user invocation" in result
    assert "Body for" not in result and "Explicit-only reference" not in result
    assert metadata == {}


@pytest.mark.parametrize("explicit", [False, True])
def test_managed_reader_reuses_body_provenance_and_reference_reader(registered, explicit):
    entries = registered(["mounted/review"])
    folder = Path(entries[0]["source"]) / "review"
    (folder / "guide.md").write_text("Scoped reference")
    metadata = {}
    scope = {
        "skill_keys": ("mounted/review",),
        "explicit_skill_keys": ("mounted/review",) if explicit else (),
        "skill_invocations": ("mounted/review",) if explicit else (),
    }
    body = execute_builtin_tool("read_skill", {"key": "mounted/review"},
                                skill_read=metadata, **scope)
    assert "Body for mounted/review" in body
    assert metadata["key"] == "mounted/review"
    metadata.clear()
    reference = execute_builtin_tool(
        "read_skill", {"key": "mounted/review", "path": "guide.md"},
        skill_read=metadata, **scope,
    )
    assert "1|Scoped reference" in reference
    assert metadata["key"] == "mounted/review"
    assert metadata["relativePath"] == "guide.md"
    assert metadata["path"] == str(folder / "guide.md")
    escaped = execute_builtin_tool(
        "read_skill", {"key": "mounted/review", "path": "../secret.md"}, **scope,
    )
    assert escaped.startswith("Error executing tool:") and "must be relative" in escaped


def test_empty_managed_scope_cannot_be_expanded_by_user_invocation(registered):
    registered(["mounted/review"])
    result = execute_builtin_tool(
        "read_skill", {"key": "mounted/review"}, skill_keys=(),
        skill_invocations=("mounted/review",),
    )
    assert result.startswith("Error executing tool:") and "not accepted" in result


@pytest.mark.parametrize("tool", ["read_skill", "load_skill"])
def test_unique_short_name_reads_registered_file_and_keeps_provenance(registered, tool):
    entries = registered(["mounted/review"])
    metadata = {}
    result = execute_builtin_tool(tool, {"key": "review"}, skill_read=metadata)
    assert "Body for mounted/review" in result
    assert metadata["key"] == "mounted/review"
    assert metadata["path"] == str(Path(entries[0]["source"]) / "review/SKILL.md")
    assert metadata["source"] == "registered_skill_file"


def test_ambiguous_short_name_fails_with_available_keys_without_claiming_read(registered):
    registered(["project/review", "global/review"])
    metadata = {}
    result = execute_builtin_tool("read_skill", {"key": "review"}, skill_read=metadata)
    assert result.startswith("Error executing tool:")
    assert "ambiguous" in result.lower()
    assert "project/review" in result and "global/review" in result
    assert "Body for" not in result
    assert metadata == {}


def test_exact_key_still_selects_its_own_registered_source(registered):
    registered(["project/review", "global/review"])
    metadata = {}
    assert "Body for global/review" in load_skill_body("global/review", read_metadata=metadata)
    assert metadata["key"] == "global/review"


def test_unique_nested_name_uses_the_full_catalog_key(registered):
    registered(["mounted/team/review"])
    metadata = {}
    assert "Body for mounted/team/review" in load_skill_body("review", read_metadata=metadata)
    assert metadata["key"] == "mounted/team/review"


def test_missing_exact_file_does_not_fall_back_to_another_source(registered):
    entries = registered(["project/review", "global/review"])
    Path(entries[0]["source"], "review/SKILL.md").unlink()
    metadata = {}
    assert load_skill_body("project/review", read_metadata=metadata) == ""
    assert metadata == {}


def test_missing_name_suggests_catalog_identity_without_reading_or_enabling(registered):
    from src.skills_storage import load_registry

    registered(["mounted/ctyun-ppt-skill", "other/ctyun-solo"])
    before = load_registry()
    metadata = {}
    result = execute_builtin_tool("read_skill", {"key": "ctyun-ppt"}, skill_read=metadata)
    assert "not found" in result
    assert "mounted/ctyun-ppt-skill" in result
    assert "other/ctyun-solo" not in result
    assert "Body for" not in result and metadata == {}
    assert load_registry() == before


@pytest.mark.parametrize("key", ["reviewer", "other/review", "Review"])
def test_missing_key_does_not_guess_similar_names_or_drop_mount(registered, key):
    registered(["mounted/review"])
    metadata = {}
    result = execute_builtin_tool("read_skill", {"key": key}, skill_read=metadata)
    assert result.startswith("Error executing tool:")
    assert "catalog key" in result
    assert "Body for" not in result
    assert metadata == {}


def test_skill_body_exposes_registered_source_and_reference_reading(registered):
    entries = registered(["mounted/review"])
    folder = Path(entries[0]["source"]) / "review"
    body = load_skill_body("review")
    assert str(folder / "SKILL.md") in body
    assert 'read_skill' in body and 'path' in body
    assert 'mounted/review' in body
    schema = next(tool for tool in list_builtin_tools() if tool["name"] == "read_skill")
    assert {"path", "offset", "limit"} <= schema["inputSchema"]["properties"].keys()


@pytest.mark.parametrize("tool", ["read_skill", "load_skill"])
def test_skill_reference_reads_same_registered_source_without_workspace_access(
    registered, tmp_path, tool,
):
    entries = registered(["mounted/review", "other/review"])
    for entry in entries:
        folder = Path(entry["source"]) / "review/references"
        folder.mkdir()
        (folder / "guide.md").write_text(f"Evidence from {entry['key']}\nsecond\nthird")
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    metadata = {}
    reference = Path(entries[0]["source"]) / "review/references/guide.md"
    result = execute_builtin_tool(tool, {
        "key": "mounted/review", "path": "references/guide.md", "offset": 1, "limit": 2,
    }, workspace_path=str(workspace), skill_read=metadata)
    assert "1|Evidence from mounted/review" in result and "2|second" in result
    assert "third" not in result and "Evidence from other/review" not in result
    assert str(reference) in result
    assert metadata["key"] == "mounted/review"
    assert metadata["path"] == str(reference)
    # Reference evidence identifies the file; it does not claim a SKILL.md body load.
    assert metadata["relativePath"] == "references/guide.md"
    assert metadata["declaredVersion"] is None
    normal = execute_builtin_tool("read_file", {"path": str(reference)}, workspace_path=str(workspace))
    assert normal.startswith("Error executing tool:")


@pytest.mark.parametrize("requested", ["../secret.txt", "absolute", "outside-link.md", "missing.md", "references"])
def test_skill_reference_rejects_escape_and_missing_without_falling_back_to_body(
    registered, tmp_path, requested,
):
    entries = registered(["mounted/review"])
    folder = Path(entries[0]["source"]) / "review"
    secret = folder.parent / "secret.txt"
    secret.write_text("PRIVATE_SENTINEL")
    (folder / "outside-link.md").symlink_to(secret)
    (folder / "references").mkdir()
    path = str(secret) if requested == "absolute" else requested
    metadata = {}
    result = execute_builtin_tool("read_skill", {"key": "review", "path": path}, skill_read=metadata)
    assert result.startswith("Error executing tool:")
    assert "PRIVATE_SENTINEL" not in result and "Body for mounted/review" not in result
    assert metadata == {}


def test_skill_reference_keeps_ignore_rules_and_internal_links(registered):
    entries = registered(["mounted/review"])
    folder = Path(entries[0]["source"]) / "review"
    (folder / "guide.md").write_text("Reference evidence")
    (folder / "internal-link.md").symlink_to(folder / "guide.md")
    (folder / ".clutchignore").write_text("private.md\n")
    (folder / "private.md").write_text("PRIVATE_SENTINEL")
    (folder / "hidden-link.md").symlink_to(folder / "private.md")
    allowed = execute_builtin_tool("read_skill", {"key": "review", "path": "internal-link.md"})
    assert "1|Reference evidence" in allowed
    denied = execute_builtin_tool("read_skill", {"key": "review", "path": "private.md"})
    assert denied.startswith("Error executing tool:") and "PRIVATE_SENTINEL" not in denied
    alias = execute_builtin_tool("read_skill", {"key": "review", "path": "hidden-link.md"})
    assert alias.startswith("Error executing tool:") and "PRIVATE_SENTINEL" not in alias


def test_skill_reference_does_not_change_ambiguous_or_missing_source_rules(registered):
    entries = registered(["mounted/review", "other/review"])
    ambiguous = execute_builtin_tool("read_skill", {"key": "review", "path": "guide.md"})
    assert ambiguous.startswith("Error executing tool:") and "ambiguous" in ambiguous
    folder = Path(entries[0]["source"]) / "review"
    (folder / "guide.md").write_text("Do not read without registered SKILL.md")
    (folder / "SKILL.md").unlink()
    missing = execute_builtin_tool("read_skill", {"key": "mounted/review", "path": "guide.md"})
    assert missing.startswith("Error executing tool:") and "not found" in missing


def test_skill_reference_uses_existing_size_bound_and_does_not_execute_scripts(registered):
    from src.builtin_tools import _MAX_READ_CHARS

    entries = registered(["mounted/review"])
    folder = Path(entries[0]["source"]) / "review"
    sentinel = folder / "executed"
    (folder / "sample.py").write_text(f"from pathlib import Path\nPath({str(sentinel)!r}).touch()")
    result = execute_builtin_tool("read_skill", {"key": "review", "path": "sample.py"})
    assert "1|from pathlib" in result and not sentinel.exists()
    (folder / "large.txt").write_text("x" * (_MAX_READ_CHARS + 20))
    large = execute_builtin_tool("read_skill", {"key": "review", "path": "large.txt"})
    assert "[truncated]" in large and len(large) < _MAX_READ_CHARS + 1000
