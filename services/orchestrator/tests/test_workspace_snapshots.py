"""Partial workspace scans must not invent Shell file changes."""

from pathlib import Path

from src import workspace


def test_snapshot_limit_does_not_turn_unvisited_files_into_deletions(tmp_path, monkeypatch):
    monkeypatch.setattr(workspace, "_SNAPSHOT_MAX_FILES", 2)
    original_iterdir = Path.iterdir
    monkeypatch.setattr(
        Path, "iterdir", lambda path: iter(sorted(original_iterdir(path)))
    )
    for name in ("a", "b", "c"):
        directory = tmp_path / name
        directory.mkdir()
        (directory / "existing.txt").write_text("same", encoding="utf-8")
    before = workspace.snapshot_workspace_mtimes(tmp_path)
    (tmp_path / "z").mkdir()
    (tmp_path / "z" / "new.txt").write_text("new", encoding="utf-8")
    after = workspace.snapshot_workspace_mtimes(tmp_path)

    assert workspace.diff_workspace_snapshots(before, after) == ["z/new.txt"]


def test_snapshot_limit_does_not_turn_unvisited_files_into_additions(tmp_path, monkeypatch):
    monkeypatch.setattr(workspace, "_SNAPSHOT_MAX_FILES", 2)
    original_iterdir = Path.iterdir
    monkeypatch.setattr(
        Path, "iterdir", lambda path: iter(sorted(original_iterdir(path)))
    )
    for name in ("a", "b", "c"):
        directory = tmp_path / name
        directory.mkdir()
        (directory / "existing.txt").write_text("same", encoding="utf-8")
    before = workspace.snapshot_workspace_mtimes(tmp_path)
    (tmp_path / "c" / "existing.txt").unlink()
    (tmp_path / "c").rmdir()
    after = workspace.snapshot_workspace_mtimes(tmp_path)

    assert workspace.diff_workspace_snapshots(before, after) == ["c/existing.txt"]


def test_snapshot_keeps_real_modifications_additions_and_deletions(tmp_path):
    for name in ("keep.txt", "edit.txt", "remove.txt"):
        (tmp_path / name).write_text("before", encoding="utf-8")
    before = workspace.snapshot_workspace_mtimes(tmp_path)
    (tmp_path / "edit.txt").write_text("after, longer", encoding="utf-8")
    (tmp_path / "new.txt").write_text("new", encoding="utf-8")
    (tmp_path / "remove.txt").unlink()
    after = workspace.snapshot_workspace_mtimes(tmp_path)
    assert workspace.diff_workspace_snapshots(before, after) == [
        "edit.txt", "new.txt", "remove.txt"
    ]


def test_unreadable_directory_is_not_a_deleted_subtree(tmp_path, monkeypatch):
    (tmp_path / "restricted").mkdir()
    (tmp_path / "restricted" / "existing.txt").write_text("same", encoding="utf-8")
    before = workspace.snapshot_workspace_mtimes(tmp_path)
    original_iterdir = Path.iterdir

    def iterdir(path):
        if path.name == "restricted":
            raise PermissionError("not readable")
        return original_iterdir(path)

    monkeypatch.setattr(Path, "iterdir", iterdir)
    after = workspace.snapshot_workspace_mtimes(tmp_path)
    assert workspace.diff_workspace_snapshots(before, after) == []


def test_file_directory_replacement_records_both_paths(tmp_path):
    item = tmp_path / "item"
    item.write_text("file", encoding="utf-8")
    before = workspace.snapshot_workspace_mtimes(tmp_path)
    item.unlink()
    item.mkdir()
    child = item / "child.txt"
    child.write_text("nested", encoding="utf-8")
    after = workspace.snapshot_workspace_mtimes(tmp_path)
    assert workspace.diff_workspace_snapshots(before, after) == ["item", "item/child.txt"]
    assert workspace.diff_workspace_snapshots(after, before) == ["item", "item/child.txt"]
