"""Tests for claude_hybrid_output_parser."""

from __future__ import annotations

from src.claude_hybrid_output_parser import (
    ClaudeHybridOutputParser,
    extract_claude_stream_json_partial_output,
    extract_claude_stream_json_reasoning,
    extract_claude_stream_json_output,
    extract_claude_stream_json_tool_steps,
    extract_cli_issue_message,
    extract_codex_assistant_output,
    extract_codex_jsonl_partial_output,
    extract_codex_jsonl_reasoning,
    extract_codex_jsonl_tool_steps,
    extract_streaming_cli_output,
    extract_tty_cli_output,
    marker_completed_in_output,
    parse_codex_jsonl_output,
    parse_hybrid_claude_output,
    strip_ansi,
)


_CLAUDE_STREAM_JSON_HYBRID = (
    "CLUTCH_P='hello'; claude --dangerously-skip-permissions --output-format stream-json "
    "--verbose --include-partial-messages --session-id sess-1 -p \"$CLUTCH_P\"; "
    "echo __CLUTCH_DONE_stream1__\r\n"
    '{"type":"system","subtype":"init","session_id":"sess-1"}\r\n'
    '{"type":"stream_event","event":{"type":"message_start","message":{"content":[]}},'
    '"parent_tool_use_id":null,"uuid":"msg-1","session_id":"sess-1"}\r\n'
    '{"type":"stream_event","event":{"type":"content_block_delta","index":0,'
    '"delta":{"type":"thinking_delta","thinking":"先想"}},"parent_tool_use_id":null,'
    '"uuid":"msg-1","session_id":"sess-1"}\r\n'
    '{"type":"stream_event","event":{"type":"content_block_delta","index":0,'
    '"delta":{"type":"text_delta","text":"第一"}},"parent_tool_use_id":null,'
    '"uuid":"msg-1","session_id":"sess-1"}\r\n'
    '{"type":"stream_event","event":{"type":"content_block_delta","index":0,'
    '"delta":{"type":"text_delta","text":"段"}},"parent_tool_use_id":null,'
    '"uuid":"msg-1","session_id":"sess-1"}\r\n'
    '{"type":"assistant","message":{"role":"assistant","content":['
    '{"type":"text","text":"第一段"}]},"parent_tool_use_id":null,'
    '"uuid":"msg-1","session_id":"sess-1"}\r\n'
    '{"type":"result","subtype":"success","is_error":false,"result":"第一段",'
    '"session_id":"sess-1"}\r\n'
    "__CLUTCH_DONE_stream1__\r\nclutch$ "
)

