"""Apply workspace .gitignore and .clutchignore rules to builtin tools."""

from __future__ import annotations

import re
from pathlib import Path

_IGNORE_FILENAMES = (".gitignore", ".clutchignore")
_cache: dict[str, tuple[float, list[tuple[str, bool]]]] = {}


def clear_ignore_cache() -> None:
    _cache.clear()


def _mtime_key(root: Path) -> float:
    latest = 0.0
    for name in _IGNORE_FILENAMES:
        candidate = root / name
        if candidate.is_file():
            latest = max(latest, candidate.stat().st_mtime)
    return latest


def _patterns(root: Path) -> list[tuple[str, bool]]:
    key = str(root.resolve())
    mtime = _mtime_key(root)
    cached = _cache.get(key)
    if cached and cached[0] == mtime:
        return cached[1]
    values: list[tuple[str, bool]] = []
    for name in _IGNORE_FILENAMES:
        candidate = root / name
        if not candidate.is_file():
            continue
        try:
            lines = candidate.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for raw in lines:
            pattern = raw.strip()
            if not pattern or pattern.startswith("#"):
                continue
            negated = pattern.startswith("!")
            if negated:
                pattern = pattern[1:].strip()
            if pattern:
                values.append((pattern, negated))
    _cache[key] = (mtime, values)
    return values


def _normalize(relative: str) -> str:
    cleaned = relative.replace("\\", "/").strip()
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned.lstrip("/")


def _matches(pattern: str, relative: str, *, is_dir: bool) -> bool:
    candidate = pattern.replace("\\", "/").strip()
    anchored = candidate.startswith("/")
    candidate = candidate.lstrip("/")
    directory_only = candidate.endswith("/")
    candidate = candidate.rstrip("/")
    if directory_only and not is_dir and relative == candidate:
        return False
    regex = (
        "^"
        + re.escape(candidate)
        .replace(r"\*\*/", "(?:.*/)?")
        .replace(r"\*\*", ".*")
        .replace(r"\*", "[^/]*")
        .replace(r"\?", ".")
        + (r"(?:/.*)?$" if directory_only else "$" )
    )
    if anchored or "/" in candidate:
        return bool(re.match(regex, relative))
    return any(bool(re.match(regex, part)) for part in relative.split("/"))


def is_ignored_path(root: Path, relative: str, *, is_dir: bool = False) -> bool:
    normalized = _normalize(relative)
    if not normalized:
        return False
    ignored = False
    for pattern, negated in _patterns(root):
        if _matches(pattern, normalized, is_dir=is_dir):
            ignored = not negated
    return ignored


def ignored_path_message(relative: str) -> str:
    return f"Path is ignored by .gitignore/.clutchignore: {relative}"
