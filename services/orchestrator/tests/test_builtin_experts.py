"""Packaged roles use the existing Agent identity, persistence and acceptance path."""

import asyncio
import json
import os
import socket
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src import agent_storage as storage
from src.main import app

RESEARCH_ID = "yunbao-builtin-ctyun-research"
METHOD = "yunbao-builtin/ctyun-research"


@pytest.fixture
def library(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "skills"))
    return tmp_path / "agents" / "agents.json"


def research():
    role = storage.get_agent_by_id(RESEARCH_ID)
    assert role is not None, "The research expert must be a packaged role, not an imported example"
    return role


def test_read_projection_has_independent_role_without_installing_records(library):
    role = research()
    assert role["name"] == "云宝天翼云科研助手专家"
    assert role["profileKind"] == "expert" and role["builtin"] is True
    assert role["skills"] == [METHOD]
    assert role["skillUsage"][METHOD]["required"] is True
    assert role["avatar"] == "yunbao-form:f_02"
    assert "GPU／NPU 与驱动、框架及算子兼容性" in role["markdownDoc"]
    assert "虚构样本" in role["markdownDoc"]
    assert "modelId" not in role and "pragmaResourceId" not in role
    assert not library.exists()
    role["skills"].clear()
    assert research()["skills"] == [METHOD]


@pytest.mark.parametrize("operation", ["edit", "delete", "bulk-edit"])
def test_original_cannot_be_edited_or_deleted_through_public_api(library, operation):
    role = research()
    client = TestClient(app)
    altered = {**role, "markdownDoc": "replace original"}
    if operation == "edit":
        response = client.put(f"/api/agents/{RESEARCH_ID}", json={"agent": altered, "previous": role})
    elif operation == "delete":
        response = client.request("DELETE", f"/api/agents/{RESEARCH_ID}", json={"previous": role})
    else:
        response = client.post("/api/agents", json={"agents": [altered]})
    assert response.status_code == 400, response.text
    assert "副本" in response.text
    assert research() == role
    assert not library.exists()


def test_default_configuration_and_user_copy_survive_old_bulk_lists(library):
    role = research()
    default = {**storage.get_builtin_agent(), "markdownDoc": "My default", "skills": ["my/method"], "mcpServerIds": ["existing"]}
    copy = {key: value for key, value in role.items() if key not in {"builtin", "expertSource", "pragmaResourceId"}}
    copy.update(id="my-research", name="我的科研专家", markdownDoc="My own judgement")
    storage.save_agents([default, copy])
    assert storage.get_agent_by_id("my-research")["markdownDoc"] == "My own judgement"
    assert research() == role
    assert storage.get_agent_by_id(storage.BUILTIN_AGENT_ID)["mcpServerIds"] == ["existing"]
    assert storage.get_agent_by_id(storage.BUILTIN_AGENT_ID)["skills"] == ["my/method"]
    storage.save_agents([])
    assert research() == role
    assert json.loads(library.read_text()) == []


def test_native_binding_is_atomic_persistent_and_not_a_role_override(library):
    role = research()
    with ThreadPoolExecutor(max_workers=2) as pool:
        values = list(pool.map(lambda value: storage.bind_pragma_resource_id(RESEARCH_ID, value),
                               ["0000000000000001", "0000000000000002"]))
    assert values[0] == values[1]
    native_id = values[0]["pragmaResourceId"]
    assert json.loads(library.read_text()) == [{"id": RESEARCH_ID, "builtin": True, "pragmaResourceId": native_id}]
    storage.save_agents([])  # An older consumer doesn't know the new built-in.
    assert research() == {**role, "pragmaResourceId": native_id}
    with pytest.raises(storage.AgentConflictError):
        storage.save_agent({"id": "copy", "name": "Copy", "profileKind": "expert", "markdownDoc": "Copy", "pragmaResourceId": native_id}, None)


def test_reserved_id_collision_reports_existing_user_data_without_overwriting(library):
    library.parent.mkdir(parents=True)
    content = json.dumps([{"id": RESEARCH_ID, "name": "Existing user record", "markdownDoc": "Keep me"}])
    library.write_text(content)
    with pytest.raises(storage.AgentConflictError, match="冲突"):
        storage.list_agents()
    response = TestClient(app).get("/api/agents")
    assert response.status_code == 409 and "冲突" in response.text
    assert library.read_text() == content


def test_role_acceptance_uses_packaged_method_and_does_not_change_executor(library):
    from src.agent_skills import resolve_expert_skill_dependencies

    role = research()
    executor = storage.get_builtin_agent()
    before = json.loads(json.dumps(executor))
    accepted = storage.resolve_expert_snapshot(RESEARCH_ID, execution_agent=executor)
    assert accepted["id"] == RESEARCH_ID
    assert accepted["markdownDoc"] == role["markdownDoc"]
    assert accepted["skills"] == [METHOD]
    resolve_expert_skill_dependencies(role)
    assert executor == before
    assert not library.exists()


@pytest.mark.parametrize("single", [True, False])
def test_copy_cannot_keep_builtin_source_identity(library, single):
    copy = {**research(), "id": "new-copy", "builtin": False}
    with pytest.raises(storage.AgentConflictError, match="来源角色"):
        if single:
            storage.save_agent(copy, None)
        else:
            storage.save_agents([copy])
    assert not library.exists()