_CLAUDE_STREAM_JSON_TOOL_TURN = (
    "CLUTCH_P='inspect'; claude --dangerously-skip-permissions --output-format stream-json "
    "--verbose --include-partial-messages --session-id sess-tool -p \"$CLUTCH_P\"; "
    "echo __CLUTCH_DONE_tool1__\r\n"
    '{"type":"system","subtype":"init","session_id":"sess-tool"}\r\n'
    '{"type":"stream_event","event":{"type":"content_block_delta","index":0,'
    '"delta":{"type":"text_delta","text":"先检查。"}},"parent_tool_use_id":null,'
    '"uuid":"msg-tool-1","session_id":"sess-tool"}\r\n'
    '{"type":"stream_event","event":{"type":"content_block_start","index":1,'
    '"content_block":{"type":"tool_use","id":"toolu_read_1","name":"Read",'
    '"input":{}}},"parent_tool_use_id":null,"uuid":"msg-tool-1",'
    '"session_id":"sess-tool"}\r\n'
    '{"type":"stream_event","event":{"type":"content_block_delta","index":1,'
    '"delta":{"type":"input_json_delta",'
    '"partial_json":"{\\\"file_path\\\":\\\"/tmp/demo.txt\\\"}"}},'
    '"parent_tool_use_id":null,"uuid":"msg-tool-1","session_id":"sess-tool"}\r\n'
    '{"type":"stream_event","event":{"type":"content_block_stop","index":1},'
    '"parent_tool_use_id":null,"uuid":"msg-tool-1","session_id":"sess-tool"}\r\n'
    '{"type":"assistant","message":{"role":"assistant","content":['
    '{"type":"text","text":"先检查。"},{"type":"tool_use","id":"toolu_read_1",'
    '"name":"Read","input":{"file_path":"/tmp/demo.txt"}}]},'
    '"parent_tool_use_id":null,"uuid":"msg-tool-1","session_id":"sess-tool"}\r\n'
    '{"type":"user","message":{"role":"user","content":['
    '{"type":"tool_result","tool_use_id":"toolu_read_1",'
    '"content":"alpha\\nbeta","is_error":false}]},'
    '"parent_tool_use_id":"toolu_read_1",'
    '"uuid":"msg-tool-result","session_id":"sess-tool"}\r\n'
    '{"type":"stream_event","event":{"type":"content_block_delta","index":0,'
    '"delta":{"type":"text_delta","text":"结论。"}},"parent_tool_use_id":null,'
    '"uuid":"msg-tool-2","session_id":"sess-tool"}\r\n'
    '{"type":"assistant","message":{"role":"assistant","content":['
    '{"type":"text","text":"结论。"}]},"parent_tool_use_id":null,'
    '"uuid":"msg-tool-2","session_id":"sess-tool"}\r\n'
    '{"type":"result","subtype":"success","is_error":false,"result":"结论。",'
    '"session_id":"sess-tool"}\r\n'
    "__CLUTCH_DONE_tool1__\r\nclutch$ "
)

_ROUTE_C_ROUND1 = (
    "CLUTCH_P='Reply with exactly: OK'; /Users/fancy/.nvm/versions/node/v24.16.0/bin/"
    "claude -p \"$CLUTCH_P\" --dangerously-skip-permissions; echo __CLUTCH_HYBRID_DONE_1__\r\n"
    "OK\r\n"
    "\x1b(B\x0f\x1b[>4m\x1b[<u\x1b7\x1b8\x1b]0;\x07"
    "__CLUTCH_HYBRID_DONE_1__\r\nclutch$ "
)

_SYSTEM_PROMPT_LEAK = (
    "CLUTCH_P='你是谁'; /Users/fancy/.nvm/versions/node/v24.16.0/bin/claude -p \"$CLUTCH_P\" "
    "--session-id sess-abc --append-system-prompt 'You are Claude test Session, the active agent "
    "in the user\\'s Clutch workspace. Runtime model: Gemini 2.0 Flash.' "
    "--dangerously-skip-permissions; echo __CLUTCH_DONE_8df63c6__\r\n"
    "我是 Claude test Session，你的 Claude Code 助手。\r\n"
    "\x1b(B\x0f\x1b[>4m\x1b[\r\n"
    "__CLUTCH_DONE_8df63c6__\r\nclutch$ "
)


def test_strip_ansi_removes_control_sequences() -> None:
    assert strip_ansi("\x1b[31mOK\x1b[0m") == "OK"
    assert strip_ansi("\x1b(B\x0f\x1b[>4m") == ""


def test_parse_route_c_sample() -> None:
    out = parse_hybrid_claude_output(_ROUTE_C_ROUND1, marker="__CLUTCH_HYBRID_DONE_1__")
    assert out == "OK"


def test_parse_hides_system_prompt_and_shell_echo() -> None:
    out = parse_hybrid_claude_output(_SYSTEM_PROMPT_LEAK, marker="__CLUTCH_DONE_8df63c6__")
    assert out == "我是 Claude test Session，你的 Claude Code 助手。"
    assert "You are Claude test Session" not in out
    assert "claude -p" not in out


