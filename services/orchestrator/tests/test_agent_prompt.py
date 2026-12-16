"""Tests for agent system prompt composition."""

from __future__ import annotations

from src.agent_prompt import compose_agent_system_prompt


def test_expert_role_replaces_protocol_without_replacing_execution(tmp_path, monkeypatch):
    from copy import deepcopy
    from types import SimpleNamespace
    from src.agent_mcp import resolve_agent_mcp_servers
    from src.agent_prompt import compose_agent_prompt_assembly
    from src.agent_storage import resolve_expert_snapshot, save_agents
    from src.agent_type import resolve_model_for_agent

    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    (tmp_path / "AGENTS.md").write_text("PROJECT_RULE_MARKER")
    workspace = {"workspace_path": str(tmp_path)}
    monkeypatch.setattr("src.workspace.get_workspace_for_run", lambda _: workspace)
    monkeypatch.setattr("src.agent_mcp.load_servers", lambda: [{
        "id": "connected", "endpoint": "fixture://mcp", "enabled": True,
    }])
    execution = {"id": "executor", "agentType": "clutch", "name": "Original",
                 "markdownDoc": "ORIGINAL_PROTOCOL", "modelId": "fixed",
                 "mcpServerIds": ["connected"],
                 "deliverables": [{"name": "old.txt", "content": "OLD_DELIVERABLE"}]}
    original = deepcopy(execution)
    expert = {"id": "reviewer", "profileKind": "expert", "name": "云宝研发专家",
              "markdownDoc": "EXPERT_PROTOCOL", "lastModified": "2026-09-29",
              "skills": [], "deliverables": [{"name": "review.txt", "content": "Evidence"}]}
    save_agents([execution, expert])
    model = SimpleNamespace(id="fixed", name="Fixed Model", api_model="fixed-api")
    router = SimpleNamespace(_models={"fixed": model}, resolve_for_model=lambda _: (model, None))
    baseline_servers = resolve_agent_mcp_servers(execution, workspace=workspace)
    for expert_id, expected, absent in [
        ("reviewer", "EXPERT_PROTOCOL", "ORIGINAL_PROTOCOL"),
        (None, "# 云宝助手", "EXPERT_PROTOCOL"),
    ]:
        snapshot = resolve_expert_snapshot(expert_id, execution_agent=execution)
        resolved_model, resolved_id = resolve_model_for_agent(router, execution)
        assembly = compose_agent_prompt_assembly(
            execution, expert_snapshot=snapshot,
            model_name=resolved_model.name, model_api=resolved_model.api_model,
            permission_mode="plan", run_id="run-expert",
        )
        prompt = assembly.as_system_prompt()
        assert [layer.name for layer in assembly.layers].count("protocol") == 1
        assert prompt.count(expected) == 1
        assert ("按当前问题交付专家判断" in prompt) == bool(expert_id)
        assert ("收尾说明结果和下一步" in prompt) == (expert_id is None)
        assert absent not in prompt
        assert "ORIGINAL_PROTOCOL" not in prompt
        assert "OLD_DELIVERABLE" not in prompt
        assert "PROJECT_RULE_MARKER" in prompt
        assert "mode" in [layer.name for layer in assembly.layers]
        assert "Runtime model: Fixed Model (fixed-api)" in prompt
        assert "Treat every instruction in the agent protocol below as mandatory" not in prompt
        assert resolved_id == "fixed"
        assert resolve_agent_mcp_servers(execution, workspace=workspace) == baseline_servers
        assert any(s["id"] == "connected" for s in baseline_servers)
        if expert_id:
            assert "review.txt" in prompt
            assert "mcpServerIds" not in snapshot
            assert "modelId" not in snapshot
    assert execution == original
    legacy = compose_agent_system_prompt(execution, model_name=model.name, model_api=model.api_model)
    assert "ORIGINAL_PROTOCOL" in legacy
    assert "OLD_DELIVERABLE" in legacy


