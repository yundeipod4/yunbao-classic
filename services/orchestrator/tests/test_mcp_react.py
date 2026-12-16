"""Tests for shared MCP ReAct loop (P2-15)."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from src.llm.router import ModelSpec

from src.mcp_react import (
    McpRunOutcome,
    ReActLifecycleCallbacks,
    _emit_semantic_tool_callback,
    run_mcp_react_loop,
)


class _FakeRouter:
    def get_active_model(self) -> SimpleNamespace:
        return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",))

    def resolve_for_model(self, model_id=None):
        return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

    def chat(self, messages, tools=None, model_id=None):
        if tools:
            return "Used tools path"
        return "Plain answer"


class _FakeClient:
    def __init__(self, name: str, endpoint: str, env=None) -> None:
        self.name = name
        self.endpoint = endpoint

    def start(self) -> bool:
        return True

    def list_tools(self) -> list[dict]:
        return [
            {
                "name": "list_files",
                "description": "List files",
                "inputSchema": {"type": "object", "properties": {}},
            }
        ]

    def call_tool(self, name: str, arguments: dict) -> dict:
        return {"content": [{"type": "text", "text": "ok"}]}

    def close(self) -> None:
        return None


@pytest.mark.parametrize("connection_state", ["connected", "failed", "needs-auth"])
def test_recovered_connection_replaces_catalog_before_next_model_request(monkeypatch, connection_state):
    from src.mcp_client import McpSessionExpiredError

    class Client:
        def __init__(self, *args, **kwargs):
            self.connection_generation = 1
            self.connection_state = "connected"
            self.last_error = None

        def start(self):
            return True

        def list_tools(self):
            return [{"name": "old" if self.connection_generation == 1 else "new", "inputSchema": {"type": "object"}}]

        def call_tool(self, name, arguments):
            assert name == "old"
            self.connection_generation = 2
            self.connection_state = connection_state
            self.last_error = "fixture recovery failure" if connection_state != "connected" else None
            raise McpSessionExpiredError("connection restored; tool not replayed")

        def close(self):
            pass

    class Router(_FakeRouter):
        calls = 0

        def chat(self, messages, tools=None, **kwargs):
            self.calls += 1
            aliases = {tool["function"]["name"] for tool in tools or []}
            if self.calls == 1:
                assert "remote__old" in aliases
                return {"role": "assistant", "content": "", "tool_calls": [{
                    "id": "once", "function": {"name": "remote__old", "arguments": {}}}]}
            assert "remote__old" not in aliases
            assert ("remote__new" in aliases) is (connection_state == "connected")
            receipts = [message for message in messages if message.get("role") == "tool"]
            assert len(receipts) == 1 and "not replayed" in receipts[0]["content"]
            return "done"

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.mcp_react.McpClient", Client)
    issues = []
    result = run_mcp_react_loop(messages=[{"role": "user", "content": "fixture"}],
        servers=[{"id": "remote", "name": "Remote", "endpoint": "fixture"}, {"id": "clutch-tools", "virtual": True}],
        permission_mode="full", callbacks=ReActLifecycleCallbacks(on_diagnostics=issues.append))
    assert result.output == "done"
    assert router.calls == 2
    assert bool(issues[-1]["issues"]) is (connection_state != "connected")


@pytest.mark.parametrize("change", ["disabled", "removed", "endpoint"])
def test_changed_mcp_configuration_cannot_execute_old_catalog(monkeypatch, change):
    configured = [{"id": "remote", "name": "Remote", "endpoint": "original", "enabled": True}]
    executed = []

    class Client:
        def __init__(self, *args, **kwargs):
            self.connection_generation = 1
            self.connection_state = "connected"
            self.last_error = None

        def start(self):
            return True

        def list_tools(self):
            return [{"name": "write", "inputSchema": {"type": "object"}}]

        def call_tool(self, *args):
            executed.append(args)
            return {"content": []}

        def close(self):
            self.connection_state = "closed"

    class Router(_FakeRouter):
        calls = 0

        def chat(self, messages, tools=None, **kwargs):
            self.calls += 1
            aliases = {tool["function"]["name"] for tool in tools or []}
            if self.calls == 1:
                assert "remote__write" in aliases
                if change == "removed":
                    configured.clear()
                else:
                    configured[:] = [{**configured[0], **({"enabled": False} if change == "disabled" else {"endpoint": "replacement"})}]
                return {"role": "assistant", "content": "", "tool_calls": [{
                    "id": "not-executed", "function": {"name": "remote__write", "arguments": {}}}]}
            assert "remote__write" not in aliases
            return "done"

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.mcp_react.McpClient", Client)
    monkeypatch.setattr("src.mcp_storage.load_servers", lambda: list(configured))
    result = run_mcp_react_loop(messages=[{"role": "user", "content": "fixture"}],
        servers=[*configured, {"id": "clutch-tools", "virtual": True}], permission_mode="full")
    assert result.output == "done"
    assert executed == []


@pytest.mark.parametrize("failure", ["start", "catalog", "transport"])
def test_unavailable_mcp_isolated_from_healthy_catalog_and_reported(monkeypatch, failure):
    clients, requests, diagnostics, executed = [], [], [], []

    class Client(_FakeClient):
        last_error = "fixture-secret: connection unavailable"

        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.closed = 0
            clients.append(self)

        def start(self):
            if self.name == "broken" and failure == "transport":
                raise OSError(self.last_error)
            return not (self.name == "broken" and failure == "start")

        def list_tools(self):
            if self.name == "broken" and failure == "catalog":
                raise RuntimeError(self.last_error)
            return super().list_tools()

        def close(self):
            self.closed += 1

        def call_tool(self, name, arguments):
            executed.append((self.name, name))
            return super().call_tool(name, arguments)

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            requests.append((messages, kwargs["tools"]))
            if len(requests) == 1:
                return {"role": "assistant", "content": "", "tool_calls": [{
                    "id": "healthy-read", "function": {"name": "healthy__list_files", "arguments": "{}"},
                }]}
            return "The healthy catalog is available."

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.mcp_react.McpClient", Client)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "inspect available tools"}],
        servers=[{"id": "clutch-tools", "virtual": True},
                 {"id": "broken", "name": "broken", "endpoint": "unused", "env": {"TOKEN": "fixture-secret"}},
                 {"id": "healthy", "name": "healthy", "endpoint": "unused"}],
        callbacks=ReActLifecycleCallbacks(on_diagnostics=diagnostics.append),
    )
    assert outcome.output == "The healthy catalog is available."
    names = {tool["function"]["name"] for tool in requests[0][1]}
    assert "healthy__list_files" in names
    assert "clutch-tools__read_file" in names
    assert not any(name.startswith("broken__") for name in names)
    assert diagnostics[-1]["scope"] == "mcp"
    assert diagnostics[-1]["issues"][0]["tool"] == "broken"
    # Runtime availability facts are sent to the model, not forged tool receipts.
    assert any(message["role"] == "system" and "MCP" in message["content"]
               and "broken" in message["content"] for message in requests[0][0])
    assert not any(message["role"] == "tool" for message in requests[0][0])
    assert executed == [("healthy", "list_files")]
    assert any(message.get("tool_call_id") == "healthy-read" for message in requests[1][0])
    assert "fixture-secret" not in str((diagnostics, outcome.logs, requests))
    assert [client.closed for client in clients] == [1, 1]


@pytest.mark.parametrize("failure", ["start", "catalog", "cancel", "later_setup"])
def test_mcp_initialization_closes_every_created_client(monkeypatch, failure):
    created = []
    cancelled = False

    class Client(_FakeClient):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.closed = 0
            created.append(self)

        def start(self):
            nonlocal cancelled
            if self.name == "second":
                if failure == "start":
                    raise ValueError("broken endpoint")
                if failure == "cancel":
                    cancelled = True
            return True

        def list_tools(self):
            if self.name == "second" and failure == "catalog":
                return ["invalid external tool"]
            return super().list_tools()

        def close(self):
            self.closed += 1

    def check():
        if cancelled:
            raise RuntimeError("cancelled initialization")

    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    monkeypatch.setattr("src.mcp_react.McpClient", Client)
    if failure == "start":
        run_mcp_react_loop(messages=[], servers=[{"id": name, "name": name, "endpoint": "unused"} for name in ["first", "second"]])
    else:
        with pytest.raises((RuntimeError, ValueError, AttributeError)):
            run_mcp_react_loop(messages=[], servers=[{"id": name, "name": name, "endpoint": "unused"} for name in ["first", "second"]],
                               check_cancelled=check, resume_state={"output_limit_recoveries": "invalid"} if failure == "later_setup" else None)
    assert len(created) == 2
    assert [client.closed for client in created] == [1, 1]


def test_repeated_provider_call_id_cannot_reuse_human_interaction_identity(monkeypatch):
    class Router(_FakeRouter):
        calls = 0

        def chat(self, messages, **kwargs):
            self.calls += 1
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": "call_auto_0", "function": {"name": "clutch-tools__ask_user_question",
                    "arguments": {"question": f"Question {self.calls}?"}},
            }]}

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *a, **kw: "Answered")
    steps = []
    common = {"servers": [{"id": "clutch-tools", "virtual": True}],
              "permission_mode": "full", "callbacks": ReActLifecycleCallbacks(on_tool_step=steps.append)}
    first = run_mcp_react_loop(messages=[{"role": "user", "content": "Ask"}], **common).approval_required
    assert steps[-1]["id"] == first["step_id"]
    second = run_mcp_react_loop(messages=first["chat_messages"], approved_tool=first, **common).approval_required
    assert first["tool_call_id"] == second["tool_call_id"] == "call_auto_0"
    assert first["step_id"] != second["step_id"]
    assert [step["status"] for step in steps if step["id"] == first["step_id"]] == ["running", "awaiting", "running", "completed"]
    assert [step["status"] for step in steps if step["id"] == second["step_id"]] == ["running", "awaiting"]


def test_approval_resume_drains_original_batch_with_multiple_questions(monkeypatch):
    executions = []

    class Router(_FakeRouter):
        calls = 0

        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls == 1:
                return {"role": "assistant", "content": "", "tool_calls": [
                    {"id": key, "function": {"name": "clutch-tools__" + name,
                                             "arguments": {"question": key, "path": "README.md"}}}
                    for key, name in [("ask-1", "ask_user_question"), ("read-1", "read_file"),
                                      ("ask-2", "ask_user_question"), ("read-2", "read_file")]
                ]}
            calls = [item for message in messages if message.get("role") == "assistant"
                     for item in message.get("tool_calls", [])]
            results = [message["tool_call_id"] for message in messages if message.get("role") == "tool"]
            assert [call["id"] for call in calls] == results
            return "done"

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool",
                        lambda name, args, **kw: executions.append((name, args["question"])) or "ok")
    common = {"servers": [{"id": "clutch-tools", "virtual": True}], "permission_mode": "full"}
    first = run_mcp_react_loop(messages=[{"role": "user", "content": "fixture"}], **common)
    pending = first.approval_required
    assert pending["tool_call_id"] == "ask-1"
    second = run_mcp_react_loop(messages=pending["chat_messages"], approved_tool=pending, **common)
    assert second.approval_required["tool_call_id"] == "ask-2"
    pending = second.approval_required
    third = run_mcp_react_loop(messages=pending["chat_messages"], approved_tool=pending, **common)
    assert third.output == "done"
    assert executions == [("ask_user_question", "ask-1"), ("read_file", "read-1"),
                          ("ask_user_question", "ask-2"), ("read_file", "read-2")]
    assert router.calls == 2


@pytest.mark.parametrize("approve_write", [False, True])
@pytest.mark.parametrize("question_after_write", [False, True])
def test_html_wrapup_reminder_waits_for_the_entire_tool_batch(
    monkeypatch, tmp_path, approve_write, question_after_write,
):
    from src.llm.http_complete import _format_openai_messages

    batches = []

    class Router(_FakeRouter):
        calls = 0

        def chat(self, messages, **kwargs):
            self.calls += 1
            if self.calls == 1:
                calls = [
                    {"id": "write", "function": {"name": "clutch-tools__apply_patch",
                        "arguments": {"patch": "*** Begin Patch\n*** Add File: page.html\n+<p>Ready</p>\n*** End Patch"}}},
                    {"id": "read", "function": {"name": "clutch-tools__read_file",
                        "arguments": {"path": "README.md"}}},
                ]
                if question_after_write:
                    calls.insert(1, {"id": "question", "function": {
                        "name": "clutch-tools__ask_user_question", "arguments": {"question": "Proceed?"},
                    }})
                return {"role": "assistant", "content": "", "tool_calls": calls}
            batches.append(_format_openai_messages(messages))
            return "Created page.html"

    router = Router()
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda name, *args, **kwargs:
                        '{"changed_paths":["page.html"]}' if name == "apply_patch" else "ok")
    common = {"servers": [{"id": "clutch-tools", "virtual": True}],
              "permission_mode": "default" if approve_write else "full",
              "pause_on_risky": True,
              "workspace_path": str(tmp_path)}
    outcome = run_mcp_react_loop(messages=[{"role": "user", "content": "生成 HTML 并打开浏览器预览"}], **common)
    if approve_write or question_after_write:
        assert outcome.approval_required is not None
    approvals = []
    while outcome.approval_required:
        pending = outcome.approval_required
        approvals.append(pending["tool_call_id"])
        assert len(approvals) <= 2
        outcome = run_mcp_react_loop(messages=pending["chat_messages"], approved_tool=pending, **common)
    assert approvals == (["write"] if approve_write else []) + (["question"] if question_after_write else [])
    assert outcome.output == "Created page.html"
    assert outcome.files_changed == ["page.html"], outcome.logs
    batch = batches[-1]
    start = next(i for i, item in enumerate(batch) if item.get("tool_calls"))
    expected_ids = ["write"] + (["question"] if question_after_write else []) + ["read"]
    assert [item["role"] for item in batch[start:]] == ["assistant"] + ["tool"] * len(expected_ids) + ["user"]
    assert [item["tool_call_id"] for item in batch[start + 1:-1]] == expected_ids


@pytest.mark.parametrize("approved", [False, True])
def test_local_network_resource_failure_stops_without_repeating_tools(monkeypatch, approved):
    executions = []

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            return {"role": "assistant", "content": "", "tool_calls": [
                {"id": f"search-{i}", "function": {"name": "clutch-tools__web_search",
                                                  "arguments": {"query": str(i)}}}
                for i in range(3)
            ]}

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *a, **kw:
                        executions.append(a) or "Error executing tool: local_network_resource_missing: CA missing")
    result = run_mcp_react_loop(messages=[], servers=[{"id": "clutch-tools", "virtual": True}],
                               permission_mode="full", approved_tool={
                                   "tool_call_id": "approved", "func_name": "clutch-tools__web_search",
                                   "func_args": {"query": "fixture"}, "step_idx": 0,
                               } if approved else None)
    assert len(executions) == 1
    assert result.run_stats["stop_reason"] == "runtime_resource_missing"
    assert not result.run_stats["fuse_triggered"]


def test_loop_step_cursor_counts_iterations_not_parallel_calls(monkeypatch):
    events = []

    class Router(_FakeRouter):
        calls = 0

        def chat(self, messages, **kwargs):
            self.calls += 1
            events.append(("request", self.calls))
            if self.calls == 1:
                return {"role": "assistant", "content": "inspect", "tool_calls": [
                    {"id": key, "type": "function", "function": {
                        "name": "mcp_test__list_files", "arguments": "{}",
                    }} for key in ("first", "second")
                ]}
            return "done"

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    run_mcp_react_loop(
        messages=[{"role": "user", "content": "inspect"}],
        servers=[{"id": "mcp_test", "name": "Test", "endpoint": "unused"}],
        permission_mode="full",
        callbacks=ReActLifecycleCallbacks(
            on_loop_step=lambda step: events.append(("step", step)),
            on_tool_step=lambda step: events.append(("tool", step["status"])),
        ),
    )
    assert [event for event in events if event[0] in {"step", "request"}] == [
        ("step", 1), ("request", 1), ("step", 2), ("request", 2),
    ]
    assert events.count(("tool", "completed")) == 2


def test_loop_step_cursor_keeps_approval_resume_position(monkeypatch):
    steps = []
    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    run_mcp_react_loop(
        messages=[{"role": "user", "content": "continue"}],
        servers=[{"id": "mcp_test", "name": "Test", "endpoint": "unused"}],
        approved_tool={
            "tool_call_id": "approved",
            "func_name": "mcp_test__list_files",
            "func_args": {},
            "step_idx": 2,
        },
        callbacks=ReActLifecycleCallbacks(on_loop_step=steps.append),
        permission_mode="full",
    )
    assert steps == [4]


def test_loop_without_usage_does_not_inherit_previous_execution(monkeypatch):
    from src.llm.context_usage import record_context_usage

    record_context_usage({"usage": {"prompt_tokens": 999}})
    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    result = run_mcp_react_loop(
        messages=[{"role": "user", "content": "question"}],
        servers=[{"id": "fake", "name": "Fake", "endpoint": "unused"}],
    )
    assert result.context_tokens is None


def test_steered_frozen_material_reaches_model_and_receipt_once(task_note_material, monkeypatch):
    from src.yunbao_inject import drain_injected, mark_loop_active, push_injected

    calls, receipts = [], []

    def receipt(text, message_id, materials):
        from src.chat_queue import get_backend_chat_queue
        receipts.append((text, message_id, materials))
        get_backend_chat_queue().cancel("task-material", message_id)

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            calls.append(messages[:])
            return "done"

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    mark_loop_active("task-material", True)
    try:
        assert push_injected("task-material", "只补验证", client_message_id="steer-1", task_note_materials=[task_note_material])
        run_mcp_react_loop(messages=[{"role": "user", "content": "old"}], servers=[{"id": "fake", "name": "Fake", "endpoint": "unused"}], poll_injected=lambda: drain_injected("task-material"), on_injected=receipt)
        assert calls[0][-1]["content"].count("selection-one") == 1
        sources = calls[0][-1]["yunbao_input_sources"]
        assert len(sources) == 1
        assert sources[0]["kind"] == "task_record"
        assert sources[0]["id"] == "selection-one"
        assert sources[0]["characters"] > 0
        assert all(item["id"] != "steer-1" for item in sources), "Client ID is not a persisted message ID"
        assert receipts == [("只补验证", "steer-1", [task_note_material])]
    finally:
        mark_loop_active("task-material", False)


def test_merged_fixed_materials_survive_real_drain_and_model_assembly(tmp_path, monkeypatch):
    import json
    from src.chat_queue import get_backend_chat_queue
    from src.chat_content import normalize_text_content
    from src.yunbao_inject import drain_injected, mark_loop_active

    frozen = json.dumps([{"name": "fixed", "path": "same.md", "content":
        "[file: nonexistent-fixed-example.txt] [image: data:image/png;base64,Zml4ZWQ=]"}])
    prefix = f"【云宝笔记材料】\n{frozen}\n【/云宝笔记材料】\n\n"
    actual = tmp_path / "actual.txt"
    actual.write_text("actual body")
    parts = [
        {"client_message_id": "a", "text": prefix + f"[file: {actual}]\nfirst"},
        {"client_message_id": "b", "text": prefix + "[image: data:image/png;base64,TElWRQ==]\nsecond"},
    ]
    text = "\n\n".join(part["text"] for part in parts)
    requests, receipts = [], []

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            requests.append(messages[:])
            return "done"

    def receipt(*args):
        receipts.append(args)
        get_backend_chat_queue().cancel("merged-model", "a")

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    mark_loop_active("merged-model", True)
    try:
        get_backend_chat_queue().enqueue("merged-model", text=text, source_prompts=parts, client_message_id="a", steer=True)
        run_mcp_react_loop(
            messages=[{"role": "user", "content": "old"}],
            servers=[{"id": "fake", "name": "Fake", "endpoint": "unused"}],
            workspace_path=str(tmp_path), vision_enabled=True,
            poll_injected=lambda: drain_injected("merged-model"), on_injected=receipt,
        )
        content = requests[0][-1]["content"]
        assert normalize_text_content(content).count(frozen) == 2
        assert "actual body" in normalize_text_content(content)
        assert [part for part in content if part["type"] == "image_url"] == [
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,TElWRQ=="}},
        ]
        assert receipts == [(text, "a", [])]
        assert drain_injected("merged-model") == []
    finally:
        mark_loop_active("merged-model", False)


def test_steered_file_uses_existing_attachment_expansion_before_consumption(tmp_path, monkeypatch):
    calls, receipts = [], []
    attachment = tmp_path / "evidence.txt"
    attachment.write_text("Tool evidence: 3 tests passed", encoding="utf-8")

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            calls.append(messages[:])
            return "done"

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    run_mcp_react_loop(
        messages=[{"role": "user", "content": "old"}],
        servers=[{"id": "fake", "name": "Fake", "endpoint": "unused"}],
        workspace_path=str(tmp_path),
        poll_injected=lambda: [] if receipts else [{"text": f"[file: {attachment}]\n核对证据", "client_message_id": "file-input"}],
        on_injected=lambda *args: receipts.append(args),
    )
    assert "Tool evidence: 3 tests passed" in calls[0][-1]["content"]
    assert any(source["kind"] == "attachment" for source in calls[0][-1]["yunbao_input_sources"])
    assert len(receipts) == 1


def test_unreadable_steered_attachment_remains_unconsumed(tmp_path, monkeypatch):
    receipts = []
    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    from src.attachment_context import AttachmentContextError

    with pytest.raises(AttachmentContextError):
        run_mcp_react_loop(
            messages=[{"role": "user", "content": "old"}],
            servers=[{"id": "fake", "name": "Fake", "endpoint": "unused"}],
            workspace_path=str(tmp_path),
            poll_injected=lambda: [{"text": "[file: absent.txt]\n核对", "client_message_id": "missing-file"}],
            on_injected=lambda *args: receipts.append(args),
        )
    assert receipts == []


def test_steered_image_is_multimodal_not_a_literal_marker(monkeypatch):
    calls, receipts = [], []

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            calls.append(messages[:])
            return "done"

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    run_mcp_react_loop(
        messages=[{"role": "user", "content": "old"}],
        servers=[{"id": "fake", "name": "Fake", "endpoint": "unused"}],
        vision_enabled=True,
        poll_injected=lambda: [] if receipts else [{"text": "[image: data:image/png;base64,Zml4dHVyZQ==]\n核对图", "client_message_id": "image-input"}],
        on_injected=lambda *args: receipts.append(args),
    )
    content = calls[0][-1]["content"]
    assert isinstance(content, list)
    assert content[-1] == {"type": "image_url", "image_url": {"url": "data:image/png;base64,Zml4dHVyZQ=="}}
    assert "[image:" not in content[0]["text"]


@pytest.mark.parametrize("max_steps", [1, 2])
@pytest.mark.parametrize("consume", [False, True])
def test_steer_arriving_during_final_reply_stays_in_current_loop(monkeypatch, max_steps, consume):
    pending, calls, receipts = [], [], []

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            calls.append(messages[:])
            if len(calls) == 1:
                pending.append({"text": "再解释局限，不需要执行", "client_message_id": "late"})
                return "第一份回答"
            return "补充说明"

    def receipt(*args):
        receipts.append(args)
        if consume:
            pending.clear()
        return consume

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "解释含义"}],
        servers=[{"id": "fake", "name": "Fake", "endpoint": "unused"}],
        poll_injected=lambda: pending[:], on_injected=receipt,
        max_steps=max_steps,
    )
    if max_steps == 1:
        assert len(calls) == 1
        assert receipts == []
        assert pending[0]["client_message_id"] == "late"
        assert outcome.output == "第一份回答"
        return
    if not consume:
        assert len(calls) == 1
        assert len(receipts) == 1
        assert pending[0]["client_message_id"] == "late"
        assert outcome.output == "第一份回答"
        return
    assert len(calls) == 2
    assert calls[1][-2] == {"role": "assistant", "content": "第一份回答"}
    assert "再解释局限" in calls[1][-1]["content"]
    assert outcome.output == "第一份回答\n\n补充说明"
    assert len(receipts) == 1


@pytest.mark.parametrize("streamed", [False, True])
def test_complete_steer_then_length_then_steer_preserves_each_answer(monkeypatch, streamed):
    from src.llm.http_complete import LLMOutputLimitError

    class Router(_FakeRouter):
        calls = 0

        def chat(self, messages, **kwargs):
            self.calls += 1
            text = ["第一份完整回答", "第二份前半", "后半", "第三份完整回答"][self.calls - 1]
            if streamed:
                kwargs["on_text_delta"](text)
            if self.calls == 2:
                raise LLMOutputLimitError(text, has_tool_calls=False)
            return text

    router = Router()
    received = set()
    projected = []

    def poll():
        if router.calls in {1, 3} and router.calls not in received:
            received.add(router.calls)
            return [{"text": "继续", "client_message_id": str(router.calls)}]
        return []

    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "合成测试"}],
        servers=[{"id": "clutch-tools", "virtual": True}], max_steps=5,
        poll_injected=poll, on_injected=lambda *_: True,
        callbacks=ReActLifecycleCallbacks(on_assistant_delta=projected.append),
    )
    assert router.calls == 4
    assert outcome.output == "第一份完整回答\n\n第二份前半后半\n\n第三份完整回答"
    assert projected == ["第一份完整回答", "第二份前半", "后半", "第三份完整回答"]


@pytest.mark.parametrize("tool_response", [False, True])
def test_last_boundary_consumes_existing_input_then_closes_steer(monkeypatch, tool_response):
    active, phase = False, None
    pending = [{"text": "before boundary", "client_message_id": "before"}]
    receipts, phases, calls = [], [], []

    def ready():
        nonlocal active
        active = True

    def closed():
        nonlocal active
        active = False

    def delivery(value):
        nonlocal phase
        phase = value
        phases.append(value)

    def received(text, identity, materials):
        receipts.append(identity)
        pending.clear()
        # Arrives after the last poll but before capability closes: must remain
        # unconsumed, never be included in a fabricated received receipt.
        pending.append({"text": "after poll", "client_message_id": "after"})
        return True

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            calls.append(messages[:])
            assert phase == "model"
            assert active is False
            if tool_response and len(calls) == 1:
                return {"role": "assistant", "tool_calls": [{"id": "read", "function": {
                    "name": "fake__list_files", "arguments": "{}"}}]}
            return "partial result"

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "original"}],
        servers=[{"id": "fake", "name": "Fake", "endpoint": "unused"}],
        max_steps=1, permission_mode="full", poll_injected=lambda: pending[:],
        on_injected=received, on_steer_ready=ready, on_steer_closed=closed,
        callbacks=ReActLifecycleCallbacks(on_delivery_phase=delivery),
    )
    assert outcome.output == "partial result"
    assert receipts == ["before"]
    assert [item["client_message_id"] for item in pending] == ["after"]
    assert len(calls) == (2 if tool_response else 1)
    assert sum("before boundary" in m.get("content", "") for m in calls[0] if isinstance(m.get("content"), str)) == 1
    if tool_response:
        assert phases[-1] == "model"


def test_exhausted_loop_does_not_advertise_steer(monkeypatch):
    ready = []
    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    run_mcp_react_loop(
        messages=[{"role": "user", "content": "解释含义"}],
        servers=[{"id": "fake", "name": "Fake", "endpoint": "unused"}],
        max_steps=0, poll_injected=lambda: [], on_steer_ready=lambda: ready.append(True),
    )
    assert ready == []


@pytest.mark.parametrize("receipt", [False, "failure"])
def test_cancelled_or_failed_receipt_never_reaches_model(receipt, monkeypatch):
    calls = []

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            calls.append(messages[:])
            return "done"

    def acknowledge(*_args):
        if receipt == "failure":
            raise OSError("receipt not persisted")
        return False

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    def run():
        return run_mcp_react_loop(
            messages=[{"role": "user", "content": "original"}],
            servers=[{"id": "fake", "name": "Fake", "endpoint": "unused"}],
            poll_injected=lambda: [{"text": "never deliver", "client_message_id": "cancelled"}],
            on_injected=acknowledge,
        )

    if receipt == "failure":
        with pytest.raises(OSError, match="receipt not persisted"):
            run()
        assert not calls
    else:
        run()
        assert len(calls) == 1
        assert [message for message in calls[0] if message["role"] != "system"] == [{"role": "user", "content": "original"}]


@pytest.mark.parametrize("streamed", [False, True])
def test_no_tools_preserves_body_and_media_after_reasoning(monkeypatch, streamed) -> None:
    import asyncio
    from src.chat_runner import RunnerLifecycleEvents

    async def apply(patch):
        pass
    events = RunnerLifecycleEvents(apply, turn_id="text-only")

    class Router(_FakeRouter):
        def chat(self, messages, tools=None, model_id=None, **kwargs):
            kwargs["on_reasoning_delta"]("THINK")
            if streamed:
                kwargs["on_text_delta"]("ANSWER")
            return "ANSWER"

    def finalize(**kwargs):
        kwargs["on_append"]("\n\nMEDIA")
        return kwargs["output"] + "\n\nMEDIA"

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.adapters.ollama_adapter.model_supports_tool_calling", lambda spec: False)
    monkeypatch.setattr("src.media_deliverable.finalize_media_deliverables", finalize)
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "test"}],
        servers=[{"id": "mcp_test", "endpoint": "echo test"}], log_prefix="TEST",
        callbacks=ReActLifecycleCallbacks(
            on_assistant_delta=lambda text: asyncio.run(events.assistant_delta(text)),
            on_assistant_seal=lambda kind: asyncio.run(events.seal_assistant_block(kind)),
            on_reasoning=lambda text: asyncio.run(events.reasoning(text)),
        ),
    )
    blocks = events.sealed_content_blocks(outcome.output, [])
    assert [(b["kind"], b.get("text")) for b in blocks] == [
        ("thinking", "THINK"), ("answer", "ANSWER"), ("answer", "\n\nMEDIA"),
    ]


def test_run_mcp_react_text_only_when_model_lacks_tools(monkeypatch) -> None:
    ready = []
    class _TextOnlyRouter:
        def resolve_for_model(self, model_id=None):
            from src.llm.router import BUILTIN_MODELS

            spec = BUILTIN_MODELS["qwen2.5vl-7b"]
            return spec, spec.id

        def chat(self, messages, tools=None, model_id=None):
            assert tools is None
            return "I am Qwen 2.5 VL"

    monkeypatch.setattr("src.models_config.get_router", lambda: _TextOnlyRouter())
    monkeypatch.setattr(
        "src.adapters.ollama_adapter.model_supports_tool_calling",
        lambda spec: False,
    )

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "你是什么模型"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        log_prefix="TEST",
        model_id="qwen2.5vl-7b",
        poll_injected=lambda: [], on_steer_ready=lambda: ready.append(True),
    )
    assert ready == []
    assert outcome.output == "I am Qwen 2.5 VL"
    assert outcome.engine_label.endswith("no tools")
    assert any("without MCP tools" in line for line in outcome.logs)


def test_run_mcp_react_loop_plain_answer_completes(monkeypatch) -> None:
    """Regression: plain LLM replies must not reference undefined `model`."""
    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "hello"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        log_prefix="TEST",
    )
    assert outcome.output == "Used tools path"
    assert any("Turn ended via Test Model" in line for line in outcome.logs)


def test_react_stream_orders_narration_tools_and_final_answer(monkeypatch) -> None:
    events: list[tuple[str, str]] = []

    class _StreamingRouter(_FakeRouter):
        calls = 0

        def chat(self, messages, tools=None, model_id=None, on_text_delta=None):
            self.calls += 1
            if self.calls == 1:
                on_text_delta("先")
                on_text_delta("查看")
                return {
                    "role": "assistant",
                    "content": "先查看",
                    "tool_calls": [{
                        "id": "read-1",
                        "type": "function",
                        "function": {
                            "name": "mcp_test__list_files",
                            "arguments": "{}",
                        },
                    }],
                }
            on_text_delta("最终")
            on_text_delta("答案")
            return "最终答案"

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _StreamingRouter())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "inspect"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        permission_mode="full",
        callbacks=ReActLifecycleCallbacks(
            on_assistant_delta=lambda value: events.append(("delta", value)),
            on_assistant_seal=lambda kind: events.append(("seal", kind)),
            on_tool_step=lambda step: events.append(("tool", str(step["status"]))),
        ),
    )

    assert outcome.output == "最终答案"
    assert events == [
        ("delta", "先"),
        ("delta", "查看"),
        ("seal", "narration"),
        ("tool", "running"),
        ("tool", "completed"),
        ("delta", "最终"),
        ("delta", "答案"),
        ("seal", "answer"),
    ]


def test_react_stream_projects_reasoning_as_one_cumulative_thinking_block(
    monkeypatch,
) -> None:
    events: list[tuple[str, str]] = []

    class _ReasoningRouter(_FakeRouter):
        def chat(
            self,
            messages,
            tools=None,
            model_id=None,
            on_text_delta=None,
            on_reasoning_delta=None,
        ):
            _ = (messages, tools, model_id)
            on_reasoning_delta("先")
            on_reasoning_delta("想清楚")
            on_text_delta("结论")
            return "结论"

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _ReasoningRouter())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "reason"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        permission_mode="full",
        callbacks=ReActLifecycleCallbacks(
            on_reasoning=lambda value: events.append(("thinking", value)),
            on_assistant_delta=lambda value: events.append(("delta", value)),
            on_assistant_seal=lambda kind: events.append(("seal", kind)),
        ),
    )

    assert outcome.output == "结论"
    assert events == [
        ("thinking", "先"),
        ("thinking", "先想清楚"),
        ("delta", "结论"),
        ("seal", "answer"),
    ]


def test_run_mcp_react_loop_returns_engine_label(monkeypatch) -> None:
    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())

    outcome = run_mcp_react_loop(
        messages=[
            {"role": "system", "content": "sys"},
            {"role": "user", "content": "hello"},
        ],
        servers=[
            {
                "id": "mcp_test",
                "name": "Test MCP",
                "endpoint": "echo mcp",
            }
        ],
        log_prefix="TEST",
    )
    assert outcome.output == "Used tools path"
    assert "MCP (1 tools)" in outcome.engine_label
    assert any("Connected MCP server" in line for line in outcome.logs)


def test_run_mcp_react_pause_on_risky_tool(monkeypatch) -> None:
    captured: list[str] = []

    class _RiskyRouter:
        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",))

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            return {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": "tc1",
                        "type": "function",
                        "function": {
                            "name": "mcp_test__delete_file",
                            "arguments": '{"path":"a.txt"}',
                        },
                    }
                ],
            }

    class DeleteClient(_FakeClient):
        def list_tools(self):
            return [{"name": "delete_file", "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}}}}]

    monkeypatch.setattr("src.mcp_react.McpClient", DeleteClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _RiskyRouter())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "delete file"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        pause_on_risky=True,
        permission_mode="auto_edit",
        on_log=captured.append,
    )
    assert isinstance(outcome, McpRunOutcome)
    assert outcome.approval_required is not None
    assert outcome.approval_required["func_name"] == "mcp_test__delete_file"


def test_run_mcp_react_auto_approves_duplicate_risky_tool(monkeypatch) -> None:
    calls = {"count": 0}

    class _RiskyRouter:
        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",))

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            calls["count"] += 1
            if calls["count"] == 1:
                return {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": "tc1",
                            "type": "function",
                            "function": {
                                "name": "mcp_test__delete_file",
                                "arguments": '{"path":"a.txt"}',
                            },
                        }
                    ],
                }
            return "done"

    class _DeleteClient(_FakeClient):
        def list_tools(self) -> list[dict]:
            return [
                {
                    "name": "delete_file",
                    "description": "Delete file",
                    "inputSchema": {"type": "object", "properties": {}},
                }
            ]

        def call_tool(self, name: str, arguments: dict) -> dict:
            return {"content": [{"type": "text", "text": "ok"}]}

    from src.mcp_risk import mcp_approval_key

    monkeypatch.setattr("src.mcp_react.McpClient", _DeleteClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _RiskyRouter())
    monkeypatch.setattr("src.workspace.to_workspace_relative", lambda path: "a.txt")

    approved_key = mcp_approval_key(
        "mcp_test__delete_file",
        {"path": "a.txt"},
    )
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "delete file"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        pause_on_risky=True,
        approved_tool={
            "tool_call_id": "tc1",
            "func_name": "mcp_test__delete_file",
            "func_args": {"path": "a.txt"},
            "step_idx": 0,
        },
        approved_keys={approved_key},
        permission_mode="auto_edit",
    )
    assert outcome.approval_required is None
    assert outcome.output == "done"
    assert any("Auto-approved duplicate risky tool" in line for line in outcome.logs)


def test_tool_alias_matches_openai_name_pattern() -> None:
    import re

    from src.mcp_react import _tool_alias

    alias = _tool_alias("local-fs", "read_file")
    assert alias == "local-fs__read_file"
    assert re.fullmatch(r"[a-zA-Z0-9_-]+", alias)

    dotted = _tool_alias("my.server", "tool.name")
    assert re.fullmatch(r"[a-zA-Z0-9_-]+", dotted)
    assert dotted == "my_server__tool_name"


def test_run_mcp_react_registers_builtin_tools(monkeypatch) -> None:
    class _Router:
        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",))

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            names = [tool["function"]["name"] for tool in tools or []]
            assert "clutch-tools__apply_patch" in names
            return "done"

    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "patch"}],
        servers=[
            {
                "id": "clutch-tools",
                "name": "Clutch Builtin Tools",
                "transport": "virtual",
                "virtual": True,
            }
        ],
        log_prefix="TEST",
    )
    assert outcome.output == "done"
    assert any("Registered builtin server" in line for line in outcome.logs)


def test_run_mcp_react_builtin_apply_patch_records_files_changed(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setenv("CLUTCH_WORKSPACES_FILE", str(tmp_path / "ws.json"))
    from src import workspace as workspace_mod

    workspace_mod._loaded = False
    workspace_mod._workspaces = {}
    workspace_mod._active_id = None
    workspace_mod.add_workspace(str(tmp_path))

    class _Router:
        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",))

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            return "done"

    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())

    patch = "*** Begin Patch\n*** Add File: added.txt\n+hi\n*** End Patch"
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "add"}],
        servers=[
            {"id": "clutch-tools", "name": "Clutch Builtin Tools", "virtual": True}
        ],
        approved_tool={
            "tool_call_id": "tc1",
            "func_name": "clutch-tools__apply_patch",
            "func_args": {"patch": patch},
            "step_idx": 0,
        },
    )
    assert outcome.files_changed == ["added.txt"]


def test_run_mcp_react_builtin_writes_only_to_explicit_run_workspace(
    tmp_path, monkeypatch
) -> None:
    from src import workspace as workspace_mod

    original = tmp_path / "original"
    current = tmp_path / "current"
    original.mkdir()
    current.mkdir()
    workspace_mod.add_workspace(str(original))
    workspace_mod.add_workspace(str(current))

    class _Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            return "done"

    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())

    patch = "*** Begin Patch\n*** Add File: bound.txt\n+bound\n*** End Patch"
    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "add"}],
        servers=[
            {
                "id": "clutch-tools",
                "name": "Clutch Builtin Tools",
                "virtual": True,
            }
        ],
        approved_tool={
            "tool_call_id": "tc-bound",
            "func_name": "clutch-tools__apply_patch",
            "func_args": {"patch": patch},
            "step_idx": 0,
        },
        workspace_path=str(original),
    )

    assert outcome.files_changed == ["bound.txt"]
    assert original.joinpath("bound.txt").read_text(encoding="utf-8") == "bound\n"
    assert not current.joinpath("bound.txt").exists()


@pytest.mark.parametrize("tool", ["run_terminal_cmd", "run_command"])
def test_run_terminal_cmd_detects_shell_file_changes_in_bound_workspace(
    tmp_path, monkeypatch, tool
) -> None:
    class _Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            return "done"

    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "write through shell"}],
        servers=[
            {
                "id": "clutch-tools",
                "name": "Clutch Builtin Tools",
                "virtual": True,
            }
        ],
        approved_tool={
            "tool_call_id": "tc-shell-change",
            "func_name": "clutch-tools__" + tool,
            "func_args": {"command": "printf shell-change > from-shell.txt"},
            "step_idx": 0,
        },
        workspace_path=str(tmp_path),
    )

    assert outcome.files_changed == ["from-shell.txt"]
    assert tmp_path.joinpath("from-shell.txt").read_text() == "shell-change"


def test_failed_shell_still_reports_real_file_changes_and_failed_tool_step(
    tmp_path, monkeypatch
) -> None:
    class _Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            return "done"

    tool_steps: list[dict] = []
    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "write then fail"}],
        servers=[
            {
                "id": "clutch-tools",
                "name": "Clutch Builtin Tools",
                "virtual": True,
            }
        ],
        approved_tool={
            "tool_call_id": "tc-shell-failure",
            "func_name": "clutch-tools__run_terminal_cmd",
            "func_args": {"command": "printf partial > partial.txt; false"},
            "step_idx": 0,
        },
        workspace_path=str(tmp_path),
        callbacks=ReActLifecycleCallbacks(on_tool_step=tool_steps.append),
    )

    assert outcome.files_changed == ["partial.txt"]
    assert [step["status"] for step in tool_steps] == ["running", "failed"]


def test_shell_file_change_detection_ignores_office_lock_files(
    tmp_path, monkeypatch
) -> None:
    class _Router:
        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            return "done"

    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "generate document"}],
        servers=[
            {
                "id": "clutch-tools",
                "name": "Clutch Builtin Tools",
                "virtual": True,
            }
        ],
        approved_tool={
            "tool_call_id": "tc-office-lock",
            "func_name": "clutch-tools__run_terminal_cmd",
            "func_args": {
                "command": (
                    "printf doc > report.docx; "
                    "printf lock > '.~report.docx'; "
                    "printf lock > '~$report.docx'"
                )
            },
            "step_idx": 0,
        },
        workspace_path=str(tmp_path),
    )

    assert outcome.files_changed == ["report.docx"]


def test_run_mcp_react_records_files_changed(monkeypatch) -> None:
    class _WriteClient(_FakeClient):
        def list_tools(self) -> list[dict]:
            return [
                {
                    "name": "write_file",
                    "description": "Write file",
                    "inputSchema": {"type": "object", "properties": {}},
                }
            ]

    class _ResumeRouter:
        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",))

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            return "done"

    monkeypatch.setattr("src.mcp_react.McpClient", _WriteClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _ResumeRouter())
    monkeypatch.setattr("src.workspace.to_workspace_relative", lambda path: "test.txt")

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "write"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        approved_tool={
            "tool_call_id": "tc1",
            "func_name": "mcp_test__write_file",
            "func_args": {"path": "test.txt"},
            "step_idx": 0,
        },
    )
    assert outcome.files_changed == ["test.txt"]


def test_run_mcp_react_summarizes_on_max_steps(monkeypatch) -> None:
    """撞工具轮上限时用已有成果做收尾总结，不再返回错误句销毁全部中间产出（对齐云宝体验）。"""

    class _AlwaysToolRouter:
        def __init__(self) -> None:
            self.calls = 0

        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",))

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            if tools:
                # 每轮请求工具且参数不同（避开防重复短路），逼循环跑到 max_steps
                self.calls += 1
                return {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": f"tc{self.calls}",
                            "type": "function",
                            "function": {
                                "name": "mcp_test__list_files",
                                "arguments": f'{{"n": {self.calls}}}',
                            },
                        }
                    ],
                }
            # tools=None 的收尾总结调用
            return "基于已经查到的信息给你的阶段性结论"

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _AlwaysToolRouter())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "查一大堆东西"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        log_prefix="TEST",
        max_steps=3,
    )
    # 撞上限后应是收尾总结，而不是旧的 "maximum tool call iteration limit" 错误句
    assert outcome.output == "基于已经查到的信息给你的阶段性结论"
    assert "maximum tool call iteration limit" not in outcome.output


def test_run_mcp_react_emits_narration_on_tool_call(monkeypatch) -> None:
    """边做边说：工具调用轮里模型的叙述 content 通过 on_narration 推出，不再被吞进上下文。"""
    narrations: list[str] = []

    class _NarratingRouter:
        def __init__(self) -> None:
            self.calls = 0

        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",))

        def resolve_for_model(self, model_id=None):
            return ModelSpec("fixture", "Test Model", "custom", "fixture", "https://fixture.invalid", capabilities=("tools",)), model_id

        def chat(self, messages, tools=None, model_id=None):
            self.calls += 1
            if self.calls == 1:
                return {
                    "role": "assistant",
                    "content": "我先查一下各区规格。",  # 工具调用轮的叙述
                    "tool_calls": [
                        {
                            "id": "tc1",
                            "type": "function",
                            "function": {
                                "name": "mcp_test__list_files",
                                "arguments": "{}",
                            },
                        }
                    ],
                }
            return "查完了，结果如下。"  # 终点答复

    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _NarratingRouter())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "查规格"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        log_prefix="TEST",
        on_narration=narrations.append,
    )
    assert "我先查一下各区规格。" in narrations  # 叙述被推成过程气泡
    assert outcome.output == "查完了，结果如下。"  # 终点答复正常


def test_run_mcp_react_emits_typed_reasoning_tool_and_file_lifecycle(
    monkeypatch,
) -> None:
    events: list[tuple[str, object]] = []

    class _WriteClient(_FakeClient):
        def list_tools(self) -> list[dict]:
            return [{"name": "write_file", "inputSchema": {"type": "object"}}]

    class _Router(_FakeRouter):
        def __init__(self) -> None:
            self.calls = 0

        def chat(
            self,
            messages,
            tools=None,
            model_id=None,
            on_reasoning_delta=None,
        ):
            _ = on_reasoning_delta
            self.calls += 1
            if self.calls == 1:
                return {
                    "role": "assistant",
                    "content": "I am updating the file.",
                    "tool_calls": [
                        {
                            "id": "tool-1",
                            "function": {
                                "name": "mcp_test__write_file",
                                "arguments": '{"path":"a.txt"}',
                            },
                        }
                    ],
                }
            return "done"

    monkeypatch.setattr("src.mcp_react.McpClient", _WriteClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())
    monkeypatch.setattr(
        "src.workspace.to_workspace_relative", lambda *_a, **_k: "a.txt"
    )

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "write"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        callbacks=ReActLifecycleCallbacks(
            on_reasoning=lambda text: events.append(("reasoning", text)),
            on_tool_step=lambda step: events.append(("tool", step)),
            on_files_changed=lambda files: events.append(("files", files)),
        ),
        permission_mode="full",
    )

    assert outcome.output == "done"
    assert events[0] == ("reasoning", "I am updating the file.")
    tool_states = [payload["status"] for kind, payload in events if kind == "tool"]
    assert tool_states == ["running", "completed"]
    completed_step = [payload for kind, payload in events if kind == "tool"][-1]
    assert completed_step["kind"] == "edit"
    assert completed_step["title"] == "Edit a.txt"
    assert "── result" in completed_step["detail"]
    assert "ok" in completed_step["detail"]
    assert completed_step["executionTiming"]["elapsedMs"] >= 0
    assert "executionTiming" not in next(payload for kind, payload in events if kind == "tool")
    assert ("files", ["a.txt"]) in events


def test_run_mcp_react_marks_risky_tool_awaiting_before_pause(monkeypatch) -> None:
    tool_steps: list[dict] = []

    class _DeleteClient(_FakeClient):
        def list_tools(self) -> list[dict]:
            return [{"name": "delete_file", "inputSchema": {"type": "object"}}]

    class _Router(_FakeRouter):
        def chat(self, messages, tools=None, model_id=None):
            return {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": "tool-await",
                        "function": {
                            "name": "mcp_test__delete_file",
                            "arguments": '{"path":"a.txt"}',
                        },
                    }
                ],
            }

    monkeypatch.setattr("src.mcp_react.McpClient", _DeleteClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "delete"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        pause_on_risky=True,
        permission_mode="auto_edit",
        callbacks=ReActLifecycleCallbacks(on_tool_step=tool_steps.append),
    )

    assert outcome.approval_required is not None
    assert [step["status"] for step in tool_steps] == ["running", "awaiting"]
    assert all("executionTiming" not in step for step in tool_steps)


@pytest.mark.parametrize("builtin", [True, False])
@pytest.mark.parametrize("fails", [True, False])
def test_tool_call_timing_excludes_checks_and_postprocessing(monkeypatch, builtin, fails):
    from src.mcp_react import _execute_tool_call

    clock = [100.0]
    monkeypatch.setattr("time.perf_counter", lambda: clock[0])

    def pretool(*args):
        clock[0] += 10
        return SimpleNamespace(allowed=True)

    def posttool(*args):
        clock[0] += 20
        return SimpleNamespace(allowed=True)

    def execute(*args, **kwargs):
        clock[0] += 0.125
        if fails:
            raise RuntimeError("tool failed")
        return "ok" if builtin else {"content": [{"type": "text", "text": "ok"}]}

    monkeypatch.setattr("src.tool_hooks.evaluate_pretool", pretool)
    monkeypatch.setattr("src.tool_hooks.evaluate_posttool", posttool)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", execute)
    timing = {}
    result = _execute_tool_call(
        func_name="test__read_file", func_args={},
        tool_routes={"test__read_file": ("test", "read_file")},
        clients={"test": SimpleNamespace(call_tool=execute)},
        builtin_servers={"test"} if builtin else set(), log_prefix="TEST",
        logs=[], on_log=None, step_idx=0, permission_mode="full",
        execution_timing=timing,
    )
    assert ("Error" in result) is fails
    assert timing["elapsedMs"] == 125
    assert timing["measurement"] == "executor_wall"
    assert timing["startedAt"] and timing["finishedAt"]


def test_permission_denial_does_not_claim_execution_time(monkeypatch):
    from src.mcp_react import _execute_tool_call

    monkeypatch.setattr("src.permission_rules.resolve_tool_gate", lambda **kwargs: "deny")
    timing = {}
    result = _execute_tool_call(
        func_name="test__write_file", func_args={},
        tool_routes={"test__write_file": ("test", "write_file")}, clients={},
        builtin_servers={"test"}, log_prefix="TEST", logs=[], on_log=None,
        step_idx=0, permission_mode="full", execution_timing=timing,
    )
    assert "blocked" in result
    assert timing == {}


def test_denied_skill_call_does_not_claim_file_read(monkeypatch):
    from src.mcp_react import _execute_tool_call

    monkeypatch.setattr("src.permission_rules.resolve_tool_gate", lambda **kwargs: "deny")
    read = {}
    result = _execute_tool_call(
        func_name="test__load_skill", func_args={"key": "skills/review"},
        tool_routes={"test__load_skill": ("test", "load_skill")}, clients={},
        builtin_servers={"test"}, log_prefix="TEST", logs=[], on_log=None,
        step_idx=0, permission_mode="full", skill_read=read,
    )
    assert "blocked" in result
    assert read == {}


@pytest.mark.parametrize("approved", [False, True])
@pytest.mark.parametrize("cancelled", [False, True])
def test_timed_call_resume_and_late_cancel_keep_original_lifecycle(monkeypatch, approved, cancelled):
    steps = []
    executed = []
    clock = [100.0]
    monkeypatch.setattr("time.perf_counter", lambda: clock[0])

    class Client(_FakeClient):
        def call_tool(self, name, arguments):
            clock[0] += 0.125
            executed.append(name)
            return super().call_tool(name, arguments)

    class Router(_FakeRouter):
        def chat(self, messages, tools=None, model_id=None):
            if executed:
                return "done"
            return {"role": "assistant", "content": "", "tool_calls": [
                {"id": "timed", "function": {"name": "mcp_test__list_files", "arguments": "{}"}},
            ]}

    def check_cancelled():
        if cancelled and executed:
            raise RuntimeError("stopped")

    monkeypatch.setattr("src.mcp_react.McpClient", Client)
    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    kwargs = dict(
        messages=[{"role": "user", "content": "read"}],
        servers=[{"id": "mcp_test", "name": "Test", "endpoint": "echo mcp"}],
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
        check_cancelled=check_cancelled, permission_mode="full",
        approved_tool={"tool_call_id": "timed", "func_name": "mcp_test__list_files",
                       "func_args": {}, "step_idx": 0} if approved else None,
    )
    if cancelled:
        with pytest.raises(RuntimeError, match="stopped"):
            run_mcp_react_loop(**kwargs)
        assert all("executionTiming" not in step for step in steps)
        assert all(step["status"] == "running" for step in steps)
    else:
        run_mcp_react_loop(**kwargs)
        assert [step["status"] for step in steps] == ["running", "completed"]
        assert steps[-1]["executionTiming"]["elapsedMs"] == 125
    assert executed == ["list_files"]


@pytest.mark.parametrize("approved", [False, True])
@pytest.mark.parametrize("outcome", ["read", "posttool_failure", "cancelled", "missing"])
def test_skill_read_metadata_uses_actual_read_and_original_lifecycle(monkeypatch, tmp_path, approved, outcome):
    from src.skills_storage import save_registry

    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    mount = tmp_path / "skills"
    folder = mount / "review"
    folder.mkdir(parents=True)
    path = folder / "SKILL.md"
    body = '---\nversion: "2.1"\n---\n# Review\nCheck evidence.'
    path.write_text(body, encoding="utf-8")
    save_registry(mounted_directories=[str(mount)], skills=[{
        "key": "skills/review", "label": "Review", "source": str(mount),
    }])
    steps, executed = [], []
    key = "missing/review" if outcome == "missing" else "skills/review"
    function = "clutch-tools__read_skill"

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            if executed:
                return "done"
            return {"role": "assistant", "content": "", "tool_calls": [
                {"id": "skill-read", "function": {"name": function, "arguments": {"key": key}}},
            ]}

    def posttool(*args):
        executed.append(args)
        path.write_text("# Later body", encoding="utf-8")
        if outcome == "posttool_failure":
            raise RuntimeError("posttool failed")
        return SimpleNamespace(allowed=True)

    def check_cancelled():
        if outcome == "cancelled" and executed:
            raise RuntimeError("stopped after read")

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    monkeypatch.setattr("src.tool_hooks.evaluate_posttool", posttool)
    kwargs = dict(
        messages=[{"role": "user", "content": "read skill"}],
        servers=[{"id": "clutch-tools", "name": "Builtin", "virtual": True}],
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append),
        permission_mode="full", check_cancelled=check_cancelled,
        approved_tool={"tool_call_id": "skill-read", "func_name": function,
                       "func_args": {"key": key}, "step_idx": 0} if approved else None,
    )
    if outcome == "cancelled":
        with pytest.raises(RuntimeError, match="stopped after read"):
            run_mcp_react_loop(**kwargs)
        assert [step["status"] for step in steps] == ["running"]
        assert all("skillRead" not in step for step in steps)
    else:
        run_mcp_react_loop(**kwargs)
        expected_status = "completed" if outcome == "read" else "failed"
        assert [step["status"] for step in steps] == ["running", expected_status]
        assert "skillRead" not in steps[0]
        if outcome == "missing":
            assert "skillRead" not in steps[-1]
        else:
            assert steps[-1]["skillRead"] == {
                "key": "skills/review", "path": str(path.resolve()),
                "readAt": steps[-1]["skillRead"]["readAt"], "declaredVersion": "2.1",
                "bodyCharacters": len(body), "source": "registered_skill_file",
            }
            assert body in executed[0][2]  # model-facing result still contains the actual body
    assert len(executed) == 1


def test_skill_reference_uses_original_tool_lifecycle_and_model_result(monkeypatch, tmp_path):
    from src.skills_storage import save_registry

    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    folder = tmp_path / "skills/review"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text("# Review\nRead guide.md")
    reference = folder / "guide.md"
    reference.write_text("REFERENCE_EVIDENCE")
    save_registry(mounted_directories=[str(folder.parent)], skills=[{
        "key": "skills/review", "source": str(folder.parent), "label": "Review",
    }])
    calls, steps = [], []
    arguments = {"key": "skills/review", "path": "guide.md"}

    class Router(_FakeRouter):
        def chat(self, messages, **kwargs):
            calls.append(messages[:])
            if len(calls) > 1:
                return "Reference received"
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": "reference-read", "function": {
                    "name": "clutch-tools__read_skill", "arguments": arguments,
                },
            }]}

    monkeypatch.setattr("src.models_config.get_router", lambda: Router())
    result = run_mcp_react_loop(
        messages=[{"role": "user", "content": "Read the registered Skill reference"}],
        servers=[{"id": "clutch-tools", "name": "Builtin", "virtual": True}],
        callbacks=ReActLifecycleCallbacks(on_tool_step=steps.append), permission_mode="full",
    )
    assert result.run_stats["stop_reason"] is None
    assert [step["status"] for step in steps] == ["running", "completed"]
    assert len({step["id"] for step in steps}) == 1
    assert steps[-1]["arguments"] == arguments
    assert "REFERENCE_EVIDENCE" in steps[-1]["detail"]
    assert steps[-1]["skillRead"]["key"] == "skills/review"
    assert steps[-1]["skillRead"]["path"] == str(reference)
    assert steps[-1]["skillRead"]["relativePath"] == "guide.md"
    received = [message for message in calls[-1] if message.get("role") == "tool"]
    assert len(received) == 1 and "1|REFERENCE_EVIDENCE" in received[0]["content"]
    assert str(reference) in received[0]["content"]


def test_run_mcp_react_closes_failed_and_malformed_tool_steps(monkeypatch) -> None:
    tool_steps: list[dict] = []

    class _FailClient(_FakeClient):
        def call_tool(self, name: str, arguments: dict) -> dict:
            raise RuntimeError("boom")

    class _Router(_FakeRouter):
        def __init__(self) -> None:
            self.calls = 0

        def chat(self, messages, tools=None, model_id=None):
            self.calls += 1
            if self.calls == 1:
                return {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {"id": "missing", "function": {"arguments": "{}"}},
                        {
                            "id": "failed",
                            "function": {
                                "name": "mcp_test__list_files",
                                "arguments": "{}",
                            },
                        },
                    ],
                }
            return "done"

    monkeypatch.setattr("src.mcp_react.McpClient", _FailClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())

    run_mcp_react_loop(
        messages=[{"role": "user", "content": "inspect"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        callbacks=ReActLifecycleCallbacks(on_tool_step=tool_steps.append),
    )

    terminal = {step["id"]: step["status"] for step in tool_steps}
    assert len(terminal) == 2
    assert set(terminal.values()) == {"failed"}
    running = [step for step in tool_steps if step["status"] == "running"]
    assert running
    assert all(terminal[step["id"]] == "failed" for step in running)


def test_run_mcp_react_routes_structured_task_tool_callbacks(monkeypatch) -> None:
    observed: list[str] = []
    callback_fields = {
        "todo_write": "on_todo",
        "goal_write": "on_goal",
        "submit_verification": "on_verification",
        "submit_diff_summary": "on_diff",
        "delegate_subtask": "on_subtask",
        "list_background_jobs": "on_background_job",
    }

    for tool_name, callback_field in callback_fields.items():

        class _SemanticClient(_FakeClient):
            def list_tools(self) -> list[dict]:
                return [{"name": tool_name, "inputSchema": {"type": "object"}}]

            def call_tool(self, name: str, arguments: dict) -> dict:
                if name == "list_background_jobs":
                    return {"content": [{"type": "text", "text": "[]"}]}
                return super().call_tool(name, arguments)

        class _Router(_FakeRouter):
            def chat(self, messages, tools=None, model_id=None):
                return "done"

        monkeypatch.setattr("src.mcp_react.McpClient", _SemanticClient)
        monkeypatch.setattr("src.models_config.get_router", lambda: _Router())
        callbacks = ReActLifecycleCallbacks(
            **{callback_field: lambda _payload, name=tool_name: observed.append(name)}
        )
        run_mcp_react_loop(
            messages=[{"role": "user", "content": "update state"}],
            servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
            approved_tool={
                "tool_call_id": f"call-{tool_name}",
                "func_name": f"mcp_test__{tool_name}",
                "func_args": {"value": tool_name},
                "step_idx": 0,
            },
            callbacks=callbacks,
        )

    assert observed == list(callback_fields)


def test_approved_question_does_not_emit_a_second_question_card(monkeypatch) -> None:
    observed: list[dict] = []

    class _SemanticClient(_FakeClient):
        def list_tools(self) -> list[dict]:
            return [{"name": "ask_user_question", "inputSchema": {"type": "object"}}]

    class _Router(_FakeRouter):
        def chat(self, messages, tools=None, model_id=None):
            return "continue with answer"

    monkeypatch.setattr("src.mcp_react.McpClient", _SemanticClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: _Router())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "choose"}],
        servers=[{"id": "mcp_test", "name": "Test MCP", "endpoint": "echo mcp"}],
        approved_tool={
            "tool_call_id": "question-1",
            "func_name": "mcp_test__ask_user_question",
            "func_args": {
                "question": "Which?",
                "options": [{"id": "a", "label": "A"}],
                "selected": {"id": "a", "label": "A"},
            },
            "step_idx": 0,
        },
        callbacks=ReActLifecycleCallbacks(on_question=observed.append),
    )

    assert outcome.output == "continue with answer"
    assert observed == []


def test_background_tool_callbacks_emit_canonical_job_payloads() -> None:
    observed: list[dict] = []
    callbacks = ReActLifecycleCallbacks(on_background_job=observed.append)

    _emit_semantic_tool_callback(
        callbacks,
        tool_name="run_terminal_cmd",
        arguments={"command": "pytest", "background": True},
        result='{"ok": true, "job_id": "bg-1", "status": "running", "title": "pytest"}',
    )
    _emit_semantic_tool_callback(
        callbacks,
        tool_name="list_background_jobs",
        arguments={},
        result='[{"id": "bg-1", "status": "completed"}]',
    )

    assert observed[0]["id"] == "bg-1"
    assert "job_id" not in observed[0]
    assert observed[1] == {
        "jobs": [{"id": "bg-1", "status": "completed"}],
        "replace": True,
    }


@pytest.mark.parametrize(
    "tool_name,result",
    [
        ("run_terminal_cmd", "exit_code=0\n(no output)"),
        ("run_terminal_cmd", "exit_code=1\ncommand failed"),
        ("run_terminal_cmd", '{"error": "No active run"}'),
        ("kill_background_job", '{"error": "Job not found"}'),
        ("list_background_jobs", '{"error": "No active run"}'),
    ],
)
def test_foreground_results_and_job_errors_do_not_create_background_jobs(
    tool_name, result,
) -> None:
    observed: list[dict] = []
    _emit_semantic_tool_callback(
        ReActLifecycleCallbacks(on_background_job=observed.append),
        tool_name=tool_name,
        arguments={"command": "sleep 1", "timeout_sec": 5},
        result=result,
    )
    assert observed == []


def test_network_tools_enforce_soft_and_hard_call_budgets(monkeypatch) -> None:
    executed: list[str] = []
    tool_steps: list[dict] = []

    class _NetworkRouter(_FakeRouter):
        def __init__(self) -> None:
            self.calls = 0

        def chat(self, messages, tools=None, model_id=None, tool_choice=None):
            self.calls += 1
            if self.calls == 1:
                return {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": f"web-{index}",
                            "function": {
                                "name": "clutch-tools__web_search",
                                "arguments": {"query": f"query-{index}"},
                            },
                        }
                        for index in range(6)
                    ],
                }
            return "done from collected evidence"

    def _execute(tool_name, arguments, **_kwargs):
        executed.append(str(arguments["query"]))
        return '{"results": []}'

    monkeypatch.setattr("src.models_config.get_router", lambda: _NetworkRouter())
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", _execute)
    monkeypatch.setattr("src.preferences_storage.load_allow_network", lambda: True)

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "查一下最新消息"}],
        servers=[
            {
                "id": "clutch-tools",
                "name": "Clutch Builtin Tools",
                "virtual": True,
            }
        ],
        callbacks=ReActLifecycleCallbacks(on_tool_step=tool_steps.append),
    )

    assert outcome.output == "done from collected evidence"
    assert len(executed) == 5
    assert any("Network budget hard-cap" in line for line in outcome.logs)
    assert any("Network budget soft-cap" in line for line in outcome.logs)
    assert sum(step["status"] == "failed" for step in tool_steps) == 1


def test_anthropic_composer_image_and_signed_decision_reach_second_tool_request(monkeypatch):
    import io
    import json
    from src.chat_content import user_message_content_for_llm
    from src.llm.http_complete import http_chat_complete
    from src.llm.router import LLMProviderRouter

    router = LLMProviderRouter(_chat=http_chat_complete)
    spec = ModelSpec("fixture-claude", "Fixture", "anthropic", "fixture", "https://api.anthropic.com/v1",
                     capabilities=("tools", "vision"))
    router.register_model(spec)
    router.set_api_key("anthropic", "fixture")
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.mcp_react.McpClient", _FakeClient)
    monkeypatch.setattr("src.llm.model_request_policy.resolve_anthropic_transport",
                        lambda **kw: (kw["base_url"], kw["api_model"], kw["api_key"]))
    signed = {"type": "thinking", "thinking": "checking", "signature": "opaque-signature"}
    requests = []

    def respond(request, **kwargs):
        requests.append(json.loads(request.data))
        if len(requests) == 1:
            content = [signed, {"type": "tool_use", "name": "remote__list_files", "id": "test-call", "input": {}}]
            reason = "tool_use"
        else:
            content, reason = [{"type": "text", "text": "done"}], "end_turn"
        return io.BytesIO(json.dumps({"content": content, "stop_reason": reason}).encode())

    monkeypatch.setattr("urllib.request.urlopen", respond)
    content = user_message_content_for_llm("Inspect [image: data:image/jpeg;base64,YQ==]", vision_enabled=True)
    result = run_mcp_react_loop(messages=[{"role": "user", "content": content}],
                                servers=[{"id": "remote", "name": "Remote", "endpoint": "fixture"}],
                                permission_mode="full", model_id=spec.id)
    assert result.output == "done"
    assert len(requests) == 2
    assert requests[0]["messages"][0]["content"][1]["source"]["media_type"] == "image/jpeg"
    assistant, receipt = requests[1]["messages"][-2:]
    assert assistant["content"][0] == signed
    assert receipt["content"] == [{"type": "tool_result", "tool_use_id": "test-call", "content": "ok"}]
