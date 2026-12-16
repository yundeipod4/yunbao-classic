"""Run state persistence tests — session conversation resume."""

from __future__ import annotations
from src.llm.router import ModelSpec

import json

import pytest

from src.run_state_store import (
    load_run_state,
    persisted_state_preferred,
    save_run_state,
    sync_run_state_from_disk,
)
from src.state import initial_state


def test_merge_does_not_copy_discarded_paths_or_alias_new_mutable_payloads():
    from src.run_state_runtime import merge_run_patch
    class Discarded(list):
        def __deepcopy__(self, memo):
            raise AssertionError("discarded path must not be copied")
    state = initial_state("merge-copy")
    state["messages"] = Discarded()
    state["agent_todos"] = [{"id": "old", "nested": {"value": 1}}]
    patch = {"messages": [{"id": "new", "text": "original"}]}
    next_state = merge_run_patch(state, patch)
    next_state["messages"][0]["text"] = "changed"
    next_state["agent_todos"][0]["nested"]["value"] = 2
    assert state["agent_todos"][0]["nested"]["value"] == 1
    assert patch["messages"][0]["text"] == "original"


def test_state_encoding_is_compact_and_write_failure_preserves_original(monkeypatch):
    from pathlib import Path
    from src.run_state_store import _state_path
    state = initial_state("compact-state")
    state["messages"] = [{"id": "u", "text": "原文\n保持"}]
    save_run_state(state)
    before = _state_path(state["run_id"]).read_text()
    assert "\n" not in before
    assert json.loads(before) == state
    def fail_write(*_args, **_kwargs):
        raise OSError("synthetic disk full")
    monkeypatch.setattr(Path, "write_text", fail_write)
    with pytest.raises(OSError, match="disk full"):
        save_run_state({**state, "status": "failed"})
    assert _state_path(state["run_id"]).read_text() == before


def test_expert_selection_preserves_absence_null_and_session_isolation():
    from src.run_state_runtime import merge_run_patch

    legacy = initial_state("old-expert")
    save_run_state(legacy)
    assert "selected_expert_id" not in load_run_state("old-expert")
    selected = merge_run_patch(initial_state("selected-expert"), {"selected_expert_id": "a"})
    save_run_state(selected)
    assert load_run_state("selected-expert")["selected_expert_id"] == "a"
    save_run_state(merge_run_patch(selected, {"selected_expert_id": None}))
    assert "selected_expert_id" in load_run_state("selected-expert")
    assert load_run_state("selected-expert")["selected_expert_id"] is None
    assert "selected_expert_id" not in load_run_state("old-expert")


@pytest.fixture(autouse=True)
def isolated_history_dir(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))


@pytest.mark.parametrize("content", [b"", b"{not-json", b"[]", b"null", b"\xff"])
def test_corrupt_state_cannot_be_acquired_as_empty_or_overwritten(content, monkeypatch):
    from src.run_state_store import _state_path
    from src.run_state_runtime import get_or_create_run, commit_run_state, run_states
    monkeypatch.setattr("src.session_paths.require_clutch_session", lambda _: None)
    path = _state_path("run_bad")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    with pytest.raises(ValueError, match="原文件"):
        commit_run_state("run_bad", get_or_create_run("run_bad"))
    assert "run_bad" not in run_states
    assert path.read_bytes() == content
    assert load_run_state("run_missing") is None


def test_temporary_state_read_failure_does_not_create_or_replace_state(monkeypatch):
    from pathlib import Path
    from src.run_state_store import _state_path
    from src.run_state_runtime import get_or_create_run, run_states
    monkeypatch.setattr("src.session_paths.require_clutch_session", lambda _: None)
    state = initial_state("read_failure")
    state["messages"] = [{"id": "original", "text": "preserve"}]
    save_run_state(state)
    path = _state_path("read_failure")
    original = path.read_bytes()
    read_text = Path.read_text
    def fail_read(target, *args, **kwargs):
        if target == path:
            raise PermissionError("synthetic temporary read failure")
        return read_text(target, *args, **kwargs)
    with monkeypatch.context() as patch:
        patch.setattr(Path, "read_text", fail_read)
        with pytest.raises(ValueError, match="原文件"):
            get_or_create_run("read_failure")
        assert "read_failure" not in run_states
    assert path.read_bytes() == original
    assert get_or_create_run("read_failure")["messages"][0]["id"] == "original"


