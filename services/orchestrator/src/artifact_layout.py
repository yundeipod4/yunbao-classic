"""Keep Chat-generated deliverables under `.clutch/` instead of the project root."""

from __future__ import annotations

import contextvars
import re
from pathlib import PurePosixPath

CLUTCH_ARTIFACTS_DIR = ".clutch/artifacts"
CLUTCH_IMAGE_DIR = ".clutch/generated/images"

_user_turn_text: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "clutch_user_turn_text",
    default=None,
)


def bind_user_turn_text(text: str | None) -> contextvars.Token[str | None]:
    return _user_turn_text.set((text or "").strip() or None)


def release_user_turn_text(token: contextvars.Token[str | None]) -> None:
    _user_turn_text.reset(token)


def current_user_turn_text() -> str | None:
    return _user_turn_text.get()


_DELIVERABLE_SUFFIXES = frozenset(
    {
        ".html",
        ".htm",
        ".md",
        ".markdown",
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
        ".gif",
        ".svg",
        ".pdf",
    }
)

_SOURCE_SUFFIXES = frozenset(
    {
        ".py",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".go",
        ".rs",
        ".java",
        ".kt",
        ".swift",
        ".c",
        ".cpp",
        ".h",
        ".cs",
        ".rb",
        ".php",
        ".vue",
        ".svelte",
        ".css",
        ".scss",
        ".json",
        ".toml",
        ".yaml",
        ".yml",
        ".sh",
    }
)


def _norm(path: str) -> str:
    return (path or "").strip().replace("\\", "/").lstrip("./")


def is_under_clutch_dir(path: str) -> bool:
    normalized = _norm(path)
    return normalized == ".clutch" or normalized.startswith(".clutch/")


def is_root_level_file(path: str) -> bool:
    normalized = _norm(path)
    return bool(normalized and "/" not in normalized and not normalized.startswith("."))


def looks_like_chat_deliverable(path: str) -> bool:
    normalized = _norm(path)
    if not normalized or is_under_clutch_dir(normalized):
        return False
    suffix = PurePosixPath(normalized).suffix.lower()
    if suffix in _SOURCE_SUFFIXES:
        return False
    return suffix in _DELIVERABLE_SUFFIXES


def relocate_chat_deliverable_path(
    path: str,
    *,
    user_text: str | None = None,
) -> str:
    """Relocate root-level Chat artifacts while preserving project source paths."""
    from src.deliverable_intent import classify_deliverable_intent

    normalized = _norm(path)
    if not normalized or is_under_clutch_dir(normalized):
        return path.strip() if path else path
    if not looks_like_chat_deliverable(normalized) or not is_root_level_file(
        normalized
    ):
        return path.strip() if path else path

    kind = classify_deliverable_intent(user_text)
    if kind == "code" and PurePosixPath(normalized).suffix.lower() in {
        ".md",
        ".markdown",
    }:
        return path.strip()
    return f"{CLUTCH_ARTIFACTS_DIR}/{PurePosixPath(normalized).name}"


def rewrite_apply_patch_paths(
    patch: str,
    *,
    user_text: str | None,
) -> tuple[str, list[str]]:
    """Rewrite patch paths that would otherwise dump Chat artifacts at repo root."""
    notes: list[str] = []
    lines = (patch or "").splitlines(keepends=True)
    output: list[str] = []
    path_line = re.compile(r"^(\*\*\* (?:Add|Update|Delete) File:\s*)(.+?)(\s*)$")
    for line in lines:
        match = path_line.match(line.rstrip("\n"))
        if not match:
            output.append(line)
            continue
        prefix, raw_path = match.group(1), match.group(2).strip()
        new_path = relocate_chat_deliverable_path(raw_path, user_text=user_text)
        if new_path.replace("\\", "/") != raw_path.replace("\\", "/"):
            notes.append(f"{raw_path} → {new_path}")
            newline = "\n" if line.endswith("\n") else ""
            output.append(f"{prefix}{new_path}{newline}")
        else:
            output.append(line)
    return "".join(output), notes


def block_html_for_non_page_intent(
    path: str,
    *,
    user_text: str | None,
) -> str | None:
    """Reject HTML used as a substitute for an image, video, code, or answer."""
    from src.deliverable_intent import forbids_html_substitute

    normalized = _norm(path)
    if not re.search(r"\.html?$", normalized, re.IGNORECASE):
        return None
    if not forbids_html_substitute(user_text):
        return None
    return (
        f"Refusing to write {normalized}: this turn needs an image/video/code/answer, "
        "not an HTML page. Call `generate_image` for pictures or infographics (or "
        "configure an image model). Put research notes under `.clutch/artifacts/` "
        "as Markdown if needed."
    )