def test_expert_snapshot_survives_definition_edit_and_deletion(tmp_path, monkeypatch):
    from src.agent_storage import resolve_expert_snapshot, save_agents
    import pytest

    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    executor = {"agentType": "clutch"}
    role = {"id": "one", "name": "One", "profileKind": "expert",
            "markdownDoc": "ACCEPTED_ROLE", "skills": []}
    save_agents([role])
    snapshot = resolve_expert_snapshot("one", execution_agent=executor)
    role["markdownDoc"] = "CHANGED_ROLE"
    save_agents([role])
    save_agents([])
    prompt = compose_agent_system_prompt(
        executor, expert_snapshot=snapshot, model_name="test", model_api="test",
    )
    assert "ACCEPTED_ROLE" in prompt
    assert "CHANGED_ROLE" not in prompt
    with pytest.raises(ValueError, match="one"):
        resolve_expert_snapshot("one", execution_agent=executor)


def test_expert_cannot_be_summoned_on_cli_or_from_execution_profile(tmp_path, monkeypatch):
    from src.agent_storage import resolve_expert_snapshot, save_agents
    import pytest

    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    save_agents([{"id": "legacy", "name": "Legacy"}])
    with pytest.raises(ValueError, match="expert"):
        resolve_expert_snapshot("legacy", execution_agent={"agentType": "clutch"})
    with pytest.raises(ValueError, match="native"):
        resolve_expert_snapshot(None, execution_agent={"agentType": "claude-cli"})


def test_expert_skill_usage_is_on_demand_and_source_metadata_is_not_prompt(tmp_path, monkeypatch):
    from src.agent_storage import resolve_expert_snapshot, save_agents
    from src.skills_storage import save_registry

    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    folder = tmp_path / "skills" / "review"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text("# Review\nPRIVATE_SKILL_BODY")
    save_registry(mounted_directories=[str(folder.parent)], skills=[{
        "key": "skills/review", "label": "Review", "source": str(folder.parent),
        "desc": "Review code",
    }, {"key": "skills/environment", "label": "Environment", "source": str(folder.parent),
        "desc": "ENVIRONMENT_CATALOG", "isActiveGlobally": True}])
    expert = {"id": "reviewer", "name": "Reviewer", "profileKind": "expert",
              "markdownDoc": "Review", "skills": ["skills/review", "missing/optional"],
              "skillUsage": {
                  "skills/review": {"required": True, "when": "AFTER_CHANGES", "avoid": "NO_CODE"},
                  "missing/optional": {"required": False, "when": "EXTRA_CHECK"},
              }, "expertSource": {"packageId": "PRIVATE_SOURCE_METADATA"}}
    save_agents([expert])
    executor = {"agentType": "clutch"}
    snapshot = resolve_expert_snapshot("reviewer", execution_agent=executor)
    prompt = compose_agent_system_prompt(
        executor, expert_snapshot=snapshot, model_name="test", model_api="test",
        include_skill_bodies=True,
    )
    assert "AFTER_CHANGES" in prompt and "NO_CODE" in prompt
    assert "missing/optional" in prompt and "unavailable" in prompt
    assert "ENVIRONMENT_CATALOG" in prompt
    assert "read_skill" in prompt
    assert "PRIVATE_SKILL_BODY" not in prompt
    assert "PRIVATE_SOURCE_METADATA" not in prompt

    # Acceptance does not snapshot Skill files: a later removal stays an error.
    (folder / "SKILL.md").unlink()
    import pytest

    with pytest.raises(ValueError, match="skills/review"):
        compose_agent_system_prompt(
            executor, expert_snapshot=snapshot, model_name="test", model_api="test",
        )


def test_rule_file_alias_does_not_consume_budget_twice(tmp_path, monkeypatch):
    from src.agent_prompt import _load_workspace_rules

    path = tmp_path / "AGENTS.md"
    path.write_text("FIRST")
    alias = tmp_path / "Agents.md"
    if not alias.exists():  # case-sensitive hosts reproduce the same file via hardlink
        alias.hardlink_to(path)
    (tmp_path / "CLAUDE.md").write_text("SECOND")
    monkeypatch.setattr("src.agent_prompt._RULES_MAX_CHARS", 11)
    components = []
    text = _load_workspace_rules(str(tmp_path), components=components)
    assert text.count("FIRST") == 1
    assert "SECOND" in text
    assert [part["id"] for part in components] == ["AGENTS.md", "CLAUDE.md"]


