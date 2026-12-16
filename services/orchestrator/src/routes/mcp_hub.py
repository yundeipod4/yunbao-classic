"""MCP server registry routes and status projection."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from src.preferences_storage import tr

router = APIRouter(tags=["mcp-hub"])


class McpRegisterRequest(BaseModel):
    name: str
    transport: str = Field(default="stdio")
    endpoint: str
    env: dict[str, str] = Field(default_factory=dict)


class McpServerIdRequest(BaseModel):
    id: str
    enabled: bool | None = None


class McpSaveConfigRequest(BaseModel):
    servers: list[dict[str, Any]]


@router.get("/api/mcp/status")
async def mcp_status() -> dict[str, Any]:
    from src.mcp_storage import build_mcp_status_payload

    return await build_mcp_status_payload()


@router.post("/api/mcp/servers/register")
async def register_mcp_server(body: McpRegisterRequest) -> dict[str, Any]:
    from src.mcp_storage import build_mcp_status_payload, register_server

    try:
        register_server(
            name=body.name,
            transport=body.transport,
            endpoint=body.endpoint,
            env=body.env,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    return await build_mcp_status_payload()


@router.post("/api/mcp/servers/remove")
async def remove_mcp_server(body: McpServerIdRequest) -> dict[str, Any]:
    from src.mcp_storage import build_mcp_status_payload, remove_server

    try:
        remove_server(body.id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
    return await build_mcp_status_payload()


@router.post("/api/mcp/servers/toggle")
async def toggle_mcp_server(body: McpServerIdRequest) -> dict[str, Any]:
    from src.mcp_storage import build_mcp_status_payload, toggle_server

    if body.enabled is None:
        raise HTTPException(
            status_code=400,
            detail={"message": tr("enabled field is required", "enabled 字段必填")},
        )
    try:
        toggle_server(body.id, enabled=body.enabled)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
    return await build_mcp_status_payload()


@router.post("/api/mcp/servers/test")
async def test_mcp_server(body: McpServerIdRequest) -> dict[str, Any]:
    """Probe one Hub server and return its real tools/list result."""
    from src.mcp_storage import probe_server_by_id

    try:
        return await probe_server_by_id(body.id)
    except ValueError as exc:
        raise HTTPException(
            status_code=404,
            detail={"message": str(exc)},
        ) from exc


@router.post("/api/mcp/config/save")
async def save_mcp_config(body: McpSaveConfigRequest) -> dict[str, Any]:
    from src.mcp_storage import build_mcp_status_payload, save_raw_config

    try:
        save_raw_config(body.servers)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    return await build_mcp_status_payload()


@router.post("/api/mcp/import/claude")
async def import_claude_mcp() -> dict[str, Any]:
    from src.mcp_storage import build_mcp_status_payload, import_from_claude

    import_from_claude()
    return await build_mcp_status_payload()
