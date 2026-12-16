"""SHELL_EXEC: run claude -p inside a long-lived ShellSession bash PTY."""

from __future__ import annotations

import json
import re
import shlex
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from src.adapters.cli_adapter import (
    format_cli_issue_for_user,
    is_cli_auth_issue,
    is_rivet_binary,
    rivet_path_export_prefix,
)
from src.claude_hybrid_output_parser import (
    ClaudeHybridOutputParser,
    extract_claude_stream_json_tool_steps,
    extract_cli_issue_message,
    extract_codex_assistant_output,
    extract_codex_jsonl_reasoning,
    extract_codex_jsonl_tool_steps,
    extract_streaming_cli_output,
    marker_completed_in_output,
    normalize_cli_turn_usage,
    parse_hybrid_claude_output,
    strip_ansi,
    _erase_backspaces,
    _extract_assistant_lines,
    _strip_shell_preamble,
)
from src.hybrid_audit_log import (
    HybridTurnResult,
    append_hybrid_turn_audit,
    build_turn_audit_line,
    summarize_shell_command,
)
from src.shell_session import (
    ShellSession,
    ShellSessionError,
    read_until_marker,
    write_line,
)
from src.terminal_cli_catalog import CLAUDE_STREAM_JSON_ARGS

_INTERACTIVE_RE = re.compile(r"\b(vim|nano|less|more|top|htop|ssh)\b", re.I)

_HYBRID_AGENT_TYPES: dict[str, str] = {
    "agy": "antigravity-cli",
    "antigravity": "antigravity-cli",
    "claude": "claude-cli",
    "codex": "codex-cli",
    "aider": "aider-cli",
}


class InteractiveCommandBlocked(ShellSessionError):
    pass


@dataclass(frozen=True)
class ShellExecResult:
    stdout: str
    logs: list[str]
    cli_session_id: str | None
    raw_output: str | None = None
    output_events: list[dict[str, object]] | None = None


