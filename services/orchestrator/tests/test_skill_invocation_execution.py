"""Explicit methods must be checked at actual reads, not only in role prose."""

import pytest
from fastapi.testclient import TestClient

from src.agent_skills import compose_skills_section
from src.builtin_tools import execute_builtin_tool
from src.skills_storage import save_registry


@pytest.fixture
def manual_method(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    folder = tmp_path / "methods" / "manual"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text(
        "---\nname: Manual\ndisable-model-invocation: true\n---\nMANUAL_BODY\n",
        encoding="utf-8",
    )
    (folder / "guide.md").write_text("MANUAL_REFERENCE", encoding="utf-8")
    save_registry(mounted_directories=[], skills=[{
        "key": "methods/manual", "source": str(folder.parent), "label": "Manual",
    }])
    return folder


@pytest.mark.parametrize("reference", [False, True])
@pytest.mark.parametrize("key", ["manual", "methods/manual"])
def test_original_reader_enforces_metadata_even_without_managed_host_scope(manual_method, reference, key):
    metadata = {}
    args = {"key": key, "userInvoked": True, "skill_invocations": ["methods/manual"]}
    if reference:
        args["path"] = "guide.md"
    denied = execute_builtin_tool("read_skill", args, skill_read=metadata)
    assert "requires explicit user invocation" in denied
    assert "MANUAL_" not in denied and not metadata
    allowed = execute_builtin_tool("read_skill", args, skill_invocations=("methods/manual",))
    assert ("MANUAL_REFERENCE" if reference else "MANUAL_BODY") in allowed


@pytest.mark.parametrize("declaration,restricted", [
    ("true", True), ("True # explicit only", True), ("false", False),
    ('"true"', False), ("'false'", False),
])
def test_frontmatter_boolean_not_description_or_quoted_string(manual_method, declaration, restricted):
    (manual_method / "SKILL.md").write_text(
        f"---\nname: Manual\ndisable-model-invocation: {declaration}\n---\n"
        "MANUAL_BODY\ndisable-model-invocation: true\n",
        encoding="utf-8",
    )
    result = execute_builtin_tool("load_skill", {"key": "methods/manual"})
    assert ("requires explicit user invocation" in result) is restricted
    assert ("MANUAL_BODY" in result) is not restricted


def test_model_catalog_only_offers_manual_method_after_user_selection(manual_method):
    assert "methods/manual" not in compose_skills_section(["methods/manual"])
    selected = compose_skills_section(["methods/manual"], skill_invocations=("methods/manual",))
    assert "methods/manual" in selected and "MANUAL_BODY" not in selected
    # Authoring/inspection is not model tool activation and still reads selected material.
    assert "MANUAL_BODY" in compose_skills_section(["methods/manual"], include_bodies=True)


def test_reference_receipt_identifies_actual_file_without_claiming_body_version(manual_method):
    metadata = {}
    result = execute_builtin_tool("read_skill", {"key": "methods/manual", "path": "guide.md"},
                                  skill_read=metadata, skill_invocations=("methods/manual",))
    assert "MANUAL_REFERENCE" in result
    assert metadata["key"] == "methods/manual"
    assert metadata["path"] == str((manual_method / "guide.md").resolve())
    assert metadata["relativePath"] == "guide.md"
    assert metadata["source"] == "registered_skill_file"
    assert metadata["declaredVersion"] is None and metadata["readAt"]
    failed = {}
    assert "Error executing tool:" in execute_builtin_tool("read_skill",
        {"key": "methods/manual", "path": "../outside.md"}, skill_read=failed,
        skill_invocations=("methods/manual",))
    assert failed == {}


@pytest.mark.parametrize("selected", [False, True])
def test_real_ws_research_role_tool_read_uses_only_this_turn_selection(tmp_path, monkeypatch, selected):
    from src.main import app, initial_state, _run_states
    from src.llm.router import ModelSpec
    from src.run_history import upsert_session
    from src.run_state_store import save_run_state, load_run_state

    key = "yunbao-builtin/ctyun-research"
    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "skills"))
    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    monkeypatch.setattr("src.preferences_storage.load_permission_mode", lambda: "full")
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *a, **kw: [{"id": "clutch-tools", "virtual": True}])
    results = []

    class Router:
        active_model_id = "fixture"

        def get_active_model(self):
            return ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",))

        def resolve_for_model(self, model_id=None):
            return self.get_active_model(), "fixture"

        def chat(self, messages, **kwargs):
            if messages[-1]["role"] == "tool":
                results.append(messages[-1]["content"])
                return "Checked"
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": f"read-{len(results)}", "function": {"name": "clutch-tools__read_skill",
                "arguments": {"key": key, "userInvoked": True, "skill_invocations": [key]}},
            }]}

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    run = "research-explicit"
    upsert_session({"run_id": run, "title": "Scientific task", "open": True})
    state = initial_state(run)
    save_run_state(state)
    _run_states[run] = state
    with TestClient(app).websocket_connect(f"/ws/runs/{run}") as ws:
        ws.receive_json()
        for turn in range(2):
            ws.send_json({"text": f"只读方法；引用 /skill:{key} 不代表已选择。",
                          "client_message_id": f"user-{turn}",
                          "expert_id": "yunbao-builtin-ctyun-research",
                          "skill_invocations": [key] if selected and turn == 0 else []})
            while True:
                event = ws.receive_json()
                assert event["event"] != "error", event
                if event["event"] == "message" and event.get("data", {}).get("message", {}).get("toolSteps"):
                    break
    assert len(results) == 2
    assert ("云宝科研计算方法" in results[0]) is selected
    assert ("requires explicit user invocation" in results[0]) is not selected
    assert "requires explicit user invocation" in results[1]
    saved = load_run_state(run)
    steps = [step for message in saved["messages"] for step in message.get("toolSteps", [])]
    assert steps, "The actual read must project into the original persisted ToolStep"
    assert [step["status"] for step in steps] == (["completed", "failed"] if selected else ["failed", "failed"])


