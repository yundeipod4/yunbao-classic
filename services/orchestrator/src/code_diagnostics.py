"""Lightweight run-owned code diagnostics (Clutch v1.3.0 D24)."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

from src.preferences_storage import tr

_pending_by_run: dict[str, list[dict[str, Any]]] = {}
_MAX_ISSUES = 200


def store_pending_diagnostics(run_id: str, issues: list[dict[str, Any]]) -> None:
    if run_id:
        _pending_by_run[run_id] = [dict(item) for item in issues[:_MAX_ISSUES]]


def pop_pending_diagnostics(run_id: str) -> list[dict[str, Any]]:
    return _pending_by_run.pop(run_id, [])


def peek_pending_diagnostics(run_id: str) -> list[dict[str, Any]]:
    return [dict(item) for item in _pending_by_run.get(run_id, [])]


def format_diagnostics_for_prompt(issues: list[dict[str, Any]]) -> str:
    if not issues:
        return ""
    lines = [tr("Code diagnostics:", "代码诊断：")]
    for item in issues[:40]:
        path = str(item.get("path") or "")
        line = str(item.get("line") or "")
        location = f"{path}:{line}" if line else path
        lines.append(
            f"- [{item.get('tool') or 'diagnostics'}] {location} "
            f"{item.get('message') or ''}".rstrip()
        )
    return "\n".join(lines)


def _run_cmd(command: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        cwd=str(cwd),
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )


def _scoped_paths(root: Path, paths: list[str] | None) -> list[str]:
    scoped: list[str] = []
    for raw in paths or []:
        text = str(raw).strip()
        if not text:
            continue
        candidate = (root / text).resolve()
        if candidate != root and root not in candidate.parents:
            continue
        scoped.append(str(candidate.relative_to(root)))
    return scoped


def _typescript_issues(root: Path) -> list[dict[str, Any]]:
    if not (root / "tsconfig.json").is_file():
        return []
    local_tsc = root / "node_modules" / ".bin" / "tsc"
    executable = str(local_tsc) if local_tsc.is_file() else shutil.which("tsc")
    if not executable:
        return []
    try:
        process = _run_cmd([executable, "--noEmit", "--pretty", "false"], root)
    except (OSError, subprocess.TimeoutExpired):
        return []
    issues: list[dict[str, Any]] = []
    for raw_line in f"{process.stdout or ''}\n{process.stderr or ''}".splitlines():
        line = raw_line.strip()
        if "error TS" not in line:
            continue
        path = line.split("(", 1)[0].strip()
        issues.append({"tool": "tsc", "path": path, "line": "", "message": line})
    return issues


def _ruff_issues(root: Path, scoped: list[str]) -> list[dict[str, Any]]:
    executable = shutil.which("ruff")
    if not executable:
        return []
    command = [executable, "check", "--output-format", "json", *(scoped or ["."])]
    try:
        process = _run_cmd(command, root)
    except (OSError, subprocess.TimeoutExpired):
        return []
    if not process.stdout.strip():
        return []
    try:
        payload = json.loads(process.stdout)
    except json.JSONDecodeError:
        return [
            {
                "tool": "ruff",
                "path": "",
                "line": "",
                "message": process.stdout[:500],
            }
        ]
    issues: list[dict[str, Any]] = []
    for item in payload if isinstance(payload, list) else []:
        if not isinstance(item, dict):
            continue
        location = item.get("location") if isinstance(item.get("location"), dict) else {}
        issues.append(
            {
                "tool": "ruff",
                "path": str(item.get("filename") or ""),
                "line": str(location.get("row") or ""),
                "message": str(item.get("message") or ""),
            }
        )
    return issues


def _python_syntax_issues(root: Path, scoped: list[str]) -> list[dict[str, Any]]:
    candidates: list[Path] = []
    if scoped:
        candidates = [(root / relative).resolve() for relative in scoped]
    else:
        candidates = [
            path
            for path in root.rglob("*.py")
            if ".clutch" not in path.parts and ".git" not in path.parts
        ][:20]
    issues: list[dict[str, Any]] = []
    for target in candidates:
        if not target.is_file() or target.suffix != ".py":
            continue
        try:
            source = target.read_text(encoding="utf-8", errors="replace")
            compile(source, str(target), "exec")
        except SyntaxError as exc:
            issues.append(
                {
                    "tool": "py_compile",
                    "path": str(target.relative_to(root)),
                    "line": str(exc.lineno or ""),
                    "message": str(exc.msg or "syntax error"),
                }
            )
        except OSError:
            continue
    return issues


def run_code_diagnostics(
    workspace: Path,
    paths: list[str] | None = None,
) -> list[dict[str, Any]]:
    root = workspace.expanduser().resolve()
    if not root.is_dir():
        return []
    scoped = _scoped_paths(root, paths)
    issues = [
        *_typescript_issues(root),
        *_ruff_issues(root, scoped),
        *_python_syntax_issues(root, scoped),
    ]
    return issues[:_MAX_ISSUES]