def test_parse_claude_stream_json_uses_real_text_deltas_without_duplicates() -> None:
    out = extract_claude_stream_json_output(_CLAUDE_STREAM_JSON_HYBRID)

    assert out == "第一段"


def test_parse_claude_stream_json_keeps_thinking_out_of_answer_text() -> None:
    assert extract_claude_stream_json_reasoning(_CLAUDE_STREAM_JSON_HYBRID) == "先想"
    assert extract_claude_stream_json_output(_CLAUDE_STREAM_JSON_HYBRID) == "第一段"


def test_claude_tool_turn_keeps_narration_out_of_final_answer() -> None:
    assert extract_claude_stream_json_partial_output(_CLAUDE_STREAM_JSON_TOOL_TURN) == (
        "先检查。结论。"
    )
    assert extract_claude_stream_json_output(_CLAUDE_STREAM_JSON_TOOL_TURN) == "结论。"


def test_claude_tool_turn_projects_stable_canonical_tool_step() -> None:
    before_result = _CLAUDE_STREAM_JSON_TOOL_TURN.split(
        '{"type":"user","message"',
        1,
    )[0]
    running = extract_claude_stream_json_tool_steps(before_result)
    completed = extract_claude_stream_json_tool_steps(_CLAUDE_STREAM_JSON_TOOL_TURN)

    assert len(running) == 1
    assert running[0] == {
        "id": "toolu_read_1",
        "kind": "read",
        "tool": "Read",
        "status": "running",
        "title": "Reading demo.txt",
        "detail": "/tmp/demo.txt",
        "arguments": {"file_path": "/tmp/demo.txt"},
        "stepIndex": 0,
    }
    assert len(completed) == 1
    assert completed[0]["id"] == "toolu_read_1"
    assert completed[0]["status"] == "completed"
    assert completed[0]["title"] == "Read demo.txt"
    assert completed[0]["arguments"] == {"file_path": "/tmp/demo.txt"}
    assert "alpha\nbeta" in completed[0]["detail"]


def test_claude_tool_turn_ignores_subagent_tool_events() -> None:
    forwarded = (
        '{"type":"assistant","message":{"role":"assistant","content":['
        '{"type":"tool_use","id":"toolu_child","name":"Read",'
        '"input":{"file_path":"/tmp/child.txt"}}]},'
        '"parent_tool_use_id":"toolu_parent","uuid":"msg-child",'
        '"session_id":"sess-tool"}\n'
    )

    assert extract_claude_stream_json_tool_steps(forwarded) == []


def test_claude_failed_result_seals_unfinished_tool_as_failed() -> None:
    failed = (
        '{"type":"stream_event","event":{"type":"content_block_start","index":0,'
        '"content_block":{"type":"tool_use","id":"toolu_bash_1","name":"Bash",'
        '"input":{"command":"false"}}},"parent_tool_use_id":null,'
        '"uuid":"msg-fail","session_id":"sess-tool"}\n'
        '{"type":"result","subtype":"error_during_execution","is_error":true,'
        '"errors":["Command failed"],"session_id":"sess-tool"}\n'
    )

    steps = extract_claude_stream_json_tool_steps(failed)

    assert len(steps) == 1
    assert steps[0]["status"] == "failed"
    assert steps[0]["title"] == "Run false"
    assert "Command failed" in steps[0]["detail"]


def test_parse_structured_accepts_claude_stream_json_as_assistant_output() -> None:
    parsed = ClaudeHybridOutputParser().parse_structured(
        _CLAUDE_STREAM_JSON_HYBRID,
        marker="__CLUTCH_DONE_stream1__",
        user_prompt="hello",
    )

    assert parsed.assistant == "第一段"
    assert [event.type for event in parsed.events][-2:] == [
        "boundary_marker",
        "assistant",
    ]
    assert parsed.events[-1].content == "第一段"
    assert "stream_event" not in parsed.assistant


