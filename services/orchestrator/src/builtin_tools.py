"""Built-in Clutch tools (virtual MCP server, no subprocess)."""

from __future__ import annotations

import ast
import json
import os
import re
import shutil
import subprocess
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from src.structured_tools import (
    build_diff_summary_from_paths,
    build_inline_edit_diff_cards,
    normalize_diff_summary,
    normalize_verification_report,
)

CLUTCH_TOOLS_SERVER_ID = "clutch-tools"

_MAX_READ_CHARS = 120_000
_MAX_GREP_HITS = 50
_MAX_LIST_ENTRIES = 200


def resolve_clutch_tools_server(
    workspace: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    from src.workspace import get_workspace

    if not (workspace or get_workspace()):
        return None
    return {
        "id": CLUTCH_TOOLS_SERVER_ID,
        "name": "云宝内置工具",
        "type": "builtin",
        "transport": "virtual",
        "enabled": True,
        "builtin": True,
        "virtual": True,
    }


def is_virtual_server(server: dict[str, Any]) -> bool:
    return bool(server.get("virtual")) or server.get("transport") == "virtual"


def list_builtin_tools() -> list[dict[str, Any]]:
    tools = [
        {
            "name": "read_file",
            "description": (
                "Read a workspace file with numbered lines. Paths stay inside the "
                "run-owned workspace and respect ignore rules."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "offset": {"type": "integer"},
                    "limit": {"type": "integer"},
                },
                "required": ["path"],
            },
        },
        {
            "name": "list_dir",
            "description": "List a directory inside the run-owned workspace.",
            "inputSchema": {
                "type": "object",
                "properties": {"path": {"type": "string"}},
            },
        },
        {
            "name": "grep",
            "description": "Search workspace file contents and return path:line matches.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string"},
                    "path": {"type": "string"},
                    "case_insensitive": {"type": "boolean"},
                },
                "required": ["pattern"],
            },
        },
        {
            "name": "search_replace",
            "description": (
                "Replace an exact string in a workspace file; fails on ambiguous "
                "matches unless replace_all is true."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "old_string": {"type": "string"},
                    "new_string": {"type": "string"},
                    "replace_all": {"type": "boolean"},
                },
                "required": ["path", "old_string", "new_string"],
            },
        },
        {
            "name": "apply_patch",
            "description": (
                "Apply a Codex-style patch to the active workspace. "
                "Supports *** Add File, *** Delete File, *** Update File, and *** Move to. "
                "Patch must start with '*** Begin Patch' and end with '*** End Patch'. "
                "Prefix EVERY Add File content line with '+' (including blank lines). "
                "For Update File, prefix added/removed/context lines with '+', '-', or a space. "
                "Example: *** Begin Patch\n*** Add File: note.txt\n+Hello\n*** End Patch\n"
                "For deletion (including dotfiles like `.deleted_test.txt`), use "
                "`*** Delete File: .deleted_test.txt` — never use local-fs move_file."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "patch": {
                        "type": "string",
                        "description": "Full patch body including Begin/End markers.",
                    }
                },
                "required": ["patch"],
            },
        },
        {
            "name": "run_command",
            "description": (
                "Run a shell command in the active workspace and return its stdout/stderr. "
                "Use this to execute CLIs like ctyun-cli / cli-kyzs / ctyun-solo for 天翼云 tasks "
                "(e.g. list GPU dev machines, query cloud resources). "
                "Credentials for 天翼云 CLIs are read from ~/.ctyun/config or CTYUN_AK/CTYUN_SK env. "
                "This is a risky tool: it pauses for user approval unless full-access mode is on."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "command": {
                        "type": "string",
                        "description": "Command for the shell declared in Environment, not necessarily bash. Runs with workspace as cwd.",
                    }
                },
                "required": ["command"],
            },
        },
        {
            "name": "run_terminal_cmd",
            "description": (
                "Run a shell command in the bound Chat workspace. Set background=true "
                "for a long-running job. Prefer apply_patch/search_replace for source "
                "edits so file changes remain visible. For searches, prefer rg in the "
                "relevant directory with bounded output; exclude dependency, cache and "
                "generated directories unless they are the intended search target."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "command": {"type": "string"},
                    "timeout_sec": {"type": "integer"},
                    "background": {"type": "boolean"},
                },
                "required": ["command"],
            },
        },
        {
            "name": "list_background_jobs",
            "description": "List background shell jobs for the current Chat run.",
            "inputSchema": {"type": "object", "properties": {}},
        },
        {
            "name": "kill_background_job",
            "description": "Stop a background shell job owned by the current Chat run.",
            "inputSchema": {
                "type": "object",
                "properties": {"job_id": {"type": "string"}},
                "required": ["job_id"],
            },
        },
        {
            "name": "git_status",
            "description": "Show the bound workspace Git status.",
            "inputSchema": {"type": "object", "properties": {}},
        },
        {
            "name": "git_diff",
            "description": "Show unstaged or staged Git diff for optional paths.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paths": {
                        "type": "array",
                        "items": {"type": "string"},
                    },
                    "staged": {"type": "boolean"},
                },
            },
        },
        {
            "name": "git_commit",
            "description": (
                "Stage selected paths and create a local Git commit. This is a "
                "risky operation and must pass the approval policy."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "message": {"type": "string"},
                    "paths": {
                        "type": "array",
                        "items": {"type": "string"},
                    },
                },
                "required": ["message"],
            },
        },
        {
            "name": "diagnostics",
            "description": (
                "Run lightweight code diagnostics in the bound workspace. "
                "Results are attached to this Chat run and fed into the next turn."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paths": {
                        "type": "array",
                        "items": {"type": "string"},
                    }
                },
            },
        },
        {
            "name": "web_fetch",
            "description": (
                "Fetch a concrete public http(s) URL and return bounded page text. "
                "Use web_search for open questions or search-engine result URLs."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "timeout_sec": {"type": "integer"},
                },
                "required": ["url"],
            },
        },
        {
            "name": "generate_image",
            "description": (
                "Generate and persist a real image using the image model configured "
                "in Settings. Use this for posters, illustrations, infographics, "
                "covers, and other image deliverables; never fake them with HTML."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "prompt": {"type": "string"},
                    "filename_stem": {"type": "string"},
                },
                "required": ["prompt"],
            },
        },
        {
            "name": "generate_video",
            "description": (
                "Generate and persist a real video using the video model configured "
                "in Settings. Never substitute an HTML page for a video request."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {"prompt": {"type": "string"}},
                "required": ["prompt"],
            },
        },
        {
            "name": "propose_plan",
            "description": (
                "Propose an implementation plan for multi-step work before writing files. "
                "The workstation pauses and asks the user to Approve, Revise, or Cancel. "
                "Use plain step text without numeric prefixes."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "Short plan title."},
                    "steps": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Ordered implementation steps (typically 3-8).",
                    },
                    "summary": {
                        "type": "string",
                        "description": "Optional rationale or scope summary.",
                    },
                },
                "required": ["title", "steps"],
            },
        },
        {
            "name": "goal_write",
            "description": (
                "Set or update the current session goal. Provide title, progress 0-100, "
                "and done=true when complete. The goal is shown above Chat."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "Current goal."},
                    "progress": {"type": "integer", "description": "Progress 0-100."},
                    "done": {
                        "type": "boolean",
                        "description": "Whether the goal is complete.",
                    },
                },
                "required": ["title"],
            },
        },
        {
            "name": "todo_write",
            "description": (
                "Create or update the session todo list for multi-step work. Use at least "
                "three concrete items, keep exactly one in_progress while working, and call "
                "again whenever status changes."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "todos": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": {"type": "string"},
                                "content": {"type": "string"},
                                "status": {
                                    "type": "string",
                                    "enum": ["pending", "in_progress", "completed"],
                                },
                            },
                            "required": ["content", "status"],
                        },
                    },
                    "merge": {
                        "type": "boolean",
                        "description": "Merge by id instead of replacing the full list.",
                    },
                },
                "required": ["todos"],
            },
        },
        {
            "name": "remember_preference",
            "description": (
                "Store a user preference only when the user explicitly asks you "
                "to remember it across Chat sessions. Requires cross-session "
                "memory to be enabled in Settings."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": {
                        "type": "string",
                        "description": "Short explicit preference to remember.",
                    }
                },
                "required": ["text"],
            },
        },
        {
            "name": "ask_user_question",
            "description": (
                "Ask one to four structured questions only when a real decision fork "
                "exists and the user has not already chosen. Each question supports "
                "single or multiple selection and an automatic Other answer. The "
                "workstation pauses until the whole question set is submitted or skipped."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "questions": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "question": {"type": "string"},
                                "header": {"type": "string"},
                                "options": {
                                    "type": "array",
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "label": {"type": "string"},
                                            "description": {"type": "string"},
                                        },
                                        "required": ["label"],
                                    },
                                    "minItems": 2,
                                    "maxItems": 4,
                                },
                                "multi_select": {
                                    "type": "boolean",
                                    "description": "Allow selecting multiple options.",
                                },
                            },
                            "required": ["question", "options"],
                        },
                        "minItems": 1,
                        "maxItems": 4,
                        "description": "One to four distinct questions.",
                    },
                    "question": {"type": "string", "minLength": 1, "description": "Legacy single-question form; prefer questions for a set."},
                    "options": {"type": "array"},
                    "allow_custom": {"type": "boolean"},
                },
                "anyOf": [{"required": ["questions"]}, {"required": ["question"]}],
            },
        },
        {
            "name": "submit_verification",
            "description": (
                "Publish a structured verification report after implementation. "
                "Use concrete passed, failed, or skipped steps and do not claim "
                "success while work remains incomplete."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "conclusion": {
                        "type": "string",
                        "enum": ["passed", "failed"],
                    },
                    "steps": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": {"type": "string"},
                                "status": {
                                    "type": "string",
                                    "enum": ["passed", "failed", "skipped"],
                                },
                                "detail": {"type": "string"},
                            },
                            "required": ["name", "status"],
                        },
                    },
                    "summary": {"type": "string"},
                    "next_actions": {
                        "type": "array",
                        "items": {"type": "string"},
                    },
                    "changed_files": {
                        "type": "array",
                        "items": {"type": "string"},
                    },
                },
                "required": ["title", "conclusion", "steps"],
            },
        },
        {
            "name": "submit_diff_summary",
            "description": (
                "Publish a structured Diff review card after meaningful edits. "
                "Pass workspace-relative changed paths and optional summaries or patches."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "summary": {"type": "string"},
                    "files": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "path": {"type": "string"},
                                "status": {
                                    "type": "string",
                                    "enum": ["A", "M", "D"],
                                },
                                "summary": {"type": "string"},
                                "patch": {"type": "string"},
                            },
                            "required": ["path"],
                        },
                    },
                },
                "required": ["files"],
            },
        },
        {
            "name": "read_skill",
            "description": (
                "Load SKILL.md for a registered Agent Skills catalog key. "
                "Use this reader for registered Skills outside the workspace too, "
                "not read_file or a guessed shell path. A missing key returns "
                "matching catalog identities without loading or enabling them. "
                "To read a referenced text file, pass path relative to that Skill's "
                "directory, with optional offset/limit in lines. This is read-only; "
                "it does not execute scripts or grant workspace tools extra access."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": {"type": "string"},
                    "skill": {"type": "string"},
                    "path": {
                        "type": "string",
                        "description": "Optional Skill-relative text reference path; omit for SKILL.md.",
                    },
                    "offset": {"type": "integer", "minimum": 1},
                    "limit": {"type": "integer", "minimum": 1},
                },
                "required": ["key"],
            },
        },
        {
            "name": "delegate_subtask",
            "description": (
                "Run an isolated explore or implement subtask and return a structured "
                "Subtask card to the parent Chat. Launch only when the user explicitly "
                "asks for a subagent, delegation, or parallel agents, or names an agent "
                "type. Explicit delegation instructions in AGENTS.md or a skill, or "
                "members assigned by a user-selected workflow or multi-agent mode, "
                "also authorize that scope. Task complexity, depth, thoroughness, "
                "research, or multiple parts alone do not authorize delegation. "
                "Continue already-authorized work without asking again. Each subagent "
                "starts with its own context: provide the goal, known facts, exact paths "
                "and relevant commands; investigate uncertain premises before delegating. "
                "Do not duplicate its assigned work. Summarize its actual returned "
                "result for the user; a result or partial output is not proof of success."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "type": {
                        "type": "string",
                        "enum": ["explore", "implement"],
                    },
                    "prompt": {"type": "string"},
                    "title": {"type": "string"},
                },
                "required": ["type", "prompt"],
            },
        },
    ]
    from src.preferences_storage import (
        load_allow_network,
        load_cross_session_memory_enabled,
    )

    if not load_cross_session_memory_enabled():
        tools = [
            tool for tool in tools if str(tool.get("name")) != "remember_preference"
        ]

    if load_allow_network():
        tools.append(
            {
                "name": "web_search",
                "description": (
                    "Search the live web for current information and return structured "
                    "result URLs and snippets."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": {"type": "string"},
                        "max_results": {"type": "integer"},
                    },
                    "required": ["query"],
                },
            }
        )
    return tools