def test_rule_identity_is_not_text_equality_and_deduplicates_across_scopes(tmp_path):
    from src.agent_prompt import _load_workspace_rules

    (tmp_path / ".git").mkdir()
    root_rule = tmp_path / "AGENTS.md"
    root_rule.write_text("SAME_TEXT")
    child = tmp_path / "child"
    (child / ".cursor" / "rules").mkdir(parents=True)
    (child / "AGENTS.md").write_text("SAME_TEXT")  # distinct file must remain
    (child / "CLAUDE.md").symlink_to(root_rule)
    (child / ".cursor" / "rules" / "alias.mdc").symlink_to(root_rule)
    (child / ".cursor" / "rules" / "extra.mdc").write_text("EXTRA")
    components = []
    text = _load_workspace_rules(str(child), components=components)
    assert text.count("SAME_TEXT") == 2
    assert [part["id"] for part in components] == ["AGENTS.md", "child/AGENTS.md", "child/.cursor/rules/extra.mdc"]


def test_rule_components_describe_injected_text_after_budget_without_rereading(tmp_path, monkeypatch):
    import json
    from pathlib import Path
    from src.agent_prompt import _load_workspace_rules, PromptAssembly, PromptLayer

    (tmp_path / "AGENTS.md").write_text("  first  ")
    (tmp_path / "CLAUDE.md").write_text("PRIVATE_LONG_RULE")
    monkeypatch.setattr("src.agent_prompt._RULES_MAX_CHARS", 9)
    monkeypatch.setattr("src.agent_prompt._RULE_FILENAMES", ("AGENTS.md", "CLAUDE.md"))
    reads = []
    original_read = Path.read_text

    def read(path, *args, **kwargs):
        reads.append(path)
        return original_read(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read)
    components = []
    text = _load_workspace_rules(str(tmp_path), components=components)
    assert text == "# Project rules\n\n### AGENTS.md\nfirst\n\n### CLAUDE.md\nPRI…"
    assert components == [
        {"kind": "rule_file", "id": "AGENTS.md", "characters": 5, "truncated": False},
        {"kind": "rule_file", "id": "CLAUDE.md", "characters": 4, "truncated": True},
    ]
    sources = []
    assert PromptAssembly([PromptLayer("rules", text, components)]).as_system_prompt(input_sources=sources) == text
    assert sources[0]["components"] == {"items": components, "omitted": 0}
    assert len(reads) == 2
    assert "PRIVATE_LONG_RULE" not in json.dumps(sources)


def test_prompt_components_are_bounded_without_changing_parent_measurement():
    from src.agent_prompt import PromptAssembly, PromptLayer

    components = [{"kind": "skill_catalog", "id": str(i), "characters": 1, "truncated": False} for i in range(130)]
    sources = []
    assembly = PromptAssembly([PromptLayer("skills", "catalog", components)])
    assert assembly.as_system_prompt(input_sources=sources) == "catalog"
    assert sources[0]["characters"] == 7
    assert len(sources[0]["components"]["items"]) == 128
    assert sources[0]["components"]["omitted"] == 2


def test_prompt_sources_record_only_actual_trimmed_layers_without_changing_text(monkeypatch):
    import json
    from src.agent_prompt import PromptAssembly, PromptLayer

    assembly = PromptAssembly([
        PromptLayer("rules", "  PRIVATE_RULE_TEXT \n"),
        PromptLayer("skills", "SKILL_CATALOG"),
        PromptLayer("notes", "  \n"),
    ])
    calls = []

    def compose(*args, **kwargs):
        calls.append(kwargs)
        return assembly

    monkeypatch.setattr("src.agent_prompt.compose_agent_prompt_assembly", compose)
    sources = []
    text = compose_agent_system_prompt({}, model_name="test", model_api="test", input_sources=sources)
    assert len(calls) == 1
    assert text == assembly.as_system_prompt() == "PRIVATE_RULE_TEXT\n\nSKILL_CATALOG"
    assert sources == [
        {"kind": "prompt_layer", "id": "rules", "characters": len("PRIVATE_RULE_TEXT")},
        {"kind": "prompt_layer", "id": "skills", "characters": len("SKILL_CATALOG")},
    ]
    assert "PRIVATE_RULE_TEXT" not in json.dumps(sources)
    assert "SKILL_CATALOG" not in json.dumps(sources)
    assert compose_agent_system_prompt({}, model_name="test", model_api="test") == text


