from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


def _git(repo: Path, *args: str) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    for key in (
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    ):
        env.pop(key, None)
    return subprocess.run(
        ["git", *args],
        cwd=repo,
        check=True,
        capture_output=True,
        text=True,
        env=env,
    )


def _repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "main")
    _git(repo, "config", "user.name", "Yunbao Test")
    _git(repo, "config", "user.email", "yunbao-test@example.invalid")
    (repo / "README.md").write_text("main\n", encoding="utf-8")
    _git(repo, "add", "README.md")
    _git(repo, "commit", "-m", "initial")
    return repo


def test_merge_commits_isolated_dirty_edits_before_cleanup(tmp_path: Path) -> None:
    from src.worktree_isolation import create_worktree, merge_worktree

    repo = _repo(tmp_path)
    info = create_worktree(repo, worktree_id="wt_merge")
    side = Path(info["path"])
    (side / "result.txt").write_text("isolated\n", encoding="utf-8")
    assert not (repo / "result.txt").exists()

    summary = merge_worktree(repo, "wt_merge")

    assert "wt_merge" in summary
    assert (repo / "result.txt").read_text(encoding="utf-8") == "isolated\n"
    assert not side.exists()


def test_create_rejects_dirty_main_workspace(tmp_path: Path) -> None:
    from src.worktree_isolation import create_worktree

    repo = _repo(tmp_path)
    (repo / "README.md").write_text("dirty\n", encoding="utf-8")

    with pytest.raises(RuntimeError, match="uncommitted|未提交"):
        create_worktree(repo, worktree_id="wt_dirty")


def test_failed_merge_restores_main_and_preserves_isolated_work(tmp_path: Path) -> None:
    from src.worktree_isolation import create_worktree, merge_worktree

    repo = _repo(tmp_path)
    info = create_worktree(repo, worktree_id="wt_conflict")
    side = Path(info["path"])
    (side / "README.md").write_text("isolated change\n", encoding="utf-8")
    (repo / "README.md").write_text("main change\n", encoding="utf-8")
    _git(repo, "add", "README.md")
    _git(repo, "commit", "-m", "main change")
    head_before = _git(repo, "rev-parse", "HEAD").stdout.strip()

    with pytest.raises(RuntimeError, match="merge failed.*preserved"):
        merge_worktree(repo, "wt_conflict")

    assert _git(repo, "status", "--porcelain").stdout == ""
    assert _git(repo, "rev-parse", "HEAD").stdout.strip() == head_before
    assert (repo / "README.md").read_text(encoding="utf-8") == "main change\n"
    assert not (repo / ".git" / "MERGE_HEAD").exists()
    assert (side / "README.md").read_text(encoding="utf-8") == "isolated change\n"
    assert _git(side, "status", "--porcelain").stdout == ""

    # The preserved isolated branch can be reconciled and merged on a later try.
    _git(side, "merge", "main", "-s", "ours", "--no-edit")
    assert "merged" in merge_worktree(repo, "wt_conflict")
    assert (repo / "README.md").read_text(encoding="utf-8") == "isolated change\n"


def test_worktree_id_rejects_path_traversal(tmp_path: Path) -> None:
    from src.worktree_isolation import create_worktree

    repo = _repo(tmp_path)
    with pytest.raises(ValueError, match="worktree id"):
        create_worktree(repo, worktree_id="../escape")


def test_merge_never_aborts_a_preexisting_user_merge(tmp_path: Path) -> None:
    from src.worktree_isolation import create_worktree, merge_worktree

    repo = _repo(tmp_path)
    info = create_worktree(repo, worktree_id="wt_prior")
    _git(repo, "checkout", "-b", "topic")
    (repo / "topic.txt").write_text("topic\n")
    _git(repo, "add", "topic.txt")
    _git(repo, "commit", "-m", "topic")
    _git(repo, "checkout", "main")
    _git(repo, "merge", "topic", "--no-commit", "--no-ff", "-s", "ours")
    assert _git(repo, "status", "--porcelain").stdout == ""
    original_merge = (repo / ".git" / "MERGE_HEAD").read_text()
    with pytest.raises(RuntimeError, match="merge|合并"):
        merge_worktree(repo, "wt_prior")
    assert (repo / ".git" / "MERGE_HEAD").read_text() == original_merge
    assert Path(info["path"]).is_dir()


def test_merge_does_not_overwrite_ignored_local_files(tmp_path: Path) -> None:
    from src.worktree_isolation import create_worktree, merge_worktree

    repo = _repo(tmp_path)
    (repo / ".gitignore").write_text("ignored.txt\n")
    _git(repo, "add", ".gitignore")
    _git(repo, "commit", "-m", "ignore local files")
    info = create_worktree(repo, worktree_id="wt_ignored")
    side = Path(info["path"])
    (repo / "ignored.txt").write_text("LOCAL WORK\n")
    (side / ".gitignore").write_text("")
    (side / "ignored.txt").write_text("BRANCH WORK\n")
    with pytest.raises(RuntimeError, match="merge failed"):
        merge_worktree(repo, "wt_ignored")
    assert (repo / "ignored.txt").read_text() == "LOCAL WORK\n"
    assert (side / "ignored.txt").read_text() == "BRANCH WORK\n"
    assert _git(repo, "status", "--porcelain").stdout == ""


def test_discard_route_is_session_scoped_and_requires_confirmation(tmp_path: Path) -> None:
    from src.main import app
    from src.run_state_runtime import commit_run_state, merge_run_patch
    from src.state import initial_state
    from src.workspace import add_workspace

    repo = _repo(tmp_path)
    workspace = add_workspace(str(repo))
    run_id = "run-worktree-route"
    commit_run_state(
        run_id,
        merge_run_patch(
            initial_state(run_id),
            {
                "workspace_id": workspace["id"],
                "workspace_path": workspace["workspace_path"],
            },
        ),
    )
    client = TestClient(app)

    enabled = client.post("/api/worktree/enable", json={"run_id": run_id})
    assert enabled.status_code == 200
    wt_id = enabled.json()["worktree"]["id"]

    denied = client.post(
        f"/api/worktree/{wt_id}/discard",
        json={"run_id": run_id, "confirm": False},
    )
    assert denied.status_code == 400

    wrong_run = client.post(
        f"/api/worktree/{wt_id}/discard",
        json={"run_id": "another-run", "confirm": True},
    )
    assert wrong_run.status_code in {400, 404}
    assert Path(enabled.json()["worktree"]["path"]).is_dir()

    discarded = client.post(
        f"/api/worktree/{wt_id}/discard",
        json={"run_id": run_id, "confirm": True},
    )
    assert discarded.status_code == 200
    assert not Path(enabled.json()["worktree"]["path"]).exists()
