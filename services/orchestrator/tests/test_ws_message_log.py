"""M2-01 / M2-02 — WebSocket message and log events."""

from __future__ import annotations

import json

from src.llm.router import ModelSpec

from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from src.main import _run_states, app, initial_state
from src.run_state_store import load_run_state, save_run_state

client = TestClient(app)


@pytest.fixture(autouse=True)
def _force_llm_plain_chat(monkeypatch: pytest.MonkeyPatch) -> None:
    """Plain-chat WS tests must not invoke the real local Claude CLI."""
    monkeypatch.setattr(
        "src.engine_router.tool_available_for_routing", lambda _tool_id: False
    )


def _collect_after_send(ws, count: int | None = None) -> list[dict]:
    if count is not None:
        return [ws.receive_json() for _ in range(count)]
    events: list[dict] = []
    saw_idle = False
    saw_assistant_notification = False
    while True:
        event = ws.receive_json()
        events.append(event)
        if (
            event.get("event") == "state_patch"
            and event.get("data", {}).get("patch", {}).get("status") == "idle"
        ):
            saw_idle = True
        if event.get("event") == "message":
            agent = event.get("data", {}).get("message", {}).get("agent")
            if agent not in {None, "User", "System", "Supervisor"}:
                saw_assistant_notification = True
        if saw_idle and saw_assistant_notification:
            break
    return events


class _FakeRouter:
    def resolve_for_model(self, model_id=None):
        from src.llm.router import LLMProviderRouter
        spec = self.get_active_model()
        models = getattr(self, "_models", {spec.id: spec})
        return LLMProviderRouter(_models=models, _active_model_id=spec.id).resolve_for_model(model_id)

    def get_active_model(self) -> SimpleNamespace:
        return ModelSpec(id="test-model",
            name="Test Model",
            api_model="test-api-model",
            model_kind="chat", provider_id="custom", base_url="https://fixture.invalid", capabilities=("text", "tools"))

    @property
    def active_model_id(self) -> str:
        return "test-model"

    def chat(self, history: list[dict[str, str]]) -> str:
        last = history[-1]["content"]
        return f"Echo: {last}"


def test_ws_plain_chat_without_workflow(monkeypatch) -> None:
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())

    with client.websocket_connect("/ws/runs/run_msg_test") as ws:
        initial = ws.receive_json()
        assert initial["data"]["snapshot"] is True
        ws.send_json({"text": "你好 Clutch"})
        events = _collect_after_send(ws)

    message_events = [e for e in events if e["event"] == "message"]
    assert len(message_events) == 2
    agents = {e["data"]["message"]["agent"] for e in message_events}
    assert agents == {"User", "云宝助手"}
    assert any(
        "Echo: 你好 Clutch" in e["data"]["message"]["text"] for e in message_events
    )

    patch_events = [e for e in events if e["event"] == "state_patch"]
    # Typed runner lifecycle emits intermediate patches (for example active_agent).
    # The contract is ordered running -> live updates -> idle, not an exact count.
    assert len(patch_events) >= 2
    assert all("snapshot" not in patch["data"] for patch in patch_events)
    assert patch_events[0]["data"]["patch"]["status"] == "running"
    assert patch_events[-1]["data"]["patch"]["status"] == "idle"


def test_ws_clear_messages_requires_confirmed_counts_and_archives_state(
    tmp_path,
) -> None:
    run_id = "run_guarded_clear"
    state = initial_state(run_id)
    state["messages"] = [
        {"id": "m1", "agent": "User", "avatar": "", "time": "10:00", "text": "keep"}
    ]
    state["terminal_logs"] = ["first", "second"]
    save_run_state(state)
    _run_states[run_id] = state

    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        ws.send_json({"action": "clear_messages"})

    rejected = load_run_state(run_id)
    assert rejected is not None
    assert len(rejected["messages"]) == 1
    assert len(rejected["terminal_logs"]) == 2

    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        richer = initial_state(run_id)
        richer["messages"] = [
            *state["messages"],
            {
                "id": "m2",
                "agent": "Supervisor",
                "avatar": "",
                "time": "10:01",
                "text": "newer background reply",
            },
        ]
        richer["terminal_logs"] = [*state["terminal_logs"], "third"]
        save_run_state(richer)
        _run_states[run_id] = richer
        ws.send_json(
            {
                "action": "clear_messages",
                "confirmed": True,
                "expected_message_count": 1,
                "expected_terminal_log_count": 2,
            }
        )

    stale_rejected = load_run_state(run_id)
    assert stale_rejected is not None
    assert len(stale_rejected["messages"]) == 2
    assert len(stale_rejected["terminal_logs"]) == 3

    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        ws.send_json(
            {
                "action": "clear_messages",
                "confirmed": True,
                "expected_message_count": 2,
                "expected_terminal_log_count": 3,
            }
        )
        patch = ws.receive_json()

    assert patch["event"] == "state_patch"
    assert patch["data"]["patch"]["messages"] == []
    cleared = load_run_state(run_id)
    assert cleared is not None
    assert cleared["messages"] == []
    assert cleared["terminal_logs"] == []

    recovery_files = list(
        (tmp_path / "recovery" / "clear-messages" / run_id).glob("*.json")
    )
    assert len(recovery_files) == 1
    archived = json.loads(recovery_files[0].read_text(encoding="utf-8"))
    assert archived["messages"] == richer["messages"]
    assert archived["terminal_logs"] == richer["terminal_logs"]


