"""Specialized approval-card payloads adapted from Kimi Web ApprovalBlock."""

from __future__ import annotations

import difflib
from typing import Any


def _diff_lines(old_lines: list[str], new_lines: list[str]) -> list[dict[str, Any]]:
    lines: list[dict[str, Any]] = []
    line_num = 0
    for raw in difflib.ndiff(old_lines, new_lines):
        marker = raw[:2]
        if marker == "? ":
            continue
        if marker == "+ ":
            line_num += 1
            line_type = "addition"
        elif marker == "- ":
            line_type = "deletion"
        else:
            line_num += 1
            line_type = "normal"
        lines.append({"lineNum": line_num, "type": line_type, "text": raw[2:]})
    return lines


def _apply_patch_files(patch: str) -> list[dict[str, Any]]:
    from src.apply_patch import ApplyPatchError, parse_patch

    try:
        hunks = parse_patch(patch)
    except ApplyPatchError:
        return []

    files: list[dict[str, Any]] = []
    for hunk in hunks:
        status = "A" if hunk.kind == "add" else "D" if hunk.kind == "delete" else "M"
        diffs: list[dict[str, Any]] = []
        if hunk.kind == "add":
            diffs = _diff_lines([], hunk.contents.splitlines())
        elif hunk.kind == "update":
            for chunk in hunk.chunks:
                diffs.extend(_diff_lines(chunk.old_lines, chunk.new_lines))
        files.append(
            {
                "path": hunk.path,
                "status": status,
                "patch": patch if len(hunks) == 1 else "",
                "diffs": diffs,
            }
        )
    return files


def _edit_files(tool_name: str, func_args: dict[str, Any]) -> list[dict[str, Any]]:
    from src.mcp_risk import extract_mcp_file_paths
    from src.tool_steps import short_tool_name

    short = short_tool_name(tool_name).lower().replace("-", "_")
    patch = str(func_args.get("patch") or "").strip()
    if short == "apply_patch" and patch:
        files = _apply_patch_files(patch)
        if files:
            return files

    paths = extract_mcp_file_paths(tool_name, func_args)
    old_value = func_args.get("old_string")
    new_value = func_args.get("new_string")
    return [
        {
            "path": path,
            "status": "M",
            "diffs": (
                _diff_lines(str(old_value).splitlines(), str(new_value).splitlines())
                if old_value is not None and new_value is not None
                else []
            ),
        }
        for path in paths
    ]


def tool_approval_card(approval: dict[str, Any]) -> dict[str, Any] | None:
    """Project a real risky tool pause into a specialized message card."""
    from src.permission_rules import extract_shell_command, is_dangerous_command
    from src.tool_steps import humanize_tool_step, kind_for_tool, short_tool_name

    tool_name = str(approval.get("func_name") or "").strip()
    func_args = dict(approval.get("func_args") or {})
    tool_call_id = str(approval.get("step_id") or approval.get("tool_call_id") or "").strip()
    kind = kind_for_tool(tool_name)
    short = short_tool_name(tool_name).lower().replace("-", "_")
    common = {
        "steps": [],
        "status": "pending",
        "toolCallId": tool_call_id,
        "toolName": tool_name,
    }

    def pick(*keys: str) -> str:
        for key in keys:
            value = func_args.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        return ""

    if any(token in short for token in ("move", "rename", "delete", "remove", "copy", "mkdir")):
        source = pick("source", "src", "path", "file_path")
        destination = pick("destination", "dest", "target")
        path = source or destination
        detail = " → ".join(value for value in (source, destination) if value)
        return {
            **common,
            "title": "Approve file operation",
            "kind": "fileop",
            "operation": short,
            "path": path,
            **({"detail": detail} if detail and detail != path else {}),
        }

    if short in {"write_file", "create_file", "append_file"}:
        path = pick("path", "file_path", "file", "target")
        content = str(func_args.get("content") or func_args.get("text") or "")
        suffix = path.rsplit(".", 1)[-1] if "." in path.rsplit("/", 1)[-1] else ""
        return {
            **common,
            "title": "Approve file",
            "kind": "file",
            "path": path,
            "content": content,
            **({"language": suffix} if suffix else {}),
        }

    if kind == "execute":
        command = extract_shell_command(tool_name, func_args)
        if not command:
            return None
        cwd = str(
            func_args.get("cwd")
            or func_args.get("workdir")
            or func_args.get("working_directory")
            or ""
        ).strip()
        return {
            **common,
            "title": "Approve command",
            "kind": "shell",
            "command": command,
            **({"cwd": cwd} if cwd else {}),
            **(
                {"danger": "Potentially destructive command"}
                if is_dangerous_command(command)
                else {}
            ),
        }

    if kind == "edit":
        files = _edit_files(tool_name, func_args)
        if not files:
            return None
        return {
            **common,
            "title": "Approve changes",
            "kind": "diff",
            "files": files,
        }

    url = pick("url", "uri", "href")
    if kind == "fetch" or url:
        return {
            **common,
            "title": "Approve URL",
            "kind": "url",
            "url": url,
            **({"method": pick("method").upper()} if pick("method") else {}),
        }

    query = pick("query", "q", "pattern", "search", "keywords")
    if kind == "search" or "search" in short:
        return {
            **common,
            "title": "Approve search",
            "kind": "search",
            "query": query,
            **({"scope": pick("scope", "path")} if pick("scope", "path") else {}),
        }

    if any(token in short for token in ("delegate", "agent", "skill", "invoke")):
        name = pick("title", "name", "skill", "key", "agent_id") or short
        description = pick("description", "prompt", "task")
        return {
            **common,
            "title": "Approve invocation",
            "kind": "invocation",
            "invocationKind": pick("type", "kind") or "tool",
            "name": name,
            **({"description": description} if description else {}),
        }

    if "todo" in short:
        raw_items = func_args.get("todos") or func_args.get("items") or []
        items = []
        if isinstance(raw_items, list):
            for item in raw_items:
                if not isinstance(item, dict):
                    continue
                title = str(item.get("title") or item.get("content") or "").strip()
                if not title:
                    continue
                items.append(
                    {
                        "title": title,
                        "status": str(item.get("status") or "pending"),
                    }
                )
        return {
            **common,
            "title": "Approve todo update",
            "kind": "todo",
            "items": items,
        }

    title, detail = humanize_tool_step(tool_name, func_args)
    return {
        **common,
        "title": "Approve operation",
        "kind": "generic",
        "summary": detail or title or tool_name or "Tool invocation",
    }
