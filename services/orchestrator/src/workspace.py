"""Authorized workspace paths, multi-repo list, and path whitelist (M2-09 / M4-05)."""

from __future__ import annotations

import contextvars
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from src.preferences_storage import tr
from src.workspace_changes import is_transient_document_lock
from src.yunbao_errors import WorkspaceError

_SKIP_DIRS = {".git", "node_modules", ".venv", "__pycache__", "dist", "target"}
# Legacy releases stored Yunbao notes under each authorized project. Those
# folders are retained as recovery copies after the one-time import, but the
# project file browser must not present them as current workspace files.
_PRODUCT_MANAGED_ROOT_DIRS = {"notes"}
WORKSPACES_ENV = "CLUTCH_WORKSPACES_FILE"

_workspaces: dict[str, dict[str, str]] = {}
_repository_groups: dict[str, dict[str, Any]] = {}
_active_id: str | None = None
_loaded = False
_persistence_disabled = False
_note_structure_lock = threading.RLock()
_UNTITLED_NOTE_STEM_RE = re.compile(r"^未命名笔记(?: \d+)?$")

logger = logging.getLogger(__name__)


class WorkspaceRegistryError(RuntimeError):
    """Saved projects could not be loaded; callers must preserve the registry."""


class NoteRevisionConflict(WorkspaceError):
    """The requested replacement is based on an older document."""


def _check_note_base(target: Path, base_sha256: str) -> None:
    expected = base_sha256.strip().lower()
    if expected == "new":
        if target.exists():
            raise NoteRevisionConflict("目标笔记已经存在；未执行覆盖，请重新读取或另存副本")
        return
    if not re.fullmatch(r"[a-f0-9]{64}", expected):
        raise WorkspaceError("缺少有效的笔记版本基线；请重新读取笔记")
    if not target.is_file():
        raise NoteRevisionConflict("目标笔记已不存在；未执行覆盖，请另存副本")
    if hashlib.sha256(target.read_bytes()).hexdigest() != expected:
        raise NoteRevisionConflict("笔记已被修改；已阻止旧内容覆盖，当前编辑仍保留，请另存副本或重新读取")


def _store_path() -> Path:
    override = os.environ.get(WORKSPACES_ENV)
    if override:
        return Path(override)
    from src.storage_helper import get_storage_dir

    return get_storage_dir() / "workspaces.json"


def stable_workspace_id(resolved: Path) -> str:
    """Return the deterministic id for an authorized resolved path."""
    digest = hashlib.sha256(str(resolved).encode("utf-8")).hexdigest()[:12]
    return f"ws_{digest}"


def _temp_roots() -> list[Path]:
    roots: list[Path] = []
    for raw in (
        os.environ.get("TMPDIR"),
        os.environ.get("TMP"),
        os.environ.get("TEMP"),
        tempfile.gettempdir(),
        "/tmp",
        "/private/var/folders",
        "/var/folders",
    ):
        if not raw:
            continue
        try:
            resolved = Path(raw).expanduser().resolve()
        except OSError:
            continue
        if resolved not in roots:
            roots.append(resolved)
    return roots


def _is_ephemeral_path(resolved: Path) -> bool:
    text = str(resolved)
    if "clutch-e2e" in text or "yunbao-e2e" in text:
        return True
    if not resolved.name.startswith("tmp"):
        return False
    for root in _temp_roots():
        try:
            resolved.relative_to(root)
            return True
        except ValueError:
            continue
    return False


def _using_isolated_store() -> bool:
    return bool(
        os.environ.get("YUNBAO_STORAGE_DIR")
        or os.environ.get("CLUTCH_STORAGE_DIR")
        or os.environ.get(WORKSPACES_ENV)
        or os.environ.get("CLUTCH_E2E_SANDBOX")
    )


def _guard_ephemeral_authorize(resolved: Path) -> None:
    """Prevent test sandboxes from entering the default user workspace registry."""
    if _using_isolated_store() or os.environ.get("YUNBAO_ALLOW_TEMP_WORKSPACE") == "1":
        return
    if not _is_ephemeral_path(resolved):
        return
    raise WorkspaceError(
        tr(
            "Refusing to authorize a temporary folder in the default Yunbao store. "
            "Use an isolated test store or choose a persistent project folder.",
            "拒绝把临时目录写入云宝默认存储。请使用隔离测试存储或选择持久项目目录。",
        )
    )


def _backup_before_stable_id_migration(path: Path) -> None:
    """Keep one recovery copy without accumulating timestamped migration debris."""
    backup = path.with_name(path.name + ".pre-stable-workspace-ids")
    if backup.exists() or not path.is_file():
        return
    try:
        shutil.copy2(path, backup)
    except OSError:
        logger.warning(
            "unable to back up workspaces before stable-id migration", exc_info=True
        )


def _remap_history_workspace_ids(id_map: dict[str, str]) -> None:
    if not id_map:
        return
    try:
        from src import memory_db, run_history, run_state_store

        run_history.remap_workspace_ids(id_map)
        run_state_store.remap_workspace_ids(id_map)
        memory_db.remap_workspace_ids(id_map)
    except Exception:
        logger.exception("unable to remap persisted workspace ids")
        raise


def _migrate_to_stable_ids() -> bool:
    """Migrate legacy random workspace ids and every reference to deterministic ids."""
    global _workspaces, _active_id
    id_map: dict[str, str] = {}
    rewritten: dict[str, dict[str, str]] = {}
    changed = False

    for old_id, entry in list(_workspaces.items()):
        raw_path = str(entry.get("workspace_path") or "").strip()
        if not raw_path:
            rewritten[old_id] = entry
            continue
        try:
            resolved = Path(raw_path).expanduser().resolve()
        except OSError:
            rewritten[old_id] = entry
            continue

        new_id = stable_workspace_id(resolved)
        new_entry = {
            "id": new_id,
            "workspace_path": str(resolved),
            "name": str(entry.get("name") or resolved.name),
        }
        if old_id != new_id:
            id_map[old_id] = new_id
            changed = True
        if entry != new_entry:
            changed = True

        collision = rewritten.get(new_id)
        if (
            collision is not None
            and collision["workspace_path"] != new_entry["workspace_path"]
        ):
            raise WorkspaceError(
                tr(
                    f"Workspace id collision between {collision['workspace_path']} and {resolved}",
                    f"项目 ID 冲突：{collision['workspace_path']} 与 {resolved}",
                )
            )
        rewritten[new_id] = new_entry

    if not changed:
        return False

    next_groups: dict[str, dict[str, Any]] = {}
    for group_id, group in _repository_groups.items():
        next_group = dict(group)
        workspace_ids = group.get("workspace_ids")
        if isinstance(workspace_ids, list):
            seen: set[str] = set()
            mapped_ids: list[str] = []
            for item in workspace_ids:
                mapped = id_map.get(str(item), str(item))
                if mapped not in rewritten or mapped in seen:
                    continue
                seen.add(mapped)
                mapped_ids.append(mapped)
            next_group["workspace_ids"] = mapped_ids
        next_groups[group_id] = next_group

    previous_workspaces = _workspaces
    previous_groups = dict(_repository_groups)
    previous_active = _active_id
    _workspaces = rewritten
    _repository_groups.clear()
    _repository_groups.update(next_groups)
    if _active_id in id_map:
        _active_id = id_map[_active_id]
    elif _active_id not in _workspaces:
        _active_id = next(iter(_workspaces), None)

    try:
        _remap_history_workspace_ids(id_map)
    except Exception:
        _workspaces = previous_workspaces
        _repository_groups.clear()
        _repository_groups.update(previous_groups)
        _active_id = previous_active
        raise
    return True


def _ensure_loaded() -> None:
    global _loaded, _workspaces, _repository_groups, _active_id
    if _loaded or _persistence_disabled:
        return
    path = _store_path()
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        _loaded = True
        return
    except (OSError, UnicodeError) as exc:
        raise WorkspaceRegistryError(f"项目配置读取失败：{exc}") from exc

    def indexed(rows: object, field: str) -> dict[str, dict[str, Any]]:
        if not isinstance(rows, list):
            raise ValueError(f"{field} must be a list")
        result = {}
        for row in rows:
            if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not row["id"]:
                raise ValueError(f"{field} contains a record without an ID")
            if row["id"] in result:
                raise ValueError(f"{field} contains a duplicate ID")
            if field == "workspaces" and (not isinstance(row.get("workspace_path"), str) or not row["workspace_path"].strip()):
                raise ValueError("workspace_path is missing")
            if field == "repository_groups" and "workspace_ids" in row:
                members = row["workspace_ids"]
                if not isinstance(members, list) or not all(isinstance(item, str) for item in members):
                    raise ValueError("workspace_ids must be a list of project IDs")
            result[row["id"]] = row
        return result

    try:
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError("expected a project registry object")
        active = data.get("active_id")
        if active is not None and not isinstance(active, str):
            raise ValueError("active_id must be a project ID")
        projects = indexed(data.get("workspaces"), "workspaces")
        groups = indexed(data.get("repository_groups", []), "repository_groups")
    except ValueError as exc:
        recovery = path.with_name(path.name + ".corrupt")
        try:
            if not recovery.exists():
                shutil.copy2(path, recovery)
        except OSError:
            logger.warning("unable to preserve corrupt workspaces.json", exc_info=True)
        raise WorkspaceRegistryError(f"项目配置无法解析，请检查 workspaces.json：{exc}") from exc
    _workspaces, _repository_groups = projects, groups
    _active_id = active if active in _workspaces else None
    _loaded = True
    try:
        if _migrate_to_stable_ids():
            _backup_before_stable_id_migration(path)
            _persist()
        from src import run_history

        run_history.reconcile_persisted_workspace_bindings()
    except Exception:
        _loaded = False
        logger.exception("unable to initialize persisted workspace bindings")
        raise


