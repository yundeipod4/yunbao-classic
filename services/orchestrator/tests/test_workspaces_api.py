"""Multi-workspace API — M2-09."""

from __future__ import annotations

import json
import sqlite3
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from src.main import app


def test_list_empty_workspaces() -> None:
    client = TestClient(app)
    response = client.get("/api/workspaces")
    assert response.status_code == 200
    body = response.json()
    assert body["workspaces"] == []
    assert body["active_id"] is None


@pytest.mark.parametrize("broken", ['{"workspaces":', '{"workspaces":[{"name":"lost"}]}', '{"workspaces":null}',
    '{"workspaces":[],"active_id":[]}', '{"workspaces":[{"id":"w","workspace_path":" "}]}',
    '{"workspaces":[],"repository_groups":[{"id":"g","workspace_ids":"w"}]}'])
def test_cold_registry_fault_preserves_source_and_retries(tmp_path, monkeypatch, broken):
    from src import workspace

    path = tmp_path / "workspaces.json"
    monkeypatch.setenv(workspace.WORKSPACES_ENV, str(path))
    monkeypatch.setattr(workspace, "_persistence_disabled", False)
    monkeypatch.setattr(workspace, "_loaded", False)
    path.write_text(broken, encoding="utf-8")
    client = TestClient(app, raise_server_exceptions=False)
    assert client.get("/api/workspaces").status_code == 503
    assert client.post("/api/workspaces", json={"path": str(tmp_path)}).status_code == 503
    with client.websocket_connect("/ws/runs/run_registry_unavailable") as socket:
        event = socket.receive_json()
        assert event["event"] == "error" and event["data"]["code"] == "workspace_registry_unavailable"
    assert path.read_text(encoding="utf-8") == broken
    row = {"id": workspace.stable_workspace_id(tmp_path), "workspace_path": str(tmp_path), "name": tmp_path.name}
    path.write_text(json.dumps({"workspaces": [row], "active_id": row["id"]}), encoding="utf-8")
    assert client.get("/api/workspaces").json() == {"workspaces": [row], "active_id": row["id"], "groups": []}


def test_tree_never_traverses_a_symlink_outside_the_workspace(tmp_path: Path) -> None:
    from src.workspace import add_workspace, list_tree

    root = tmp_path / "project"
    root.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "private-name.txt").write_text("synthetic", encoding="utf-8")
    (root / "external").symlink_to(outside, target_is_directory=True)
    (root / "inside.txt").write_text("public", encoding="utf-8")
    add_workspace(str(root))

    assert list_tree() == [{"name": "inside.txt", "path": "inside.txt", "type": "file"}]


def test_tree_and_open_share_the_original_runs_isolated_root(tmp_path, monkeypatch):
    from src import workspace, run_history
    from src.run_state_store import save_run_state

    base, isolated, other = [tmp_path / name for name in ("base", "isolated", "other")]
    for root in (base, isolated, other):
        root.mkdir()
        (root / "shared.txt").write_text(root.name)
        (root / f"{root.name}-only.txt").write_text(root.name)
    entry = workspace.add_workspace(str(base))
    run_history.upsert_session({"run_id": "scoped-tree", "workspace_id": entry["id"], "title": "Fixture"})
    state = {"run_id": "scoped-tree", "workspace_id": entry["id"], "worktree_isolation": {"enabled": True, "id": "fixture"}}
    save_run_state(state)
    monkeypatch.setattr("src.worktree_isolation.resolve_worktree_workspace", lambda *_: isolated)
    workspace.add_workspace(str(other))
    client = TestClient(app)
    def paths():
        response = client.get('/api/workspace/tree', params={"run_id": "scoped-tree"})
        assert response.status_code == 200
        return {node["path"] for node in response.json()["nodes"]}
    assert paths() == {"shared.txt", "isolated-only.txt"}
    assert client.get('/api/workspace/file', params={"run_id": "scoped-tree", "path": "shared.txt"}).json()["content"] == "isolated"
    state["worktree_isolation"]["enabled"] = False
    save_run_state(state)
    assert paths() == {"shared.txt", "base-only.txt"}
    assert client.get('/api/workspace/tree', params={"run_id": "missing"}).status_code != 200


