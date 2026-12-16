"""HTTP API for persisted scheduled reminders and Agent turns."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

router = APIRouter(tags=["scheduled-tasks"])


class ScheduledTaskCreateRequest(BaseModel):
    title: str = ""
    prompt: str
    interval_sec: int = Field(ge=30)
    enabled: bool = False
    confirm: bool = False
    run_agent_turn: bool = False
    agent_id: str = ""
    workspace_path: str = ""


class ScheduledTaskEnableRequest(BaseModel):
    confirm: bool = False


@router.get("/api/scheduled-tasks")
async def list_scheduled_tasks_route() -> dict[str, Any]:
    from src.scheduled_tasks import list_scheduled_tasks

    return {"tasks": list_scheduled_tasks()}


@router.get("/api/scheduled-tasks/events")
async def list_scheduled_task_events_route() -> dict[str, Any]:
    from src.scheduled_tasks import list_scheduled_task_events

    return {"events": list_scheduled_task_events()}


@router.post("/api/scheduled-tasks")
async def create_scheduled_task_route(
    body: ScheduledTaskCreateRequest,
) -> dict[str, Any]:
    from src.scheduled_tasks import create_scheduled_task

    try:
        task = create_scheduled_task(
            title=body.title,
            prompt=body.prompt,
            interval_sec=body.interval_sec,
            enabled=body.enabled,
            confirmed=body.confirm,
            run_agent_turn=body.run_agent_turn,
            agent_id=body.agent_id,
            workspace_path=body.workspace_path,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"task": task}


@router.post("/api/scheduled-tasks/{task_id}/enable")
async def enable_scheduled_task_route(
    task_id: str,
    body: ScheduledTaskEnableRequest,
) -> dict[str, Any]:
    from src.scheduled_tasks import set_scheduled_task_enabled

    try:
        task = set_scheduled_task_enabled(
            task_id, enabled=True, confirmed=body.confirm
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if task is None:
        raise HTTPException(status_code=404, detail="task not found")
    return {"task": task}


@router.post("/api/scheduled-tasks/{task_id}/disable")
async def disable_scheduled_task_route(task_id: str) -> dict[str, Any]:
    from src.scheduled_tasks import set_scheduled_task_enabled

    task = set_scheduled_task_enabled(task_id, enabled=False)
    if task is None:
        raise HTTPException(status_code=404, detail="task not found")
    return {"task": task}


@router.delete("/api/scheduled-tasks/{task_id}")
async def delete_scheduled_task_route(task_id: str) -> dict[str, Any]:
    from src.scheduled_tasks import delete_scheduled_task

    if not delete_scheduled_task(task_id):
        raise HTTPException(status_code=404, detail="task not found")
    return {"deleted": task_id}