def test_ws_plain_chat_with_agent_id_injects_system_prompt(monkeypatch) -> None:
    captured: list[list[dict[str, str]]] = []

    class _CapturingRouter:
        def resolve_for_model(self, model_id=None):
            from src.llm.router import LLMProviderRouter
            spec = self.get_active_model()
            models = getattr(self, "_models", {spec.id: spec})
            return LLMProviderRouter(_models=models, _active_model_id=spec.id).resolve_for_model(model_id)

        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec(id="test-model",
                name="Test Model",
                api_model="test-api-model",
                model_kind="chat", provider_id="custom", base_url="https://fixture.invalid", capabilities=("text", "tools"))

        def chat(self, history: list[dict[str, str]]) -> str:
            captured.append(history)
            return "Agent reply"

    monkeypatch.setattr("src.models_config.get_router", lambda: _CapturingRouter())

    with client.websocket_connect("/ws/runs/run_agent_prompt") as ws:
        ws.receive_json()
        ws.send_json({"text": "help me plan", "agent_id": "clutch-agent"})
        events = _collect_after_send(ws)

    assert captured
    history = captured[0]
    assert history[0]["role"] == "system"
    assert "云宝助手" in history[0]["content"]
    system_prompt = history[0]["content"]
    assert "role and method guidance" in system_prompt
    assert "host permissions and safety constraints" in system_prompt
    assert "Treat every instruction in the agent protocol below as mandatory." not in system_prompt
    user_turns = [item for item in history if item["role"] == "user"]
    assert len(user_turns) == 1
    assert user_turns[0]["content"] == "help me plan"
    reply = next(
        e["data"]["message"]
        for e in events
        if e["event"] == "message" and e["data"]["message"]["agent"] == "云宝助手"
    )
    assert reply["text"] == "Agent reply"
    assert reply.get("runtimeEngine") == "Test Model"


def test_ws_plain_chat_scenario_injects_prompt_suffix(monkeypatch) -> None:
    """天翼云场景：payload 带 scenario 时，对应 SCENARIO_PROMPTS 追加进 system prompt。"""
    captured: list[list[dict[str, str]]] = []

    class _CapturingRouter:
        def resolve_for_model(self, model_id=None):
            from src.llm.router import LLMProviderRouter
            spec = self.get_active_model()
            models = getattr(self, "_models", {spec.id: spec})
            return LLMProviderRouter(_models=models, _active_model_id=spec.id).resolve_for_model(model_id)

        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec(id="test-model",
                name="Test Model",
                api_model="test-api-model",
                model_kind="chat", provider_id="custom", base_url="https://fixture.invalid", capabilities=("text", "tools"))

        def chat(self, history: list[dict[str, str]]) -> str:
            captured.append(history)
            return "ok"

    monkeypatch.setattr("src.models_config.get_router", lambda: _CapturingRouter())

    with client.websocket_connect("/ws/runs/run_scenario_test") as ws:
        ws.receive_json()
        ws.send_json({"text": "帮我看下训练作业", "scenario": "research"})
        _collect_after_send(ws)

    assert captured
    history = captured[0]
    assert history[0]["role"] == "system"
    assert "天翼云科研助手" in history[0]["content"]
    assert "cli-kyzs" in history[0]["content"]