class _HybridAssistantDeltaProjector:
    """PTY chunks -> one append-only assistant delta stream for the Runner."""

    def __init__(
        self,
        *,
        marker: str,
        system_prompt: str | None,
        user_prompt: str | None,
        use_codex_parser: bool,
        use_claude_stream_parser: bool,
        on_text_delta: Callable[[str], None] | None,
        on_reasoning_delta: Callable[[str], None] | None,
        on_tool_step: Callable[[dict[str, object]], None] | None,
        on_cli_usage: Callable[[dict | None], None] | None = None,
    ) -> None:
        self._marker = marker
        self._system_prompt = system_prompt
        self._user_prompt = user_prompt
        self._use_codex_parser = use_codex_parser
        self._use_claude_stream_parser = use_claude_stream_parser
        self._on_text_delta = on_text_delta
        self._on_reasoning_delta = on_reasoning_delta
        self._on_tool_step = on_tool_step
        self._on_cli_usage = on_cli_usage
        self._raw = ""
        self._emitted = ""
        self._emitted_reasoning = ""
        self._emitted_tool_steps: dict[str, dict[str, object]] = {}
        self._structured_line_buffer = ""
        self._structured_jsonl = ""
        self._codex_text_item_ids: set[str] = set()
        self._codex_message_count = 0
        self._claude_stream_text_message_ids: set[str] = set()
        self._claude_fallback_text_message_ids: set[str] = set()

    def feed(self, chunk: str) -> None:
        self._raw += chunk
        if self._use_codex_parser or self._use_claude_stream_parser:
            self._feed_structured_lines(chunk)
            if self._structured_jsonl:
                return
        visible = extract_streaming_cli_output(
            self._raw,
            marker=self._marker,
            system_prompt=self._system_prompt,
            user_prompt=self._user_prompt,
            use_codex_parser=self._use_codex_parser,
            use_claude_stream_parser=self._use_claude_stream_parser,
        )
        self._append_text_if_monotonic(visible)

    def finish(self, assistant: str) -> None:
        if (
            assistant
            and (self._use_codex_parser or self._use_claude_stream_parser)
            and self._emitted
            and not self._emitted.endswith(assistant)
        ):
            prefix = "\n\n" if self._use_codex_parser else ""
            self._append_text_if_monotonic(f"{self._emitted}{prefix}{assistant}")
            return
        self._append_text_if_monotonic(assistant)

    def _feed_structured_lines(self, chunk: str) -> None:
        normalized = _erase_backspaces(strip_ansi(chunk)).replace("\r", "")
        self._structured_line_buffer += normalized
        lines = self._structured_line_buffer.split("\n")
        self._structured_line_buffer = lines.pop()
        for line in lines:
            clean = line.strip()
            if not clean.startswith("{"):
                continue
            try:
                payload = json.loads(clean)
            except json.JSONDecodeError:
                continue
            if not isinstance(payload, dict):
                continue
            if self._on_cli_usage is not None:
                self._on_cli_usage(normalize_cli_turn_usage(
                    payload, engine="codex" if self._use_codex_parser else "claude",
                ))
            self._structured_jsonl += f"{clean}\n"
            if self._use_codex_parser:
                self._project_codex_payload(payload)
            elif self._use_claude_stream_parser:
                self._project_claude_payload(payload)

    def _project_codex_payload(self, payload: dict[str, object]) -> None:
        event_type = str(payload.get("type") or "")
        item = payload.get("item")
        if isinstance(item, dict):
            item_type = str(item.get("type") or "")
            item_id = str(item.get("id") or "")
            if event_type == "item.completed" and item_type == "agent_message":
                body = str(item.get("text") or "").strip()
                if body and item_id not in self._codex_text_item_ids:
                    self._codex_text_item_ids.add(item_id)
                    prefix = "\n\n" if self._codex_message_count else ""
                    self._codex_message_count += 1
                    self._append_text_if_monotonic(f"{self._emitted}{prefix}{body}")
                return
            if item_type == "reasoning" and self._on_reasoning_delta is not None:
                reasoning = extract_codex_jsonl_reasoning(self._structured_jsonl)
                if reasoning is not None:
                    self._append_reasoning_if_monotonic(reasoning)
                return
        if event_type in {
            "item.started",
            "item.updated",
            "item.completed",
            "turn.completed",
            "turn.failed",
            "error",
        }:
            self._project_tool_steps(
                extract_codex_jsonl_tool_steps(self._structured_jsonl)
            )

    def _project_claude_payload(self, payload: dict[str, object]) -> None:
        event_type = str(payload.get("type") or "")
        parent_tool_id = payload.get("parent_tool_use_id")
        if event_type == "stream_event" and isinstance(payload.get("event"), dict):
            if parent_tool_id not in (None, ""):
                return
            event = payload["event"]
            delta = event.get("delta")
            if event.get("type") == "content_block_delta" and isinstance(delta, dict):
                delta_type = str(delta.get("type") or "")
                if delta_type == "text_delta":
                    text_delta = str(delta.get("text") or "")
                    if text_delta:
                        message_id = str(payload.get("uuid") or "")
                        if message_id:
                            self._claude_stream_text_message_ids.add(message_id)
                        self._append_text_if_monotonic(f"{self._emitted}{text_delta}")
                    return
                if delta_type == "thinking_delta":
                    reasoning_delta = str(delta.get("thinking") or "")
                    if reasoning_delta:
                        self._append_reasoning_if_monotonic(
                            f"{self._emitted_reasoning}{reasoning_delta}"
                        )
                    return
            self._project_tool_steps(
                extract_claude_stream_json_tool_steps(self._structured_jsonl)
            )
            return
        if event_type == "assistant" and isinstance(payload.get("message"), dict):
            if parent_tool_id not in (None, ""):
                return
            message_id = str(payload.get("uuid") or "")
            message = payload["message"]
            content = message.get("content")
            if (
                isinstance(content, list)
                and message_id not in self._claude_stream_text_message_ids
                and message_id not in self._claude_fallback_text_message_ids
            ):
                body = "".join(
                    str(block.get("text") or "")
                    for block in content
                    if isinstance(block, dict) and block.get("type") == "text"
                )
                if body:
                    self._claude_fallback_text_message_ids.add(message_id)
                    self._append_text_if_monotonic(f"{self._emitted}{body}")
            self._project_tool_steps(
                extract_claude_stream_json_tool_steps(self._structured_jsonl)
            )
            return
        if event_type in {"user", "result"}:
            self._project_tool_steps(
                extract_claude_stream_json_tool_steps(self._structured_jsonl)
            )

    def _project_tool_steps(self, steps: list[dict[str, object]]) -> None:
        if self._on_tool_step is None:
            return
        for step in steps:
            step_id = str(step.get("id") or "")
            if not step_id or self._emitted_tool_steps.get(step_id) == step:
                continue
            projected = dict(step)
            self._emitted_tool_steps[step_id] = projected
            self._on_tool_step(projected)

    def _append_text_if_monotonic(self, cumulative: str) -> None:
        if self._on_text_delta is None:
            return
        if not cumulative or cumulative == self._emitted:
            return
        if not cumulative.startswith(self._emitted):
            return
        delta = cumulative[len(self._emitted) :]
        if delta:
            self._on_text_delta(delta)
            self._emitted = cumulative

    def _append_reasoning_if_monotonic(self, cumulative: str) -> None:
        if self._on_reasoning_delta is None:
            return
        if not cumulative or cumulative == self._emitted_reasoning:
            return
        if not cumulative.startswith(self._emitted_reasoning):
            return
        delta = cumulative[len(self._emitted_reasoning) :]
        if delta:
            self._on_reasoning_delta(delta)
            self._emitted_reasoning = cumulative


