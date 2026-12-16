"""Resolve agent-linked skills from the Clutch Skills Registry (P2-14)."""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Literal

from src.skills_storage import discover_user_skill_directories, load_registry

SkillScope = Literal["project", "custom", "global"]
_SCOPE_RANK: dict[SkillScope, int] = {
    "project": 0,
    "custom": 1,
    "global": 2,
}

# Scoped by the original tool invocation. Ordinary chat still uses the registry;
# a restored native task resolves only its already-accepted immutable files.
_accepted_skill_files: ContextVar[dict[str, str]] = ContextVar("accepted_skill_files", default={})


@contextmanager
def accepted_skill_files(paths: dict[str, str]) -> Iterator[None]:
    token = _accepted_skill_files.set(paths)
    try:
        yield
    finally:
        _accepted_skill_files.reset(token)


def _skill_md_path(skill_meta: dict[str, Any]) -> Path | None:
    key = str(skill_meta.get("key", "")).strip()
    source = str(skill_meta.get("source", "")).strip()
    if not key or not source or "/" not in key:
        return None
    segment = str(skill_meta.get("relativePath") or key.split("/", 1)[1])
    path = Path(source) / segment / "SKILL.md"
    return path if path.is_file() else None


def resolve_expert_skill_dependencies(expert: dict[str, Any]) -> dict[str, bool]:
    """Check exact bindings only; absent optional methods never borrow a namesake."""
    keys = expert.get("skills") or []
    if not keys:
        return {}
    by_key = {item["key"]: item for item in load_registry().get("skills", [])}
    available = {
        key: key in by_key and _skill_md_path(by_key[key]) is not None for key in keys
    }
    usage = expert.get("skillUsage") or {}
    missing = [key for key, found in available.items()
               if not found and usage.get(key, {}).get("required", False)]
    if missing:
        raise ValueError("Required expert Skills unavailable: " + ", ".join(missing))
    return available


def compose_expert_skill_usage(
    expert: dict[str, Any], *, portable: bool = False,
    skill_invocations: tuple[str, ...] | None = None,
) -> str:
    """Describe when to read bound methods; do not inject their bodies or grant tools."""
    available = ({key: True for key in expert.get("skills", [])} if portable
                 else resolve_expert_skill_dependencies(expert))
    if not available:
        return ""
    lines = ["## Expert methods", "",
             "Read the exact Skill with read_skill when applicable. Binding does not "
             "override explicit invocation requirements, user scope, or tool permissions. "
             "Use the key in the call below, not a display name or a guessed path. "
             "Required means available, not unconditional execution. If the user "
             "excludes methods or limits this turn to a specific tool, do not call "
             "read_skill; report any missing evidence without expanding that scope."]
    usage = expert.get("skillUsage") or {}
    for key, found in available.items():
        method = usage.get(key, {})
        status = "required" if method.get("required") else "optional"
        readiness = "requires binding in the target environment" if portable else ("available" if found else "unavailable")
        line = f"- `{key}` ({status}, {readiness})"
        user_only = (
            found and not portable and skill_invocations is not None
            and key not in skill_invocations
            and skill_requires_user_invocation(resolve_skill_file(key)[1])
        )
        if user_only:
            line += "; requires explicit user selection before reading; guide the user to the Skill selector"
        elif found:
            if not portable and skill_invocations is not None and key in skill_invocations:
                line += "; explicitly selected by the user for this task"
            line += f"; call `read_skill(key={key!r})`"
        if method.get("when"):
            line += f": {method['when']}"
        if method.get("avoid"):
            line += f"; Do not use: {method['avoid']}"
        if not found:
            line += "; explain the missing method; do not substitute a same-named Skill."
        lines.append(line)
    return "\n".join(lines)


def _one_liner(meta: dict[str, Any], path: Path | None) -> str:
    description = str(meta.get("desc") or "").strip()
    if description:
        return description[:160]
    if path is None:
        return ""
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return ""
    for line in lines:
        text = line.strip()
        if text and not text.startswith(("#", "---")):
            return text[:160]
    return ""


def _short_name(key: str) -> str:
    return key.rsplit("/", 1)[-1].strip().lower()


def _under_any(path: str, roots: list[str]) -> bool:
    try:
        resolved = Path(path).resolve()
    except OSError:
        return False
    for root in roots:
        try:
            resolved.relative_to(Path(root).resolve())
            return True
        except ValueError:
            continue
    return False


def classify_skill_scope(
    source: str,
    *,
    workspace_path: str | None,
    auto_workspace_mounts: list[str],
    global_roots: list[str],
) -> SkillScope:
    resolved = str(Path(source).expanduser().resolve()) if source else ""
    auto = {str(Path(item).expanduser().resolve()) for item in auto_workspace_mounts}
    if resolved in auto or (workspace_path and _under_any(resolved, [workspace_path])):
        return "project"
    if _under_any(resolved, global_roots):
        return "global"
    return "custom"


