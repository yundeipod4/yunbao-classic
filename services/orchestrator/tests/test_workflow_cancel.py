"""Workflow cooperative cancellation (stop during in-flight LangGraph + hybrid shell)."""

import pytest

from src.compiler.compiler import _handle_agent_task
from src.workflow_cancel import WorkflowCancelled, clear_workflow_cancel, is_workflow_cancelled, request_workflow_cancel
from src.workflow_runtime import (
    clear_workflow_step_callback,
    emit_workflow_agent_step,
    register_workflow_step_callback,
)


def test_workflow_cancel_flag_lifecycle() -> None:
    clear_workflow_cancel("run_flag")
    assert not is_workflow_cancelled("run_flag")
    request_workflow_cancel("run_flag")
    assert is_workflow_cancelled("run_flag")
    clear_workflow_cancel("run_flag")
    assert not is_workflow_cancelled("run_flag")


def test_handle_agent_task_raises_when_cancelled() -> None:
    request_workflow_cancel("run_cancel")
    state = {"run_id": "run_cancel", "task_logs": [], "task_messages": [], "node_outputs": {}}
    node = {"id": "n1", "data": {"agent": "Builder", "tool": "clutch"}}
    workflow = {"id": "wf", "nodes": [node], "edges": []}
    try:
        with pytest.raises(WorkflowCancelled):
            _handle_agent_task(state, node, workflow)
    finally:
        clear_workflow_cancel("run_cancel")


def test_emit_workflow_agent_step_skips_when_cancelled() -> None:
    calls: list[dict] = []
    register_workflow_step_callback("run_emit", calls.append)
    try:
        request_workflow_cancel("run_emit")
        emit_workflow_agent_step("run_emit", {"new_messages": [{"id": "m1"}]})
        assert calls == []
    finally:
        clear_workflow_cancel("run_emit")
        clear_workflow_step_callback("run_emit")


def test_stop_workflow_requests_cancel_and_releases_shell(monkeypatch) -> None:
    from fastapi.testclient import TestClient

    from src.main import _commit_run_state, _get_or_create_run, app

    cancelled: list[str] = []
    released: list[str] = []
    monkeypatch.setattr(
        "src.workflow_cancel.request_workflow_cancel",
        lambda run_id: cancelled.append(run_id),
    )
    monkeypatch.setattr(
        "src.main._interrupt_plain_chat_shell",
        lambda run_id: released.append(run_id),
    )

    run_id = "run_stop_workflow"
    _commit_run_state(
        run_id,
        {
            **_get_or_create_run(run_id),
            "workflow_id": "video-production",
            "status": "running",
        },
    )

    client = TestClient(app)
    response = client.post(f"/api/runs/{run_id}/stop")
    assert response.status_code == 200
    assert response.json()["status"] == "refining"
    assert cancelled == [run_id]
    assert released == [run_id]


@pytest.mark.parametrize("with_text", [False, True])
def test_workflow_stop_seals_measurements_before_late_worker_returns(monkeypatch, with_text):
    import threading
    from concurrent.futures import ThreadPoolExecutor
    from copy import deepcopy

    from fastapi.testclient import TestClient
    from src.chat_runner import SynchronousRunnerLifecycle
    from src.llm.context_usage import begin_cli_turn, measure_model_request, measure_transport_attempt
    from src.main import _apply_workflow_step_patch, _commit_run_state, _get_or_create_run, app
    from src.run_state_store import load_run_state
    from src.task_notes_sources import capture_note_diagnostics

    run_id = f"run-workflow-measure-stop-{with_text}"
    ready, release = threading.Event(), threading.Event()
    monkeypatch.setattr("src.main._interrupt_plain_chat_shell", lambda _run: None)
    _commit_run_state(run_id, {
        **_get_or_create_run(run_id), "workflow_id": "fixture", "status": "running",
        "active_agent": "Builder", "active_node_id": "build",
    })
    register_workflow_step_callback(run_id, lambda patch: _apply_workflow_step_patch(run_id, patch))

    def execute_step():
        lifecycle = SynchronousRunnerLifecycle(
            load_run_state(run_id), lambda patch: emit_workflow_agent_step(run_id, patch),
        )
        try:
            if with_text:
                lifecycle.on_text_delta("已有真实输出")
            with measure_model_request("fixture", "model"):
                with measure_transport_attempt("fixture") as attempt:
                    attempt["usage"] = {"inputTokens": 7}
            update = begin_cli_turn("cli-before-stop", "codex")
            update({"outcome": "reported_completed", "usage": {"inputTokens": 9}})
            with measure_model_request("fixture", "model"):
                ready.set()
                assert release.wait(5)
                with measure_transport_attempt("fixture") as attempt:
                    attempt["usage"] = {"inputTokens": 999}
            update({"outcome": "reported_completed", "usage": {"inputTokens": 999}})
            lifecycle.finish_message_fields("迟到回答")
        finally:
            lifecycle.close()

    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(execute_step)
        try:
            assert ready.wait(5)
            assert _get_or_create_run(run_id)["pending_model_requests"]["incomplete"] == 1
            response = TestClient(app).post(f"/api/runs/{run_id}/stop")
            assert response.status_code == 200
            stopped = load_run_state(run_id)
            assert stopped["status"] == "refining"
            assert stopped["pending_model_requests"] is None
            owners = [m for m in stopped["messages"] if m.get("modelRequests")]
            assert len(owners) == 1
            measured = deepcopy(owners[0]["modelRequests"])
            assert measured["requests"][0]["attempts"][0]["usage"] == {"inputTokens": 7}
            assert measured["cliTurns"][0]["usage"] == {"inputTokens": 9}
            assert measured["incomplete"] == 1
            if not with_text:
                assert owners[0]["text"] == ""
                assert not owners[0].get("contentBlocks")
            release.set()
            future.result(timeout=5)
            restored = load_run_state(run_id)
            assert restored["messages"] == stopped["messages"]
            assert restored["pending_model_requests"] is None
            diagnostic = capture_note_diagnostics(restored)
            assert [s.data["modelRequests"] for s in diagnostic.sources
                    if s.data.get("modelRequests")] == [measured]
            # A resumed step gets a fresh capture; it must not replace or
            # count the stopped step's incomplete request as a new success.
            clear_workflow_cancel(run_id)
            resumed = SynchronousRunnerLifecycle(
                restored, lambda patch: emit_workflow_agent_step(run_id, patch),
            )
            with measure_model_request("fixture", "model"):
                pass
            fields = resumed.finish_message_fields("恢复后的真实回答")
            assert fields["modelRequests"]["incomplete"] == 0
            assert len(fields["modelRequests"]["requests"]) == 1
            assert fields["modelRequests"]["requests"][0]["id"] != measured["requests"][0]["id"]
            _apply_workflow_step_patch(run_id, {
                **resumed.reset_state_patch(),
                "new_messages": [{"id": "resumed-step", "agent": "Builder", "text": "恢复后的真实回答",
                                  "timestamp": "2026-09-20T00:00:00Z", **fields}],
            })
            after_resume = load_run_state(run_id)
            assert after_resume["messages"][:len(stopped["messages"])] == stopped["messages"]
            assert after_resume["pending_model_requests"] is None
        finally:
            release.set()
            clear_workflow_step_callback(run_id)
            clear_workflow_cancel(run_id)
