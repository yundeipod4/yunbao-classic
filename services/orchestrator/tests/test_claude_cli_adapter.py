"""Tests for the Claude CLI adapter."""

from __future__ import annotations

import pytest
import json
from src.adapters.claude_cli_adapter import chat_claude_cli
from src.adapters.cli_adapter import CliResult
from src.llm.context_usage import capture_model_requests


def test_claude_subprocess_protocol_keeps_answer_and_measurements_separate(monkeypatch) -> None:
    logs = []
    payloads = [
        {"type": "system", "subtype": "init", "private_config": "do-not-log"},
        {"type": "assistant", "message": {
            "id": "msg-main", "model": "sample-model", "usage": {"input_tokens": 7},
            "content": [{"type": "text", "text": "main answer"}],
        }},
        {"type": "assistant", "parent_tool_use_id": "child", "message": {
            "id": "msg-child", "usage": {"input_tokens": 100},
            "content": [{"type": "text", "text": "child answer"}],
        }},
        {"type": "result", "subtype": "success", "result": "main answer",
         "usage": {"input_tokens": 7, "output_tokens": 2},
         "modelUsage": {"sample-model": {"inputTokens": 107, "outputTokens": 3}}},
    ]

    def fake_process(cmd, **kwargs):
        assert "--dangerously-skip-permissions" not in cmd
        assert cmd[cmd.index("--output-format") + 1] == "stream-json"
        assert "--verbose" in cmd
        assert "--include-partial-messages" in cmd
        lines = [json.dumps(item) for item in payloads]
        for line in lines:
            kwargs["on_line"]("stdout", line)
        # EOF without newline is still a complete final pipe line.
        return CliResult(cmd, 0, "\n".join(lines), "")

    monkeypatch.setattr("src.adapters.claude_cli_adapter.run_cli", fake_process)
    with capture_model_requests(purpose="chat") as measured:
        answer = chat_claude_cli("question\nnext line", dangerously_skip_permissions=False,
                                 on_log=logs.append)
    assert answer == "main answer"
    turn = measured["cliTurns"][0]
    assert turn["engine"] == "claude"
    assert turn["usage"] == {"inputTokens": 7, "outputTokens": 2}
    assert turn["inputMessages"]["items"][0]["messageId"] == "msg-main"
    assert len(turn["inputMessages"]["items"]) == 1
    assert turn["modelUsage"]["items"][0]["usage"]["inputTokens"] == 107
    assert not any("private_config" in line or "child answer" in line for line in logs)
    assert measured["requests"] == []


def test_chat_claude_cli_args(monkeypatch) -> None:
    called_cmd = None
    called_cwd = None
    called_timeout = None

    def fake_run_cli(
        cmd: list[str],
        *,
        cwd: str | None = None,
        timeout: float = 30.0,
        on_line=None,
    ) -> CliResult:
        nonlocal called_cmd, called_cwd, called_timeout
        called_cmd = cmd
        called_cwd = cwd
        called_timeout = timeout
        return CliResult(command=cmd, exit_code=0, stdout="Mocked response", stderr="")

    monkeypatch.setattr("src.adapters.claude_cli_adapter.run_cli", fake_run_cli)

    res = chat_claude_cli(
        prompt="hello world",
        cwd="/tmp/fake",
        system_prompt="strict auditor",
        dangerously_skip_permissions=True,
        allowed_tools=["git *", "edit"],
        timeout=10.0,
    )

    assert res == "Mocked response"
    assert called_cmd == [
        "claude",
        "--dangerously-skip-permissions",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--allowed-tools",
        "git *,edit",
        "-p",
        "hello world",
        "--append-system-prompt",
        "strict auditor",
    ]
    assert called_cwd == "/tmp/fake"
    assert called_timeout == 10.0


def test_chat_claude_cli_session_id(monkeypatch) -> None:
    called_cmd = None

    def fake_run_cli(
        cmd: list[str],
        *,
        cwd: str | None = None,
        timeout: float = 30.0,
        on_line=None,
    ) -> CliResult:
        nonlocal called_cmd
        called_cmd = cmd
        return CliResult(command=cmd, exit_code=0, stdout="session created", stderr="")

    monkeypatch.setattr("src.adapters.claude_cli_adapter.run_cli", fake_run_cli)

    res = chat_claude_cli(
        prompt="first turn",
        session_id="550e8400-e29b-41d4-a716-446655440000",
    )
    assert res == "session created"
    assert called_cmd == [
        "claude",
        "--dangerously-skip-permissions",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--session-id",
        "550e8400-e29b-41d4-a716-446655440000",
        "-p",
        "first turn",
    ]


def test_chat_claude_cli_resume(monkeypatch) -> None:
    called_cmd = None

    def fake_run_cli(
        cmd: list[str],
        *,
        cwd: str | None = None,
        timeout: float = 30.0,
        on_line=None,
    ) -> CliResult:
        nonlocal called_cmd
        called_cmd = cmd
        return CliResult(command=cmd, exit_code=0, stdout="resumed", stderr="")

    monkeypatch.setattr("src.adapters.claude_cli_adapter.run_cli", fake_run_cli)

    res = chat_claude_cli(
        prompt="follow up",
        resume_session_id="550e8400-e29b-41d4-a716-446655440000",
    )
    assert res == "resumed"
    assert called_cmd == [
        "claude",
        "--dangerously-skip-permissions",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--resume",
        "550e8400-e29b-41d4-a716-446655440000",
        "-p",
        "follow up",
    ]


def test_chat_claude_cli_streams_via_on_log(monkeypatch) -> None:
    streamed: list[str] = []

    def fake_run_cli(
        cmd: list[str],
        *,
        cwd: str | None = None,
        timeout: float = 30.0,
        on_line=None,
    ) -> CliResult:
        assert on_line is not None
        on_line("stdout", "chunk-a")
        on_line("stderr", "warn")
        return CliResult(command=cmd, exit_code=0, stdout="chunk-a", stderr="warn")

    monkeypatch.setattr("src.adapters.claude_cli_adapter.run_cli", fake_run_cli)

    res = chat_claude_cli(prompt="stream me", on_log=streamed.append)

    assert res == "chunk-a"
    assert any("[CLAUDE CLI] Executing" in line for line in streamed)
    assert "[CLAUDE CLI] chunk-a" in streamed
    assert "[CLAUDE CLI stderr] warn" in streamed
    assert any("Exit code 0" in line for line in streamed)