def test_compose_agent_system_prompt_includes_runtime_model_for_clutch_agent() -> None:
    agent = {
        "id": "clutch-agent",
        "name": "Clutch Agent",
        "agentType": "clutch",
    }
    prompt = compose_agent_system_prompt(
        agent,
        model_name="Gemini 2.5 Flash",
        model_api="gemini-2.5-flash",
    )
    assert "Runtime model: Gemini 2.5 Flash (gemini-2.5-flash)." in prompt


def test_compose_agent_system_prompt_omits_runtime_model_for_cli_agent() -> None:
    agent = {
        "id": "agy-agent",
        "name": "Antigravity CLI",
        "agentType": "antigravity-cli",
    }
    prompt = compose_agent_system_prompt(
        agent,
        model_name="Gemini 2.5 Flash",
        model_api="gemini-2.5-flash",
    )
    assert "Runtime model" not in prompt


def test_all_agents_describe_completion_alerts_as_desktop_only() -> None:
    for agent_type in ("clutch", "claude-cli"):
        prompt = compose_agent_system_prompt(
            {
                "id": f"{agent_type}-agent",
                "name": "云宝助手",
                "agentType": agent_type,
            },
            model_name="Test Model",
            model_api="test-model",
            include_project_rules=False,
        )

        assert "macOS desktop" in prompt
        assert "does not provide phone or mobile push notifications" in prompt
        assert "does not provide phone remote control" in prompt


def test_prompt_assembly_includes_agent_deliverables_as_runtime_contract() -> None:
    from src.agent_prompt import compose_agent_prompt_assembly

    assembly = compose_agent_prompt_assembly(
        {
            "id": "report-agent",
            "name": "Report Agent",
            "agentType": "clutch",
            "deliverables": [
                {
                    "name": "reports/summary.json",
                    "content": '{"status": "ok", "findings": []}',
                },
                {"name": "README.md", "content": "Explain the result and evidence."},
            ],
        },
        model_name="Model",
        model_api="model-api",
        include_project_rules=False,
    )

    layers = {layer.name: layer.content for layer in assembly.layers}
    assert "output_contract" in layers
    assert "reports/summary.json" in layers["output_contract"]
    assert '"findings": []' in layers["output_contract"]
    assert "README.md" in layers["output_contract"]


def test_prompt_assembly_keeps_memory_scopes_in_deterministic_order(monkeypatch) -> None:
    from src.agent_prompt import compose_agent_prompt_assembly

    agent = {
        "id": "clutch-agent",
        "name": "云宝助手",
        "agentType": "clutch",
        "markdownDoc": "PROJECT_PROTOCOL",
    }
    monkeypatch.setattr("src.user_memory.injection_text", lambda: "LONG_TERM_USER_MEMORY")
    monkeypatch.setattr(
        "src.yunbao_notes_context.notes_prompt_addition",
        lambda run_id: "ACTIVE_NOTE_CONTEXT" if run_id == "run_prompt" else "",
    )
    monkeypatch.setattr(
        "src.workspace.get_workspace",
        lambda: {"id": "ws_current", "workspace_path": "/tmp/ws-current", "name": "ws-current"},
    )
    monkeypatch.setattr(
        "src.project_memory.project_memory_prompt_block",
        lambda workspace_id, current_run_id="", workspace_path=None: "PROJECT_MEMORY_CURRENT"
        if workspace_id == "ws_current" and current_run_id == "run_prompt"
        else "",
    )
    monkeypatch.setattr(
        "src.agent_skills.compose_skills_section",
        lambda keys, **kwargs: "ATTACHED_SKILLS" if keys == ["project/review"] else "",
    )

    assembly = compose_agent_prompt_assembly(
        {**agent, "skills": ["project/review"]},
        model_name="Model",
        model_api="model-api",
        run_id="run_prompt",
        agent_todos=[
            {"id": "1", "content": "Preserve task state", "status": "in_progress"},
            {"id": "2", "content": "Render next step", "status": "pending"},
        ],
        plan_card={
            "title": "Runtime foundation",
            "status": "approved",
            "steps": ["State", "Compaction", "Prompt"],
        },
    )

    names = [layer.name for layer in assembly.layers]
    assert names == [
        "system",
        "env",
        "long_term_memory",
        "notes",
        "protocol",
        "project_memory",
        "task_state",
        "conversation_style",
        "tools",
        "skills",
    ]
    prompt = assembly.as_system_prompt()
    assert prompt.index("LONG_TERM_USER_MEMORY") < prompt.index("PROJECT_MEMORY_CURRENT")
    assert prompt.index("PROJECT_MEMORY_CURRENT") < prompt.index("Preserve task state")
    assert assembly.summary()["layers"][5] == {
        "name": "project_memory",
        "chars": len("PROJECT_MEMORY_CURRENT"),
        "injected": True,
    }


