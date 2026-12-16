"""Synthetic evidence cases, through real assembly, ReAct and provider formatting.

Expected semantic outcomes are review criteria, never part of model input.
Only the external network / tool boundary is scripted in deterministic tests.
"""

from __future__ import annotations

import io
import json
from copy import deepcopy
from pathlib import Path

import pytest

CASES = json.loads((Path(__file__).parent / "fixtures/execution_evidence_cases.json").read_text())


def case_messages(case):
    if "conversation" in case:
        return [{"id": f"m-{i}", "agent": "User" if item["role"] == "user" else "Assistant",
                 "text": item["text"]} for i, item in enumerate(case["conversation"])]
    messages = []
    if case.get("historyFacts"):
        messages.extend([
            {"id": "old-user", "agent": "User", "text": "现有版本是 v4，文件 deck.pptx。"},
            {"id": "old-answer", "agent": "Assistant", "text": "已记录当前版本 v4。"},
        ])
    if case.get("toolFacts"):
        messages.extend([
            {"id": "first-user", "agent": "User", "text": case["request"]},
            {"id": "receipt-answer", "agent": "Assistant", "text": "当前执行记录如下。", "toolSteps": [
                {"id": f"receipt-{i}", "tool": {"open": "run_terminal_cmd", "list": "list_dir", "read": "read_file"}[fact["action"]],
                 "status": "completed" if fact["ok"] else "failed",
                 "title": f"{fact['action']} {fact.get('path', '.')}",
                 "detail": json.dumps(fact, ensure_ascii=False)}
                for i, fact in enumerate(case["toolFacts"])
            ]},
        ])
    messages.append({"id": "current-user", "agent": "User", "text": case["request"]})
    return messages


def wire_response(content="边界模型的原文", calls=None):
    delta = {"content": content}
    if calls:
        delta["tool_calls"] = [{"index": i, **call} for i, call in enumerate(calls)]
    chunk = {"choices": [{"delta": delta, "finish_reason": "tool_calls" if calls else "stop"}]}
    return io.BytesIO(("data: " + json.dumps(chunk) + "\n\ndata: [DONE]\n").encode())


@pytest.fixture
def network_probe(tmp_path, monkeypatch):
    from src.llm.http_complete import http_chat_complete
    from src.llm.router import LLMProviderRouter, ModelSpec

    router = LLMProviderRouter(_chat=http_chat_complete)
    router.register_model(ModelSpec("evidence", "Evidence fixture", "custom", "fixture", "https://fixture.invalid/v1",
                                    capabilities=("text", "tools")))
    router.set_active_model("evidence")
    router.set_api_key("custom", "fixture-key")
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.workspace.get_workspace_for_run", lambda _: {"workspace_path": str(tmp_path)})
    monkeypatch.setattr("src.preferences_storage.load_permission_mode", lambda: "full")
    wire = []

    def network(request, **kwargs):
        assert request.full_url == "https://fixture.invalid/v1/chat/completions"
        wire.append(json.loads(request.data))
        return wire_response()

    monkeypatch.setattr("urllib.request.urlopen", network)
    return router, wire