def resolve_effective_skill_keys(
    agent: dict[str, Any] | None = None,
    *,
    workspace_path: str | None = None,
) -> list[str]:
    """Resolve enabled skills, preferring project over custom over global."""
    agent = agent or {}
    bound = [
        str(key).strip() for key in agent.get("skills") or [] if str(key).strip()
    ]
    bound_set = set(bound)
    registry = load_registry()
    skills = [item for item in registry.get("skills") or [] if isinstance(item, dict)]
    if not skills and not bound:
        return []

    if workspace_path is None:
        try:
            from src.workspace import require_workspace

            workspace_path = str(require_workspace())
        except Exception:
            workspace_path = None
    auto_mounts = [str(item) for item in registry.get("auto_workspace_mounts") or []]
    global_roots = discover_user_skill_directories()

    ranked: dict[str, tuple[int, list[str]]] = {}
    for item in skills:
        key = str(item.get("key") or "").strip()
        if not key:
            continue
        enabled = (
            bool(item.get("isActiveGlobally", True))
            or key in bound_set
        )
        if not enabled:
            continue
        scope = classify_skill_scope(
            str(item.get("source") or ""),
            workspace_path=workspace_path,
            auto_workspace_mounts=auto_mounts,
            global_roots=global_roots,
        )
        short = _short_name(key)
        rank = _SCOPE_RANK[scope]
        previous = ranked.get(short)
        if previous is None or rank < previous[0]:
            ranked[short] = (rank, [key])
        elif rank == previous[0] and key not in previous[1]:
            previous[1].append(key)
    for key in bound:
        short = _short_name(key)
        previous = ranked.get(short)
        if previous is None or previous[0] != -1:
            ranked[short] = (-1, [key])
        elif key not in previous[1]:
            previous[1].append(key)
    return [key for _, key in sorted(
        (rank, key) for rank, keys in ranked.values() for key in keys
    )]


def compose_skills_section(
    skill_keys: list[str],
    *,
    include_bodies: bool = False,
    read_metadata: dict[str, Any] | None = None,
    components: list[dict[str, Any]] | None = None,
    max_body_chars: int | None = None,
    skill_invocations: tuple[str, ...] = (),
) -> str:
    """Build a compact catalog by default; load full bodies only on demand."""
    if not skill_keys:
        return ""
    registry = load_registry()
    by_key = {
        str(item.get("key", "")): item
        for item in registry.get("skills", [])
        if item.get("key")
    }
    if include_bodies:
        sections: list[str] = []
        for raw_key in skill_keys:
            key = str(raw_key).strip()
            meta = by_key.get(key)
            accepted = _accepted_skill_files.get().get(key)
            if accepted is not None:
                # Accepted content remains readable after registry/source edits.
                meta = {"key": key, "label": key}
            path = Path(accepted) if accepted is not None else _skill_md_path(meta) if meta else None
            if meta is None or path is None:
                continue
            with path.open(encoding="utf-8", errors="replace") as source:
                text = source.read() if max_body_chars is None else source.read(max_body_chars + 1)
            truncated = max_body_chars is not None and len(text) > max_body_chars
            body = (text if max_body_chars is None else text[:max_body_chars]).strip()
            if max_body_chars is not None and read_metadata is not None:
                read_metadata.update(
                    charactersRead=min(len(text), max_body_chars), truncated=truncated,
                )
            if body:
                sections.append(
                    f"### {meta.get('label') or key}\n"
                    f"Source: {path.resolve()}\n"
                    f"Skill directory: {path.parent.resolve()}\n"
                    f"Catalog key: `{key}` (an ID, not a workspace path). "
                    "Read referenced files relative to this Skill directory with "
                    f"read_skill(key={key!r}, path='references/example.md'). "
                    "Do not substitute another same-named Skill directory.\n\n"
                    f"{body}"
                )
                if components is not None:
                    components.append({"kind": "skill_body", "id": key,
                                       "characters": len(body), "truncated": truncated})
                if read_metadata is not None:
                    from src.skills_scanner import _frontmatter_metadata

                    frontmatter, _ = _frontmatter_metadata(body)
                    version = frontmatter.get("version", "")
                    read_metadata.update({
                        "key": key, "path": str(path.resolve()),
                        "readAt": datetime.now(timezone.utc).isoformat(),
                        "declaredVersion": version if version and len(version) <= 256 and "\n" not in version else None,
                        "bodyCharacters": len(body),
                        "source": "registered_skill_file",
                    })
        return (
            "## Attached Skills\n\n" + "\n\n".join(sections)
            if sections
            else ""
        )

    lines = ["## Skills catalog", ""]
    found = False
    for raw_key in skill_keys:
        key = str(raw_key).strip()
        meta = by_key.get(key)
        if meta is None:
            continue
        if key not in skill_invocations and skill_requires_user_invocation(_skill_md_path(meta)):
            continue
        label = str(meta.get("label") or key)
        blurb = _one_liner(meta, _skill_md_path(meta)) or "Linked skill"
        line = f"- **{label}** (`{key}`): {blurb}"
        lines.append(line)
        if components is not None:
            components.append({"kind": "skill_catalog", "id": key,
                               "characters": len(line), "truncated": False})
        found = True
    if not found:
        return ""
    lines.extend(
        [
            "",
            "Full skill bodies are not injected here. Call `read_skill` with the "
            "catalog key when the instructions are needed.",
        ]
    )
    return "\n".join(lines)