def _short_tool_name(name: str) -> str:
    return (name or "").split("__")[-1].lower().replace("-", "_").strip()


def is_propose_plan_tool(name: str) -> bool:
    return _short_tool_name(name) == "propose_plan"


def is_ask_user_question_tool(name: str) -> bool:
    return _short_tool_name(name) in {
        "ask_user_question",
        "ask_question",
        "user_question",
    }


def is_submit_verification_tool(name: str) -> bool:
    return _short_tool_name(name) in {
        "submit_verification",
        "verification_report",
        "submit_verification_report",
    }


def is_submit_diff_summary_tool(name: str) -> bool:
    return _short_tool_name(name) in {
        "submit_diff_summary",
        "diff_summary",
        "propose_diff_review",
    }


def is_read_skill_tool(name: str) -> bool:
    return _short_tool_name(name) in {"read_skill", "load_skill"}


def is_delegate_subtask_tool(name: str) -> bool:
    return _short_tool_name(name) == "delegate_subtask"


_TODO_STATUSES = frozenset({"pending", "in_progress", "completed"})
_STEP_INDEX_RE = re.compile(r"^\s*(?:\d+[\.\)\:．、]\s*|\d+\s+)")


def normalize_goal_args(func_args: dict[str, Any] | None) -> dict[str, Any]:
    payload = func_args if isinstance(func_args, dict) else {}
    title = str(payload.get("title") or payload.get("goal") or "").strip() or "Goal"
    try:
        progress = int(
            payload.get("progress") if payload.get("progress") is not None else 0
        )
    except (TypeError, ValueError):
        progress = 0
    progress = max(0, min(100, progress))
    done = bool(payload.get("done"))
    if progress >= 100:
        progress = 100
        done = True
    return {"title": title, "progress": progress, "done": done}


def _coerce_todos_list(value: Any) -> list[Any]:
    if value is None:
        return []
    if isinstance(value, list):
        return value
    if isinstance(value, dict):
        if "todos" in value:
            return _coerce_todos_list(value.get("todos"))
        if any(key in value for key in ("content", "text", "title", "status", "id")):
            return [value]
        return []
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return []
        try:
            return _coerce_todos_list(json.loads(text))
        except json.JSONDecodeError:
            return []
    return []


