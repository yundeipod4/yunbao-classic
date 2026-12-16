"""PTY diagnostics must use a public runtime boundary, not manager internals."""

from __future__ import annotations

import inspect


def test_pty_status_route_uses_public_manager_snapshot(monkeypatch) -> None:
    from fastapi.testclient import TestClient

    from src.interactive_pty_runtime import interactive_pty_manager
    from src.main import app
    from src.routes import pty

    expected = {
        "status": "ok",
        "active_sessions_count": 2,
        "attached_sessions_count": 1,
        "detached_sessions_count": 1,
    }
    monkeypatch.setattr(interactive_pty_manager, "status_snapshot", lambda: expected)

    response = TestClient(app).get("/api/pty/status")

    assert response.status_code == 200
    assert response.json() == expected
    assert "._sessions" not in inspect.getsource(pty)
