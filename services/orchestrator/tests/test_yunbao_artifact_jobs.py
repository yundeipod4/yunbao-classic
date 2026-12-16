"""Artifact job lifecycle and activity-summary regressions."""

from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient

from src import main
from src import artifact_jobs_runtime as artifact_runtime
from src.routes.artifacts import ArtifactReviseRequest, yunbao_artifact_revise


@pytest.fixture(autouse=True)
def clear_artifact_jobs():
    artifact_runtime.artifact_jobs.clear()
    yield
    artifact_runtime.artifact_jobs.clear()


def test_new_job_and_progress_have_iso_timestamps() -> None:
    job = artifact_runtime.new_artifact_job(now="2026-07-29T10:00:00+00:00")
    datetime.fromisoformat(job["started_at"])
    datetime.fromisoformat(job["updated_at"])
    assert job == {
        "status": "generating",
        "chars": 0,
        "started_at": "2026-07-29T10:00:00+00:00",
        "updated_at": "2026-07-29T10:00:00+00:00",
        "message": None,
    }

    artifact_runtime.update_artifact_job_progress(
        job,
        437,
        now="2026-07-29T10:01:00+00:00",
    )
    assert job["chars"] == 437
    assert job["updated_at"] == "2026-07-29T10:01:00+00:00"


def test_done_and_error_are_terminal() -> None:
    done = artifact_runtime.new_artifact_job(now="2026-07-29T10:00:00+00:00")
    artifact_runtime.finish_artifact_job(
        done,
        status="done",
        artifact={"id": "artifact-1"},
        now="2026-07-29T10:02:00+00:00",
    )
    artifact_runtime.update_artifact_job_progress(
        done,
        999,
        now="2026-07-29T10:03:00+00:00",
    )
    assert done["status"] == "done"
    assert done["artifact"] == {"id": "artifact-1"}
    assert done["updated_at"] == "2026-07-29T10:02:00+00:00"

    failed = artifact_runtime.new_artifact_job(now="2026-07-29T11:00:00+00:00")
    artifact_runtime.finish_artifact_job(
        failed,
        status="error",
        message="网页生成超过 300 秒，已停止",
        now="2026-07-29T11:05:00+00:00",
    )
    assert failed["status"] == "error"
    assert failed["message"] == "网页生成超过 300 秒，已停止"


def test_activity_summary_and_compatible_active_count() -> None:
    running = artifact_runtime.new_artifact_job(now="2026-07-29T10:00:00+00:00")
    failed = artifact_runtime.new_artifact_job(now="2026-07-29T11:00:00+00:00")
    artifact_runtime.finish_artifact_job(
        failed,
        status="error",
        message="生成失败",
        now="2026-07-29T11:01:00+00:00",
    )
    artifact_runtime.artifact_jobs.update({"running": running, "failed": failed})

    assert artifact_runtime.artifact_job_activity() == {
        "running": 1,
        "latest_status": "error",
        "latest_updated_at": "2026-07-29T11:01:00+00:00",
        "latest_message": "生成失败",
    }

    client = TestClient(main.app)
    assert client.get("/api/yunbao/artifact/active-jobs").json() == {"active": 1}
    assert client.get("/api/yunbao/artifact/activity").json() == {
        "running": 1,
        "latest_status": "error",
        "latest_updated_at": "2026-07-29T11:01:00+00:00",
        "latest_message": "生成失败",
    }


def test_start_job_returns_the_backend_stream_budget(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "src.yunbao_artifacts.generate_artifact",
        lambda *_args, **_kwargs: {"id": "artifact-1"},
    )

    response = TestClient(main.app).post(
        "/api/yunbao/artifact/generate",
        json={"markdown": "# 慢首字网页", "title": "测试"},
    )

    assert response.status_code == 200
    assert response.json()["timeout_sec"] == 540


async def _wait_for_artifact_job(
    job_id: str,
    attempts: int = 30,
) -> dict[str, Any]:
    for _ in range(attempts):
        job = artifact_runtime.artifact_jobs[job_id]
        if job["status"] != "generating":
            return job
        await asyncio.sleep(0.01)
    raise AssertionError("artifact job did not finish")


async def test_start_revision_job_uses_existing_budget_and_completes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "src.yunbao_artifacts.revise_artifact",
        lambda path, feedback, on_progress=None: {
            "id": "revised",
            "title": "原网页 · 修改版",
            "created_at": "2026-07-30T12:00:00",
            "mode": "note",
            "path": "wsartifacts/revised.html",
            "room": "",
        },
    )

    response = await yunbao_artifact_revise(
        ArtifactReviseRequest(
            path="wsartifacts/original.html",
            feedback="改成冷灰蓝",
        )
    )
    assert response["timeout_sec"] == 540
    job = await _wait_for_artifact_job(response["job_id"])

    assert job["status"] == "done"
    assert job["artifact"]["id"] == "revised"


def test_revision_job_rejects_blank_feedback() -> None:
    response = TestClient(main.app).post(
        "/api/yunbao/artifact/revise",
        json={"path": "wsartifacts/original.html", "feedback": "   "},
    )

    assert response.status_code == 400
    assert response.json()["detail"]["message"] == "修改意见不能为空"


async def test_revision_job_reports_source_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "src.yunbao_artifacts.revise_artifact",
        lambda path, feedback, on_progress=None: (_ for _ in ()).throw(
            ValueError("原网页已不存在，无法继续修改")
        ),
    )

    response = await yunbao_artifact_revise(
        ArtifactReviseRequest(
            path="wsartifacts/missing.html",
            feedback="调整配色",
        )
    )
    job = await _wait_for_artifact_job(response["job_id"])

    assert job["status"] == "error"
    assert job["message"] == "原网页已不存在，无法继续修改"
