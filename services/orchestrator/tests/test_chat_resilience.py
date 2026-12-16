"""对话韧性：空回复兜底（T3）+ 错误友好化（T4），修"无响应/结束不了"。"""

from __future__ import annotations

import asyncio
import os
import shlex
import signal
import sys
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from src.main import (
    ChatReplyRuntimeError,
    _ensure_visible_reply,
    _friendly_error_reply,
    _llm_chat_reply,
)
from src.state import initial_state


@pytest.mark.asyncio
async def test_output_limit_keeps_typed_continue_cause_through_chat_wrapper(monkeypatch):
    from src import main
    from src.llm.http_complete import LLMOutputLimitError

    async def reply(*args, **kwargs):
        raise LLMOutputLimitError("片段", has_tool_calls=False)

    monkeypatch.setattr(main, "_llm_chat_reply_impl", reply)
    with pytest.raises(ChatReplyRuntimeError) as caught:
        await _llm_chat_reply(initial_state("limit"), "continue", None, run_id="limit")
    assert caught.value.code == "output_limit"
    assert "继续" in str(caught.value)
    assert "换个说法" not in str(caught.value)


@pytest.mark.asyncio
@pytest.mark.parametrize("measured", [None, 0, 12])
async def test_current_context_preserves_zero_and_estimates_only_missing(monkeypatch, measured):
    from src import main
    from src.chat_runner import ChatTurnRequest
    from src.llm.context_usage import (
        estimate_context_tokens, stash_run_context, stash_run_window,
    )

    run_id = "current-context-fact"
    state = initial_state(run_id)
    state["messages"] = [{"agent": "user", "text": "question"}]

    async def reply(*args, **kwargs):
        stash_run_context(run_id, measured)
        stash_run_window(run_id, 4096)
        return ("test", "test", "answer", [], None, None, [], None, None, False)

    monkeypatch.setattr("src.agent_storage.get_agent_by_id", lambda _: None)
    monkeypatch.setattr(main, "_plain_chat_system_suffix", AsyncMock(return_value=""))
    monkeypatch.setattr(main, "_llm_chat_reply", reply)
    result = await main._execute_chat_runner_turn(
        ChatTurnRequest(run_id=run_id, text="question"), state, AsyncMock(),
    )
    expected = measured if measured is not None else estimate_context_tokens(["question", "answer"])
    assert result.state_patch["context_used"] == expected
    assert result.state_patch["context_window"] == 4096


