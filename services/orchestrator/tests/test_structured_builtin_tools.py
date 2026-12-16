from __future__ import annotations
from src.llm.router import ModelSpec

import json
from types import SimpleNamespace
from typing import Any

from src.builtin_tools import (
    execute_builtin_tool,
    is_ask_user_question_tool,
    list_builtin_tools,
    normalize_goal_args,
    normalize_diff_summary,
    normalize_plan_args,
    normalize_question_args,
    normalize_verification_report,
    parse_question_selection,
    normalize_todo_items,
)
from src.mcp_react import (
    ReActLifecycleCallbacks,
    _emit_semantic_tool_callback,
    run_mcp_react_loop,
)


def test_structured_builtin_tools_are_registered_and_normalized() -> None:
    tools = {tool["name"]: tool for tool in list_builtin_tools()}
    assert {"todo_write", "goal_write", "propose_plan", "ask_user_question"} <= set(tools)
    assert tools["todo_write"]["inputSchema"]["required"] == ["todos"]
    assert tools["propose_plan"]["inputSchema"]["required"] == ["title", "steps"]

    todos = normalize_todo_items(
        {
            "todos": [
                {"id": "inspect", "content": "审计现状", "status": "done"},
                {"id": "build", "content": "接入组件", "status": "active"},
            ]
        }
    )
    assert todos == [
        {"id": "inspect", "content": "审计现状", "status": "completed"},
        {"id": "build", "content": "接入组件", "status": "in_progress"},
    ]
    assert normalize_goal_args({"title": "同步运行态", "progress": 140}) == {
        "title": "同步运行态",
        "progress": 100,
        "done": True,
    }
    assert normalize_plan_args(
        {"title": "迁移", "steps": ["1. RED", "2) GREEN"], "summary": "共享链路"}
    ) == {
        "title": "迁移",
        "steps": ["RED", "GREEN"],
        "summary": "共享链路",
    }

    assert "Updated 2 todo" in execute_builtin_tool("todo_write", {"todos": todos})
    assert "Updated goal" in execute_builtin_tool(
        "goal_write", {"title": "同步运行态", "progress": 50}
    )


def test_plan_object_steps_preserve_content_in_review_and_execution() -> None:
    arguments = {
        "title": "修订计划",
        "steps": [
            {"content": "1. 重写 workflow.md\n保留 Step 0 与引用", "label": "改进澄清"},
            "2) 验证落地",
        ],
    }
    assert normalize_plan_args(arguments)["steps"] == [
        "重写 workflow.md\n保留 Step 0 与引用",
        "验证落地",
    ]
    result = execute_builtin_tool("propose_plan", arguments)
    assert "1. 重写 workflow.md\n保留 Step 0 与引用\n2. 验证落地" in result
    assert "'content':" not in result
    assert "'label':" not in result
    assert arguments["steps"][0]["label"] == "改进澄清"


def test_question_tool_uses_upstream_pause_and_resume_contract() -> None:
    args = {
        "question": "采用哪套消息结构？",
        "options": [
            {"id": "upstream", "label": "上游结构"},
            "保留旧结构",
        ],
        "allow_custom": True,
    }

    assert is_ask_user_question_tool("clutch-tools__ask_user_question") is True
    assert normalize_question_args(args) == {
        "question": "采用哪套消息结构？",
        "options": [
            {"id": "upstream", "label": "上游结构"},
            {"id": "opt_2", "label": "保留旧结构"},
        ],
        "allow_custom": True,
        "questions": [
            {
                "id": "q_1",
                "question": "采用哪套消息结构？",
                "options": [
                    {"id": "upstream", "label": "上游结构"},
                    {"id": "opt_2", "label": "保留旧结构"},
                ],
                "multi_select": False,
                "allow_other": True,
            }
        ],
    }
    assert parse_question_selection(
        '{"id":"upstream","label":"上游结构"}', args
    ) == {"id": "upstream", "label": "上游结构"}
    assert "User selected: 上游结构" in execute_builtin_tool(
        "ask_user_question",
        {**args, "selected": {"id": "upstream", "label": "上游结构"}},
    )


def test_question_tool_accepts_upstream_multi_question_answers() -> None:
    args = {
        "questions": [
            {
                "id": "storage",
                "header": "存储",
                "question": "选择数据库？",
                "options": [
                    {
                        "id": "pg",
                        "label": "Postgres",
                        "description": "适合多人协作",
                    },
                    {"id": "sqlite", "label": "SQLite"},
                ],
                "multi_select": False,
                "allow_other": True,
            },
            {
                "id": "features",
                "question": "需要哪些能力？",
                "options": [
                    {"id": "backup", "label": "备份"},
                    {"id": "audit", "label": "审计"},
                ],
                "multi_select": True,
            },
        ]
    }
    normalized = normalize_question_args(args)
    assert normalized["questions"][0] == {
        "id": "storage",
        "header": "存储",
        "question": "选择数据库？",
        "options": [
            {
                "id": "pg",
                "label": "Postgres",
                "description": "适合多人协作",
            },
            {"id": "sqlite", "label": "SQLite"},
        ],
        "multi_select": False,
        "allow_other": True,
    }
    response = {
        "answers": {
            "storage": {"kind": "single", "optionId": "pg"},
            "features": {"kind": "multi", "optionIds": ["backup", "audit"]},
        },
        "method": "click",
    }
    assert parse_question_selection(json.dumps(response), args) == response
    result = execute_builtin_tool(
        "ask_user_question",
        {**args, "selected": response},
    )
    assert "选择数据库？: Postgres" in result
    assert "需要哪些能力？: 备份、审计" in result