def _persist() -> None:
    if _persistence_disabled:
        return
    path = _store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "workspaces": list(_workspaces.values()),
        "active_id": _active_id,
        "repository_groups": list(_repository_groups.values()),
    }
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, path)


def _normalize_path(path: str) -> Path:
    resolved = Path(path).expanduser().resolve()
    if not resolved.is_dir():
        raise WorkspaceError(
            tr(
                f"Workspace path does not exist or is not a directory: {path}",
                f"工作区路径不存在或不是目录：{path}",
            )
        )
    return resolved


def is_workspace_path_available(path: str) -> bool:
    """True when path exists and is a directory (does not mutate registry)."""
    if not str(path or "").strip():
        return False
    try:
        resolved = Path(path).expanduser().resolve()
    except OSError:
        return False
    return resolved.is_dir()


def workspace_path_missing_message(path: str) -> str:
    return tr(
        f"Workspace folder no longer exists: {path}. Re-add the project folder in the sidebar.",
        f"项目文件夹已不存在：{path}。请在侧栏重新添加项目文件夹。",
    )


def _entry_for_path(resolved: Path) -> dict[str, str]:
    return {
        "id": stable_workspace_id(resolved),
        "workspace_path": str(resolved),
        "name": resolved.name,
    }


def list_workspaces() -> dict[str, Any]:
    _ensure_loaded()
    return {
        "workspaces": list(_workspaces.values()),
        "active_id": _active_id,
        "groups": list(_repository_groups.values()),
    }


def add_workspace(path: str) -> dict[str, str]:
    _ensure_loaded()
    resolved = _normalize_path(path)
    _guard_ephemeral_authorize(resolved)
    resolved_str = str(resolved)
    for entry in _workspaces.values():
        if entry["workspace_path"] == resolved_str:
            global _active_id
            _active_id = entry["id"]
            _persist()
            return entry
    entry = _entry_for_path(resolved)
    _workspaces[entry["id"]] = entry
    _active_id = entry["id"]
    _persist()
    return entry


def activate_workspace(workspace_id: str) -> dict[str, str]:
    _ensure_loaded()
    entry = _workspaces.get(workspace_id)
    if entry is None:
        raise WorkspaceError(
            tr(
                f"Workspace does not exist: {workspace_id}",
                f"工作区不存在：{workspace_id}",
            )
        )
    if not is_workspace_path_available(entry["workspace_path"]):
        raise WorkspaceError(workspace_path_missing_message(entry["workspace_path"]))
    global _active_id
    _active_id = workspace_id
    _persist()
    return entry


def remove_workspace(workspace_id: str) -> None:
    _ensure_loaded()
    if workspace_id not in _workspaces:
        raise WorkspaceError(
            tr(
                f"Workspace does not exist: {workspace_id}",
                f"工作区不存在：{workspace_id}",
            )
        )
    global _active_id
    del _workspaces[workspace_id]
    for group in _repository_groups.values():
        workspace_ids = group.get("workspace_ids")
        if isinstance(workspace_ids, list) and workspace_id in workspace_ids:
            group["workspace_ids"] = [
                item for item in workspace_ids if item != workspace_id
            ]
    if _active_id == workspace_id:
        _active_id = next(iter(_workspaces), None)
    _persist()


def reorder_workspaces(
    ordered_ids: list[str], *, workspace_id: str | None = None, target_group_id: str | None = None,
) -> dict[str, Any]:
    """Persist display order and optional group membership in one store write."""
    _ensure_loaded()
    if workspace_id is not None:
        if workspace_id not in _workspaces:
            raise WorkspaceError(f"Workspace does not exist: {workspace_id}")
        if target_group_id != '__default__' and target_group_id not in _repository_groups:
            raise WorkspaceError(f"Group does not exist: {target_group_id}")
    seen: set[str] = set()
    rebuilt: dict[str, dict[str, Any]] = {}
    for wid in ordered_ids:
        wid = str(wid or "").strip()
        if not wid or wid in seen or wid not in _workspaces:
            continue
        seen.add(wid)
        rebuilt[wid] = _workspaces[wid]
    # 遗漏的 id（前端给的列表不全）追加末尾，不丢工作区
    for wid, entry in _workspaces.items():
        if wid not in seen:
            rebuilt[wid] = entry
    if not rebuilt:
        raise WorkspaceError(tr("No valid workspace ids", "无可重排的工作区"))
    groups = {}
    for group_id, group in _repository_groups.items():
        members = set(group.get('workspace_ids', []))
        if workspace_id is not None:
            members.discard(workspace_id)
            if group_id == target_group_id:
                members.add(workspace_id)
        groups[group_id] = {**group, 'workspace_ids': [wid for wid in rebuilt if wid in members]}
    previous_workspaces, previous_groups = dict(_workspaces), dict(_repository_groups)
    _workspaces.clear()
    _workspaces.update(rebuilt)
    _repository_groups.clear()
    _repository_groups.update(groups)
    try:
        _persist()
    except OSError as exc:
        _workspaces.clear()
        _workspaces.update(previous_workspaces)
        _repository_groups.clear()
        _repository_groups.update(previous_groups)
        raise WorkspaceError(f"Unable to save workspace order: {exc}") from exc
    return list_workspaces()


def list_repository_groups() -> dict[str, Any]:
    _ensure_loaded()
    return {"groups": list(_repository_groups.values())}


def create_repository_group(name: str) -> dict[str, Any]:
    _ensure_loaded()
    normalized = name.strip()
    if not normalized:
        raise ValueError(tr("Group name cannot be empty", "分组名称不能为空"))
    entry: dict[str, Any] = {
        "id": f"grp_{uuid.uuid4().hex[:12]}",
        "name": normalized,
        "collapsed": False,
        "workspace_ids": [],
    }
    _repository_groups[entry["id"]] = entry
    _persist()
    return entry


def update_repository_group(
    group_id: str,
    *,
    name: str | None = None,
    collapsed: bool | None = None,
    workspace_ids: list[str] | None = None,
) -> dict[str, Any]:
    _ensure_loaded()
    entry = _repository_groups.get(group_id)
    if entry is None:
        raise WorkspaceError(
            tr(f"Group does not exist: {group_id}", f"分组不存在：{group_id}")
        )
    if name is not None:
        normalized = name.strip()
        if not normalized:
            raise ValueError(tr("Group name cannot be empty", "分组名称不能为空"))
        entry["name"] = normalized
    if collapsed is not None:
        entry["collapsed"] = collapsed
    if workspace_ids is not None:
        valid_ids = [item for item in workspace_ids if item in _workspaces]
        entry["workspace_ids"] = valid_ids
    _persist()
    return entry


def delete_repository_group(group_id: str) -> None:
    _ensure_loaded()
    if group_id not in _repository_groups:
        raise WorkspaceError(
            tr(f"Group does not exist: {group_id}", f"分组不存在：{group_id}")
        )
    del _repository_groups[group_id]
    _persist()


def set_workspace(path: str) -> dict[str, str]:
    return add_workspace(path)


def get_workspace() -> dict[str, str] | None:
    _ensure_loaded()
    if _active_id is None:
        return None
    entry = _workspaces.get(_active_id)
    if entry is None:
        return None
    if not is_workspace_path_available(entry["workspace_path"]):
        return None
    return entry


def get_workspace_for_run(run_id: str) -> dict[str, str] | None:
    """Resolve a run's persisted workspace without changing the active project."""
    scoped_run_id = str(run_id or "").strip()
    if scoped_run_id:
        from src.run_history import list_runs

        record = next((row for row in list_runs()
                       if str(row.get("run_id") or "").strip() == scoped_run_id), None)
        workspace_id = str((record or {}).get("workspace_id") or "").strip()
        if workspace_id:
            _ensure_loaded()
            entry = _workspaces.get(workspace_id)
            if not entry:
                raise WorkspaceError("会话绑定的工作区已不可用，请重新授权原项目；未切换到其他项目。")
            if not is_workspace_path_available(entry["workspace_path"]):
                raise WorkspaceError(workspace_path_missing_message(entry["workspace_path"]))
            return entry
    return get_workspace()


def active_workspace_issue() -> str | None:
    """Human-readable reason when interactive PTY / cwd cannot use the active workspace."""
    _ensure_loaded()
    if _active_id is None:
        return tr(
            "No workspace authorized for interactive PTY. Select a project folder in the sidebar.",
            "未授权工作区，无法启动交互终端。请在侧栏选择项目文件夹。",
        )
    entry = _workspaces.get(_active_id)
    if entry is None:
        return tr(
            "No workspace authorized for interactive PTY. Select a project folder in the sidebar.",
            "未授权工作区，无法启动交互终端。请在侧栏选择项目文件夹。",
        )
    if not is_workspace_path_available(entry["workspace_path"]):
        return workspace_path_missing_message(entry["workspace_path"])
    return None


