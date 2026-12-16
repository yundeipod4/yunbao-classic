"""Run loop fuse and user-visible continue helpers (Clutch D9)."""

from __future__ import annotations

import json
import os
from typing import Any

DEFAULT_MAX_CONSECUTIVE_FAILURES = 3
DEFAULT_MAX_TOOL_STEPS = 24
UNCHANGED_READ_TOOLS = frozenset({"read_file", "list_dir", "grep", "read_skill"})
UNCHANGED_READ_REMINDER = (
    "[Runtime observation: unchanged_read] The last consecutive read-only calls "
    "used identical arguments and returned identical contents. Use the existing "
    "evidence, narrow the read/query, or explain what remains unresolved. "
    "This observation does not authorize edits and is not a tool failure."
)

# Updating task bookkeeping does not establish that execution has recovered.
# Only the built-in implementations have this classification; an external MCP
# tool with the same name still has its own execution result.
MANAGEMENT_ONLY_TOOLS = frozenset({
    "todo_write", "goal_write", "remember_preference",
    "submit_verification", "verification_report", "submit_verification_report",
    "submit_diff_summary", "diff_summary", "propose_diff_review",
})


class UnchangedReadReminder:
    """One observation per run, never a failure classifier or execution gate."""

    def __init__(self, messages: list[dict[str, Any]]) -> None:
        self._last: tuple[str, str, str] | None = None
        self._repeats = 0
        self._reminded = any(
            message.get("role") == "user" and message.get("content") == UNCHANGED_READ_REMINDER
            for message in messages
        )

    def reset(self) -> None:
        self._last = None
        self._repeats = 0

    def observe(self, name: str, arguments: dict[str, Any], result: str, *, builtin: bool) -> None:
        if not builtin or name not in UNCHANGED_READ_TOOLS or is_tool_failure_result(result):
            self.reset()
            return
        signature = (name, json.dumps(arguments, sort_keys=True, ensure_ascii=False), result)
        self._repeats = self._repeats + 1 if signature == self._last else 1
        self._last = signature

    def take_reminder(self) -> str | None:
        if self._reminded or self._repeats < 3:
            return None
        self._reminded = True
        return UNCHANGED_READ_REMINDER


def max_consecutive_failures() -> int:
    raw = str(os.environ.get("CLUTCH_LOOP_FUSE_FAILURES") or "").strip()
    if not raw:
        return DEFAULT_MAX_CONSECUTIVE_FAILURES
    try:
        return max(1, int(raw))
    except ValueError:
        return DEFAULT_MAX_CONSECUTIVE_FAILURES


def is_tool_failure_result(result: str | None, *, builtin_tool_name: str | None = None) -> bool:
    """Read the executor envelope, never diagnose quoted source or tool output."""
    text = str(result or "").strip()
    if not text:
        return True
    if text.startswith("Error executing tool (MCP isError):"):
        return True
    if builtin_tool_name == "apply_patch":
        # Only this original executor returns the structured partial-write
        # receipt. Identical JSON in read_file/MCP/stdout remains source text.
        try:
            receipt = json.loads(text)
        except json.JSONDecodeError:
            receipt = None
        if isinstance(receipt, dict) and receipt.get("ok") is False:
            return True
    # This builtin policy response asks the model to use web_search instead.
    # Other errors mentioning the same words are still execution failures.
    if text.startswith(
        "Error executing tool: web_fetch cannot be used on search-engine result pages "
    ):
        return False
    if text.startswith("exit_code="):
        first_line, _, output = text.partition("\n")
        try:
            exit_code = int(first_line.removeprefix("exit_code=").strip())
        except ValueError:
            exit_code = None
        from src.shell_result import shell_command_failed

        if shell_command_failed(exit_code, output):
            return True
    return (
        text.startswith("Error executing tool")
        or text.startswith("Unknown tool alias:")
        or text.startswith("MCP server not connected")
    )


def fuse_message(
    *, failures: int, max_failures: int, lang: str | None = None, last_error: str = ""
) -> str:
    if lang is None:
        from src.preferences_storage import tr

        lang = tr("en", "zh")
    if lang == "zh":
        return (
            f"连续 {failures} 次工具失败，已停止当前运行（保护阈值 {max_failures}）。"
            "任务尚未完成，此前结果已保留。请先检查工具错误，排除原因后再继续。"
        ) + (f"\n\n最近工具错误：{last_error[:2000]}" if last_error else "")
    return (
        f"Loop fuse triggered: {failures} consecutive tool failures "
        f"(threshold {max_failures}). Run stopped — click Continue or send a new message."
    ) + (f"\n\nLatest tool error: {last_error[:2000]}" if last_error else "")


def runtime_resource_failure_detail(tool_name: str, result: str) -> str | None:
    """Classify only builtin network/delegate results, not arbitrary tool text."""
    if tool_name in {"web_search", "web_fetch"}:
        return result if "local_network_resource_missing:" in result else None
    prefix = "Error executing tool: delegate_subtask failed: "
    if tool_name != "delegate_subtask" or not result.startswith(prefix):
        return None
    try:
        payload = json.loads(result[len(prefix):])
    except json.JSONDecodeError:
        return None
    if isinstance(payload, dict) and payload.get("stop_reason") == "runtime_resource_missing":
        return str(payload.get("error") or payload.get("summary") or result)
    return None


def rejected_calls_message(batches: int, detail: str) -> str:
    from src.preferences_storage import tr

    return tr(
        f"Tool requests were not executed in {batches} consecutive model responses "
        "because of invalid names/arguments or policy restrictions. Run stopped. "
        "Correct the request or resolve the restriction before continuing.",
        f"连续 {batches} 次模型回复仍包含未执行的工具请求（名称、参数或权限限制），"
        "已停止当前运行。任务尚未完成，已有结果保留；请先修正调用或排除限制。",
    ) + "\n\n" + detail[:2000]


def resource_failure_message(detail: str) -> str:
    from src.preferences_storage import tr

    return tr(
        "A local HTTPS runtime resource is missing. The task is not complete. "
        "Repair or restart the app before continuing; changing the query will not help.",
        "本地 HTTPS 运行资源缺失，任务尚未完成。请修复或重新启动应用后再继续；"
        "更换搜索词无法解决此问题。此前结果已保留。",
    ) + "\n\n" + detail[:2000]


def build_run_stats(
    *,
    tool_steps: int = 0,
    max_steps: int = DEFAULT_MAX_TOOL_STEPS,
    session_tokens: int = 0,
    fuse_triggered: bool = False,
    consecutive_failures: int = 0,
    stop_reason: str | None = None,
) -> dict[str, Any]:
    return {
        "tool_steps": max(0, int(tool_steps)),
        "max_steps": max(1, int(max_steps)),
        "session_tokens": max(0, int(session_tokens)),
        "fuse_triggered": bool(fuse_triggered),
        "consecutive_failures": max(0, int(consecutive_failures)),
        "stop_reason": stop_reason,
    }


def should_offer_continue(reply_text: str | None) -> bool:
    text = str(reply_text or "")
    markers = (
        "Loop fuse triggered",
        "死循环熔断",
        "maximum tool call iteration limit",
        "Run stopped",
        "已停止当前运行",
    )
    return any(marker in text for marker in markers)
