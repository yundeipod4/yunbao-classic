"""Per-command allow/ask/deny rules and dangerous-command force-ask."""

from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Literal

RuleAction = Literal["allow", "ask", "deny"]


class PermissionRulesError(RuntimeError):
    """Unreadable policy is an execution fault, not an empty policy."""

    code = "permission_rules_unavailable"


_DANGEROUS_PATTERNS = (
    re.compile(r"\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive)", re.I),
    re.compile(r"\bsudo\b", re.I),
    re.compile(r"\bchmod\s+777\b", re.I),
    re.compile(r"\bmkfs\b", re.I),
    re.compile(r"\bdd\s+if=", re.I),
    re.compile(r">\s*/dev/sd", re.I),
)


def _rules_file() -> Path:
    from src.preferences_storage import preferences_dir

    path = preferences_dir()
    path.mkdir(parents=True, exist_ok=True)
    return path / "permission_rules.json"


def load_permission_rules() -> list[dict[str, str]]:
    path = _rules_file()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return normalize_permission_rules(raw)
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as exc:
        raise PermissionRulesError(
            f"permission-rules 读取失败：{path}；未按空规则执行。请修复规则文件后重试。"
        ) from exc


def normalize_permission_rules(raw: Any) -> list[dict[str, str]]:
    if not isinstance(raw, list):
        raise ValueError("permission-rules must be a list")
    rules: list[dict[str, str]] = []
    for item in raw:
        if (
            not isinstance(item, dict)
            or not isinstance(item.get("pattern"), str)
            or not isinstance(item.get("action"), str)
        ):
            raise ValueError("permission-rules require string pattern and action")
        pattern = item["pattern"].strip()
        action = item["action"].strip().lower()
        if not pattern or action not in {"allow", "ask", "deny"}:
            raise ValueError("permission-rules require a nonempty pattern and allow/ask/deny")
        rules.append({"pattern": pattern, "action": action})
    return rules


def save_permission_rules(rules: list[dict[str, Any]]) -> list[dict[str, str]]:
    cleaned = normalize_permission_rules(rules)
    path = _rules_file()
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent,
            prefix=".permission-rules-", suffix=".tmp", delete=False,
        ) as output:
            temporary = Path(output.name)
            output.write(json.dumps(cleaned, indent=2, ensure_ascii=False))
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return cleaned


def extract_shell_command(tool_name: str, func_args: dict[str, Any]) -> str:
    del tool_name
    for key in ("command", "cmd", "script", "code"):
        raw = func_args.get(key)
        if raw is not None and str(raw).strip():
            return str(raw).strip()
    return ""


def is_dangerous_command(command: str) -> bool:
    text = str(command or "").strip()
    return bool(text) and any(pattern.search(text) for pattern in _DANGEROUS_PATTERNS)


def match_rule(
    command: str,
    rules: list[dict[str, str]] | None = None,
) -> RuleAction | None:
    text = str(command or "").strip()
    if not text:
        return None
    for rule in rules if rules is not None else load_permission_rules():
        pattern = str(rule.get("pattern") or "")
        if not pattern:
            continue
        try:
            matches = bool(re.search(pattern, text, flags=re.I))
        except re.error:
            matches = pattern.lower() in text.lower()
        if matches:
            return rule["action"]  # type: ignore[return-value]
    return None


def resolve_tool_gate(
    *,
    tool_name: str,
    func_args: dict[str, Any],
    permission_mode: str,
    rules: list[dict[str, str]] | None = None,
) -> RuleAction | None:
    command = extract_shell_command(tool_name, func_args)
    ruled = match_rule(command, rules) if command else None
    if ruled == "deny":
        return "deny"
    if ruled == "ask" or (command and is_dangerous_command(command)):
        return "ask"
    if ruled == "allow":
        return "allow"
    return None
