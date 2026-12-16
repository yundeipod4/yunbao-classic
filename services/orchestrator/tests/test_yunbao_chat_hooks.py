from __future__ import annotations

from typing import Any


def test_task_commit_runs_archive_touch_and_graph_invalidation() -> None:
    from src.yunbao_chat_hooks import YunbaoChatHooks

    events: list[tuple[str, Any]] = []
    hooks = YunbaoChatHooks(
        persist_state=lambda run_id, state: events.append(("persist", run_id)),
        touch_session=lambda run_id, **fields: events.append(("touch", fields)),
        invalidate_graph=lambda run_id: events.append(("graph", run_id)),
    )

    hooks.commit(
        "run-task",
        {"run_id": "run-task", "status": "idle", "messages": []},
        title="Build runner",
    )

    assert events == [
        ("persist", "run-task"),
        ("touch", {"title": "Build runner", "status": "idle"}),
        ("graph", "run-task"),
    ]


def test_notes_commit_persists_runtime_without_task_archive_side_effects() -> None:
    from src.yunbao_chat_hooks import YunbaoChatHooks

    events: list[str] = []
    hooks = YunbaoChatHooks(
        persist_state=lambda _run_id, _state: events.append("persist"),
        touch_session=lambda _run_id, **_fields: events.append("touch"),
        invalidate_graph=lambda _run_id: events.append("graph"),
        conversation_scope=lambda _run_id: "note_companion",
    )

    hooks.commit(
        "run-note",
        {"run_id": "run-note", "status": "idle", "messages": []},
        title="Private note",
    )

    assert events == ["persist", "touch"]


def test_stream_checkpoint_skips_full_product_projections() -> None:
    from src.yunbao_chat_hooks import YunbaoChatHooks

    events: list[str] = []
    hooks = YunbaoChatHooks(
        persist_state=lambda _run_id, _state: events.append("full-persist"),
        persist_stream_state=lambda _run_id, _state: events.append("stream-checkpoint"),
        touch_session=lambda _run_id, **_fields: events.append("touch"),
        invalidate_graph=lambda _run_id: events.append("graph"),
    )

    hooks.commit_stream(
        "run-stream",
        {
            "run_id": "run-stream",
            "status": "running",
            "assistant_stream": {
                "last_seq": 1,
                "blocks": [
                    {
                        "block_id": "assistant-block-1",
                        "kind": "provisional",
                        "text": "真实增量",
                        "sealed": False,
                    }
                ],
            },
        },
    )

    assert events == ["stream-checkpoint"]


def test_runtime_stream_checkpoint_persists_without_memory_or_transcript_projection(
    monkeypatch,
) -> None:
    from src import memory_db, run_state_store
    from src.run_state_runtime import checkpoint_run_state, run_states

    events: list[str] = []
    monkeypatch.setattr(
        run_state_store,
        "save_run_state",
        lambda _state: events.append("save"),
    )
    monkeypatch.setattr(
        memory_db,
        "mirror_run",
        lambda _state: events.append("mirror"),
    )
    state = {
        "run_id": "run-stream-checkpoint",
        "status": "running",
        "messages": [],
        "assistant_stream": {"last_seq": 1, "blocks": []},
    }

    checkpoint_run_state("run-stream-checkpoint", state)

    assert run_states["run-stream-checkpoint"] is state
    assert events == ["save"]


def test_finish_updates_profile_only_for_task_scope() -> None:
    from src.yunbao_chat_hooks import YunbaoChatHooks

    updates: list[list[str]] = []
    hooks = YunbaoChatHooks(
        conversation_scope=lambda run_id: (
            "note_companion" if run_id == "run-note" else "task"
        ),
        update_long_term_memory=lambda messages: updates.append(messages),
    )
    messages = [
        {"agent": "User", "text": "prefer concise answers"},
        {"agent": "Assistant", "text": "ok"},
    ]

    hooks.finish("run-note", messages=messages)
    hooks.finish("run-task", messages=messages)

    assert updates == [["prefer concise answers"]]


def test_activity_and_injected_message_hooks_keep_stable_client_id() -> None:
    from src.yunbao_chat_hooks import YunbaoChatHooks

    activity: list[dict[str, Any]] = []
    hooks = YunbaoChatHooks(
        bridge_activity=lambda **payload: activity.append(payload),
    )

    hooks.start_activity(run_id="run", turn_id="turn", model="GPT", engine="direct_api")
    injected = hooks.injected_user_message("second", client_message_id="msg-2")
    hooks.finish_activity(run_id="run", turn_id="turn", outcome="completed", model="GPT", engine="direct_api", summary="done")

    assert injected["id"] == "msg-2"
    assert injected["agent"] == "User"
    assert injected["text"] == "second"
    assert activity == [
        {"run_id": "run", "turn_id": "turn", "outcome": "running", "model": "GPT", "engine": "direct_api", "running": True},
        {
            "run_id": "run", "turn_id": "turn", "outcome": "completed",
            "model": "GPT",
            "engine": "direct_api",
            "running": False,
            "other_running": False,
            "summary": "done",
        },
    ]


