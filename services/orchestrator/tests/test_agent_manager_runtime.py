from __future__ import annotations
from src.llm.router import ModelSpec

from types import SimpleNamespace

import pytest


def test_expert_profile_roundtrip_keeps_legacy_execution_and_missing_dependency_draft(
    tmp_path, monkeypatch,
) -> None:
    from fastapi.testclient import TestClient
    from src.main import app

    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    legacy = {"id": "old", "name": "Old", "markdownDoc": "OLD_ROLE",
              "modelId": "fixed", "mcpServerIds": ["connected"]}
    expert = {
        "id": "reviewer", "name": "云宝研发专家", "profileKind": "expert",
        "markdownDoc": "REVIEW_ROLE", "lastModified": "2026-09-29",
        "skills": ["registered/review"],
        "skillUsage": {"registered/review": {"required": True, "when": "改动后核验"}},
        "tags": ["研发"],
        "expertSource": {"packageId": "independent", "adaptationNotes": ["独立编写"]},
    }
    client = TestClient(app)
    assert client.post("/api/agents", json={"agents": [legacy, expert]}).status_code == 200
    saved = {a["id"]: a for a in client.get("/api/agents").json()["agents"]}
    assert "profileKind" not in saved["old"]
    assert saved["old"]["modelId"] == "fixed"
    assert saved["old"]["mcpServerIds"] == ["connected"]
    for key, value in expert.items():
        assert saved["reviewer"][key] == value


@pytest.mark.parametrize("invalid", [
    {"profileKind": "role-ish"},
    {"skillUsage": {"other/review": {"required": True, "when": "核验"}}},
    {"skillUsage": {"registered/review": {"required": "false", "when": "核验"}}},
    {"skills": "registered/review"},
    {"modelId": "secret-model-switch"},
    {"mcpServerIds": ["unexpected-connection"]},
    {"agentType": "claude-cli"},
    {"markdownDoc": "  "},
])
def test_expert_profile_invalid_save_does_not_replace_existing_agents(
    tmp_path, monkeypatch, invalid,
) -> None:
    from fastapi.testclient import TestClient
    from src.agent_storage import save_agents
    from src.main import app

    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    save_agents([{"id": "keep", "name": "Keep"}])
    path = tmp_path / "agents" / "agents.json"
    before = path.read_bytes()
    expert = {"id": "reviewer", "name": "Reviewer", "profileKind": "expert",
              "markdownDoc": "Review carefully", "skills": ["registered/review"], **invalid}
    response = TestClient(app).post("/api/agents", json={"agents": [expert]})
    assert response.status_code == 400
    assert path.read_bytes() == before


def test_expert_preview_uses_role_composer_and_reports_missing_required_skill(
    tmp_path, monkeypatch,
) -> None:
    from fastapi.testclient import TestClient
    from src.agent_prompt import compose_agent_prompt_assembly
    from src.agent_storage import save_agents
    from src.main import app

    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    model = SimpleNamespace(name="Test", api_model="test", id="test")
    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(
        get_active_model=lambda: model, active_model_id="test",
    ))
    expert = {"id": "reviewer", "name": "Reviewer", "profileKind": "expert",
              "markdownDoc": "ROLE_ONLY", "skills": []}
    save_agents([expert])
    captured = []

    def compose(agent, **kwargs):
        captured.append((agent, kwargs.get("expert_snapshot")))
        return compose_agent_prompt_assembly(agent, **kwargs)

    monkeypatch.setattr("src.agent_prompt.compose_agent_prompt_assembly", compose)
    client = TestClient(app)
    response = client.get("/api/agents/reviewer/prompt-assembly")
    assert response.status_code == 200
    assert captured[0][0]["id"] == "clutch-agent"
    assert captured[0][1]["id"] == "reviewer"
    assert response.json()["preview"] is True
    assert response.json()["execution_agent_id"] == "clutch-agent"
    assert "ROLE_ONLY" not in response.text

    expert.update(skills=["missing/review"], skillUsage={
        "missing/review": {"required": True, "when": "Review"},
    })
    save_agents([expert])
    response = client.get("/api/agents/reviewer/prompt-assembly")
    assert response.status_code == 400
    assert "missing/review" in response.text