def test_tree_loads_only_requested_directory_at_any_depth(tmp_path, monkeypatch):
    from src import workspace

    root = tmp_path / "project"
    nested = root / "one" / "two" / "three" / "four" / "five"
    nested.mkdir(parents=True)
    (nested / "result.md").write_text("synthetic")
    workspace.add_workspace(str(root))
    original = Path.iterdir
    visited = []

    def tracked(path):
        visited.append(path)
        return original(path)

    monkeypatch.setattr(Path, "iterdir", tracked)
    client = TestClient(app)
    response = client.get("/api/workspace/tree")
    assert response.status_code == 200
    assert response.json()["nodes"] == [
        {"name": "one", "path": "one", "type": "folder"}
    ]
    assert visited == [root]
    response = client.get(
        "/api/workspace/tree", params={"path": "one/two/three/four/five"}
    )
    assert response.status_code == 200
    assert response.json()["nodes"] == [
        {"name": "result.md", "path": "one/two/three/four/five/result.md", "type": "file"}
    ]


def test_tree_reports_unreadable_directory_instead_of_empty(tmp_path, monkeypatch):
    from src import workspace

    root = tmp_path / "project"
    root.mkdir()
    workspace.add_workspace(str(root))
    original = Path.iterdir

    def denied(path):
        if path == root:
            raise PermissionError("synthetic access denied")
        return original(path)

    monkeypatch.setattr(Path, "iterdir", denied)
    response = TestClient(app).get("/api/workspace/tree")
    assert response.status_code != 200
    assert "synthetic access denied" in response.text


def test_lazy_tree_keeps_hidden_product_and_symlink_boundaries(tmp_path):
    from src import workspace

    root = tmp_path / "project"
    root.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "private.md").write_text("synthetic")
    (root / "external").symlink_to(outside, target_is_directory=True)
    for name in ("notes", ".git", "empty"):
        (root / name).mkdir()
    workspace.add_workspace(str(root))
    client = TestClient(app)
    assert client.get("/api/workspace/tree").json()["nodes"] == [
        {"name": "empty", "path": "empty", "type": "folder"}
    ]
    assert client.get("/api/workspace/tree", params={"path": "empty"}).json()["nodes"] == []
    for path in ("../outside", "external", "notes", ".git"):
        assert client.get("/api/workspace/tree", params={"path": path}).status_code != 200


def test_add_and_list_workspaces(tmp_path: Path) -> None:
    client = TestClient(app)
    first = tmp_path / "alpha"
    second = tmp_path / "beta"
    first.mkdir()
    second.mkdir()

    add_first = client.post("/api/workspaces", json={"path": str(first)})
    assert add_first.status_code == 200
    first_body = add_first.json()
    assert first_body["name"] == "alpha"

    add_second = client.post("/api/workspaces", json={"path": str(second)})
    assert add_second.status_code == 200

    listed = client.get("/api/workspaces").json()
    assert len(listed["workspaces"]) == 2
    assert listed["active_id"] == add_second.json()["id"]

    activate = client.post(f"/api/workspaces/{first_body['id']}/activate")
    assert activate.status_code == 200
    assert client.get("/api/workspaces").json()["active_id"] == first_body["id"]
    assert client.get("/api/workspace").json()["workspace_path"] == str(first)


def test_add_existing_path_activates_without_duplicate(tmp_path: Path) -> None:
    client = TestClient(app)
    project = tmp_path / "clutch"
    project.mkdir()

    first = client.post("/api/workspaces", json={"path": str(project)}).json()
    other = tmp_path / "other"
    other.mkdir()
    client.post("/api/workspaces", json={"path": str(other)})
    second = client.post("/api/workspaces", json={"path": str(project)}).json()

    assert first["id"] == second["id"]
    listed = client.get("/api/workspaces").json()
    assert len(listed["workspaces"]) == 2
    assert listed["active_id"] == first["id"]


def test_workspace_id_is_stable_for_resolved_path(tmp_path: Path) -> None:
    from src.workspace import stable_workspace_id

    project = tmp_path / "stable"
    project.mkdir()

    assert stable_workspace_id(project.resolve()) == stable_workspace_id(
        project.resolve()
    )
    assert stable_workspace_id(project.resolve()).startswith("ws_")