def _shell_quote(value: str) -> str:
    return "'" + value.replace("'", "'\"'\"'") + "'"


def _shell_command_token(binary: str) -> str:
    token = binary.strip()
    drive_match = re.match(r"^([A-Za-z]):[\\/](.*)$", token)
    if drive_match:
        drive = drive_match.group(1).lower()
        rest = drive_match.group(2).replace("\\", "/")
        token = f"/{drive}/{rest}"
    elif "\\" in token:
        token = token.replace("\\", "/")
    if re.search(r"[\s'\"$`;&|()<>]", token):
        return _shell_quote(token)
    return token


def assert_no_interactive_command(text: str) -> None:
    if _INTERACTIVE_RE.search(text):
        raise InteractiveCommandBlocked("interactive shell command blocked in hybrid mode")


def extract_claude_output(plain: str, *, marker: str) -> str:
    return parse_hybrid_claude_output(plain, marker=marker)


def _is_codex_binary(binary: str) -> bool:
    name = binary.replace("\\", "/").rsplit("/", 1)[-1].lower()
    return name in {"codex", "codex.exe"}


def _build_claude_shell_cmd(
    *,
    claude_binary: str,
    prompt: str,
    marker: str,
    session_id: str | None,
    resume_session_id: str | None,
    system_prompt: str | None = None,
) -> str:
    claude_args: list[str] = [f"{_shell_command_token(claude_binary)} -p \"$CLUTCH_P\""]
    if resume_session_id:
        claude_args.append(f"--resume {resume_session_id}")
    elif session_id:
        claude_args.append(f"--session-id {session_id}")
    if system_prompt:
        claude_args.append(f"--append-system-prompt {_shell_quote(system_prompt)}")
    claude_args.extend(CLAUDE_STREAM_JSON_ARGS)
    claude_line = " ".join(claude_args)
    return (
        f"CLUTCH_P={_shell_quote(prompt)}; "
        f"{claude_line}; "
        f"echo {marker}"
    )


def _build_agy_shell_cmd(
    *,
    agy_binary: str,
    prompt: str,
    marker: str,
    conversation_id: str | None,
    system_prompt: str | None = None,
) -> str:
    effective = prompt
    if system_prompt:
        effective = f"{system_prompt}\n\nUser Request:\n{prompt}"
    agy_args: list[str] = [f"{_shell_command_token(agy_binary)} -p \"$CLUTCH_P\""]
    if conversation_id:
        agy_args.append(f"--conversation {conversation_id}")
    agy_args.append("--dangerously-skip-permissions")
    agy_line = " ".join(agy_args)
    return (
        f"CLUTCH_P={_shell_quote(effective)}; "
        f"{agy_line}; "
        f"echo {marker}"
    )