def test_canonical_persistence_failure_is_not_a_successful_receipt() -> None:
    import pytest
    from src.yunbao_chat_hooks import YunbaoChatHooks

    def fail(*_args, **_kwargs):
        raise OSError("disk full")

    hooks = YunbaoChatHooks(persist_state=fail, persist_stream_state=fail)
    with pytest.raises(OSError, match="disk full"):
        hooks.commit("run", {"run_id": "run"})
    with pytest.raises(OSError, match="disk full"):
        hooks.commit_stream("run", {"run_id": "run"})


def test_every_product_hook_is_fail_soft() -> None:
    from src.yunbao_chat_hooks import YunbaoChatHooks

    def fail(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("product bridge unavailable")

    hooks = YunbaoChatHooks(
        persist_state=lambda *_args: None,
        touch_session=fail,
        invalidate_graph=fail,
        update_long_term_memory=fail,
        bridge_activity=fail,
    )

    hooks.commit("run-task", {"run_id": "run-task", "status": "idle"})
    hooks.start_activity(run_id="run", turn_id="turn", model=None, engine=None)
    hooks.finish_activity(run_id="run", turn_id="turn", outcome="failed", model=None, engine=None)
    hooks.finish(
        "run-task",
        messages=[{"agent": "User", "text": "still complete the turn"}],
    )


def test_companion_file_preserves_completion_identity_and_outcome(tmp_path, monkeypatch):
    import ctypes
    import json
    import sys
    from unittest.mock import Mock

    from src import main, storage_helper

    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(storage_helper, "get_storage_dir", lambda: tmp_path)
    library = Mock()
    monkeypatch.setattr(ctypes, "CDLL", lambda _: library)
    from src.yunbao_chat_hooks import YunbaoChatHooks

    hooks = YunbaoChatHooks(bridge_activity=main._bridge_companion_activity)
    for other_running in (False, True):
        for outcome in ("running", "awaiting_human", "cancelled", "failed", "incomplete", "completed"):
            identity = dict(run_id="run-real", turn_id="turn-real", model="test", engine="direct_api")
            if outcome == "running":
                hooks.start_activity(**identity)
            else:
                hooks.finish_activity(**identity, outcome=outcome, other_running=other_running, summary="PRIVATE")
            payload = json.loads((tmp_path / "companion/workstation-activity.json").read_text())
            assert payload == {
                "runId": "run-real", "turnId": "turn-real", "outcome": outcome,
                "running": outcome == "running",
                "workstationRunning": outcome == "running" or other_running,
            }
    assert library.notify_post.call_count == 12

    hooks.progress_activity(**identity, progress={"phase": "search", "completed": 0, "total": 2})
    payload = json.loads((tmp_path / "companion/workstation-activity.json").read_text())
    assert payload["progress"] == {"phase": "search", "completed": 0, "total": 2}
    assert payload["running"] and payload["turnId"] == "turn-real"
    hooks.finish_activity(**identity, outcome="awaiting_human")
    assert "progress" not in json.loads((tmp_path / "companion/workstation-activity.json").read_text())
    assert library.notify_post.call_count == 14


def test_experience_link_runs_only_after_real_user_persistence(monkeypatch):
    from src.yunbao_chat_hooks import YunbaoChatHooks
    events = []
    message = {"id": "sent", "agent": "User", "task_note_materials": [{"kind": "experience"}]}
    state = {"messages": [message], "status": "running"}
    monkeypatch.setattr("src.task_notes_service.link_note_experiences", lambda run, user: events.append(("link", run, user)))
    hooks = YunbaoChatHooks(persist_state=lambda run, value: events.append(("persist", run, value)))
    hooks.commit("target", state, accepted_user=message)
    assert [event[0] for event in events] == ["persist", "link"]
    events.clear()
    hooks.commit("target", state)
    assert [event[0] for event in events] == ["persist"]
    def fail(*_):
        raise OSError("not persisted")
    hooks.persist_state = fail
    import pytest
    with pytest.raises(OSError):
        hooks.commit("target", state, accepted_user=message)
    assert [event[0] for event in events] == ["persist"]
