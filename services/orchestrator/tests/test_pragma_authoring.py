"""Real registry/model inputs for the native authoring catalog, without models."""
from dataclasses import replace
from functools import partial
from pathlib import Path

import pytest

from src.llm.router import LLMProviderRouter, ModelSpec
from src.pragma_authoring import read_authoring_bindings
from src.pragma_task_host import TASK_TOOL_NAMES, _expert_provider
from src.skills_storage import save_registry
from test_pragma_task_host import bindings
from test_pragma_projects import native_project, create_native_fixture

read_catalog = partial(read_authoring_bindings, describe_model=_expert_provider,
                       tool_names=TASK_TOOL_NAMES)


@pytest.fixture
def catalog_source(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    methods = tmp_path / "methods"
    for name in ("first", "second"):
        (methods / name).mkdir(parents=True)
        (methods / name / "SKILL.md").write_text("DO_NOT_READ_OR_EXECUTE_THIS_BODY")
    save_registry(mounted_directories=[str(methods)], skills=[
        {"key": "original/" + name, "source": str(methods), "relativePath": name,
         "label": "同名方法", "desc": "按当前材料工作"}
        for name in ("first", "second", "missing")
    ])
    router = LLMProviderRouter(_models={})
    router.register_model(ModelSpec(id="configured", name="当前连接", provider_id="custom",
        api_model="kimi-k3", base_url="http://127.0.0.1:1/v1",
        capabilities=("text", "tools"), reasoning_effort="low"))
    router.set_active_model("configured")
    monkeypatch.setattr(router, "get_api_key", lambda *_: pytest.fail("catalog resolved a credential"))
    return router, methods


def test_authoring_catalog_uses_exact_keys_and_actual_efforts_without_body_or_key_reads(catalog_source, monkeypatch):
    router, _ = catalog_source
    read = Path.read_text

    def registry_only(path, *args, **kwargs):
        assert path.name != "SKILL.md", "Listing authoring choices must not read method instructions"
        return read(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", registry_only)
    result = read_catalog(router)
    assert result["models"] == [{"key": "configured", "name": "当前连接", "providerName": "custom",
        "runtimeId": "cloud-pi-agent", "providerId": "configured", "modelId": "kimi-k3",
        "isDefault": True, "thinkingLevels": ["low", "high", "max"], "thinkingLevel": "max"}]
    assert [item["key"] for item in result["skills"]] == ["original/first", "original/second", "yunbao-builtin/ctyun-research"]
    assert result["unavailable"] == [{"kind": "skill", "key": "original/missing", "reason": "原 Skill 文件不可用。"}]
    assert "DO_NOT_READ" not in repr(result)
    assert set(result["toolNames"]) == {"read_file", "list_dir", "grep", "read_skill", "apply_patch", "run_command"}
    assert "baseUrl" not in repr(result) and "apiKey" not in repr(result)


def test_catalog_refresh_does_not_cache_removed_sources_or_change_global_model(catalog_source):
    router, methods = catalog_source
    first = read_catalog(router)
    (methods / "first" / "SKILL.md").unlink()
    router.register_model(replace(router.get_active_model(), api_model="glm-5.2", reasoning_effort=""))
    second = read_catalog(router)
    assert len(first["skills"]) == 3
    assert [item["key"] for item in second["skills"]] == ["original/second", "yunbao-builtin/ctyun-research"]
    assert second["models"][0]["modelId"] == "glm-5.2"
    assert router.active_model_id == "configured"


def test_catalog_retains_existing_external_role_refs_without_allocating_or_copying_roles(bindings):
    from src.agent_storage import bind_pragma_resource_id, list_agents
    from copy import deepcopy

    _, router, *_ = bindings
    bind_pragma_resource_id("lead", "1" * 16)
    original = deepcopy(list_agents())
    result = read_catalog(router)
    assert result["externalRefs"] == ["expert:" + "1" * 16]
    assert list_agents() == original
    assert "ROLE_lead" not in str(result)


def test_unusable_model_is_reported_without_an_invented_fallback(catalog_source):
    router, _ = catalog_source
    router.register_model(replace(router.get_active_model(), model_kind="embedding"))
    result = read_catalog(router)
    assert result["models"] == []
    assert result["unavailable"][0]["key"] == "configured"
    assert "cannot execute" in result["unavailable"][0]["reason"]


def test_authoring_retains_exact_aliases_but_respects_model_visibility(catalog_source, tmp_path, monkeypatch):
    import json

    router, _ = catalog_source
    config = tmp_path / "models.json"
    monkeypatch.setenv("CLUTCH_MODELS_CONFIG", str(config))
    monkeypatch.setattr("src.models_config.local_ollama_tags", lambda: [])
    router.register_model(replace(router.get_active_model(), id="alias", reasoning_effort="high"))
    router.register_model(ModelSpec(id="missing-local", name="Not installed", provider_id="ollama",
                                    api_model="missing", base_url="http://localhost:11434/v1"))
    config.write_text(json.dumps({"hidden_model_ids": ["configured"]}))
    result = read_catalog(router)  # Fixture rejects any credential lookup.
    assert [model["key"] for model in result["models"]] == ["alias"]
    assert result["models"][0]["providerId"] == "alias"
    assert result["models"][0]["thinkingLevel"] == "max"
    assert router.active_model_id == "configured"


async def test_existing_host_port_reads_live_catalog_and_rejects_after_close(catalog_source):
    from src.pragma_task_host import PragmaTaskHost
    # The port uses the original router/transport; no browser or model fixture
    # may synthesize its result. Other Host state is unused by this read method.
    router, methods = catalog_source
    host = object.__new__(PragmaTaskHost)
    host.router = router
    host.closing = False
    host.port_cancellations = {}
    replies = []

    async def write(value):
        replies.append(value)

    host._write = write
    request = {"id": "first", "method": "authoring-catalog", "input": {}}
    await host._port(request)
    assert len(replies[-1]["value"]["skills"]) == 3
    (methods / "first" / "SKILL.md").unlink()
    await host._port({**request, "id": "second"})
    assert [item["key"] for item in replies[-1]["value"]["skills"]] == ["original/second", "yunbao-builtin/ctyun-research"]
    host.closing = True
    await host._port({**request, "id": "closed"})
    assert "closing" in replies[-1]["error"]["message"]


async def test_live_choices_publish_native_team_then_bind_and_read_real_skill(native_project):
    from src.pragma_projects import SavedExpertTarget, bind_saved_expert, team_library
    from src.pragma_task_host import TeamTaskRequest, call_bound_tool, prepare_team_binding

    setup, _ = native_project
    template, router, _, workspace, _ = setup
    router.register_model(replace(router._models["connection-b"], reasoning_effort="low"))
    actual = read_catalog(router)
    published = await create_native_fixture(native_project, catalog_bindings=actual)
    library = await team_library(published["snapshot"])
    member = next(item for item in library["experts"] if item["projectSource"]["ref"] == published["refs"]["member"])
    request = TeamTaskRequest.model_validate({**template.model_dump(), "executor_kind": "expert",
        "coordinator": {"expert_id": member["id"], "model_id": "connection-b"},
        "members": [], "source": member["projectSource"]})
    accepted = prepare_team_binding(request, router, project_snapshot=published["snapshot"])
    accepted = await bind_saved_expert(SavedExpertTarget(**member["projectSource"]), accepted,
                                      project_snapshot=published["snapshot"])
    assert accepted["coordinator"]["modelSelection"]["thinkingLevel"] == "low"
    assert [item["key"] for item in accepted["coordinator"]["skills"]] == ["exact/allowed", "exact/manual"]
    assert "exact/other" not in repr(accepted)
    result = call_bound_tool(accepted, member["id"], "read_skill", {"key": "exact/allowed"})
    assert "METHOD_allowed" in result["text"] and not result.get("isError")
    workspace.joinpath("source.txt").write_text("NATIVE_AUTHORING_ACTUAL_SOURCE")
    result = call_bound_tool(accepted, member["id"], "read_file", {"path": "source.txt"})
    assert "NATIVE_AUTHORING_ACTUAL_SOURCE" in result["text"] and not result.get("isError")
    assert library["revision"] == 1 and len(library["teams"]) == 1
    # This exercises actual saved definitions and tools, not a model session or
    # human approval. Those user-facing C steps remain separate and unfinished.