def test_streaming_projection_holds_incomplete_claude_jsonl_line() -> None:
    marker = "__CLUTCH_DONE_stream1__"
    delimiter = (
        '{"type":"stream_event","event":{"type":"content_block_delta","index":0,'
        '"delta":{"type":"text_delta","text":"段"}}'
    )
    complete_prefix, final_line = _CLAUDE_STREAM_JSON_HYBRID.split(delimiter, 1)
    partial = complete_prefix + delimiter

    assert extract_streaming_cli_output(
        partial,
        marker=marker,
        user_prompt="hello",
        use_claude_stream_parser=True,
    ) == "第一"
    assert extract_streaming_cli_output(
        partial + final_line,
        marker=marker,
        user_prompt="hello",
        use_claude_stream_parser=True,
    ) == "第一段"


def test_marker_in_command_echo_does_not_truncate_response() -> None:
    """First marker occurrence is in shell echo; response follows it."""
    raw = (
        "CLUTCH_P='hi'; claude -p \"$CLUTCH_P\" --dangerously-skip-permissions; "
        "echo __CLUTCH_DONE_ab12__\n"
        "real answer\n"
        "__CLUTCH_DONE_ab12__\n"
    )
    assert ClaudeHybridOutputParser().parse(raw, marker="__CLUTCH_DONE_ab12__") == "real answer"


def test_parse_structured_preserves_debug_events() -> None:
    parsed = ClaudeHybridOutputParser().parse_structured(
        _SYSTEM_PROMPT_LEAK,
        marker="__CLUTCH_DONE_8df63c6__",
        shell_command="claude -p \"$CLUTCH_P\"",
        system_prompt="You are Claude test Session",
    )
    assert parsed.raw == _SYSTEM_PROMPT_LEAK
    assert parsed.assistant == "我是 Claude test Session，你的 Claude Code 助手。"
    types = [event.type for event in parsed.events]
    assert types == ["shell_echo", "system_prompt", "boundary_marker", "assistant"]
    assert parsed.events[0].visible is False
    assert "claude" in parsed.events[0].content
    assert "You are Claude test Session" in parsed.events[1].content
    assert parsed.events[-1].visible is True
    assert "--append-system-prompt '<see System prompt>'" in parsed.events[0].content


def test_parse_filters_agent_placeholder_line() -> None:
    raw = (
        "CLUTCH_P='说你爱我'; claude -p \"$CLUTCH_P\" --dangerously-skip-permissions; "
        "echo __CLUTCH_DONE_y__\n"
        "Define custom parameters or directives for this agent here.\n"
        "我爱你 ❤️\n"
        "__CLUTCH_DONE_y__\n"
    )
    out = ClaudeHybridOutputParser().parse(raw, marker="__CLUTCH_DONE_y__")
    assert out == "我爱你 ❤️"
    assert "Define custom parameters" not in out


def test_parse_filters_blockquote_protocol_lines() -> None:
    raw = (
        "CLUTCH_P='hi'; claude -p \"$CLUTCH_P\" --dangerously-skip-permissions; "
        "echo __CLUTCH_DONE_x__\n"
        "> Runtime model: Gemini 2.0 Flash (gemini-2.0-flash). # Custom Agent Prompt\n"
        "> ## Protocol\n"
        "ENTJ 很果断。\n"
        "__CLUTCH_DONE_x__\n"
    )
    out = ClaudeHybridOutputParser().parse(raw, marker="__CLUTCH_DONE_x__")
    assert out == "ENTJ 很果断。"
    raw = (
        "CLUTCH_P='hi'; claude -p \"$CLUTCH_P\" --dangerously-skip-permissions; "
        "echo __CLUTCH_DONE_x__\n"
        "When asked who you are, identify yourself as Claude test Session.\n"
        "Runtime model: Gemini 2.0 Flash (gemini-2.0-flash).\n"
        "INTJ 是一种理性、独立的性格类型。\n"
        "__CLUTCH_DONE_x__\n"
    )
    out = ClaudeHybridOutputParser().parse(raw, marker="__CLUTCH_DONE_x__")
    assert out == "INTJ 是一种理性、独立的性格类型。"