def _record_hybrid_turn_audit(
    session: ShellSession,
    *,
    agent: str,
    turn_id: str,
    marker: str,
    cmd: str,
    duration_ms: int,
    result: HybridTurnResult,
    cli_session_id: str | None,
    message: str,
) -> None:
    append_hybrid_turn_audit(
        build_turn_audit_line(
            run_id=session.run_id,
            turn_id=turn_id,
            marker=marker,
            duration_ms=duration_ms,
            result=result,
            cli_session_id=cli_session_id,
            agent=agent,
            command_summary=summarize_shell_command(cmd) if cmd else "",
            node_id=session.owner_node_id,
            message=message,
        )
    )


def _execute_hybrid_turn(
    session: ShellSession,
    *,
    agent: str,
    cmd: str,
    marker: str,
    turn_id: str,
    timeout_s: float,
    system_prompt: str | None,
    user_prompt: str | None = None,
    cli_session_id: str | None,
    on_lock_wait: Callable[[], None] | None = None,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
    on_tool_step: Callable[[dict[str, object]], None] | None = None,
    use_codex_parser: bool = False,
    use_claude_stream_parser: bool = False,
) -> ShellExecResult:
    import os

    def _run_turn() -> ShellExecResult:
        from src.llm.context_usage import begin_cli_turn

        run_id = session.run_id
        start = time.monotonic()
        result: HybridTurnResult = "error"
        message = ""
        on_cli_usage = begin_cli_turn(
            turn_id, "codex" if use_codex_parser else "claude",
        ) if use_codex_parser or use_claude_stream_parser else None
        projector = (
            _HybridAssistantDeltaProjector(
                marker=marker,
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                use_codex_parser=use_codex_parser,
                use_claude_stream_parser=use_claude_stream_parser,
                on_text_delta=on_text_delta,
                on_reasoning_delta=on_reasoning_delta,
                on_tool_step=on_tool_step,
                on_cli_usage=on_cli_usage,
            )
            if (
                on_text_delta is not None
                or on_reasoning_delta is not None
                or on_tool_step is not None
                or on_cli_usage is not None
            )
            else None
        )

        def finish_stream(text: str) -> str:
            if projector is not None:
                projector.finish(text)
            return text

        try:
            write_line(session.master_fd, cmd)
            if projector is None:
                raw = read_until_marker(
                    session.master_fd,
                    marker,
                    max_wait_s=timeout_s,
                )
            else:
                raw = read_until_marker(
                    session.master_fd,
                    marker,
                    max_wait_s=timeout_s,
                    on_chunk=projector.feed,
                )
            if not marker_completed_in_output(raw, marker):
                result = "timeout"
                message = f"hybrid {agent} turn timed out waiting for marker {marker}"
                raise ShellSessionError(message)
            if use_codex_parser:
                assistant = extract_codex_assistant_output(raw, marker=marker)
                if assistant:
                    result = "ok"
                    message = f"hybrid {agent} turn ok marker={marker}"
                    return ShellExecResult(
                        stdout=finish_stream(assistant),
                        logs=[f"[HYBRID] {agent} exec in shell session {run_id}"],
                        cli_session_id=cli_session_id,
                        raw_output=raw,
                        output_events=[
                            {"type": "assistant", "visible": True, "content": assistant},
                        ],
                    )
            parsed = ClaudeHybridOutputParser().parse_structured(
                raw,
                marker=marker,
                shell_command=cmd,
                system_prompt=system_prompt,
                user_prompt=user_prompt,
            )
            issue = extract_cli_issue_message(raw)
            if issue and is_cli_auth_issue(issue):
                formatted = format_cli_issue_for_user(
                    issue,
                    agent_type=_HYBRID_AGENT_TYPES.get(agent),
                )
                result = "ok"
                message = f"hybrid {agent} turn surfaced cli auth marker={marker}"
                return ShellExecResult(
                    stdout=finish_stream(formatted),
                    logs=[f"[HYBRID] {agent} exec in shell session {run_id}"],
                    cli_session_id=cli_session_id,
                    raw_output=raw,
                    output_events=[
                        {"type": "assistant", "visible": True, "content": formatted},
                    ],
                )
            if not parsed.assistant:
                if issue:
                    formatted = format_cli_issue_for_user(
                        issue,
                        agent_type=_HYBRID_AGENT_TYPES.get(agent),
                    )
                    result = "ok"
                    message = f"hybrid {agent} turn surfaced cli issue marker={marker}"
                    return ShellExecResult(
                        stdout=finish_stream(formatted),
                        logs=[f"[HYBRID] {agent} exec in shell session {run_id}"],
                        cli_session_id=cli_session_id,
                        raw_output=raw,
                        output_events=[
                            {"type": "assistant", "visible": True, "content": formatted},
                        ],
                    )
                fallback = _extract_assistant_lines(
                    _strip_shell_preamble(
                        _erase_backspaces(strip_ansi(raw)).replace("\r", ""),
                        marker=marker,
                    )
                )
                if fallback:
                    result = "ok"
                    message = f"hybrid {agent} turn ok (fallback parse) marker={marker}"
                    return ShellExecResult(
                        stdout=finish_stream(fallback),
                        logs=[f"[HYBRID] {agent} exec in shell session {run_id}"],
                        cli_session_id=cli_session_id,
                        raw_output=raw,
                        output_events=[
                            {"type": "assistant", "visible": True, "content": fallback},
                        ],
                    )
                result = "empty"
                message = f"hybrid {agent} turn produced empty stdout"
                from src.adapters.cli_adapter import format_cli_empty_output_message

                empty_msg = format_cli_empty_output_message(_HYBRID_AGENT_TYPES.get(agent))
                return ShellExecResult(
                    stdout=finish_stream(empty_msg),
                    logs=[f"[HYBRID] {agent} exec in shell session {run_id}", f"[HYBRID] {message}"],
                    cli_session_id=cli_session_id,
                    raw_output=raw,
                    output_events=[
                        {"type": "assistant", "visible": True, "content": empty_msg},
                    ],
                )
            result = "ok"
            message = f"hybrid {agent} turn ok marker={marker}"
            return ShellExecResult(
                stdout=finish_stream(parsed.assistant),
                logs=[f"[HYBRID] {agent} exec in shell session {run_id}"],
                cli_session_id=cli_session_id,
                raw_output=parsed.raw,
                output_events=parsed.output_event_dicts(),
            )
        except ShellSessionError as exc:
            if result == "error":
                lowered = str(exc).lower()
                if "timed out" in lowered:
                    result = "timeout"
                elif "empty stdout" in lowered:
                    result = "empty"
            message = str(exc)
            raise
        except Exception as exc:
            message = str(exc)
            raise
        finally:
            duration_ms = int((time.monotonic() - start) * 1000)
            _record_hybrid_turn_audit(
                session,
                agent=agent,
                turn_id=turn_id,
                marker=marker,
                cmd=cmd,
                duration_ms=duration_ms,
                result=result,
                cli_session_id=cli_session_id,
                message=message or f"hybrid {agent} turn {result}",
            )

    if os.environ.get("CLUTCH_E2E_FAKE_HYBRID") == "1":
        return _run_turn()

    from src.workspace_cli_lock import workspace_cli_turn

    with workspace_cli_turn(
        session.workspace_path,
        timeout_s=timeout_s,
        on_waiting=on_lock_wait,
    ):
        return _run_turn()