@pytest.mark.asyncio
@pytest.mark.parametrize("transferred", [False, True])
@pytest.mark.parametrize("resistant", [False, True])
async def test_cancelled_reply_stops_only_its_foreground_process_tree(
    monkeypatch, tmp_path, transferred, resistant,
):
    from src import main
    from src.chat_runner import ChatTurnRequest
    from src.foreground_shell import (
        clear_foreground,
        start_foreground,
        transfer_to_background,
    )

    run_id = "stop-real-foreground"
    started = asyncio.Event()
    commands = []
    child_pid = None
    # Both the shell and its child inherit the output pipe. Closing the reader
    # proves Stop did not merely kill the shell while leaving its child alive.
    child_code = "import os, signal, time; "
    if resistant:
        child_code += "signal.signal(signal.SIGTERM, signal.SIG_IGN); "
    child_code += "print('ready', flush=True); "
    if resistant:
        child_code += "os.close(1); os.close(2); "
    child_code += "time.sleep(30)"
    child_script = (
        "import subprocess, sys, time; "
        f"p = subprocess.Popen([sys.executable, '-u', '-c', {child_code!r}], stdout=subprocess.PIPE); "
        "p.stdout.readline(); print(p.pid, flush=True); time.sleep(30)"
    )
    command = f"{shlex.quote(sys.executable)} -u -c {shlex.quote(child_script)}"

    async def execute(*_args, **_kwargs):
        commands.append(start_foreground(run_id, command, str(tmp_path)))
        started.set()
        await asyncio.Event().wait()

    monkeypatch.setattr("src.main._llm_chat_reply_impl", execute)
    other = start_foreground("other-stop-run", "exec sleep 30", str(tmp_path))
    main._run_states[run_id] = initial_state(run_id)
    runner = main._get_chat_runner()
    reply = asyncio.create_task(runner.run_turn(
        ChatTurnRequest(run_id=run_id, text="run"), AsyncMock(),
    ))
    try:
        await asyncio.wait_for(started.wait(), timeout=2)
        foreground = commands[0]
        for _ in range(100):
            prefix = foreground.output_so_far().strip()
            if prefix:
                child_pid = int(prefix)
                break
            await asyncio.sleep(0.01)
        assert child_pid is not None
        if transferred:
            assert transfer_to_background(run_id) is not None
        await runner.stop(run_id)
        await reply
        assert other.proc.poll() is None, "Stop must not touch another run"
        if transferred:
            assert foreground.proc.poll() is None, "A transferred job has its own stop control"
        else:
            assert foreground.proc.poll() is not None, "Stop must terminate the actual command"
            assert foreground._reader_done.wait(1), "The shell child must also terminate"
            # EOF alone is not proof: a resistant child can close its output
            # while continuing to execute after the parent accepts SIGTERM.
            import subprocess

            for _ in range(100):
                state = subprocess.run(["/bin/ps", "-p", str(child_pid), "-o", "stat="],
                                       capture_output=True, text=True, check=False).stdout.strip()
                if not state or state.startswith("Z"):
                    break
                await asyncio.sleep(0.01)
            assert not state or state.startswith("Z"), "Child must not remain executing"
    finally:
        reply.cancel()
        await asyncio.gather(reply, return_exceptions=True)
        # Exact test-created processes only, including RED-path child cleanup.
        if child_pid is not None:
            try:
                os.kill(child_pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        for foreground in [*commands, other]:
            if foreground.proc.poll() is None:
                foreground.proc.kill()
            foreground.proc.wait(timeout=2)
            foreground._reader_done.wait(1)
            clear_foreground(foreground.run_id)


@pytest.mark.asyncio
async def test_stop_cleanup_failure_is_reported_and_can_retry(monkeypatch):
    import httpx

    from src import main
    from src.chat_runner import ChatTurnRequest

    run_id = "stop-cleanup-failed"
    entered = asyncio.Event()
    executions = []
    next_turn = None

    async def execute(*_args, **_kwargs):
        executions.append(_args[1])
        entered.set()
        await asyncio.Event().wait()

    def fail(_run_id):
        raise PermissionError("Cannot terminate command")

    monkeypatch.setattr(main, "_llm_chat_reply_impl", execute)
    monkeypatch.setattr("src.foreground_shell.stop_foreground", fail)
    main._run_states[run_id] = initial_state(run_id)
    runner = main._get_chat_runner()
    turn = asyncio.create_task(runner.run_turn(ChatTurnRequest(run_id=run_id, text="run"), AsyncMock()))
    try:
        await asyncio.wait_for(entered.wait(), 1)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main.app, raise_app_exceptions=False), base_url="http://test",
        ) as http:
            response = await http.post(f"/api/runs/{run_id}/stop")
            assert response.status_code == 500
            assert response.json()["detail"]["code"] == "run_stop_failed"
            assert "Cannot terminate command" in response.json()["detail"]["message"]
            assert main._run_states[run_id]["status"] != "idle"
            next_turn = asyncio.create_task(runner.run_turn(
                ChatTurnRequest(run_id=run_id, text="next", client_message_id="after-failed-stop"), AsyncMock(),
            ))
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            assert executions == ["run"], "Failed cleanup must retain ownership until a successful retry"
            assert next_turn.done()
            await runner.resolve_approval(
                run_id, AsyncMock(), decision="approve", instructions="", pending={},
            )
            monkeypatch.setattr("src.foreground_shell.stop_foreground", lambda _run_id: None)
            response = await http.post(f"/api/runs/{run_id}/stop")
            assert response.status_code == 200
            assert main._run_states[run_id]["status"] == "idle"
            assert main._run_states[run_id]["pending_chat_queue"][0]["client_message_id"] == "after-failed-stop"
    finally:
        turn.cancel()
        if next_turn is not None:
            next_turn.cancel()
        await asyncio.gather(turn, *([next_turn] if next_turn else []), return_exceptions=True)


