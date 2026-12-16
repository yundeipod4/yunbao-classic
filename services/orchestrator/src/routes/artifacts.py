"""Notes and chat artifact-generation HTTP routes."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel

from src.artifact_jobs_runtime import (
    artifact_job_activity,
    artifact_jobs,
    finish_artifact_job,
    register_artifact_job,
    update_artifact_job_progress,
)
from src.task_notes import TaskNoteCollectRequest, TaskNoteError

router = APIRouter(tags=["artifacts"])


@router.post("/api/yunbao/artifact/collect-task-notes")
def collect_task_notes(body: TaskNoteCollectRequest, response: Response) -> dict[str, Any]:
    from src.yunbao_artifacts import collect_task_notes as persist_collection

    try:
        artifact, created = persist_collection(body)
        response.status_code = 201 if created else 200
        return {"artifact": artifact}
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.get("/api/yunbao/artifact/task-notes/{artifact_id}")
def read_task_notes_collection(artifact_id: str) -> dict[str, Any]:
    from src.yunbao_artifacts import read_task_note_collection

    try:
        return {"artifact": read_task_note_collection(artifact_id)}
    except TaskNoteError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


class ArtifactGenerateRequest(BaseModel):
    """Generate a museum-backed HTML page from chat or Notes content."""

    markdown: str
    title: str = ""
    mode: str = "chat"
    style: str = "elegant-light"


class ArtifactReviseRequest(BaseModel):
    """Create an independent revision of an existing workstation artifact."""

    path: str
    feedback: str


@router.post("/api/yunbao/artifact/generate")
async def yunbao_artifact_generate(body: ArtifactGenerateRequest) -> dict[str, Any]:
    from src.yunbao_artifacts import (
        ARTIFACT_STREAM_TOTAL_TIMEOUT_SEC,
        generate_artifact,
    )

    if not body.markdown.strip():
        raise HTTPException(
            status_code=400,
            detail={"message": "没有可生成的内容", "message_zh": "没有可生成的内容"},
        )
    job_id = register_artifact_job()

    def _on_progress(chars: int) -> None:
        job = artifact_jobs.get(job_id)
        if job is not None:
            update_artifact_job_progress(job, chars)

    async def _run() -> None:
        try:
            artifact = await asyncio.to_thread(
                generate_artifact,
                body.title,
                body.markdown,
                body.mode,
                body.style,
                _on_progress,
            )
            job = artifact_jobs.get(job_id)
            if job is not None:
                finish_artifact_job(job, status="done", artifact=artifact)
        except ValueError as exc:
            job = artifact_jobs.get(job_id)
            if job is not None:
                finish_artifact_job(job, status="error", message=str(exc))
        except Exception as exc:  # noqa: BLE001 - expose actionable job error
            job = artifact_jobs.get(job_id)
            if job is not None:
                finish_artifact_job(
                    job,
                    status="error",
                    message=f"生成失败：{exc}",
                )

    asyncio.create_task(_run())
    return {
        "job_id": job_id,
        "timeout_sec": int(ARTIFACT_STREAM_TOTAL_TIMEOUT_SEC),
    }


@router.post("/api/yunbao/artifact/revise")
async def yunbao_artifact_revise(body: ArtifactReviseRequest) -> dict[str, Any]:
    from src.yunbao_artifacts import (
        ARTIFACT_STREAM_TOTAL_TIMEOUT_SEC,
        revise_artifact,
    )
    from src.yunbao_data import YunbaoDataError

    feedback = body.feedback.strip()
    if not feedback:
        raise HTTPException(
            status_code=400,
            detail={
                "message": "修改意见不能为空",
                "message_zh": "修改意见不能为空",
            },
        )
    job_id = register_artifact_job()

    def _on_progress(chars: int) -> None:
        job = artifact_jobs.get(job_id)
        if job is not None:
            update_artifact_job_progress(job, chars)

    async def _run() -> None:
        try:
            artifact = await asyncio.to_thread(
                revise_artifact,
                body.path,
                feedback,
                _on_progress,
            )
            job = artifact_jobs.get(job_id)
            if job is not None:
                finish_artifact_job(job, status="done", artifact=artifact)
        except (OSError, ValueError, YunbaoDataError) as exc:
            job = artifact_jobs.get(job_id)
            if job is not None:
                finish_artifact_job(job, status="error", message=str(exc))
        except Exception as exc:  # noqa: BLE001 - expose actionable job error
            job = artifact_jobs.get(job_id)
            if job is not None:
                finish_artifact_job(
                    job,
                    status="error",
                    message=f"生成失败：{exc}",
                )

    asyncio.create_task(_run())
    return {
        "job_id": job_id,
        "timeout_sec": int(ARTIFACT_STREAM_TOTAL_TIMEOUT_SEC),
    }


@router.get("/api/yunbao/artifact/job")
async def yunbao_artifact_job(id: str) -> dict[str, Any]:
    job = artifact_jobs.get(id)
    if job is None:
        raise HTTPException(
            status_code=404,
            detail={"message": "任务不存在", "message_zh": "任务不存在"},
        )
    return job


@router.get("/api/yunbao/artifact/active-jobs")
async def yunbao_artifact_active_jobs() -> dict[str, Any]:
    """Return running count for the Notes-entry background activity badge."""

    return {"active": artifact_job_activity()["running"]}


@router.get("/api/yunbao/artifact/activity")
async def yunbao_artifact_activity() -> dict[str, Any]:
    """Return current count and latest terminal state without prompts/secrets."""

    return artifact_job_activity()