def _build_generic_cli_shell_cmd(
    *,
    binary: str,
    prompt: str,
    marker: str,
    new_session_id: str | None = None,
    resume_session_id: str | None = None,
    system_prompt: str | None = None,
    conversation_mode: str = "separate",
    extra_args: list[str] | None = None,
    prepend_system_prompt: bool = False,
    prompt_flag: str = "-p",
    supports_append_system_prompt: bool = True,
    close_stdin: bool = False,
) -> str:
    effective = prompt
    if system_prompt and prepend_system_prompt:
        effective = f"{system_prompt}\n\nUser Request:\n{prompt}"

    parts: list[str] = [_shell_command_token(binary)]
    if extra_args:
        parts.extend(shlex.quote(arg) for arg in extra_args)

    if conversation_mode == "resume_or_new":
        if resume_session_id:
            parts.append(f"--conversation {resume_session_id}")
    elif conversation_mode == "separate":
        if new_session_id:
            parts.append(f"--session-id {new_session_id}")
        elif resume_session_id:
            parts.append(f"--resume {resume_session_id}")
    elif conversation_mode == "none":
        if resume_session_id:
            parts.append(f"--conversation {resume_session_id}")

    if prompt_flag:
        parts.append(f'{prompt_flag} "$CLUTCH_P"')
    else:
        parts.append('"$CLUTCH_P"')

    if not prepend_system_prompt and system_prompt and supports_append_system_prompt:
        parts.append(f"--append-system-prompt {_shell_quote(system_prompt)}")

    line = " ".join(parts)
    if close_stdin:
        line = f"{line} </dev/null"
    rivet_prefix = ""
    if is_rivet_binary(binary):
        rivet_prefix = f"{rivet_path_export_prefix(binary)}RIVET_FORCE_RECOVERY_CLI=1; "
    return (
        f"{rivet_prefix}"
        f"CLUTCH_P={_shell_quote(effective)}; "
        f"{line}; "
        f"echo {marker}"
    )