def test_ensure_visible_reply_rejects_empty_provider_output() -> None:
    with pytest.raises(ChatReplyRuntimeError):
        _ensure_visible_reply("")
    with pytest.raises(ChatReplyRuntimeError):
        _ensure_visible_reply("   ")


def test_ensure_visible_reply_keeps_real_text() -> None:
    assert _ensure_visible_reply("这是一条正常回复") == "这是一条正常回复"


def test_friendly_error_api_key() -> None:
    msg = _friendly_error_reply(RuntimeError("No API key configured for provider 'custom'"))
    assert "API Key" in msg and "配置" in msg
    # 不把原始技术堆栈直接甩给用户
    assert "RuntimeError" not in msg


@pytest.mark.parametrize("detail", [
    "无法访问配置的模型 (opencode)",
    "Cannot reach the configured model",
    "invalid api_key field in request payload",
])
def test_unknown_failure_does_not_blame_credentials_or_request_rephrasing(detail):
    msg = _friendly_error_reply(RuntimeError(detail))
    assert "API Key" not in msg
    assert "换个说法" not in msg
    assert detail in msg


@pytest.mark.parametrize("detail", [
    "通过 Claude CLI 执行任务失败：Invalid API key",
    "Failed to execute task via Codex CLI: Request timed out",
])
def test_cli_failure_keeps_its_execution_route_instead_of_http_model_advice(detail):
    msg = _friendly_error_reply(RuntimeError(detail))
    assert "CLI" in msg
    assert "设置 → 模型" not in msg
    assert "通常" not in msg
    assert "换个说法" not in msg


def test_gateway_failure_does_not_claim_unobserved_retries():
    msg = _friendly_error_reply(RuntimeError("HTTP 503 Service Unavailable"))
    assert "网关" in msg
    assert "自动重试" not in msg


@pytest.mark.parametrize("detail", ["HTTP 401 Unauthorized", "invalid API key"])
def test_explicit_authentication_failure_still_has_specific_guidance(detail):
    msg = _friendly_error_reply(RuntimeError(detail))
    assert "身份认证" in msg
    assert "凭据" in msg
    assert "原因尚未确认" not in msg


def test_friendly_error_timeout() -> None:
    msg = _friendly_error_reply(Exception("Request timed out after 120s"))
    assert "超时" in msg


def test_friendly_error_rate_limit() -> None:
    msg = _friendly_error_reply(Exception("HTTP 429 rate limit exceeded"))
    assert "限流" in msg or "频繁" in msg


def test_friendly_error_precharge_quota_is_not_retry_advice() -> None:
    msg = _friendly_error_reply(
        RuntimeError(
            'LLM API error 403: {"error":{"message":"预扣费额度失败",'
            '"code":"insufficient_user_quota"}}'
        )
    )
    assert "预扣额度超过当前 API 钱包" in msg
    assert "API Key 本身有效" in msg
    assert "换个说法" not in msg
    assert "再发一次" not in msg


def test_friendly_error_generic_truncates() -> None:
    msg = _friendly_error_reply(Exception("boom " * 200))
    assert "boom" in msg  # 保留部分原文帮助定位
    assert len(msg) < 400  # 但截断，不刷屏