def test_semantic_callbacks_emit_canonical_todo_and_goal_payloads() -> None:
    captured: dict[str, dict[str, Any]] = {}
    callbacks = ReActLifecycleCallbacks(
        on_todo=lambda payload: captured.__setitem__("todo", payload),
        on_goal=lambda payload: captured.__setitem__("goal", payload),
    )

    _emit_semantic_tool_callback(
        callbacks,
        tool_name="todo_write",
        arguments={
            "merge": True,
            "todos": [{"id": "one", "text": "第一步", "status": "doing"}],
        },
        result="Updated 1 todo(s)",
    )
    _emit_semantic_tool_callback(
        callbacks,
        tool_name="goal_write",
        arguments={"goal": "完成迁移", "progress": "40"},
        result="Updated goal",
    )

    assert captured["todo"] == {
        "todos": [{"id": "one", "content": "第一步", "status": "in_progress"}],
        "merge": True,
    }
    assert captured["goal"] == {
        "title": "完成迁移",
        "progress": 40,
        "done": False,
    }


def test_verification_and_diff_tools_are_real_registered_builtins() -> None:
    names = {tool["name"] for tool in list_builtin_tools()}
    assert {"submit_verification", "submit_diff_summary", "read_skill"} <= names

    report = normalize_verification_report(
        {
            "title": "Runtime gate",
            "conclusion": "passed",
            "steps": [{"name": "pytest", "status": "passed"}],
        },
        existing_todos=[
            {"id": "package", "content": "Package app", "status": "pending"}
        ],
    )
    assert report["conclusion"] == "failed"
    assert report["steps"][0]["id"] == "todos_incomplete"

    diff = normalize_diff_summary(
        {
            "title": "Changes",
            "files": [{"path": "src/app.py", "status": "modified"}],
        },
        enrich=False,
    )
    assert diff["files"] == [
        {
            "path": "src/app.py",
            "status": "M",
            "summary": "",
            "patch": "",
            "diffs": [],
        }
    ]

    assert "Verification report recorded" in execute_builtin_tool(
        "submit_verification",
        {
            "title": "Focused tests",
            "conclusion": "passed",
            "steps": [{"name": "pytest", "status": "passed"}],
        },
    )
    assert "Diff summary published" in execute_builtin_tool(
        "submit_diff_summary",
        {"files": [{"path": "src/app.py", "status": "M"}]},
    )


def test_verification_claim_keeps_its_origin_and_cannot_claim_execution():
    arguments = {
        "title": "Claimed tests", "source": "runner", "conclusion": "passed",
        "steps": [{"name": "pytest", "status": "passed"}],
    }
    report = normalize_verification_report(arguments)
    assert report["source"] == "model_report"
    assert report["conclusion"] == "passed"  # keep the submitted conclusion as a claim
    result = execute_builtin_tool("submit_verification", arguments)
    assert "Verification report recorded" in result
    assert "not an execution result" in result
    assert "Verification PASSED" not in result
    captured = []
    _emit_semantic_tool_callback(
        ReActLifecycleCallbacks(on_verification=captured.append),
        tool_name="submit_verification", arguments=arguments, result=result,
    )
    assert captured[0]["source"] == "model_report"


def test_verification_and_diff_callbacks_use_canonical_payloads() -> None:
    captured: dict[str, dict[str, Any]] = {}
    callbacks = ReActLifecycleCallbacks(
        on_verification=lambda payload: captured.__setitem__("verification", payload),
        on_diff=lambda payload: captured.__setitem__("diff", payload),
    )

    verification_args = {
        "title": "Checks",
        "conclusion": "passed",
        "steps": [{"name": "pytest", "status": "passed"}],
        "next_actions": ["Package later"],
    }
    diff_args = {
        "files": [{"path": "src/app.py", "status": "modified"}],
    }
    _emit_semantic_tool_callback(
        callbacks,
        tool_name="submit_verification",
        arguments=verification_args,
        result="Verification PASSED",
        existing_todos=[
            {"id": "package", "content": "Package app", "status": "pending"}
        ],
    )
    _emit_semantic_tool_callback(
        callbacks,
        tool_name="submit_diff_summary",
        arguments=diff_args,
        result="Diff summary published",
    )

    assert captured["verification"]["conclusion"] == "failed"
    assert captured["verification"]["nextActions"][0].startswith(
        "Mark remaining todos"
    )
    assert captured["diff"]["files"][0]["status"] == "M"


