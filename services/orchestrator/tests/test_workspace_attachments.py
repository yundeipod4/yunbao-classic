"""Workspace attachment upload and preview resolution contracts."""

from __future__ import annotations

import base64
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.main import app
from src.workspace import WorkspaceError, add_workspace


def _data_url(payload: bytes = b"png-bytes") -> str:
    encoded = base64.b64encode(payload).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def test_attachment_upload_is_bounded_to_active_workspace(tmp_path: Path) -> None:
    workspace = tmp_path / "project"
    workspace.mkdir()
    add_workspace(str(workspace))

    response = TestClient(app).post(
        "/api/workspace/attachments",
        json={"data_url": _data_url(), "analyze": False},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["path"].startswith(".clutch/attachments/")
    assert body["analysis_text"] == ""
    assert (workspace / body["path"]).read_bytes() == b"png-bytes"
    assert (workspace / ".clutch/attachments/.gitignore").read_text(
        encoding="utf-8"
    ) == "*\n"


def test_document_upload_preserves_selected_bytes_in_the_original_project(tmp_path, monkeypatch):
    from src.attachment_context import prepare_attachment_context
    from src.workspace import get_workspace

    original = tmp_path / "original"
    unrelated = tmp_path / "other"
    for root in (original, unrelated):
        root.mkdir()
        (root / "brief.md").write_text(f"Existing file in {root.name}", encoding="utf-8")
    add_workspace(str(unrelated))
    assert get_workspace()["workspace_path"] == str(unrelated.resolve())

    def resolve(run_id):
        if run_id != "source-run":
            raise WorkspaceError("Unknown task")
        return original

    monkeypatch.setattr("src.workspace.resolve_run_workspace_path", resolve)
    client = TestClient(app)
    payload = {"name": "brief.md", "content": base64.b64encode("明确选择的内容".encode()).decode()}
    assert client.post("/api/workspace/attachments/document", json={**payload, "run_id": "missing"}).status_code == 403
    result = client.post("/api/workspace/attachments/document", json={**payload, "run_id": "source-run"})
    assert result.status_code == 200
    path = result.json()["path"]
    assert (original / path).read_text() == "明确选择的内容"
    prepared = prepare_attachment_context(f"[file: {path}]", cwd=original)
    assert "明确选择的内容" in prepared.prompt_with_context
    assert "Existing file" not in prepared.prompt_with_context
    assert not (unrelated / ".clutch/attachments").exists()
    assert (original / "brief.md").read_text() == "Existing file in original"

def test_log_import_rejects_binary_then_reads_the_selected_text(tmp_path, monkeypatch):
    from src.attachment_context import prepare_attachment_context

    monkeypatch.setattr("src.workspace.resolve_run_workspace_path", lambda _run: tmp_path)
    client = TestClient(app)

    def upload(content):
        return client.post("/api/workspace/attachments/document", json={
            "run_id": "log-run", "name": "training.LOG", "content": base64.b64encode(content).decode(),
        })

    for binary in (b"\x89PNG\r\n\x1a\n", b"part\0data", b"\x01\x02"):
        assert upload(binary).status_code == 403
    assert not list(tmp_path.rglob("training.LOG"))
    content = b"\xef\xbb\xbf" + "训练记录 B-482\r\nexit=0".encode()
    result = upload(content)
    assert result.status_code == 200
    path = result.json()["path"]
    assert (tmp_path / path).read_bytes() == content
    context = prepare_attachment_context(f"[file: {path}]", cwd=tmp_path)
    assert "训练记录 B-482" in context.prompt_with_context


def test_same_name_documents_preserve_order_display_names_and_legacy_refs(tmp_path, monkeypatch):
    from src.attachment_context import prepare_attachment_context
    from src.workspace_attachments import save_run_document_attachment

    monkeypatch.setattr("src.workspace.resolve_run_workspace_path", lambda _: tmp_path)
    name = "方案[终]%25.md"
    paths = [
        save_run_document_attachment("run", name, base64.b64encode(text.encode()).decode())["path"]
        for text in ("第一份正文", "第二份正文")
    ]
    assert paths[0] != paths[1]
    legacy = ".clutch/attachments/documents/old-uuid.md"
    (tmp_path / legacy).write_text("旧正文")
    selected = [paths[1], legacy, paths[0]]
    prompt = "\n".join(f"[file: {path}]" for path in selected)
    result = prepare_attachment_context(prompt, cwd=tmp_path)
    assert result.paths == [str(tmp_path / path) for path in selected]
    context = result.prompt_with_context
    from src.session_titles import clean_title_fragment

    assert clean_title_fragment(prompt) == name
    assert context.count(f"附件：{name}\n") == 2
    assert context.index("第二份正文") < context.index("旧正文") < context.index("第一份正文")
    with pytest.raises(WorkspaceError):
        save_run_document_attachment("run", "../escape.md", "YQ==")


def test_svg_media_has_an_image_type_and_keeps_strict_path_rules(tmp_path: Path, monkeypatch) -> None:
    from src.preferences_storage import save_strict_sandbox
    from src import workspace as workspace_module

    root = tmp_path / "images"
    root.mkdir()
    (root / "image.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"/>', encoding="utf-8")
    monkeypatch.setattr(workspace_module, "resolve_run_workspace_path", lambda _run: root)
    save_strict_sandbox(True)
    client = TestClient(app)
    absolute = client.get("/api/workspace/media", params={"path": str(root / "image.svg"), "run_id": "owned"})
    assert absolute.status_code == 403
    relative = client.get("/api/workspace/media", params={"path": "image.svg", "run_id": "owned"})
    assert relative.status_code == 200
    assert relative.headers["content-type"] == "image/svg+xml"


def test_attachment_upload_rejects_non_image_data_url(tmp_path: Path) -> None:
    workspace = tmp_path / "project"
    workspace.mkdir()
    add_workspace(str(workspace))

    response = TestClient(app).post(
        "/api/workspace/attachments",
        json={"data_url": "data:text/plain;base64,SGVsbG8gd29ybGQ=", "analyze": False},
    )

    assert response.status_code == 403


def test_workspace_path_resolution_handles_unique_and_ambiguous_names(
    tmp_path: Path,
) -> None:
    from src.workspace_attachments import resolve_workspace_file_path

    workspace = tmp_path / "project"
    workspace.mkdir()
    (workspace / "src").mkdir()
    (workspace / "src/only.ts").write_text("export {};", encoding="utf-8")
    (workspace / "a").mkdir()
    (workspace / "b").mkdir()
    (workspace / "a/same.md").write_text("a", encoding="utf-8")
    (workspace / "b/same.md").write_text("b", encoding="utf-8")
    add_workspace(str(workspace))

    assert resolve_workspace_file_path("src/only.ts") == {
        "ok": True,
        "path": "src/only.ts",
        "match": "exact",
    }
    assert resolve_workspace_file_path("only.ts") == {
        "ok": True,
        "path": "src/only.ts",
        "match": "basename",
    }
    assert resolve_workspace_file_path("same.md") == {
        "ok": False,
        "reason": "ambiguous",
    }


def test_workspace_path_resolution_honors_the_run_bound_root(tmp_path: Path) -> None:
    from src.workspace_attachments import resolve_workspace_file_path

    task_workspace = tmp_path / "task-project"
    active_workspace = tmp_path / "active-project"
    task_workspace.mkdir()
    active_workspace.mkdir()
    (task_workspace / "deliverable.docx").write_bytes(b"task-output")
    (active_workspace / "deliverable.docx").write_bytes(b"wrong-output")
    add_workspace(str(task_workspace))
    add_workspace(str(active_workspace))

    assert resolve_workspace_file_path(
        "deliverable.docx",
        workspace_path=str(task_workspace),
    ) == {
        "ok": True,
        "path": "deliverable.docx",
        "match": "exact",
    }


@pytest.mark.parametrize("suffix", [")", ";", "]"])
def test_exact_file_target_keeps_literal_punctuation(tmp_path: Path, suffix: str) -> None:
    workspace = tmp_path / "project"
    workspace.mkdir()
    (workspace / "report.md").write_text("different file", encoding="utf-8")
    target = workspace / f"report.md{suffix}"
    target.write_text("literal filename", encoding="utf-8")
    add_workspace(str(workspace))
    client = TestClient(app)
    for path in (target.name, str(target)):
        result = client.get("/api/workspace/file/resolve", params={"path": path, "exact_only": True})
        assert result.json()["ok"] is True
        assert result.json()["path"] == target.name
        assert result.json()["match"] == "exact"
    target.unlink()
    assert client.get("/api/workspace/file/resolve", params={
        "path": target.name, "exact_only": True,
    }).json() == {"ok": False, "reason": "not_found"}


def test_exact_message_path_never_falls_back_to_another_file(tmp_path: Path) -> None:
    workspace = tmp_path / "project"
    (workspace / "b").mkdir(parents=True)
    (workspace / "b/report.md").write_text("wrong file", encoding="utf-8")
    add_workspace(str(workspace))
    client = TestClient(app)
    for target in ["a/report.md", "report.md", str(workspace / "a/report.md")]:
        response = client.get("/api/workspace/file/resolve", params={
            "path": target, "exact_only": True,
        })
        assert response.status_code == 200
        assert response.json() == {"ok": False, "reason": "not_found"}
    resolved = client.get("/api/workspace/file/resolve", params={
        "path": "b/report.md", "exact_only": True,
    })
    assert resolved.json()["path"] == "b/report.md"
    assert resolved.json()["match"] == "exact"


@pytest.mark.parametrize("relative_path", [
    "result.txt", ".clutch/artifacts/任务卡片工程链-沉淀指令-优化版.md",
])
@pytest.mark.parametrize("runtime", ["clutch", "pragma"])
def test_workspace_file_routes_use_the_run_bound_workspace(
    tmp_path: Path, relative_path: str, runtime: str,
) -> None:
    from src.run_history import register_pragma_task, upsert_session
    from src.run_state_store import load_run_state, save_run_state
    from src.state import initial_state

    task_workspace = tmp_path / "task-project"
    active_workspace = tmp_path / "active-project"
    task_workspace.mkdir()
    active_workspace.mkdir()
    for workspace, content in ((task_workspace, "task-output"), (active_workspace, "wrong-output")):
        target = workspace / relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    # An exact nested path must also win over a same-basename root file.
    if "/" in relative_path:
        (task_workspace / Path(relative_path).name).write_text("root-output", encoding="utf-8")
    task = add_workspace(str(task_workspace))
    add_workspace(str(active_workspace))
    run_id = "run_owned_file"
    if runtime == "pragma":
        register_pragma_task(run_id, mission_id="mission-owned-file", workspace=task,
                             title="Owned output", active_clutch_ids=[])
        assert load_run_state(run_id) is None
    else:
        upsert_session(
            {"run_id": run_id, "workspace_id": task["id"], "title": "Owned output", "open": True}
        )
        save_run_state(
            {**initial_state(run_id), "workspace_id": task["id"], "workspace_path": str(task_workspace)}
        )

    client = TestClient(app)
    resolved = client.get(
        "/api/workspace/file/resolve",
        params={"path": relative_path, "run_id": run_id},
    )
    preview = client.get(
        "/api/workspace/file",
        params={"path": relative_path, "run_id": run_id},
    )

    assert resolved.status_code == 200
    assert resolved.json() == {
        "ok": True,
        "path": relative_path,
        "match": "exact",
        "workspace_path": str(task_workspace),
    }
    assert preview.status_code == 200
    assert preview.json()["content"] == "task-output"


@pytest.mark.parametrize("failure", ["revoked", "missing", "unbound", "mismatched", "unknown-runtime"])
def test_native_file_routes_never_borrow_another_workspace(tmp_path: Path, failure: str) -> None:
    from src.run_history import get_run_record, register_pragma_task, upsert_session
    from src.workspace import remove_workspace

    original, active = tmp_path / "original", tmp_path / "active"
    original.mkdir()
    active.mkdir()
    (active / "report.md").write_text("OTHER_PROJECT_SECRET", encoding="utf-8")
    workspace = add_workspace(str(original))
    register_pragma_task("native-files", mission_id="mission-files", workspace=workspace,
                         title="Report", active_clutch_ids=[])
    other = add_workspace(str(active))
    if failure == "revoked":
        remove_workspace(workspace["id"])
    elif failure == "missing":
        original.rmdir()
    else:
        record = get_run_record("native-files")
        if failure == "unbound":
            record["workspace_id"] = ""
        elif failure == "mismatched":
            record["workspace_id"] = other["id"]
        else:
            record["runtime_ref"]["runtime"] = "unrecognized"
        upsert_session(record)

    for endpoint in ("/api/workspace/file/resolve", "/api/workspace/file"):
        response = TestClient(app).get(endpoint, params={"run_id": "native-files", "path": "report.md"})
        assert response.status_code == 403
        assert "OTHER_PROJECT_SECRET" not in response.text


def test_attachment_service_rejects_empty_payload(tmp_path: Path) -> None:
    from src.workspace_attachments import save_attachment_data_url

    workspace = tmp_path / "project"
    workspace.mkdir()
    add_workspace(str(workspace))

    with pytest.raises(WorkspaceError, match="Empty image payload"):
        save_attachment_data_url("data:image/png;base64,", analyze=False)


def test_import_first_document_into_its_unregistered_draft_workspace(tmp_path):
    from src.run_history import get_run_record
    from src.workspace import remove_workspace

    selected = tmp_path / "selected"
    other = tmp_path / "other"
    for path in (selected, other):
        path.mkdir()
    project = add_workspace(str(selected))
    run_id = "attachment-draft-first"
    client = TestClient(app)
    with client.websocket_connect(f"/ws/runs/{run_id}") as socket:
        socket.receive_json()
        assert get_run_record(run_id) is None
        add_workspace(str(other))
        payload = {"run_id": run_id, "name": "source.md", "content": "YQ==", "draft_workspace_path": str(selected)}
        def upload(**overrides):
            return client.post("/api/workspace/attachments/document", json={**payload, **overrides})
        assert upload(draft_workspace_path=str(other)).status_code == 403
        assert upload(draft_workspace_path=str(tmp_path)).status_code == 403
        assert upload(run_id="not-a-live-draft").status_code == 403
        response = upload()
        assert response.status_code == 200, response.text
        assert (selected / response.json()["path"]).read_text() == "a"
        assert not (other / ".clutch/attachments").exists()
        assert get_run_record(run_id) is None
        remove_workspace(project["id"])
        assert upload().status_code == 403
    add_workspace(str(selected))
    assert upload().status_code == 403
    with client.websocket_connect(f"/ws/runs/{run_id}") as socket:
        socket.receive_json()
        assert client.delete(f"/api/runs/{run_id}").status_code == 200
        assert upload().status_code == 403
