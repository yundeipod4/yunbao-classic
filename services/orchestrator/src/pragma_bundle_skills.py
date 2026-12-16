"""Read explicitly selected, exactly registered Skill trees for native Bundles."""
from __future__ import annotations

import base64
import json
import os
import stat
import tempfile
from pathlib import Path, PurePosixPath
from typing import Any

from src.agent_skills import _skill_md_path
from src.pragma_source import PragmaSourceError
from src.skills_storage import load_registry

# Pragma's portable Skill limits, not a second package format or registry.
MAX_SKILL_BYTES = 25 * 1024 * 1024
MAX_SKILL_FILES = 1000
MAX_PAYLOAD_BYTES = 64 * 1024 * 1024
MAX_PAYLOAD_FILES = 4096


def collect_bundle_skills(keys: list[str], allowed: set[str]) -> list[dict[str, Any]]:
    if len(set(keys)) != len(keys) or not set(keys).issubset(allowed):
        raise PragmaSourceError(422, "BUNDLE_SKILL_SELECTION", "仅可选择此工作方式绑定的准确方法，不能重复或按名称替换。")
    registry = load_registry()["skills"] if keys else []
    payloads = []
    payload_bytes = payload_files = 0
    for key in keys:
        matches = [item for item in registry if item["key"] == key]
        entry = _skill_md_path(matches[0]) if len(matches) == 1 else None
        if entry is None:
            raise PragmaSourceError(409, "BUNDLE_SKILL_UNAVAILABLE", f"所选方法不可唯一读取：{key}")
        root = entry.parent
        # A registered mount may resolve through a user-managed alias, but the
        # selected Skill and its children must not redirect outside that mount.
        try:
            source = Path(matches[0]["source"])
            relative_root = root.relative_to(source)
            if ".." in relative_root.parts:
                raise ValueError("Skill root escapes registered mount")
            root.resolve().relative_to(source.resolve())
            cursor = source
            for segment in relative_root.parts:
                cursor /= segment
                if cursor.is_symlink():
                    raise ValueError("Skill path contains a symbolic link")
            files: list[dict[str, Any]] = []
            total = 0
            def walk_error(error: OSError) -> None:
                raise error

            for directory, dirs, names, directory_fd in os.fwalk(root, follow_symlinks=False, onerror=walk_error):
                for name in sorted([*dirs, *names]):
                    path = Path(directory) / name
                    relative = path.relative_to(root).as_posix()
                    info = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
                    if stat.S_ISLNK(info.st_mode) or not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
                        raise ValueError(f"Unsupported file type: {relative}")
                    if name.lower() == ".git" or name == ".env" or name.startswith(".env."):
                        raise ValueError(f"Remove private environment/repository data before export: {relative}")
                    if stat.S_ISDIR(info.st_mode):
                        continue
                    if info.st_nlink > 1:
                        raise ValueError(f"Hard-linked file: {relative}")
                    if len(files) >= MAX_SKILL_FILES or total + info.st_size > MAX_SKILL_BYTES:
                        raise ValueError("Skill exceeds 1000 files / 25 MiB")
                    if payload_files >= MAX_PAYLOAD_FILES or payload_bytes + info.st_size > MAX_PAYLOAD_BYTES:
                        raise ValueError("Selected Skills exceed bundle 4096 files / 64 MiB")
                    # Refuse a file replaced by a link between enumeration and
                    # opening; read at most the remaining package allowance.
                    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
                    with os.fdopen(fd, "rb") as stream:
                        opened = os.fstat(stream.fileno())
                        if not stat.S_ISREG(opened.st_mode) or opened.st_nlink > 1:
                            raise ValueError(f"Unsupported file type: {relative}")
                        contents = stream.read(min(MAX_SKILL_BYTES - total, MAX_PAYLOAD_BYTES - payload_bytes) + 1)
                    total += len(contents)
                    payload_bytes += len(contents)
                    payload_files += 1
                    if total > MAX_SKILL_BYTES or payload_bytes > MAX_PAYLOAD_BYTES:
                        raise ValueError("Selected Skills exceed byte limit")
                    files.append({"path": relative, "content": base64.b64encode(contents).decode("ascii"),
                                  "executable": bool(opened.st_mode & 0o111)})
            payloads.append({"key": key, "files": sorted(files, key=lambda item: item["path"])})
        except (OSError, ValueError) as error:
            raise PragmaSourceError(422, "BUNDLE_SKILL_FILES_INVALID", f"方法 {key}：{error}") from error
    return payloads


