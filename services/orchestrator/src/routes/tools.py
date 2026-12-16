"""External CLI tool configuration routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

router = APIRouter(tags=["tools"])


class ToolConnectRequest(BaseModel):
    tool_id: str


@router.get("/api/tools/status")
async def tools_status() -> dict[str, list[dict[str, Any]]]:
    from src.tools_status import list_tools_status

    return {"tools": list_tools_status(include_all=True)}


@router.post("/api/tools/auto-configure")
async def auto_configure_tool_endpoint(body: ToolConnectRequest) -> dict[str, Any]:
    from src.agent_type import AGENT_TYPES, _LEGACY_AI_ENGINE_TO_TYPE
    from src.terminal_cli_catalog import (
        CLI_ROUTING_CONFIGS,
        CURATED_CLI_ROUTING_TYPES,
        load_custom_cli_configs,
        save_custom_cli_configs,
    )
    from src.tools_status import resolve_tool_binary

    binary_path = resolve_tool_binary(body.tool_id)
    if not binary_path:
        raise HTTPException(
            status_code=400,
            detail={
                "message": f"Tool {body.tool_id} is not installed on this machine."
            },
        )

    candidate = _LEGACY_AI_ENGINE_TO_TYPE.get(body.tool_id, body.tool_id)
    agent_type_key = candidate if candidate in AGENT_TYPES else body.tool_id
    if agent_type_key in CURATED_CLI_ROUTING_TYPES:
        return {
            "status": "configured",
            "config": dict(CLI_ROUTING_CONFIGS[agent_type_key]),
        }

    from src.agent_type import normalize_agent_type
    from src.provider_registry import resolve_provider_spec
    from src.runtime_strategy import RuntimeStrategy

    if (
        resolve_provider_spec(normalize_agent_type(body.tool_id)).runtime_strategy
        == RuntimeStrategy.HTTP_DAEMON
    ):
        raise HTTPException(
            status_code=400,
            detail={
                "message": (
                    f"{body.tool_id} uses Yunbao Workstation's native HTTP integration "
                    "and does not need shell CLI auto-configure."
                ),
            },
        )

    try:
        from src.tools_status import auto_configure_cli_via_llm

        config = auto_configure_cli_via_llm(body.tool_id, binary_path)
        custom_configs = load_custom_cli_configs()
        custom_configs[agent_type_key] = config
        save_custom_cli_configs(custom_configs)
        CLI_ROUTING_CONFIGS[agent_type_key] = config
        return {"status": "configured", "config": config}
    except Exception as exc:
        raise HTTPException(status_code=500, detail={"message": str(exc)}) from exc


@router.post("/api/tools/connect")
async def connect_tool_endpoint(body: ToolConnectRequest) -> dict[str, Any]:
    from src.tools_status import connect_tool

    try:
        return connect_tool(body.tool_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc


@router.post("/api/tools/disconnect")
async def disconnect_tool_endpoint(body: ToolConnectRequest) -> dict[str, Any]:
    from src.tools_status import disconnect_tool

    try:
        return disconnect_tool(body.tool_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
