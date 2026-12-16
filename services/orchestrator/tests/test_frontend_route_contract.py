"""Cross-layer gate: every desktop API target has a live backend route."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Iterable

from src.main import app


DESKTOP_SRC = (
    Path(__file__).parents[3]
    / "apps"
    / "desktop"
    / "src"
)
QUOTED_API_PATH = re.compile(r"(?:\"([^\"]*)\"|'([^']*)')")
TEMPLATE_API_PATH = re.compile(r"`([^`]*)`")
TERNARY_SEGMENT = re.compile(
    r"\$\{[^{}?]+\?\s*'([^']+)'\s*:\s*'([^']+)'\}"
)
DYNAMIC_SEGMENT = re.compile(r"\$\{[^}]+\}")
BACKEND_PARAMETER = re.compile(r"\{[^}]+\}")


def _production_desktop_sources() -> Iterable[Path]:
    for source_path in DESKTOP_SRC.rglob("*"):
        if source_path.suffix not in {".ts", ".tsx"}:
            continue
        if ".test." in source_path.name or ".spec." in source_path.name:
            continue
        yield source_path


def _expand_frontend_path(raw: str) -> list[str]:
    if not raw.startswith("/api/") or raw == "/api/":
        return []
    if raw.endswith("${query}"):
        raw = raw.removesuffix("${query}")
    ternary = TERNARY_SEGMENT.search(raw)
    variants = [raw]
    if ternary:
        variants = [
            raw[: ternary.start()] + option + raw[ternary.end() :]
            for option in ternary.groups()
        ]
    return [DYNAMIC_SEGMENT.sub("{}", value).split("?", 1)[0] for value in variants]


def _frontend_api_paths() -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}
    for source_path in _production_desktop_sources():
        source = source_path.read_text(encoding="utf-8")
        candidates = [
            next(value for value in match.groups() if value is not None)
            for match in QUOTED_API_PATH.finditer(source)
        ]
        candidates.extend(match.group(1) for match in TEMPLATE_API_PATH.finditer(source))
        for candidate in candidates:
            for endpoint in _expand_frontend_path(candidate):
                found.setdefault(endpoint, set()).add(
                    str(source_path.relative_to(DESKTOP_SRC))
                )
    return found


def _route_shape(path: str) -> str:
    return BACKEND_PARAMETER.sub("{}", path.split("?", 1)[0]).rstrip("/")


def _live_backend_route_shapes() -> set[str]:
    routes = []
    for route in app.routes:
        if hasattr(route, "path"):
            routes.append(route)
        included_router = getattr(route, "original_router", None)
        if included_router is not None:
            routes.extend(
                nested
                for nested in included_router.routes
                if hasattr(nested, "path")
            )
    return {_route_shape(str(route.path)) for route in routes}


def test_every_desktop_api_target_has_a_live_backend_route() -> None:
    backend = _live_backend_route_shapes()
    frontend = _frontend_api_paths()
    missing = {
        endpoint: sorted(files)
        for endpoint, files in frontend.items()
        if _route_shape(endpoint) not in backend
    }
    assert missing == {}