def install_validated_bundle_skills(source: dict[str, Any]) -> dict[str, Any]:
    """Materialize the native decoder's explicit selection in the existing pack
    owner. Internal transport only: callers first use bundle-skill-source with
    the unchanged archive; this is not an endpoint for unchecked file bodies.

    Installation and Project publication are distinct operations. The returned
    exact keys still need to be bound in the reviewed Project publication.
    """
    from src.capability_pack import import_bundle_pack

    skills = sorted(source["skills"], key=lambda item: item["requirementId"])
    selection = {"bundleFingerprint": source["bundleFingerprint"],
                 "requirements": [item["requirementId"] for item in skills]}
    if not skills or len(set(selection["requirements"])) != len(skills):
        raise PragmaSourceError(422, "BUNDLE_SKILL_SELECTION", "明确选择不同的包内方法后再安装。")
    try:
        # A host-owned temporary directory is the only handoff to the existing
        # installer. Never unpack an entire bundle into a registered mount.
        with tempfile.TemporaryDirectory(prefix="yunbao-bundle-skills-") as temporary:
            root = Path(temporary)
            metadata = []
            for index, skill in enumerate(skills):
                directory = f"skill-{index + 1}"
                target = root / "skills" / directory
                for file in skill["files"]:
                    path = PurePosixPath(file["path"])
                    if (path.is_absolute() or ".." in path.parts or not path.parts
                            or "\\" in file["path"] or ":" in path.parts[0]
                            or any(part.lower() == ".git" or part == ".env" or part.startswith(".env.") for part in path.parts)):
                        raise ValueError(f"Unsafe Skill file: {file['path']}")
                    destination = target / path
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    with destination.open("xb") as stream:
                        stream.write(base64.b64decode(file["content"], validate=True))
                    destination.chmod(0o755 if file["executable"] else 0o644)
                metadata.append({key: skill[key] for key in ("requirementId", "name", "description")})
                metadata[-1]["directory"] = directory
            root.joinpath("pack.json").write_text(json.dumps({
                "name": "导入的工作方法", "description": "用户选择的原生 Skill；未启用 Hook／MCP。",
            }, ensure_ascii=False), encoding="utf-8")
            record = import_bundle_pack(str(root), selection=selection, skills=metadata)
        bindings = [{"requirementId": item["requirementId"], "ownerRef": item["ownerRef"],
                     "key": record["skill_map"][item["requirementId"]]} for item in skills]
        # Original registry receipts provide identity, not proof that users have
        # left installed files unchanged. Never overwrite an edited installation
        # or silently claim its bytes still equal the incoming native payload.
        keys = [item["key"] for item in bindings]
        try:
            current = collect_bundle_skills(keys, set(keys))
        except PragmaSourceError as error:
            raise PragmaSourceError(409, "BUNDLE_SKILL_INSTALL_CHANGED",
                f"已安装的方法已变化或不可用（{record['id']}）；未覆盖或另建副本。") from error
        expected = [sorted(item["files"], key=lambda file: file["path"]) for item in skills]
        if [item["files"] for item in current] != expected:
            raise PragmaSourceError(409, "BUNDLE_SKILL_INSTALL_CHANGED",
                f"已安装的方法已变化（{record['id']}）；未覆盖或另建副本。")
        return {"packId": record["id"], "bindings": bindings}
    except (OSError, ValueError) as error:
        raise PragmaSourceError(422, "BUNDLE_SKILL_INSTALL_FAILED", f"方法安装失败：{error}") from error