def resolve_skill_file(skill_key: str) -> tuple[str, Path | None]:
    """Resolve only a registered source; keys are not filesystem paths."""
    key = str(skill_key or "").strip()
    if not key:
        return key, None
    accepted = _accepted_skill_files.get().get(key)
    if accepted is not None:
        # Never fall back to a working-tree version when a pinned file is gone.
        path = Path(accepted)
        if not path.is_file():
            raise ValueError(f"Original accepted Skill file is unavailable: {key}")
        return key, path
    registry = load_registry()
    if "/" not in key:
        candidates = sorted({
            str(item.get("key") or "")
            for item in registry.get("skills", [])
            if str(item.get("key") or "").rsplit("/", 1)[-1] == key
        })
        if len(candidates) > 1:
            raise ValueError(
                f"Skill name `{key}` is ambiguous. Use an exact catalog key: "
                + ", ".join(f"`{candidate}`" for candidate in candidates)
            )
        if candidates:
            key = candidates[0]
    by_key = {str(item.get("key", "")): item for item in registry.get("skills", [])}
    meta = by_key.get(key)
    return key, _skill_md_path(meta) if meta else None


def skill_requires_user_invocation(path: Path | None) -> bool:
    """Read the original registered file; never infer policy from name or body."""
    if path is None:
        return False
    from src.skills_scanner import _frontmatter_metadata

    metadata, _ = _frontmatter_metadata(path.read_text(encoding="utf-8", errors="replace"))
    return metadata.get("disable-model-invocation") == "true"


def missing_skill_message(skill_key: str, *, allowed_keys: tuple[str, ...] | None = None) -> str:
    """Suggest catalog identities, never select, read or enable a near match."""
    import re

    tokens = set(re.findall(r"[\w]+", skill_key.casefold()))
    matches = []
    for meta in load_registry().get("skills", []):
        key = str(meta.get("key") or "")
        if allowed_keys is not None and key not in allowed_keys:
            continue
        words = set(re.findall(r"[\w]+", f"{key} {meta.get('label') or ''}".casefold()))
        if tokens and tokens <= words and _skill_md_path(meta) is not None:
            matches.append(key)
    message = (
        f"Error executing tool: skill `{skill_key}` not found. "
        "Use an exact catalog key; do not guess filesystem paths."
    )
    if matches:
        message += " Matching registered keys (not loaded): " + ", ".join(
            f"`{key}`" for key in sorted(set(matches))[:10]
        )
    return message


class SkillInvocationError(ValueError):
    """An explicit user selection has no valid original catalog identity."""


def parse_user_skill_invocations(value: object) -> tuple[str, ...]:
    """Validate the submitted identity without consulting a mutable catalog."""
    if value is None:
        return ()
    if not isinstance(value, (list, tuple)):
        raise SkillInvocationError("Skill 调用必须是准确 key 列表。")
    if any(not isinstance(item, str) or not item.strip() for item in value):
        raise SkillInvocationError("Skill 调用必须包含非空准确 key。")
    return tuple(value)


def resolve_user_skill_invocations(value: object) -> tuple[str, ...]:
    """Accept user-submitted keys, never derive authority from prompt bodies."""
    accepted: dict[str, None] = {}
    for selection in parse_user_skill_invocations(value):
        try:
            key, path = resolve_skill_file(selection.strip())
        except ValueError as exc:
            raise SkillInvocationError(str(exc)) from exc
        if path is None:
            raise SkillInvocationError(f"Skill `{selection}` 不可用，请重新选择准确方法。")
        accepted[key] = None
    return tuple(accepted)


def load_skill_body(
    skill_key: str, *, read_metadata: dict[str, Any] | None = None,
    max_chars: int | None = None,
) -> str:
    """Read an exact catalog key, or an unambiguous exact short name."""
    key, path = resolve_skill_file(skill_key)
    if path is None:
        return ""
    return compose_skills_section(
        [key], include_bodies=True, read_metadata=read_metadata,
        max_body_chars=max_chars,
    )