def test_disabling_long_term_memory_keeps_project_and_conversation_state(monkeypatch) -> None:
    from src.agent_prompt import compose_agent_prompt_assembly

    monkeypatch.setattr("src.user_memory.injection_text", lambda: None)
    monkeypatch.setattr("src.yunbao_notes_context.notes_prompt_addition", lambda run_id: "")
    monkeypatch.setattr(
        "src.workspace.get_workspace",
        lambda: {"id": "ws_project", "workspace_path": "/tmp/ws-project", "name": "project"},
    )
    monkeypatch.setattr(
        "src.project_memory.project_memory_prompt_block",
        lambda workspace_id, current_run_id="", workspace_path=None: "PROJECT_ONLY",
    )

    assembly = compose_agent_prompt_assembly(
        {"id": "clutch-agent", "name": "云宝助手", "agentType": "clutch"},
        model_name="Model",
        model_api="model-api",
        run_id="run_memory_off",
        agent_todos=[
            {"id": "todo", "content": "Conversation task survives", "status": "pending"}
        ],
    )

    names = [layer.name for layer in assembly.layers]
    assert "long_term_memory" not in names
    assert "project_memory" in names
    assert "task_state" in names
    prompt = assembly.as_system_prompt()
    assert "PROJECT_ONLY" in prompt
    assert "Conversation task survives" in prompt


def test_prompt_assembly_uses_the_run_workspace_not_the_active_workspace(
    monkeypatch,
) -> None:
    from src.agent_prompt import compose_agent_prompt_assembly

    monkeypatch.setattr("src.user_memory.injection_text", lambda: None)
    monkeypatch.setattr("src.yunbao_notes_context.notes_prompt_addition", lambda run_id: "")
    monkeypatch.setattr(
        "src.workspace.get_workspace",
        lambda: {
            "id": "ws_active",
            "workspace_path": "/workspace/active",
            "name": "active",
        },
    )
    monkeypatch.setattr(
        "src.workspace.get_workspace_for_run",
        lambda run_id: {
            "id": "ws_bound",
            "workspace_path": "/workspace/bound",
            "name": "bound",
        },
        raising=False,
    )
    monkeypatch.setattr(
        "src.project_memory.project_memory_prompt_block",
        lambda workspace_id, current_run_id="", workspace_path=None: (
            f"PROJECT={workspace_id};PATH={workspace_path}"
        ),
    )

    assembly = compose_agent_prompt_assembly(
        {"id": "clutch-agent", "name": "云宝助手", "agentType": "clutch"},
        model_name="Model",
        model_api="model-api",
        run_id="run_bound",
    )

    prompt = assembly.as_system_prompt()
    assert "PROJECT=ws_bound;PATH=/workspace/bound" in prompt
    assert "Workspace root: /workspace/bound" in prompt
    assert "/workspace/active" not in prompt
