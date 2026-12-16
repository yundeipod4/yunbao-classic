"""Session-scoped git worktree isolation for Agent file mutations."""

from __future__ import annotations

import contextvars
import os
import re
import subprocess
import uuid
from pathlib import Path
from typing import Any

from src.preferences_storage import tr

_WORKTREE_ID = re.compile(r"^wt_[A-Za-z0-9_-]{1,48}$")
_GIT_ENV_KEYS = (
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
)
_worktree_context: contextvars.ContextVar[dict[str, Any] | None] = (
    contextvars.ContextVar("worktree_isolation_context", default=None)
)


def bind_worktree_context(
    context: dict[str, Any] | None,
) -> contextvars.Token[dict[str, Any] | None]:
    return _worktree_context.set(context)


def release_worktree_context(
    token: contextvars.Token[dict[str, Any] | None],
) -> None:
    _worktree_context.reset(token)


def get_worktree_context() -> dict[str, Any] | None:
    return _worktree_context.get()


def _git_env() -> dict[str, str]:
    env = os.environ.copy()
    for key in _GIT_ENV_KEYS:
        env.pop(key, None)
    return env


def _run_git(root: Path, args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=False,
        env=_git_env(),
    )


def _git_error(prefix: str, result: subprocess.CompletedProcess[str]) -> RuntimeError:
    detail = (result.stderr or result.stdout or "").strip()
    return RuntimeError(f"{prefix}: {detail}" if detail else prefix)


def _validate_id(worktree_id: str) -> str:
    normalized = str(worktree_id or "").strip()
    if not _WORKTREE_ID.fullmatch(normalized):
        raise ValueError(f"Invalid worktree id: {worktree_id!r}")
    return normalized


def _repository_root(workspace_root: Path) -> Path:
    root = workspace_root.expanduser().resolve()
    result = _run_git(root, ["rev-parse", "--show-toplevel"])
    if result.returncode != 0:
        raise RuntimeError(
            tr(
                "Workspace is not a git repository; worktree isolation requires git.",
                "工作区不是 Git 仓库，无法启用 Worktree 隔离。",
            )
        )
    repository = Path(result.stdout.strip()).resolve()
    if repository != root:
        raise RuntimeError(
            tr(
                "Worktree isolation requires the workspace to be the git repository root.",
                "Worktree 隔离要求当前项目就是 Git 仓库根目录。",
            )
        )
    return root


def worktrees_parent(workspace_root: Path) -> Path:
    return workspace_root.expanduser().resolve() / ".clutch" / "worktrees"


def _exclude_managed_worktrees(workspace_root: Path) -> None:
    git_dir_result = _run_git(workspace_root, ["rev-parse", "--git-dir"])
    if git_dir_result.returncode != 0:
        raise _git_error("git rev-parse failed", git_dir_result)
    raw_git_dir = Path(git_dir_result.stdout.strip())
    git_dir = (
        raw_git_dir
        if raw_git_dir.is_absolute()
        else (workspace_root / raw_git_dir).resolve()
    )
    exclude = git_dir / "info" / "exclude"
    exclude.parent.mkdir(parents=True, exist_ok=True)
    marker = ".clutch/worktrees/"
    existing = exclude.read_text(encoding="utf-8") if exclude.is_file() else ""
    if marker not in {line.strip() for line in existing.splitlines()}:
        prefix = "" if not existing or existing.endswith("\n") else "\n"
        exclude.write_text(f"{existing}{prefix}{marker}\n", encoding="utf-8")


def _require_clean_main(workspace_root: Path) -> None:
    if _run_git(workspace_root, ["rev-parse", "--verify", "MERGE_HEAD"]).returncode == 0:
        raise RuntimeError("主工作区已有未完成的 merge；请先处理原合并，当前操作未执行。")
    result = _run_git(workspace_root, ["status", "--porcelain"])
    if result.returncode != 0:
        raise _git_error("git status failed", result)
    if result.stdout.strip():
        raise RuntimeError(
            tr(
                "Main workspace has uncommitted changes; commit or stash them before enabling or merging a worktree.",
                "主工作区有未提交改动；启用或合并 Worktree 前请先提交或暂存。",
            )
        )