def normalize_todo_items(
    raw: Any,
    *,
    existing: list[dict[str, Any]] | None = None,
    merge: bool = False,
) -> list[dict[str, Any]]:
    if isinstance(raw, dict) and "todos" in raw:
        merge = bool(raw.get("merge")) or merge
        items_in = _coerce_todos_list(raw.get("todos"))
    else:
        items_in = _coerce_todos_list(raw)

    normalized: list[dict[str, Any]] = []
    for index, item in enumerate(items_in):
        if isinstance(item, str):
            content = item.strip()
            status = "pending"
            todo_id = f"todo_{index + 1}"
        elif isinstance(item, dict):
            content = str(
                item.get("content") or item.get("text") or item.get("title") or ""
            ).strip()
            status = (
                str(item.get("status") or "pending").strip().lower().replace("-", "_")
            )
            if status == "done":
                status = "completed"
            elif status in {"doing", "active"}:
                status = "in_progress"
            if status not in _TODO_STATUSES:
                status = "pending"
            todo_id = (
                str(item.get("id") or f"todo_{index + 1}").strip()
                or f"todo_{index + 1}"
            )
        else:
            continue
        if content:
            normalized.append({"id": todo_id, "content": content, "status": status})

    if not merge or not existing:
        return normalized
    return merge_todo_items(existing, normalized)