def test_package_update_preserves_user_copy_native_identity_and_accepted_turn(library, monkeypatch):
    original = research()
    copy = {key: value for key, value in original.items() if key not in {"builtin", "expertSource"}}
    copy.update(id="my-research", name="My research", markdownDoc="Keep my judgement")
    storage.save_agent(copy, None)
    storage.bind_pragma_resource_id(RESEARCH_ID, "0000000000000001")
    accepted = storage.resolve_expert_snapshot(RESEARCH_ID, execution_agent=storage.get_builtin_agent())
    updated = {**original, "markdownDoc": "Updated package judgement", "lastModified": "Built-in 1.1.0"}
    monkeypatch.setattr(storage, "builtin_experts", lambda: [dict(updated)])
    assert research()["markdownDoc"] == updated["markdownDoc"]
    assert research()["pragmaResourceId"] == "0000000000000001"
    assert accepted["markdownDoc"] == original["markdownDoc"]
    assert storage.get_agent_by_id("my-research")["markdownDoc"] == "Keep my judgement"
    stale = TestClient(app).post("/api/agents", json={"agents": [original]})
    assert stale.status_code == 400
    assert research()["markdownDoc"] == updated["markdownDoc"]


@pytest.mark.skipif(os.environ.get("YUNBAO_TEST_BUILTIN_BROWSER") != "1", reason="Explicit browser opt-in required")
@pytest.mark.parametrize("acceptance", [False, True], ids=["copy-summon", "classic-acceptance"])
async def test_original_browser_builtin_role_lifecycle(library, tmp_path, monkeypatch, acceptance):
    import uvicorn
    from src.preferences_storage import save_language, save_onboarding_completed

    workspace = tmp_path / "selected"
    captured = []
    if acceptance:
        from src.llm.router import LLMProviderRouter, ModelSpec
        from src.workspace import add_workspace

        workspace.mkdir()
        workspace.joinpath("research-input.txt").write_text("科研核查材料，不代表操作授权。")
        add_workspace(str(workspace))
        router = LLMProviderRouter(_models={})
        router.register_model(ModelSpec("fixture", "Fixture", "custom", "fixture", "http://127.0.0.1:1/v1"))
        router.set_active_model("fixture")
        router.set_api_key("custom", "LOCAL_TEST_CREDENTIAL")

        def chat(*, messages, tools=None, tool_choice=None, provider_id, base_url,
                 api_model, api_key, **_options):
            from src.llm.context_usage import measure_model_request

            # Control only the provider reply. Keep the real accepted turn,
            # assembled request and request-source measurement intact.
            captured.append(deepcopy(messages))
            with measure_model_request(provider_id, api_model, messages=messages, tools=tools):
                return "CLASSIC_RESEARCH_ACCEPTED"

        router._chat = chat
        monkeypatch.setattr("src.models_config.get_router", lambda: router)
        monkeypatch.setenv("CLUTCH_E2E_FAKE_LLM", "1")
        monkeypatch.setattr("src.engine_router.tool_available_for_routing", lambda _: False)
        monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *_a, **_kw: [])
    save_language("zh")
    save_onboarding_completed()
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    backend = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, lifespan="off", log_level="warning"))
    serving = asyncio.create_task(backend.serve(sockets=[sock]))
    repo = Path(__file__).resolve().parents[3]
    evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(tmp_path / "browser"))) / ("classic-acceptance" if acceptance else "builtin-research")
    evidence.mkdir(parents=True, exist_ok=True)
    browser = None
    try:
        async with asyncio.timeout(10):
            while not backend.started:
                if serving.done():
                    await serving
                await asyncio.sleep(0.01)
        with evidence.joinpath("browser.log").open("w") as output:
            browser = await asyncio.create_subprocess_exec("node", str(repo / "e2e/helpers/builtin-expert-browser.mjs"),
                f"http://127.0.0.1:{sock.getsockname()[1]}", str(evidence),
                *([str(workspace)] if acceptance else []), cwd=repo,
                stdout=output, stderr=asyncio.subprocess.STDOUT)
            await asyncio.wait_for(browser.wait(), 90)
        assert browser.returncode == 0, evidence.joinpath("browser.log").read_text()
        result = json.loads(evidence.joinpath("result.json").read_text())
        assert result["draftPreserved"] is True
        assert research() == result["original"]
        if acceptance:
            # Background user-memory maintenance calls complete() with a lone
            # user prompt. Count the actual system-bearing chat requests only.
            chat_requests = [messages for messages in captured
                             if any(item["role"] == "system" for item in messages)]
            assert len(chat_requests) == 1
            systems = [item for item in chat_requests[0] if item["role"] == "system"]
            assert len(systems) == 1
            assert "# 云宝天翼云科研助手专家" in systems[0]["content"]
            users = [item for item in chat_requests[0] if item["role"] == "user"]
            assert len(users) == 1
            assert "/skill:ctyun-research" in users[0]["content"]
            assert str(workspace / "research-input.txt") in users[0]["content"]
            assert "/skill:yunbao-builtin/missing" not in users[0]["content"]
    finally:
        if browser and browser.returncode is None:
            browser.terminate()
            await browser.wait()
        backend.should_exit = True
        await serving
        sock.close()
