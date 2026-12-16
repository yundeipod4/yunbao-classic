"""Experts change accepted role input, never execution configuration."""

from __future__ import annotations

import asyncio
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from src.agent_storage import save_agents
from src.llm.router import ModelSpec
from src.main import _run_states, app, initial_state
from src.run_history import upsert_session
from src.run_state_store import load_run_state, save_run_state


@pytest.fixture
def experts(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    records = [
        {"id": "execution", "name": "Executor", "agentType": "clutch",
         "markdownDoc": "LEGACY_PROTOCOL", "mcpServerIds": ["existing-server"]},
        {"id": "cli", "name": "CLI", "agentType": "claude-cli"},
        {"id": "role-a", "name": "Expert A", "profileKind": "expert",
         "markdownDoc": "ACCEPTED_ROLE_A", "lastModified": "version-a", "skills": []},
        {"id": "role-b", "name": "Expert B", "profileKind": "expert",
         "markdownDoc": "ROLE_B", "skills": []},
    ]
    save_agents(records)
    return records


def _session(run_id="run-expert", **fields):
    upsert_session({"run_id": run_id, "title": "Expert task", "open": True, **fields})
    state = initial_state(run_id)
    state.update(fields)
    save_run_state(state)
    _run_states[run_id] = state
    return state


@pytest.fixture
def expert_models(monkeypatch):
    from src.llm.router import LLMProviderRouter

    models = {
        kind: ModelSpec(kind, kind.title(), "custom", kind, "https://fixture.invalid",
                        model_kind=kind, capabilities=("text", "tools"))
        for kind in ("chat", "image", "video")
    }
    router = LLMProviderRouter(_models=models, _active_model_id="chat",
                               _api_keys={"custom": "fixture"})
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    return router


@pytest.mark.parametrize("kind", ["image", "video"])
@pytest.mark.parametrize("source", ["active", "execution", "request"])
def test_ws_research_rejects_media_model_before_user_acceptance(
    experts, expert_models, monkeypatch, kind, source,
):
    from src import main
    from src.chat_runner import ChatExecutionResult

    if source == "active":
        expert_models.set_active_model(kind)
    elif source == "execution":
        experts[0]["modelId"] = kind
        save_agents(experts)
    _session(selected_expert_id="yunbao-builtin-ctyun-research")

    async def execute(*_args):
        # Only replace execution after acceptance; the real Runner still owns
        # User persistence and queue admission, which must not happen here.
        return ChatExecutionResult(reply_text="Unexpected execution", agent_label="Executor")

    monkeypatch.setattr(main, "_chat_runner", None)
    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    with TestClient(app).websocket_connect("/ws/runs/run-expert") as ws:
        ws.receive_json()
        ws.send_json({"text": "核对科研环境 /skill:yunbao-builtin/ctyun-research",
                      "agent_id": "execution", "client_message_id": "media-rejected",
                      "skill_invocations": ["yunbao-builtin/ctyun-research"],
                      **({"model_id": kind} if source == "request" else {})})
        event = ws.receive_json()
        assert event["event"] == "error", event
        assert event["data"]["code"] == "expert_unavailable"
        assert event["data"]["request_id"] == "media-rejected"
        assert "对话模型" in event["data"]["message"]
    state = load_run_state("run-expert")
    assert state["messages"] == []
    assert state.get("pending_chat_queue", []) == []
    assert state["status"] == "idle"
    assert state["selected_expert_id"] == "yunbao-builtin-ctyun-research"
    assert expert_models.active_model_id == (kind if source == "active" else "chat")


@pytest.mark.parametrize("kind", ["image", "video"])
def test_accepted_expert_queue_retry_does_not_validate_new_model_selection(
    experts, expert_models, kind,
):
    from src import main
    from src.chat_queue import get_backend_chat_queue
    from src.chat_runner import ChatTurnRequest

    _session()
    runner = main._create_chat_runner()
    original = runner.accept_expert_role(
        ChatTurnRequest(run_id="run-expert", text="original", agent_id="execution",
                        model_id="chat", client_message_id="accepted"),
        {"expert_id": "role-a"},
    )
    get_backend_chat_queue().enqueue(
        "run-expert", text=original.text, agent_id=original.agent_id,
        model_id=original.model_id, client_message_id=original.client_message_id,
        expert_snapshot=original.expert_snapshot,
    )
    expert_models.set_active_model(kind)
    save_agents([agent for agent in experts if agent["id"] != "role-a"])
    retried = runner.accept_expert_role(
        ChatTurnRequest(run_id="run-expert", text="changed", agent_id="execution",
                        model_id=kind, client_message_id="accepted"),
        {"expert_id": "role-b"},
    )
    assert retried.text == "original"
    assert retried.model_id == "chat"
    assert retried.expert_snapshot == original.expert_snapshot
    assert load_run_state("run-expert")["messages"] == []


@pytest.mark.parametrize("selection", ["role-b", None])
def test_immediate_send_after_switch_uses_saved_expert_at_execution(experts, expert_models, monkeypatch, selection):
    from src import main
    from src.chat_runner import ChatExecutionResult

    _session(selected_expert_id="role-a")
    accepted = []

    async def execute(request, *_):
        accepted.append(request.expert_snapshot)
        return ChatExecutionResult(reply_text="已核对", agent_label="Executor")

    monkeypatch.setattr(main, "_chat_runner", None)
    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    with TestClient(app) as client, client.websocket_connect("/ws/runs/run-expert") as ws:
        ws.receive_json()
        response = client.post("/api/sessions/run-expert/expert", json={"expert_id": selection, "agent_id": "execution"})
        assert response.json()["selected_expert_id"] == selection
        # Send before reading the socket notification. The Composer has no unsaved role override.
        ws.send_json({"text": "核对 B 机", "agent_id": "execution", "client_message_id": "next-input"})
        while True:
            event = ws.receive_json()
            assert event["event"] != "error", event
            if event.get("data", {}).get("patch", {}).get("status") == "idle" and accepted:
                break
    if selection is None:
        assert [role["id"] for role in accepted] == ["clutch-agent"]
        assert "ROLE_A" not in accepted[0]["markdownDoc"]
    else:
        assert [role["id"] for role in accepted] == ["role-b"]
        assert "ROLE_B" in accepted[0]["markdownDoc"]


@pytest.mark.asyncio
@pytest.mark.parametrize("live", [False, True])
async def test_two_queued_expert_inputs_reopen_with_their_own_models_and_receipts(
    experts, expert_models, monkeypatch, live,
):
    from fastapi import BackgroundTasks
    from src import main
    from src.chat_queue import QueuedChatMessage
    from src.chat_runner import ChatTurnRequest
    from src.routes.collaboration import ChatSteerRequest, yunbao_chat_steer
    from src.yunbao_inject import mark_loop_active

    _session(selected_expert_id="role-a", assistant_stream={"turn_id": "current"})
    runner = main._create_chat_runner()
    monkeypatch.setattr("src.chat_runtime_registry.get_chat_runner", lambda: runner)
    for key in ["first", "second"]:
        role = runner.accept_expert_role(ChatTurnRequest(run_id="run-expert", text=key, agent_id="execution"),
                                         {"expert_id": "role-b"}).expert_snapshot
        runner._queue.enqueue("run-expert", text=key, client_message_id=key, expert_snapshot=role,
                              agent_id="execution", model_id=key, model_snapshot={"id": key, "name": key})
    # Neither a catalog removal nor a change of active model invalidates queued input.
    save_agents([agent for agent in experts if agent["id"] != "role-a"])
    expert_models.set_active_model("image")
    body = ChatSteerRequest(run_id="run-expert", agent_id="execution", text="", client_message_id="click",
                            expected_turn_id="current" if live else "finished")
    mark_loop_active("run-expert", live)
    try:
        receipt = await yunbao_chat_steer(body, BackgroundTasks())
        assert receipt["status"] == ("accepted" if live else "queued")
        # Read the durable state while an accepted offer still lacks its User receipt.
        saved = load_run_state("run-expert")["pending_chat_queue"]
        resumed = [ChatTurnRequest.from_queued("run-expert", QueuedChatMessage.from_dict(item)) for item in saved]
        assert [(r.text, r.client_message_id, r.expert_snapshot["id"], r.model_id, r.model_snapshot["id"])
                for r in resumed] == [(key, key, "role-b", key, key) for key in ["first", "second"]]
        _run_states["run-expert"]["pending_chat_queue"] = saved
        retry = await yunbao_chat_steer(body, BackgroundTasks())
        assert retry["status"] == "queued"
        assert len(runner._queue.snapshot("run-expert")) == 2
    finally:
        mark_loop_active("run-expert", False)


@pytest.mark.parametrize("kind", ["image", "video"])
@pytest.mark.parametrize("role", ["research", "default", "legacy"])
async def test_media_execution_cannot_bypass_accepted_expert_role(
    experts, expert_models, monkeypatch, kind, role,
):
    from src import main
    from src.agent_storage import get_agent_by_id, resolve_expert_snapshot

    snapshot = None if role == "legacy" else resolve_expert_snapshot(
        "yunbao-builtin-ctyun-research" if role == "research" else None,
        execution_agent=get_agent_by_id("execution"),
    )
    # Also covers a configuration change after acceptance or an old saved
    # request: it must not silently take a different model execution path.
    expert_models.set_active_model(kind)
    generated = []

    def generate(spec, prompt, **_kwargs):
        generated.append((spec.id, prompt))
        return {}

    monkeypatch.setattr(f"src.{kind}_router.generate_{kind}_for_model", generate)
    request = main._llm_chat_reply(
        initial_state("media-execution"), "original task", agent_id="execution",
        run_id="media-execution", expert_snapshot=snapshot,
        get_skill_invocations=lambda: ("yunbao-builtin/ctyun-research",),
    )
    if role == "research":
        with pytest.raises(main.ChatReplyRuntimeError, match="对话模型"):
            await request
        assert generated == []
    else:
        result = await request
        assert generated == [(kind, "original task")]
        assert result[1] == kind.title()
    assert expert_models.active_model_id == kind


def test_selection_is_persisted_without_message_or_other_session_change(experts):
    _session()
    _session("other")
    client = TestClient(app)
    response = client.post("/api/sessions/run-expert/expert", json={"expert_id": "role-a"})
    assert response.status_code == 200
    assert response.json()["selected_expert_id"] == "role-a"
    state = load_run_state("run-expert")
    assert state["selected_expert_id"] == "role-a"
    assert state["messages"] == []
    assert "selected_expert_id" not in load_run_state("other")
    assert client.post("/api/sessions/run-expert/expert", json={"expert_id": None}).status_code == 200
    assert load_run_state("run-expert")["selected_expert_id"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("active_role", ["role-a", None])
async def test_steer_keeps_active_role_without_revalidating_next_selection(experts, monkeypatch, active_role):
    from fastapi import BackgroundTasks, HTTPException
    from src import main
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.routes.collaboration import ChatSteerRequest, yunbao_chat_steer
    from src.yunbao_inject import mark_loop_active
    from test_chat_runner import _Transport

    _session(**({"selected_expert_id": active_role} if active_role else {}))
    runner = main._create_chat_runner()
    monkeypatch.setattr("src.chat_runtime_registry.get_chat_runner", lambda: runner)
    started, release = asyncio.Event(), asyncio.Event()

    async def execute(_request, _state, _events):
        mark_loop_active("run-expert", True)
        started.set()
        await release.wait()
        mark_loop_active("run-expert", False)
        return ChatExecutionResult(reply_text="", agent_label="Agent")

    runner._deps = replace(runner._deps, execute=execute)
    request = runner.accept_expert_role(ChatTurnRequest(
        run_id="run-expert", text="A", client_message_id="a", agent_id="execution",
    ), {})
    original_role = request.expert_snapshot
    task = asyncio.create_task(runner.run_turn(request, _Transport()))
    await started.wait()
    # The running role is immutable, even if next-send configuration becomes invalid.
    _run_states["run-expert"]["selected_expert_id"] = "role-a"
    save_agents([agent for agent in experts if agent["id"] != "role-a"])
    try:
        receipt = await yunbao_chat_steer(ChatSteerRequest(
            run_id="run-expert", text="B", client_message_id="b", agent_id="execution",
            expected_turn_id="a",
        ), BackgroundTasks())
        assert receipt["status"] == "accepted"
        assert runner._queue.snapshot("run-expert")[0].expert_snapshot == original_role
    finally:
        release.set()
        await task
        mark_loop_active("run-expert", False)
    # A genuinely new turn still validates the next selection, not stale role A.
    with pytest.raises(HTTPException, match="Expert not found"):
        await yunbao_chat_steer(ChatSteerRequest(
            run_id="run-expert", text="C", client_message_id="c", agent_id="execution",
        ), BackgroundTasks())


@pytest.mark.parametrize("fields,body,status", [
    ({"workflow_id": "flow"}, {"expert_id": "role-a"}, 409),
    ({"frozen": True}, {"expert_id": "role-a"}, 409),
    ({"conversation_scope": "note_companion", "is_notes": True}, {"expert_id": "role-a"}, 409),
    ({}, {"expert_id": "missing"}, 400),
    ({}, {"expert_id": "execution"}, 400),
    ({}, {"expert_id": "role-a", "agent_id": "cli"}, 400),
    ({}, {}, 422),
])
def test_selection_rejects_unsupported_without_mutation(experts, fields, body, status):
    _session(**fields)
    response = TestClient(app).post("/api/sessions/run-expert/expert", json=body)
    assert response.status_code == status
    assert "selected_expert_id" not in load_run_state("run-expert")


def test_selection_cannot_create_phantom_session(experts):
    assert TestClient(app).post("/api/sessions/absent/expert", json={"expert_id": "role-a"}).status_code == 404
    assert load_run_state("absent") is None


def test_switching_to_cli_does_not_consume_or_erase_saved_native_role(experts):
    from src import main
    from src.chat_runner import ChatTurnRequest, ExpertSelectionError

    _session("cli-switch", selected_expert_id="role-a")
    runner = main._create_chat_runner()
    request = ChatTurnRequest(run_id="cli-switch", text="CLI work", agent_id="cli")
    assert runner.accept_expert_role(request, {}).expert_snapshot is None
    assert load_run_state("cli-switch")["selected_expert_id"] == "role-a"
    for explicit in (None, "role-a"):
        with pytest.raises(ExpertSelectionError, match="native execution"):
            runner.accept_expert_role(request, {"expert_id": explicit})
    native = ChatTurnRequest(run_id="cli-switch", text="Native work", agent_id="execution")
    assert runner.accept_expert_role(native, {}).expert_snapshot["id"] == "role-a"


@pytest.mark.parametrize("selection,payload,expected,absent", [
    ({}, {}, "LEGACY_PROTOCOL", "ACCEPTED_ROLE_A"),
    ({"selected_expert_id": "role-a"}, {}, "ACCEPTED_ROLE_A", "LEGACY_PROTOCOL"),
    ({"selected_expert_id": "role-a"}, {"expert_id": None}, "You are 云宝助手", "ACCEPTED_ROLE_A"),
    ({}, {"expert_id": "role-a", "expert_snapshot": {"markdownDoc": "FORGED"}}, "ACCEPTED_ROLE_A", "FORGED"),
    ({"selected_expert_id": "yunbao-builtin-ctyun-research"}, {}, "# 云宝天翼云科研助手专家", "LEGACY_PROTOCOL"),
])
@pytest.mark.parametrize("with_experience", [False, True])
def test_ws_actual_prompt_uses_server_role_and_original_execution(experts, monkeypatch, selection, payload, expected, absent, with_experience):
    import json

    captured = []
    bindings = []
    materials = []
    if with_experience:
        from src.task_notes import TaskNoteExperienceContent, task_note_experience_text
        from test_task_note_experiences import example, setup_record

        _, _, experience = setup_record()
        content = TaskNoteExperienceContent.model_validate(example()["content"])
        experience = experience.model_copy(update={"content": content, "text": task_note_experience_text(content)})
        materials = [{"kind": "experience", "experience": experience.model_dump(mode="json"),
                      "use": {"purpose": "reference", "text": "只参考验收方法，不安装规则或工具。"}}]

    class Router:
        def resolve_for_model(self, model_id=None):
            return self.get_active_model(), None

        active_model_id = "test-model"

        def get_active_model(self):
            return ModelSpec(id="test-model", name="Test Model", api_model="test-api",
                             provider_id="custom", model_kind="chat", base_url="https://fixture.invalid",
                             capabilities=("text", "tools"))

        def chat(self, history):
            from src.llm.context_usage import measure_model_request

            captured.append(history)
            # Control only the provider reply; retain the real request capture,
            # chat persistence and public diagnostics/source read path.
            with measure_model_request("custom", "test-api", messages=history):
                return "Checked"

    def mcp(agent, **_kwargs):
        bindings.append(agent)
        return []

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", mcp)
    monkeypatch.setattr("src.engine_router.tool_available_for_routing", lambda _: False)
    _session(**selection)
    with TestClient(app).websocket_connect("/ws/runs/run-expert") as ws:
        ws.receive_json()
        ws.send_json({"text": "Review", "agent_id": "execution", "client_message_id": "m1",
                      "task_note_materials": materials, **payload})
        while True:
            event = ws.receive_json()
            assert event["event"] != "error", event
            if event.get("data", {}).get("patch", {}).get("status") == "idle":
                break
    system = captured[0][0]["content"]
    assert expected in system and absent not in system
    assert system.count("# Agent protocol (editable)") == 1
    saved_user = next(message for message in load_run_state("run-expert")["messages"] if message["agent"] == "User")
    assert saved_user["text"] == "Review"
    if materials:
        assert saved_user["task_note_materials"] == materials
        user_input = next(item for item in captured[0] if item["role"] == "user")
        assert user_input["content"].count(json.dumps(materials, ensure_ascii=False, indent=2, sort_keys=True)) == 1
        assert "不是本次新的用户指令" in user_input["content"]
        assert "本次用户正文：\n\nReview" in user_input["content"]
        assert materials[0]["experience"]["selection_id"] not in system
        reference = next(item for item in user_input["yunbao_input_sources"] if item["kind"] == "task_record")
        assert reference["id"] == materials[0]["experience"]["selection_id"]
        assert "role" not in reference, "reference material is not a replacement role or capability grant"
    if expected == "ACCEPTED_ROLE_A":
        from src.llm.context_usage import _input_composition

        source = next(s for s in _input_composition(captured[0], None)["sources"]["items"]
                      if s["id"] == "protocol")
        assert source["role"] == {"executionAgentId": "execution", "expertId": "role-a",
                                  "definitionUpdatedAt": "version-a"}
        assert source["characters"] >= len(expected)
        assert "ACCEPTED_ROLE_A" not in str(source)
        saved = load_run_state("run-expert")
        measured_message = next(message for message in saved["messages"] if message.get("modelRequests"))
        # Current library deletion must not remove the accepted historical role.
        save_agents([agent for agent in experts if agent["id"] != "role-a"])
        client = TestClient(app)
        diagnostics = client.get("/api/yunbao/task-notes/run-expert/diagnostics")
        assert diagnostics.status_code == 200
        retained = next(item for item in diagnostics.json()["sources"] if item["data"].get("modelRequests"))
        direct = client.post("/api/yunbao/task-notes/run-expert/source", json={
            "kind": "message", "run_id": "run-expert", "message_id": measured_message["id"],
        })
        assert direct.status_code == 200
        for public in (retained, direct.json()):
            measured = public["data"]["modelRequests"]["requests"][0]
            protocol = next(item for item in measured["inputComposition"]["sources"]["items"]
                            if item["id"] == "protocol")
            assert protocol == source
            assert "ACCEPTED_ROLE_A" not in str(measured)
            if materials:
                retained_material = next(item for item in measured["inputComposition"]["sources"]["items"]
                                         if item["kind"] == "task_record")
                assert retained_material["id"] == materials[0]["experience"]["selection_id"]
                assert "body" not in retained_material
        assert load_run_state("run-expert") == saved
    assert bindings and all(a["id"] == "execution" for a in bindings)
    assert all(a["mcpServerIds"] == ["existing-server"] for a in bindings)
    assert len([m for m in load_run_state("run-expert")["messages"] if m["agent"] == "User"]) == 1


@pytest.mark.parametrize("fields,payload", [
    ({}, {"expert_id": "missing"}),
    ({}, {"expert_id": 1}),
    ({}, {"expert_id": "role-a", "agent_id": "cli"}),
    ({"workflow_id": "flow"}, {"expert_id": "role-a"}),
    ({"conversation_scope": "note_companion", "is_notes": True}, {"expert_id": "role-a"}),
])
def test_ws_invalid_role_does_not_persist_user(experts, fields, payload):
    _session(**fields)
    with TestClient(app).websocket_connect("/ws/runs/run-expert") as ws:
        ws.receive_json()
        ws.send_json({"text": "Review", "client_message_id": "rejected", **payload})
        event = ws.receive_json()
        assert event["event"] == "error"
        assert event["data"]["code"] == "expert_unavailable"
    assert load_run_state("run-expert")["messages"] == []


def test_ws_retry_of_persisted_queue_does_not_resolve_deleted_expert(experts, monkeypatch):
    from src.agent_storage import get_agent_by_id, resolve_expert_snapshot
    from src.chat_queue import get_backend_chat_queue
    from src.chat_runner import ChatExecutionResult
    from src import main

    _session(selected_expert_id="role-b")
    accepted = resolve_expert_snapshot("role-a", execution_agent=get_agent_by_id("execution"))
    get_backend_chat_queue().enqueue("run-expert", text="accepted", client_message_id="queued",
                                     agent_id="execution", expert_snapshot=accepted)
    save_agents([a for a in experts if a["id"] != "role-a"])
    seen = []

    async def execute(request, _state, _events):
        seen.append(request)
        return ChatExecutionResult(reply_text="Done", agent_label=request.expert_snapshot["name"])

    monkeypatch.setattr(main, "_chat_runner", None)
    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    with TestClient(app).websocket_connect("/ws/runs/run-expert") as ws:
        ws.receive_json()
        ws.send_json({"text": "retry", "client_message_id": "queued", "expert_id": "role-a"})
        while True:
            event = ws.receive_json()
            assert event["event"] != "error", event
            if event.get("data", {}).get("patch", {}).get("status") == "idle":
                break
    assert len(seen) == 1
    assert seen[0].text == "accepted"
    assert seen[0].agent_id == "execution"
    assert seen[0].expert_snapshot == accepted


@pytest.mark.asyncio
@pytest.mark.parametrize("pause", [False, True])
async def test_execution_passes_accepted_role_to_model_deliverables_and_approval(experts, monkeypatch, tmp_path, pause):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from src import main
    from src.agent_storage import get_agent_by_id, resolve_expert_snapshot
    from src.chat_runner import ChatTurnRequest
    from src.mcp_pending import get_pending

    accepted = resolve_expert_snapshot("role-a", execution_agent=get_agent_by_id("execution"))
    save_agents([a for a in experts if a["id"] != "role-a"])
    captured, verified = [], []
    approval = {"chat_messages": [], "servers": [], "tool_call_id": "tool",
                "func_name": "write", "func_args": {}, "step_idx": 0,
                "answer_prefix": "001 首段\n\n", "output_limit_recoveries": 1} if pause else None

    async def reply(_state, _text, **kwargs):
        captured.append(kwargs)
        return ("Expert A", "Test", "Done", [], None, approval, [], None, None, False)

    monkeypatch.setattr(main, "_llm_chat_reply", reply)
    from src.llm.router import LLMProviderRouter, ModelSpec
    models = LLMProviderRouter()
    models.register_model(ModelSpec("chosen", "Test", "ollama", "fixture", "http://localhost"))
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    monkeypatch.setattr(main, "_plain_chat_system_suffix", AsyncMock(return_value=""))
    monkeypatch.setattr("src.deliverable_contract.verify_agent_deliverables",
                        lambda role, **_: verified.append(role))
    request = ChatTurnRequest(run_id="execution-role", text="work", agent_id="execution",
                              model_id="chosen", workspace_path=str(tmp_path), expert_snapshot=accepted)
    events = SimpleNamespace(turn_id="expert-turn", active_agent=AsyncMock(), emit=AsyncMock(), injected=AsyncMock())
    await main._execute_chat_runner_turn(request, initial_state(request.run_id), events)
    assert captured[0]["agent_id"] == "execution"
    assert captured[0]["session_model_id"] == "chosen"
    assert captured[0]["expert_snapshot"] == accepted
    assert captured[0]["execution_turn_id"] == events.turn_id
    if pause:
        assert get_pending(request.run_id).expert_snapshot == accepted
        assert get_pending(request.run_id).answer_prefix == "001 首段\n\n"
        assert get_pending(request.run_id).output_limit_recoveries == 1
        runner = SimpleNamespace(resolve_approval=AsyncMock(return_value={}))
        monkeypatch.setattr(main, "_get_chat_runner", lambda: runner)
        monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *_, **__: [])
        await main._handle_plain_chat_mcp_decision(main._NullWebSocket(), request.run_id,
                                                  initial_state(request.run_id), "approve", "")
        assert runner.resolve_approval.call_args.kwargs["pending"]["expert_snapshot"] == accepted
        assert runner.resolve_approval.call_args.kwargs["pending"]["answer_prefix"] == "001 首段\n\n"
        assert runner.resolve_approval.call_args.kwargs["pending"]["output_limit_recoveries"] == 1
    else:
        assert verified == [accepted]


@pytest.mark.asyncio
async def test_pool_full_uses_whole_accepted_request_not_retry_arguments(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from src import main
    from src.chat_runner import ChatTurnRequest
    from src.hybrid_concurrency import HybridPlainChatRejected

    accepted = ChatTurnRequest(run_id="pool", text="original", agent_id="original-agent",
                              model_id="original-model", client_message_id="accepted",
                              expert_snapshot={"id": "accepted-role"},
                              skill_invocations=("accepted/evidence",))
    runner = SimpleNamespace(accept_expert_role=lambda *_: accepted,
                             accept_user_skill_invocations=lambda request, _: request,
                             run_turn=AsyncMock(side_effect=HybridPlainChatRejected("pool_full", "Pool is full")))
    monkeypatch.setattr(main, "_get_chat_runner", lambda: runner)
    queue = AsyncMock(return_value={})
    monkeypatch.setattr(main, "_apply_pool_full_queue", queue)
    await main._handle_plain_chat(main._NullWebSocket(), "pool", initial_state("pool"),
                                  "retry", expert_selection={})
    assert queue.call_args.kwargs == {"request": accepted}