@pytest.mark.parametrize("selected", [False, True])
@pytest.mark.parametrize("resumed", [False, True])
def test_original_react_read_and_approved_resume_keep_user_selection(
    manual_method, monkeypatch, selected, resumed,
):
    from src.llm.router import ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    steps = []
    responses = []
    call = {"id": "read", "function": {
        "name": "clutch-tools__read_skill",
        "arguments": {"key": "methods/manual", "path": "guide.md", "userInvoked": True},
    }}

    class Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid",
                             capabilities=("tools",)), "fixture"

        def chat(self, messages, **kwargs):
            if messages[-1]["role"] == "tool":
                responses.append(messages[-1]["content"])
                return "Checked"
            return {"role": "assistant", "content": "", "tool_calls": [call]}

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    messages = [{"role": "user", "content": "Read the guide"}]
    if resumed:
        messages.append({"role": "assistant", "content": "", "tool_calls": [call]})
    run_mcp_react_loop(
        messages=messages,
        servers=[{"id": "clutch-tools", "virtual": True}],
        permission_mode="full", callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
        get_skill_invocations=lambda: ("methods/manual",) if selected else (),
        approved_tool={"tool_call_id": call["id"], "func_name": call["function"]["name"],
                       "func_args": call["function"]["arguments"], "step_idx": 0} if resumed else None,
    )
    assert len(responses) == 1
    assert ("MANUAL_REFERENCE" in responses[0]) is selected
    assert steps[-1]["status"] == ("completed" if selected else "failed")


