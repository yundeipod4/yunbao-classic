"""Capability settings must not be owned by the application assembly module."""

from __future__ import annotations

import inspect


def test_skills_tools_and_mcp_routes_have_dedicated_owners() -> None:
    from src.main import app
    from src.routes.mcp_hub import router as mcp_hub_router
    from src.routes.skills import router as skills_router
    from src.routes.tools import router as tools_router

    expected = {
        "/api/skills": "src.routes.skills",
        "/api/tools/status": "src.routes.tools",
        "/api/mcp/status": "src.routes.mcp_hub",
        "/api/mcp/servers/register": "src.routes.mcp_hub",
    }
    owners = {}
    for router in (skills_router, tools_router, mcp_hub_router):
        owners.update(
            {
                route.path: route.endpoint.__module__
                for route in router.routes
                if hasattr(route, "endpoint") and route.path in expected
            }
        )

    assert owners == expected
    assert any(
        getattr(route, "original_router", None) is skills_router
        for route in app.routes
    )
    assert any(
        getattr(route, "original_router", None) is tools_router
        for route in app.routes
    )
    assert any(
        getattr(route, "original_router", None) is mcp_hub_router
        for route in app.routes
    )


def test_main_no_longer_declares_capability_route_request_models() -> None:
    import src.main as main

    assert not hasattr(main, "SkillsMountRequest")
    assert not hasattr(main, "ToolConnectRequest")
    assert not hasattr(main, "McpRegisterRequest")


def test_capability_routes_do_not_import_application_assembly() -> None:
    """Route owners depend on runtime services, never the FastAPI assembly."""
    from src.routes import chat_commands, chat_files
    from src import plain_chat_pool_queue

    assert "from src.main import" not in inspect.getsource(chat_commands)
    assert "from src.main import" not in inspect.getsource(chat_files)
    assert "from src.main import" not in inspect.getsource(plain_chat_pool_queue)


def test_main_and_runtime_share_one_run_state_store() -> None:
    from src import main
    from src.run_state_runtime import run_states

    assert main._run_states is run_states
