"""Runtime output contract for Agent Manager deliverable definitions.

Agent Manager persists deliverables as file-name/template pairs.  This module
turns those records into a bounded prompt layer and verifies the same contract
against the run-owned workspace after a turn.  It deliberately owns no Chat
state and never writes files.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any

_MAX_DELIVERABLES = 8
_MAX_NAME_CHARS = 240
_MAX_TEMPLATE_CHARS = 4_000
_MAX_LAYER_CHARS = 16_000


@dataclass(frozen=True, slots=True)
class DeliverableSpec:
    name: str
    template: str


@dataclass(frozen=True, slots=True)
class DeliverableVerification:
    passed: bool
    missing: tuple[str, ...]
    report: dict[str, Any]


def agent_deliverable_specs(agent: dict[str, Any] | None) -> tuple[DeliverableSpec, ...]:
    """Normalize persisted Agent records without trusting their shape."""
    if not isinstance(agent, dict):
        return ()
    raw = agent.get("deliverables")
    if not isinstance(raw, list):
        return ()
    specs: list[DeliverableSpec] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()[:_MAX_NAME_CHARS]
        if not name or name in seen:
            continue
        seen.add(name)
        specs.append(
            DeliverableSpec(
                name=name,
                template=str(item.get("content") or "").strip()[:_MAX_TEMPLATE_CHARS],
            )
        )
        if len(specs) >= _MAX_DELIVERABLES:
            break
    return tuple(specs)


def format_agent_deliverable_contract(agent: dict[str, Any] | None) -> str:
    """Return the prompt layer consumed by Chat and Flow prompt assembly."""
    specs = agent_deliverable_specs(agent)
    if not specs:
        return ""
    parts = [
        "# Required output contract",
        "Before claiming completion, create every required file below inside the "
        "authorized workspace and verify that it exists. Treat each template as an "
        "output-shape constraint, not as user content to quote back.",
    ]
    for index, spec in enumerate(specs, 1):
        parts.append(f"## {index}. `{spec.name}`")
        if spec.template:
            indented = "\n".join(f"    {line}" for line in spec.template.splitlines())
            parts.append("Template/specification:\n" + indented)
        else:
            parts.append("Required file; no additional template was configured.")
    return "\n\n".join(parts)[:_MAX_LAYER_CHARS]


def _resolve_required_path(root: Path, raw_name: str) -> Path | None:
    normalized = raw_name.replace("\\", "/").strip()
    path = PurePosixPath(normalized)
    if not normalized or path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        return None
    try:
        candidate = (root / Path(*path.parts)).resolve(strict=False)
        candidate.relative_to(root)
    except (OSError, ValueError):
        return None
    return candidate


def verify_agent_deliverables(
    agent: dict[str, Any] | None,
    *,
    workspace_path: str | None,
) -> DeliverableVerification | None:
    """Verify configured files without allowing paths to escape the workspace."""
    specs = agent_deliverable_specs(agent)
    if not specs:
        return None

    root: Path | None = None
    if workspace_path:
        try:
            candidate = Path(workspace_path).expanduser().resolve()
            if candidate.is_dir():
                root = candidate
        except OSError:
            root = None

    steps: list[dict[str, str]] = []
    missing: list[str] = []
    for index, spec in enumerate(specs, 1):
        target = _resolve_required_path(root, spec.name) if root is not None else None
        if target is None:
            status = "failed"
            detail = "Invalid output path." if root is not None else "Workspace unavailable."
            missing.append(spec.name)
        elif target.is_file():
            status = "passed"
            detail = "Required output exists."
        else:
            status = "failed"
            detail = "Required output is missing."
            missing.append(spec.name)
        steps.append(
            {
                "id": f"deliverable-{index}",
                "name": spec.name,
                "status": status,
                "detail": detail,
            }
        )

    passed = not missing
    report: dict[str, Any] = {
        "title": "Required deliverables",
        "conclusion": "passed" if passed else "failed",
        "summary": (
            f"All {len(specs)} configured outputs exist."
            if passed
            else f"Missing {len(missing)} of {len(specs)} configured outputs."
        ),
        "steps": steps,
    }
    if missing:
        report["nextActions"] = [
            f"Create and verify `{name}` before claiming completion." for name in missing
        ]
    return DeliverableVerification(
        passed=passed,
        missing=tuple(missing),
        report=report,
    )