def merge_todo_items(
    existing: list[dict[str, Any]],
    normalized: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Keep earlier positions while applying the normalized rows touched by one write."""
    by_id = {
        str(item.get("id")): dict(item)
        for item in existing
        if isinstance(item, dict) and str(item.get("id") or "")
    }
    order = list(by_id)
    for item in normalized:
        todo_id = str(item["id"])
        if todo_id not in by_id:
            order.append(todo_id)
        by_id[todo_id] = item
    return [by_id[todo_id] for todo_id in order]


def strip_plan_step_index(text: str) -> str:
    cleaned = (text or "").strip()
    for _ in range(4):
        next_text = _STEP_INDEX_RE.sub("", cleaned).strip()
        if next_text == cleaned:
            break
        cleaned = next_text
    return cleaned or (text or "").strip()


def normalize_plan_step(step: Any, *, restore_legacy: bool = False) -> str:
    """Keep plan text separate from model metadata; never evaluate old reprs."""
    value = step
    if restore_legacy and isinstance(step, str) and step.startswith("{'content':"):
        try:
            candidate = ast.literal_eval(step)
        except (SyntaxError, ValueError):
            candidate = None  # Ordinary / invalid text stays verbatim, not executable.
        if (
            isinstance(candidate, dict)
            and set(candidate) == {"content", "label"}
            and all(isinstance(item, str) for item in candidate.values())
        ):
            value = candidate
    if isinstance(value, dict) and isinstance(value.get("content"), str):
        value = value["content"]
    return strip_plan_step_index(str(value))


def normalize_plan_args(func_args: dict[str, Any] | None) -> dict[str, Any]:
    payload = func_args if isinstance(func_args, dict) else {}
    title = str(payload.get("title") or "Plan").strip() or "Plan"
    raw_steps = payload.get("steps")
    steps: list[str] = []
    if isinstance(raw_steps, list):
        steps = [normalize_plan_step(item) for item in raw_steps]
    elif isinstance(raw_steps, str):
        steps = [
            strip_plan_step_index(line.strip(" -*\t"))
            for line in raw_steps.splitlines()
            if line.strip()
        ]
    return {
        "title": title,
        "steps": [step for step in steps if step],
        "summary": str(payload.get("summary") or "").strip(),
    }


def _normalize_question_options(
    value: Any,
    *,
    question_index: int,
) -> list[dict[str, Any]]:
    options: list[dict[str, Any]] = []
    if not isinstance(value, list):
        return options
    for option_index, item in enumerate(value):
        if isinstance(item, str):
            label = item.strip()
            option_id = f"opt_{option_index + 1}"
            description = ""
            recommended: bool | None = None
        elif isinstance(item, dict):
            label = str(
                item.get("label") or item.get("text") or item.get("title") or ""
            ).strip()
            option_id = str(
                item.get("id")
                or f"q_{question_index + 1}_opt_{option_index + 1}"
            ).strip()
            description = str(
                item.get("description") or item.get("detail") or ""
            ).strip()
            recommended = (
                bool(item["recommended"])
                if isinstance(item.get("recommended"), bool)
                else None
            )
        else:
            continue
        if not label:
            continue
        option: dict[str, Any] = {"id": option_id, "label": label}
        if description:
            option["description"] = description
        if recommended is not None:
            option["recommended"] = recommended
        options.append(option)
    return options


def normalize_question_args(func_args: dict[str, Any] | None) -> dict[str, Any]:
    payload = func_args if isinstance(func_args, dict) else {}
    questions: list[dict[str, Any]] = []
    raw_questions = payload.get("questions")
    if isinstance(raw_questions, list):
        for question_index, item in enumerate(raw_questions):
            if not isinstance(item, dict):
                continue
            question = str(
                item.get("question") or item.get("prompt") or item.get("title") or ""
            ).strip()
            if not question:
                continue
            question_id = str(item.get("id") or f"q_{question_index + 1}").strip()
            normalized: dict[str, Any] = {
                "id": question_id or f"q_{question_index + 1}",
                "question": question,
                "options": _normalize_question_options(
                    item.get("options"),
                    question_index=question_index,
                ),
                "multi_select": bool(
                    item.get("multi_select", item.get("multiSelect", False))
                ),
                "allow_other": bool(
                    item.get("allow_other", item.get("allowOther", True))
                ),
            }
            header = str(item.get("header") or "").strip()
            body = str(item.get("body") or "").strip()
            other_label = str(
                item.get("other_label") or item.get("otherLabel") or ""
            ).strip()
            if header:
                normalized["header"] = header
            if body:
                normalized["body"] = body
            if other_label:
                normalized["other_label"] = other_label
            questions.append(normalized)

    if not questions:
        question = str(payload.get("question") or payload.get("prompt") or "").strip()
        allow_custom = payload.get("allow_custom", payload.get("allowCustom"))
        if allow_custom is None:
            allow_custom = True
        questions.append(
            {
                "id": "q_1",
                "question": question or "Please choose an option",
                "options": _normalize_question_options(
                    payload.get("options"),
                    question_index=0,
                ),
                "multi_select": False,
                "allow_other": bool(allow_custom),
            }
        )

    first = questions[0]
    return {
        "question": first["question"],
        "options": first["options"],
        "allow_custom": first["allow_other"],
        "questions": questions,
    }


def _normalize_question_answer(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    kind = str(value.get("kind") or "").strip()
    if kind == "single":
        option_id = str(value.get("optionId") or value.get("option_id") or "").strip()
        return {"kind": kind, "optionId": option_id} if option_id else None
    if kind == "multi":
        raw_ids = value.get("optionIds", value.get("option_ids"))
        option_ids = (
            [str(item).strip() for item in raw_ids if str(item).strip()]
            if isinstance(raw_ids, list)
            else []
        )
        return {"kind": kind, "optionIds": option_ids}
    if kind == "other":
        return {"kind": kind, "text": str(value.get("text") or "").strip()}
    if kind in {"multiWithOther", "multi_with_other"}:
        raw_ids = value.get("optionIds", value.get("option_ids"))
        option_ids = (
            [str(item).strip() for item in raw_ids if str(item).strip()]
            if isinstance(raw_ids, list)
            else []
        )
        return {
            "kind": "multiWithOther",
            "optionIds": option_ids,
            "otherText": str(
                value.get("otherText") or value.get("other_text") or ""
            ).strip(),
        }
    return {"kind": "skipped"} if kind == "skipped" else None


def parse_question_selection(
    instructions: str,
    func_args: dict[str, Any] | None,
) -> dict[str, Any]:
    normalized = normalize_question_args(func_args)
    options = normalized["options"]
    raw = (instructions or "").strip()
    if raw:
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            parsed = None
        if isinstance(parsed, dict):
            raw_answers = parsed.get("answers")
            if isinstance(raw_answers, dict):
                answers = {
                    str(question_id): answer
                    for question_id, value in raw_answers.items()
                    if (answer := _normalize_question_answer(value)) is not None
                }
                response: dict[str, Any] = {"answers": answers}
                method = str(parsed.get("method") or "").strip()
                if method in {"enter", "space", "number_key", "click"}:
                    response["method"] = method
                note = str(parsed.get("note") or "").strip()
                if note:
                    response["note"] = note
                return response
            label = str(parsed.get("label") or parsed.get("text") or "").strip()
            option_id = str(parsed.get("id") or "").strip()
            if label or option_id:
                if not label and option_id:
                    label = next(
                        (
                            option["label"]
                            for option in options
                            if option["id"] == option_id
                        ),
                        option_id,
                    )
                if not option_id:
                    option_id = next(
                        (
                            option["id"]
                            for option in options
                            if option["label"] == label
                        ),
                        "custom",
                    )
                return {"id": option_id, "label": label}
        for option in options:
            if raw in {option["id"], option["label"]}:
                return dict(option)
        return {"id": "custom", "label": raw}
    if options:
        return dict(options[0])
    return {"id": "custom", "label": ""}


# run_command 输出/时长上限（防爆 context / 防挂死）
_CMD_TIMEOUT_SEC = 120
_CMD_OUTPUT_LIMIT = 8000


def _workspace_root(workspace_path: str | None) -> Path:
    if workspace_path:
        return Path(workspace_path).expanduser().resolve()
    from src.workspace import require_workspace

    return require_workspace()


def _read_skill_reference(
    key: str, arguments: dict[str, Any], *, max_chars: int | None = None,
    read_metadata: dict[str, Any] | None = None,
    skill_keys: tuple[str, ...] | None = None,
) -> str:
    """Use the existing reader, confined to one registered Skill directory."""
    from src.agent_skills import missing_skill_message, resolve_skill_file
    from src.ignore_rules import ignored_path_message, is_ignored_path
    from src.rich_read_util import is_rich_read_path
    from src.workspace import WorkspaceError, resolve_allowed_path

    relative = str(arguments.get("path") or "").strip()
    if (
        not relative
        or Path(relative).is_absolute()
        or ".." in Path(relative).parts
        or relative.startswith("~")
    ):
        return "Error executing tool: read_skill path must be relative to the selected Skill directory"
    key, skill_file = resolve_skill_file(key)
    if skill_file is None:
        return missing_skill_message(key, allowed_keys=skill_keys)
    root = skill_file.parent.resolve()
    try:
        target = resolve_allowed_path(relative, workspace_path=str(root))
    except WorkspaceError as exc:
        return f"Error executing tool: {exc}"
    if is_ignored_path(root, relative):
        return f"Error executing tool: {ignored_path_message(relative)}"
    if is_rich_read_path(target):
        return "Error executing tool: read_skill references support text files, not images or PDFs"
    # The resolved path also passes the original ignore rules: a local symlink
    # cannot disguise an ignored target. _read_file rechecks the same root.
    result = _read_file(
        {**arguments, "path": target.relative_to(root).as_posix()},
        workspace_path=str(root), max_chars=max_chars, read_metadata=read_metadata,
    )
    if result.startswith("Error executing tool:"):
        return result
    if read_metadata is not None:
        read_metadata.update(key=key, path=str(target), relativePath=target.relative_to(root).as_posix(),
                             readAt=datetime.now(timezone.utc).isoformat(), declaredVersion=None,
                             bodyCharacters=len(result), source="registered_skill_file")
    return f"Skill reference: {key}\nSource: {target}\n\n{result}"


def _read_file(
    arguments: dict[str, Any], *, workspace_path: str | None,
    max_chars: int | None = None, read_metadata: dict[str, Any] | None = None,
) -> str:
    from src.ignore_rules import ignored_path_message, is_ignored_path
    from src.rich_read_util import (
        is_rich_read_path,
        read_image_workspace_file,
        read_pdf_workspace_file,
    )
    from src.workspace import WorkspaceError, resolve_allowed_path

    relative = str(arguments.get("path") or "").strip()
    if not relative:
        return "Error executing tool: read_file requires `path`"
    root = _workspace_root(workspace_path)
    if is_ignored_path(root, relative):
        return f"Error executing tool: {ignored_path_message(relative)}"
    try:
        target = resolve_allowed_path(relative, workspace_path=str(root))
    except WorkspaceError as exc:
        return f"Error executing tool: {exc}"
    if is_ignored_path(root, str(target.relative_to(root))):
        return f"Error executing tool: {ignored_path_message(relative)}"
    if not target.is_file():
        return f"Error executing tool: not a file: {relative}"
    if is_rich_read_path(target):
        if target.suffix.lower() == ".pdf":
            return read_pdf_workspace_file(target)
        return read_image_workspace_file(target)
    truncated = False
    try:
        if max_chars is None:
            text = target.read_text(encoding="utf-8")
        else:
            # Authoring shares a bounded context; ordinary reads keep offset/limit.
            with target.open(encoding="utf-8") as source:
                text = source.read(max_chars + 1)
            truncated = len(text) > max_chars
            text = text[:max_chars]
    except UnicodeDecodeError:
        return (
            f"Error executing tool: {relative} is not valid UTF-8 text. "
            "Use a reader for its file format, or convert the text encoding before reading."
        )
    if "\x00" in text:
        return (
            f"Error executing tool: {relative} contains binary data, not readable UTF-8 text. "
            "Use a reader for its file format."
        )
    lines = text.splitlines()
    try:
        start = max(0, int(arguments.get("offset") or 1) - 1)
    except (TypeError, ValueError):
        start = 0
    try:
        limit = max(0, int(arguments.get("limit")))
    except (TypeError, ValueError):
        limit = len(lines)
    selected = lines[start : start + limit]
    body = "\n".join(
        f"{line_number}|{line}"
        for line_number, line in enumerate(selected, start=start + 1)
    )
    output_limit = _MAX_READ_CHARS if max_chars is None else min(_MAX_READ_CHARS, max_chars)
    if len(body) > output_limit:
        body = body[:output_limit]
        truncated = True
    if read_metadata is not None:
        read_metadata.update(charactersRead=len(text), truncated=truncated, empty=not text.strip())
    if truncated:
        body += "\n…[truncated]"
    return body or "(empty file)"


def _list_dir(arguments: dict[str, Any], *, workspace_path: str | None) -> str:
    from src.ignore_rules import ignored_path_message, is_ignored_path
    from src.workspace import WorkspaceError, resolve_allowed_path

    relative = str(arguments.get("path") or ".").strip() or "."
    root = _workspace_root(workspace_path)
    try:
        target = resolve_allowed_path(relative, workspace_path=str(root))
    except WorkspaceError as exc:
        return f"Error executing tool: {exc}"
    if is_ignored_path(root, relative, is_dir=True):
        return f"Error executing tool: {ignored_path_message(relative)}"
    if not target.is_dir():
        return f"Error executing tool: not a directory: {relative}"
    try:
        children = sorted(
            target.iterdir(), key=lambda item: (not item.is_dir(), item.name.lower())
        )
    except OSError as exc:
        return f"Error executing tool: {exc}"
    entries: list[str] = []
    for child in children[:_MAX_LIST_ENTRIES]:
        child_relative = str(child.relative_to(root))
        if is_ignored_path(root, child_relative, is_dir=child.is_dir()):
            continue
        entries.append(child.name + ("/" if child.is_dir() else ""))
    if len(children) > _MAX_LIST_ENTRIES:
        entries.append(f"…and {len(children) - _MAX_LIST_ENTRIES} more")
    return "\n".join(entries) if entries else "(empty directory)"


def _grep(arguments: dict[str, Any], *, workspace_path: str | None) -> str:
    from src.ignore_rules import is_ignored_path
    from src.workspace import WorkspaceError, resolve_allowed_path

    pattern = str(arguments.get("pattern") or "")
    if not pattern:
        return "Error executing tool: grep requires `pattern`"
    relative = str(arguments.get("path") or ".").strip() or "."
    root = _workspace_root(workspace_path)
    try:
        scope = resolve_allowed_path(relative, workspace_path=str(root))
    except WorkspaceError as exc:
        return f"Error executing tool: {exc}"
    if is_ignored_path(root, relative, is_dir=scope.is_dir()):
        return "(no matches)"
    flags = re.IGNORECASE if bool(arguments.get("case_insensitive")) else 0
    try:
        expression = re.compile(pattern, flags)
    except re.error as exc:
        return f"Error executing tool: invalid pattern: {exc}"
    hits: list[str] = []
    candidates = [scope] if scope.is_file() else scope.rglob("*")
    for candidate in candidates:
        if not candidate.is_file():
            continue
        candidate_relative = str(candidate.relative_to(root))
        if is_ignored_path(root, candidate_relative):
            continue
        try:
            # A traversal entry can be a symlink even when the search root is
            # valid. Read only the same resolved paths accepted by read_file.
            target = resolve_allowed_path(candidate_relative, workspace_path=str(root))
            if is_ignored_path(root, str(target.relative_to(root))):
                continue
            if target.stat().st_size > 2_000_000:
                continue
            lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
        except WorkspaceError:
            continue
        except OSError:
            continue
        for line_number, line in enumerate(lines, start=1):
            if expression.search(line):
                hits.append(f"{candidate_relative}:{line_number}:{line}")
                if len(hits) >= _MAX_GREP_HITS:
                    return "\n".join(hits)
    return "\n".join(hits) if hits else "(no matches)"


def _search_replace(arguments: dict[str, Any], *, workspace_path: str | None) -> str:
    from src.workspace import WorkspaceError, resolve_allowed_path

    relative = str(arguments.get("path") or "").strip()
    old = arguments.get("old_string")
    new = arguments.get("new_string")
    replace_all = bool(arguments.get("replace_all"))
    if not relative:
        return "Error executing tool: search_replace requires `path`"
    if old is None or new is None:
        return (
            "Error executing tool: search_replace requires `old_string` and "
            "`new_string`"
        )
    old_text = str(old)
    new_text = str(new)
    if not old_text or old_text == new_text:
        return "Error executing tool: old_string must be non-empty and different"
    root = _workspace_root(workspace_path)
    try:
        target = resolve_allowed_path(relative, workspace_path=str(root))
    except WorkspaceError as exc:
        return f"Error executing tool: {exc}"
    if not target.is_file():
        return f"Error executing tool: not a file: {relative}"
    try:
        contents = target.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return (
            f"Error executing tool: {relative} is not valid UTF-8 text. "
            "Use an editor for its file format, or convert the text encoding before editing."
        )
    if "\x00" in contents:
        return (
            f"Error executing tool: {relative} contains binary data, not editable UTF-8 text. "
            "Use an editor for its file format."
        )
    count = contents.count(old_text)
    if count == 0:
        return "Error executing tool: old_string not found in file"
    if count > 1 and not replace_all:
        return (
            f"Error executing tool: old_string found {count} times; pass "
            "replace_all=true or provide a more unique old_string"
        )
    run_id = _background_run_id()
    if run_id:
        from src.file_rewind import snapshot_before_write

        snapshot_before_write(run_id, relative)
    updated = (
        contents.replace(old_text, new_text)
        if replace_all
        else contents.replace(old_text, new_text, 1)
    )
    target.write_text(updated, encoding="utf-8")
    changed_relative = str(target.relative_to(root))
    return json.dumps(
        {
            "ok": True,
            "path": changed_relative,
            "replacements": count if replace_all else 1,
            "changed_paths": [changed_relative],
        },
        ensure_ascii=False,
    )


def _background_run_id() -> str | None:
    from src.bg_jobs import get_bg_job_context

    context = get_bg_job_context()
    if not context:
        return None
    return str(context.get("run_id") or "").strip() or None


def _resolve_workspace_root(workspace_path: str | None) -> Path:
    if workspace_path:
        root = Path(workspace_path).expanduser().resolve()
        if not root.is_dir():
            raise ValueError(f"workspace does not exist: {root}")
        return root
    from src.workspace import require_workspace

    return require_workspace()


def _run_terminal_command(
    arguments: dict[str, Any], *, workspace_path: str | None
) -> str:
    command = str(arguments.get("command") or "").strip()
    if not command:
        return "Error executing tool: run_terminal_cmd requires `command`"
    try:
        root = _resolve_workspace_root(workspace_path)
    except Exception as exc:
        return f"Error executing tool: {exc}"
    try:
        from src.workspace import assert_strict_sandbox_command

        assert_strict_sandbox_command(command, root)
    except Exception as exc:
        return f"Error executing tool: {exc}"

    run_id = _background_run_id()
    if bool(arguments.get("background")):
        if not run_id:
            return (
                "Error executing tool: background commands require an active Chat "
                "run context"
            )
        from src.bg_jobs import start_job
        from src.foreground_shell import get_foreground_context

        tool_source = (get_foreground_context() or {}).get("tool_source")
        try:
            job = start_job(run_id, command, str(root), tool_source=tool_source)
        except ValueError as exc:
            return f"Error executing tool: {exc}"
        if job["status"] == "failed":
            return (
                f"Error executing tool: background command failed (job_id={job['id']})\n"
                + str(job.get("output") or "")[:_CMD_OUTPUT_LIMIT]
            )
        return json.dumps(
            {
                "ok": True,
                "job_id": job["id"],
                "status": job["status"],
                "title": job.get("title") or command[:60],
            },
            ensure_ascii=False,
        )

    try:
        timeout = int(arguments.get("timeout_sec") or _CMD_TIMEOUT_SEC)
    except (TypeError, ValueError):
        timeout = _CMD_TIMEOUT_SEC
    timeout = max(1, min(timeout, 300))

    if run_id:
        from src.foreground_shell import ForegroundCommandCancelled, start_foreground, wait_foreground

        try:
            foreground = start_foreground(run_id, command, str(root))
        except Exception as exc:
            return f"Error executing tool: {exc}"
        try:
            output, transferred, exit_code = wait_foreground(
                foreground, timeout_sec=float(timeout)
            )
        except ForegroundCommandCancelled as cancelled:
            evidence = f"\n[output]\n{cancelled.output[:_CMD_OUTPUT_LIMIT]}" if cancelled.output else ""
            return f"Error executing tool: command cancelled: {cancelled}{evidence}"
        if transferred is not None:
            return json.dumps(
                {
                    "ok": True,
                    "transferred_to_background": True,
                    "job_id": transferred["id"],
                    "status": transferred["status"],
                    "title": transferred["title"],
                    "output_prefix": output[:2000] if output else "",
                },
                ensure_ascii=False,
            )
        combined = output
        if len(combined) > _CMD_OUTPUT_LIMIT:
            combined = combined[:_CMD_OUTPUT_LIMIT] + "\n…[truncated]"
        if exit_code is None:
            evidence = f"\n[output]\n{combined}" if combined else ""
            return f"Error executing tool: command timed out after {timeout}s{evidence}"
        from src.shell_result import format_terminal_tool_result

        return format_terminal_tool_result(exit_code, combined)

    from src.subprocess_isolation import command_shell, stop_owned_process

    shell = command_shell()
    with subprocess.Popen(
        command,
        shell=True,
        cwd=str(root),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env={**os.environ, "PWD": str(root)},
        executable=shell,
        start_new_session=os.name != "nt",
    ) as proc:
        try:
            stdout, stderr = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            stop_owned_process(proc, proc.pid if os.name != "nt" else None)
            stdout, stderr = proc.communicate()
            partial = "\n".join(part for part in (stdout, stderr) if part)
            return f"Error executing tool: command timed out after {timeout}s\n{partial[:_CMD_OUTPUT_LIMIT]}"
    combined = stdout or ""
    if (stderr or "").strip():
        combined = (
            f"{combined}\n[stderr]\n{stderr}"
            if combined
            else f"[stderr]\n{stderr}"
        )
    if len(combined) > _CMD_OUTPUT_LIMIT:
        combined = combined[:_CMD_OUTPUT_LIMIT] + "\n…[truncated]"
    from src.shell_result import format_terminal_tool_result

    return format_terminal_tool_result(proc.returncode, combined)


def _run_git(args: list[str], *, cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )


def _git_status(*, workspace_path: str | None) -> str:
    try:
        root = _resolve_workspace_root(workspace_path)
        proc = _run_git(["status", "--short", "--branch"], cwd=root)
    except Exception as exc:
        return f"Error executing tool: {exc}"
    if proc.returncode != 0:
        error = (proc.stderr or proc.stdout or "git status failed").strip()
        return f"Error executing tool: {error}"
    return (proc.stdout or "").strip() or "(clean)"


def _git_diff(arguments: dict[str, Any], *, workspace_path: str | None) -> str:
    try:
        root = _resolve_workspace_root(workspace_path)
        paths = [
            str(path).strip()
            for path in arguments.get("paths") or []
            if str(path).strip()
        ]
        args = ["diff", "--staged"] if bool(arguments.get("staged")) else ["diff"]
        if paths:
            args.extend(["--", *paths])
        proc = _run_git(args, cwd=root)
    except Exception as exc:
        return f"Error executing tool: {exc}"
    if proc.returncode not in {0, 1}:
        error = (proc.stderr or proc.stdout or "git diff failed").strip()
        return f"Error executing tool: {error}"
    output = proc.stdout or ""
    if len(output) > _MAX_READ_CHARS:
        output = output[:_MAX_READ_CHARS] + "\n…[truncated]"
    return output.strip() or "(no diff)"


def _git_commit(arguments: dict[str, Any], *, workspace_path: str | None) -> str:
    message = str(arguments.get("message") or "").strip()
    if not message:
        return "Error executing tool: git_commit requires `message`"
    try:
        root = _resolve_workspace_root(workspace_path)
        paths = [
            str(path).strip()
            for path in arguments.get("paths") or []
            if str(path).strip()
        ]
        add = _run_git(["add", "--", *paths] if paths else ["add", "-A"], cwd=root)
        if add.returncode != 0:
            error = (add.stderr or add.stdout or "git add failed").strip()
            return f"Error executing tool: {error}"
        commit = _run_git(["commit", "-m", message], cwd=root)
        if commit.returncode != 0:
            error = (commit.stderr or commit.stdout or "git commit failed").strip()
            return f"Error executing tool: {error}"
        head = _run_git(["rev-parse", "--short", "HEAD"], cwd=root)
    except Exception as exc:
        return f"Error executing tool: {exc}"
    return json.dumps(
        {
            "ok": True,
            "message": message,
            "sha": (head.stdout or "").strip() if head.returncode == 0 else "",
            "stdout": (commit.stdout or "").strip(),
        },
        ensure_ascii=False,
    )


def _web_fetch(arguments: dict[str, Any]) -> str:
    from src.preferences_storage import load_allow_network
    from src.web_fetch_util import (
        extract_serp_query,
        fetch_url_text,
        is_search_engine_serp_url,
        serp_redirect_error_message,
    )

    if not load_allow_network():
        return (
            "Error executing tool: web_fetch is disabled. Enable Allow network "
            "in Settings first."
        )
    url = str(arguments.get("url") or "").strip()
    if not url:
        return "Error executing tool: web_fetch requires `url`"
    try:
        timeout = int(arguments.get("timeout_sec") or 20)
    except (TypeError, ValueError):
        timeout = 20
    if is_search_engine_serp_url(url):
        query = extract_serp_query(url)
        if not query:
            return f"Error executing tool: {serp_redirect_error_message(url)}"
        from src.web_search_util import search_web

        try:
            payload = search_web(query, max_results=5)
        except Exception as exc:
            return (
                f"Error executing tool: {serp_redirect_error_message(url)} " f"({exc})"
            )
        return json.dumps(
            {
                **payload,
                "redirected_from_web_fetch": True,
                "original_url": url,
                "note": (
                    "web_fetch received a search-result URL, so web_search ran "
                    "instead. Fetch at most one or two concrete result URLs next."
                ),
            },
            ensure_ascii=False,
        )
    try:
        payload = fetch_url_text(url, timeout_sec=timeout)
    except ValueError as exc:
        return f"Error executing tool: {exc}"
    return json.dumps(payload, ensure_ascii=False)


def _web_search(arguments: dict[str, Any]) -> str:
    from src.preferences_storage import load_allow_network

    if not load_allow_network():
        return (
            "Error executing tool: web_search is disabled. Enable Allow network "
            "in Settings first."
        )
    query = str(arguments.get("query") or "").strip()
    if not query:
        return "Error executing tool: web_search requires `query`"
    try:
        max_results = int(arguments.get("max_results") or 5)
    except (TypeError, ValueError):
        max_results = 5
    from src.web_search_util import search_web

    try:
        payload = search_web(query, max_results=max_results)
    except Exception as exc:
        return f"Error executing tool: web search failed: {exc}"
    return json.dumps(payload, ensure_ascii=False)


def _generate_image(arguments: dict[str, Any], *, check_cancelled: Callable[[], None] | None = None) -> str:
    from src.image_router import (
        generate_image_for_model,
        persist_generated_image,
        resolve_configured_image_model,
    )
    from src.video_router import workspace_media_api_path

    prompt = str(arguments.get("prompt") or "").strip()
    if not prompt:
        return "Error executing tool: generate_image requires `prompt`"
    from src.models_config import get_router

    resolved = resolve_configured_image_model(get_router())
    if resolved is None:
        return (
            "Error executing tool: no image model API key configured. Add an "
            "image model key in Settings → Models, then retry generate_image. "
            "Do not write an HTML page as a substitute."
        )
    spec, api_key = resolved
    stem = str(arguments.get("filename_stem") or "").strip() or None
    try:
        if check_cancelled is not None:
            check_cancelled()
        result = generate_image_for_model(spec, prompt, api_key=api_key)
        if check_cancelled is not None:
            check_cancelled()
        result = persist_generated_image(result, filename_stem=stem)
    except Exception as exc:
        if check_cancelled is not None:
            check_cancelled()
        return (
            f"Error executing tool: image generation failed ({exc}). "
            "Do not write an HTML page as a substitute."
        )
    local_path = str(result.get("local_media_path") or "").strip()
    payload = {
        "ok": True,
        "model_id": spec.id,
        "local_media_path": local_path,
        "message": (
            f"Image generated with {spec.name} and saved to `{local_path}`."
            if local_path
            else f"Image generated with {spec.name}."
        ),
        "preview_markdown": (
            f"![Generated image]({workspace_media_api_path(local_path)})"
            if local_path
            else ""
        ),
    }
    return json.dumps(payload, ensure_ascii=False)


def _generate_video(arguments: dict[str, Any], *, check_cancelled: Callable[[], None] | None = None) -> str:
    from src.video_router import (
        generate_video_for_model,
        persist_generated_video,
        resolve_configured_video_model,
        workspace_media_api_path,
    )

    prompt = str(arguments.get("prompt") or "").strip()
    if not prompt:
        return "Error executing tool: generate_video requires `prompt`"
    from src.models_config import get_router

    resolved = resolve_configured_video_model(get_router())
    if resolved is None:
        return (
            "Error executing tool: no video model API key configured. Add a "
            "video model key in Settings → Models, then retry generate_video. "
            "Do not write an HTML page as a substitute."
        )
    spec, api_key = resolved
    try:
        if check_cancelled is not None:
            check_cancelled()
        result = generate_video_for_model(spec, prompt, api_key=api_key)
        if check_cancelled is not None:
            check_cancelled()
        result = persist_generated_video(result, check_cancelled=check_cancelled)
    except Exception as exc:
        if check_cancelled is not None:
            check_cancelled()
        return (
            f"Error executing tool: video generation failed ({exc}). "
            "Do not write an HTML page as a substitute."
        )
    local_path = str(result.get("local_media_path") or "").strip()
    payload = {
        "ok": True,
        "model_id": spec.id,
        "local_media_path": local_path,
        "message": (
            f"Video generated with {spec.name} and saved to `{local_path}`."
            if local_path
            else f"Video generated with {spec.name}."
        ),
        "preview_markdown": (
            f"[video: {workspace_media_api_path(local_path)}]" if local_path else ""
        ),
    }
    return json.dumps(payload, ensure_ascii=False)


def _diagnostics(arguments: dict[str, Any], *, workspace_path: str | None) -> str:
    from src.code_diagnostics import run_code_diagnostics, store_pending_diagnostics

    root = _resolve_workspace_root(workspace_path)
    raw_paths = arguments.get("paths")
    paths = (
        [str(item) for item in raw_paths if str(item).strip()]
        if isinstance(raw_paths, list)
        else None
    )
    issues = run_code_diagnostics(root, paths)
    run_id = _background_run_id()
    if run_id:
        store_pending_diagnostics(run_id, issues)
    return json.dumps({"count": len(issues), "issues": issues}, ensure_ascii=False)


def execute_builtin_tool(
    tool_name: str,
    arguments: dict[str, Any],
    *,
    workspace_path: str | None = None,
    skill_read: dict[str, Any] | None = None,
    skill_keys: tuple[str, ...] | None = None,
    skill_invocations: tuple[str, ...] = (),
    explicit_skill_keys: tuple[str, ...] = (),
    check_cancelled: Callable[[], None] | None = None,
) -> str:
    if tool_name == "read_file":
        return _read_file(arguments, workspace_path=workspace_path)
    if tool_name == "list_dir":
        return _list_dir(arguments, workspace_path=workspace_path)
    if tool_name == "grep":
        return _grep(arguments, workspace_path=workspace_path)
    if tool_name == "search_replace":
        return _search_replace(arguments, workspace_path=workspace_path)
    if tool_name == "apply_patch":
        from src.apply_patch import (
            ApplyPatchError,
            apply_patch_in_workspace,
            extract_patch_paths,
            format_apply_patch_result,
            parse_patch,
        )
        from src.artifact_layout import (
            block_html_for_non_page_intent,
            current_user_turn_text,
            rewrite_apply_patch_paths,
        )

        patch = str(arguments.get("patch", "")).strip()
        if not patch:
            return "Error executing tool: apply_patch requires non-empty `patch`"
        user_text = current_user_turn_text()
        for path in extract_patch_paths(patch):
            blocked = block_html_for_non_page_intent(
                path,
                user_text=user_text,
            )
            if blocked:
                return f"Error executing tool: {blocked}"
        patch, relocated_paths = rewrite_apply_patch_paths(
            patch,
            user_text=user_text,
        )
        try:
            # Reject invalid syntax before writing files or creating rewind entries.
            parse_patch(patch)
            run_id = _background_run_id()
            if run_id:
                from src.file_rewind import snapshot_paths_before_write

                snapshot_paths_before_write(run_id, extract_patch_paths(patch))
            result = format_apply_patch_result(
                apply_patch_in_workspace(patch, workspace_path=workspace_path)
            )
            if relocated_paths:
                payload = json.loads(result)
                payload["relocated_paths"] = relocated_paths
                payload["relocation_root"] = ".clutch/artifacts"
                return json.dumps(payload, ensure_ascii=False)
            return result
        except ApplyPatchError as exc:
            return f"Error executing tool: {exc}"
        except Exception as exc:
            return f"Error executing tool: {exc}"
    if tool_name == "diagnostics":
        return _diagnostics(arguments, workspace_path=workspace_path)
    if tool_name == "generate_image":
        return _generate_image(arguments, check_cancelled=check_cancelled)
    if tool_name == "generate_video":
        return _generate_video(arguments, check_cancelled=check_cancelled)
    if tool_name == "todo_write":
        todos = normalize_todo_items(arguments)
        if not todos:
            return "Error executing tool: todo_write requires a non-empty `todos` array"
        lines = [
            f"- [{item['status']}] {item['id']}: {item['content']}" for item in todos
        ]
        return f"Updated {len(todos)} todo(s):\n" + "\n".join(lines)
    if tool_name == "goal_write":
        goal = normalize_goal_args(arguments)
        status = "completed" if goal["done"] else f"{goal['progress']}%"
        return f"Updated goal: {goal['title']} ({status})"
    if tool_name == "remember_preference":
        from src.cross_session_memory import add_entry
        from src.preferences_storage import load_cross_session_memory_enabled

        if not load_cross_session_memory_enabled():
            return (
                "Error executing tool: cross-session memory is disabled in "
                "Settings. Ask the user to enable Memory first."
            )
        text = str(arguments.get("text") or "").strip()
        if not text:
            return "Error executing tool: remember_preference requires `text`"
        try:
            entry = add_entry(
                text,
                source_run_id=_background_run_id(),
            )
        except ValueError as exc:
            return f"Error executing tool: {exc}"
        return json.dumps(
            {
                "ok": True,
                "id": entry["id"],
                "text": entry["text"],
                "deduplicated": bool(entry.get("deduplicated")),
            },
            ensure_ascii=False,
        )
    if tool_name == "propose_plan":
        plan = normalize_plan_args(arguments)
        if not plan["steps"]:
            return (
                "Error executing tool: propose_plan requires a non-empty `steps` array"
            )
        numbered = "\n".join(
            f"{index}. {step}" for index, step in enumerate(plan["steps"], 1)
        )
        rationale = f"\nRationale: {plan['summary']}" if plan["summary"] else ""
        return (
            f"Plan approved by the user: {plan['title']}\n"
            f"Steps:\n{numbered}{rationale}\n"
            "Proceed to implement these steps with the available tools. "
            "Do not call propose_plan again unless the user asks to revise."
        )
    if tool_name == "ask_user_question":
        question = normalize_question_args(arguments)
        selected = arguments.get("selected")
        if isinstance(selected, dict):
            raw_answers = selected.get("answers")
            if isinstance(raw_answers, dict):
                answer_lines: list[str] = []
                for item in question["questions"]:
                    answer = raw_answers.get(item["id"])
                    if not isinstance(answer, dict):
                        continue
                    option_labels = {
                        option["id"]: option["label"] for option in item["options"]
                    }
                    kind = str(answer.get("kind") or "")
                    if kind == "single":
                        value = option_labels.get(
                            str(answer.get("optionId") or ""),
                            str(answer.get("optionId") or ""),
                        )
                    elif kind in {"multi", "multiWithOther"}:
                        option_ids = answer.get("optionIds")
                        labels = (
                            [
                                option_labels.get(str(option_id), str(option_id))
                                for option_id in option_ids
                            ]
                            if isinstance(option_ids, list)
                            else []
                        )
                        other = str(answer.get("otherText") or "").strip()
                        if other:
                            labels.append(other)
                        value = "、".join(label for label in labels if label)
                    elif kind == "other":
                        value = str(answer.get("text") or "").strip()
                    else:
                        value = "已跳过"
                    answer_lines.append(f"- {item['question']}: {value or '未作答'}")
                if answer_lines:
                    return (
                        "User answered the structured questions:\n"
                        + "\n".join(answer_lines)
                        + "\nProceed with these choices; do not ask the same questions again."
                    )
            label = str(selected.get("label") or "").strip()
            option_id = str(selected.get("id") or "").strip()
            if label:
                suffix = f" (id={option_id})" if option_id else ""
                return (
                    f"User selected: {label}{suffix}. "
                    "Proceed with this choice; do not ask the same question again."
                )
        if isinstance(selected, str) and selected.strip():
            return (
                f"User selected: {selected.strip()}. "
                "Proceed with this choice; do not ask the same question again."
            )
        labels = ", ".join(option["label"] for option in question["options"])
        return (
            f"Question presented to user: {question['question']}\n"
            f"Options: {labels or '(none)'}\n"
            "Awaiting selection."
        )
    if is_submit_verification_tool(tool_name):
        report = normalize_verification_report(arguments)
        if not report["steps"]:
            return (
                "Error executing tool: submit_verification requires a non-empty "
                "`steps` array"
            )
        lines = [
            f"- [{step['status']}] {step['name']}"
            + (f": {step['detail']}" if step.get("detail") else "")
            for step in report["steps"]
        ]
        actions = report.get("nextActions") or []
        action_block = ""
        if actions:
            action_block = "\nNext actions:\n" + "\n".join(
                f"- {action}" for action in actions
            )
        summary = str(report.get("summary") or "")
        summary_line = f"\nSummary: {summary}" if summary else ""
        return (
            "Verification report recorded (model supplied; not an execution result): "
            f"{report['conclusion'].upper()} — {report['title']}\n"
            + "\n".join(lines)
            + summary_line
            + action_block
        )
    if is_submit_diff_summary_tool(tool_name):
        card = normalize_diff_summary(arguments, enrich=True)
        if not card["files"]:
            return (
                "Error executing tool: submit_diff_summary requires a non-empty "
                "`files` array"
            )
        lines = [
            f"- [{entry.get('status') or 'M'}] {entry['path']}"
            + (f": {entry['summary']}" if entry.get("summary") else "")
            for entry in card["files"]
        ]
        summary = str(card.get("summary") or "")
        summary_line = f"\nSummary: {summary}" if summary else ""
        return (
            f"Diff summary published: {card['title']}\n"
            + "\n".join(lines)
            + summary_line
        )
    if is_read_skill_tool(tool_name):
        from src.agent_skills import (
            load_skill_body, missing_skill_message, resolve_skill_file,
            skill_requires_user_invocation,
        )

        key = str(arguments.get("key") or arguments.get("skill") or "").strip()
        if not key:
            return "Error executing tool: read_skill requires `key`"
        # Host scope and user provenance are never read from model arguments.
        if skill_keys is not None:
            if key not in skill_keys:
                return f"Error executing tool: Skill `{key}` was not accepted for this task"
        try:
            key, path = resolve_skill_file(key)
            if (key in explicit_skill_keys or skill_requires_user_invocation(path)) and key not in skill_invocations:
                return f"Error executing tool: Skill `{key}` requires explicit user invocation"
            if "path" in arguments:
                return _read_skill_reference(key, arguments, skill_keys=skill_keys, read_metadata=skill_read)
            body = load_skill_body(key, read_metadata=skill_read)
        except ValueError as exc:
            return f"Error executing tool: {exc}"
        if not body:
            return missing_skill_message(key, allowed_keys=skill_keys)
        return body
    if is_delegate_subtask_tool(tool_name):
        from src.subagent_runner import (
            default_subtask_max_steps,
            delegate_result_json,
            get_delegate_context,
            run_subagent,
        )

        context = get_delegate_context()
        if not context:
            return (
                "Error executing tool: delegate_subtask requires an active Chat "
                "agent context"
            )
        task_type = str(arguments.get("type") or "explore")
        raw_max = context.get("max_steps")
        max_steps = (
            int(raw_max)
            if raw_max is not None
            else default_subtask_max_steps(task_type)
        )
        try:
            card = run_subagent(
                task_type=task_type,
                prompt=str(arguments.get("prompt") or ""),
                title=str(arguments.get("title") or "") or None,
                servers=list(context.get("servers") or []),
                model_id=context.get("model_id"),
                on_log=context.get("on_log"),
                on_subtask_update=context.get("on_subtask_update"),
                max_steps=max_steps,
                permission_mode=str(context.get("permission_mode") or "auto_edit"),
                pause_on_risky=bool(context.get("pause_on_risky", True)),
                subtask_id=context.get("subtask_id"),
                parent_tool_call_id=context.get("parent_tool_call_id"),
                react_runner=context.get("react_runner"),
                callbacks_factory=context.get("callbacks_factory"),
                workspace_path=context.get("workspace_path"),
                check_cancelled=context.get("check_cancelled"),
                get_skill_invocations=context.get("get_skill_invocations"),
            )
        except Exception as exc:
            if context.get("check_cancelled"):
                context["check_cancelled"]()
            return f"Error executing tool: {exc}"
        if card["status"] == "failed":
            return f"Error executing tool: delegate_subtask failed: {delegate_result_json(card)}"
        return delegate_result_json(card)
    if tool_name == "run_command":
        command = str(arguments.get("command", "")).strip()
        if not command:
            return "Error executing tool: run_command requires non-empty `command`"
        return _run_terminal_command({"command": command}, workspace_path=workspace_path)
    if tool_name == "run_terminal_cmd":
        return _run_terminal_command(arguments, workspace_path=workspace_path)
    if tool_name == "list_background_jobs":
        run_id = _background_run_id()
        if not run_id:
            return (
                "Error executing tool: list_background_jobs requires an active Chat "
                "run context"
            )
        from src.bg_jobs import list_jobs

        return json.dumps(list_jobs(run_id), ensure_ascii=False)
    if tool_name == "kill_background_job":
        run_id = _background_run_id()
        if not run_id:
            return (
                "Error executing tool: kill_background_job requires an active Chat "
                "run context"
            )
        job_id = str(arguments.get("job_id") or "").strip()
        if not job_id:
            return "Error executing tool: kill_background_job requires `job_id`"
        from src.bg_jobs import kill_job

        killed = kill_job(run_id, job_id)
        if killed is None:
            return f"Error executing tool: background job `{job_id}` not found"
        return json.dumps(killed, ensure_ascii=False)
    if tool_name == "git_status":
        return _git_status(workspace_path=workspace_path)
    if tool_name == "git_diff":
        return _git_diff(arguments, workspace_path=workspace_path)
    if tool_name == "git_commit":
        return _git_commit(arguments, workspace_path=workspace_path)
    if tool_name == "web_fetch":
        return _web_fetch(arguments)
    if tool_name == "web_search":
        return _web_search(arguments)
    return f"Error executing tool: unknown builtin tool {tool_name}"