class _PlanRouter:
    def resolve_for_model(self, model_id=None):
        return ModelSpec(name="Test Model", id="test-model", provider_id="custom", api_model="fixture", base_url="https://fixture.invalid", capabilities=("text", "tools")), model_id

    def chat(self, messages, tools=None, model_id=None, tool_choice=None):
        return {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "plan-1",
                    "type": "function",
                    "function": {
                        "name": "clutch-tools__propose_plan",
                        "arguments": {
                            "title": "同步消息流",
                            "steps": ["补测试", "接组件", "验证"],
                        },
                    },
                }
            ],
        }


def test_propose_plan_pauses_before_execution(monkeypatch) -> None:
    tool_steps: list[dict[str, Any]] = []
    monkeypatch.setattr("src.models_config.get_router", lambda: _PlanRouter())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "同步消息流"}],
        servers=[
            {
                "id": "clutch-tools",
                "name": "Clutch Builtin Tools",
                "transport": "virtual",
                "virtual": True,
            }
        ],
        callbacks=ReActLifecycleCallbacks(on_tool_step=tool_steps.append),
    )

    assert outcome.approval_required is not None
    assert outcome.approval_required["kind"] == "plan"
    assert outcome.approval_required["func_args"]["title"] == "同步消息流"
    assert tool_steps[-1]["status"] == "awaiting"
    assert tool_steps[-1]["name"] == "clutch-tools__propose_plan"


class _QuestionRouter:
    def resolve_for_model(self, model_id=None):
        return ModelSpec(name="Test Model", id="test-model", provider_id="custom", api_model="fixture", base_url="https://fixture.invalid", capabilities=("text", "tools")), model_id

    def chat(self, messages, tools=None, model_id=None, tool_choice=None):
        return {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "question-1",
                    "type": "function",
                    "function": {
                        "name": "clutch-tools__ask_user_question",
                        "arguments": {
                            "question": "选择结构？",
                            "options": [{"id": "upstream", "label": "上游"}],
                        },
                    },
                }
            ],
        }


def test_ask_user_question_pauses_before_execution(monkeypatch) -> None:
    tool_steps: list[dict[str, Any]] = []
    monkeypatch.setattr("src.models_config.get_router", lambda: _QuestionRouter())

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "选择结构"}],
        servers=[
            {
                "id": "clutch-tools",
                "name": "Clutch Builtin Tools",
                "transport": "virtual",
                "virtual": True,
            }
        ],
        callbacks=ReActLifecycleCallbacks(on_tool_step=tool_steps.append),
    )

    assert outcome.approval_required is not None
    assert outcome.approval_required["kind"] == "question"
    assert outcome.approval_required["func_args"]["question"] == "选择结构？"
    assert tool_steps[-1]["status"] == "awaiting"


class _ReadClient:
    calls = 0

    def __init__(self, name: str, endpoint: str, env=None) -> None:
        self.name = name

    def start(self) -> bool:
        return True

    def list_tools(self) -> list[dict[str, Any]]:
        return [
            {
                "name": "read_file",
                "description": "Read a file",
                "inputSchema": {
                    "type": "object",
                    "properties": {"path": {"type": "string"}},
                    "required": ["path"],
                },
            }
        ]

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        type(self).calls += 1
        return {"content": [{"type": "text", "text": "# Yunbao"}]}

    def close(self) -> None:
        return None


class _NoToolReplyRouter:
    def __init__(self) -> None:
        self.calls = 0
        self.tool_choices: list[str | None] = []

    def resolve_for_model(self, model_id=None):
        return ModelSpec(name="Test Model", id="test-model", provider_id="custom", api_model="fixture", base_url="https://fixture.invalid", capabilities=("text", "tools")), model_id

    def chat(self, messages, tools=None, model_id=None, tool_choice=None):
        self.calls += 1
        self.tool_choices.append(tool_choice)
        return "模型原文提及 README，不代表已读取。"


def test_external_mcp_catalog_does_not_force_second_model_request(monkeypatch) -> None:
    router = _NoToolReplyRouter()
    _ReadClient.calls = 0
    monkeypatch.setattr("src.mcp_react.McpClient", _ReadClient)
    monkeypatch.setattr("src.models_config.get_router", lambda: router)

    outcome = run_mcp_react_loop(
        messages=[{"role": "user", "content": "请读取 README.md 后告诉我内容"}],
        servers=[{"id": "files", "name": "Files", "endpoint": "fake"}],
    )

    assert outcome.output == "模型原文提及 README，不代表已读取。"
    assert _ReadClient.calls == 0
    assert router.tool_choices == [None]
    assert not any("Tool-skip nudge" in line for line in outcome.logs)
