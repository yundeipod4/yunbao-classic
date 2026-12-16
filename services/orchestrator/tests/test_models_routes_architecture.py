"""Model configuration HTTP ownership belongs to a route module, not main."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from src.main import app
from src.routes.models import router as models_router


def test_model_routes_are_registered_once_outside_main() -> None:
    routes = [
        (route.path, tuple(sorted(getattr(route, "methods", set()))))
        for route in models_router.routes
        if getattr(route, "path", "").startswith(("/api/models", "/api/cli-config"))
    ]
    assert routes
    assert len(routes) == len(set(routes))
    source = Path(__file__).parents[1] / "src" / "main.py"
    text = source.read_text(encoding="utf-8")
    assert '@app.get("/api/models' not in text
    assert '@app.post("/api/models' not in text
    assert '@app.patch("/api/models' not in text
    assert '@app.delete("/api/models' not in text
    assert '@app.get("/api/cli-config' not in text
    assert '@app.post("/api/cli-config' not in text


def test_extracted_model_config_route_remains_live() -> None:
    response = TestClient(app).get("/api/models/config")
    assert response.status_code == 200
    assert "models" in response.json()
