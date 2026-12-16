"""Clutch v1.3 prompt layers adapted to the run-owned Yunbao workspace."""

from __future__ import annotations


def _agent() -> dict:
    return {
        "id": "clutch-agent",
        "name": "云宝助手",
        "agentType": "clutch",
        "builtin": True,
        "markdownDoc": "PROJECT_PROTOCOL",
        "skills": [],
    }


def test_prompt_layers_use_run_environment_rules_mode_and_tool_contract(
    tmp_path, monkeypatch
) -> None:
    from src.agent_prompt import compose_agent_prompt_assembly

    repo = tmp_path / "repo"
    workspace = repo / "packages" / "app"
    (workspace / ".cursor" / "rules").mkdir(parents=True)
    (repo / ".git").mkdir()
    (repo / "AGENTS.md").write_text("ROOT_RULE_TOKEN\n", encoding="utf-8")
    (workspace / "AGENTS.md").write_text("PACKAGE_RULE_TOKEN\n", encoding="utf-8")
    (workspace / ".cursor" / "rules" / "ui.mdc").write_text(
        "CURSOR_RULE_TOKEN\n", encoding="utf-8"
    )

    monkeypatch.setattr("src.user_memory.injection_text", lambda: None)
    monkeypatch.setattr("src.yunbao_notes_context.notes_prompt_addition", lambda _run: "")
    monkeypatch.setattr(
        "src.project_memory.project_memory_prompt_block",
        lambda *args, **kwargs: "",
    )
    monkeypatch.setattr(
        "src.workspace.get_workspace_for_run",
        lambda _run_id: {
            "id": "ws-bound",
            "workspace_path": str(workspace),
            "name": "bound",
        },
    )
    monkeypatch.setattr(
        "src.workspace.get_workspace",
        lambda: {
            "id": "ws-active",
            "workspace_path": "/wrong/active/workspace",
            "name": "active",
        },
    )

    assembly = compose_agent_prompt_assembly(
        _agent(),
        model_name="Model",
        model_api="model-api",
        run_id="run-bound",
        permission_mode="ask",
        user_turn_text="请分析这个项目，不要修改",
    )
    layers = {layer.name: layer.content for layer in assembly.layers}

    assert str(workspace) in layers["env"]
    assert "/wrong/active/workspace" not in assembly.as_system_prompt()
    assert "ROOT_RULE_TOKEN" in layers["rules"]
    assert "PACKAGE_RULE_TOKEN" in layers["rules"]
    assert "CURSOR_RULE_TOKEN" in layers["rules"]
    assert layers["rules"].index("ROOT_RULE_TOKEN") < layers["rules"].index(
        "PACKAGE_RULE_TOKEN"
    )
    assert "Ask" in layers["mode"] and "read-only" in layers["mode"]
    assert "current request's tool definitions" in layers["tools"]
    assert "never claim you lack access" not in layers["tools"]
    assert "Prior assistant prose is not execution evidence" in layers["tools"]
    assert "web_search" in layers["tools"]
    sources = []
    assembly.as_system_prompt(input_sources=sources)
    rules = next(source for source in sources if source["id"] == "rules")
    ids = [part["id"] for part in rules["components"]["items"]]
    assert "AGENTS.md" in ids
    assert "packages/app/AGENTS.md" in ids
    assert "packages/app/.cursor/rules/ui.mdc" in ids


def test_prompt_can_load_bound_skill_bodies_only_when_requested(
    tmp_path, monkeypatch
) -> None:
    from src.agent_prompt import compose_agent_prompt_assembly
    from src.skills_storage import save_registry

    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    monkeypatch.setattr("src.workspace.get_workspace_for_run", lambda _run_id: None)
    monkeypatch.setattr("src.user_memory.injection_text", lambda: None)
    monkeypatch.setattr("src.yunbao_notes_context.notes_prompt_addition", lambda _run: "")
    mount = tmp_path / "skills"
    skill = mount / "review"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text(
        "# Review\n\nFULL_BOUND_SKILL_BODY\n", encoding="utf-8"
    )
    save_registry(
        mounted_directories=[str(mount)],
        skills=[
            {
                "key": "skills/review",
                "label": "Review",
                "source": str(mount),
                "desc": "Review changes",
                "isActiveGlobally": True,
            }
        ],
    )

    compact = compose_agent_prompt_assembly(
        {**_agent(), "skills": ["skills/review"]},
        model_name="Model",
        model_api="model-api",
        run_id="run-skill",
    )
    expanded = compose_agent_prompt_assembly(
        {**_agent(), "skills": ["skills/review"]},
        model_name="Model",
        model_api="model-api",
        run_id="run-skill",
        include_skill_bodies=True,
    )

    assert "FULL_BOUND_SKILL_BODY" not in compact.as_system_prompt()
    assert "FULL_BOUND_SKILL_BODY" in expanded.as_system_prompt()
    for assembly, kind in ((compact, "skill_catalog"), (expanded, "skill_body")):
        sources = []
        assembly.as_system_prompt(input_sources=sources)
        skill_source = next(source for source in sources if source["id"] == "skills")
        assert skill_source["components"]["items"][0]["kind"] == kind
        assert skill_source["components"]["items"][0]["id"] == "skills/review"


def test_main_prompt_adapter_forwards_permission_and_current_turn(monkeypatch) -> None:
    from src.main import _compose_agent_system_prompt
    from src.state import initial_state

    captured: dict = {}

    def _compose(agent, **kwargs):
        captured.update(kwargs)
        return "PROMPT"

    monkeypatch.setattr("src.agent_prompt.compose_agent_system_prompt", _compose)
    state = initial_state("run-prompt-adapter")

    result = _compose_agent_system_prompt(
        _agent(),
        model_name="Model",
        model_api="model-api",
        run_id="run-prompt-adapter",
        state=state,
        permission_mode="plan",
        user_turn_text="按方案执行",
    )

    assert result == "PROMPT"
    assert captured["permission_mode"] == "plan"
    assert captured["user_turn_text"] == "按方案执行"


def test_prompt_has_deliverable_layer_and_only_page_work_uses_html_plan(
    monkeypatch,
) -> None:
    from src.agent_prompt import compose_agent_prompt_assembly

    monkeypatch.setattr("src.workspace.get_workspace_for_run", lambda _run_id: None)
    monkeypatch.setattr("src.user_memory.injection_text", lambda: None)
    monkeypatch.setattr(
        "src.yunbao_notes_context.notes_prompt_addition", lambda _run: ""
    )

    image = compose_agent_prompt_assembly(
        _agent(),
        model_name="Model",
        model_api="model-api",
        user_turn_text="搜索资料并生成一张信息图",
    )
    image_layers = {layer.name: layer.content for layer in image.layers}
    assert "real image" in image_layers["deliverable"]
    assert "propose_plan required" not in image_layers.get("mode", "")

    page = compose_agent_prompt_assembly(
        _agent(),
        model_name="Model",
        model_api="model-api",
        user_turn_text="做一个可以打开看的登录页",
    )
    page_layers = {layer.name: layer.content for layer in page.layers}
    assert "browsable HTML page" in page_layers["deliverable"]
    assert "propose_plan required" in page_layers["mode"]