def test_marker_completed_ignores_command_echo() -> None:
    marker = "__CLUTCH_DONE_ab12__"
    command_only = (
        f"CLUTCH_P='hi'; claude -p \"$CLUTCH_P\" --dangerously-skip-permissions; "
        f"echo {marker}\n"
    )
    assert marker_completed_in_output(command_only, marker=marker) is False
    completed = (
        f"{command_only}"
        "real answer\n"
        f"{marker}\n"
        "clutch$ "
    )
    assert marker_completed_in_output(completed, marker=marker) is True


def test_marker_completed_with_ansi_before_marker() -> None:
    marker = "__CLUTCH_DONE_debug01__"
    raw = (
        "OK\r\n"
        "\x1b(B\x0f\x1b[>4m\x1b[<u\x1b7\x1b8\x1b]0;\x07\x1b[?25h"
        f"{marker}\r\n"
        "clutch$ "
    )
    assert marker_completed_in_output(raw, marker=marker) is True
    out = ClaudeHybridOutputParser().parse(raw, marker=marker)
    assert out == "OK"


def test_parse_rejects_shell_fragment_assistant() -> None:
    raw = (
        "CLUTCH_P='One word: blue'; /opt/homebrew/bin/agy -p \"$CLUTCH_P\" "
        "--dangerously-skip-permissions; echo __CLUTCH_DONE_5__\n"
        "__CLUTCH_DONE_5__\n"
    )
    out = ClaudeHybridOutputParser().parse(raw, marker="__CLUTCH_DONE_5__")
    assert out == ""


def test_parse_filters_history_echo_and_wait_prompt() -> None:
    raw = (
        "CLUTCH_P='hi'; claude -p \"$CLUTCH_P\" --dangerously-skip-permissions; "
        "echo __CLUTCH_DONE_echo__\n"
        "Assistant: 你好！我是 Clutch Agent，由 Sapiens AI 开发。\n"
        "你好！有什么我可以帮你的吗？\n"
        "你好！有什么我可以帮你的吗？\n"
        "It's been 20 second(s) since the last assistant message, with the user via their main channel.\n"
        "If you were asked to wait / no-reply, and are reached via the main channel, you should take a look at the main channel for new messages, to assess whether the user is waiting or pinging you.\n"
        "你好！有什么我可以帮你的吗？\n"
        "__CLUTCH_DONE_echo__\n"
    )
    out = ClaudeHybridOutputParser().parse(raw, marker="__CLUTCH_DONE_echo__")
    assert out == "你好！有什么我可以帮你的吗？"
    assert "Clutch Agent" not in out
    assert "main channel" not in out


def test_parse_filters_snapshot_handoff_lines() -> None:
    raw = (
        "CLUTCH_P='hi'; claude -p \"$CLUTCH_P\" --dangerously-skip-permissions; "
        "echo __CLUTCH_DONE_h__\n"
        "[Clutch session context]\n"
        "Task summary: 你好\n"
        "Working directory: /Users/fancy/hyperframes\n"
        "我是 Agnes，没有年龄的概念。\n"
        "__CLUTCH_DONE_h__\n"
    )
    out = ClaudeHybridOutputParser().parse(raw, marker="__CLUTCH_DONE_h__")
    assert out == "我是 Agnes，没有年龄的概念。"
    assert "Task summary" not in out
    assert "Working directory" not in out


def test_parse_filters_yunbao_snapshot_handoff_lines() -> None:
    raw = (
        "[Yunbao Workstation session context]\n"
        "Task summary: 继续迁移\n"
        "Working directory: /tmp/project\n"
        "真实回复\n"
        "__CLUTCH_DONE_y__\n"
    )
    out = ClaudeHybridOutputParser().parse(raw, marker="__CLUTCH_DONE_y__")
    assert out == "真实回复"


