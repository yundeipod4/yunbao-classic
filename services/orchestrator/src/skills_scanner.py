"""Scan mounted directories for Cursor-style SKILL.md files (P2-01)."""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path
from typing import Any
from urllib.parse import quote

_HEADING_RE = re.compile(r"^#\s+(.+)$", re.MULTILINE)


def _strip_frontmatter_quotes(value: str) -> str:
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
        return value[1:-1]
    return value


def _frontmatter_metadata(text: str) -> tuple[dict[str, str], str]:
    """Read picker fields and a declared version without a second YAML stack."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, text

    try:
        closing_index = next(
            index for index, line in enumerate(lines[1:], start=1)
            if line.strip() == "---"
        )
    except StopIteration:
        return {}, text

    metadata: dict[str, str] = {}
    frontmatter = lines[1:closing_index]
    index = 0
    while index < len(frontmatter):
        match = re.match(r"^(name|display-name|description|version|disable-model-invocation):\s*(.*)$", frontmatter[index])
        if not match:
            index += 1
            continue

        field, raw_value = match.groups()
        raw_value = raw_value.strip()
        if field == "disable-model-invocation":
            # Preserve scalar type: quoted "true" is not YAML boolean true.
            metadata[field] = re.sub(r"\s+#.*$", "", raw_value).lower()
            index += 1
            continue
        if raw_value in {">", ">-", ">+", "|", "|-", "|+"}:
            block_lines: list[str] = []
            index += 1
            while index < len(frontmatter):
                line = frontmatter[index]
                if line and not line[0].isspace():
                    break
                block_lines.append(line.strip())
                index += 1
            if raw_value.startswith(">"):
                value = " ".join(part for part in block_lines if part)
            else:
                value = "\n".join(block_lines).strip()
            metadata[field] = value
            continue

        metadata[field] = _strip_frontmatter_quotes(raw_value)
        index += 1

    content = "\n".join(lines[closing_index + 1 :])
    return metadata, content


def _parse_skill_md(path: Path) -> tuple[str, str]:
    text = path.read_text(encoding="utf-8", errors="replace")
    metadata, content = _frontmatter_metadata(text)
    heading = _HEADING_RE.search(content)
    label = metadata.get("display-name") or metadata.get("name") or (
        heading.group(1).strip() if heading else path.parent.name
    )
    desc = metadata.get("description", "").strip()
    for line in content.splitlines() if not desc else []:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        desc = stripped
        break
    if not desc:
        desc = f"Skill from {path.parent.name}"
    return label, desc[:240]


def scan_mounted_directories(
    mounted_directories: list[str],
    *,
    existing_skills: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    from src.capability_pack_storage import installed_pack_skill_scopes

    bundle_scopes = installed_pack_skill_scopes()
    existing = existing_skills or []
    key_counts = Counter(item.get("key") for item in existing)
    by_source: dict[tuple[str, str], dict[str, Any]] = {}
    for item in existing:
        key, source = str(item.get("key") or ""), str(item.get("source") or "")
        if source and "/" in key:
            relative = str(item.get("relativePath") or key.split("/", 1)[1])
            by_source[(str(Path(source).expanduser().resolve()), relative)] = item
    discovered: list[dict[str, Any]] = []
    seen_roots: set[str] = set()

    for raw in mounted_directories:
        root = Path(raw).expanduser()
        if not root.is_dir():
            continue
        root_resolved = str(root.resolve())
        if root_resolved in seen_roots:
            continue
        seen_roots.add(root_resolved)
        scope = bundle_scopes.get(root_resolved)
        entries = (root / relative / "SKILL.md" for relative in scope) if scope is not None else root.rglob("SKILL.md")
        for skill_md in sorted(entries):
            if not skill_md.is_file():
                continue
            rel_parent = skill_md.parent.relative_to(root)
            relative = rel_parent.as_posix()
            if scope is None:
                label, desc = _parse_skill_md(skill_md)
            else:
                label, desc = scope[relative]["name"], scope[relative]["description"]
            previous = by_source.get((root_resolved, relative))
            # Retain a proven legacy binding, never inherit one by basename.
            # New keys encode the actual mount, so unmount/remount or ordering
            # cannot reassign a historical key to a different source.
            segment = relative if rel_parent.parts else Path(root_resolved).name
            key = (
                str(previous["key"])
                if previous and key_counts[previous["key"]] == 1
                else f"{quote(root_resolved, safe='')}/{segment}"
            )
            discovered.append(
                {
                    "key": key,
                    "label": label,
                    "source": root_resolved,
                    "relativePath": relative,
                    "desc": desc,
                    "isActiveGlobally": bool(previous and previous.get("isActiveGlobally", True)),
                }
            )
    return discovered


def directory_has_skills(root: Path) -> bool:
    """Return True when a directory tree contains at least one SKILL.md."""
    if not root.is_dir():
        return False
    return any(root.rglob("SKILL.md"))