# Interactive bash PTY treats embedded newlines as multiple submissions; claude -p then
# never reaches the completion marker (see Flow step-2 Scriptwriter with upstream JSON).
HYBRID_PTY_MULTILINE_LINE_THRESHOLD = 10


def hybrid_pty_shell_command_risky(
    *,
    agent_type: str,
    binary: str,
    prompt: str,
    system_prompt: str | None = None,
    conversation_mode: str = "separate",
    extra_args: list[str] | None = None,
    prepend_system_prompt: bool = False,
    prompt_flag: str = "-p",
    supports_append_system_prompt: bool = True,
    close_stdin: bool = False,
) -> bool:
    """True when a hybrid shell line is too multiline for reliable PTY capture."""
    if agent_type.replace("-cli", "") != "claude":
        return False
    cmd = _build_generic_cli_shell_cmd(
        binary=binary,
        prompt=prompt,
        marker="__CLUTCH_PROBE__",
        new_session_id="probe",
        system_prompt=system_prompt,
        conversation_mode=conversation_mode,
        extra_args=extra_args,
        prepend_system_prompt=prepend_system_prompt,
        prompt_flag=prompt_flag,
        supports_append_system_prompt=supports_append_system_prompt,
        close_stdin=close_stdin,
    )
    return cmd.count("\n") > HYBRID_PTY_MULTILINE_LINE_THRESHOLD


def run_generic_cli_turn(
    session: ShellSession,
    *,
    agent_type: str,
    prompt: str,
    binary: str,
    timeout_s: float,
    conversation_mode: str,
    extra_args: list[str] | None = None,
    prepend_system_prompt: bool = False,
    cli_session_id: str | None = None,
    resume_session_id: str | None = None,
    new_session_id: str | None = None,
    context_prefix: str | None = None,
    system_prompt: str | None = None,
    on_lock_wait: Callable[[], None] | None = None,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
    on_tool_step: Callable[[dict[str, object]], None] | None = None,
    prompt_flag: str = "-p",
    supports_append_system_prompt: bool = True,
    close_stdin: bool = False,
) -> ShellExecResult:
    import os

    effective_prompt = prompt
    if context_prefix:
        effective_prompt = f"{context_prefix.strip()}\n\n{prompt}"

    if os.environ.get("CLUTCH_E2E_FAKE_HYBRID") == "1":
        delay = float(os.environ.get("CLUTCH_E2E_FAKE_HYBRID_DELAY", "0.15"))
        if delay > 0:
            time.sleep(delay)
        sid = new_session_id or resume_session_id or cli_session_id or uuid.uuid4().hex
        reply = f"E2E hybrid ({session.run_id}): {effective_prompt.strip()[:120]}"
        if on_text_delta is not None:
            on_text_delta(reply)
        return ShellExecResult(
            stdout=reply,
            logs=[f"[HYBRID] e2e-fake {agent_type} turn in shell session {session.run_id}"],
            cli_session_id=sid,
            raw_output=f"CLUTCH_P={_shell_quote(effective_prompt[:40])}; {binary} {prompt_flag} (e2e-fake)",
            output_events=[
                {"type": "shell_echo", "visible": False, "content": f"{binary} {prompt_flag} (e2e-fake)"},
                {"type": "assistant", "visible": True, "content": reply},
            ],
        )

    turn_id = uuid.uuid4().hex[:8]
    try:
        assert_no_interactive_command(prompt)
    except InteractiveCommandBlocked as exc:
        _record_hybrid_turn_audit(
            session,
            agent=agent_type,
            turn_id=turn_id,
            marker="",
            cmd="",
            duration_ms=0,
            result="blocked",
            cli_session_id=new_session_id or resume_session_id or cli_session_id,
            message=str(exc),
        )
        raise

    session.ensure_workspace_cwd()
    marker = f"__CLUTCH_DONE_{turn_id}__"

    cmd = _build_generic_cli_shell_cmd(
        binary=binary,
        prompt=effective_prompt,
        marker=marker,
        new_session_id=new_session_id,
        resume_session_id=resume_session_id or cli_session_id,
        system_prompt=system_prompt,
        conversation_mode=conversation_mode,
        extra_args=extra_args,
        prepend_system_prompt=prepend_system_prompt,
        prompt_flag=prompt_flag,
        supports_append_system_prompt=supports_append_system_prompt,
        close_stdin=close_stdin,
    )
    conv_id = new_session_id or resume_session_id or cli_session_id

    turn = _execute_hybrid_turn(
        session,
        agent=agent_type,  # type: ignore
        cmd=cmd,
        marker=marker,
        turn_id=turn_id,
        timeout_s=timeout_s,
        system_prompt=system_prompt,
        user_prompt=effective_prompt,
        cli_session_id=conv_id,
        on_lock_wait=on_lock_wait,
        on_text_delta=on_text_delta,
        on_reasoning_delta=on_reasoning_delta,
        on_tool_step=on_tool_step,
        use_codex_parser=_is_codex_binary(binary),
        use_claude_stream_parser=agent_type.replace("-cli", "") == "claude",
    )
    return ShellExecResult(
        stdout=turn.stdout,
        logs=turn.logs,
        cli_session_id=conv_id,
        raw_output=turn.raw_output,
        output_events=turn.output_events,
    )


