"""In-process lifecycle state for Yunbao artifact generation jobs.

The HTTP layer owns request validation while this module owns the bounded job
registry and its state transitions.  Keeping the lifecycle independent from
``src.main`` lets Notes and the main chat observe the same canonical activity
without importing the application composition root.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any, Literal

ArtifactJob = dict[str, Any]
ArtifactJobStatus = Literal["done", "error"]

artifact_jobs: dict[str, ArtifactJob] = {}


def _iso_timestamp() -> str:
    return datetime.now(UTC).isoformat()


def new_artifact_job(*, now: str | None = None) -> ArtifactJob:
    timestamp = now or _iso_timestamp()
    return {
        "status": "generating",
        "chars": 0,
        "started_at": timestamp,
        "updated_at": timestamp,
        "message": None,
    }


def update_artifact_job_progress(
    job: ArtifactJob,
    chars: int,
    *,
    now: str | None = None,
) -> None:
    if job.get("status") != "generating":
        return
    job["chars"] = max(0, int(chars))
    job["updated_at"] = now or _iso_timestamp()


def finish_artifact_job(
    job: ArtifactJob,
    *,
    status: ArtifactJobStatus,
    artifact: dict[str, Any] | None = None,
    message: str | None = None,
    now: str | None = None,
) -> None:
    if job.get("status") != "generating":
        return
    job["status"] = status
    job["updated_at"] = now or _iso_timestamp()
    job["message"] = message if status == "error" else None
    if status == "done" and artifact is not None:
        job["artifact"] = artifact


def artifact_job_activity(
    jobs: dict[str, ArtifactJob] | None = None,
) -> dict[str, Any]:
    source = artifact_jobs if jobs is None else jobs
    records = [job for job in source.values() if isinstance(job, dict)]
    running = sum(1 for job in records if job.get("status") == "generating")
    latest = max(
        records,
        key=lambda job: str(job.get("updated_at") or job.get("started_at") or ""),
        default=None,
    )
    latest_status = str(latest.get("status")) if latest else None
    if latest_status not in {"generating", "done", "error"}:
        latest_status = None
    return {
        "running": running,
        "latest_status": latest_status,
        "latest_updated_at": (
            str(latest.get("updated_at") or latest.get("started_at"))
            if latest and (latest.get("updated_at") or latest.get("started_at"))
            else None
        ),
        "latest_message": (
            str(latest.get("message"))
            if latest and latest.get("message")
            else None
        ),
    }


def register_artifact_job() -> str:
    """Create one bounded record shared by generate and revise operations."""

    if len(artifact_jobs) > 50:
        for key in list(artifact_jobs.keys())[:-25]:
            artifact_jobs.pop(key, None)
    job_id = uuid.uuid4().hex
    artifact_jobs[job_id] = new_artifact_job()
    return job_id