def test_run_workspace_resolution_ignores_later_active_workspace_switch(
    tmp_path: Path,
) -> None:
    from src import run_history, workspace

    original = tmp_path / "original"
    current = tmp_path / "current"
    original.mkdir()
    current.mkdir()
    original_entry = workspace.add_workspace(str(original))
    run_history.upsert_session(
        {
            "run_id": "run_background",
            "workspace_id": original_entry["id"],
            "title": "后台任务",
            "conversation_scope": "task",
        }
    )
    workspace.add_workspace(str(current))

    resolved = workspace.get_workspace_for_run("run_background")

    assert resolved is not None
    assert resolved["id"] == original_entry["id"]
    assert resolved["workspace_path"] == str(original)


def test_legacy_workspace_ids_migrate_with_groups_and_history(
    tmp_path: Path,
    monkeypatch,
) -> None:
    from src import workspace
    from src.workspace import stable_workspace_id

    first = tmp_path / "legacy-alpha"
    second = tmp_path / "legacy-beta"
    first.mkdir()
    second.mkdir()
    store = tmp_path / "workspaces.json"
    store.write_text(
        json.dumps(
            {
                "workspaces": [
                    {
                        "id": "ws_old_alpha",
                        "workspace_path": str(first),
                        "name": "Alpha",
                    },
                    {
                        "id": "ws_old_beta",
                        "workspace_path": str(second),
                        "name": "Beta",
                    },
                ],
                "active_id": "ws_old_beta",
                "repository_groups": [
                    {
                        "id": "grp_one",
                        "name": "Group",
                        "collapsed": False,
                        "workspace_ids": ["ws_old_alpha", "ws_old_beta"],
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    history = tmp_path / "history.json"
    history.write_text(
        json.dumps(
            [
                {
                    "run_id": "run-alpha",
                    "workspace_id": "ws_old_alpha",
                    "title": "alpha",
                },
                {
                    "run_id": "run-beta",
                    "workspace_id": "ws_old_beta",
                    "title": "beta",
                },
            ]
        ),
        encoding="utf-8",
    )
    states = tmp_path / "states"
    states.mkdir()
    (states / "run-alpha.json").write_text(
        json.dumps(
            {
                "run_id": "run-alpha",
                "workspace_id": "ws_old_alpha",
                "workspace_path": str(first),
                "messages": [{"agent": "User", "text": "alpha"}],
            }
        ),
        encoding="utf-8",
    )
    (states / "run-beta.json").write_text(
        json.dumps(
            {
                "run_id": "run-beta",
                "workspace_id": "ws_old_beta",
                "workspace_path": str(second),
                "dispatch_log": [{"id": "dispatch-beta"}],
            }
        ),
        encoding="utf-8",
    )
    memory = tmp_path / "memory.sqlite"
    conn = sqlite3.connect(memory)
    try:
        conn.execute(
            "CREATE TABLE conversations (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL)"
        )
        conn.executemany(
            "INSERT INTO conversations (id, workspace_id) VALUES (?, ?)",
            [("run-alpha", "ws_old_alpha"), ("run-beta", "ws_old_beta")],
        )
        conn.commit()
    finally:
        conn.close()
    monkeypatch.setenv("CLUTCH_WORKSPACES_FILE", str(store))
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    workspace._workspaces = {}
    workspace._repository_groups = {}
    workspace._active_id = None
    workspace._loaded = False
    workspace._persistence_disabled = False

    listed = workspace.list_workspaces()
    alpha_id = stable_workspace_id(first.resolve())
    beta_id = stable_workspace_id(second.resolve())

    assert [item["id"] for item in listed["workspaces"]] == [alpha_id, beta_id]
    assert listed["active_id"] == beta_id
    assert workspace.list_repository_groups()["groups"][0]["workspace_ids"] == [
        alpha_id,
        beta_id,
    ]
    migrated_history = json.loads(history.read_text(encoding="utf-8"))
    assert [item["workspace_id"] for item in migrated_history] == [alpha_id, beta_id]
    migrated_alpha_state = json.loads(
        (states / "run-alpha.json").read_text(encoding="utf-8")
    )
    migrated_beta_state = json.loads(
        (states / "run-beta.json").read_text(encoding="utf-8")
    )
    assert migrated_alpha_state["workspace_id"] == alpha_id
    assert migrated_beta_state["workspace_id"] == beta_id
    conn = sqlite3.connect(memory)
    try:
        memory_workspace_ids = [
            row[0]
            for row in conn.execute(
                "SELECT workspace_id FROM conversations ORDER BY id"
            ).fetchall()
        ]
    finally:
        conn.close()
    assert memory_workspace_ids == [alpha_id, beta_id]
    assert store.with_name("workspaces.json.pre-stable-workspace-ids").is_file()
    assert history.with_name("history.json.pre-stable-workspace-ids").is_file()
    assert not store.with_name("workspaces.json.tmp").exists()


def test_stable_workspace_load_heals_partial_session_binding_migration(
    tmp_path: Path,
    monkeypatch,
) -> None:
    from src import workspace
    from src.workspace import stable_workspace_id

    project = tmp_path / "stable-project"
    project.mkdir()
    stable_id = stable_workspace_id(project.resolve())
    store = tmp_path / "workspaces.json"
    store.write_text(
        json.dumps(
            {
                "workspaces": [
                    {
                        "id": stable_id,
                        "workspace_path": str(project),
                        "name": "stable-project",
                    }
                ],
                "active_id": stable_id,
                "repository_groups": [],
            }
        ),
        encoding="utf-8",
    )
    history = tmp_path / "history.json"
    history.write_text(
        json.dumps(
            [
                {
                    "run_id": "run-partial",
                    "workspace_id": stable_id,
                    "workspace_path": str(project),
                    "title": "partial",
                }
            ]
        ),
        encoding="utf-8",
    )
    states = tmp_path / "states"
    states.mkdir()
    state_path = states / "run-partial.json"
    state_path.write_text(
        json.dumps(
            {
                "run_id": "run-partial",
                "workspace_id": "ws_old_partial",
                "workspace_path": str(project),
                "messages": [{"agent": "User", "text": "keep me"}],
            }
        ),
        encoding="utf-8",
    )
    memory = tmp_path / "memory.sqlite"
    conn = sqlite3.connect(memory)
    try:
        conn.execute(
            "CREATE TABLE conversations (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL)"
        )
        conn.execute(
            "INSERT INTO conversations (id, workspace_id) VALUES (?, ?)",
            ("run-partial", "ws_old_partial"),
        )
        conn.commit()
    finally:
        conn.close()

    monkeypatch.setenv("CLUTCH_WORKSPACES_FILE", str(store))
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    workspace._workspaces = {}
    workspace._repository_groups = {}
    workspace._active_id = None
    workspace._loaded = False
    workspace._persistence_disabled = False

    workspace.list_workspaces()

    state = json.loads(state_path.read_text(encoding="utf-8"))
    assert state["workspace_id"] == stable_id
    conn = sqlite3.connect(memory)
    try:
        memory_workspace_id = conn.execute(
            "SELECT workspace_id FROM conversations WHERE id='run-partial'"
        ).fetchone()[0]
    finally:
        conn.close()
    assert memory_workspace_id == stable_id


def test_activate_workspace_rejects_missing_path(tmp_path: Path) -> None:
    from src.workspace import (
        WorkspaceError,
        activate_workspace,
        add_workspace,
        remove_workspace,
    )

    project = tmp_path / "gone"
    project.mkdir()
    entry = add_workspace(str(project))
    project.rmdir()

    try:
        activate_workspace(entry["id"])
        raise AssertionError("expected WorkspaceError")
    except WorkspaceError as exc:
        assert "no longer exists" in str(exc).lower() or "不存在" in str(exc)

    remove_workspace(entry["id"])
    client = TestClient(app)
    project = tmp_path / "repo"
    project.mkdir()
    client.post("/api/workspaces", json={"path": str(project)})

    response = client.get("/api/workspace/git")
    assert response.status_code == 200
    assert response.json() == {
        "is_git_repo": False,
        "branch": None,
        "branches": [],
        "ahead": 0,
        "behind": 0,
    }


def test_get_git_info_for_local_repo(tmp_path: Path) -> None:
    from src.workspace import get_git_info

    def git(*args: str) -> None:
        subprocess.run(["git", *args], cwd=tmp_path, check=True, capture_output=True)

    git("init", "-b", "first-work")
    (tmp_path / "note.md").write_text("new project")
    git("add", "note.md")
    expected = {
        "is_git_repo": True,
        "branch": "first-work",
        "branches": ["first-work"],
        "ahead": 0,
        "behind": 0,
    }
    assert get_git_info(tmp_path) == expected

    git(
        "-c", "user.name=Yunbao Test",
        "-c", "user.email=yunbao@example.invalid",
        "commit", "--no-gpg-sign", "-m", "Start project",
    )
    assert get_git_info(tmp_path) == expected
    git("checkout", "--detach")
    detached = get_git_info(tmp_path)
    assert detached["branch"] and detached["branch"] != "first-work"
    assert {detached["branch"], "first-work"} <= set(detached["branches"])


def test_workspace_git_changes_and_diff_are_current_repository_truth(
    tmp_path: Path,
) -> None:
    from src.workspace import get_git_diff, list_git_changes

    repo = tmp_path / "repo-diff"
    repo.mkdir()
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "yunbao@example.invalid"],
        cwd=repo,
        check=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Yunbao Test"],
        cwd=repo,
        check=True,
    )
    (repo / "changed.txt").write_text("before\n", encoding="utf-8")
    (repo / "deleted.txt").write_text("remove me\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(
        ["git", "commit", "-m", "fixture"],
        cwd=repo,
        check=True,
        capture_output=True,
    )

    (repo / "changed.txt").write_text("after\n", encoding="utf-8")
    (repo / "deleted.txt").unlink()
    (repo / "untracked.txt").write_text("new\n", encoding="utf-8")

    changes = {item["path"]: item["status"] for item in list_git_changes(repo)}
    assert changes == {
        "changed.txt": "modified",
        "deleted.txt": "deleted",
        "untracked.txt": "untracked",
    }

    changed_diff = get_git_diff("changed.txt", root=repo)
    assert "-before" in changed_diff
    assert "+after" in changed_diff
    untracked_diff = get_git_diff("untracked.txt", root=repo)
    assert "--- /dev/null" in untracked_diff
    assert "+new" in untracked_diff


def test_workspace_git_changes_and_diff_http_contract(tmp_path: Path) -> None:
    from src.workspace import add_workspace, clear_workspace_for_tests

    clear_workspace_for_tests()
    repo = tmp_path / "repo-http-diff"
    repo.mkdir()
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "yunbao@example.invalid"],
        cwd=repo,
        check=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Yunbao Test"],
        cwd=repo,
        check=True,
    )
    (repo / "message.ts").write_text("old\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(
        ["git", "commit", "-m", "fixture"],
        cwd=repo,
        check=True,
        capture_output=True,
    )
    (repo / "message.ts").write_text("new\n", encoding="utf-8")
    add_workspace(str(repo))

    client = TestClient(app)
    changes = client.get("/api/workspace/changes")
    assert changes.status_code == 200
    assert changes.json()["changes"] == [
        {"path": "message.ts", "status": "modified"}
    ]
    assert changes.json()["git_info"]["branch"]

    diff = client.get("/api/workspace/diff", params={"path": "message.ts"})
    assert diff.status_code == 200
    assert diff.json()["path"] == "message.ts"
    assert "-old" in diff.json()["diff"]
    assert "+new" in diff.json()["diff"]


def test_run_git_hides_windows_console(monkeypatch, tmp_path: Path) -> None:
    from src import workspace

    captured: dict[str, object] = {}
    flag = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

    def fake_run(cmd: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
        captured.update(kwargs)
        return subprocess.CompletedProcess(cmd, 0, "true\n", "")

    monkeypatch.setattr(workspace.sys, "platform", "win32")
    monkeypatch.setattr(workspace.subprocess, "CREATE_NO_WINDOW", flag, raising=False)
    monkeypatch.setattr(workspace.subprocess, "run", fake_run)

    result = workspace._run_git(tmp_path, "rev-parse", "--is-inside-work-tree")

    assert result is not None
    assert captured["creationflags"] == flag


def test_workspace_git_without_workspace() -> None:
    client = TestClient(app)
    response = client.get("/api/workspace/git")
    assert response.status_code == 200
    assert response.json() == {
        "is_git_repo": False,
        "branch": None,
        "branches": [],
        "ahead": 0,
        "behind": 0,
    }


def test_reorder_and_group_move_persist_together_or_leave_both_unchanged(tmp_path, monkeypatch):
    from src import workspace

    monkeypatch.setenv('CLUTCH_WORKSPACES_FILE', str(tmp_path / 'workspaces.json'))
    workspace._persistence_disabled = False
    client = TestClient(app)
    ids = []
    for name in ('a', 'b', 'c'):
        root = tmp_path / name
        root.mkdir()
        ids.append(client.post('/api/workspaces', json={'path': str(root)}).json()['id'])
    a, b, c = ids
    group = client.post('/api/repository-groups', json={'name': 'Fixture'}).json()['id']
    client.patch(f'/api/repository-groups/{group}', json={'workspace_ids': [a, b]})
    def reorder(order, target, moved=c):
        return client.post('/api/workspaces/reorder', json={'ordered_ids': order,
            'move': {'workspace_id': moved, 'target_group_id': target}})
    response = reorder([b, c, a], group)
    assert response.status_code == 200
    assert client.get('/api/repository-groups').json()['groups'][0]['workspace_ids'] == [b, c, a]
    response = reorder([a, b, c], '__default__', moved=b)
    assert response.status_code == 200
    assert client.get('/api/repository-groups').json()['groups'][0]['workspace_ids'] == [a, c]
    before = (client.get('/api/workspaces').json(), client.get('/api/repository-groups').json())
    workspace._loaded = False
    workspace._workspaces.clear()
    workspace._repository_groups.clear()
    assert (client.get('/api/workspaces').json(), client.get('/api/repository-groups').json()) == before
    assert reorder([c, a, b], 'unknown').status_code != 200
    assert (client.get('/api/workspaces').json(), client.get('/api/repository-groups').json()) == before
    def fail():
        raise OSError('fixture disk full')
    monkeypatch.setattr(workspace, '_persist', fail)
    assert reorder([c, b, a], group).status_code != 200
    assert (client.get('/api/workspaces').json(), client.get('/api/repository-groups').json()) == before


def test_reorder_workspaces(tmp_path: Path) -> None:
    """项目文件夹排序保留部分列表与未知 ID 的兼容语义。"""
    from src.workspace import clear_workspace_for_tests

    client = TestClient(app)
    clear_workspace_for_tests()
    a = tmp_path / "alpha"
    b = tmp_path / "beta"
    c = tmp_path / "gamma"
    a.mkdir()
    b.mkdir()
    c.mkdir()

    id_a = client.post("/api/workspaces", json={"path": str(a)}).json()["id"]
    id_b = client.post("/api/workspaces", json={"path": str(b)}).json()["id"]
    id_c = client.post("/api/workspaces", json={"path": str(c)}).json()["id"]

    # 初始序应按添加序
    initial = client.get("/api/workspaces").json()["workspaces"]
    assert [w["id"] for w in initial] == [id_a, id_b, id_c]

    # 翻转序
    reorder = client.post(
        "/api/workspaces/reorder", json={"ordered_ids": [id_c, id_a, id_b]}
    )
    assert reorder.status_code == 200
    reordered = reorder.json()["workspaces"]
    assert [w["id"] for w in reordered] == [id_c, id_a, id_b]

    # 持久化：重新拉取应仍是新序
    listed = client.get("/api/workspaces").json()["workspaces"]
    assert [w["id"] for w in listed] == [id_c, id_a, id_b]

    # 部分列表：遗漏的 id 追加末尾不丢
    partial = client.post("/api/workspaces/reorder", json={"ordered_ids": [id_b, id_a]})
    assert partial.status_code == 200
    assert [w["id"] for w in partial.json()["workspaces"]] == [id_b, id_a, id_c]

    # 非法 id 忽略
    bogus = client.post(
        "/api/workspaces/reorder",
        json={"ordered_ids": ["does-not-exist", id_a, id_b, id_c]},
    )
    assert bogus.status_code == 200
    assert [w["id"] for w in bogus.json()["workspaces"]] == [id_a, id_b, id_c]

    clear_workspace_for_tests()