def run_agy_turn(
    session: ShellSession,
    *,
    prompt: str,
    agy_binary: str,
    timeout_s: float,
    cli_session_id: str | None = None,
    resume_session_id: str | None = None,
    new_session_id: str | None = None,
    context_prefix: str | None = None,
    system_prompt: str | None = None,
    on_lock_wait: Callable[[], None] | None = None,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
    on_tool_step: Callable[[dict[str, object]], None] | None = None,
) -> ShellExecResult:
    return run_generic_cli_turn(
        session,
        agent_type="agy",
        prompt=prompt,
        binary=agy_binary,
        timeout_s=timeout_s,
        conversation_mode="none",
        extra_args=["--dangerously-skip-permissions"],
        prepend_system_prompt=False,
        cli_session_id=cli_session_id,
        resume_session_id=resume_session_id,
        new_session_id=new_session_id,
        context_prefix=context_prefix,
        system_prompt=system_prompt,
        on_lock_wait=on_lock_wait,
        on_text_delta=on_text_delta,
        on_reasoning_delta=on_reasoning_delta,
        on_tool_step=on_tool_step,
    )


def run_claude_turn(
    session: ShellSession,
    *,
    prompt: str,
    claude_binary: str,
    timeout_s: float,
    cli_session_id: str | None = None,
    resume_session_id: str | None = None,
    new_session_id: str | None = None,
    context_prefix: str | None = None,
    system_prompt: str | None = None,
    on_lock_wait: Callable[[], None] | None = None,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
    on_tool_step: Callable[[dict[str, object]], None] | None = None,
) -> ShellExecResult:
    return run_generic_cli_turn(
        session,
        agent_type="claude",
        prompt=prompt,
        binary=claude_binary,
        timeout_s=timeout_s,
        conversation_mode="separate",
        extra_args=list(CLAUDE_STREAM_JSON_ARGS),
        prepend_system_prompt=False,
        cli_session_id=cli_session_id,
        resume_session_id=resume_session_id,
        new_session_id=new_session_id,
        context_prefix=context_prefix,
        system_prompt=system_prompt,
        on_lock_wait=on_lock_wait,
        on_text_delta=on_text_delta,
        on_reasoning_delta=on_reasoning_delta,
        on_tool_step=on_tool_step,
    )
