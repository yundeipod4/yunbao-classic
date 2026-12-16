"""Artifact generation has independent route and lifecycle ownership."""

from __future__ import annotations

import ast
from pathlib import Path

from src.routes.artifacts import router as artifacts_router


def test_artifact_routes_and_job_state_live_outside_main() -> None:
    paths = {str(route.path) for route in artifacts_router.routes}
    assert paths == {
        "/api/yunbao/artifact/generate",
        "/api/yunbao/artifact/revise",
        "/api/yunbao/artifact/job",
        "/api/yunbao/artifact/active-jobs",
        "/api/yunbao/artifact/activity",
        "/api/yunbao/artifact/collect-task-notes",
        "/api/yunbao/artifact/task-notes/{artifact_id}",
    }

    main_source = Path(__file__).parents[1] / "src" / "main.py"
    text = main_source.read_text(encoding="utf-8")
    assert '@app.post("/api/yunbao/artifact/' not in text
    assert '@app.get("/api/yunbao/artifact/' not in text
    assert "_artifact_jobs:" not in text


def test_artifact_runtime_does_not_import_application_composition() -> None:
    runtime_source = Path(__file__).parents[1] / "src" / "artifact_jobs_runtime.py"
    text = runtime_source.read_text(encoding="utf-8")
    imports = {
        alias.name
        for node in ast.walk(ast.parse(text))
        if isinstance(node, ast.Import)
        for alias in node.names
    }
    imports.update(
        node.module or ""
        for node in ast.walk(ast.parse(text))
        if isinstance(node, ast.ImportFrom)
    )
    assert "src.main" not in imports


def test_direct_collection_routes_do_not_create_html_jobs(tmp_path, monkeypatch, task_note_material):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from src import yunbao_artifacts as artifacts
    from src.artifact_jobs_runtime import artifact_jobs

    monkeypatch.setattr(artifacts, "ws_artifacts_dir", lambda: tmp_path)
    app = FastAPI()
    app.include_router(artifacts_router)
    request = {"request_id": "collect-route", "title": "过程记录", "room": "",
               "kind": "experience", "experience": {
                   "selection_id": "experience-route", "text": "待安装核验",
                   "context": task_note_material["selection"]["source"],
                   "sources": [], "origin": "user_selection",
               }}
    before = dict(artifact_jobs)
    with TestClient(app) as client:
        first = client.post("/api/yunbao/artifact/collect-task-notes", json=request)
        assert first.status_code == 201, first.text
        artifact = first.json()["artifact"]
        assert client.post("/api/yunbao/artifact/collect-task-notes", json=request).status_code == 200
        assert client.get(f'/api/yunbao/artifact/task-notes/{artifact["id"]}').json() == first.json()
        request["experience"]["text"] = "不同的内容"
        conflict = client.post("/api/yunbao/artifact/collect-task-notes", json=request)
        assert conflict.status_code == 409
        assert conflict.json()["detail"]["code"] == "REQUEST_CONFLICT"
        assert client.get("/api/yunbao/artifact/task-notes/unknown").status_code == 404
        (tmp_path / "index.json").write_text("broken")
        broken = client.get(f'/api/yunbao/artifact/task-notes/{artifact["id"]}')
        assert broken.status_code == 503
        assert broken.json()["detail"]["retryable"]
    assert artifact_jobs == before


