"""产品级全局笔记（云宝笔记模式）— CRUD、排序、迁移与路径守卫。"""

from __future__ import annotations

import hashlib
from pathlib import Path

import pytest

from src import workspace


@pytest.fixture(autouse=True)
def reset_workspace(tmp_path: Path) -> None:
    workspace.clear_workspace_for_tests()
    workspace.set_workspace(str(tmp_path))


def _revision(path: str) -> str:
    return workspace.read_workspace_note_snapshot(path)["sha256"] if workspace._resolve_note_path(path).exists() else "new"


def test_editor_rejects_stale_save_after_another_window_applies_note():
    from fastapi.testclient import TestClient
    from src.main import app
    workspace.create_workspace_note("shared", "A")
    client = TestClient(app)
    base = hashlib.sha256(b"A").hexdigest()
    workspace.apply_workspace_note("shared", "B", save_as_new=False,
                                   target_path="shared.md", base_sha256=base)
    response = client.post("/api/workspace/note", json={
        "path": "shared.md", "content": "A edited", "base_sha256": base,
    })
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "note_revision_conflict"
    assert workspace.read_workspace_note("shared.md") == "B"
    latest = client.get("/api/workspace/note", params={"path": "shared.md"}).json()
    assert latest["sha256"] == hashlib.sha256(b"B").hexdigest()
    saved = client.post("/api/workspace/note", json={
        "path": "shared.md", "content": "B edited", "base_sha256": latest["sha256"],
    })
    assert saved.status_code == 200
    assert saved.json()["sha256"] == hashlib.sha256(b"B edited").hexdigest()


def test_editor_write_cannot_omit_base_or_recreate_deleted_note():
    from fastapi.testclient import TestClient
    from src.main import app
    workspace.create_workspace_note("shared", "A")
    client = TestClient(app)
    response = client.post("/api/workspace/note", json={"path": "shared.md", "content": "overwrite"})
    assert response.status_code == 422
    workspace.delete_workspace_note("shared.md")
    response = client.post("/api/workspace/note", json={
        "path": "shared.md", "content": "A edited", "base_sha256": hashlib.sha256(b"A").hexdigest(),
    })
    assert response.status_code == 409
    assert workspace.list_workspace_notes() == []


def test_restore_cannot_overwrite_a_new_revision_from_another_window():
    from fastapi.testclient import TestClient
    from src.main import app

    workspace.create_workspace_note("shared", "A")
    workspace.write_workspace_note("shared.md", "B", base_sha256=_revision("shared.md"))
    version = workspace.list_note_versions("shared.md")[0]["id"]
    old_base = _revision("shared.md")
    workspace.write_workspace_note("shared.md", "C", base_sha256=old_base)
    client = TestClient(app)
    request = {"path": "shared.md", "version_id": version, "base_sha256": old_base}
    response = client.post("/api/workspace/note/versions/restore", json=request)
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "note_revision_conflict"
    assert workspace.read_workspace_note("shared.md") == "C"
    request["base_sha256"] = _revision("shared.md")
    response = client.post("/api/workspace/note/versions/restore", json=request)
    assert response.status_code == 200
    assert response.json()["sha256"] == hashlib.sha256(b"A").hexdigest()
    assert workspace.read_workspace_note("shared.md") == "A"


def test_failed_editor_replacement_preserves_original(monkeypatch: pytest.MonkeyPatch):
    workspace.create_workspace_note("shared", "A")
    target = workspace._resolve_note_path("shared.md")
    replace = Path.replace

    def fail_note_replace(path, destination):
        if destination == target:
            raise OSError("simulated replacement failure")
        return replace(path, destination)

    monkeypatch.setattr(Path, "replace", fail_note_replace)
    with pytest.raises(OSError, match="replacement failure"):
        workspace.write_workspace_note("shared.md", "B", base_sha256=_revision("shared.md"))
    assert workspace.read_workspace_note("shared.md") == "A"