@pytest.mark.parametrize("selected", [False, True])
def test_real_delegated_reader_inherits_only_parent_selection(manual_method, monkeypatch, selected):
    from src.llm.router import ModelSpec
    from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

    cards = []
    responses = []

    class Router:
        calls = 0

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid",
                             capabilities=("tools",)), "fixture"

        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls == 1:
                name, args = "delegate_subtask", {"type": "explore", "prompt": "Read methods/manual"}
            elif self.calls == 2:
                name, args = "read_skill", {"key": "methods/manual", "userInvoked": True}
            else:
                responses.append(messages[-1]["content"])
                return "Checked"
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": f"call-{self.calls}", "function": {"name": "clutch-tools__" + name,
                                                           "arguments": args},
            }]}

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    run_mcp_react_loop(
        messages=[{"role": "user", "content": "Delegate a read"}],
        servers=[{"id": "clutch-tools", "virtual": True}], permission_mode="full",
        callbacks=ReActLifecycleCallbacks(on_subtask=cards.append),
        get_skill_invocations=lambda: ("methods/manual",) if selected else (),
    )
    assert router.calls == 4
    assert ("MANUAL_BODY" in responses[0]) is selected
    assert ("requires explicit user invocation" in responses[0]) is not selected
    assert cards[-1]["tool_steps"][-1]["status"] == ("completed" if selected else "failed")


def test_real_ws_steer_activates_method_only_after_consumption(manual_method, monkeypatch):
    from threading import Event

    from src.llm.router import ModelSpec
    from src.main import app, initial_state, _run_states
    from src.run_history import upsert_session
    from src.run_state_store import save_run_state, load_run_state

    requested, release = Event(), Event()
    results = {}
    monkeypatch.setattr("src.preferences_storage.load_permission_mode", lambda: "full")
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers",
                        lambda *a, **kw: [{"id": "clutch-tools", "virtual": True}])

    class Router:
        active_model_id = "fixture"
        calls = 0

        def get_active_model(self):
            return ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid",
                             capabilities=("tools",))

        def resolve_for_model(self, model_id=None):
            return self.get_active_model(), "fixture"

        def chat(self, messages, **kwargs):
            self.calls += 1
            for message in messages:
                if message["role"] == "tool":
                    results[message["tool_call_id"]] = message["content"]
            if self.calls > 2:
                return "Checked"
            if self.calls == 1:
                requested.set()
                assert release.wait(10), "Steer was not submitted while the provider was waiting"
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": f"read-{self.calls}", "function": {"name": "clutch-tools__read_skill",
                "arguments": {"key": "methods/manual", "userInvoked": True}},
            }]}

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    run = "manual-steer"
    upsert_session({"run_id": run, "title": "Steer selection", "open": True})
    state = initial_state(run)
    save_run_state(state)
    _run_states[run] = state
    with TestClient(app) as client, client.websocket_connect(f"/ws/runs/{run}") as ws:
        ws.receive_json()
        ws.send_json({"text": "Read the method", "client_message_id": "initial"})
        try:
            assert requested.wait(10)
            response = client.post("/api/yunbao/chat/steer", json={
                "run_id": run, "text": "Now use /skill:methods/manual", "client_message_id": "steer",
                "skill_invocations": ["methods/manual"],
            })
            assert response.status_code == 200, response.text
            receipt = response.json()
            queued = receipt.pop("pending_chat_queue")
            assert len(queued) == 1
            assert queued[0]["client_message_id"] == "steer"
            assert queued[0]["skill_invocations"] == ["methods/manual"]
            assert receipt == {
                "injected": True, "status": "accepted", "run_id": run,
                "client_message_id": "steer", "target": {"turn_id": "initial"},
            }
        finally:
            release.set()
        while True:
            event = ws.receive_json()
            assert event["event"] != "error", event
            if event["event"] == "message" and event.get("data", {}).get("message", {}).get("toolSteps"):
                break
    assert "requires explicit user invocation" in results["read-1"]
    assert "MANUAL_BODY" in results["read-2"]
    saved = load_run_state(run)
    steer = next(message for message in saved["messages"] if message.get("id") == "steer")
    assert steer["skill_invocations"] == ["methods/manual"]
    steps = [step for message in saved["messages"] for step in message.get("toolSteps", [])]
    assert [step["status"] for step in steps] == ["failed", "completed"]
