from __future__ import annotations

from pathlib import Path


def test_session_fork_has_an_independent_domain_and_route_owner() -> None:
    from src.routes.session_fork import router

    assert any(route.path == "/api/sessions/fork" for route in router.routes)
    main_source = Path(__file__).parents[1] / "src" / "main.py"
    text = main_source.read_text(encoding="utf-8")
    assert '@app.post("/api/sessions/fork")' not in text


def test_session_fork_domain_does_not_import_application_entrypoint() -> None:
    source = Path(__file__).parents[1] / "src" / "session_fork.py"
    text = source.read_text(encoding="utf-8")
    assert "src.main" not in text