_effective_root: contextvars.ContextVar[Path | None] = contextvars.ContextVar(
    "workspace_effective_root", default=None
)


def bind_effective_workspace_root(
    root: Path | None,
) -> contextvars.Token[Path | None]:
    return _effective_root.set(root.resolve() if root is not None else None)


def release_effective_workspace_root(token: contextvars.Token[Path | None]) -> None:
    _effective_root.reset(token)


def require_workspace() -> Path:
    effective = _effective_root.get()
    if effective is not None:
        return effective.resolve()
    info = get_workspace()
    if info is None:
        raise WorkspaceError(
            tr(
                "Workspace not authorized. Please select a project root in the app first.",
                "未授权工作区，请先在应用中选择一个项目根目录。",
            )
        )
    return Path(info["workspace_path"])


def resolve_run_execution_workspace(
    run_id: str,
    state: dict[str, Any],
) -> str:
    """Resolve the authorized session workspace, including optional isolation."""
    workspace = get_workspace_for_run(run_id)
    if not workspace:
        raise RuntimeError(
            active_workspace_issue()
            or "No authorized workspace is bound to this session"
        )

    workspace_id = str(workspace.get("id") or "").strip()
    state_workspace_id = str(state.get("workspace_id") or "").strip()
    if state_workspace_id and workspace_id and state_workspace_id != workspace_id:
        raise RuntimeError(
            "Session workspace binding does not match the authorized workspace"
        )

    base_path = str(workspace.get("workspace_path") or "").strip()
    if not base_path:
        raise RuntimeError("The session workspace has no filesystem path")

    worktree = state.get("worktree_isolation")
    if isinstance(worktree, dict) and worktree.get("enabled"):
        from src.worktree_isolation import resolve_worktree_workspace

        return str(resolve_worktree_workspace(Path(base_path), worktree))
    return str(Path(base_path).expanduser().resolve())


def resolve_run_workspace_path(run_id: str) -> Path:
    """Return the authorized execution root owned by one persisted run."""
    scoped_run_id = str(run_id or "").strip()
    if not scoped_run_id:
        return require_workspace().expanduser().resolve()

    from src.run_history import get_run_record, get_run_runtime
    from src.run_state_store import load_run_state

    record = get_run_record(scoped_run_id)
    if record is not None and "runtime_ref" in record:
        # Native tasks own a Mission, not a Clutch state file. Resolve through
        # the existing task index and current authorization, never active cwd.
        try:
            runtime = get_run_runtime(scoped_run_id)
        except (LookupError, ValueError) as exc:
            raise WorkspaceError(str(exc)) from exc
        _ensure_loaded()
        workspace = _workspaces.get(record.get("workspace_id", ""))
        if workspace is None:
            raise WorkspaceError("原任务工作区已不在授权范围；未改用其他目录。")
        bound_path = runtime["runtime_ref"]["workspacePath"]
        root = Path(bound_path).resolve()
        if workspace["workspace_path"] != bound_path or str(root) != bound_path:
            raise WorkspaceError("原任务工作区来源变化；请重新核对。")
        if not is_workspace_path_available(bound_path):
            raise WorkspaceError(workspace_path_missing_message(bound_path))
        return root

    state = load_run_state(scoped_run_id)
    if state is None:
        raise WorkspaceError(
            tr(
                f"Run does not exist: {scoped_run_id}",
                f"任务不存在：{scoped_run_id}",
            )
        )
    try:
        return Path(
            resolve_run_execution_workspace(scoped_run_id, dict(state))
        ).expanduser().resolve()
    except RuntimeError as exc:
        raise WorkspaceError(str(exc)) from exc


def resolve_allowed_path(
    relative_path: str,
    *,
    workspace_path: str | None = None,
) -> Path:
    root = (
        Path(workspace_path).expanduser().resolve()
        if str(workspace_path or "").strip()
        else require_workspace()
    )
    if not root.is_dir():
        raise WorkspaceError(workspace_path_missing_message(str(root)))
    target = (root / relative_path).resolve()
    if target != root and root not in target.parents:
        raise WorkspaceError(
            tr(
                f"Access to path outside workspace is forbidden: {relative_path}",
                f"禁止访问工作区外的路径：{relative_path}",
            )
        )
    from src.preferences_storage import load_strict_sandbox

    if load_strict_sandbox():
        _assert_strict_sandbox_path(root, relative_path, target)
    return target


def _assert_strict_sandbox_path(root: Path, relative_path: str, target: Path) -> None:
    """Apply the upstream D21 relative-path contract after workspace bounds."""
    relative = str(relative_path).replace("\\", "/").strip()
    if relative.startswith(("/", "~")):
        raise WorkspaceError(
            tr(
                "Strict sandbox: use workspace-relative paths only "
                f"(got: {relative_path})",
                f"严格沙箱：仅允许工作区相对路径（收到：{relative_path}）",
            )
        )
    try:
        target.relative_to(root.resolve())
    except ValueError as exc:
        raise WorkspaceError(
            tr(
                f"Strict sandbox: path resolves outside workspace: {relative_path}",
                f"严格沙箱：路径解析到工作区外：{relative_path}",
            )
        ) from exc


def assert_strict_sandbox_command(command: str, root: Path) -> None:
    """Reject obvious workspace escapes when strict sandbox is enabled."""
    from src.preferences_storage import load_strict_sandbox

    if not load_strict_sandbox():
        return
    trimmed = command.strip()
    if not trimmed:
        return
    if re.search(r"(?:^|[\s;&|])(?:\.\./)+", trimmed):
        raise WorkspaceError(
            tr(
                "Strict sandbox: shell command cannot use ../ to escape the workspace",
                "严格沙箱：shell 命令不能使用 ../ 逃出工作区",
            )
        )
    root_resolved = root.resolve()
    for match in re.finditer(r"(?:^|[\s'\"])(/[^\s'\";|&]+)", trimmed):
        try:
            candidate = Path(match.group(1)).expanduser().resolve()
        except OSError:
            continue
        if candidate != root_resolved and root_resolved not in candidate.parents:
            raise WorkspaceError(
                tr(
                    "Strict sandbox: command references path outside workspace: "
                    f"{match.group(1)}",
                    f"严格沙箱：命令引用了工作区外路径：{match.group(1)}",
                )
            )


def to_workspace_relative(
    path: str,
    *,
    workspace_path: str | None = None,
) -> str | None:
    """Map an absolute or relative path to a workspace-relative path when possible."""
    root = (
        Path(workspace_path).expanduser().resolve()
        if str(workspace_path or "").strip()
        else require_workspace()
    )
    raw = Path(path).expanduser()
    target = (root / raw).resolve() if not raw.is_absolute() else raw.resolve()
    if target != root and root not in target.parents:
        return None
    rel = target.relative_to(root)
    return "." if str(rel) == "." else str(rel)


_SNAPSHOT_SKIP_DIRS = _SKIP_DIRS | {
    ".clutch",
    ".mimocode",
    ".workbuddy",
    ".rivet",
    ".idea",
    ".vscode",
}
_SNAPSHOT_MAX_FILES = 8000


@dataclass
class WorkspaceSnapshot:
    files: dict[str, tuple[int, int]]
    directory_entries: dict[str, set[str]]
    directories: set[str]

    def knows_missing(self, relative: str) -> bool:
        """Absence is evidence only inside a directory actually enumerated."""
        if relative in self.directories:
            return True  # A directory is not a file at the same path.
        parent = Path(".")
        for name in Path(relative).parts:
            if str(parent) in self.files:
                return True  # A known file cannot contain a child path.
            entries = self.directory_entries.get(str(parent))
            if entries is None:
                return False
            if name not in entries:
                return True
            parent /= name
        return False


def snapshot_workspace_mtimes(
    root: Path | None = None,
    *,
    workspace_path: str | None = None,
) -> WorkspaceSnapshot:
    """Capture path, mtime and size for shell-side mutation detection."""
    base = (
        Path(workspace_path).expanduser().resolve()
        if str(workspace_path or "").strip()
        else (root or require_workspace()).resolve()
    )
    if not base.is_dir():
        raise WorkspaceError(workspace_path_missing_message(str(base)))
    snapshot: dict[str, tuple[int, int]] = {}
    directory_entries: dict[str, set[str]] = {}
    known_directories: set[str] = set()
    directories = [base]
    while directories and len(snapshot) < _SNAPSHOT_MAX_FILES:
        directory = directories.pop()
        try:
            entries = list(directory.iterdir())
        except OSError:
            continue
        directory_entries[str(directory.relative_to(base))] = {
            entry.name for entry in entries
        }
        for entry in entries:
            if entry.name in _SNAPSHOT_SKIP_DIRS:
                continue
            if is_transient_document_lock(entry.name):
                continue
            try:
                if entry.is_dir():
                    known_directories.add(str(entry.relative_to(base)))
                    if not entry.is_symlink():
                        directories.append(entry)
                    continue
                if not entry.is_file():
                    continue
                stat = entry.stat()
                snapshot[str(entry.relative_to(base))] = (
                    stat.st_mtime_ns,
                    stat.st_size,
                )
            except OSError:
                continue
    return WorkspaceSnapshot(snapshot, directory_entries, known_directories)


