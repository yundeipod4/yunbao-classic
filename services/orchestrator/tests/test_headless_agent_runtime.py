from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient


class _FakeRunner:
    def __init__(self) -> None:
        self.requests = []

    async def run_turn(self, request, _transport):
        from src.run_state_runtime import commit_run_state, get_or_create_run

        self.requests.append(request)
        state = dict(get_or_create_run(request.run_id))
        state["messages"] = [
            {"id": "u1", "agent": "User", "text": request.text},
            {"id": "a1", "agent": "云宝助手", "text": "headless done"},
        ]
        state["status"] = "idle"
        commit_run_state(request.run_id, state)
        return state


@pytest.mark.asyncio
async def test_headless_uses_shared_runner_without_switching_active_workspace(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src import chat_runtime_registry
    from src.headless_agent import run_headless_agent
    from src.workspace import add_workspace, get_workspace

    first = tmp_path / "first"
    second = tmp_path / "second"
    first.mkdir()
    second.mkdir()
    first_entry = add_workspace(str(first))
    second_entry = add_workspace(str(second))
    assert get_workspace() == second_entry
    runner = _FakeRunner()
    monkeypatch.setattr(chat_runtime_registry, "_runner_provider", lambda: runner)

    result = await run_headless_agent(
        prompt="inspect",
        workspace_path=first_entry["workspace_path"],
    )

    assert result.exit_code == 0
    assert result.output == "headless done"
    assert get_workspace() == second_entry
    assert runner.requests[0].text == "inspect"


def test_agent_run_route_rejects_blank_prompt() -> None:
    from src.main import app

    response = TestClient(app).post("/api/agent/run", json={"prompt": "   "})
    assert response.status_code == 400


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["output_limit", "iteration_limit", "tool_failure_fuse", "summary_failed"])
async def test_headless_never_reports_bounded_stop_as_success(tmp_path, monkeypatch, reason):
    from src import main
    from src.chat_runner import ChatExecutionResult
    from src.headless_agent import run_headless_agent
    from src.workspace import add_workspace

    workspace = add_workspace(str(tmp_path))

    async def execute(_request, _state, events):
        await events.run_stats({"stop_reason": reason})
        return ChatExecutionResult(reply_text="work remains", agent_label="Test")

    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    runner = main._create_chat_runner()
    monkeypatch.setattr("src.chat_runtime_registry._runner_provider", lambda: runner)
    result = await run_headless_agent(prompt="synthetic", workspace_path=workspace["workspace_path"])
    assert result.exit_code != 0
    assert result.error["code"] == reason
    assert main._get_or_create_run(result.run_id)["awaiting_continue"]


@pytest.mark.parametrize(
    ("status", "error", "exit_code"),
    [("idle", None, 0), ("failed", {"code": "provider_error", "message": "network stopped"}, 1),
     ("awaiting_human", None, 3)],
)
def test_route_and_schedule_project_same_canonical_receipt(tmp_path, monkeypatch, status, error, exit_code):
    from src.main import app
    from src.scheduled_tasks import _run_due_task
    from src.workspace import add_workspace

    class Runner:
        async def run_turn(self, request, transport):
            if error:
                await transport.error(**error)
            return {"status": status, "messages": [
                {"agent": "User", "text": request.text},
                {"agent": "Test", "contentBlocks": [
                    {"kind": "narration", "text": "working"},
                    {"kind": "answer", "text": "sealed answer"},
                ]},
            ]}

    monkeypatch.setattr("src.chat_runtime_registry._runner_provider", Runner)
    workspace = add_workspace(str(tmp_path))
    args = {"prompt": "synthetic", "workspace_path": workspace["workspace_path"]}
    result = TestClient(app).post("/api/agent/run", json=args).json()
    assert (result["exit_code"], result["output"], result["error"]) == (exit_code, "sealed answer", error)
    event = _run_due_task({**args, "run_agent_turn": True})
    assert event["status"] == {0: "completed", 1: "failed", 3: "awaiting_human"}[exit_code]
    assert event["output"] == "sealed answer"
    assert event["error"] == (error["message"] if error else "")
    assert event["error_code"] == (error["code"] if error else "")


def test_partial_answer_and_provider_failure_reach_cli_separately(tmp_path, monkeypatch, capsys):
    from src import main
    from src.headless_cli import main as cli
    from src.workspace import add_workspace

    workspace = add_workspace(str(tmp_path))

    async def execute(_request, _state, events):
        await events.assistant_delta("已收到的正文")
        raise main.ChatReplyRuntimeError("连接已中断", code="provider_disconnected")

    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    monkeypatch.setattr("src.chat_runtime_registry._runner_provider", main._create_chat_runner)
    assert cli(["-p", "synthetic", "--workspace", workspace["workspace_path"]]) == 1
    captured = capsys.readouterr()
    assert captured.out.strip() == "已收到的正文"
    assert captured.err.strip() == "provider_disconnected: 连接已中断"


def test_standalone_cli_finishes_owned_shell_and_checkpoints_actual_exit(tmp_path, monkeypatch):
    from src import bg_jobs, main
    from src.chat_runner import ChatExecutionResult
    from src.headless_cli import main as cli
    from src.run_state_store import load_run_state
    from src.workspace import add_workspace

    workspace = add_workspace(str(tmp_path))
    started = []

    async def execute(request, _state, events):
        record = bg_jobs.start_job(request.run_id, "sleep 30", str(tmp_path))
        started.append((request.run_id, record["id"]))
        await events.background_job(record)
        return ChatExecutionResult(reply_text="started", agent_label="Fixture")

    monkeypatch.setattr(main, "_execute_chat_runner_turn", execute)
    monkeypatch.setattr("src.chat_runtime_registry._runner_provider", main._create_chat_runner)
    try:
        assert cli(["-p", "synthetic", "--workspace", workspace["workspace_path"]]) == 0
        run_id, job_id = started[0]
        job = bg_jobs._jobs_by_run[run_id][job_id]
        assert job._proc.poll() is not None, "CLI returned leaving a live unowned process"
        stored = load_run_state(run_id)["bg_jobs"][0]
        assert (stored["status"], stored["exit_code"]) == ("killed", job._proc.returncode)
    finally:
        for run_id, job_id in started:
            bg_jobs.kill_job(run_id, job_id)
