#!/usr/bin/env python3
"""Reject symlinks in desktop-pet product inputs, not derived Swift output."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Iterable


DERIVED_DIRECTORY_NAMES = frozenset({".build", ".swiftpm"})


def product_input_symlinks(root: Path) -> list[Path]:
    """Return symlinks that can affect source, resources, or packaged inputs."""
    if not root.exists():
        return []

    violations: list[Path] = []
    for candidate in root.rglob("*"):
        try:
            relative_parts = candidate.relative_to(root).parts
        except ValueError:
            continue
        if any(part in DERIVED_DIRECTORY_NAMES for part in relative_parts):
            continue
        if candidate.is_symlink():
            violations.append(candidate)
    return sorted(violations)


def _display_paths(paths: Iterable[Path], root: Path) -> str:
    return "\n".join(f"- {path.relative_to(root)}" for path in paths)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    args = parser.parse_args()
    root = args.root.resolve()
    violations = product_input_symlinks(root)
    if not violations:
        return 0
    print(
        "desktop-pet product inputs contain symlinks:\n"
        + _display_paths(violations, root),
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