def test_create_list_read_write_roundtrip(tmp_path: Path) -> None:
    created = workspace.create_workspace_note("会议纪要", "# 会议纪要\n\n要点一")
    assert created["path"] == "会议纪要.md"
    assert (tmp_path / "notes" / "会议纪要.md").is_file()

    notes = workspace.list_workspace_notes()
    assert [n["path"] for n in notes] == ["会议纪要.md"]
    assert notes[0]["preview"] == "会议纪要"

    assert "要点一" in workspace.read_workspace_note("会议纪要.md")

    workspace.write_workspace_note("会议纪要.md", "# 会议纪要\n\n改过了", base_sha256=_revision("会议纪要.md"))
    assert "改过了" in workspace.read_workspace_note("会议纪要.md")


def test_first_meaningful_save_renames_an_untitled_note(tmp_path: Path) -> None:
    created = workspace.create_workspace_note("")
    assert created["path"] == "未命名笔记.md"

    saved = workspace.write_workspace_note(
        created["path"],
        "# Finder 拖入与琴弦间距修复\n\n这里是讨论结论。",
        base_sha256=_revision(created["path"]),
    )

    assert saved["path"] == "Finder 拖入与琴弦间距修复.md"
    assert not (tmp_path / "notes" / "未命名笔记.md").exists()
    assert workspace.read_workspace_note(saved["path"]).startswith("# Finder")


def test_save_preserves_a_manual_note_title() -> None:
    created = workspace.create_workspace_note("我的固定标题", "# 旧内容")

    saved = workspace.write_workspace_note(created["path"], "# 新正文标题\n\n内容", base_sha256=_revision(created["path"]))

    assert saved["path"] == "我的固定标题.md"


def test_manual_note_order_survives_saves_and_reload(tmp_path: Path) -> None:
    workspace.create_workspace_note("A", "a")
    workspace.create_workspace_note("B", "b")
    workspace.create_workspace_note("C", "c")

    assert workspace.reorder_workspace_notes(["C.md", "A.md", "B.md"]) == [
        "C.md",
        "A.md",
        "B.md",
    ]
    workspace.write_workspace_note("A.md", "a changed", base_sha256=_revision("A.md"))

    assert [note["path"] for note in workspace.list_workspace_notes()] == [
        "C.md",
        "A.md",
        "B.md",
    ]
    assert (tmp_path / "notes" / ".note-order-v1.json").is_file()


@pytest.mark.parametrize("failure", ["comments", "order", "versions"])
def test_delete_note_failure_preserves_content_history_order_and_comments(
    monkeypatch: pytest.MonkeyPatch, failure: str,
) -> None:
    from src import annotation_store

    workspace.create_workspace_note("A", "v1")
    workspace.write_workspace_note("A.md", "v2", base_sha256=_revision("A.md"))
    workspace.create_workspace_note("B", "other")
    workspace.reorder_workspace_notes(["B.md", "A.md"])
    comment = annotation_store.create_annotation(
        workspace="any", source_type="note", note_path="A.md",
        quote="v1", comment="keep",
    )
    versions = workspace.list_note_versions("A.md")
    if failure == "comments":
        original = annotation_store._save_payload

        def fail_comments(payload):
            if not any(row["id"] == comment["id"] for row in payload["annotations"]):
                raise OSError("fixture comments failure")
            return original(payload)

        monkeypatch.setattr(annotation_store, "_save_payload", fail_comments)
    elif failure == "order":
        original = workspace._write_note_order

        def fail_order(paths):
            if "A.md" not in paths:
                raise OSError("fixture order failure")
            return original(paths)

        monkeypatch.setattr(workspace, "_write_note_order", fail_order)
    else:
        original = Path.rename
        version_root = workspace._note_versions_root(workspace._resolve_note_path("A.md"))

        def fail_versions(path, destination):
            if path == version_root:
                raise OSError("fixture versions failure")
            return original(path, destination)

        monkeypatch.setattr(Path, "rename", fail_versions)

    with pytest.raises((OSError, workspace.WorkspaceError, annotation_store.AnnotationStoreError)):
        workspace.delete_workspace_note("A.md")

    assert workspace.read_workspace_note("A.md") == "v2"
    assert workspace.list_note_versions("A.md") == versions
    assert [note["path"] for note in workspace.list_workspace_notes()] == ["B.md", "A.md"]
    assert [row["id"] for row in annotation_store.list_annotations(
        workspace="any", note_path="A.md",
    )] == [comment["id"]]