def test_extract_cli_issue_message_quota() -> None:
    raw = (
        "\x1b[31m⚠ Individual quota reached. Please upgrade your subscription to increase your limits. "
        "Resets in 2h17m22s.\x1b[0m\r\n"
        "How's the CLI experience so far?\r\n"
    )
    issue = extract_cli_issue_message(raw)
    assert issue is not None
    assert "Individual quota reached" in issue
    assert "Resets in 2h17m22s" in issue


def test_extract_tty_cli_output_surfaces_quota_when_no_assistant() -> None:
    raw = (
        "Individual quota reached. Please upgrade your subscription to increase your limits. "
        "Resets in 1h5m0s.\r\n"
    )
    out = extract_tty_cli_output(raw)
    assert "Individual quota reached" in out
    assert "Resets in 1h5m0s" in out


_CODEX_JSONL_HYBRID = (
    "CLUTCH_P='你好'; /Users/fancy/.local/bin/codex exec --skip-git-repo-check "
    "--dangerously-bypass-approvals-and-sandbox --json \"$CLUTCH_P\" </dev/null; "
    "echo __CLUTCH_DONE_codex1__\n"
    "Reading additional input from stdin...\n"
    '{"type":"thread.started","thread_id":"019f0cbe-bd02-75f3-a758-1004ad5cad64"}\n'
    '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Model metadata warning"}}\n'
    '{"type":"turn.started"}\n'
    '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"你好！有什么我可以帮你的吗？"}}\n'
    '{"type":"turn.completed","usage":{"input_tokens":16731,"output_tokens":12}}\n'
    "__CLUTCH_DONE_codex1__\n"
    "clutch$ "
)

_CODEX_TUI_FALLBACK = (
    "reasoning summaries: none\n"
    "session id: 019f0cbe-bd02-75f3-a758-1004ad5cad64\n"
    "user\n"
    "User Request:\n"
    "warning: Model metadata for gemini-2.0-flash not found.\n"
    "codex\n"
    "你好！有什么我可以帮你的吗？\n"
    "tokens used\n"
    "16,731\n"
)


def test_parse_codex_jsonl_output_extracts_agent_message() -> None:
    raw = (
        '{"type":"item.completed","item":{"type":"agent_message","text":"PONG"}}\n'
        '{"type":"turn.completed","usage":{"output_tokens":1}}\n'
    )
    assert parse_codex_jsonl_output(raw) == "PONG"


def test_codex_jsonl_keeps_narration_and_final_in_source_order() -> None:
    raw = (
        '{"type":"item.completed","item":{"id":"item_0",'
        '"type":"agent_message","text":"先检查。"}}\n'
        '{"type":"item.started","item":{"id":"item_1",'
        '"type":"command_execution","command":"pwd",'
        '"aggregated_output":"","exit_code":null,"status":"in_progress"}}\n'
        '{"type":"item.completed","item":{"id":"item_1",'
        '"type":"command_execution","command":"pwd",'
        '"aggregated_output":"/tmp\\n","exit_code":0,"status":"completed"}}\n'
        '{"type":"item.completed","item":{"id":"item_2",'
        '"type":"agent_message","text":"结论。"}}\n'
    )

    assert extract_codex_jsonl_partial_output(raw) == "先检查。\n\n结论。"
    assert parse_codex_jsonl_output(raw) == "结论。"