def diff_workspace_snapshots(
    before: WorkspaceSnapshot,
    after: WorkspaceSnapshot,
) -> list[str]:
    """Return added, removed and modified workspace-relative paths."""
    changed = [
        name for name, metadata in after.files.items()
        if (name in before.files and before.files[name] != metadata)
        or (name not in before.files and before.knows_missing(name))
    ]
    changed.extend(
        name for name in before.files
        if name not in after.files and after.knows_missing(name)
    )
    return sorted(set(changed))


def search_workspace_files(
    query: str, *, root: Path, max_results: int = 50,
    cancelled: threading.Event | None = None,
) -> dict[str, Any]:
    """Search the authorized root, including artifacts, without following links."""
    needle = query.strip().casefold()
    files: list[dict[str, str]] = []

    def check_cancelled() -> None:
        if cancelled is not None and cancelled.is_set():
            raise InterruptedError("文件搜索已取消")

    def on_error(error: OSError) -> None:
        raise WorkspaceError(f"文件目录读取失败：{error}") from error

    check_cancelled()
    for directory, dirs, names in os.walk(root, followlinks=False, onerror=on_error):
        check_cancelled()
        dirs[:] = sorted(name for name in dirs if name not in _SKIP_DIRS
                         and (not name.startswith(".") or name == ".clutch")
                         and not (Path(directory) / name).is_symlink())
        for name in sorted(names):
            check_cancelled()
            path = Path(directory) / name
            relative = path.relative_to(root).as_posix()
            if name.startswith(".") or (needle and needle not in relative.casefold()) or path.is_symlink():
                continue
            if len(files) == max_results:
                return {"files": files, "truncated": True}
            files.append({"name": name, "path": relative, "type": "file"})
    return {"files": files, "truncated": False}


def list_tree(path: str = ".", *, root: Path | None = None) -> list[dict[str, Any]]:
    """List one directory, as Kimi 2.2 fs:list does for tree expansion.

    Missing children mean not loaded, never a fabricated empty subtree.
    Retain the product's existing hidden-folder and workspace boundaries.
    """
    root = root or require_workspace()
    directory = resolve_allowed_path(path, workspace_path=str(root))
    relative = directory.relative_to(root)
    if (
        any(part in _SKIP_DIRS or part.startswith(".") for part in relative.parts)
        or (relative.parts and relative.parts[0] in _PRODUCT_MANAGED_ROOT_DIRS)
        or any((root / Path(*Path(path).parts[:index + 1])).is_symlink()
               for index in range(len(Path(path).parts)))
    ):
        raise WorkspaceError(tr("Directory is not browsable", "该目录不在文件浏览范围内"))
    try:
        entries = sorted(
            directory.iterdir(), key=lambda p: (not p.is_dir(), p.name.casefold())
        )
        return [
            {"name": entry.name, "path": entry.relative_to(root).as_posix(),
             "type": "folder" if entry.is_dir() else "file"}
            for entry in entries
            if not entry.is_symlink()
            and entry.name not in _SKIP_DIRS
            and not entry.name.startswith(".")
            and not (directory == root and entry.is_dir()
                     and entry.name in _PRODUCT_MANAGED_ROOT_DIRS)
        ]
    except OSError as exc:
        raise WorkspaceError(
            tr(f"Directory read failed: {exc}", f"文件目录读取失败：{exc}")
        ) from exc