@pytest.mark.asyncio
@pytest.mark.parametrize("case", CASES, ids=lambda c: c["id"])
async def test_original_chat_input_keeps_order_receipts_and_declared_tools(case, network_probe):
    from src.main import _llm_chat_reply, initial_state

    _, wire = network_probe
    state = initial_state("synthetic-evidence")
    state["messages"] = case_messages(case)
    before = deepcopy(state["messages"])
    result = await _llm_chat_reply(state, before[-1]["text"], run_id=state["run_id"])
    assert len(wire) == 1
    body = wire[0]
    assert body["tools"] and any(t["function"]["name"] == "clutch-tools__read_file" for t in body["tools"])
    assert body["messages"][0]["role"] == "system"
    assert "After an approved plan" in body["messages"][0]["content"]
    users = [m["content"] for m in body["messages"] if m["role"] == "user"]
    assert users == [m["text"] for m in before if m["agent"] == "User"]
    serialized = json.dumps(body, ensure_ascii=False)
    for fact in case.get("toolFacts", []):
        assert fact.get("path", ".") in serialized
        assert ("completed" if fact["ok"] else "failed") in serialized
        if not fact["ok"]:
            assert fact["reason"] in serialized
    assert all(key not in serialized for key in case["expected"])
    assert "yunbao_input_sources" not in serialized
    assert not any(m["role"] == "tool" for m in body["messages"]), "Historical evidence is not replayed as tool execution"
    assert result[2] == "边界模型的原文", "Runtime must not invent tool calls or rewrite a no-tool model result"
    assert state["messages"] == before


@pytest.mark.asyncio
async def test_actual_provider_request_keeps_historical_tool_target_and_range(network_probe):
    from src.main import _llm_chat_reply, initial_state
    from src.mcp_react import _tool_step_payload

    _, wire = network_probe
    command = "inspect --fields title,body,slideCount /" + "long-directory/" * 40 + "report-v4.pptx"
    step = _tool_step_payload(tool_call_id="inspect-scope", name="run_terminal_cmd",
                              arguments={"command": command}, status="completed",
                              step_idx=1, detail='exit_code=0\n{"title":"山岚","slideCount":1}')
    state = initial_state("evidence-target-wire")
    request = "根据已有结果说明检查了哪些文件和范围，不要执行工具。"
    state["messages"] = [{"id": "u1", "agent": "User", "text": "检查当前文件"},
                         {"id": "a1", "agent": "Assistant", "text": "已取得结果", "toolSteps": [step]},
                         {"id": "u2", "agent": "User", "text": request}]
    await _llm_chat_reply(state, request, run_id=state["run_id"])
    assert len(wire) == 1
    assert command in str(wire[0]["messages"])
    assert "inspect-scope" in str(wire[0]["messages"])
    assert all(m["role"] != "tool" and "tool_calls" not in m for m in wire[0]["messages"])


@pytest.mark.asyncio
@pytest.mark.parametrize("tool,arguments", [
    ("read_file", {"path": "deck.pptx", "limit": 1}),
    ("search_replace", {"path": "deck.pptx", "old_string": "synthetic title", "new_string": "new title"}),
])
async def test_binary_text_failure_reaches_provider_and_historical_request(network_probe, monkeypatch, tmp_path, tool, arguments):
    from zipfile import ZipFile
    from src.main import _llm_chat_reply, initial_state

    _, wire = network_probe
    with ZipFile(tmp_path / "deck.pptx", "w") as archive:
        archive.writestr("docProps/core.xml", "<title>synthetic title</title>")
    before = (tmp_path / "deck.pptx").read_bytes()

    def network(request, **kwargs):
        body = json.loads(request.data)
        wire.append(body)
        if len(wire) == 1:
            return wire_response("", [{"id": "binary-read", "type": "function", "function": {
                "name": "clutch-tools__" + tool, "arguments": json.dumps(arguments),
            }}])
        if len(wire) == 2:
            receipt = body["messages"][-1]
            assert receipt["role"] == "tool" and receipt["tool_call_id"] == "binary-read"
            assert receipt["content"].startswith("Error executing tool:")
            assert "UTF-8" in receipt["content"] and "PK" not in receipt["content"]
        else:
            history = str(body["messages"])
            assert steps[0]["id"] in history and "failed" in history and "UTF-8" in history
            assert "docProps/core.xml" not in history
        return wire_response("文件操作未成功。")

    monkeypatch.setattr("urllib.request.urlopen", network)
    state = initial_state("binary-evidence")
    request = "检查 deck.pptx"
    state["messages"] = [{"id": "u", "agent": "User", "text": request}]
    events = []

    async def event(kind, payload):
        events.append((kind, deepcopy(payload)))

    result = await _llm_chat_reply(state, request, run_id=state["run_id"], emit_lifecycle=event)
    assert len(wire) == 2
    steps = [p for kind, p in events if kind == "tool_step" and p.get("status") == "failed"]
    assert len(steps) == 1 and steps[0]["arguments"] == arguments
    assert (tmp_path / "deck.pptx").read_bytes() == before
    state["messages"] += [
        {"id": "a", "agent": "Assistant", "text": result[2], "toolSteps": steps},
        {"id": "u2", "agent": "User", "text": "刚才检查成功了吗？"},
    ]
    await _llm_chat_reply(state, state["messages"][-1]["text"], run_id=state["run_id"])
    assert len(wire) == 3