def test_codex_jsonl_projects_native_tool_families_with_stable_ids() -> None:
    raw = (
        '{"type":"item.started","item":{"id":"item_command",'
        '"type":"command_execution","command":"/bin/zsh -lc pwd",'
        '"aggregated_output":"","exit_code":null,"status":"in_progress"}}\n'
        '{"type":"item.completed","item":{"id":"item_command",'
        '"type":"command_execution","command":"/bin/zsh -lc pwd",'
        '"aggregated_output":"/private/tmp\\n","exit_code":0,'
        '"status":"completed"}}\n'
        '{"type":"item.started","item":{"id":"item_file",'
        '"type":"file_change","changes":[{"path":"/tmp/probe.txt",'
        '"kind":"add"}],"status":"in_progress"}}\n'
        '{"type":"item.completed","item":{"id":"item_file",'
        '"type":"file_change","changes":[{"path":"/tmp/probe.txt",'
        '"kind":"add"}],"status":"completed"}}\n'
        '{"type":"item.started","item":{"id":"item_mcp",'
        '"type":"mcp_tool_call","server":"node_repl","tool":"js",'
        '"arguments":{"code":"1+1"},"result":null,"error":null,'
        '"status":"in_progress"}}\n'
        '{"type":"item.completed","item":{"id":"item_mcp",'
        '"type":"mcp_tool_call","server":"node_repl","tool":"js",'
        '"arguments":{"code":"1+1"},"result":{"content":['
        '{"type":"text","text":"2"}]},"error":null,"status":"completed"}}\n'
        '{"type":"item.started","item":{"id":"item_web",'
        '"type":"web_search","query":"","action":{"type":"other"}}}\n'
        '{"type":"item.completed","item":{"id":"item_web",'
        '"type":"web_search","query":"fixed G2",'
        '"action":{"type":"search","query":"fixed G2"}}}\n'
        '{"type":"item.started","item":{"id":"item_plan",'
        '"type":"todo_list","items":[{"text":"Audit owners",'
        '"completed":false}]}}\n'
        '{"type":"item.completed","item":{"id":"item_plan",'
        '"type":"todo_list","items":[{"text":"Audit owners",'
        '"completed":true}]}}\n'
    )

    steps = extract_codex_jsonl_tool_steps(raw)

    assert [step["id"] for step in steps] == [
        "item_command",
        "item_file",
        "item_mcp",
        "item_web",
        "item_plan",
    ]
    assert [step["tool"] for step in steps] == [
        "run_terminal_cmd",
        "create_file",
        "node_repl__js",
        "web_search",
        "todo_write",
    ]
    assert all(step["status"] == "completed" for step in steps)
    assert steps[0]["arguments"] == {"command": "/bin/zsh -lc pwd"}
    assert steps[0]["detail"] == "/private/tmp"
    assert steps[1]["arguments"]["path"] == "/tmp/probe.txt"
    assert steps[2]["arguments"] == {"code": "1+1"}
    assert "2" in steps[2]["detail"]
    assert steps[3]["arguments"]["query"] == "fixed G2"
    assert steps[4]["arguments"]["todos"] == [
        {"content": "Audit owners", "status": "completed"},
    ]


def test_codex_jsonl_marks_failed_command_and_projects_reasoning() -> None:
    raw = (
        '{"type":"item.completed","item":{"id":"item_reason",'
        '"type":"reasoning","text":"先确认失败语义。"}}\n'
        '{"type":"item.completed","item":{"id":"item_command",'
        '"type":"command_execution","command":"false",'
        '"aggregated_output":"failed\\n","exit_code":1,"status":"failed"}}\n'
    )

    assert extract_codex_jsonl_reasoning(raw) == "先确认失败语义。"
    steps = extract_codex_jsonl_tool_steps(raw)
    assert len(steps) == 1
    assert steps[0]["status"] == "failed"
    assert steps[0]["title"] == "Run false"
    assert "failed" in steps[0]["detail"]


def test_extract_codex_assistant_output_from_hybrid_jsonl() -> None:
    out = extract_codex_assistant_output(_CODEX_JSONL_HYBRID, marker="__CLUTCH_DONE_codex1__")
    assert out == "你好！有什么我可以帮你的吗？"
    assert "session id" not in out
    assert "tokens used" not in out


