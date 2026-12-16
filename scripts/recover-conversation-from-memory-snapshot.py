#!/usr/bin/env python3
"""Merge one audited memory.sqlite conversation back into its live run state."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any


def _message_identity(message: dict[str, Any]) -> str:
    for key in ("id", "message_id"):
        value = str(message.get(key) or "").strip()
        if value:
            return f"{key}:{value}"
    stable = json.dumps(message, ensure_ascii=False, sort_keys=True)
    return f"sha256:{hashlib.sha256(stable.encode('utf-8')).hexdigest()}"


def _snapshot_conversation(
    database: Path,
    run_id: str,
) -> tuple[str, list[dict[str, Any]]]:
    with sqlite3.connect(f"file:{database}?mode=ro", uri=True) as connection:
        row = connection.execute(
            "SELECT title, message_count, full_json FROM conversations WHERE id=?",
            (run_id,),
        ).fetchone()
    if row is None:
        raise ValueError(f"snapshot has no conversation: {run_id}")
    payload = json.loads(str(row[2] or "{}"))
    messages = [
        dict(message)
        for message in payload.get("messages", [])
        if isinstance(message, dict)
    ]
    expected_count = int(row[1] or 0)
    if len(messages) != expected_count:
        raise ValueError(
            f"snapshot conversation count mismatch: {expected_count}!={len(messages)}"
        )
    return str(row[0] or "").strip(), messages


def _merge_messages(
    recovered: list[dict[str, Any]],
    current: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    seen: set[str] = set()
    for message in [*recovered, *current]:
        identity = _message_identity(message)
        if identity in seen:
            continue
        merged.append(message)
        seen.add(identity)
    return merged


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", required=True, type=Path)
    parser.add_argument("--snapshot-memory", required=True, type=Path)
    parser.add_argument("--run-id", required=True)
    args = parser.parse_args()

    data_root = args.data_root.expanduser().resolve()
    snapshot_memory = args.snapshot_memory.expanduser().resolve()
    run_id = str(args.run_id or "").strip()
    if not run_id or not snapshot_memory.is_file():
        raise ValueError("run id and snapshot memory database are required")
    sessions_root = data_root / "sessions"
    state_path = sessions_root / "states" / f"{run_id}.json"
    if not state_path.is_file():
        raise ValueError(f"current run state is missing: {run_id}")

    raw_state = json.loads(state_path.read_text(encoding="utf-8"))
    if not isinstance(raw_state, dict):
        raise ValueError("current run state is not an object")
    current_messages = [
        dict(message)
        for message in raw_state.get("messages", [])
        if isinstance(message, dict)
    ]
    snapshot_title, recovered_messages = _snapshot_conversation(
        snapshot_memory,
        run_id,
    )
    merged_messages = _merge_messages(recovered_messages, current_messages)
    if len(merged_messages) < max(len(recovered_messages), len(current_messages)):
        raise ValueError("merged conversation unexpectedly lost messages")

    history_path = sessions_root / "history.json"
    history_title = ""
    if history_path.is_file():
        history = json.loads(history_path.read_text(encoding="utf-8"))
        if isinstance(history, list):
            history_title = next(
                (
                    str(record.get("title") or "").strip()
                    for record in history
                    if isinstance(record, dict)
                    and str(record.get("run_id") or "").strip() == run_id
                ),
                "",
            )

    raw_state["messages"] = merged_messages
    if history_title or snapshot_title:
        raw_state["title"] = history_title or snapshot_title

    orchestrator_root = Path(__file__).resolve().parents[1] / "services/orchestrator"
    sys.path.insert(0, str(orchestrator_root))
    os.environ["CLUTCH_RUN_HISTORY_DIR"] = str(sessions_root)
    from src.memory_db import load_conversation, mirror_run
    from src.run_state_store import save_run_state

    save_run_state(raw_state)
    mirror_run(raw_state)
    restored = load_conversation(run_id)
    restored_messages = list((restored or {}).get("messages") or [])
    if [_message_identity(message) for message in restored_messages] != [
        _message_identity(message) for message in merged_messages
    ]:
        raise RuntimeError("memory mirror did not retain the merged conversation")

    print(
        json.dumps(
            {
                "run_id": run_id,
                "recovered_messages": len(recovered_messages),
                "current_messages": len(current_messages),
                "merged_messages": len(merged_messages),
                "title": history_title or snapshot_title,
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
