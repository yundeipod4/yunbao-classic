"""Task-session tree helpers.

The left navigation owns one task root. Handoffs and forks create independent
sessions below that root. A child stores its own parent, so one session may
produce any number of children without relying on the legacy singular
``handed_off_to`` back-reference.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any


def parent_run_id(record: dict[str, Any]) -> str:
    return str(record.get("handoff_from") or record.get("branch_of") or "").strip()


def records_by_id(records: Iterable[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {
        str(record.get("run_id")): record
        for record in records
        if str(record.get("run_id") or "").strip()
    }


def task_root_id(records: Iterable[dict[str, Any]], run_id: str) -> str:
    by_id = records_by_id(records)
    current = str(run_id or "").strip()
    if not current:
        return ""
    seen: set[str] = set()
    while current in by_id and current not in seen:
        seen.add(current)
        parent = parent_run_id(by_id[current])
        if not parent:
            # Legacy handoff records may have only chain_id. Treat it as the
            # root when that record still exists.
            chain_id = str(by_id[current].get("chain_id") or "").strip()
            if chain_id and chain_id != current and chain_id in by_id:
                current = chain_id
                continue
            return current
        current = parent
    return current or str(run_id or "").strip()


def task_records(
    records: Iterable[dict[str, Any]],
    run_id: str,
) -> list[dict[str, Any]]:
    rows = list(records)
    by_id = records_by_id(rows)
    root_id = task_root_id(rows, run_id)
    if not root_id:
        return []

    included: set[str] = {root_id}
    changed = True
    while changed:
        changed = False
        for record in rows:
            record_id = str(record.get("run_id") or "").strip()
            if not record_id or record_id in included:
                continue
            parent = parent_run_id(record)
            chain_id = str(record.get("chain_id") or "").strip()
            if parent in included or (not parent and chain_id == root_id):
                included.add(record_id)
                changed = True

    return [record for record_id, record in by_id.items() if record_id in included]


def descendant_ids(
    records: Iterable[dict[str, Any]],
    run_id: str,
    *,
    include_self: bool = True,
) -> list[str]:
    rows = list(records)
    children: dict[str, list[str]] = {}
    for record in rows:
        record_id = str(record.get("run_id") or "").strip()
        parent = parent_run_id(record)
        if record_id and parent:
            children.setdefault(parent, []).append(record_id)

    ordered: list[str] = []
    stack = [str(run_id or "").strip()]
    seen: set[str] = set()
    while stack:
        current = stack.pop()
        if not current or current in seen:
            continue
        seen.add(current)
        ordered.append(current)
        stack.extend(reversed(children.get(current, [])))
    return ordered if include_self else ordered[1:]


def next_segment(records: Iterable[dict[str, Any]], run_id: str) -> int:
    group = task_records(records, run_id)
    return max((int(record.get("segment") or 1) for record in group), default=1) + 1
