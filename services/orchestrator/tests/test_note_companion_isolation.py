from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def note_client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[TestClient, str]:
    from src import workspace
    from src.main import app

    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path / "history"))
    workspace.clear_workspace_for_tests()
    project = tmp_path / "project"
    project.mkdir()
    workspace.add_workspace(str(project))
    client = TestClient(app)
    response = client.post(
        "/api/sessions",
        json={
            "run_id": "run_note_companion",
            "title": "笔记陪写",
            "open": True,
            "status": "idle",
            "is_notes": True,
            "conversation_scope": "note_companion",
            "note_path": "研究/云宝.md",
        },
    )
    assert response.status_code == 200
    return client, "run_note_companion"


def test_note_companion_persists_an_explicit_scope(
    note_client: tuple[TestClient, str],
) -> None:
    from src import run_history

    _, run_id = note_client
    record = next(
        row for row in run_history.list_runs() if row.get("run_id") == run_id
    )
    assert run_history.is_note_companion_record(record)
    assert record["conversation_scope"] == "note_companion"
    assert record["note_path"] == "研究/云宝.md"


def test_note_companion_messages_never_feed_global_user_memory(
    note_client: tuple[TestClient, str],
) -> None:
    from src.main import _recent_user_messages_for_long_term_memory

    _, run_id = note_client
    messages = [
        {"agent": "User", "text": "这是只属于笔记的私密草稿"},
        {"agent": "云宝助手", "text": "已整理"},
    ]

    assert _recent_user_messages_for_long_term_memory(run_id, messages) == []


def test_task_messages_still_feed_global_user_memory(
    note_client: tuple[TestClient, str],
) -> None:
    from src.main import _recent_user_messages_for_long_term_memory

    client, _ = note_client
    response = client.post(
        "/api/sessions",
        json={
            "run_id": "run_regular_task",
            "title": "普通任务",
            "open": True,
            "conversation_scope": "task",
        },
    )
    assert response.status_code == 200

    messages = [
        {"agent": "User", "text": "记住我偏好简洁回答"},
        {"agent": "云宝助手", "text": "收到"},
    ]
    assert _recent_user_messages_for_long_term_memory(
        "run_regular_task", messages
    ) == ["记住我偏好简洁回答"]


@pytest.mark.parametrize(
    ("path", "payload"),
    [
        (
            "/api/sessions/fork",
            {"source_run_id": "run_note_companion"},
        ),
        (
            "/api/sessions/detach",
            {"run_id": "run_note_companion"},
        ),
        (
            "/api/sessions/tree/delete",
            {"run_id": "run_note_companion"},
        ),
        (
            "/api/yunbao/handoff/summary",
            {"run_id": "run_note_companion"},
        ),
        (
            "/api/yunbao/handoff/compact",
            {"run_id": "run_note_companion", "summary": "摘要"},
        ),
    ],
)
def test_task_only_actions_reject_note_companions(
    note_client: tuple[TestClient, str],
    path: str,
    payload: dict[str, str],
) -> None:
    client, _ = note_client
    response = client.post(path, json=payload)
    assert response.status_code == 409
    assert "笔记陪写" in str(response.json())


def test_handoff_cannot_use_note_companion_as_source(
    note_client: tuple[TestClient, str],
) -> None:
    client, run_id = note_client
    response = client.post(
        "/api/sessions",
        json={
            "run_id": "run_illegal_handoff",
            "title": "不应创建",
            "open": True,
            "handoff_from": run_id,
        },
    )
    assert response.status_code == 409


def test_deleting_note_companion_clears_its_private_prompt_context(
    note_client: tuple[TestClient, str],
) -> None:
    from src import run_history
    from src.yunbao_notes_context import (
        notes_prompt_addition,
        update_notes_context,
    )

    client, run_id = note_client
    update_notes_context(
        run_id=run_id,
        vault="云宝笔记",
        filename="研究/云宝.md",
        content="# 云宝",
        file_list=["研究/云宝.md"],
        owner="notes-window-1",
    )
    assert "云宝.md" in notes_prompt_addition(run_id)

    response = client.delete(f"/api/runs/{run_id}")

    assert response.status_code == 200
    assert notes_prompt_addition(run_id) == ""
    assert all(
        row.get("run_id") != run_id for row in run_history.list_runs()
    )