def test_agent_manager_exposes_runtime_prompt_layer_summary(
    tmp_path, monkeypatch
) -> None:
    from fastapi.testclient import TestClient

    from src.main import app

    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path / "preferences"))
    monkeypatch.setattr("src.workspace.get_workspace", lambda: None)

    class _Router:
        active_model_id = "test-model"

        def get_active_model(self):
            return ModelSpec(id="test-model",
                name="Test Model",
                api_model="test-model", provider_id="custom", base_url="https://fixture.invalid", capabilities=("text", "tools"))

    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())

    response = TestClient(app).get(
        "/api/agents/clutch-agent/prompt-assembly"
    )

    assert response.status_code == 200
    body = response.json()
    assert body["agent_id"] == "clutch-agent"
    assert body["layer_count"] >= 3
    names = [layer["name"] for layer in body["layers"]]
    assert "system" in names
    assert "env" in names
    assert "tools" in names


@pytest.mark.asyncio
async def test_plain_chat_completion_fails_when_agent_deliverable_is_missing(
    tmp_path,
    monkeypatch,
) -> None:
    from src import main
    from src.chat_runner import ChatTurnRequest
    from src.state import initial_state

    monkeypatch.setattr(
        "src.agent_storage.get_agent_by_id",
        lambda _agent_id: {
            "id": "report-agent",
            "name": "Report Agent",
            "agentType": "clutch",
            "deliverables": [
                {"name": "reports/result.json", "content": "JSON result"},
            ],
        },
    )

    async def fake_reply(*_args, **_kwargs):
        return (
            "Report Agent",
            "HTTP",
            "任务已完成。",
            [],
            None,
            None,
            [],
            None,
            None,
            False,
        )

    monkeypatch.setattr(main, "_llm_chat_reply", fake_reply)
    monkeypatch.setattr(main, "_plain_chat_system_suffix", lambda **_kwargs: _async_text(""))

    class _Events:
        turn_id = "deliverable-turn"

        async def active_agent(self, _name: str) -> None:
            return None

        async def emit(self, _kind: str, _payload: object) -> None:
            return None

        async def injected(
            self,
            _text: str,
            _client_message_id: str | None,
        ) -> None:
            return None

    result = await main._execute_chat_runner_turn(
        ChatTurnRequest(
            run_id="run-deliverable",
            text="生成报告",
            agent_id="report-agent",
            workspace_path=str(tmp_path),
        ),
        initial_state("run-deliverable"),
        _Events(),
    )

    assert result.state_patch is not None
    assert result.state_patch["status"] == "failed"
    assert result.assistant_blocks == (
        {
            "kind": "verification",
            "suffix": "verification",
            "payload": result.assistant_blocks[0]["payload"],
        },
    )
    assert result.assistant_blocks[0]["payload"]["conclusion"] == "failed"
    assert "reports/result.json" in result.reply_text


async def _async_text(value: str) -> str:
    return value



def test_mcp_client_exposes_resource_protocol_methods(monkeypatch) -> None:
    from src.mcp_client import McpClient

    client = McpClient("test", "test")

    def _call(method, params=None, timeout=5.0):
        if method == "resources/list":
            return {"resources": [{"uri": "memo://one", "name": "One"}]}
        assert method == "resources/read"
        assert params == {"uri": "memo://one"}
        return {"contents": [{"text": "RESOURCE_BODY"}]}

    monkeypatch.setattr(client, "call", _call)
    assert client.list_resources()[0]["uri"] == "memo://one"
    assert client.read_resource("memo://one")["contents"][0]["text"] == "RESOURCE_BODY"


def test_pinned_mcp_resources_are_a_named_prompt_layer(tmp_path, monkeypatch) -> None:
    from src.agent_prompt import compose_agent_prompt_assembly
    from src.mcp_resources import save_resource_pins

    monkeypatch.setenv("CLUTCH_MCP_DIR", str(tmp_path / "mcp"))
    monkeypatch.setattr("src.workspace.get_workspace_for_run", lambda _run_id: None)
    save_resource_pins(
        [
            {
                "server_id": "server-1",
                "uri": "memo://architecture",
                "name": "Architecture",
                "text": "RESOURCE_TOKEN_YUNBAO",
            }
        ]
    )

    assembly = compose_agent_prompt_assembly(
        {
            "id": "clutch-agent",
            "name": "云宝助手",
            "agentType": "clutch",
            "builtin": True,
            "markdownDoc": "Follow the protocol.",
        },
        model_name="Test",
        model_api="test",
        run_id="run-resource",
    )
    layers = {layer.name: layer.content for layer in assembly.layers}
    assert "mcp_resources" in layers
    assert "RESOURCE_TOKEN_YUNBAO" in layers["mcp_resources"]