@pytest.mark.asyncio
async def test_followup_request_reaches_engine_with_recent_execution_evidence(monkeypatch):
    from copy import deepcopy

    state = initial_state("resume-evidence")
    state["messages"] = [
        {"id": "u-first", "agent": "User", "text": "验证构建"},
        {"id": "a-partial", "agent": "Assistant", "text": "总结失败，尚未完成", "toolSteps": [
            {"id": "build-checked", "tool": "run_terminal_cmd", "status": "failed",
             "title": "Run build", "detail": "missing module fixture-package"}]},
        {"id": "u-resume", "agent": "User", "text": "接着修，不要从头开始"},
    ]
    original = deepcopy(state["messages"])
    requests = []

    def execute(**kwargs):
        requests.append(kwargs)
        return SimpleNamespace(output="从模块缺失处继续", engine="fixture", logs=[],
                               context_tokens=None, cli_session_id=None, raw_output=None,
                               output_events=[], shell_recovered=False)

    monkeypatch.setattr("src.engine_router.route_engine", execute)
    await _llm_chat_reply(state, "接着修，不要从头开始")
    assert len(requests) == 1
    history = requests[0]["history"]
    assert "missing module fixture-package" in str(history)
    assert "build-checked" in str(history)
    assert history[-1]["content"] == "接着修，不要从头开始"
    assert all("tool_calls" not in item for item in history)
    assert state["messages"] == original


@pytest.mark.asyncio
async def test_llm_chat_reply_raises_typed_failure_instead_of_error_bubble(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail_route(**_kwargs):
        raise RuntimeError("provider unavailable")

    monkeypatch.setattr("src.engine_router.route_engine", fail_route)

    with pytest.raises(ChatReplyRuntimeError) as caught:
        await _llm_chat_reply(initial_state("provider-failure"), "hello")

    assert caught.value.code == "chat_reply_failed"
    assert "provider unavailable" in str(caught.value)


@pytest.mark.asyncio
@pytest.mark.parametrize("late_result", ["text", "tool", "silent-tool", "pretool"])
async def test_cancelled_reply_thread_cannot_emit_or_execute_late_model_result(monkeypatch, late_result):
    from src import mcp_react

    entered = threading.Event()
    release = threading.Event()
    exited = threading.Event()
    tool_calls = []
    events = []
    real_react = mcp_react.run_mcp_react_loop

    def provider_chat(_self, _messages, **kwargs):
        if late_result != "pretool":
            entered.set()
            assert release.wait(3)
        if late_result == "text":
            kwargs["on_text_delta"]("停止后迟到的正文")
            return "停止后迟到的正文"
        return {"role": "assistant", "content": None, "tool_calls": [{
            "id": "late-command", "type": "function", "function": {
                "name": "clutch-tools__run_terminal_cmd", "arguments": '{"command":"printf late"}',
            },
        }]}

    def tracked_react(**kwargs):
        try:
            return real_react(**kwargs)
        finally:
            exited.set()

    def execute_tool(**kwargs):
        tool_calls.append(kwargs["func_name"])
        return "written"

    def slow_pretool(*_args):
        entered.set()
        assert release.wait(3)
        return SimpleNamespace(allowed=True)

    async def emit(kind, payload):
        events.append((kind, payload))

    monkeypatch.setattr("src.llm.router.LLMProviderRouter.chat", provider_chat)
    monkeypatch.setattr("src.preferences_storage.load_permission_mode", lambda: "full")
    monkeypatch.setattr(mcp_react, "run_mcp_react_loop", tracked_react)
    if late_result == "pretool":
        monkeypatch.setattr("src.tool_hooks.evaluate_pretool", slow_pretool)
        monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *args, **_kwargs: tool_calls.append(args) or "written")
    else:
        monkeypatch.setattr(mcp_react, "_execute_tool_call", execute_tool)
    request = asyncio.create_task(_llm_chat_reply(
        initial_state("cancel-thread"), "停止测试",
        emit_lifecycle=None if late_result == "silent-tool" else emit,
        mcp_resume={"servers": [{"id": "clutch-tools", "virtual": True}], "chat_messages": [{"role": "user", "content": "写文件"}]},
    ))
    try:
        assert await asyncio.to_thread(entered.wait, 2)
        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await request
        before = list(events)
        release.set()
        assert await asyncio.to_thread(exited.wait, 2)
        await asyncio.sleep(0)  # flush already scheduled lifecycle callbacks
        assert tool_calls == [], "cancelled model output must not launch a write or another tool"
        assert events == before, "late producer callbacks must not resurrect cancelled UI facts"
    finally:
        release.set()
        if not request.done():
            request.cancel()
            with pytest.raises(asyncio.CancelledError):
                await request
