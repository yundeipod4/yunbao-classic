"""Workflow graph → ClutchState projection (M3-F03)."""

from __future__ import annotations

from src.chat_events import chat_message
from src.compiler.compiler import CompilerState
from src.state import initial_state
from src.workflow_projection import project_graph_to_clutch


def test_project_graph_dedupes_incremental_messages() -> None:
    researcher_msg = chat_message("The Researcher", "Shanghai is sunny.", msg_id="msg_researcher")
    artist_msg = chat_message("The Artist", "![img](https://example.com/a.png)", msg_id="msg_artist")
    state = initial_state("run_proj")
    state["messages"] = [
        chat_message("User", "上海天气"),
        researcher_msg,
    ]
    graph_result = CompilerState(
        run_id="run_proj",
        active_node_id="artist",
        active_agent="The Artist",
        status="passed",
        check_result="",
        human_decision="",
        current_instruction="上海天气",
        node_outputs={"researcher": "Shanghai is sunny.", "artist": "![img](https://example.com/a.png)"},
        task_logs=[],
        task_messages=[researcher_msg, artist_msg],
    )
    workflow = {"id": "weather-to-vision", "name": "Weather to Vision"}

    patch = project_graph_to_clutch(
        state,
        graph_result,
        workflow=workflow,
        instruction="上海天气",
        include_logs=False,
    )

    ids = [str(item.get("id", "")) for item in patch["messages"]]
    assert ids.count("msg_researcher") == 1
    assert ids.count("msg_artist") == 1
    assert patch["active_agent"] == "The Artist"
    assert patch["workflow_id"] == "weather-to-vision"


def test_graph_projection_never_fabricates_a_user_message_from_instruction_text() -> None:
    state = initial_state("run-projection-input-owner")
    graph_result = CompilerState(
        run_id="run-projection-input-owner",
        active_node_id="end",
        active_agent="Orchestrator",
        status="passed",
        check_result="",
        human_decision="",
        current_instruction="重复文字不能充当消息 ID",
        node_outputs={},
        task_logs=[],
        task_messages=[],
    )

    patch = project_graph_to_clutch(
        state,
        graph_result,
        workflow={"id": "review", "name": "Review"},
        instruction="重复文字不能充当消息 ID",
        include_logs=False,
    )

    assert patch["messages"] == []


def test_resume_projection_dedupes_pre_gate_messages() -> None:
    from src.main import _merge_graph_resume

    before_gate = chat_message(
        "The Researcher",
        "Existing result.",
        msg_id="msg-before-gate",
    )
    after_gate = chat_message(
        "The Artist",
        "New result.",
        msg_id="msg-after-gate",
    )
    state = initial_state("run-resume-projection")
    patch = _merge_graph_resume(
        state,
        {
            "task_messages": [before_gate, after_gate],
            "task_logs": [],
            "active_node_id": "end",
            "active_agent": "Orchestrator",
            "status": "passed",
            "current_instruction": "只补验证",
            "workflow_start_message_id": "original-start",
        },
        base_messages=[before_gate],
        base_logs=[],
        include_logs=False,
    )

    ids = [str(message.get("id") or "") for message in patch["messages"]]
    assert ids == ["msg-before-gate", "msg-after-gate"]
    assert patch["current_instruction"] == "只补验证"
    assert patch["workflow_start_message_id"] == "original-start"


def test_awaiting_human_projection_does_not_fabricate_evaluator_chat() -> None:
    state = initial_state("run-awaiting-owner")
    state["messages"] = [chat_message("User", "执行检查", msg_id="user-check")]
    graph_result = CompilerState(
        run_id="run-awaiting-owner",
        active_node_id="human-gate",
        active_agent="Evaluator",
        status="awaiting_human",
        check_result="failed",
        human_decision="",
        current_instruction="执行检查",
        node_outputs={},
        task_logs=[],
        task_messages=[],
    )

    patch = project_graph_to_clutch(
        state,
        graph_result,
        workflow={"id": "review", "name": "Review"},
        instruction="执行检查",
        include_logs=False,
    )

    assert patch["messages"] == state["messages"]
    assert all(message.get("agent") != "Evaluator" for message in patch["messages"])
