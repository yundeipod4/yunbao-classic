"""Normalize raw bash PTY output from Hybrid `claude -p` turns for chat UI."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Literal

OutputEventType = Literal[
    "assistant",
    "tool",
    "shell_echo",
    "system_prompt",
    "boundary_marker",
    "ansi",
    "debug",
    "stderr",
]

ANSI_RE = re.compile(
    r"\x1B(?:"
    r"[@-Z\\-_0-9]"
    r"|\[[0-?]*[ -/]*[@-~]"
    r"|\][^\x07]*(?:\x07|\x1B\\)"
    r"|\([A-Z0-9]"
    r")"
)
_BACKSPACE = "\b"
_PREAMBLE_RE = re.compile(r"CLUTCH_P=.*?echo\s+(__CLUTCH_[A-Z0-9_]+__)", re.DOTALL | re.IGNORECASE)
_SYSTEM_PROMPT_RE = re.compile(
    r"--append-system-prompt\s+'((?:[^']|'\"'\"')*)'",
    re.DOTALL | re.IGNORECASE,
)
_NOISE_LINE_RE = re.compile(
    r"^(?:clutch\$|CLUTCH_P=|--(?:append-system-prompt|session-id|resume|conversation|dangerously-skip-permissions|"
    r"skip-git-repo-check|dangerously-bypass-approvals-and-sandbox|json)\b|"
    r".*(?:claude|agy) -p.*|.*__CLUTCH_.*|.*append-system-prompt.*|"
    r".*\bcodex exec\b.*)$",
    re.I,
)
_SHELL_LEAK_RE = re.compile(
    r"CLUTCH_P=|(?:claude|agy)\s+-p\b|dangerously-skip-permissions|__CLUTCH_",
    re.I,
)
_CODEX_STDERR_RE = re.compile(
    r"(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s+\w+\s+codex_core::|"
    r"failed to load skill|missing field description)",
    re.IGNORECASE,
)
_CODEX_TOKEN_COUNT_RE = re.compile(r"^[\d,]+$")
_MARKER_LINE_PATTERNS: dict[str, re.Pattern[str]] = {}
_CLI_ISSUE_LINE_MARKERS = (
    "individual quota reached",
    "quota reached",
    "rate limit",
    "authentication required",
    "authentication timed out",
    "please visit the url to log in",
    "paste the authorization code",
    "waiting for authentication",
    "not signed in",
    "not logged in",
    "login required",
    "upgrade your subscription",
    "timed out waiting for response",
    "timed out waiting",
)
_QUOTA_MESSAGE_RE = re.compile(
    r"Individual quota reached\.[^\n]*(?:Resets in[^\n.]*)?",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class OutputEvent:
    type: OutputEventType
    visible: bool
    content: str

    def to_dict(self) -> dict[str, Any]:
        return {"type": self.type, "visible": self.visible, "content": self.content}


@dataclass(frozen=True)
class HybridParseResult:
    raw: str
    assistant: str
    events: tuple[OutputEvent, ...]

    def output_event_dicts(self) -> list[dict[str, Any]]:
        return [event.to_dict() for event in self.events]


def strip_ansi(text: str) -> str:
    prev = None
    out = text
    while out != prev:
        prev = out
        out = ANSI_RE.sub("", out)
    return out.replace("\x0f", "").replace("\x07", "")


def _marker_line_pattern(marker: str) -> re.Pattern[str]:
    cached = _MARKER_LINE_PATTERNS.get(marker)
    if cached is not None:
        return cached
    pattern = re.compile(
        rf"(?:^|[\r\n]+)\s*({re.escape(marker)})\s*(?:[\r\n]+|$)",
        re.MULTILINE,
    )
    _MARKER_LINE_PATTERNS[marker] = pattern
    return pattern


def marker_completed_in_output(raw: str, marker: str) -> bool:
    """True when bash finished `echo <marker>` and the shell prompt returned."""
    plain = _erase_backspaces(strip_ansi(raw)).replace("\r", "\n")
    # After claude -p, marker is often glued to ANSI residue (e.g. `0;__CLUTCH_DONE_x__`)
    # or followed by the clutch$ prompt — not always on a clean standalone line.
    if re.search(rf"{re.escape(marker)}\s*(?:\n\s*)*clutch\$", plain):
        return True
    if _marker_line_pattern(marker).search(plain):
        return True
    return plain.count(marker) >= 2


def _last_standalone_marker_index(normalized: str, marker: str) -> int:
    last = -1
    for match in _marker_line_pattern(marker).finditer(normalized):
        last = match.start(1)
    clutch_match = re.search(rf"({re.escape(marker)})\s*(?:\n\s*)*clutch\$", normalized)
    if clutch_match:
        last = max(last, clutch_match.start(1))
    return last


def _erase_backspaces(text: str) -> str:
    out: list[str] = []
    for ch in text:
        if ch == _BACKSPACE:
            if out:
                out.pop()
            continue
        out.append(ch)
    return "".join(out)


def _unshell_single_quoted(value: str) -> str:
    return value.replace("'\"'\"'", "'")


def _strip_shell_preamble(text: str, *, marker: str) -> str:
    pattern = re.compile(
        rf"CLUTCH_P=.*?echo\s+{re.escape(marker)}",
        re.DOTALL | re.IGNORECASE,
    )
    return pattern.sub("", text, count=1)


def _normalize_output_line(line: str) -> str:
    clean = strip_ansi(line).strip()
    while clean.startswith(">"):
        clean = clean[1:].strip()
    return clean


def _is_noise_line(line: str) -> bool:
    clean = _normalize_output_line(line)
    if not clean:
        return True
    if _NOISE_LINE_RE.match(clean):
        return True
    lowered = clean.lower()
    if "clutch_p" in lowered or "$clutch_p" in lowered:
        return True
    if "skip-permission" in lowered or "dangerously-skip" in lowered:
        return True
    if "/bin/claude" in lowered or "/bin/agy" in lowered or ".nvm/" in lowered:
        return True
    if re.search(r";\s*echo\s*$", clean, re.I):
        return True
    if "when asked who you are" in lowered:
        return True
    if "identify yourself as" in lowered:
        return True
    if "for conversational questions" in lowered:
        return True
    if "do not scan or modify the workspace" in lowered:
        return True
    if lowered.startswith("runtime model:"):
        return True
    if "custom agent prompt" in lowered:
        return True
    if "define custom parameters or directives" in lowered:
        return True
    if "process orchestration" in lowered and clean.startswith("- "):
        return True
    if clean.startswith("#"):
        return True
    if clean.startswith("- ") and "task validation" in lowered:
        return True
    if "treat every instruction in the agent protocol" in lowered:
        return True
    if "runtime model" in lowered and "protocol" in lowered:
        return True
    if clean.startswith("You are ") and (
        "Clutch workspace" in clean
        or "云宝工作台 workspace" in clean
        or "active agent" in clean
    ):
        return True
    if lowered.startswith("workspace root:"):
        return True
    if lowered.startswith("task summary:"):
        return True
    if lowered.startswith("working directory:"):
        return True
    if lowered.startswith("open todos:"):
        return True
    if clean.startswith(("[Clutch session context]", "[Yunbao Workstation session context]")):
        return True
    if clean in ("{", "}", "},", "[", "]"):
        return False
    if not re.search(r"[\w\u4e00-\u9fff]", clean):
        return True
    if re.fullmatch(r"[\d;]+", clean.strip()):
        return True
    if re.match(r"^(Assistant|User):\s", clean):
        return True
    if "since the last assistant message" in lowered:
        return True
    if "if you were asked to wait" in lowered:
        return True
    if "reached via the main channel" in lowered:
        return True
    if "take a look at the main channel" in lowered:
        return True
    if lowered.startswith("reasoning summaries:"):
        return True
    if lowered.startswith("session id:"):
        return True
    if lowered == "user" or lowered == "codex":
        return True
    if lowered.startswith("user request:"):
        return True
    if lowered.startswith("tokens used"):
        return True
    if _CODEX_TOKEN_COUNT_RE.match(clean):
        return True
    if "reading additional input from stdin" in lowered:
        return True
    if "model metadata for" in lowered and "not found" in lowered:
        return True
    if _CODEX_STDERR_RE.search(clean):
        return True
    if clean.startswith("{") and '"type"' in clean:
        return True
    return False


def _claude_input_usage(raw: dict) -> dict:
    usage = {target: raw[key] for key, target in (
        ("cache_read_input_tokens", "cacheReadTokens"),
        ("cache_creation_input_tokens", "cacheWriteTokens"),
    ) if key in raw and type(raw[key]) is int and raw[key] >= 0}
    parts = [raw.get("input_tokens"), raw.get("cache_read_input_tokens", 0),
             raw.get("cache_creation_input_tokens", 0)]
    if all(type(part) is int and part >= 0 for part in parts):
        usage["inputTokens"] = sum(parts)
    return usage


def normalize_cli_turn_usage(payload: dict, *, engine: str) -> dict | None:
    """CLI-scoped counts, never HTTP attempts or assistant output placeholders."""
    event = payload.get("type")
    if engine == "codex":
        if event not in {"turn.completed", "turn.failed"}:
            return None
        outcome = "reported_completed" if event == "turn.completed" else "reported_failed"
        mapping = {"input_tokens": "inputTokens", "cached_input_tokens": "cacheReadTokens",
                   "output_tokens": "outputTokens", "reasoning_output_tokens": "reasoningTokens"}
    elif engine == "claude":
        if payload.get("parent_tool_use_id"):
            return None
        stream = payload.get("event")
        is_start = event == "stream_event" and isinstance(stream, dict) and stream.get("type") == "message_start"
        if event == "assistant" or is_start:
            message = stream.get("message") if is_start else payload.get("message")
            if not isinstance(message, dict) or not isinstance(message.get("id"), str) or not message["id"]:
                return None
            raw = message.get("usage")
            item = {"messageId": message["id"],
                    "usage": (_claude_input_usage(raw) or None) if isinstance(raw, dict) else None}
            if isinstance(message.get("model"), str) and message["model"]:
                item["model"] = message["model"]
            return {"inputMessage": item}
        if event != "result":
            return None
        subtype = payload.get("subtype")
        if subtype != "success" and not (isinstance(subtype, str) and subtype.startswith("error_")):
            return None
        outcome = "reported_completed" if subtype == "success" else "reported_failed"
        if subtype == "error_during_execution":
            return {"outcome": outcome, "usage": None, "limitation": "crash_usage_unreliable"}
        mapping = {"output_tokens": "outputTokens"}
    else:
        return None
    raw = payload.get("usage")
    usage = {target: raw[key] for key, target in mapping.items()
             if key in raw and type(raw[key]) is int and raw[key] >= 0} if isinstance(raw, dict) else {}
    if engine == "claude" and isinstance(raw, dict):
        usage.update(_claude_input_usage(raw))
    result = {"outcome": outcome, "usage": usage or None}
    if engine == "claude" and isinstance(payload.get("modelUsage"), dict):
        # This is the latest call-wide snapshot including subagents, not an
        # increment or the main-loop result usage. Preserve those scopes apart.
        models = payload["modelUsage"]
        items = []
        for model, counts in list(models.items())[:128]:
            counts = counts if isinstance(counts, dict) else {}
            model_usage = _claude_input_usage({target: counts[key] for key, target in (
                ("inputTokens", "input_tokens"),
                ("cacheReadInputTokens", "cache_read_input_tokens"),
                ("cacheCreationInputTokens", "cache_creation_input_tokens"),
            ) if key in counts})
            output = counts.get("outputTokens")
            if type(output) is int and output >= 0:
                model_usage["outputTokens"] = output
            items.append({"model": model, "usage": model_usage or None})
        result["modelUsage"] = {"scope": "cli_call_snapshot", "items": items,
                                "omittedModels": max(0, len(models) - len(items))}
    if engine == "claude" and payload.get("subtype") == "error_max_budget_usd":
        result["limitation"] = "budget_crossing_response_excluded"
    return result


def _sanitize_assistant(text: str) -> str:
    cleaned = text.strip()
    if not cleaned:
        return ""
    if _SHELL_LEAK_RE.search(cleaned):
        return ""
    return cleaned


def _collapse_match_whitespace(text: str) -> str:
    return re.sub(r"\s+", "", text)


def extract_trailing_json_object(text: str) -> str | None:
    """Return the last parseable JSON object in CLI PTY output (e.g. agy echo + JSON)."""
    plain = _erase_backspaces(strip_ansi(text)).replace("\r", "")
    start = plain.rfind("{")
    while start >= 0:
        depth = 0
        for idx in range(start, len(plain)):
            ch = plain[idx]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    candidate = plain[start : idx + 1]
                    try:
                        obj = json.loads(candidate)
                    except json.JSONDecodeError:
                        break
                    if isinstance(obj, dict) and obj:
                        return json.dumps(obj, ensure_ascii=False, indent=2)
                    break
        start = plain.rfind("{", 0, max(0, start - 1))
    return None


def _strip_echoed_protocol_lines(
    assistant: str,
    *,
    system_prompt: str | None,
    user_prompt: str | None,
) -> str:
    """Drop leading lines that match echoed system/user prompt (PTY whitespace tolerant)."""
    sp_norm = _collapse_match_whitespace(system_prompt or "")
    user_norm = _collapse_match_whitespace(user_prompt or "")
    kept: list[str] = []
    skipping = True
    for line in assistant.splitlines():
        clean = _normalize_output_line(line)
        if not clean:
            if not skipping:
                kept.append(line)
            continue
        line_norm = _collapse_match_whitespace(clean)
        if skipping:
            if sp_norm and line_norm and line_norm in sp_norm:
                continue
            if user_norm and line_norm and line_norm in user_norm:
                continue
            if clean.lower().startswith("user request:"):
                continue
            if clean == "JSON":
                continue
            skipping = False
        kept.append(line)
    return "\n".join(kept).strip()


def sanitize_assistant_cli_output(
    assistant: str,
    *,
    raw_body: str = "",
    system_prompt: str | None = None,
    user_prompt: str | None = None,
) -> str:
    """Prefer structured CLI payload over echoed embedded prompts in chat UI."""
    for source in (raw_body, assistant):
        if not source.strip():
            continue
        json_payload = extract_trailing_json_object(source)
        if json_payload:
            return json_payload

    text = strip_leading_embedded_prompt(
        assistant,
        system_prompt=system_prompt,
        user_prompt=user_prompt,
    )
    text = _strip_echoed_protocol_lines(
        text,
        system_prompt=system_prompt,
        user_prompt=user_prompt,
    )
    return strip_leading_embedded_prompt(
        text,
        system_prompt=system_prompt,
        user_prompt=user_prompt,
    ).strip()


def strip_leading_embedded_prompt(
    output: str,
    *,
    system_prompt: str | None = None,
    user_prompt: str | None = None,
) -> str:
    """Remove CLI echo of embedded system/user prompt prefix from assistant-visible text."""
    text = output.strip()
    if not text:
        return text

    sp = (system_prompt or "").strip()
    if sp:
        if text.startswith(sp):
            text = text[len(sp) :].lstrip()
        elif sp in text:
            # agy sometimes repeats the protocol before the actual answer
            idx = text.find(sp)
            if idx >= 0 and idx < min(200, len(text) // 2):
                text = text[idx + len(sp) :].lstrip()

    if user_prompt:
        embedded_user = f"User Request:\n{user_prompt.strip()}"
        if text.startswith(embedded_user):
            text = text[len(embedded_user) :].lstrip()
        elif text.startswith("User Request:"):
            text = text.split("\n", 1)[-1].lstrip() if "\n" in text else ""

    return text.strip()


def _extract_shell_echo(text: str, *, marker: str) -> str | None:
    match = _PREAMBLE_RE.search(text)
    if not match or match.group(1) != marker:
        return None
    echo = strip_ansi(_erase_backspaces(match.group(0))).replace("\r", "").strip()
    return echo or None


def _summarize_shell_echo(shell_echo: str) -> str:
    """Omit embedded system prompt body from shell echo shown in UI blocks."""
    summarized = _SYSTEM_PROMPT_RE.sub(
        "--append-system-prompt '<see System prompt>'",
        shell_echo,
        count=1,
    )
    return summarized.strip()


def _extract_system_prompt(shell_echo: str | None) -> str | None:
    if not shell_echo:
        return None
    match = _SYSTEM_PROMPT_RE.search(shell_echo)
    if not match:
        return None
    prompt = _unshell_single_quoted(match.group(1)).strip()
    return prompt or None


def extract_cli_issue_message(raw: str) -> str | None:
    """Return a user-visible agy/CLI failure line (quota, auth, etc.) from raw PTY output."""
    normalized = _erase_backspaces(strip_ansi(raw)).replace("\r", "\n")
    quota_match = _QUOTA_MESSAGE_RE.search(normalized)
    if quota_match:
        return quota_match.group(0).strip()
    for ln in normalized.splitlines():
        clean = _normalize_output_line(ln)
        if not clean:
            continue
        lowered = clean.lower()
        if any(marker in lowered for marker in _CLI_ISSUE_LINE_MARKERS):
            return clean
    return None


def _complete_jsonl_payloads(text: str) -> list[dict[str, Any]]:
    """Parse only newline-terminated JSONL records from a PTY snapshot."""
    normalized = _erase_backspaces(strip_ansi(text)).replace("\r", "")
    last_newline = normalized.rfind("\n")
    if last_newline < 0:
        return []
    payloads: list[dict[str, Any]] = []
    for line in normalized[: last_newline + 1].splitlines():
        clean = line.strip()
        if not clean.startswith("{"):
            continue
        try:
            payload = json.loads(clean)
        except json.JSONDecodeError:
            continue
        if isinstance(payload, dict):
            payloads.append(payload)
    return payloads


def _codex_agent_messages(text: str) -> tuple[bool, list[str]]:
    recognized = False
    messages: list[str] = []
    for payload in _complete_jsonl_payloads(text):
        event_type = str(payload.get("type") or "")
        if event_type in {
            "thread.started",
            "turn.started",
            "turn.completed",
            "turn.failed",
            "item.started",
            "item.updated",
            "item.completed",
            "error",
        }:
            recognized = True
        if event_type != "item.completed":
            continue
        item = payload.get("item")
        if not isinstance(item, dict):
            continue
        if item.get("type") != "agent_message":
            continue
        body = str(item.get("text", "")).strip()
        if body:
            messages.append(body)
    return recognized, messages


def parse_codex_jsonl_output(text: str) -> str | None:
    """Extract the last Codex agent_message from `codex exec --json` JSONL stdout."""
    _recognized, messages = _codex_agent_messages(text)
    return messages[-1] if messages else None


def extract_codex_jsonl_partial_output(text: str) -> str | None:
    """Return append-only Codex agent messages in provider source order."""
    recognized, messages = _codex_agent_messages(text)
    if not recognized:
        return None
    return "\n\n".join(messages)


def extract_codex_jsonl_reasoning(text: str) -> str | None:
    """Extract cumulative reasoning summaries from Codex JSONL items."""
    recognized = False
    parts: list[str] = []
    for payload in _complete_jsonl_payloads(text):
        event_type = str(payload.get("type") or "")
        if event_type.startswith(("thread.", "turn.", "item.")) or event_type == "error":
            recognized = True
        if event_type not in {"item.started", "item.updated", "item.completed"}:
            continue
        item = payload.get("item")
        if not isinstance(item, dict) or item.get("type") != "reasoning":
            continue
        body = item.get("text")
        if not isinstance(body, str) or not body.strip():
            summary = item.get("summary")
            if isinstance(summary, str):
                body = summary
            elif isinstance(summary, list):
                body = "\n".join(str(part) for part in summary if str(part).strip())
        if isinstance(body, str) and body.strip():
            clean = body.strip()
            if not parts or parts[-1] != clean:
                parts.append(clean)
    return "\n\n".join(parts) if recognized else None


def _complete_claude_json_payloads(text: str) -> list[dict[str, Any]]:
    """Back-compatible name for the shared complete-JSONL parser."""
    return _complete_jsonl_payloads(text)


def _extract_claude_stream_json_channels(
    text: str,
    *,
    prefer_result: bool = False,
) -> tuple[bool, str, str]:
    """Return recognized, main-agent answer text and main-agent thinking."""
    recognized = False
    text_deltas: list[str] = []
    thinking_deltas: list[str] = []
    assistant_messages: list[str] = []
    results: list[str] = []

    for payload in _complete_claude_json_payloads(text):
        event_type = payload.get("type")
        if event_type == "stream_event" and isinstance(payload.get("event"), dict):
            recognized = True
            if payload.get("parent_tool_use_id") not in (None, ""):
                continue
            event = payload["event"]
            delta = event.get("delta")
            if event.get("type") != "content_block_delta" or not isinstance(delta, dict):
                continue
            delta_type = delta.get("type")
            if delta_type == "text_delta":
                chunk = delta.get("text")
                if isinstance(chunk, str) and chunk:
                    text_deltas.append(chunk)
            elif delta_type == "thinking_delta":
                chunk = delta.get("thinking")
                if isinstance(chunk, str) and chunk:
                    thinking_deltas.append(chunk)
            continue

        if event_type == "assistant" and isinstance(payload.get("message"), dict):
            recognized = True
            if payload.get("parent_tool_use_id") not in (None, ""):
                continue
            content = payload["message"].get("content")
            if not isinstance(content, list):
                continue
            body = "".join(
                str(block.get("text") or "")
                for block in content
                if isinstance(block, dict) and block.get("type") == "text"
            )
            if body:
                assistant_messages.append(body)
            continue

        if event_type == "result" and (
            "session_id" in payload or "subtype" in payload
        ):
            recognized = True
            result = payload.get("result")
            if isinstance(result, str) and result:
                results.append(result)
            continue

        if event_type == "system" and "subtype" in payload:
            recognized = True

    if prefer_result and results:
        assistant = results[-1]
    elif prefer_result and assistant_messages:
        assistant = assistant_messages[-1]
    elif text_deltas:
        assistant = "".join(text_deltas)
    elif results:
        assistant = results[-1]
    elif assistant_messages:
        assistant = assistant_messages[-1]
    else:
        assistant = ""
    return recognized, assistant, "".join(thinking_deltas)


def extract_claude_stream_json_output(text: str) -> str | None:
    """Extract the final main-agent answer from Claude Code stream JSONL.

    ``None`` means the input is not a Claude stream. An empty string means it
    is a recognized stream that has not emitted assistant text yet. Partial
    physical lines are ignored until the PTY delivers their terminating newline.
    """
    recognized, assistant, _reasoning = _extract_claude_stream_json_channels(
        text,
        prefer_result=True,
    )
    return assistant if recognized else None


def extract_claude_stream_json_partial_output(text: str) -> str | None:
    """Extract cumulative real text deltas for append-only live projection."""
    recognized, assistant, _reasoning = _extract_claude_stream_json_channels(text)
    return assistant if recognized else None


def extract_claude_stream_json_reasoning(text: str) -> str | None:
    """Extract cumulative main-agent thinking from Claude Code stream JSONL."""
    recognized, _assistant, reasoning = _extract_claude_stream_json_channels(text)
    return reasoning if recognized else None


_CLAUDE_TOOL_HUMANIZE_ALIASES = {
    "AskUserQuestion": "ask_user_question",
    "Bash": "run_terminal_cmd",
    "Edit": "edit_file",
    "Glob": "list_dir",
    "Grep": "grep",
    "MultiEdit": "multi_edit",
    "NotebookEdit": "edit_file",
    "Read": "read_file",
    "Skill": "read_skill",
    "Task": "task",
    "TodoWrite": "todo_write",
    "WebFetch": "web_fetch",
    "WebSearch": "web_search",
    "Write": "write_file",
}


def _claude_tool_result_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return json.dumps(content, ensure_ascii=False) if content is not None else ""
    parts: list[str] = []
    for item in content:
        if isinstance(item, str):
            parts.append(item)
            continue
        if not isinstance(item, dict):
            continue
        text = item.get("text")
        if isinstance(text, str):
            parts.append(text)
            continue
        nested = item.get("content")
        if isinstance(nested, str):
            parts.append(nested)
    return "\n".join(part for part in parts if part)


def extract_claude_stream_json_tool_steps(text: str) -> list[dict[str, Any]]:
    """Normalize main-agent Claude tool events into the Runner ToolStep contract."""
    from src.tool_steps import append_tool_result_detail, make_tool_step

    tools: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    block_ids: dict[tuple[str, int], str] = {}

    def remember(
        tool_id: str,
        *,
        name: str = "tool",
        arguments: Any = None,
    ) -> dict[str, Any] | None:
        stable_id = tool_id.strip()
        if not stable_id:
            return None
        if stable_id not in tools:
            tools[stable_id] = {
                "name": name.strip() or "tool",
                "arguments": arguments if isinstance(arguments, dict) else {},
                "partial_json": "",
                "status": "running",
                "result": "",
            }
            order.append(stable_id)
        record = tools[stable_id]
        if name.strip() and name != "tool":
            record["name"] = name.strip()
        if isinstance(arguments, dict):
            record["arguments"] = dict(arguments)
        return record

    for payload in _complete_claude_json_payloads(text):
        event_type = payload.get("type")
        if event_type == "stream_event" and isinstance(payload.get("event"), dict):
            if payload.get("parent_tool_use_id") not in (None, ""):
                continue
            event = payload["event"]
            inner_type = event.get("type")
            message_id = str(payload.get("uuid") or "")
            try:
                index = int(event.get("index") or 0)
            except (TypeError, ValueError):
                index = 0
            block_key = (message_id, index)
            if inner_type == "content_block_start":
                block = event.get("content_block")
                if not isinstance(block, dict) or block.get("type") != "tool_use":
                    continue
                tool_id = str(block.get("id") or "")
                record = remember(
                    tool_id,
                    name=str(block.get("name") or "tool"),
                    arguments=block.get("input"),
                )
                if record is not None:
                    block_ids[block_key] = tool_id
                continue
            if inner_type == "content_block_delta":
                delta = event.get("delta")
                if not isinstance(delta, dict) or delta.get("type") != "input_json_delta":
                    continue
                tool_id = block_ids.get(block_key, "")
                record = tools.get(tool_id)
                if record is None:
                    continue
                record["partial_json"] += str(delta.get("partial_json") or "")
                try:
                    arguments = json.loads(record["partial_json"])
                except json.JSONDecodeError:
                    continue
                if isinstance(arguments, dict):
                    record["arguments"] = arguments
                continue

        if event_type == "assistant" and isinstance(payload.get("message"), dict):
            if payload.get("parent_tool_use_id") not in (None, ""):
                continue
            content = payload["message"].get("content")
            if not isinstance(content, list):
                continue
            for block in content:
                if not isinstance(block, dict) or block.get("type") != "tool_use":
                    continue
                remember(
                    str(block.get("id") or ""),
                    name=str(block.get("name") or "tool"),
                    arguments=block.get("input"),
                )
            continue

        if event_type == "user" and isinstance(payload.get("message"), dict):
            content = payload["message"].get("content")
            if not isinstance(content, list):
                continue
            for block in content:
                if not isinstance(block, dict) or block.get("type") != "tool_result":
                    continue
                tool_id = str(block.get("tool_use_id") or "")
                record = tools.get(tool_id)
                if record is None:
                    continue
                failed = bool(block.get("is_error"))
                record["status"] = "failed" if failed else "completed"
                record["result"] = _claude_tool_result_text(block.get("content"))
            continue

        if event_type == "result":
            failed = bool(payload.get("is_error")) or str(
                payload.get("subtype") or "success"
            ) != "success"
            errors = payload.get("errors")
            if isinstance(errors, list):
                result_text = "\n".join(str(item) for item in errors if str(item))
            else:
                result_text = str(payload.get("result") or "")
            for record in tools.values():
                if record["status"] != "running":
                    continue
                record["status"] = "failed" if failed else "completed"
                if failed and result_text:
                    record["result"] = result_text

    steps: list[dict[str, Any]] = []
    for step_index, tool_id in enumerate(order):
        record = tools[tool_id]
        name = str(record["name"] or "tool")
        arguments = dict(record["arguments"] or {})
        humanize_alias = _CLAUDE_TOOL_HUMANIZE_ALIASES.get(name, name)
        step = make_tool_step(
            tool_alias=humanize_alias,
            func_args=arguments,
            status=record["status"],
            step_idx=step_index,
            step_id=tool_id,
        )
        step["tool"] = name
        step["arguments"] = arguments
        step["stepIndex"] = step_index
        result = str(record.get("result") or "")
        if result:
            step = append_tool_result_detail(
                step,
                name,
                result,
                failed=record["status"] == "failed",
            )
        steps.append(step)
    return steps


def _codex_result_text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(
            part for item in value if (part := _codex_result_text(item)).strip()
        )
    if not isinstance(value, dict):
        return json.dumps(value, ensure_ascii=False) if value is not None else ""
    content = value.get("content")
    if isinstance(content, (str, list)):
        extracted = _codex_result_text(content)
        if extracted:
            return extracted
    body = value.get("text")
    if isinstance(body, str):
        return body
    return json.dumps(value, ensure_ascii=False) if value else ""


def _codex_file_change_tool(changes: list[dict[str, Any]]) -> str:
    kinds = {str(change.get("kind") or "").lower() for change in changes}
    if kinds and kinds <= {"add", "create"}:
        return "create_file"
    if kinds and kinds <= {"delete", "remove"}:
        return "delete_file"
    return "edit_file"


def _codex_tool_payload(
    item: dict[str, Any],
) -> tuple[str, dict[str, Any], str, bool] | None:
    item_type = str(item.get("type") or "")
    if item_type == "command_execution":
        command = str(item.get("command") or "")
        exit_code = item.get("exit_code")
        failed = str(item.get("status") or "").lower() in {"failed", "error"}
        if isinstance(exit_code, int) and exit_code != 0:
            failed = True
        return (
            "run_terminal_cmd",
            {"command": command} if command else {},
            str(item.get("aggregated_output") or ""),
            failed,
        )
    if item_type == "file_change":
        raw_changes = item.get("changes")
        changes = [
            dict(change)
            for change in raw_changes
            if isinstance(change, dict)
        ] if isinstance(raw_changes, list) else []
        arguments: dict[str, Any] = {"changes": changes}
        if changes:
            first_path = str(changes[0].get("path") or "")
            if first_path:
                arguments["path"] = first_path
        failed = str(item.get("status") or "").lower() in {"failed", "error"}
        return _codex_file_change_tool(changes), arguments, "", failed
    if item_type == "mcp_tool_call":
        server = str(item.get("server") or "mcp")
        tool = str(item.get("tool") or "tool")
        arguments = item.get("arguments")
        error = item.get("error")
        failed = bool(error) or str(item.get("status") or "").lower() in {
            "failed",
            "error",
        }
        result = _codex_result_text(error if failed else item.get("result"))
        return (
            f"{server}__{tool}",
            dict(arguments) if isinstance(arguments, dict) else {},
            result,
            failed,
        )
    if item_type == "web_search":
        action = item.get("action")
        query = str(item.get("query") or "")
        if not query and isinstance(action, dict):
            query = str(action.get("query") or "")
        arguments = {"query": query} if query else {}
        if isinstance(action, dict):
            arguments["action"] = dict(action)
        failed = str(item.get("status") or "").lower() in {"failed", "error"}
        return "web_search", arguments, "", failed
    if item_type == "todo_list":
        raw_items = item.get("items")
        todos: list[dict[str, str]] = []
        if isinstance(raw_items, list):
            for candidate in raw_items:
                if not isinstance(candidate, dict):
                    continue
                content = str(candidate.get("text") or "").strip()
                if not content:
                    continue
                todos.append(
                    {
                        "content": content,
                        "status": (
                            "completed" if bool(candidate.get("completed")) else "pending"
                        ),
                    }
                )
        return "todo_write", {"todos": todos}, "", False
    return None


def extract_codex_jsonl_tool_steps(text: str) -> list[dict[str, Any]]:
    """Normalize Codex JSONL items into the sole Runner ToolStep contract."""
    from src.tool_steps import append_tool_result_detail, make_tool_step

    records: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    terminal_status: str | None = None
    terminal_detail = ""

    for payload_index, payload in enumerate(_complete_jsonl_payloads(text)):
        event_type = str(payload.get("type") or "")
        if event_type in {"turn.failed", "error"}:
            terminal_status = "failed"
            terminal_detail = _codex_result_text(
                payload.get("error") or payload.get("message")
            )
            continue
        if event_type == "turn.completed":
            terminal_status = "completed"
            continue
        if event_type not in {"item.started", "item.updated", "item.completed"}:
            continue
        item = payload.get("item")
        if not isinstance(item, dict):
            continue
        normalized = _codex_tool_payload(item)
        if normalized is None:
            continue
        tool, arguments, result, failed = normalized
        step_id = str(item.get("id") or f"codex-{item.get('type')}-{payload_index}")
        if step_id not in records:
            records[step_id] = {
                "tool": tool,
                "arguments": arguments,
                "status": "running",
                "result": "",
            }
            order.append(step_id)
        record = records[step_id]
        record["tool"] = tool
        record["arguments"] = arguments
        if result:
            record["result"] = result
        if failed:
            record["status"] = "failed"
        elif event_type == "item.completed":
            record["status"] = "completed"
        else:
            record["status"] = "running"

    if terminal_status is not None:
        for record in records.values():
            if record["status"] != "running":
                continue
            record["status"] = terminal_status
            if terminal_status == "failed" and terminal_detail:
                record["result"] = terminal_detail

    steps: list[dict[str, Any]] = []
    for step_index, step_id in enumerate(order):
        record = records[step_id]
        tool = str(record["tool"] or "tool")
        arguments = dict(record["arguments"] or {})
        status = str(record["status"] or "running")
        step = make_tool_step(
            tool_alias=tool,
            func_args=arguments,
            status=status,
            step_idx=step_index,
            step_id=step_id,
        )
        step["tool"] = tool
        step["arguments"] = arguments
        step["stepIndex"] = step_index
        result = str(record.get("result") or "")
        if result:
            step = append_tool_result_detail(
                step,
                tool,
                result,
                failed=status == "failed",
            )
        steps.append(step)
    return steps


def extract_codex_assistant_output(raw: str, *, marker: str | None = None) -> str:
    """Parse Codex hybrid or subprocess output (JSONL preferred, TUI fallback)."""
    normalized = _erase_backspaces(strip_ansi(raw)).replace("\r", "")
    body = normalized
    if marker and marker in normalized:
        end = _last_standalone_marker_index(normalized, marker)
        if end < 0:
            end = normalized.rfind(marker)
        body = _strip_shell_preamble(normalized[:end], marker=marker) if end >= 0 else normalized

    json_text = parse_codex_jsonl_output(body) or parse_codex_jsonl_output(normalized)
    if json_text:
        return json_text

    tui = _sanitize_assistant(_extract_assistant_lines(body))
    if tui:
        return tui
    issue = extract_cli_issue_message(raw)
    return issue or ""


def extract_tty_cli_output(raw: str) -> str:
    """Strip TUI/PTY noise and return assistant text from a headless CLI capture."""
    if "codex exec" in raw.lower() or '"agent_message"' in raw:
        codex = extract_codex_assistant_output(raw)
        if codex:
            return codex
    normalized = _erase_backspaces(strip_ansi(raw)).replace("\r", "")
    assistant = _sanitize_assistant(_extract_assistant_lines(normalized))
    if assistant:
        return assistant
    issue = extract_cli_issue_message(raw)
    return issue or ""


def extract_streaming_cli_output(
    raw: str,
    *,
    marker: str,
    system_prompt: str | None = None,
    user_prompt: str | None = None,
    use_codex_parser: bool = False,
    use_claude_stream_parser: bool = False,
) -> str:
    """Project only complete, stable PTY lines into cumulative assistant text.

    The shell command echo contains the completion marker before the model starts.
    Requiring and stripping that full preamble prevents command/system/user prompt
    fragments from becoming transient chat content.  The unfinished physical line
    is held until the next PTY chunk confirms it, so downstream receives append-only
    deltas rather than terminal redraw snapshots.
    """
    normalized = _erase_backspaces(strip_ansi(raw)).replace("\r", "")
    body = _strip_shell_preamble(normalized, marker=marker)
    if body == normalized:
        return ""
    last_newline = body.rfind("\n")
    if last_newline < 0:
        return ""
    stable_body = body[: last_newline + 1]
    if use_claude_stream_parser:
        stream_text = extract_claude_stream_json_partial_output(stable_body)
        if stream_text is not None:
            return stream_text
    if use_codex_parser:
        codex_text = extract_codex_jsonl_partial_output(stable_body)
        if codex_text is not None:
            return codex_text
        return extract_codex_assistant_output(stable_body)
    assistant = _sanitize_assistant(_extract_assistant_lines(stable_body))
    return sanitize_assistant_cli_output(
        assistant,
        raw_body=stable_body,
        system_prompt=system_prompt,
        user_prompt=user_prompt,
    )


def _extract_assistant_lines(body: str) -> str:
    lines: list[str] = []
    seen: set[str] = set()
    for ln in body.splitlines():
        clean = _normalize_output_line(ln)
        if clean and not _is_noise_line(clean):
            if clean in seen:
                continue
            seen.add(clean)
            lines.append(clean)
    return "\n".join(lines).strip()


class ClaudeHybridOutputParser:
    """Raw shell PTY output → assistant text + structured debug events."""

    def parse_structured(
        self,
        raw: str,
        *,
        marker: str,
        shell_command: str | None = None,
        system_prompt: str | None = None,
        user_prompt: str | None = None,
    ) -> HybridParseResult:
        events: list[OutputEvent] = []
        if marker not in raw:
            return HybridParseResult(raw=raw, assistant="", events=tuple(events))

        normalized = _erase_backspaces(strip_ansi(raw)).replace("\r", "")
        shell_echo = _extract_shell_echo(normalized, marker=marker) or shell_command
        if shell_echo:
            events.append(
                OutputEvent(
                    type="shell_echo",
                    visible=False,
                    content=_summarize_shell_echo(shell_echo),
                )
            )

        parsed_prompt = _extract_system_prompt(shell_echo) or (system_prompt or "").strip() or None
        if parsed_prompt:
            events.append(OutputEvent(type="system_prompt", visible=False, content=parsed_prompt))

        end = _last_standalone_marker_index(normalized, marker)
        if end < 0:
            end = normalized.rfind(marker)
        body = _strip_shell_preamble(normalized[:end], marker=marker) if end >= 0 else ""
        stream_assistant = extract_claude_stream_json_output(body)
        if stream_assistant is None:
            assistant = _sanitize_assistant(_extract_assistant_lines(body))
            assistant = sanitize_assistant_cli_output(
                assistant,
                raw_body=body,
                system_prompt=parsed_prompt or system_prompt,
                user_prompt=user_prompt,
            )
        else:
            assistant = _sanitize_assistant(stream_assistant)
        events.append(OutputEvent(type="boundary_marker", visible=False, content=marker))
        if assistant:
            events.append(OutputEvent(type="assistant", visible=True, content=assistant))
        return HybridParseResult(raw=raw, assistant=assistant, events=tuple(events))

    def parse(self, raw: str, *, marker: str) -> str:
        return self.parse_structured(raw, marker=marker).assistant


_default_parser = ClaudeHybridOutputParser()


def parse_hybrid_claude_output(raw: str, *, marker: str) -> str:
    return _default_parser.parse(raw, marker=marker)
