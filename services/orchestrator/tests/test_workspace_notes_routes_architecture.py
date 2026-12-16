"""Workspace and Notes domains have independent route ownership."""

from __future__ import annotations

import hashlib

from pathlib import Path

from fastapi.testclient import TestClient

from src.main import app
from src.routes.notes import router as notes_router
from src.routes.workspace import router as workspace_router


def test_workspace_and_notes_routes_live_outside_main() -> None:
    assert any(route.path == "/api/workspaces" for route in workspace_router.routes)
    assert any(route.path == "/api/workspace/notes" for route in notes_router.routes)
    source = Path(__file__).parents[1] / "src" / "main.py"
    text = source.read_text(encoding="utf-8")
    assert '@app.get("/api/workspaces' not in text
    assert '@app.post("/api/workspaces' not in text
    assert '@app.get("/api/workspace/notes' not in text
    assert '@app.post("/api/workspace/note' not in text


def test_workspace_route_preserves_not_authorized_contract() -> None:
    response = TestClient(app).get("/api/workspace")
    assert response.status_code == 404


def test_conversation_note_create_round_trip_uses_product_notes_store(
    tmp_path: Path,
) -> None:
    client = TestClient(app)
    content = "# 最终正文\n\n来自 Hybrid 对话的真实输出"

    created_response = client.post(
        "/api/workspace/notes/create",
        json={"title": "最终正文", "content": content},
    )
    assert created_response.status_code == 200
    created = created_response.json()
    assert created == {"path": "最终正文.md", "name": "最终正文"}

    listed_response = client.get("/api/workspace/notes")
    assert listed_response.status_code == 200
    assert [item["path"] for item in listed_response.json()["notes"]] == [
        "最终正文.md"
    ]

    read_response = client.get(
        "/api/workspace/note",
        params={"path": created["path"]},
    )
    assert read_response.status_code == 200
    assert read_response.json() == {"path": created["path"], "content": content, "sha256": hashlib.sha256(content.encode()).hexdigest()}
    assert (tmp_path / "notes" / "最终正文.md").read_text(encoding="utf-8") == content