def test_prompt_uses_enabled_skill_catalog_without_full_body(
    tmp_path, monkeypatch
) -> None:
    from src.agent_prompt import compose_agent_prompt_assembly
    from src.skills_storage import save_registry

    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    monkeypatch.setattr("src.workspace.get_workspace_for_run", lambda _run_id: None)
    mount = tmp_path / "skills"
    skill = mount / "review"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text(
        "# Review\n\nFULL_SKILL_BODY_TOKEN\n", encoding="utf-8"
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
    assembly = compose_agent_prompt_assembly(
        {
            "name": "云宝助手",
            "agentType": "clutch",
            "builtin": True,
            "skills": [],
        },
        model_name="Test",
        model_api="test",
        run_id="run-skill",
    )
    layer = next(item for item in assembly.layers if item.name == "skills")
    assert "skills/review" in layer.content
    assert "FULL_SKILL_BODY_TOKEN" not in layer.content


def test_large_external_mcp_catalog_uses_search_discovery(monkeypatch) -> None:
    from src.mcp_react import run_mcp_react_loop
    from src.mcp_tool_discovery import SEARCH_ALIAS

    class _CatalogClient:
        def __init__(self, name, endpoint, env=None):
            self.calls: list[str] = []

        def start(self) -> bool:
            return True

        def list_tools(self):
            return [
                {
                    "name": f"tool_{index:02d}",
                    "description": (
                        "special architecture inspector"
                        if index == 25
                        else f"ordinary tool {index}"
                    ),
                    "inputSchema": {"type": "object", "properties": {}},
                }
                for index in range(30)
            ]

        def call_tool(self, name, arguments):
            self.calls.append(name)
            return {"content": [{"type": "text", "text": "inspected"}]}

        def close(self) -> None:
            return None

    class _DiscoveryRouter:
        def __init__(self) -> None:
            self.calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec(name="Test Model", id="test-model", provider_id="custom", api_model="fixture", base_url="https://fixture.invalid", capabilities=("text", "tools")), model_id

        def chat(self, messages, tools=None, model_id=None, tool_choice=None):
            self.calls += 1
            names = {tool["function"]["name"] for tool in tools or []}
            if self.calls == 1:
                assert SEARCH_ALIAS in names
                assert len(names) == 4
                return {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": "discover",
                            "function": {
                                "name": SEARCH_ALIAS,
                                "arguments": {"query": "special architecture"},
                            },
                        }
                    ],
                }
            if self.calls == 2:
                assert "srv__tool_25" in names
                return {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": "inspect",
                            "function": {
                                "name": "srv__tool_25",
                                "arguments": {},
                            },
                        }
                    ],
                }
            return "discovery complete"

    monkeypatch.setattr("src.mcp_react.McpClient", _CatalogClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _DiscoveryRouter())
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "inspect the catalog"}],
        servers=[{"id": "srv", "name": "Large", "endpoint": "fake"}],
    )
    assert outcome.output == "discovery complete"


def test_mcp_resource_routes_expose_pins_and_server_resources(
    tmp_path, monkeypatch
) -> None:
    from fastapi.testclient import TestClient

    from src.main import app

    monkeypatch.setenv("CLUTCH_MCP_DIR", str(tmp_path / "mcp"))
    monkeypatch.setattr(
        "src.mcp_resources.list_server_resources",
        lambda _server_id: None,
    )

    async def _list(_server_id):
        return {
            "server_id": "server-1",
            "name": "Test",
            "resources": [{"uri": "memo://one", "name": "One"}],
            "count": 1,
        }

    monkeypatch.setattr("src.mcp_resources.list_server_resources", _list)
    client = TestClient(app)
    listed = client.get("/api/mcp/servers/server-1/resources")
    assert listed.status_code == 200
    assert listed.json()["resources"][0]["uri"] == "memo://one"

    pinned = client.post(
        "/api/mcp/resource-pins",
        json={
            "server_id": "server-1",
            "uri": "memo://one",
            "name": "One",
            "text": "PINNED",
        },
    )
    assert pinned.status_code == 200
    assert pinned.json()["count"] == 1
    assert client.get("/api/mcp/resource-pins").json()["pins"][0]["text"] == "PINNED"