@pytest.mark.asyncio
async def test_actual_tool_failure_remains_failed_on_next_provider_request(network_probe, monkeypatch):
    from src.main import _llm_chat_reply, initial_state

    _, wire = network_probe
    executed = []

    def network(request, **kwargs):
        body = json.loads(request.data)
        wire.append(body)
        if len(wire) == 1:
            return wire_response("检查文件。", [{"id": "call-read", "type": "function", "function": {
                "name": "clutch-tools__read_file", "arguments": '{"path":"deck.pptx"}',
            }}])
        assert body["messages"][-1]["role"] == "tool"
        assert "permission_denied" in body["messages"][-1]["content"]
        return wire_response("读取被拒绝，尚未读取或修改。")

    def tool(name, arguments, **kwargs):
        executed.append((name, arguments))
        raise PermissionError("permission_denied: fixture")

    monkeypatch.setattr("urllib.request.urlopen", network)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", tool)
    state = initial_state("evidence-failure")
    state["messages"] = [{"id": "u", "agent": "User", "text": "检查 deck.pptx"}]
    events = []

    async def event(kind, payload):
        events.append((kind, deepcopy(payload)))

    result = await _llm_chat_reply(state, "检查 deck.pptx", run_id=state["run_id"], emit_lifecycle=event)
    assert len(executed) == 1 and len(wire) == 2
    assert result[2] == "读取被拒绝，尚未读取或修改。"
    assert any(payload.get("status") == "failed" for _, payload in events if isinstance(payload, dict))


@pytest.mark.asyncio
@pytest.mark.parametrize('field', ['reasoning_content', 'reasoning'])
@pytest.mark.parametrize('stream', [True, False])
async def test_tool_roundtrip_preserves_provider_reasoning_on_actual_wire(network_probe, monkeypatch, field, stream):
    from src.main import _llm_chat_reply, initial_state

    _, wire = network_probe
    fragments = ['synthetic reasoning A', ' and B']
    call = {'id': 'read-1', 'type': 'function', 'function': {
        'name': 'clutch-tools__read_file', 'arguments': '{"path":"note.md"}',
    }}

    def network(request, **kwargs):
        body = json.loads(request.data)
        wire.append(body)
        if len(wire) == 1:
            if not stream:
                return io.BytesIO(json.dumps({'choices': [{'message': {
                    'role': 'assistant', 'content': '', field: ''.join(fragments), 'tool_calls': [call],
                }, 'finish_reason': 'tool_calls'}]}).encode())
            chunks = [
                {'choices': [{'delta': {field: fragments[0]}}]},
                {'choices': [{'delta': {field: fragments[1], 'tool_calls': [{'index': 0, **call}]},
                              'finish_reason': 'tool_calls'}]},
            ]
            return io.BytesIO((''.join('data: ' + json.dumps(x) + '\n\n' for x in chunks)
                               + 'data: [DONE]\n').encode())
        return wire_response('正文只含实际结果。')

    monkeypatch.setattr('urllib.request.urlopen', network)
    monkeypatch.setattr('src.builtin_tools.execute_builtin_tool', lambda *_args, **_kwargs: 'TITLE=山岚')
    state = initial_state('reasoning-wire')
    state['messages'] = [{'id': 'u', 'agent': 'User', 'text': '读取 note.md'}]
    result = await _llm_chat_reply(state, '读取 note.md', run_id=state['run_id'])
    assert len(wire) == 2
    assistant = wire[-1]['messages'][-2]
    assert assistant.get(field) == 'synthetic reasoning A and B'
    assert assistant['tool_calls'][0]['id'] == wire[-1]['messages'][-1]['tool_call_id'] == 'read-1'
    assert wire[-1]['messages'][-1]['content'] == 'TITLE=山岚'
    assert result[2] == '正文只含实际结果。'


