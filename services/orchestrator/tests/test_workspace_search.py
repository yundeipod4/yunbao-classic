"""Workspace search completeness and request-local cancellation."""
from __future__ import annotations

import asyncio
import threading
from pathlib import Path

import pytest
from fastapi import HTTPException, Request
from fastapi.testclient import TestClient

from src.main import app
from src.workspace import WorkspaceError, add_workspace, search_workspace_files


def test_http_search_finds_target_after_twenty_thousand_nonmatches(tmp_path):
    root = tmp_path / "project"
    before = root / "a"
    before.mkdir(parents=True)
    for index in range(20001):
        (before / f"unrelated-{index:05}.txt").touch()
    target = root / "z" / "目标-LICENSE"
    target.parent.mkdir()
    target.write_text("synthetic")
    add_workspace(str(root))
    response = TestClient(app).get("/api/workspace/search", params={"query": "目标-license"})
    assert response.status_code == 200
    assert response.json() == {"files": [{
        "name": target.name, "path": "z/目标-LICENSE", "type": "file",
    }], "truncated": False}


def test_truncated_only_means_more_matching_results(tmp_path):
    for name in ("one.txt", "two.txt", "unrelated.md"):
        (tmp_path / name).touch()
    assert search_workspace_files(".txt", root=tmp_path, max_results=2)["truncated"] is False
    limited = search_workspace_files(".txt", root=tmp_path, max_results=1)
    assert [file["path"] for file in limited["files"]] == ["one.txt"]
    assert limited["truncated"] is True
    assert search_workspace_files("missing", root=tmp_path) == {"files": [], "truncated": False}


def test_search_keeps_artifacts_hidden_and_symlink_boundaries(tmp_path):
    root = tmp_path / "project"
    for folder in (".clutch/artifacts", ".git", "node_modules", "nested/deep"):
        directory = root / folder
        directory.mkdir(parents=True)
        (directory / "match.txt").touch()
    outside = tmp_path / "match-secret.txt"
    outside.touch()
    (root / "match-link.txt").symlink_to(outside)
    (root / "external").symlink_to(tmp_path, target_is_directory=True)
    (root / ".match-hidden").touch()
    result = search_workspace_files("match", root=root)
    assert [file["path"] for file in result["files"]] == [
        ".clutch/artifacts/match.txt", "nested/deep/match.txt",
    ]
    assert search_workspace_files("nested/deep", root=root)["files"] == [
        {"name": "match.txt", "path": "nested/deep/match.txt", "type": "file"},
    ]


def test_directory_failure_is_not_no_results(tmp_path, monkeypatch):
    def denied(*args, onerror, **kwargs):
        onerror(PermissionError("synthetic directory denied"))
        yield
    monkeypatch.setattr("src.workspace.os.walk", denied)
    with pytest.raises(WorkspaceError, match="synthetic directory denied"):
        search_workspace_files("missing", root=tmp_path)


def test_cancel_stops_inside_a_directory_without_a_partial_success(tmp_path, monkeypatch):
    stop = threading.Event()
    inspected = []
    original = Path.is_symlink
    def link_check(path):
        inspected.append(path)
        stop.set()
        return original(path)
    (tmp_path / "one.txt").touch()
    (tmp_path / "two.txt").touch()
    monkeypatch.setattr(Path, "is_symlink", link_check)
    with pytest.raises(InterruptedError):
        search_workspace_files("txt", root=tmp_path, cancelled=stop)
    assert len(inspected) == 1


def test_http_disconnect_stops_the_search_worker(tmp_path, monkeypatch):
    from src.routes.workspace import search_workspace_file
    add_workspace(str(tmp_path))
    started, stopped = threading.Event(), threading.Event()
    def slow_search(*args, cancelled, **kwargs):
        started.set()
        try:
            assert cancelled.wait(2), "search thread survived the disconnected request"
            raise InterruptedError("cancelled")
        finally:
            stopped.set()
    monkeypatch.setattr("src.workspace.search_workspace_files", slow_search)
    async def scenario():
        messages = asyncio.Queue()
        request = Request({"type": "http"}, receive=messages.get)
        task = asyncio.create_task(search_workspace_file(request, query="target"))
        assert await asyncio.to_thread(started.wait, 2)
        await messages.put({"type": "http.disconnect"})
        with pytest.raises(HTTPException) as error:
            await asyncio.wait_for(task, 2)
        assert error.value.status_code == 499
        assert await asyncio.to_thread(stopped.wait, 2)
    asyncio.run(scenario())