def test_original_museum_routes_accept_id_and_reject_mixed_selectors(tmp_path, monkeypatch, task_note_material):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from pydantic import TypeAdapter
    from src.main import app as main_app
    from src import yunbao_artifacts as artifacts
    from src.task_notes import TaskNoteCollectRequest

    storage = tmp_path / "artifacts"
    storage.mkdir()
    monkeypatch.setattr(artifacts, "ws_artifacts_dir", lambda: storage)
    monkeypatch.setattr(Path, "home", staticmethod(lambda: tmp_path))
    calls = []
    monkeypatch.setattr("subprocess.run", lambda args, **kwargs: calls.append(args))
    request = TypeAdapter(TaskNoteCollectRequest).validate_python({
        "request_id": "ops-route", "title": "../任务记录", "room": "", "kind": "experience",
        "experience": {"selection_id": "ops-selection", "text": "用户已确认，安装待核验",
                       "context": task_note_material["selection"]["source"],
                       "sources": [], "origin": "user_selection"},
    })
    artifact, _ = artifacts.collect_task_notes(request)
    room = artifacts.create_room("验证")
    app = FastAPI()
    paths = {f"/api/yunbao/museum/{operation}" for operation in ("rename", "assign", "delete", "export")}
    app.router.routes.extend(route for route in main_app.routes if getattr(route, "path", None) in paths)
    with TestClient(app) as client:
        for operation, extra in [("rename", {"title": "../../记录"}), ("assign", {"room": room["id"]}), ("export", {}), ("delete", {})]:
            for selectors in [{}, {"path": "some.html", "artifact_id": artifact.id}, {"artifact_id": ""}]:
                invalid = client.post(f"/api/yunbao/museum/{operation}", json={**selectors, **extra})
                assert invalid.status_code == 422, invalid.text
        for operation, extra in [("rename", {"title": "../../记录"}), ("assign", {"room": room["id"]})]:
            result = client.post(f"/api/yunbao/museum/{operation}", json={"artifact_id": artifact.id, **extra})
            assert result.status_code == 200, result.text
        first = client.post("/api/yunbao/museum/export", json={"artifact_id": artifact.id})
        assert first.status_code == 200, first.text
        exported = Path(first.json()["exported"])
        assert exported.parent == tmp_path / "Downloads" and exported.suffix == ".md"
        assert "用户已确认，安装待核验" in exported.read_text()
        again = client.post("/api/yunbao/museum/export", json={"artifact_id": artifact.id})
        assert again.status_code == 200 and again.json()["exported"] != str(exported)
        with monkeypatch.context() as blocked:
            blocked.setattr(artifacts, "delete_ws_artifact", lambda *args, **kwargs: False)
            failure = client.post("/api/yunbao/museum/delete", json={"artifact_id": artifact.id})
            assert failure.status_code == 503, failure.text
            assert failure.json()["detail"]["retryable"]
        with monkeypatch.context() as blocked:
            def fail_write(_entries):
                raise OSError("disk full")
            blocked.setattr(artifacts, "_save_index", fail_write)
            for operation, extra in [("rename", {"title": "保存失败"}), ("assign", {"room": ""}), ("delete", {})]:
                failure = client.post(f"/api/yunbao/museum/{operation}", json={"artifact_id": artifact.id, **extra})
                assert failure.status_code == 503, failure.text
        assert client.post("/api/yunbao/museum/delete", json={"artifact_id": artifact.id}).json() == {"deleted": True}
        assert client.post("/api/yunbao/museum/export", json={"artifact_id": artifact.id}).status_code == 404


def test_original_museum_routes_keep_html_path_operations(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from src.main import app as main_app
    from src import yunbao_artifacts as artifacts

    monkeypatch.setattr(artifacts, "ws_artifacts_dir", lambda: tmp_path)
    monkeypatch.setattr("src.storage_helper.get_storage_dir", lambda: tmp_path)
    monkeypatch.setattr(Path, "home", staticmethod(lambda: tmp_path))
    monkeypatch.setattr("subprocess.run", lambda *args, **kwargs: None)
    artifact = artifacts.persist_generated_artifact(title="旧网页", html="<html><body>old</body></html>", mode="chat")
    app = FastAPI()
    paths = {"/api/yunbao/museum/rename", "/api/yunbao/museum/assign", "/api/yunbao/museum/delete", "/api/yunbao/museum/export"}
    app.router.routes.extend(route for route in main_app.routes if getattr(route, "path", None) in paths)
    with TestClient(app) as client:
        exported = client.post("/api/yunbao/museum/export", json={"path": artifact["path"]})
        assert exported.status_code == 200, exported.text
        assert Path(exported.json()["exported"]).read_bytes() == artifacts.resolve_ws_artifact(artifact["path"]).read_bytes()
        image = tmp_path / "images" / "image.png"
        image.parent.mkdir()
        image.write_bytes(b"\x89PNG\r\n\x1a\nfixture")
        exported_image = client.post("/api/yunbao/museum/export", json={"path": "wsimages/image.png"})
        assert exported_image.status_code == 200, exported_image.text
        assert Path(exported_image.json()["exported"]).read_bytes() == image.read_bytes()
        assert client.post("/api/yunbao/museum/rename", json={"path": artifact["path"], "title": "旧网页改名"}).status_code == 200
        assert client.post("/api/yunbao/museum/assign", json={"path": artifact["path"], "room": ""}).status_code == 200
        assert client.post("/api/yunbao/museum/delete", json={"path": artifact["path"]}).json() == {"deleted": True}