def test_note_order_tracks_rename_move_delete_and_import() -> None:
    workspace.create_workspace_note("A", "a")
    workspace.create_workspace_note("B", "b")
    workspace.reorder_workspace_notes(["B.md", "A.md"])

    renamed = workspace.rename_workspace_note("B.md", "B2")
    workspace.create_note_folder("归档")
    moved = workspace.move_note("A.md", "归档")
    imported = workspace.import_note_markdown("C.md", "c")
    workspace.delete_workspace_note(renamed["path"])

    assert [note["path"] for note in workspace.list_workspace_notes()] == [
        moved["path"],
        imported["path"],
    ]


def test_import_dropped_note_paths_reads_real_files_and_preserves_order(
    tmp_path: Path,
) -> None:
    first = tmp_path / "讨论.md"
    second = tmp_path / "结论.txt"
    first.write_text("# 讨论\n\n内容一", encoding="utf-8")
    second.write_text("结论内容", encoding="utf-8")

    imported = workspace.import_dropped_note_paths(
        [str(first), str(second)],
    )

    assert [item["name"] for item in imported] == ["讨论", "结论"]
    assert workspace.read_workspace_note(imported[0]["path"]) == "# 讨论\n\n内容一"
    assert workspace.read_workspace_note(imported[1]["path"]) == "结论内容"


def test_read_dropped_text_documents_rejects_unsupported_files(
    tmp_path: Path,
) -> None:
    path = tmp_path / "不支持.pdf"
    path.write_text("pdf", encoding="utf-8")

    with pytest.raises(workspace.WorkspaceError, match="仅支持"):
        workspace.read_dropped_text_documents([str(path)])


def test_read_dropped_text_documents_rejects_oversize_files(
    tmp_path: Path,
) -> None:
    path = tmp_path / "过大.md"
    path.write_text("x" * 2_000_001, encoding="utf-8")

    with pytest.raises(workspace.WorkspaceError, match="2MB"):
        workspace.read_dropped_text_documents([str(path)])


def test_read_dropped_text_documents_rejects_missing_path(tmp_path: Path) -> None:
    with pytest.raises(workspace.WorkspaceError, match="不存在"):
        workspace.read_dropped_text_documents([str(tmp_path / "缺失.md")])


def test_notes_are_global_across_workspaces_and_import_legacy_files(
    tmp_path: Path,
) -> None:
    first_workspace = tmp_path / "project-a"
    second_workspace = tmp_path / "project-b"
    first_workspace.mkdir()
    second_workspace.mkdir()
    legacy_root = first_workspace / "notes"
    legacy_root.mkdir()
    (legacy_root / "旧项目笔记.md").write_text("旧内容", encoding="utf-8")

    first = workspace.set_workspace(str(first_workspace))
    second = workspace.set_workspace(str(second_workspace))
    workspace.activate_workspace(first["id"])
    assert [note["path"] for note in workspace.list_workspace_notes()] == [
        "旧项目笔记.md"
    ]

    workspace.create_workspace_note("统一笔记", "跨项目可见")
    workspace.activate_workspace(second["id"])
    assert {note["path"] for note in workspace.list_workspace_notes()} == {
        "旧项目笔记.md",
        "统一笔记.md",
    }
    assert (legacy_root / "旧项目笔记.md").read_text(encoding="utf-8") == "旧内容"


