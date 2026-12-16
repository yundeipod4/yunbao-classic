"""Native source reads; existing Clutch sessions keep their original routes."""

import json
from contextlib import aclosing
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import StreamingResponse

from src.pragma_source import PragmaSourceError, native_source_target, read_prepared_definition, read_skill_source
from src.pragma_task_host import read_runtime_source
from src.routes.expert_teams import _task_host

router = APIRouter(tags=["runtime-source"])
_OBSERVATION_KEEPALIVE_SECONDS = 15


@router.get("/api/runs/{run_id}/runtime/skill-source")
async def get_skill_source(
    run_id: str,
    execution_id: str = Query(min_length=1, max_length=512),
    invocation_id: str = Query(min_length=1, max_length=512),
    sequence: int = Query(ge=0),
) -> dict[str, Any]:
    try:
        return await read_skill_source(run_id, execution_id=execution_id, invocation_id=invocation_id, sequence=sequence)
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.get("/api/runs/{run_id}/runtime/prepared-definition")
async def get_prepared_definition(
    run_id: str,
    execution_id: str = Query(min_length=1, max_length=512),
    interaction_id: str = Query(min_length=1, max_length=512),
    ref: str = Query(min_length=1, max_length=512),
    offset: int = Query(default=0, ge=0),
    limit_chars: int = Query(default=20000, ge=1, le=100000),
) -> dict[str, Any]:
    try:
        return await read_prepared_definition(run_id, execution_id=execution_id,
            interaction_id=interaction_id, ref=ref, offset=offset, limit_chars=limit_chars)
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error


@router.get("/api/runs/{run_id}/runtime/source")
async def get_native_runtime_source(
    run_id: str,
    invocation_id: str | None = Query(default=None, min_length=1, max_length=512),
    execution_id: str | None = Query(default=None, min_length=1, max_length=512),
    before_cursor: str | None = Query(default=None, min_length=1, max_length=4096),
    page_limit: int = Query(default=5, ge=1, le=20),
) -> dict[str, Any]:
    try:
        return await read_runtime_source(
            run_id, invocation_id, execution_id=execution_id,
            before_cursor=before_cursor, page_limit=page_limit,
        )
    except PragmaSourceError as error:
        raise HTTPException(
            status_code=error.status,
            detail={"code": error.code, "message": str(error)},
        ) from error


@router.get("/api/runs/{run_id}/runtime/watch")
async def watch_native_runtime_source(
    run_id: str,
    after: str | None = Query(default=None, min_length=1, max_length=4096),
    invocation_id: str | None = Query(default=None, min_length=1, max_length=512),
    execution_id: str | None = Query(default=None, min_length=1, max_length=512),
) -> StreamingResponse:
    try:
        native_source_target(invocation_id, execution_id)
        task = await _task_host(run_id)
        handle = await task.open_observation(
            after=after, invocation_id=invocation_id, execution_id=execution_id,
        )
    except PragmaSourceError as error:
        raise HTTPException(error.status, detail={"code": error.code, "message": str(error)}) from error

    async def stream():
        # Client cancellation closes only its original SDK subscriptions. The
        # shared Sidecar token protects this route just like the source read.
        async with aclosing(task.iter_observation(handle, idle_timeout=_OBSERVATION_KEEPALIVE_SECONDS)) as events:
            async for event in events:
                # WebKit closes a silent HTTP response after 60s. Blank NDJSON
                # lines keep this transport alive; they are not SDK events.
                yield "\n" if event is None else json.dumps(event, ensure_ascii=False) + "\n"

    return StreamingResponse(stream(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})
