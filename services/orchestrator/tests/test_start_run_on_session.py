"""Start workflow on an existing session run_id."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from src.main import _run_states, app

client = TestClient(app)


@pytest.fixture(autouse=True)
def authorized_execution_root(tmp_path, monkeypatch):
    from src.workspace import set_workspace

    set_workspace(str(tmp_path))
    monkeypatch.setattr("src.evaluator.evaluate_node_data", lambda _data: ("passed", []))
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *_a, **_kw: [])


class _FakeRouter:
    def resolve_for_model(self, model_id=None):
        from src.llm.router import LLMProviderRouter
        return LLMProviderRouter(_models=self._models, _active_model_id=self.active_model_id).resolve_for_model(model_id)

    from src.llm.router import BUILTIN_MODELS as _models
    active_model_id = "deepseek-v4pro"

    def get_active_model(self) -> SimpleNamespace:
        return self._models[self.active_model_id]

    def chat(self, history: list[dict[str, str]], **_kwargs) -> str:
        return "builder output"


def test_cold_refine_restores_original_material_and_node_facts_not_last_chat(
    task_note_material, monkeypatch,
) -> None:
    from copy import deepcopy

    from src.agent_executor import AgentTaskResult
    from src.flow_refine import compiler_snapshot_values, ensure_workflow_session_for_refine
    from src.main import _commit_run_state, _run_sessions
    from src.run_state_store import load_run_state

    workflow = {
        "id": "cold-material-flow", "name": "Cold material flow", "version": 1,
        "nodes": [
            {"id": "first", "type": "agent_task", "data": {"agent": "shared", "tool": "llm"}},
            {"id": "second", "type": "agent_task", "data": {"agent": "shared", "tool": "llm"}},
            {"id": "end", "type": "end", "data": {}},
        ],
        "edges": [
            {"id": "e1", "source": "start", "target": "first"},
            {"id": "e2", "source": "first", "target": "second"},
            {"id": "e3", "source": "second", "target": "end"},
        ],
    }

    def execute(_data, **kwargs):
        node_id = kwargs["node_id"]
        # Whitespace is part of the actual result; cold restore must not strip it.
        output = f" {node_id} result\n"
        return AgentTaskResult("Shared", output, [], {
            "id": f"result-{node_id}", "agent": "Shared", "text": output,
        })

    monkeypatch.setattr("src.main.resolve_workflow", lambda _id: (workflow, "test"))
    monkeypatch.setattr("src.workflow_storage.resolve_workflow", lambda _id: (workflow, "test"))
    monkeypatch.setattr("src.engine_router.find_agent", lambda _name: {"id": "shared", "name": "Shared"})
    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", execute)
    run_id = "cold-material-recovery"
    response = client.post(f"/api/runs/{run_id}/start", json={
        "workflow_id": workflow["id"], "instruction": "原始用途",
        "client_message_id": "start-material", "task_note_materials": [task_note_material],
    })
    assert response.status_code == 200
    warm = compiler_snapshot_values(_run_sessions[run_id])
    state = load_run_state(run_id)
    # Later User/reference and a similarly named Agent are unrelated to this start.
    later_material = deepcopy(task_note_material)
    later_material["selection"]["selection_id"] = "later-selection"
    state["messages"].extend([
        {"id": "later-user", "agent": "User", "text": "原始用途", "task_note_materials": [later_material]},
        {"id": "later-answer", "agent": "Shared", "text": "not a workflow output"},
        {"id": "other-start-output", "agent": "Shared", "text": "another generation", "metadata": {
            "workflow": {"startMessageId": "other-start", "nodeId": "first", "completed": True},
        }},
    ])
    _commit_run_state(run_id, state)
    _run_states.pop(run_id)
    _run_sessions.pop(run_id)
    persisted = load_run_state(run_id)
    before = deepcopy(persisted)
    monkeypatch.setattr("src.compiler.compiler.execute_agent_task", lambda *_a, **_kw: pytest.fail("Cold input reconstruction must not execute tools"))
    session = ensure_workflow_session_for_refine(run_id, persisted, sessions=_run_sessions)
    cold = compiler_snapshot_values(session)
    assert cold["task_note_materials"] == warm["task_note_materials"] == [task_note_material]
    assert cold["node_outputs"] == warm["node_outputs"] == {
        "first": " first result\n", "second": " second result\n",
    }
    assert persisted["workflow_start_message_id"] == cold["workflow_start_message_id"] == "start-material"
    assert cold["current_instruction"] == "原始用途"
    assert cold["execution_context"] == warm["execution_context"]
    assert "model_snapshot" in cold["execution_context"]
    assert persisted == before == load_run_state(run_id)

    refined = deepcopy(persisted)
    refined["status"] = "refining"
    refined["refining_node_id"] = "first"
    refined["messages"].append({
        "id": "refined-first", "agent": "Shared", "text": "revised first result",
        "metadata": {"workflow": {
            "startMessageId": "start-material", "nodeId": "first", "completed": True,
        }},
    })
    restored_refine = ensure_workflow_session_for_refine(run_id, refined, sessions={})
    refined_values = compiler_snapshot_values(restored_refine)
    assert refined_values["active_node_id"] == "first"
    assert refined_values["node_outputs"]["first"] == "revised first result"
    assert refined_values["task_note_materials"] == [task_note_material]

    # Old/missing provenance remains readable, but cannot safely seed execution.
    for missing in ("start", "node"):
        broken = deepcopy(persisted)
        if missing == "start":
            broken.pop("workflow_start_message_id")
        else:
            for message in broken["messages"]:
                message.pop("metadata", None)
        with pytest.raises(RuntimeError) as error:
            ensure_workflow_session_for_refine(run_id, broken, sessions={})
        assert error.value.code == "WORKFLOW_RECOVERY_UNAVAILABLE"


def test_start_workflow_on_existing_run_id(monkeypatch) -> None:
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    run_id = "run_session_start"

    response = client.post(
        f"/api/runs/{run_id}/start",
        json={
            "workflow_id": "video-production",
            "instruction": "ship it",
            "client_message_id": "user_client_workflow_1",
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["run_id"] == run_id
    assert body["status"] in {"passed", "awaiting_human"}
    assert body["state"]["workflow_id"] == "video-production"
    assert any(
        msg["agent"] == "User" and msg["id"] == "user_client_workflow_1"
        for msg in body["state"]["messages"]
    )
    assert any(msg["agent"] == "云宝助手" for msg in body["state"]["messages"])

    state = _run_states[run_id]
    assert state["workflow_id"] == "video-production"
    assert state["current_instruction"] == "ship it"


@pytest.mark.parametrize("endpoint", ["/api/runs/workflow-material/start", "/api/runs/start"])
def test_workflow_start_keeps_fixed_material_in_user_fact_and_original_node_input(
    endpoint, task_note_material, monkeypatch
) -> None:
    from src.engine_router import EngineResult
    from src.run_state_store import load_run_state

    workflow = {
        "id": "material-flow", "name": "Material flow", "version": 1,
        "nodes": [
            {"id": "first", "type": "agent_task", "data": {"agent": "First", "tool": "llm"}},
            {"id": "second", "type": "agent_task", "data": {"agent": "Second", "tool": "llm"}},
            {"id": "end", "type": "end", "data": {}},
        ],
        "edges": [
            {"id": "e1", "source": "start", "target": "first"},
            {"id": "e2", "source": "first", "target": "second"},
            {"id": "e3", "source": "second", "target": "end"},
        ],
    }
    prompts = []
    user_instructions = []

    def system_prompt(_agent, **kwargs):
        user_instructions.append(kwargs["user_turn_text"])
        return "Original system prompt"

    def route(**kwargs):
        prompts.append(kwargs["prompt"])
        return EngineResult(engine="Fake", output="original upstream output", logs=[])

    monkeypatch.setattr("src.main.resolve_workflow", lambda _id: (workflow, "test"))
    monkeypatch.setattr("src.engine_router.find_agent", lambda name: {"id": name, "name": name, "agentType": "claude-cli"})
    monkeypatch.setattr("src.engine_router.route_engine", route)
    monkeypatch.setattr("src.agent_prompt.compose_agent_system_prompt", system_prompt)
    monkeypatch.setattr("src.agent_type.resolve_model_for_agent", lambda *_args: (SimpleNamespace(name="fake", api_model="fake"), "fake"))
    response = client.post(endpoint, json={
        "workflow_id": workflow["id"], "instruction": "只核验未解决问题",
        "client_message_id": "user-fixed-flow", "task_note_materials": [task_note_material, task_note_material],
    })
    assert response.status_code == 200
    state = response.json()["state"]
    user = next(item for item in state["messages"] if item["id"] == "user-fixed-flow")
    assert user["text"] == state["current_instruction"] == "只核验未解决问题"
    assert user.get("task_note_materials") == [task_note_material]
    assert len(prompts) == 2
    assert prompts[0].count("selection-one") == 1
    assert "不是本次新的用户指令" in prompts[0]
    assert prompts[0].endswith("只核验未解决问题")
    assert "original upstream output" in prompts[1]
    assert prompts[1].count("selection-one") == 1
    assert "只核验未解决问题" in user_instructions[1]
    assert "original upstream output" in user_instructions[1]
    persisted = load_run_state(state["run_id"])
    assert persisted is not None
    assert next(item for item in persisted["messages"] if item["id"] == user["id"])["task_note_materials"] == [task_note_material]
    # A lost HTTP receipt may be retried against the same target, not executed twice.
    replay = client.post(f"/api/runs/{state['run_id']}/start", json={
        "workflow_id": workflow["id"], "instruction": "只核验未解决问题",
        "client_message_id": "user-fixed-flow", "task_note_materials": [task_note_material],
    })
    assert replay.status_code == 200
    assert len(prompts) == 2
    assert sum(item["id"] == "user-fixed-flow" for item in replay.json()["state"]["messages"]) == 1
    conflict = client.post(f"/api/runs/{state['run_id']}/start", json={
        "workflow_id": workflow["id"], "instruction": "更换用途",
        "client_message_id": "user-fixed-flow", "task_note_materials": [task_note_material],
    })
    assert conflict.status_code == 409
    assert len(prompts) == 2


def test_invalid_workflow_material_is_rejected_before_start_or_user_commit(monkeypatch) -> None:
    def no_start(*_args, **_kwargs):
        pytest.fail("Invalid material must not compile or run the workflow")

    monkeypatch.setattr("src.main.resolve_workflow", no_start)
    response = client.post("/api/runs/invalid-flow-material/start", json={
        "workflow_id": "material-flow", "instruction": "核验", "task_note_materials": [{"kind": "unknown"}],
    })
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "INVALID_MATERIAL"
    assert not _run_states.get("invalid-flow-material", {}).get("messages")


def test_workflow_material_alone_cannot_invent_an_instruction(task_note_material, monkeypatch) -> None:
    monkeypatch.setattr("src.main.resolve_workflow", lambda *_args: pytest.fail("No user purpose supplied"))
    response = client.post("/api/runs/empty-flow-material/start", json={
        "workflow_id": "material-flow", "instruction": "  ", "task_note_materials": [task_note_material],
    })
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "INVALID_INPUT"


@pytest.mark.parametrize("with_material", [False, True])
def test_compile_failure_does_not_publish_a_started_fact_or_block_same_id_retry(
    with_material, task_note_material, monkeypatch, tmp_path
) -> None:
    from src.main import _run_sessions, _run_workflow
    from src.workflow_storage import save_user_workflow

    monkeypatch.setenv("CLUTCH_USER_WORKFLOWS_DIR", str(tmp_path / "workflows"))
    # The stored graph passes current validation, but the compiler rejects
    # two unconditional outgoing edges. No model invocation is involved.
    workflow = {
        "id": "compile-retry", "name": "Compile retry", "version": 1,
        "nodes": [{"id": "end", "type": "end", "data": {"label": "结束"}}],
        "edges": [
            {"id": "e1", "source": "start", "target": "end"},
            {"id": "e2", "source": "start", "target": "end"},
        ],
    }
    save_user_workflow(workflow)
    materials = [task_note_material] if with_material else []
    run_id = "compile-failure-retry"
    for _attempt in range(2):
        with pytest.raises(ValueError, match="multiple unconditional edges"):
            _run_workflow(run_id, workflow["id"], "核验", "same-user", materials)
        assert not _run_states[run_id]["messages"]
        assert _run_states[run_id]["status"] != "running"
        assert run_id not in _run_sessions

    workflow["edges"].pop()
    save_user_workflow(workflow)
    state = _run_workflow(run_id, workflow["id"], "核验", "same-user", materials)
    users = [message for message in state["messages"] if message["agent"] == "User"]
    assert len(users) == 1
    assert users[0]["id"] == "same-user"
    assert users[0].get("task_note_materials", []) == materials


def test_concurrent_start_replay_uses_original_workflow_command_serialization(task_note_material, monkeypatch) -> None:
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from src.main import _commit_run_state, _run_workflow
    from src.state import initial_state

    entered, release, second_attempted = Event(), Event(), Event()
    calls = []

    def execute(run_id, workflow_id, instruction, message_id, materials, model_id=None, skill_invocations=None):
        calls.append(message_id)
        entered.set()
        assert release.wait(2), "Test must release the simulated original execution"
        state = initial_state(run_id)
        state.update(workflow_id=workflow_id, status="passed", messages=[{
            "id": message_id, "agent": "User", "text": instruction, "task_note_materials": materials,
        }])
        return _commit_run_state(run_id, state)

    monkeypatch.setattr("src.main._run_workflow_locked", execute)

    def start(again=False):
        if again:
            second_attempted.set()
        return _run_workflow("concurrent-start", "sop", "核验", "original", [task_note_material])

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(start)
        assert entered.wait(2)
        second = pool.submit(start, True)
        assert second_attempted.wait(2)
        from src.workflow_runtime import WorkflowBusyError
        with pytest.raises(WorkflowBusyError):
            second.result(timeout=2)
        release.set()
        completed = first.result(timeout=2)
        assert start(again=True) == completed
    assert calls == ["original"]


@pytest.mark.parametrize("selection", [["exact/review"], ["exact/review", "exact/review"], [" review "]])
def test_sop_preserves_explicit_skill_selection_and_same_id_receipt(monkeypatch, selection, tmp_path):
    from src.agent_skills import SkillInvocationError
    from src.main import _run_sessions
    from src.flow_refine import compiler_snapshot_values

    workflow = {"id": "skill-sop", "name": "Skill SOP", "version": 1,
                "nodes": [{"id": "end", "type": "end", "data": {}}],
                "edges": [{"id": "e", "source": "start", "target": "end"}]}
    monkeypatch.setattr("src.main.resolve_workflow", lambda _id: (workflow, "test"))
    monkeypatch.setattr("src.agent_skills.resolve_skill_file", lambda _key: ("exact/review", tmp_path / "SKILL.md"))
    body = {"workflow_id": "skill-sop", "instruction": "/skill:exact/review Check",
            "client_message_id": "skill-start", "skill_invocations": selection}
    url = "/api/runs/skill-sop-run/start"
    response = client.post(url, json=body)
    assert response.status_code == 200
    state = response.json()["state"]
    user = next(item for item in state["messages"] if item["id"] == "skill-start")
    assert user["skill_invocations"] == ["exact/review"]
    assert compiler_snapshot_values(_run_sessions["skill-sop-run"])["execution_context"]["skill_invocations"] == ["exact/review"]
    monkeypatch.setattr("src.agent_skills.resolve_user_skill_invocations", lambda _keys: pytest.fail("Accepted retry must not re-resolve removed Skills"))
    assert client.post(url, json=body).status_code == 200
    conflict = client.post(url, json={**body, "skill_invocations": ["other/review"]})
    assert conflict.status_code == 409
