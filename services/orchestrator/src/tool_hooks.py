"""User/project PreToolUse and PostToolUse deny hooks (Clutch D17)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class HookVerdict:
    allowed: bool
    reason: str = ""
    phase: str = "PreToolUse"


class HookConfigurationError(ValueError):
    """An existing policy cannot be interpreted; it must not silently vanish."""


def _user_hooks_path() -> Path:
    from src.preferences_storage import preferences_dir

    return preferences_dir() / "hooks.json"


def _project_hooks_path() -> Path | None:
    try:
        from src.workspace import require_workspace

        root = require_workspace()
    except Exception:
        return None
    return root / ".clutch" / "hooks.json"


def _pack_hooks_paths() -> list[Path]:
    try:
        from src.capability_pack import installed_pack_hooks_paths

        return installed_pack_hooks_paths()
    except (OSError, ValueError) as exc:
        raise HookConfigurationError(f"Cannot discover installed pack hooks: {exc}") from exc


def _load_hooks_file(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (json.JSONDecodeError, OSError) as exc:
        raise HookConfigurationError(f"Invalid hook configuration {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise HookConfigurationError(f"Invalid hook configuration {path}: expected an object")
    for phase in ("PreToolUse", "PostToolUse", "pretooluse", "posttooluse"):
        if phase in data and (not isinstance(data[phase], list) or any(not isinstance(item, dict) for item in data[phase])):
            raise HookConfigurationError(f"Invalid hook configuration {path}: {phase} must be a list of rules")
    return data


def _merged_rules(phase: str) -> list[dict[str, Any]]:
    project = _project_hooks_path()
    paths = [_user_hooks_path(), *_pack_hooks_paths(), *([project] if project else [])]
    rules: list[dict[str, Any]] = []
    for path in paths:
        blob = _load_hooks_file(path)
        chunk = blob.get(phase) or blob.get(phase.lower())
        if isinstance(chunk, list):
            rules.extend(dict(item) for item in chunk if isinstance(item, dict))
    return rules


def _regex_match(pattern: str, value: str) -> bool:
    try:
        return bool(re.search(pattern, value, re.I))
    except re.error:
        return pattern.lower() in value.lower()


def _tool_matches(rule: dict[str, Any], tool_name: str) -> bool:
    pattern = str(rule.get("tool") or rule.get("name") or "*").strip()
    return not pattern or pattern == "*" or _regex_match(pattern, tool_name)


def _path_matches(rule: dict[str, Any], tool_name: str, func_args: dict[str, Any]) -> bool:
    pattern = str(rule.get("path_pattern") or rule.get("path") or "").strip()
    if not pattern:
        return True
    if tool_name.lower().replace("-", "_").split("__")[-1] == "apply_patch":
        from src.apply_patch import extract_patch_paths
        from src.artifact_layout import current_user_turn_text, rewrite_apply_patch_paths

        patch, _ = rewrite_apply_patch_paths(
            str(func_args.get("patch") or ""), user_text=current_user_turn_text(),
        )
        paths = extract_patch_paths(patch)
        if paths:
            # Use the executor's original layout/parser, including later files
            # and move destinations. A patch has no single path argument.
            return any(_regex_match(pattern, path) for path in paths)
    path = str(func_args.get("path") or func_args.get("file_path") or "").strip()
    return not path or _regex_match(pattern, path)


def _evaluate(
    phase: str, tool_name: str, func_args: dict[str, Any], *, result_str: str | None = None,
) -> HookVerdict:
    try:
        rules = _merged_rules(phase)
    except HookConfigurationError as exc:
        return HookVerdict(allowed=False, reason=str(exc), phase=phase)
    for rule in rules:
        action = str(rule.get("action") or "deny").strip().lower()
        if action not in {"deny", "block", "reject"}:
            continue
        if not _tool_matches(rule, tool_name) or not _path_matches(rule, tool_name, func_args):
            continue
        if result_str is not None:
            pattern = str(rule.get("result_pattern") or "").strip()
            if pattern and not _regex_match(pattern, result_str):
                continue
        reason = str(rule.get("reason") or rule.get("message") or "Hook denied this tool call.")
        return HookVerdict(allowed=False, reason=reason, phase=phase)
    return HookVerdict(allowed=True, phase=phase)


def evaluate_pretool(tool_name: str, func_args: dict[str, Any]) -> HookVerdict:
    return _evaluate("PreToolUse", tool_name, func_args or {})


def evaluate_posttool(
    tool_name: str,
    func_args: dict[str, Any],
    result_str: str,
) -> HookVerdict:
    return _evaluate("PostToolUse", tool_name, func_args or {}, result_str=result_str)


def format_hook_denial_message(verdict: HookVerdict, tool_name: str) -> str:
    return f"Hook {verdict.phase} blocked `{tool_name}`: {verdict.reason}"