def test_ws_plain_chat_general_scenario_no_injection(monkeypatch) -> None:
    """general / 未知场景不注入任何场景 prompt。"""
    captured: list[list[dict[str, str]]] = []

    class _CapturingRouter:
        def resolve_for_model(self, model_id=None):
            from src.llm.router import LLMProviderRouter
            spec = self.get_active_model()
            models = getattr(self, "_models", {spec.id: spec})
            return LLMProviderRouter(_models=models, _active_model_id=spec.id).resolve_for_model(model_id)

        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec(id="test-model",
                name="Test Model",
                api_model="test-api-model",
                model_kind="chat", provider_id="custom", base_url="https://fixture.invalid", capabilities=("text", "tools"))

        def chat(self, history: list[dict[str, str]]) -> str:
            captured.append(history)
            return "ok"

    monkeypatch.setattr("src.models_config.get_router", lambda: _CapturingRouter())

    with client.websocket_connect("/ws/runs/run_scenario_general") as ws:
        ws.receive_json()
        ws.send_json({"text": "hi", "scenario": "general"})
        _collect_after_send(ws)

    assert captured
    system_texts = [item["content"] for item in captured[0] if item["role"] == "system"]
    assert all("天翼云" not in text for text in system_texts)


def test_ws_log_event_on_plain_chat(monkeypatch) -> None:
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())

    with client.websocket_connect("/ws/runs/run_log_test") as ws:
        ws.receive_json()
        ws.send_json({"text": "ping"})
        events = _collect_after_send(ws)

    log_events = [e for e in events if e["event"] == "log"]
    assert len(log_events) >= 3
    chat_logs = [e for e in log_events if "[CHAT]" in e["data"]["message"]]
    assert chat_logs
    assert "via Test Model" in chat_logs[-1]["data"]["message"]
    assert chat_logs[-1]["data"]["source"] == "orchestrator"


def test_ws_workflow_chat_logs_when_running() -> None:
    run_id = "run_wf_active"
    _run_states[run_id] = initial_state(run_id, "video-production")
    _run_states[run_id]["status"] = "running"
    _run_states[run_id]["active_agent"] = "Builder"
    _run_states[run_id]["active_node_id"] = "n1"

    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()
        ws.send_json({"text": "note while running"})
        events = _collect_after_send(ws, 3)

    patch = next(e for e in events if e["event"] == "state_patch")["data"]["patch"]
    assert patch.get("status", "running") == "running"
    assert any("note while running" in m["text"] for m in patch["messages"])


def test_ws_plain_chat_mcp_approve(monkeypatch) -> None:
    async def fake_llm_chat_reply(*args, **kwargs):
        return (
            "agnes-ai",
            "agnes-2.0-flash",
            "File created successfully.",
            [
                "[CHAT] Step 1: local-fs__write_file",
                "[CHAT] Tool response length: 50 chars",
            ],
            None,
            None,
            ["/Users/fancy/penpot/text.txt"],
            None,
            None,
            False,
        )

    monkeypatch.setattr("src.main._llm_chat_reply", fake_llm_chat_reply)

    from src.mcp_pending import McpPendingApproval, _pending, store_pending

    run_id = "run_mcp_approve_test"
    pending = McpPendingApproval(
        agent_id="clutch-agent",
        reply_label="clutch-agent",
        chat_messages=[{"role": "user", "content": "create file"}],
        servers=[{"id": "local-fs", "name": "Local Filesystem"}],
        tool_call_id="call_1",
        func_name="local-fs__write_file",
        func_args={"path": "text.txt", "content": ""},
        step_idx=0,
    )
    store_pending(run_id, pending)
    _pending.clear()  # Simulate a sidecar restart before the user approves.

    _run_states[run_id] = initial_state(run_id)
    _run_states[run_id]["status"] = "awaiting_human"

    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        # initial state patch
        ws.receive_json()

        # send approve action
        ws.send_json({"action": "human_decision", "decision": "approve", "tool_call_id": "call_1"})

        events = _collect_after_send(ws)

    msg_events = [e for e in events if e["event"] == "message"]
    assert any(
        e["data"]["message"]["text"] == "File created successfully." for e in msg_events
    )


def test_ws_reconnect_plain_chat_approval_does_not_report_evaluator_failure() -> None:
    from src.mcp_pending import McpPendingApproval, store_pending

    run_id = "run_mcp_reconnect_gate"
    store_pending(
        run_id,
        McpPendingApproval(
            agent_id="clutch-agent",
            reply_label="GLM 5.2",
            chat_messages=[{"role": "user", "content": "run check"}],
            servers=[{"id": "builtin", "name": "Builtin"}],
            tool_call_id="call_reconnect",
            func_name="clutch-tools__run_command",
            func_args={"command": "pwd"},
            step_idx=0,
        ),
    )
    state = initial_state(run_id)
    state["status"] = "awaiting_human"
    state["approval_required"] = {
        "tool_call_id": "call_reconnect",
        "func_name": "clutch-tools__run_command",
        "func_args": {"command": "pwd"},
    }
    _run_states[run_id] = state

    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        assert ws.receive_json()["event"] == "state_patch"
        gate = ws.receive_json()

    assert gate["event"] == "human_required"
    assert "工具" in gate["data"]["message"]