@pytest.mark.asyncio
async def test_no_tools_model_prompt_does_not_claim_bound_execution(network_probe):
    from dataclasses import replace
    from src.main import _llm_chat_reply, initial_state

    router, wire = network_probe
    router.register_model(replace(router.get_active_model(), capabilities=("text", "no_tools")))
    state = initial_state("evidence-no-tools")
    state["messages"] = [{"id": "u", "agent": "User", "text": "解释思路"}]
    await _llm_chat_reply(state, "解释思路", run_id=state["run_id"])
    assert "tools" not in wire[0]
    assert "No MCP tools are bound" in wire[0]["messages"][0]["content"]


@pytest.mark.parametrize("mode", ["known_no_tools", "empty_catalog", "provider_rejects_tools"])
def test_request_catalog_is_only_availability_source_across_all_react_paths(monkeypatch, mode):
    from src.agent_prompt import compose_agent_prompt_assembly
    from src.llm.router import ModelSpec
    from src.mcp_react import run_mcp_react_loop

    requests = []

    class Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Fixture", "custom", "fixture", "https://fixture.invalid",
                             capabilities=("no_tools",) if mode == "known_no_tools" else ("tools",)), None

        def chat(self, messages, tools=None, **kwargs):
            requests.append((deepcopy(messages), deepcopy(tools)))
            if mode == "provider_rejects_tools" and len(requests) == 1:
                raise RuntimeError("does not support tools")
            return "仅提供分析，未执行工具。"

    monkeypatch.setattr("src.models_config.get_router", Router)
    if mode == "empty_catalog":
        monkeypatch.setattr("src.builtin_tools.list_builtin_tools", lambda: [])
    assembly = compose_agent_prompt_assembly({"agentType": "clutch", "skills": []},
                                             model_name="Fixture", model_api="fixture")
    messages = [{"role": "system", "content": assembly.as_system_prompt()}, {"role": "user", "content": "解释思路"}]
    before = deepcopy(messages)
    outcome = run_mcp_react_loop(messages=messages, servers=[{"id": "clutch-tools", "virtual": True}])
    assert requests[-1][1] is None
    prompt = requests[-1][0][0]["content"]
    assert "No MCP tools are bound" in prompt
    assert "Available names:" not in prompt
    assert "never claim you lack access" not in prompt
    assert outcome.output == "仅提供分析，未执行工具。"
    assert messages == before


def test_workflow_shares_actual_request_tool_availability(network_probe, tmp_path):
    from dataclasses import replace
    from src.agent_executor import _run_clutch_chat_task

    router, wire = network_probe
    router.register_model(replace(router.get_active_model(), capabilities=("text", "no_tools")))
    _run_clutch_chat_task(
        agent_dict={"agentType": "clutch", "builtin": True, "name": "Fixture"},
        task_instruction="解释思路", model_input="解释思路", agent_ref="fixture", label="Fixture",
        run_id="workflow-evidence", node_id="node", stream_log=lambda _: None,
        execution_context={"workspace_path": str(tmp_path), "permission_mode": "full"},
    )
    assert len(wire) == 1 and "tools" not in wire[0]
    assert "No MCP tools are bound" in wire[0]["messages"][0]["content"]
