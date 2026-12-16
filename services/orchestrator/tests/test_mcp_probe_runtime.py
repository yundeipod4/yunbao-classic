"""MCP Hub connection tests must expose honest tool counts and failures."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.main import app
from src.mcp_storage import load_servers


def test_mcp_probe_route_returns_readable_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("CLUTCH_MCP_DIR", str(tmp_path / "mcp"))
    client = TestClient(app)
    registered = client.post(
        "/api/mcp/servers/register",
        json={
            "name": "Broken",
            "transport": "stdio",
            "endpoint": "yunbao-mcp-definitely-missing-binary",
        },
    )
    assert registered.status_code == 200
    server_id = next(
        item["id"] for item in load_servers() if item.get("name") == "Broken"
    )

    response = client.post("/api/mcp/servers/test", json={"id": server_id})

    assert response.status_code == 200
    assert response.json()["ok"] is False
    assert response.json()["toolsCount"] == 0
    assert response.json()["error"]


@pytest.mark.asyncio
async def test_mcp_probe_rejects_unknown_server(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("CLUTCH_MCP_DIR", str(tmp_path / "mcp"))
    from src.mcp_storage import probe_server_by_id

    with pytest.raises(ValueError):
        await probe_server_by_id("missing")