def create_worktree(
    workspace_root: Path,
    *,
    worktree_id: str | None = None,
) -> dict[str, Any]:
    root = _repository_root(workspace_root)
    _exclude_managed_worktrees(root)
    _require_clean_main(root)
    wt_id = _validate_id(worktree_id or f"wt_{uuid.uuid4().hex[:10]}")
    branch = f"yunbao/{wt_id}"
    parent = worktrees_parent(root)
    wt_path = parent / wt_id
    if wt_path.exists():
        raise RuntimeError(tr("Worktree already exists.", "Worktree 已存在。"))
    parent.mkdir(parents=True, exist_ok=True)
    result = _run_git(
        root,
        ["worktree", "add", "-b", branch, str(wt_path), "HEAD"],
    )
    if result.returncode != 0:
        raise _git_error("git worktree add failed", result)
    return {
        "id": wt_id,
        "path": str(wt_path.resolve()),
        "branch": branch,
        "enabled": True,
        "workspace_root": str(root),
    }


def resolve_worktree_workspace(
    workspace_root: Path,
    info: dict[str, Any],
) -> Path:
    root = _repository_root(workspace_root)
    wt_id = _validate_id(str(info.get("id") or ""))
    expected = (worktrees_parent(root) / wt_id).resolve()
    supplied = Path(str(info.get("path") or "")).expanduser().resolve()
    if supplied != expected or not expected.is_dir():
        raise RuntimeError(
            tr(
                "The isolated worktree is missing or does not belong to this session.",
                "隔离 Worktree 已丢失或不属于当前会话。",
            )
        )
    return expected


def worktree_has_dirty_changes(worktree_path: Path) -> bool:
    if not worktree_path.is_dir():
        return False
    result = _run_git(worktree_path, ["status", "--porcelain"])
    if result.returncode != 0:
        raise _git_error("git status failed", result)
    return bool(result.stdout.strip())


def describe_worktree(info: dict[str, Any], workspace_root: Path) -> dict[str, Any]:
    path = resolve_worktree_workspace(workspace_root, info)
    return {
        **info,
        "path": str(path),
        "workspace_root": str(workspace_root.expanduser().resolve()),
        "dirty": worktree_has_dirty_changes(path),
    }


def _commit_worktree_changes(worktree_path: Path, wt_id: str) -> bool:
    if not worktree_has_dirty_changes(worktree_path):
        return False
    add_result = _run_git(worktree_path, ["add", "-A"])
    if add_result.returncode != 0:
        raise _git_error("git add failed", add_result)
    commit_result = _run_git(
        worktree_path,
        [
            "-c",
            "user.name=Yunbao Agent",
            "-c",
            "user.email=yunbao-agent@local.invalid",
            "commit",
            "-m",
            f"Yunbao isolated changes ({wt_id})",
        ],
    )
    if commit_result.returncode != 0:
        raise _git_error("git commit failed", commit_result)
    return True


def _cleanup_worktree(workspace_root: Path, wt_id: str) -> None:
    wt_path = worktrees_parent(workspace_root) / wt_id
    if wt_path.exists():
        result = _run_git(
            workspace_root,
            ["worktree", "remove", "--force", str(wt_path)],
        )
        if result.returncode != 0:
            raise _git_error("git worktree remove failed", result)
    branch = f"yunbao/{wt_id}"
    branch_result = _run_git(workspace_root, ["branch", "-D", branch])
    if branch_result.returncode != 0 and "not found" not in (
        branch_result.stderr or ""
    ).lower():
        raise _git_error("git branch cleanup failed", branch_result)


def discard_worktree(workspace_root: Path, worktree_id: str) -> None:
    root = _repository_root(workspace_root)
    wt_id = _validate_id(worktree_id)
    _cleanup_worktree(root, wt_id)


def merge_worktree(workspace_root: Path, worktree_id: str) -> str:
    root = _repository_root(workspace_root)
    wt_id = _validate_id(worktree_id)
    _require_clean_main(root)
    info = {
        "id": wt_id,
        "path": str(worktrees_parent(root) / wt_id),
    }
    worktree_path = resolve_worktree_workspace(root, info)
    committed = _commit_worktree_changes(worktree_path, wt_id)
    branch = f"yunbao/{wt_id}"
    result = _run_git(root, ["merge", branch, "--no-edit", "--no-overwrite-ignore"])
    if result.returncode != 0:
        # A failed merge can leave the otherwise clean main workspace conflicted.
        # Only abort a merge that Git actually started; retain the isolated branch.
        merging = _run_git(root, ["rev-parse", "--verify", "MERGE_HEAD"])
        if merging.returncode == 0:
            aborted = _run_git(root, ["merge", "--abort"])
            if aborted.returncode != 0:
                raise _git_error(
                    f"{_git_error('git merge failed', result)}; "
                    "merge --abort failed; isolated worktree was preserved",
                    aborted,
                )
        raise _git_error("git merge failed; isolated worktree was preserved", result)
    _cleanup_worktree(root, wt_id)
    action = "committed and merged" if committed else "merged"
    return f"{wt_id} {action} into the main workspace"
