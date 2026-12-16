"""Replay malformed batches at the real loop boundary, without live models."""

import json
from pathlib import Path

import pytest

from src.llm.router import ModelSpec
from src.mcp_react import ReActLifecycleCallbacks, run_mcp_react_loop

SERVER = {"id": "clutch-tools", "name": "Builtin", "virtual": True, "transport": "virtual"}


def test_shell_receipt_matches_shared_frontend_fixture():
    from src.mcp_react import _tool_step_payload
    from src.tool_result import tool_step_for_transport

    fixture = Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/shell-tool-receipt.json"
    actual = tool_step_for_transport(_tool_step_payload(
        tool_call_id="shell-success", name="clutch-tools__run_terminal_cmd",
        arguments={"command": "printf evidence"}, status="completed", step_idx=0,
        detail="exit_code=0\nevidence",
    ))
    assert actual == json.loads(fixture.read_text())


def test_rejected_shell_receipt_matches_shared_frontend_fixture():
    from src.mcp_react import _tool_step_payload
    from src.tool_result import tool_step_for_transport

    fixture = Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/shell-rejected-receipt.json"
    actual = tool_step_for_transport(_tool_step_payload(
        tool_call_id="shell-rejected", name="clutch-tools__run_terminal_cmd",
        arguments={}, status="failed", step_idx=0,
        detail="invalid_tool_arguments: required command",
    ))
    assert actual == json.loads(fixture.read_text())


class Router:
    def __init__(self, batches):
        self.batches = iter(batches)
        self.requests = []

    def resolve_for_model(self, model_id=None):
        return ModelSpec("test", "test", "custom", "test", "https://test.invalid",
                         capabilities=("tools",)), model_id

    def chat(self, messages, **kwargs):
        self.requests.append(json.loads(json.dumps({"messages": messages, **kwargs})))
        batch = next(self.batches)
        if isinstance(batch, str):
            return batch
        return {"role": "assistant", "content": "", "tool_calls": [
            {"id": f"call-{i}", "function": {"name": name, "arguments": args}}
            for i, (name, args) in enumerate(batch)
        ]}


@pytest.mark.parametrize("bad", [
    [("read_skill", "{}"), ("list_dir", "{}"), ("clutch_tools__list_dir", "{}")],
    [("clutch-tools__list_dir", "{")] * 3,
    [("clutch-tools__run_terminal_cmd", "{}")] * 3,
    [("clutch-tools__run_terminal_cmd", '{"command":42}')] * 3,
    [("", "{}")] * 3,
])
def test_invalid_batch_gets_correction_not_execution_fuse(monkeypatch, bad):
    router = Router([bad, [("clutch-tools__list_dir", '{"path":"."}')], "done"])
    executed, steps = [], []
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool",
                        lambda name, *args, **kwargs: executed.append(name) or "file.txt")
    outcome = run_mcp_react_loop(messages=[], servers=[SERVER],
                               callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append))
    assert outcome.output == "done"
    assert executed == ["list_dir"]
    assert outcome.run_stats["fuse_triggered"] is False
    assert len([step for step in steps if step["status"] == "failed"]) == 3
    results = [m for m in router.requests[1]["messages"] if m["role"] == "tool"]
    assert len(results) == 3  # all original IDs paired before asking the model again
    assert all("not executed" in m["content"] for m in results)


def test_repeated_invalid_batches_stop_without_dispatch(monkeypatch):
    router = Router([[('clutch_tools__run_terminal_cmd', '{}')] * 3] * 3)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    def forbidden(*args, **kwargs):
        pytest.fail("Undeclared names must never execute")
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", forbidden)
    outcome = run_mcp_react_loop(messages=[], servers=[SERVER], max_steps=10)
    assert len(router.requests) == 3
    assert outcome.run_stats["stop_reason"] == "tool_failure_fuse"
    assert outcome.run_stats["consecutive_failures"] == 0
    assert "未执行" in outcome.output or "not executed" in outcome.output


def test_tool_prompt_uses_only_current_declared_names(monkeypatch):
    router = Router(["done"])
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    run_mcp_react_loop(messages=[{"role": "user", "content": "hello"}], servers=[SERVER],
                       exclude_builtin_tools=frozenset({"read_file"}))
    request = router.requests[0]
    guidance = "\n".join(m.get("content", "") for m in request["messages"] if m["role"] == "system")
    assert "clutch-tools__run_terminal_cmd" in guidance
    assert "clutch-tools__read_file" not in guidance
    assert "exact" in guidance and "short" in guidance


def test_discovered_tools_remain_declared_after_approval_resume(monkeypatch):
    from src.mcp_tool_discovery import SEARCH_ALIAS

    calls = []
    class Client:
        def __init__(self, *args, **kwargs): pass
        def start(self): return True
        def close(self): pass
        def list_tools(self):
            return [{"name": f"tool_{index:02}", "inputSchema": {"type": "object"}} for index in range(25)]
        def call_tool(self, name, args):
            calls.append(name)
            return {"content": [{"type": "text", "text": "ok"}]}

    router = Router([[(SEARCH_ALIAS, '{"query":"tool_24"}')],
                     [("remote__tool_24", "{}"), ("remote__tool_24", "{}")], "done"])
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.mcp_react.McpClient", Client)
    monkeypatch.setattr("src.permission_rules.resolve_tool_gate", lambda *args, **kwargs: "ask")
    servers = [{"id": "remote", "name": "remote", "endpoint": "test"}]
    first = run_mcp_react_loop(messages=[], servers=servers)
    checkpoint = first.approval_required
    assert checkpoint is not None
    steps = []
    resumed = run_mcp_react_loop(messages=checkpoint["chat_messages"], servers=servers,
                                approved_tool=checkpoint,
                                callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append))
    assert calls == ["tool_24"]
    # Discovery restores availability, never the user's approval of another call.
    second = resumed.approval_required
    assert second is not None and second["tool_call_id"] == "call-1"
    final = run_mcp_react_loop(messages=second["chat_messages"], servers=servers,
                              approved_tool=second,
                              callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append))
    assert final.output == "done"
    assert calls == ["tool_24", "tool_24"]
    assert not [step for step in steps if step["status"] == "failed"]


def test_discovery_history_pairs_ids_only_inside_the_original_batch():
    from src.mcp_tool_discovery import SEARCH_ALIAS, discovered_aliases_from_history

    def call(name):
        return {"role": "assistant", "tool_calls": [{"id": "reused", "function": {"name": name}}]}
    def receipt(name):
        return {"role": "tool", "tool_call_id": "reused", "content": json.dumps({"matched": [name]})}
    assert discovered_aliases_from_history([
        call(SEARCH_ALIAS), receipt("remote__allowed"),
        call("remote__ordinary"), receipt("remote__not-discovered"),
    ]) == {"remote__allowed"}
    assert discovered_aliases_from_history([call(SEARCH_ALIAS), {"role":"user","content":"new turn"}, receipt("invalid")]) == set()


def test_shell_contract_matches_executor(monkeypatch):
    from src.agent_prompt import _environment_layer
    from src.builtin_tools import list_builtin_tools
    monkeypatch.setenv("SHELL", "/bin/zsh")
    environment = _environment_layer("/tmp")
    assert "Shell: /bin/zsh" in environment
    assert "&&" in environment and "exit" in environment
    shell = next(t for t in list_builtin_tools() if t["name"] == "run_command")
    assert "bash -c" not in shell["inputSchema"]["properties"]["command"]["description"]