def test_unreadable_state_has_actionable_http_and_ws_error_and_stays_in_history():
    from fastapi.testclient import TestClient
    from src.main import app
    from src.run_history import _prune_empty_records
    from src.run_state_store import _state_path
    path = _state_path("run_bad")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{broken")
    record = {"run_id": "run_bad", "title": "新会话", "status": "idle"}
    assert _prune_empty_records([record]) == [record]
    client = TestClient(app)
    response = client.get("/api/runs/run_bad/state")
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "run_state_unreadable"
    with client.websocket_connect("/ws/runs/run_bad") as ws:
        event = ws.receive_json()
        assert event["event"] == "error"
        assert event["data"]["code"] == "run_state_unreadable"
    assert path.read_text() == "{broken"


@pytest.mark.asyncio
async def test_initial_snapshot_refresh_failure_closes_ws_without_registering_listeners(monkeypatch):
    from pathlib import Path
    from src import foreground_shell, main, plain_chat_pool_queue, run_log_forwarder
    from src.run_state_store import _state_path

    monkeypatch.setattr("src.session_paths.require_clutch_session", lambda _: None)
    run_id = "snapshot-refresh-failure"
    state = initial_state(run_id)
    save_run_state(state)
    path = _state_path(run_id)
    original = path.read_bytes()
    read_text = Path.read_text
    reads = 0

    def fail_refresh_read(target, *args, **kwargs):
        nonlocal reads
        if target == path:
            reads += 1
            if reads == 2:
                raise PermissionError("synthetic initial snapshot refresh failure")
        return read_text(target, *args, **kwargs)

    class Socket:
        events = []
        closed = None

        async def accept(self):
            pass

        async def send_text(self, payload):
            self.events.append(json.loads(payload))

        async def close(self, code):
            self.closed = code

    socket = Socket()
    monkeypatch.setattr(Path, "read_text", fail_refresh_read)
    await main.ws_run(socket, run_id)
    assert reads == 2
    assert socket.events[0]["data"]["code"] == "run_state_unreadable"
    assert socket.closed == 1011
    assert plain_chat_pool_queue.get_plain_chat_ws(run_id) is None
    assert run_id not in foreground_shell._notifiers
    assert run_log_forwarder.get_forwarder(run_id)._ws_emit is None
    assert path.read_bytes() == original


def test_save_and_load_run_state_roundtrip() -> None:
    state = initial_state("run_persist01")
    state["messages"] = [
        {
            "id": "user_1",
            "agent": "User",
            "avatar": "",
            "time": "12:00",
            "text": "你好",
        },
        {
            "id": "reply_1",
            "agent": "Claude Sonnet",
            "avatar": "",
            "time": "12:01",
            "text": "你好！有什么可以帮你？",
        },
    ]
    state["terminal_logs"] = ["[CHAT] Claude Sonnet: 12 chars"]

    save_run_state(state)
    loaded = load_run_state("run_persist01")

    assert loaded is not None
    assert len(loaded["messages"]) == 2
    assert loaded["messages"][0]["text"] == "你好"
    assert loaded["terminal_logs"] == ["[CHAT] Claude Sonnet: 12 chars"]


def test_restored_state_cannot_claim_a_live_steer_consumer() -> None:
    state = initial_state("restored-steer")
    state["chat_steer_available"] = True
    state["chat_delivery_phase"] = "settling"
    save_run_state(state)
    assert load_run_state("restored-steer")["chat_steer_available"] is False
    assert load_run_state("restored-steer").get("chat_delivery_phase") is None


@pytest.mark.parametrize("status,waiting", [("running", True), ("idle", False)])
def test_legacy_pool_wait_recovers_idle_without_inventing_a_request(monkeypatch, status, waiting) -> None:
    from src.run_state_runtime import get_or_create_run, run_states
    monkeypatch.setattr("src.session_paths.require_clutch_session", lambda _: None)
    state = initial_state("legacy-pool-wait")
    state.update(status=status, shell_session_status="queued_pool", shell_pool_queue_position=1)
    save_run_state(state)
    run_states.pop(state["run_id"], None)
    restored = get_or_create_run(state["run_id"])
    assert restored["status"] == "idle"
    assert restored["awaiting_continue"] is waiting
    assert restored["shell_pool_queue_position"] == 0
    assert restored["pending_chat_queue"] == []


def test_pool_admission_disk_refresh_does_not_stop_the_live_owner() -> None:
    from src.run_state_runtime import run_states
    state = initial_state("live-pool-resume")
    state.update(status="running", shell_session_status="queued_pool")
    save_run_state(state)
    run_states[state["run_id"]] = state
    assert load_run_state(state["run_id"])["status"] == "running"


@pytest.mark.asyncio
async def test_cold_plain_turn_preserves_receipts_and_requires_explicit_continue(monkeypatch):
    from src.chat_queue import get_backend_chat_queue
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest
    from src.run_state_runtime import commit_run_state, get_or_create_run, run_states
    from test_chat_runner import _runner, _Transport

    monkeypatch.setattr("src.session_paths.require_clutch_session", lambda _: None)
    run_id = "cold-plain-input"
    state = initial_state(run_id)
    state.update(status="running", messages=[{"id": "a", "agent": "User", "text": "A"}],
                 assistant_stream={"turn_id": "a", "last_seq": 2, "blocks": [
                     {"block_id": "thinking-a", "kind": "thinking", "text": "partial evidence", "sealed": False},
                     {"block_id": "tool-a", "kind": "tool", "tool_step_id": "tool-a", "sealed": False},
                 ]}, pending_tool_steps=[{"id": "tool-a", "name": "read_file", "status": "running"}])
    commit_run_state(run_id, state)
    queue = get_backend_chat_queue()
    queue.steer_into_active(run_id, text="B", client_message_id="b", consumer=lambda _: True)
    # A disk refresh / reattachment to the live in-process owner must not pause it.
    assert load_run_state(run_id)["status"] == "running"
    assert get_or_create_run(run_id)["status"] == "running"
    run_states.pop(run_id)
    restored = get_or_create_run(run_id)
    assert restored["status"] == "idle"
    assert restored["awaiting_continue"] is True
    assert restored["messages"][0]["id"] == "a"
    interruption = restored["messages"][-1]
    assert interruption["turnId"] == "a"
    assert interruption["toolSteps"][0]["status"] == "failed"
    assert any(block.get("text") == "partial evidence" for block in interruption["contentBlocks"])
    assert any(block.get("payload", {}).get("code") == "runtime_restarted" for block in interruption["contentBlocks"])
    assert restored["pending_tool_steps"] == []
    assert restored["assistant_stream"]["blocks"] == []
    assert [item.client_message_id for item in queue.snapshot(run_id)] == ["b"]
    assert queue.snapshot(run_id)[0].steer is False
    assert queue.snapshot(run_id)[0].submitted_at
    run_states.pop(run_id)
    assert get_or_create_run(run_id)["messages"] == restored["messages"]

    executed = []
    async def execute(request, _state, _events):
        executed.append(request.client_message_id)
        return ChatExecutionResult(reply_text="B done", agent_label="Agent")

    runner, states, _ = _runner(execute)
    states[run_id] = get_or_create_run(run_id)
    await runner._drain_next_queued_turn(run_id, states[run_id])
    assert executed == []
    request = runner.prepare_continuation(ChatTurnRequest(run_id=run_id, text="继续"), "b")
    await runner.run_turn(request, _Transport())
    assert executed == ["b"]
    assert [item["id"] for item in states[run_id]["messages"] if item["agent"] == "User"] == ["a", "b"]


def test_tool_timing_survives_runner_persistence_and_note_sources() -> None:
    from src.chat_runner import _canonical_tool_step
    from src.task_notes_sources import capture_note_diagnostics

    timing = {"startedAt": "2026-09-16T00:00:00+00:00",
              "finishedAt": "2026-09-16T00:00:00.125+00:00",
              "elapsedMs": 125, "measurement": "executor_wall"}
    step = _canonical_tool_step({"id": "tool-a", "tool": "read_file",
                                "status": "completed", "executionTiming": timing})
    state = initial_state("run-timing")
    state["messages"] = [{"id": "m-a", "agent": "Assistant", "text": "",
                          "turnId": "turn-a", "toolSteps": [step],
                          "contentBlocks": [{"id": "block-a", "kind": "tool",
                                             "toolStepId": "tool-a", "seq": 0}]}]
    save_run_state(state)
    restored = load_run_state("run-timing")
    assert restored["messages"][0]["toolSteps"][0]["executionTiming"] == timing
    diagnostic = capture_note_diagnostics(restored)
    tools = [source for source in diagnostic.sources if source.key.kind == "tool"]
    assert tools[0].data["executionTiming"] == timing
    assert diagnostic.tool_statistics.total == 1  # block is not a second call
    assert diagnostic.availability.tool_duration == "partial"
    del restored["messages"][0]["toolSteps"][0]["executionTiming"]
    legacy = capture_note_diagnostics(restored)
    assert legacy.availability.tool_duration == "unavailable"
    assert all("executionTiming" not in source.data for source in legacy.sources)


def test_skill_read_survives_canonical_persistence_and_diagnostics_without_backfill() -> None:
    from src.chat_runner import _canonical_tool_step
    from src.task_notes_sources import capture_note_diagnostics

    read = {"key": "skills/review", "path": "/skills/review/SKILL.md",
            "readAt": "2026-09-17T00:00:00+00:00", "declaredVersion": "2.1",
            "bodyCharacters": 123, "source": "registered_skill_file"}
    step = _canonical_tool_step({"id": "skill-a", "tool": "read_skill",
                                "status": "completed", "skillRead": read})
    state = initial_state("run-skill")
    state["messages"] = [{"id": "m-a", "agent": "Assistant", "text": "",
                          "turnId": "turn-a", "toolSteps": [step],
                          "contentBlocks": [{"id": "block-a", "kind": "tool",
                                             "toolStepId": "skill-a", "seq": 0}]}]
    save_run_state(state)
    restored = load_run_state("run-skill")
    assert restored["messages"][0]["toolSteps"][0]["skillRead"] == read
    diagnostic = capture_note_diagnostics(restored)
    tools = [source for source in diagnostic.sources if source.key.kind == "tool"]
    assert tools[0].data["skillRead"] == read
    assert diagnostic.tool_statistics.total == 1
    assert diagnostic.availability.skill_usage == "explicit_only"
    del restored["messages"][0]["toolSteps"][0]["skillRead"]
    legacy = capture_note_diagnostics(restored)
    assert all("skillRead" not in source.data for source in legacy.sources)


def test_save_and_load_terminal_orchestra_fields() -> None:
    state = initial_state("run_terminal_hist")
    state["dispatch_log"] = [
        {
            "id": "dispatch_1",
            "target": "OpenCode",
            "task": "Summarize project",
            "dispatch_mode": "switch",
        },
    ]
    state["pty_lanes"] = [
        {
            "lane_id": "lane_primary",
            "agent_type": "opencode-cli",
            "label": "OpenCode",
            "status": "completed",
            "focused": True,
            "collapsed": False,
            "run_id": "run_terminal_hist",
        },
    ]
    state["dispatch_edges"] = [{"from": "User", "to": "OpenCode"}]

    save_run_state(state)
    loaded = load_run_state("run_terminal_hist")

    assert loaded is not None
    assert len(loaded["dispatch_log"]) == 1
    assert loaded["dispatch_log"][0]["target"] == "OpenCode"
    assert len(loaded["pty_lanes"]) == 1
    assert loaded["pty_lanes"][0]["status"] == "completed"
    assert len(loaded["dispatch_edges"]) == 1


def test_save_and_load_structured_task_and_trajectory_fields() -> None:
    state = initial_state("run_structured_task")
    state["pending_tool_steps"] = [
        {
            "id": "tool_1",
            "kind": "execute",
            "tool": "run_terminal_cmd",
            "status": "running",
            "title": "Run focused tests",
            "detail": "pytest -q tests/test_run_state_store.py",
        }
    ]
    state["live_reasoning"] = "Checking persistence before runner migration."
    state["agent_todos"] = [
        {"id": "todo_1", "content": "Persist task state", "status": "in_progress"},
        {"id": "todo_2", "content": "Render work status", "status": "pending"},
    ]
    state["agent_goal"] = {
        "title": "Migrate runtime foundation",
        "progress": 40,
        "done": False,
    }
    state["pending_subtasks"] = [
        {
            "id": "sub_1",
            "type": "explore",
            "title": "Inspect upstream",
            "status": "running",
        }
    ]
    state["bg_jobs"] = [
        {
            "id": "job_1",
            "command": "pnpm test",
            "title": "Desktop tests",
            "status": "running",
        }
    ]
    state["foreground_shell"] = {
        "command": "pytest -q",
        "title": "Orchestrator tests",
        "status": "running",
    }
    state["verification_report"] = {
        "title": "Focused checks",
        "conclusion": "passed",
        "steps": [{"id": "verify_1", "name": "state tests", "status": "passed"}],
    }
    state["diff_summary"] = {"title": "Runtime fields", "files": []}
    state["run_stats"] = {"tool_steps": 4, "max_steps": 30}
    state["awaiting_continue"] = True
    state["approval_required"] = {
        "tool_call_id": "tool_1",
        "func_name": "run_terminal_cmd",
        "func_args": {"command": "pytest -q"},
    }

    save_run_state(state)
    loaded = load_run_state("run_structured_task")

    assert loaded is not None
    assert loaded["pending_tool_steps"][0]["status"] == "running"
    assert loaded["live_reasoning"] == "Checking persistence before runner migration."
    assert loaded["agent_todos"][1]["content"] == "Render work status"
    assert loaded["agent_goal"] == {
        "title": "Migrate runtime foundation",
        "progress": 40,
        "done": False,
    }
    assert loaded["pending_subtasks"][0]["id"] == "sub_1"
    assert loaded["bg_jobs"][0]["id"] == "job_1"
    assert loaded["bg_jobs"][0]["status"] == "lost"
    assert loaded["bg_jobs"][0]["exit_code"] is None
    assert loaded["foreground_shell"]["command"] == "pytest -q"
    assert loaded["verification_report"]["conclusion"] == "passed"
    assert loaded["diff_summary"]["title"] == "Runtime fields"
    assert loaded["run_stats"] == {"tool_steps": 4, "max_steps": 30}
    assert loaded["awaiting_continue"] is True
    assert loaded["approval_required"] == {
        "tool_call_id": "tool_1",
        "func_name": "run_terminal_cmd",
        "func_args": {"command": "pytest -q"},
    }


def test_load_archives_legacy_command_records_outside_live_background_jobs() -> None:
    from src.run_state_store import _state_path

    state = initial_state("run_legacy_bg_jobs")
    state["bg_jobs"] = [
        {"command": "pwd", "result": "/workspace"},
        {"command": "pnpm test", "result": "ok", "timeout_sec": 120},
        {
            "id": "bg_done",
            "command": "echo done",
            "title": "echo done",
            "status": "done",
            "output": "done\n",
            "exit_code": 0,
        },
    ]
    save_run_state(state)

    loaded = load_run_state("run_legacy_bg_jobs")

    assert loaded is not None
    assert [job["id"] for job in loaded["bg_jobs"]] == ["bg_done"]
    assert loaded["legacy_shell_history"] == [
        {"command": "pwd", "result": "/workspace"},
        {"command": "pnpm test", "result": "ok", "timeout_sec": 120},
    ]
    raw = json.loads(_state_path("run_legacy_bg_jobs").read_text(encoding="utf-8"))
    assert len(raw["bg_jobs"]) == 3
    assert "legacy_shell_history" not in raw

    save_run_state(loaded)
    reloaded = load_run_state("run_legacy_bg_jobs")
    assert reloaded is not None
    assert len(reloaded["bg_jobs"]) == 1
    assert reloaded["legacy_shell_history"] == loaded["legacy_shell_history"]


def test_load_preserves_a_registered_running_background_job(monkeypatch) -> None:
    state = initial_state("run_live_bg_job")
    state["bg_jobs"] = [
        {
            "id": "bg_live",
            "command": "sleep 10",
            "title": "sleep 10",
            "status": "running",
            "output": "",
            "exit_code": None,
        }
    ]
    save_run_state(state)
    monkeypatch.setattr(
        "src.bg_jobs.get_job",
        lambda run_id, job_id: {"id": job_id, "status": "running"},
    )

    loaded = load_run_state("run_live_bg_job")

    assert loaded is not None
    assert loaded["bg_jobs"][0]["status"] == "running"


def test_load_marks_an_unregistered_running_background_job_as_interrupted() -> None:
    from src.run_state_store import _state_path

    state = initial_state("run_orphan_bg_job")
    state["bg_jobs"] = [
        {
            "id": "bg_orphan",
            "command": "vite --host 127.0.0.1",
            "title": "vite",
            "status": "running",
            "output": "server started\n",
            "exit_code": None,
        }
    ]
    save_run_state(state)

    loaded = load_run_state("run_orphan_bg_job")

    assert loaded is not None
    job = loaded["bg_jobs"][0]
    assert job["status"] == "lost"
    assert job["exit_code"] is None
    assert job["output"] == "server started\n"
    raw = json.loads(_state_path("run_orphan_bg_job").read_text(encoding="utf-8"))
    assert raw["bg_jobs"][0]["status"] == "running"


def test_load_corrects_a_false_success_with_a_shell_launch_diagnostic() -> None:
    state = initial_state("run_false_success_bg_job")
    state["bg_jobs"] = [
        {
            "id": "bg_false_success",
            "command": "missing-command; echo done",
            "title": "missing-command",
            "status": "done",
            "output": "zsh:1: command not found: missing-command\ndone\n",
            "exit_code": 0,
        }
    ]
    save_run_state(state)

    loaded = load_run_state("run_false_success_bg_job")

    assert loaded is not None
    assert loaded["bg_jobs"][0]["status"] == "failed"


def test_load_hides_transient_office_locks_without_rewriting_history() -> None:
    from src.run_state_store import _state_path

    state = initial_state("run_office_lock_history")
    state["changed_files"] = [
        "report.docx",
        ".~report.docx",
        "~$report.docx",
    ]
    save_run_state(state)

    loaded = load_run_state("run_office_lock_history")

    assert loaded is not None
    assert loaded["changed_files"] == ["report.docx"]
    raw = json.loads(_state_path("run_office_lock_history").read_text(encoding="utf-8"))
    assert raw["changed_files"] == [
        "report.docx",
        ".~report.docx",
        "~$report.docx",
    ]


def test_load_hides_transient_office_locks_from_message_outputs() -> None:
    state = initial_state("run_office_lock_message")
    state["messages"] = [
        {
            "id": "assistant-output",
            "agent": "云宝助手",
            "text": "文档已生成",
            "filesChanged": [
                "outputs/report.docx",
                "outputs/.~report.docx",
                "outputs/~$report.docx",
            ],
        }
    ]
    save_run_state(state)

    loaded = load_run_state("run_office_lock_message")

    assert loaded is not None
    assert loaded["messages"][0]["filesChanged"] == ["outputs/report.docx"]


def test_load_hides_unverifiable_legacy_office_lock() -> None:
    state = initial_state("run_office_lock_only_message")
    state["messages"] = [
        {
            "id": "assistant-output",
            "agent": "云宝助手",
            "text": "文档已生成",
            "filesChanged": ["outputs/.~final-report.docx"],
        }
    ]
    save_run_state(state)

    loaded = load_run_state("run_office_lock_only_message")

    assert loaded is not None
    assert loaded["messages"][0]["filesChanged"] == []


def test_load_recovers_unique_prefixed_document_from_truncated_office_lock(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "project"
    output_dir = workspace / "outputs"
    output_dir.mkdir(parents=True)
    (output_dir / "关于final-report.docx").write_bytes(b"document")
    state = initial_state("run_truncated_office_lock_message")
    state["workspace_path"] = str(workspace)
    state["messages"] = [
        {
            "id": "assistant-output",
            "agent": "云宝助手",
            "text": "文档已生成",
            "filesChanged": ["outputs/.~final-report.docx"],
        }
    ]
    save_run_state(state)

    loaded = load_run_state("run_truncated_office_lock_message")

    assert loaded is not None
    assert loaded["messages"][0]["filesChanged"] == [
        "outputs/关于final-report.docx"
    ]


def test_load_legacy_state_adds_safe_structured_task_defaults() -> None:
    state = initial_state("run_legacy_defaults")
    for key in (
        "pending_tool_steps",
        "live_reasoning",
        "agent_todos",
        "agent_goal",
        "question_card",
        "pending_subtasks",
        "bg_jobs",
        "foreground_shell",
        "verification_report",
        "diff_summary",
        "run_stats",
        "awaiting_continue",
    ):
        state.pop(key, None)
    save_run_state(state)

    loaded = load_run_state("run_legacy_defaults")

    assert loaded is not None
    assert loaded["pending_tool_steps"] == []
    assert loaded["live_reasoning"] == ""
    assert loaded["agent_todos"] == []
    assert loaded["agent_goal"] is None
    assert loaded["question_card"] is None
    assert loaded["pending_subtasks"] == []
    assert loaded["bg_jobs"] == []
    assert loaded["foreground_shell"] is None
    assert loaded["verification_report"] is None
    assert loaded["diff_summary"] is None
    assert loaded["run_stats"] == {"tool_steps": 0, "max_steps": 0}
    assert loaded["awaiting_continue"] is False


def test_get_or_create_run_loads_persisted_state() -> None:
    from src.main import _get_or_create_run, _run_states

    state = initial_state("run_resume_api")
    state["messages"] = [
        {"id": "m1", "agent": "User", "avatar": "", "time": "09:00", "text": "history"}
    ]
    save_run_state(state)
    _run_states.clear()

    loaded = _get_or_create_run("run_resume_api")
    assert len(loaded["messages"]) == 1
    assert loaded["messages"][0]["text"] == "history"


def test_get_run_state_http_returns_persisted_messages(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fastapi.testclient import TestClient

    from src.main import _run_states, app

    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    _run_states.clear()

    state = initial_state("run_http_state")
    state["messages"] = [
        {"id": "m1", "agent": "User", "avatar": "", "time": "10:00", "text": "saved"}
    ]
    save_run_state(state)

    response = TestClient(app).get("/api/runs/run_http_state/state")
    assert response.status_code == 200
    body = response.json()
    assert body["state"]["messages"][0]["text"] == "saved"


def test_get_run_state_http_returns_terminal_orchestra_fields(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fastapi.testclient import TestClient

    from src.main import _run_states, app

    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    _run_states.clear()

    state = initial_state("run_http_terminal")
    state["dispatch_log"] = [{"id": "d1", "target": "OpenCode", "task": "Summarize"}]
    state["pty_lanes"] = []
    save_run_state(state)

    response = TestClient(app).get("/api/runs/run_http_terminal/state")
    assert response.status_code == 200
    body = response.json()
    assert len(body["state"]["dispatch_log"]) == 1
    assert body["state"]["dispatch_log"][0]["target"] == "OpenCode"


def test_plain_chat_persists_messages(monkeypatch) -> None:
    from types import SimpleNamespace

    from fastapi.testclient import TestClient

    from src.main import _run_states, app

    class _FakeRouter:
        def resolve_for_model(self, model_id=None):
            from src.llm.router import LLMProviderRouter
            spec = self.get_active_model()
            models = getattr(self, "_models", {spec.id: spec})
            return LLMProviderRouter(_models=models, _active_model_id=spec.id).resolve_for_model(model_id)

        def get_active_model(self) -> SimpleNamespace:
            return ModelSpec(id="test-model", name="Test Model", model_kind="chat", provider_id="custom", api_model="fixture", base_url="https://fixture.invalid", capabilities=("text", "tools"))

        def chat(self, history: list[dict[str, str]]) -> str:
            return f"Echo: {history[-1]['content']}"

    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    _run_states.clear()

    with TestClient(app).websocket_connect("/ws/runs/run_plain_persist") as ws:
        ws.receive_json()
        ws.send_json({"text": "你好"})
        for _ in range(4):
            ws.receive_json()

    reloaded = load_run_state("run_plain_persist")
    assert reloaded is not None
    assert any(message.get("text") == "你好" for message in reloaded["messages"])
    assert any(
        "Echo: 你好" in str(message.get("text")) for message in reloaded["messages"]
    )


def test_persisted_state_preferred_when_disk_has_more_messages() -> None:
    memory = initial_state("run_hydrate")
    memory["status"] = "running"
    memory["messages"] = [
        {"id": "u1", "agent": "User", "avatar": "", "time": "12:00", "text": "hi"},
    ]
    persisted = initial_state("run_hydrate")
    persisted["status"] = "idle"
    persisted["messages"] = [
        {"id": "u1", "agent": "User", "avatar": "", "time": "12:00", "text": "hi"},
        {
            "id": "a1",
            "agent": "Claude",
            "avatar": "",
            "time": "12:01",
            "text": "hello back",
        },
    ]
    assert persisted_state_preferred(persisted, memory) is True


def test_sync_run_state_from_disk_upgrades_stale_memory() -> None:
    memory = initial_state("run_sync")
    memory["status"] = "running"
    memory["messages"] = [
        {"id": "u1", "agent": "User", "avatar": "", "time": "12:00", "text": "hi"},
    ]
    persisted = initial_state("run_sync")
    persisted["status"] = "idle"
    persisted["messages"] = memory["messages"] + [
        {"id": "a1", "agent": "Claude", "avatar": "", "time": "12:01", "text": "done"},
    ]
    save_run_state(persisted)

    synced = sync_run_state_from_disk("run_sync", memory)
    assert synced["status"] == "idle"
    assert len(synced["messages"]) == 2


def test_ws_connect_prefers_persisted_completed_turn() -> None:
    from fastapi.testclient import TestClient

    from src.main import _run_states, app

    _run_states.clear()
    stale = initial_state("run_ws_hydrate")
    stale["status"] = "running"
    stale["messages"] = [
        {"id": "u1", "agent": "User", "avatar": "", "time": "12:00", "text": "hi"},
    ]
    _run_states["run_ws_hydrate"] = stale

    fresh = initial_state("run_ws_hydrate")
    fresh["status"] = "idle"
    fresh["messages"] = stale["messages"] + [
        {
            "id": "a1",
            "agent": "Claude",
            "avatar": "",
            "time": "12:01",
            "text": "background reply",
        },
    ]
    save_run_state(fresh)

    with TestClient(app).websocket_connect("/ws/runs/run_ws_hydrate") as ws:
        envelope = ws.receive_json()

    assert envelope["event"] == "state_patch"
    patch = envelope["data"]["patch"]
    assert patch["status"] == "idle"
    assert any(
        message.get("text") == "background reply" for message in patch["messages"]
    )


def test_cold_load_preserves_owner_receipt_despite_truncated_preview(monkeypatch):
    from src import bg_jobs

    preview = "sh: permission denied" + ("x" * 35)
    monkeypatch.setattr(bg_jobs, "_MAX_OUTPUT_CHARS", len(preview))
    job = bg_jobs.BgJob("run_cold_tail", "bg_tail", "printf example", ".")
    prefix = "普通示例 output prefix "
    job.append_output(prefix + preview)
    job.finish(0)
    record = job.to_dict()
    assert (record["status"], record["output_offset"], record["output"]) == (
        "done", len(prefix.encode()), preview,
    )
    state = initial_state("run_cold_tail")
    state["bg_jobs"] = [record]
    for _ in range(2):
        save_run_state(state)
        state = load_run_state("run_cold_tail")
        assert state["bg_jobs"] == [record]
    state["bg_jobs"] = [{**record, "status": "failed"}]
    save_run_state(state)
    assert load_run_state("run_cold_tail")["bg_jobs"] == [record]


def test_old_synthetic_termination_can_be_reopened_without_a_false_exit():
    state = initial_state("run_old_orphan")
    state["bg_jobs"] = [{
        "id": "bg_abandoned", "command": "sleep 10", "exit_code": -1,
        "status": "failed", "finished_at": None,
        "output": "hello\n[云宝] 上次应用退出后后台命令已终止。",
    }]
    save_run_state(state)
    item = load_run_state("run_old_orphan")["bg_jobs"][0]
    assert (item["status"], item["exit_code"], item["output"]) == ("lost", None, "hello")
