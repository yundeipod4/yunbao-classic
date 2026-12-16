#!/usr/bin/env python3
"""Verify the CSS work indicator and the visible Yunbao home control."""

from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path
from types import ModuleType
from typing import Sequence


def _presentation_abi_module() -> ModuleType:
    path = Path(__file__).with_name("g2_presentation_abi.py")
    spec = importlib.util.spec_from_file_location("g2_presentation_abi", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load Presentation ABI generator: {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _direct_dist_contract(dist_root: Path) -> dict[str, object]:
    generator = _presentation_abi_module()
    contract = generator.generate_contract(
        dist_root=dist_root,
        dist_root_role=dist_root.as_posix(),
    )
    if not isinstance(contract, dict):
        raise ValueError("Presentation ABI generator returned a non-object")
    return contract


def audit_direct_dist(dist_root: Path) -> list[str]:
    """Return violations in the current dist-web WorkingIndicator contract."""
    index_path = dist_root / "index.html"
    if not index_path.is_file():
        return [f"missing official dist index: {index_path}"]
    try:
        contract = _direct_dist_contract(dist_root)
    except (OSError, ValueError, RuntimeError) as error:
        return [f"cannot derive WorkingIndicator from Presentation ABI: {error}"]

    violations: list[str] = []
    javascript = contract.get("javascript")
    working = (
        javascript.get("workingIndicator") if isinstance(javascript, dict) else None
    )
    if not isinstance(working, dict):
        return ["generated Presentation ABI has no workingIndicator contract"]
    expected = {
        "component": "WorkingIndicator",
        "implementation": "css-face",
        "width": "24px",
        "height": "16.125px",
        "radius": "2.295px",
        "gap": "var(--space-3)",
    }
    for field, value in expected.items():
        if working.get(field) != value:
            violations.append(f"generated WorkingIndicator {field} is not {value}")

    css = contract.get("css")
    rules = css.get("rules") if isinstance(css, dict) else None
    selectors = {
        rule.get("selector") for rule in rules or [] if isinstance(rule, dict)
    }
    for selector in (
        ".wi-face",
        ".wi-eyes",
        ".wi-eye",
    ):
        if selector not in selectors:
            violations.append(
                f"generated Presentation ABI is missing WorkingIndicator selector: {selector}"
            )
    return violations


def audit_local_owner(repository: Path) -> list[str]:
    """The home artwork, companion and work status have different jobs."""
    desktop = repository / "apps/desktop"
    components = desktop / "src/components"
    violations: list[str] = []
    package = desktop / "package.json"
    try:
        metadata = json.loads(package.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        violations.append(f"cannot check desktop metadata: {error}")
    else:
        for group in ("dependencies", "devDependencies", "optionalDependencies"):
            if any(name.startswith("@rive-app/") for name in metadata.get(group, {})):
                violations.append(f"unused Rive package in {group}")

    for asset in (desktop / "public").rglob("*.riv"):
        violations.append(f"parallel public mascot asset: {asset.relative_to(repository)}")
    for retired in (components / "YunbaoMascot.tsx", desktop / "src/lib/rive.ts"):
        if retired.exists():
            violations.append(f"retired owner: {retired.relative_to(repository)}")
    for path, required in (
        (components / "ChatFeed.tsx", ("<YunbaoHomePeek />",)),
        (components / "ui/YunbaoBrandMark.tsx", ("function YunbaoHomePeek(", "<YunbaoBrandMark ")),
        (components / "chat/WorkingIndicator.tsx", ('role="status"', 'className="wi-face"')),
    ):
        source = path.read_text(encoding="utf-8") if path.is_file() else ""
        for element in required:
            if element not in source:
                violations.append(f"{path.name} missing {element}")
        if "@rive-app/" in source or "mascot-canvas" in source:
            violations.append(f"{path.name} retains the old animation runtime")
    return violations


def audit_repository(repository: Path) -> list[str]:
    """Audit work status and the original home control independently."""
    generator = _presentation_abi_module()
    dist_root = Path(generator.DIST_ROOT)
    direct_violations = audit_direct_dist(dist_root)
    if direct_violations:
        return direct_violations + audit_local_owner(repository)
    return audit_local_owner(repository)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "repository",
        nargs="?",
        type=Path,
        default=Path(__file__).resolve().parents[1],
    )
    args = parser.parse_args(argv)
    violations = audit_repository(args.repository.resolve())
    for violation in violations:
        print(violation)
    return 1 if violations else 0


if __name__ == "__main__":
    raise SystemExit(main())