def _run_git(root: Path, *args: str) -> subprocess.CompletedProcess[str] | None:
    kwargs: dict[str, Any] = {}
    if sys.platform == "win32":
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        if creationflags:
            kwargs["creationflags"] = creationflags
    try:
        return subprocess.run(
            ["git", "-C", str(root), *args],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
            **kwargs,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None


def get_git_info(root: Path | None = None) -> dict[str, Any]:
    """Return current branch and local branch names for a workspace root."""
    if root is None:
        try:
            root = require_workspace()
        except WorkspaceError:
            return {
                "is_git_repo": False,
                "branch": None,
                "branches": [],
                "ahead": 0,
                "behind": 0,
            }

    inside = _run_git(root, "rev-parse", "--is-inside-work-tree")
    if inside is None or inside.returncode != 0 or inside.stdout.strip() != "true":
        return {
            "is_git_repo": False,
            "branch": None,
            "branches": [],
            "ahead": 0,
            "behind": 0,
        }

    branch: str | None = None
    # HEAD names a branch even before the first commit can be resolved.
    branch_result = _run_git(root, "branch", "--show-current")
    if branch_result and branch_result.returncode == 0:
        name = branch_result.stdout.strip()
        if name:
            branch = name
        else:
            sha = _run_git(root, "rev-parse", "--short", "HEAD")
            if sha and sha.returncode == 0 and sha.stdout.strip():
                branch = f"detached@{sha.stdout.strip()}"

    branches: list[str] = []
    branches_result = _run_git(root, "branch", "--format=%(refname:short)")
    if branches_result and branches_result.returncode == 0:
        branches = sorted(
            {
                line.strip()
                for line in branches_result.stdout.splitlines()
                if line.strip()
            }
        )

    if branch and branch.startswith("detached@"):
        detached_entries = [
            name for name in branches if name.startswith("(HEAD detached")
        ]
        if detached_entries:
            branch = detached_entries[0]
    if branch and branch not in branches:
        # A newly initialized branch has no refs/heads entry yet.
        branches = sorted([*branches, branch])

    ahead = 0
    behind = 0
    upstream = _run_git(
        root,
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{upstream}",
    )
    if upstream and upstream.returncode == 0:
        counts = _run_git(
            root,
            "rev-list",
            "--left-right",
            "--count",
            "@{upstream}...HEAD",
        )
        if counts and counts.returncode == 0:
            values = counts.stdout.split()
            if len(values) == 2 and all(value.isdigit() for value in values):
                behind = int(values[0])
                ahead = int(values[1])

    return {
        "is_git_repo": True,
        "branch": branch,
        "branches": branches,
        "ahead": ahead,
        "behind": behind,
    }


def _git_change_status(code: str) -> str:
    """Translate porcelain XY state to the fixed-G2 change vocabulary."""
    if code == "??":
        return "untracked"
    if code == "!!":
        return "ignored"
    if code in {"DD", "AU", "UD", "UA", "DU", "AA", "UU"} or "U" in code:
        return "conflicted"
    if "R" in code or "C" in code:
        return "renamed"
    if "D" in code:
        return "deleted"
    if "A" in code:
        return "added"
    if "M" in code or "T" in code:
        return "modified"
    return "unknown"


def list_git_changes(root: Path | None = None) -> list[dict[str, str]]:
    """Return current repository changes, independent of transient UI events."""
    base = (root or require_workspace()).expanduser().resolve()
    info = get_git_info(base)
    if not info["is_git_repo"]:
        return []
    result = _run_git(
        base,
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
    )
    if result is None or result.returncode != 0:
        detail = "git status failed" if result is None else (
            result.stderr or result.stdout or "git status failed"
        ).strip()
        raise WorkspaceError(detail)

    records = result.stdout.split("\0")
    changes: list[dict[str, str]] = []
    index = 0
    while index < len(records):
        record = records[index]
        index += 1
        if not record or len(record) < 4:
            continue
        code = record[:2]
        path = record[3:]
        if ("R" in code or "C" in code) and index < len(records):
            # With porcelain -z the destination path is in the status record;
            # the following NUL record is the source path.
            index += 1
        if path:
            changes.append({"path": path, "status": _git_change_status(code)})
    return sorted(changes, key=lambda item: item["path"])


def get_git_diff(relative_path: str, *, root: Path | None = None) -> str:
    """Return the current unified diff for one authorized repository path."""
    base = (root or require_workspace()).expanduser().resolve()
    if not get_git_info(base)["is_git_repo"]:
        return ""
    target = resolve_allowed_path(relative_path, workspace_path=str(base))
    path = target.relative_to(base).as_posix()
    tracked = _run_git(base, "ls-files", "--error-unmatch", "--", path)
    has_head = _run_git(base, "rev-parse", "--verify", "HEAD")

    if tracked is None or tracked.returncode != 0:
        result = _run_git(
            base,
            "diff",
            "--no-index",
            "--no-ext-diff",
            "--",
            os.devnull,
            path,
        )
    elif has_head and has_head.returncode == 0:
        result = _run_git(base, "diff", "--no-ext-diff", "--binary", "HEAD", "--", path)
    else:
        result = _run_git(base, "diff", "--cached", "--no-ext-diff", "--binary", "--", path)

    if result is None or result.returncode not in {0, 1}:
        detail = "git diff failed" if result is None else (
            result.stderr or result.stdout or "git diff failed"
        ).strip()
        raise WorkspaceError(detail)
    output = result.stdout or ""
    return output[:2_000_000]


def read_file(
    relative_path: str,
    *,
    max_bytes: int = 512_000,
    workspace_path: str | None = None,
) -> str:
    target = resolve_allowed_path(relative_path, workspace_path=workspace_path)
    if not target.is_file():
        raise WorkspaceError(
            tr(f"File does not exist: {relative_path}", f"文件不存在：{relative_path}")
        )
    size = target.stat().st_size
    if size > max_bytes:
        raise WorkspaceError(
            tr(
                f"File is too large (>{max_bytes} bytes): {relative_path}",
                f"文件过大（>{max_bytes} 字节）：{relative_path}",
            )
        )
    return target.read_text(encoding="utf-8", errors="replace")


# ── 云宝统一笔记库（产品级：<storage>/notes/*.md，可编辑）────────────────────

NOTES_DIR = "notes"
_LEGACY_NOTES_MIGRATION_FILE = ".legacy-workspaces-import-v1.json"
_NOTE_ORDER_FILE = ".note-order-v1.json"

# ── 笔记版本历史（#56 批次B'，ima 式 90天/100版）────────────────────────────
# 决策：统一走自建快照 notes/.versions/<篇名>/<epoch-ms>.md，不借力 git——
# 自动往用户工作区 git 提交笔记会污染其历史（越权），不提交则 git log 无版本可查。
_VERSIONS_DIR = ".versions"
_VERSION_MERGE_WINDOW_S = 300.0  # 合并窗口：窗口内连续自动保存不落新版
_VERSION_MAX_COUNT = 100
_VERSION_MAX_AGE_S = 90 * 86400


def _copy_legacy_note_versions(source: Path, target: Path) -> None:
    source_versions = source.parent / _VERSIONS_DIR / source.stem
    if not source_versions.is_dir():
        return
    target_versions = target.parent / _VERSIONS_DIR / target.stem
    target_versions.mkdir(parents=True, exist_ok=True)
    for version in source_versions.glob("*.md"):
        destination = target_versions / version.name
        if not destination.exists():
            shutil.copy2(version, destination)


def _migrate_legacy_workspace_notes_once(root: Path) -> None:
    """Copy old per-workspace notes into the product library once.

    This is an upgrade migration, not a discovery mechanism: once a marker
    exists, newly authorized workspaces are never scanned for notes. Project
    folders remain untouched and collisions never overwrite either copy.
    """
    marker = root / _LEGACY_NOTES_MIGRATION_FILE
    if marker.exists():
        return

    imported_sources: set[str] = set()
    failed_sources: set[str] = set()
    try:
        _ensure_loaded()
        for entry in tuple(_workspaces.values()):
            workspace_path = str(entry.get("workspace_path") or "").strip()
            if not workspace_path:
                continue
            legacy_root = Path(workspace_path).expanduser() / NOTES_DIR
            try:
                if legacy_root.resolve() == root.resolve():
                    imported_sources.add(workspace_path)
                    continue
            except OSError:
                failed_sources.add(workspace_path)
                continue
            if not legacy_root.is_dir():
                imported_sources.add(workspace_path)
                continue

            workspace_name = (
                str(entry.get("name") or legacy_root.parent.name).strip() or "旧项目"
            )
            conflict_folder = root / _safe_folder_name(f"从 {workspace_name} 导入")
            try:
                sources = list(legacy_root.glob("*.md"))
                for source_folder in legacy_root.iterdir():
                    if source_folder.is_dir() and not source_folder.name.startswith(
                        "."
                    ):
                        sources.extend(source_folder.glob("*.md"))
                for source in sources:
                    relative_parent = source.parent.relative_to(legacy_root)
                    destination_folder = (
                        root
                        if relative_parent == Path(".")
                        else root / _safe_folder_name(relative_parent.name)
                    )
                    destination_folder.mkdir(parents=True, exist_ok=True)
                    destination = destination_folder / source.name
                    if destination.exists():
                        if destination.read_bytes() == source.read_bytes():
                            _copy_legacy_note_versions(source, destination)
                            continue
                        conflict_folder.mkdir(parents=True, exist_ok=True)
                        destination = conflict_folder / source.name
                        index = 2
                        while destination.exists():
                            destination = conflict_folder / f"{source.stem} {index}.md"
                            index += 1
                    shutil.copy2(source, destination)
                    _copy_legacy_note_versions(source, destination)
            except (OSError, ValueError):
                failed_sources.add(workspace_path)
                continue
            imported_sources.add(workspace_path)
    finally:
        # Writing the terminal marker even when there are no workspaces is what
        # makes the product library independent from future project changes.
        marker.parent.mkdir(parents=True, exist_ok=True)
        temporary = marker.with_suffix(".tmp")
        temporary.write_text(
            json.dumps(
                {
                    "version": 1,
                    "sources": sorted(imported_sources),
                    "failed_sources": sorted(failed_sources),
                    "completed_at": time.time(),
                },
                ensure_ascii=False,
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
        temporary.replace(marker)


def _notes_root() -> Path:
    from src.storage_helper import get_storage_dir

    root = get_storage_dir() / NOTES_DIR
    root.mkdir(parents=True, exist_ok=True)
    _migrate_legacy_workspace_notes_once(root)
    return root


def resolve_note_storage_path(rel_path: str) -> str:
    """Return the canonical path for one active note after applying path guards."""
    return str(_resolve_note_path(rel_path))


def _resolve_note_path(rel_path: str) -> Path:
    """限定统一 notes/ 内的 .md 文件，支持一层子目录（#74 分类；防穿越）。"""
    root = _notes_root().resolve()
    parts = [p for p in Path(rel_path).parts if p not in ("", ".", "/")]
    if (
        not parts
        or len(parts) > 2
        or any(p == ".." or p.startswith(".") for p in parts)
    ):
        raise WorkspaceError(tr("Invalid note path", "非法的笔记路径"))
    target = (root / Path(*parts)).resolve()
    if (
        target.parent != root and target.parent.parent != root
    ) or target.suffix.lower() != ".md":
        raise WorkspaceError(tr("Invalid note path", "非法的笔记路径"))
    if not str(target).startswith(str(root)):
        raise WorkspaceError(tr("Invalid note path", "非法的笔记路径"))
    return target


def _note_order_path() -> Path:
    return _notes_root() / _NOTE_ORDER_FILE


def _read_note_order() -> list[str]:
    path = _note_order_path()
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    values = payload.get("paths", []) if isinstance(payload, dict) else []
    if not isinstance(values, list):
        return []
    result: list[str] = []
    for value in values:
        if isinstance(value, str) and value not in result:
            result.append(value)
    return result


def _write_note_order(paths: list[str]) -> None:
    path = _note_order_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(
        json.dumps({"version": 1, "paths": paths}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, path)


def _update_note_order_key(old_path: str | None, new_path: str | None) -> None:
    order = _read_note_order()
    if old_path and old_path in order:
        index = order.index(old_path)
        order.pop(index)
        if new_path and new_path not in order:
            order.insert(index, new_path)
    elif new_path and new_path not in order:
        order.append(new_path)
    if old_path or new_path:
        _write_note_order(order)


def _note_rel(target: Path) -> str:
    """target → 相对 notes/ 的 rel path（'x.md' 或 'folder/x.md'）——API 统一返回口径。"""
    try:
        return target.relative_to(_notes_root().resolve()).as_posix()
    except ValueError:
        return target.name


def _safe_folder_name(name: str) -> str:
    safe = "".join(ch for ch in name.strip() if ch not in '/\\:*?"<>|').strip()
    if not safe or safe.startswith("."):
        raise WorkspaceError(tr("Invalid folder name", "非法的文件夹名"))
    return safe


def _note_versions_root(target: Path) -> Path:
    return target.parent / _VERSIONS_DIR / target.stem


def _sorted_versions(vdir: Path) -> list[Path]:
    if not vdir.is_dir():
        return []
    files = [p for p in vdir.glob("*.md") if p.stem.isdigit()]
    files.sort(key=lambda p: int(p.stem))
    return files


def snapshot_note_version(target: Path, *, force: bool = False) -> None:
    """写盘前把旧内容拍快照。force=True 用于 AI 整篇覆盖/版本回滚前（必须保底）。"""
    if not target.is_file():
        return
    try:
        old = target.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return
    vdir = _note_versions_root(target)
    versions = _sorted_versions(vdir)
    if versions:
        latest = versions[-1]
        try:
            if latest.read_text(encoding="utf-8", errors="replace") == old:
                return
            if (
                not force
                and time.time() - latest.stat().st_mtime < _VERSION_MERGE_WINDOW_S
            ):
                return
        except OSError:
            pass
    vdir.mkdir(parents=True, exist_ok=True)
    stamp = int(time.time() * 1000)
    while (vdir / f"{stamp}.md").exists():  # 同毫秒连拍防覆盖
        stamp += 1
    (vdir / f"{stamp}.md").write_text(old, encoding="utf-8")
    versions = _sorted_versions(vdir)
    cutoff = time.time() - _VERSION_MAX_AGE_S
    overflow = versions[: max(0, len(versions) - _VERSION_MAX_COUNT)]
    for path in versions:
        try:
            if path in overflow or path.stat().st_mtime < cutoff:
                path.unlink()
        except OSError:
            continue


def list_note_versions(rel_path: str) -> list[dict[str, Any]]:
    """某篇笔记的版本列表（新→旧）：id=epoch-ms、时间、字符数。"""
    target = _resolve_note_path(rel_path)
    items: list[dict[str, Any]] = []
    for path in _sorted_versions(_note_versions_root(target)):
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        items.append(
            {"id": path.stem, "mtime": int(path.stem) / 1000.0, "chars": len(text)}
        )
    items.reverse()
    return items


def read_note_version(rel_path: str, version_id: str) -> str:
    target = _resolve_note_path(rel_path)
    if not str(version_id).isdigit():
        raise WorkspaceError(tr("Invalid version", "非法的版本"))
    vfile = _note_versions_root(target) / f"{version_id}.md"
    if not vfile.is_file():
        raise WorkspaceError(tr("Version does not exist", "版本不存在"))
    return vfile.read_text(encoding="utf-8", errors="replace")


def restore_note_version(rel_path: str, version_id: str, *, base_sha256: str) -> dict[str, Any]:
    """回滚到某版；当前盘上内容先 force 快照保底，可再滚回来。"""
    with _note_structure_lock:
        content = read_note_version(rel_path, version_id)
        target = _resolve_note_path(rel_path)
        _check_note_base(target, base_sha256)
        snapshot_note_version(target, force=True)
        tmp = target.with_name(target.name + ".tmp")
        tmp.write_text(content, encoding="utf-8")
        tmp.replace(target)
        return {
            "path": _note_rel(target), "mtime": target.stat().st_mtime,
            "content": content,
            "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
        }


def reveal_note_in_finder(rel_path: str) -> dict[str, Any]:
    """在访达中显示（对齐云宝 revealInFinder）；rel_path 空 = 定位笔记文件夹本身。"""
    if not rel_path.strip():
        target = _notes_root()
        target.mkdir(parents=True, exist_ok=True)
    else:
        target = _resolve_note_path(rel_path)
        if not target.is_file():
            raise WorkspaceError(tr("Note does not exist", "笔记不存在"))
    try:
        if sys.platform == "darwin":
            subprocess.run(["open", "-R", str(target)], check=False, timeout=5)
        else:
            subprocess.run(["xdg-open", str(target.parent)], check=False, timeout=5)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise WorkspaceError(
            tr("Failed to reveal in Finder", "无法在访达中显示")
        ) from exc
    return {"revealed": True}


def import_note_image(note: str, *, data_base64: str = "", source_path: str = "") -> dict[str, str]:
    from src.note_assets import store_note_image

    with _note_structure_lock:
        return store_note_image(_resolve_note_path(note), data_base64=data_base64,
                                source_path=source_path)


def read_note_image(note: str, src: str) -> tuple[bytes, str]:
    from src.note_assets import load_note_image

    return load_note_image(_resolve_note_path(note), src, _notes_root())


def export_note_markdown(rel_path: str) -> dict[str, Any]:
    """导出 Markdown 到 ~/Downloads（同名加序号）并在访达中定位。"""
    target = _resolve_note_path(rel_path)
    if not target.is_file():
        raise WorkspaceError(tr("Note does not exist", "笔记不存在"))
    downloads = Path.home() / "Downloads"
    downloads.mkdir(parents=True, exist_ok=True)
    dest = downloads / target.name
    index = 2
    while dest.exists():
        dest = downloads / f"{target.stem} {index}.md"
        index += 1
    from src.note_assets import MANAGED_REFERENCE, copy_note_images

    content = target.read_text(encoding="utf-8")
    if MANAGED_REFERENCE.search(content):
        # A self-contained folder keeps the Markdown and its images together.
        directory = downloads / target.stem
        index = 2
        while directory.exists():
            directory = downloads / f"{target.stem} {index}"
            index += 1
        dest = directory / target.name
    copy_note_images(target, dest, [content])
    shutil.copy2(target, dest)
    if sys.platform == "darwin":
        try:
            subprocess.run(["open", "-R", str(dest)], check=False, timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            pass
    return {"exported": str(dest)}


def _list_workspace_notes_unlocked() -> list[dict[str, Any]]:
    root = _notes_root()
    if not root.is_dir():
        return []
    items: list[dict[str, Any]] = []
    # #74 分类：根 + 一层子目录（.versions 等点目录跳过）
    paths = list(root.glob("*.md"))
    for sub in root.iterdir():
        if sub.is_dir() and not sub.name.startswith("."):
            paths.extend(sub.glob("*.md"))
    for path in paths:
        try:
            stat = path.stat()
            preview = ""
            with path.open(encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    stripped = line.strip().lstrip("#").strip()
                    if stripped:
                        preview = stripped[:80]
                        break
            items.append(
                {
                    "name": path.stem,
                    "path": _note_rel(path),
                    "abs_path": str(path),  # #74：引用到对话（附件 chip 需绝对路径）
                    "folder": path.parent.name if path.parent != root else "",
                    "mtime": stat.st_mtime,
                    "preview": preview,
                }
            )
        except OSError:
            continue
    # The first run migrates the old mtime order into a stable user order.
    # Later saves only refresh metadata; they never move a note unexpectedly.
    fallback = sorted(items, key=lambda item: item["mtime"], reverse=True)
    by_path = {str(item["path"]): item for item in fallback}
    stored_order = _read_note_order()
    ordered_paths = [path for path in stored_order if path in by_path]
    ordered_paths.extend(path for path in by_path if path not in ordered_paths)
    items = [by_path[path] for path in ordered_paths]
    if ordered_paths != stored_order:
        _write_note_order(ordered_paths)
    return items


def list_workspace_notes() -> list[dict[str, Any]]:
    """Return the global library from the same lock used by structural writes."""
    with _note_structure_lock:
        return _list_workspace_notes_unlocked()


def reorder_workspace_notes(ordered_paths: list[str]) -> list[str]:
    """Persist the user's note order, retaining concurrently added notes."""
    with _note_structure_lock:
        existing = [str(item["path"]) for item in list_workspace_notes()]
        existing_set = set(existing)
        requested: list[str] = []
        for rel_path in ordered_paths:
            if rel_path in requested:
                continue
            _resolve_note_path(rel_path)
            if rel_path not in existing_set:
                raise WorkspaceError(tr("Note does not exist", "笔记不存在"))
            requested.append(rel_path)
        requested.extend(path for path in existing if path not in requested)
        _write_note_order(requested)
        return requested


def list_note_folders() -> list[str]:
    root = _notes_root()
    if not root.is_dir():
        return []
    return sorted(
        sub.name
        for sub in root.iterdir()
        if sub.is_dir() and not sub.name.startswith(".")
    )


def create_note_folder(name: str) -> dict[str, Any]:
    """#74 分类：notes/ 下建一层文件夹。"""
    with _note_structure_lock:
        safe = _safe_folder_name(name)
        target = _notes_root() / safe
        target.mkdir(parents=True, exist_ok=True)
        return {"folder": safe}


def _note_folder(rel_path: str) -> str:
    parent = Path(rel_path).parent.as_posix()
    return "" if parent == "." else parent


def _rollback_note_relocation(
    *,
    source: Path,
    destination: Path,
    old_versions: Path,
    new_versions: Path,
    migrated_annotation_ids: list[str],
    old_rel: str,
    new_rel: str,
    old_order: list[str],
) -> None:
    """Best-effort rollback used only after a structural write failed."""
    errors: list[str] = []
    if migrated_annotation_ids:
        try:
            from src.annotation_store import migrate_note_annotations

            migrate_note_annotations(
                old_path=new_rel,
                new_path=old_rel,
                annotation_ids=set(migrated_annotation_ids),
            )
        except Exception as exc:  # noqa: BLE001 - preserve every rollback failure
            errors.append(f"评论回滚失败: {exc}")
    if new_versions.is_dir() and not old_versions.exists():
        try:
            old_versions.parent.mkdir(parents=True, exist_ok=True)
            new_versions.rename(old_versions)
        except OSError as exc:
            errors.append(f"历史版本回滚失败: {exc}")
    if destination.is_file() and not source.exists():
        try:
            destination.rename(source)
        except OSError as exc:
            errors.append(f"正文回滚失败: {exc}")
    try:
        _write_note_order(old_order)
    except OSError as exc:
        errors.append(f"顺序回滚失败: {exc}")
    if errors:
        raise WorkspaceError("；".join(errors))


def place_note(
    rel_path: str,
    folder: str,
    *,
    target_path: str = "",
    edge: str = "after",
) -> dict[str, Any]:
    """Atomically place one note in a folder and at an optional sibling edge."""
    if edge not in {"before", "after"}:
        raise WorkspaceError(tr("Invalid drop edge", "非法的放置位置"))
    with _note_structure_lock:
        source = _resolve_note_path(rel_path)
        if not source.is_file():
            raise WorkspaceError(tr("Note does not exist", "笔记不存在"))
        root = _notes_root()
        destination_folder = _safe_folder_name(folder) if folder.strip() else ""
        destination_dir = root / destination_folder if destination_folder else root
        destination_dir.mkdir(parents=True, exist_ok=True)

        old_rel = _note_rel(source)
        old_order = [str(item["path"]) for item in list_workspace_notes()]
        sibling = ""
        if target_path:
            target = _resolve_note_path(target_path)
            if not target.is_file():
                raise WorkspaceError(tr("Target note does not exist", "目标笔记不存在"))
            sibling = _note_rel(target)
            if sibling != old_rel and _note_folder(sibling) != destination_folder:
                raise WorkspaceError(
                    tr("Target folder mismatch", "目标笔记不在放置目录中")
                )

        destination = destination_dir / source.name
        index = 2
        while destination.resolve() != source.resolve() and (
            destination.exists() or _note_versions_root(destination).exists()
        ):
            destination = destination_dir / f"{source.stem} {index}.md"
            index += 1
        new_rel = _note_rel(destination)

        order_without_source = [
            path for path in old_order if path not in {old_rel, new_rel}
        ]
        if sibling and sibling != old_rel:
            try:
                insertion_index = order_without_source.index(sibling)
            except ValueError as exc:
                raise WorkspaceError(
                    tr("Target note is not ordered", "目标笔记顺序无效")
                ) from exc
            if edge == "after":
                insertion_index += 1
        elif destination_folder == _note_folder(old_rel):
            insertion_index = min(
                old_order.index(old_rel) if old_rel in old_order else len(old_order),
                len(order_without_source),
            )
        else:
            destination_indexes = [
                idx
                for idx, path in enumerate(order_without_source)
                if _note_folder(path) == destination_folder
            ]
            insertion_index = (
                destination_indexes[-1] + 1
                if destination_indexes
                else len(order_without_source)
            )
        new_order = list(order_without_source)
        new_order.insert(insertion_index, new_rel)

        moved_file = destination.resolve() != source.resolve()
        old_versions = _note_versions_root(source)
        new_versions = _note_versions_root(destination)
        migrated_annotation_ids: list[str] = []
        try:
            if moved_file:
                from src.note_assets import copy_note_images

                copy_note_images(source, destination, [
                    source.read_text(encoding="utf-8"),
                    *(version.read_text(encoding="utf-8") for version in _sorted_versions(old_versions)),
                ])
                source.rename(destination)
                if old_versions.is_dir():
                    new_versions.parent.mkdir(parents=True, exist_ok=True)
                    old_versions.rename(new_versions)
                from src.annotation_store import migrate_note_annotations

                migrated_annotation_ids = migrate_note_annotations(
                    old_path=old_rel,
                    new_path=new_rel,
                )
            _write_note_order(new_order)
        except Exception as exc:  # noqa: BLE001 - rollback all structural failures
            try:
                _rollback_note_relocation(
                    source=source,
                    destination=destination,
                    old_versions=old_versions,
                    new_versions=new_versions,
                    migrated_annotation_ids=migrated_annotation_ids,
                    old_rel=old_rel,
                    new_rel=new_rel,
                    old_order=old_order,
                )
            except WorkspaceError as rollback_exc:
                raise WorkspaceError(f"笔记放置失败：{exc}；{rollback_exc}") from exc
            raise WorkspaceError(f"笔记放置失败：{exc}") from exc

        return {
            "path": new_rel,
            "name": destination.stem,
            "paths": new_order,
            "notes": list_workspace_notes(),
            "folders": list_note_folders(),
        }


def move_note(rel_path: str, folder: str) -> dict[str, Any]:
    """Compatibility wrapper for explicit menu moves."""
    return place_note(rel_path, folder)


def import_note_markdown(name: str, content: str, folder: str = "") -> dict[str, Any]:
    """#74：外部 .md 导入（前端读文件文本上传，零绝对路径依赖）；重名自动加序号。"""
    if len(content.encode("utf-8")) > 2_000_000:
        raise WorkspaceError(tr("File too large (max 2MB)", "文件过大（上限 2MB）"))
    with _note_structure_lock:
        stem = (
            "".join(
                ch for ch in Path(name).stem.strip() if ch not in '/\\:*?"<>|'
            ).strip()
            or "导入笔记"
        )
        root = _notes_root()
        dest_dir = root / _safe_folder_name(folder) if folder.strip() else root
        dest_dir.mkdir(parents=True, exist_ok=True)
        candidate = dest_dir / f"{stem}.md"
        index = 2
        while candidate.exists():
            candidate = dest_dir / f"{stem} {index}.md"
            index += 1
        candidate.write_text(content, encoding="utf-8")
        rel = _note_rel(candidate)
        _update_note_order_key(None, rel)
        return {"path": rel, "name": candidate.stem}


_DROPPED_TEXT_EXTENSIONS = frozenset({".md", ".markdown", ".txt"})
_DROPPED_TEXT_MAX_BYTES = 2_000_000


def read_dropped_text_documents(paths: list[str]) -> list[dict[str, str]]:
    """Read Finder-dropped text documents through the local authenticated sidecar."""
    documents: list[dict[str, str]] = []
    for raw_path in paths:
        candidate = Path(str(raw_path).strip()).expanduser()
        if not candidate.is_absolute():
            raise WorkspaceError(
                tr("Dropped path must be absolute", "拖入文件路径必须是绝对路径")
            )
        try:
            target = candidate.resolve(strict=True)
        except (OSError, RuntimeError) as exc:
            raise WorkspaceError(
                tr("Dropped file does not exist", "拖入文件不存在")
            ) from exc
        if not target.is_file():
            raise WorkspaceError(tr("Dropped path is not a file", "拖入路径不是文件"))
        if target.suffix.lower() not in _DROPPED_TEXT_EXTENSIONS:
            raise WorkspaceError(
                tr(
                    "Only Markdown or plain text files are supported",
                    "仅支持 Markdown 或纯文本文件",
                )
            )
        try:
            size = target.stat().st_size
        except OSError as exc:
            raise WorkspaceError(
                tr("Could not inspect dropped file", "无法读取拖入文件信息")
            ) from exc
        if size > _DROPPED_TEXT_MAX_BYTES:
            raise WorkspaceError(tr("File too large (max 2MB)", "文件过大（上限 2MB）"))
        try:
            content = target.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            raise WorkspaceError(
                tr("Could not read dropped file", "无法读取拖入文件")
            ) from exc
        documents.append(
            {
                "source_path": str(target),
                "name": target.name,
                "content": content,
            }
        )
    return documents


def import_dropped_note_paths(
    paths: list[str],
    folder: str = "",
) -> list[dict[str, Any]]:
    """Import native Finder paths through the same note-store write contract."""
    imported: list[dict[str, Any]] = []
    for document in read_dropped_text_documents(paths):
        name = str(document["name"])
        markdown_name = (
            f"{Path(name).stem}.md"
            if Path(name).suffix.lower() in {".markdown", ".txt"}
            else name
        )
        from src.note_assets import copy_note_images

        with _note_structure_lock:
            created = import_note_markdown(markdown_name, str(document["content"]), folder)
            try:
                copy_note_images(Path(document["source_path"]), _resolve_note_path(created["path"]),
                                 [str(document["content"])])
            except (WorkspaceError, OSError):
                delete_workspace_note(created["path"])
                raise
            imported.append(created)
    return imported


def read_workspace_note_snapshot(rel_path: str) -> dict[str, str]:
    target = _resolve_note_path(rel_path)
    if not target.is_file():
        raise WorkspaceError(tr("Note does not exist", "笔记不存在"))
    raw = target.read_bytes()
    return {
        "path": _note_rel(target), "content": raw.decode("utf-8", errors="replace"),
        "sha256": hashlib.sha256(raw).hexdigest(),
    }


def read_workspace_note(rel_path: str) -> str:
    return read_workspace_note_snapshot(rel_path)["content"]


def write_workspace_note(
    rel_path: str,
    content: str,
    *,
    base_sha256: str,
    allow_empty: bool = False,
) -> dict[str, Any]:
    """写（或建）一篇笔记。默认拒绝把已有正文意外覆盖为空。"""
    if len(content.encode("utf-8")) > 1_000_000:
        raise WorkspaceError(tr("Note too large (>1MB)", "笔记过大（>1MB）"))
    with _note_structure_lock:
        target = _resolve_note_path(rel_path)
        _check_note_base(target, base_sha256)
        target.parent.mkdir(parents=True, exist_ok=True)
        if not allow_empty and target.is_file() and not content.strip():
            previous = target.read_text(encoding="utf-8", errors="replace")
            if previous.strip():
                raise WorkspaceError(
                    tr(
                        "Refusing to overwrite a non-empty note with empty content",
                        "已阻止用空内容覆盖现有笔记",
                    )
                )
        snapshot_note_version(target)  # 编辑器保存走合并窗口，自动保存不落版本雨
        tmp = target.with_name(target.name + ".tmp")
        tmp.write_text(content, encoding="utf-8")
        tmp.replace(target)
        revision = hashlib.sha256(content.encode("utf-8")).hexdigest()
        if _UNTITLED_NOTE_STEM_RE.fullmatch(target.stem) and content.strip():
            derived_title = _derive_note_title(content)
            if not _UNTITLED_NOTE_STEM_RE.fullmatch(derived_title):
                renamed = rename_workspace_note(_note_rel(target), derived_title)
                renamed_target = _resolve_note_path(str(renamed["path"]))
                return {
                    "path": str(renamed["path"]),
                    "mtime": renamed_target.stat().st_mtime,
                    "auto_titled": True,
                    "sha256": revision,
                }
        return {"path": _note_rel(target), "mtime": target.stat().st_mtime, "sha256": revision}


def _derive_note_title(content: str) -> str:
    """#77 自动起名：无标题笔记从内容首个有意义行派生（剥 md 标记），治「未命名笔记」增殖。"""
    for raw_line in content.splitlines():
        line = raw_line.strip().lstrip("#>*- ").strip("`*_ ").strip()
        line = "".join(ch for ch in line if ch not in '/\\:*?"<>|').strip()
        if line and not _UNTITLED_NOTE_STEM_RE.fullmatch(line):
            return line[:30]
    return "未命名笔记"


def create_workspace_note(title: str, content: str = "") -> dict[str, Any]:
    """按标题新建笔记；同名自动加序号；无标题从内容首行派生（#77）。"""
    with _note_structure_lock:
        requested_title = title.strip()
        safe = "".join(ch for ch in title.strip() if ch not in '/\\:*?"<>|').strip()
        if not safe:
            safe = _derive_note_title(content) if content.strip() else "未命名笔记"
        root = _notes_root()
        root.mkdir(parents=True, exist_ok=True)
        candidate = root / f"{safe}.md"
        index = 2
        while candidate.exists():
            # #77 同内容去重：同名且内容一致 → 复用已有，不再增殖「xxx N」副本
            if content.strip():
                try:
                    if candidate.read_text(encoding="utf-8") == content:
                        return {
                            "path": candidate.name,
                            "name": candidate.stem,
                            "reused": True,
                        }
                except OSError:
                    pass
            candidate = root / f"{safe} {index}.md"
            index += 1
        body = (
            content if content.strip() else (f"# {safe}\n\n" if requested_title else "")
        )
        candidate.write_text(body, encoding="utf-8")
        _update_note_order_key(None, candidate.name)
        return {"path": candidate.name, "name": candidate.stem}


def delete_workspace_note(rel_path: str) -> dict[str, Any]:
    """删除一篇笔记（限统一 notes/ 内 .md，防穿越）。"""
    with _note_structure_lock:
        target = _resolve_note_path(rel_path)
        if not target.is_file():
            raise WorkspaceError(tr("Note does not exist", "笔记不存在"))
        old_rel = _note_rel(target)
        old_order = _read_note_order()
        old_versions = _note_versions_root(target)
        # Keep recovery files on the same filesystem until every owner commits.
        # Hidden staging is not listed as a note/folder and does not change IDs.
        staging = Path(tempfile.mkdtemp(prefix=".note-delete-", dir=_notes_root()))
        staged_note = staging / target.name
        staged_versions = staging / "versions"
        from src.annotation_store import delete_note_annotations

        def delete_content() -> None:
            try:
                target.rename(staged_note)
                if old_versions.is_dir():
                    old_versions.rename(staged_versions)
                _update_note_order_key(old_rel, None)
            except Exception:
                _rollback_note_relocation(
                    source=target, destination=staged_note,
                    old_versions=old_versions, new_versions=staged_versions,
                    migrated_annotation_ids=[], old_rel=old_rel,
                    new_rel=old_rel, old_order=old_order,
                )
                raise

        try:
            delete_note_annotations(note_path=old_rel, delete_content=delete_content)
        except Exception as exc:
            # Do not delete recovery material if rollback itself failed.
            if not any(staging.iterdir()):
                staging.rmdir()
            raise WorkspaceError(f"笔记删除失败：{exc}") from exc
        try:
            shutil.rmtree(staging)
        except OSError as exc:
            # The transaction has committed; cleanup failure must not report a
            # false delete failure or remove the remaining recovery material.
            logger.warning(
                "note delete recovery cleanup failed: %s (%s)", staging, exc,
                extra={
                    "run_id": "", "node_id": "", "source": "workspace",
                    "level": "warn", "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                },
            )
        return {"deleted": True, "path": old_rel}


def rename_workspace_note(rel_path: str, new_title: str) -> dict[str, Any]:
    """重命名笔记（改文件名，仅改名不动内容；同名自动加序号）。"""
    with _note_structure_lock:
        target = _resolve_note_path(rel_path)
        if not target.is_file():
            raise WorkspaceError(tr("Note does not exist", "笔记不存在"))
        safe = "".join(ch for ch in new_title.strip() if ch not in '/\\:*?"<>|').strip()
        if not safe:
            raise WorkspaceError(tr("Invalid note title", "非法的笔记标题"))
        parent = target.parent
        candidate = parent / f"{safe}.md"
        if candidate.resolve() == target.resolve():
            return {"path": _note_rel(target), "name": target.stem}
        index = 2
        while candidate.exists() or _note_versions_root(candidate).exists():
            candidate = parent / f"{safe} {index}.md"
            index += 1

        old_rel = _note_rel(target)
        new_rel = _note_rel(candidate)
        old_order = [str(item["path"]) for item in list_workspace_notes()]
        new_order = [new_rel if path == old_rel else path for path in old_order]
        old_versions = _note_versions_root(target)
        new_versions = _note_versions_root(candidate)
        migrated_annotation_ids: list[str] = []
        try:
            target.rename(candidate)
            if old_versions.is_dir():
                new_versions.parent.mkdir(parents=True, exist_ok=True)
                old_versions.rename(new_versions)
            from src.annotation_store import migrate_note_annotations

            migrated_annotation_ids = migrate_note_annotations(
                old_path=old_rel,
                new_path=new_rel,
            )
            _write_note_order(new_order)
        except Exception as exc:  # noqa: BLE001 - rollback all structural failures
            try:
                _rollback_note_relocation(
                    source=target,
                    destination=candidate,
                    old_versions=old_versions,
                    new_versions=new_versions,
                    migrated_annotation_ids=migrated_annotation_ids,
                    old_rel=old_rel,
                    new_rel=new_rel,
                    old_order=old_order,
                )
            except WorkspaceError as rollback_exc:
                raise WorkspaceError(f"笔记重命名失败：{exc}；{rollback_exc}") from exc
            raise WorkspaceError(f"笔记重命名失败：{exc}") from exc
        return {"path": new_rel, "name": candidate.stem}


def apply_workspace_note(
    filename: str,
    content: str,
    *,
    save_as_new: bool,
    target_path: str = "",
    base_sha256: str = "",
) -> dict[str, Any]:
    """云宝定制（#56 批次A）：```note 卡片确认后把【完整内容】写进笔记（port NotesStore.applyNote）。

    New cards pass an exact relative target plus the SHA-256 of the editor snapshot
    used to generate the replacement. A stale result can therefore never silently
    overwrite later user edits. Legacy filename-only calls remain supported for
    old saved conversations, but the frontend does not offer destructive replace
    for those cards.
    """
    if len(content.encode("utf-8")) > 1_000_000:
        raise WorkspaceError(tr("Note too large (>1MB)", "笔记过大（>1MB）"))
    with _note_structure_lock:
        root = _notes_root()
        root.mkdir(parents=True, exist_ok=True)
        exact_target = target_path.strip()
        if exact_target and not exact_target.lower().endswith(".md"):
            exact_target += ".md"
        if exact_target:
            target = _resolve_note_path(exact_target)
            base = target.stem
        else:
            base = "".join(
                ch for ch in filename.strip() if ch not in '/\\:*?"<>|'
            ).strip()
            if base.lower().endswith(".md"):
                base = base[:-3].strip()
            if not base:
                # #77 自动起名：AI note 卡未给文件名时从内容首行派生，不再落「未命名笔记」
                base = _derive_note_title(content)
            target = root / f"{base}.md"

        if save_as_new:
            target.parent.mkdir(parents=True, exist_ok=True)
            index = 2
            while target.exists():
                # #77 同内容去重：另存为时同名且内容一致 → 复用已有，不再增殖「xxx N」副本
                try:
                    if target.read_text(encoding="utf-8") == content:
                        return {
                            "path": _note_rel(target),
                            "name": target.stem,
                            "reused": True,
                        }
                except OSError:
                    pass
                target = root / f"{base} {index}.md"
                if exact_target:
                    target = _resolve_note_path(
                        f"{Path(exact_target).parent.as_posix()}/{base} {index}.md"
                        if Path(exact_target).parent.as_posix() not in {"", "."}
                        else f"{base} {index}.md"
                    )
                index += 1
        else:
            if exact_target:
                _check_note_base(target, base_sha256)
            snapshot_note_version(target, force=True)  # AI 整篇覆盖前旧版必须保底
        # 原子写（云宝三精髓）：tmp+replace，防并发读者读到半截
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_name(target.name + ".tmp")
        tmp.write_text(content, encoding="utf-8")
        existed = target.exists()
        tmp.replace(target)
        if not existed:
            _update_note_order_key(None, _note_rel(target))
        return {
            "path": _note_rel(target),
            "name": target.stem,
            "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
        }


def clear_workspace_for_tests() -> None:
    global _workspaces, _repository_groups, _active_id, _loaded, _persistence_disabled
    _workspaces = {}
    _repository_groups = {}
    _active_id = None
    _loaded = True
    _persistence_disabled = True