def test_workspace_tree_hides_legacy_notes_root(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Global notes belong to Notes mode, not the project file browser."""
    # Match the app: preferences live outside the browsed project. The tree
    # now uses the shared sandbox resolver, which reads that preference.
    monkeypatch.setenv(
        "CLUTCH_PREFERENCES_DIR", str(tmp_path.parent / f"{tmp_path.name}-preferences")
    )
    (tmp_path / "notes").mkdir(exist_ok=True)
    (tmp_path / "notes" / "旧副本.md").write_text("recovery", encoding="utf-8")
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs" / "readme.md").write_text("project", encoding="utf-8")

    nodes = workspace.list_tree()

    assert [node["name"] for node in nodes] == ["docs"]


def test_completed_legacy_migration_never_scans_future_workspaces(
    tmp_path: Path,
) -> None:
    workspace.list_workspace_notes()
    later_workspace = tmp_path / "later-project"
    legacy_root = later_workspace / "notes"
    legacy_root.mkdir(parents=True)
    (legacy_root / "不应自动导入.md").write_text("project note", encoding="utf-8")

    workspace.set_workspace(str(later_workspace))

    assert workspace.list_workspace_notes() == []


def test_create_dedupes_title_and_sanitizes(tmp_path: Path) -> None:
    first = workspace.create_workspace_note("计划")
    second = workspace.create_workspace_note("计划")
    assert first["path"] == "计划.md"
    assert second["path"] == "计划 2.md"
    weird = workspace.create_workspace_note("a/b:c*?")
    assert "/" not in weird["path"] and ":" not in weird["path"]


@pytest.mark.parametrize(
    "bad", ["../escape.md", "x.txt", "sub/dir.md/../..", "no-suffix"]
)
def test_note_path_guard(bad: str) -> None:
    with pytest.raises(workspace.WorkspaceError):
        workspace.read_workspace_note(bad)


def test_delete_note(tmp_path: Path) -> None:
    workspace.create_workspace_note("待删", "内容")
    assert (tmp_path / "notes" / "待删.md").is_file()
    result = workspace.delete_workspace_note("待删.md")
    assert result["deleted"] is True
    assert not (tmp_path / "notes" / "待删.md").exists()


def test_delete_missing_note_errors() -> None:
    with pytest.raises(workspace.WorkspaceError):
        workspace.delete_workspace_note("不存在.md")


def test_rename_note_keeps_content(tmp_path: Path) -> None:
    workspace.create_workspace_note("旧名", "正文保留")
    result = workspace.rename_workspace_note("旧名.md", "新名")
    assert result["path"] == "新名.md"
    assert not (tmp_path / "notes" / "旧名.md").exists()
    assert "正文保留" in workspace.read_workspace_note("新名.md")


def test_rename_dedupes_on_conflict(tmp_path: Path) -> None:
    workspace.create_workspace_note("A", "a")
    workspace.create_workspace_note("B", "b")
    result = workspace.rename_workspace_note("B.md", "A")  # 撞名 → 加序号
    assert result["path"] == "A 2.md"


@pytest.mark.parametrize("bad", ["../escape.md", "x.txt"])
def test_delete_rename_path_guard(bad: str) -> None:
    with pytest.raises(workspace.WorkspaceError):
        workspace.delete_workspace_note(bad)
    with pytest.raises(workspace.WorkspaceError):
        workspace.rename_workspace_note(bad, "y")


def test_write_rejects_oversize(tmp_path: Path) -> None:
    with pytest.raises(workspace.WorkspaceError, match="1MB"):
        workspace.write_workspace_note("big.md", "x" * 1_000_001, base_sha256=_revision("big.md"))


# ── 版本历史（#56 批次B'：快照/合并窗口/回滚/联动）──────────────────────────


def _versions_dir(tmp_path: Path, stem: str) -> Path:
    return tmp_path / "notes" / ".versions" / stem


def test_write_snapshots_previous_content(tmp_path: Path) -> None:
    workspace.create_workspace_note("v", "第一版")
    workspace.write_workspace_note("v.md", "第二版", base_sha256=_revision("v.md"))
    versions = workspace.list_note_versions("v.md")
    assert len(versions) == 1
    assert workspace.read_note_version("v.md", versions[0]["id"]) == "第一版"


def test_write_rejects_accidental_empty_overwrite(tmp_path: Path) -> None:
    workspace.create_workspace_note("重要正文", "不能被切换时的临时空值覆盖")

    with pytest.raises(workspace.WorkspaceError, match="空内容"):
        workspace.write_workspace_note("重要正文.md", "", base_sha256=_revision("重要正文.md"))

    assert workspace.read_workspace_note("重要正文.md") == "不能被切换时的临时空值覆盖"


def test_write_allows_explicit_empty_overwrite(tmp_path: Path) -> None:
    workspace.create_workspace_note("可清空", "正文")
    workspace.write_workspace_note("可清空.md", "", allow_empty=True, base_sha256=_revision("可清空.md"))
    assert workspace.read_workspace_note("可清空.md") == ""


def test_merge_window_suppresses_version_rain(tmp_path: Path) -> None:
    workspace.create_workspace_note("v", "第一版")
    workspace.write_workspace_note("v.md", "第二版", base_sha256=_revision("v.md"))
    workspace.write_workspace_note("v.md", "第三版", base_sha256=_revision("v.md"))  # 5 分钟窗口内 → 不落新版
    assert len(workspace.list_note_versions("v.md")) == 1


def test_apply_overwrite_forces_snapshot(tmp_path: Path) -> None:
    workspace.create_workspace_note("v", "第一版")
    workspace.write_workspace_note("v.md", "第二版", base_sha256=_revision("v.md"))
    workspace.apply_workspace_note("v", "AI整篇覆盖", save_as_new=False)
    versions = workspace.list_note_versions("v.md")
    assert len(versions) == 2  # AI 覆盖 force 快照，不受合并窗口约束
    assert workspace.read_note_version("v.md", versions[0]["id"]) == "第二版"


def test_restore_version_and_bottom_line(tmp_path: Path) -> None:
    workspace.create_workspace_note("v", "旧版")
    workspace.apply_workspace_note("v", "新版", save_as_new=False)
    versions = workspace.list_note_versions("v.md")
    workspace.restore_note_version("v.md", versions[0]["id"], base_sha256=_revision("v.md"))
    assert workspace.read_workspace_note("v.md") == "旧版"
    # 回滚前当前内容也保了底，可以再滚回来
    ids = [v["id"] for v in workspace.list_note_versions("v.md")]
    assert any(workspace.read_note_version("v.md", i) == "新版" for i in ids)


def test_rename_moves_versions_delete_removes(tmp_path: Path) -> None:
    workspace.create_workspace_note("旧", "一")
    workspace.apply_workspace_note("旧", "二", save_as_new=False)
    workspace.rename_workspace_note("旧.md", "新")
    assert not _versions_dir(tmp_path, "旧").exists()
    assert len(workspace.list_note_versions("新.md")) == 1
    workspace.delete_workspace_note("新.md")
    assert not _versions_dir(tmp_path, "新").exists()


def test_versions_dir_hidden_from_note_list(tmp_path: Path) -> None:
    workspace.create_workspace_note("v", "一")
    workspace.apply_workspace_note("v", "二", save_as_new=False)
    assert [n["path"] for n in workspace.list_workspace_notes()] == ["v.md"]


def test_read_version_guards(tmp_path: Path) -> None:
    workspace.create_workspace_note("v", "一")
    with pytest.raises(workspace.WorkspaceError):
        workspace.read_note_version("v.md", "../escape")
    with pytest.raises(workspace.WorkspaceError):
        workspace.read_note_version("v.md", "12345")  # 不存在的版本


# ── #74 分类（一层文件夹）+ 外部 .md 导入 ────────────────────────────────


def test_folder_create_move_and_grouped_list(tmp_path: Path) -> None:
    workspace.create_workspace_note("方案", "# 方案")
    workspace.create_note_folder("项目A")
    assert workspace.list_note_folders() == ["项目A"]

    moved = workspace.move_note("方案.md", "项目A")
    assert moved["path"] == "项目A/方案.md"
    assert (tmp_path / "notes" / "项目A" / "方案.md").is_file()

    notes = workspace.list_workspace_notes()
    assert notes[0]["folder"] == "项目A"
    assert notes[0]["path"] == "项目A/方案.md"

    # 子目录内读写/改名走同一 rel path 口径
    assert "方案" in workspace.read_workspace_note("项目A/方案.md")
    renamed = workspace.rename_workspace_note("项目A/方案.md", "方案 v2")
    assert renamed["path"] == "项目A/方案 v2.md"

    # 移回根目录
    back = workspace.move_note("项目A/方案 v2.md", "")
    assert back["path"] == "方案 v2.md"


def test_place_note_reorders_and_moves_at_exact_sibling_edge() -> None:
    workspace.create_workspace_note("A", "a")
    workspace.create_workspace_note("B", "b")
    workspace.create_workspace_note("C", "c")
    workspace.create_note_folder("归档")

    reordered = workspace.place_note("C.md", "", target_path="A.md", edge="before")
    assert reordered["paths"] == ["C.md", "A.md", "B.md"]

    moved = workspace.place_note("B.md", "归档")
    assert moved["path"] == "归档/B.md"
    assert moved["paths"] == ["C.md", "A.md", "归档/B.md"]

    moved_before = workspace.place_note(
        "A.md",
        "归档",
        target_path="归档/B.md",
        edge="before",
    )
    assert moved_before["path"] == "归档/A.md"
    assert moved_before["paths"] == ["C.md", "归档/A.md", "归档/B.md"]


def test_place_note_carries_versions_and_global_comments() -> None:
    from src.annotation_store import create_annotation, list_annotations

    workspace.create_workspace_note("有上下文", "v1")
    workspace.write_workspace_note("有上下文.md", "v2", base_sha256=_revision("有上下文.md"))
    comment = create_annotation(
        workspace="任意工作区",
        source_type="note",
        note_path="有上下文.md",
        quote="v1",
        comment="保留这条评论",
    )
    workspace.create_note_folder("研究")

    result = workspace.place_note("有上下文.md", "研究")

    assert result["path"] == "研究/有上下文.md"
    assert workspace.list_note_versions("研究/有上下文.md")
    records = list_annotations(
        workspace="另一个工作区",
        note_path="研究/有上下文.md",
    )
    assert [item["id"] for item in records] == [comment["id"]]
    assert (
        list_annotations(
            workspace="另一个工作区",
            note_path="有上下文.md",
        )
        == []
    )


def test_place_note_rolls_back_file_history_comment_and_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.annotation_store import create_annotation, list_annotations

    workspace.create_workspace_note("需回滚", "v1")
    workspace.write_workspace_note("需回滚.md", "v2", base_sha256=_revision("需回滚.md"))
    comment = create_annotation(
        workspace="任意工作区",
        source_type="note",
        note_path="需回滚.md",
        quote="v1",
        comment="不能丢",
    )
    workspace.create_note_folder("目标")
    original_write_order = workspace._write_note_order
    attempts = 0

    def fail_once(paths: list[str]) -> None:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise OSError("simulated order failure")
        original_write_order(paths)

    monkeypatch.setattr(workspace, "_write_note_order", fail_once)

    with pytest.raises(workspace.WorkspaceError, match="笔记放置失败"):
        workspace.place_note("需回滚.md", "目标")

    assert workspace.read_workspace_note("需回滚.md") == "v2"
    assert workspace.list_note_versions("需回滚.md")
    assert [note["path"] for note in workspace.list_workspace_notes()] == ["需回滚.md"]
    records = list_annotations(workspace="其他工作区", note_path="需回滚.md")
    assert [item["id"] for item in records] == [comment["id"]]
    assert (
        list_annotations(
            workspace="其他工作区",
            note_path="目标/需回滚.md",
        )
        == []
    )


def test_move_carries_versions(tmp_path: Path) -> None:
    workspace.create_workspace_note("有历史", "v1")
    workspace.write_workspace_note("有历史.md", "v2", base_sha256=_revision("有历史.md"))  # 触发快照 v1
    assert workspace.list_note_versions("有历史.md")
    workspace.create_note_folder("归档")
    workspace.move_note("有历史.md", "归档")
    assert workspace.list_note_versions("归档/有历史.md")


def test_import_markdown_dedup_and_limits(tmp_path: Path) -> None:
    first = workspace.import_note_markdown("外部.md", "# 外部")
    second = workspace.import_note_markdown("外部.md", "# 外部again")
    assert first["path"] == "外部.md"
    assert second["path"] == "外部 2.md"
    with pytest.raises(workspace.WorkspaceError):
        workspace.import_note_markdown("大.md", "x" * 2_000_001)


def test_note_path_guard_rejects_traversal_and_depth(tmp_path: Path) -> None:
    for bad in ("../外面.md", "a/b/c.md", ".versions/x.md", "..", ""):
        with pytest.raises(workspace.WorkspaceError):
            workspace._resolve_note_path(bad)


def test_untitled_note_derives_title_from_content(tmp_path: Path) -> None:
    """#77 自动起名：无标题从内容首个有意义行派生，不再落「未命名笔记」。"""
    created = workspace.create_workspace_note("", "# 病理云集采技术可行性大纲\n\n正文")
    assert created["name"] == "病理云集采技术可行性大纲"
    applied = workspace.apply_workspace_note(
        "", "部署方案讨论要点\n\n正文", save_as_new=True
    )
    assert applied["name"] == "部署方案讨论要点"
    # 空内容空标题仍回退未命名（新建空白笔记场景）
    blank = workspace.create_workspace_note("")
    assert blank["name"].startswith("未命名笔记")


def test_apply_save_as_new_reuses_identical_content(tmp_path: Path) -> None:
    """#77 同内容去重：另存为同名同内容 → 复用已有，不增殖「xxx 2」副本。"""
    first = workspace.apply_workspace_note("方案要点", "同一份内容", save_as_new=True)
    again = workspace.apply_workspace_note("方案要点", "同一份内容", save_as_new=True)
    assert again["path"] == first["path"]
    assert again.get("reused") is True
    changed = workspace.apply_workspace_note("方案要点", "内容变了", save_as_new=True)
    assert changed["path"] == "方案要点 2.md"


def test_apply_exact_folder_note_requires_matching_revision(tmp_path: Path) -> None:
    workspace.create_note_folder("归档")
    created = workspace.create_workspace_note("临时", "占位")
    workspace.move_note(created["path"], "归档")
    old_content = "占位"
    base = hashlib.sha256(old_content.encode("utf-8")).hexdigest()

    applied = workspace.apply_workspace_note(
        "忽略这个显示名.md",
        "# 完整修订稿\n\n正文",
        save_as_new=False,
        target_path="归档/临时.md",
        base_sha256=base,
    )
    assert applied["path"] == "归档/临时.md"
    assert workspace.read_workspace_note("归档/临时.md") == "# 完整修订稿\n\n正文"

    with pytest.raises(workspace.WorkspaceError, match="已被修改"):
        workspace.apply_workspace_note(
            "临时.md",
            "旧结果不应覆盖",
            save_as_new=False,
            target_path="归档/临时.md",
            base_sha256=base,
        )


def test_apply_new_exact_note_refuses_a_late_name_collision() -> None:
    workspace.create_note_folder("规划")
    workspace.create_workspace_note("目标", "现有内容")
    workspace.move_note("目标.md", "规划")

    with pytest.raises(workspace.WorkspaceError, match="已经存在"):
        workspace.apply_workspace_note(
            "目标.md",
            "AI 新建稿",
            save_as_new=False,
            target_path="规划/目标.md",
            base_sha256="new",
        )

    saved_copy = workspace.apply_workspace_note(
        "目标.md",
        "AI 新建稿",
        save_as_new=True,
        target_path="规划/目标.md",
        base_sha256="new",
    )
    assert saved_copy["path"] == "规划/目标 2.md"


def test_create_note_reuses_identical_content(tmp_path: Path) -> None:
    first = workspace.create_workspace_note("摘录", "同一段")
    again = workspace.create_workspace_note("摘录", "同一段")
    assert again["path"] == first["path"]
    assert again.get("reused") is True
