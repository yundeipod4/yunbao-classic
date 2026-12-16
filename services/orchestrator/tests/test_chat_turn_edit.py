"""Fixed-G2 latest-turn edit/undo contract."""

from __future__ import annotations

import pytest
from fastapi import HTTPException

from src.chat_turn_edit import ChatTurnUndoError, undo_latest_chat_turn
from src.state import initial_state


def test_undo_removes_only_selected_turn_material_and_keeps_previous_frozen_reference(task_note_material):
    from src.chat_history import history_for_llm
    state = _completed_state()
    state["messages"][0]["task_note_materials"] = [task_note_material]
    state["messages"][2]["task_note_materials"] = [task_note_material]
    result = undo_latest_chat_turn(state, expected_latest_user_message_id="user-latest")
    assert result.state["messages"][0]["task_note_materials"] == [task_note_material]
    assert state["messages"][2]["task_note_materials"] == [task_note_material]
    assert str(history_for_llm(result.state["messages"])).count("selection-one") == 1


def _completed_state():
    state = initial_state("run-edit")
    state.update(
        {
            "status": "passed",
            "messages": [
                {"id": "user-previous", "agent": "User", "text": "previous"},
                {
                    "id": "assistant-previous",
                    "agent": "Yunbao",
                    "text": "previous reply",
                },
                {"id": "user-latest", "agent": "User", "text": "latest"},
                {
                    "id": "assistant-tool",
                    "agent": "Yunbao",
                    "text": "tool result",
                },
                {
                    "id": "assistant-latest",
                    "agent": "Yunbao",
                    "text": "latest reply",
                },
            ],
            "hybrid_executions": {
                "assistant-previous": {"rawOutput": "keep"},
                "assistant-latest": {"rawOutput": "remove"},
            },
            "assistant_stream": {
                "turn_id": "user-latest",
                "last_seq": 4,
                "blocks": [{"block_id": "live", "kind": "answer"}],
            },
            "pending_tool_steps": [{"id": "tool-live"}],
            "live_reasoning": "stale reasoning",
            "live_response": "stale answer",
            "verification_report": {"title": "latest verification"},
            "diff_summary": {"title": "latest diff"},
            "agent_todos": [{"id": "todo-keep", "title": "keep todo"}],
            "agent_goal": {"id": "goal-keep", "title": "keep goal"},
            "pending_subtasks": [{"id": "subtask-keep", "title": "keep subtask"}],
            "terminal_logs": ["keep terminal history"],
            "changed_files": ["keep-output.txt"],
        }
    )
    return state


def test_undo_latest_chat_turn_removes_one_guarded_exchange_and_live_projection() -> (
    None
):
    original = _completed_state()

    result = undo_latest_chat_turn(
        original,
        expected_latest_user_message_id="user-latest",
        count=1,
    )

    assert [message["id"] for message in result.state["messages"]] == [
        "user-previous",
        "assistant-previous",
    ]
    assert result.removed_message_ids == (
        "user-latest",
        "assistant-tool",
        "assistant-latest",
    )
    assert result.undone_turns == 1
    assert result.state["status"] == "idle"
    assert result.state["assistant_stream"] == {"last_seq": 0, "blocks": []}
    assert result.state["pending_tool_steps"] == []
    assert result.state["live_reasoning"] == ""
    assert result.state["live_response"] == ""
    assert result.state["verification_report"] is None
    assert result.state["diff_summary"] is None
    assert result.state["hybrid_executions"] == {
        "assistant-previous": {"rawOutput": "keep"}
    }

    # Editing the transcript must not become a data-reset path.
    assert result.state["agent_todos"] == original["agent_todos"]
    assert result.state["agent_goal"] == original["agent_goal"]
    assert result.state["pending_subtasks"] == original["pending_subtasks"]
    assert result.state["terminal_logs"] == original["terminal_logs"]
    assert result.state["changed_files"] == original["changed_files"]
    assert original["messages"][-1]["id"] == "assistant-latest"


def test_undo_latest_chat_turn_rejects_a_stale_message_guard_without_mutation() -> None:
    state = _completed_state()

    with pytest.raises(ChatTurnUndoError) as exc_info:
        undo_latest_chat_turn(
            state,
            expected_latest_user_message_id="user-stale",
            count=1,
        )

    assert exc_info.value.code == "stale_latest_user"
    assert state["messages"][-1]["id"] == "assistant-latest"


@pytest.mark.parametrize("status", ["running", "refining", "awaiting_human"])
def test_undo_latest_chat_turn_rejects_every_active_lifecycle(status: str) -> None:
    state = _completed_state()
    state["status"] = status  # type: ignore[typeddict-item]

    with pytest.raises(ChatTurnUndoError) as exc_info:
        undo_latest_chat_turn(
            state,
            expected_latest_user_message_id="user-latest",
            count=1,
        )

    assert exc_info.value.code == "run_active"


@pytest.mark.asyncio
async def test_chat_undo_route_commits_before_broadcasting_authoritative_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.routes import collaboration

    state = _completed_state()
    calls: list[tuple[str, object]] = []

    class Forwarder:
        def emit_state_patch(self, patch: dict, status: str) -> None:
            calls.append(("emit", (patch, status)))

    def commit(run_id: str, committed_state):
        assert run_id == "run-edit"
        calls.append(("commit", committed_state))
        return committed_state

    monkeypatch.setattr(
        collaboration,
        "raise_if_session_frozen",
        lambda run_id: calls.append(("guard", run_id)),
    )
    monkeypatch.setattr(collaboration, "get_or_create_run", lambda _run_id: state)
    monkeypatch.setattr(collaboration, "commit_run_state", commit)
    monkeypatch.setattr(collaboration, "get_forwarder", lambda _run_id: Forwarder())

    response = await collaboration.yunbao_chat_undo(
        collaboration.ChatUndoRequest(
            run_id="run-edit",
            message_id="user-latest",
            count=1,
        )
    )

    assert [call[0] for call in calls] == ["guard", "commit", "emit"]
    assert response["undone"] is True
    assert response["removed_message_ids"] == [
        "user-latest",
        "assistant-tool",
        "assistant-latest",
    ]
    assert [message["id"] for message in response["state"]["messages"]] == [
        "user-previous",
        "assistant-previous",
    ]


@pytest.mark.asyncio
async def test_chat_undo_route_rejects_stale_guard_without_commit_or_broadcast(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.routes import collaboration

    state = _completed_state()
    calls: list[str] = []

    monkeypatch.setattr(collaboration, "raise_if_session_frozen", lambda _run_id: None)
    monkeypatch.setattr(collaboration, "get_or_create_run", lambda _run_id: state)
    monkeypatch.setattr(
        collaboration,
        "commit_run_state",
        lambda *_args: calls.append("commit"),
    )
    monkeypatch.setattr(
        collaboration,
        "get_forwarder",
        lambda _run_id: calls.append("forwarder"),
    )

    with pytest.raises(HTTPException) as exc_info:
        await collaboration.yunbao_chat_undo(
            collaboration.ChatUndoRequest(
                run_id="run-edit",
                message_id="stale-user",
                count=1,
            )
        )

    assert exc_info.value.status_code == 409
    assert exc_info.value.detail == {
        "code": "stale_latest_user",
        "message": "最新消息已变化，请重试",
    }
    assert calls == []
    assert state["messages"][-1]["id"] == "assistant-latest"