def test_extract_codex_assistant_output_tui_fallback() -> None:
    out = extract_codex_assistant_output(_CODEX_TUI_FALLBACK)
    assert out == "你好！有什么我可以帮你的吗？"


def test_extract_codex_assistant_output_summarizes_skill_stderr() -> None:
    raw = (
        '2026-06-28T11:04:36.081477Z ERROR codex_core::session::session: failed to load skill '
        '/Users/fancy/skills/foo/SKILL.md: missing field description\n'
        '2026-06-28T11:04:36.081500Z ERROR codex_core::session::session: failed to load skill '
        '/Users/fancy/skills/bar/SKILL.md: missing field description\n'
    )
    out = extract_codex_assistant_output(raw)
    assert out == ""


def test_extract_codex_assistant_output_ignores_leaked_system_prompt_line() -> None:
    raw = (
        "User Request:\n"
        "For conversational questions (identity, recall, small talk), answer directly "
        "from the conversation and your role above. Do not scan or modify the workspace "
        "unless the user asks about code, files, or a task.\n"
        "codex\n"
        "你上句说的是「你好」。\n"
    )
    out = extract_codex_assistant_output(raw)
    assert out == "你上句说的是「你好」。"


def test_strip_leading_embedded_prompt_removes_system_protocol_echo() -> None:
    from src.claude_hybrid_output_parser import strip_leading_embedded_prompt

    system = (
        "你是一位资深的世界观架构师。\n\n"
        "工作流要求：\n\n必须且只能输出合法的 JSON 格式。"
    )
    answer = '{"world_background":"floating river","core_conflict":"race"}'
    echoed = f"{system}\n\n{answer}"
    out = strip_leading_embedded_prompt(echoed, system_prompt=system)
    assert out == answer


def test_strip_leading_embedded_prompt_removes_user_request_echo() -> None:
    from src.claude_hybrid_output_parser import strip_leading_embedded_prompt

    system = "You are the architect."
    user = "Dragon Boat Festival adventure"
    answer = '{"core_conflict":"tide"}'
    echoed = f"{system}\n\nUser Request:\n{user}\n\n{answer}"
    out = strip_leading_embedded_prompt(
        echoed,
        system_prompt=system,
        user_prompt=user,
    )
    assert out == answer


def test_extract_trailing_json_object_from_agy_echo() -> None:
    from src.claude_hybrid_output_parser import (
        ClaudeHybridOutputParser,
        extract_trailing_json_object,
    )

    marker = "__CLUTCH_DONE_f6af7427__"
    protocol = (
        "你是一位资深的世界观架构师。你的任务是接收用户输入的初始灵感，并将其转化为结构化的背景设定。\n"
        "工作流要求：必须且只能输出合法的 JSON 格式。"
    )
    payload = {
        "world_background": "端阳仙境",
        "protagonist_design": "艾小叶",
        "core_conflict": "赢得龙舟赛",
    }
    import json

    body = (
        f"{protocol}\n"
        "接收碎片化灵感，完成从 0 到 1 的标准化设定。\n"
        f"{json.dumps(payload, ensure_ascii=False, indent=2)}\n"
    )
    raw = (
        f"CLUTCH_P='{protocol}'; agy -p \"$CLUTCH_P\"; echo {marker}\n"
        f"{body}"
        f"{marker}\nclutch$ "
    )
    extracted = extract_trailing_json_object(body)
    assert extracted is not None
    assert "端阳仙境" in extracted
    assert "世界观架构师" not in extracted

    parsed = ClaudeHybridOutputParser().parse_structured(
        raw,
        marker=marker,
        system_prompt=protocol,
        user_prompt="接收碎片化灵感，完成从 0 到 1 的标准化设定。",
    )
    assert "端阳仙境" in parsed.assistant
    assert "世界观架构师" not in parsed.assistant
    assert parsed.events[-1].content == parsed.assistant
