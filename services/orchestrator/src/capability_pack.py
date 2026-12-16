"""Capability-pack lifecycle for Skills, tool hooks, and MCP fragments."""

from __future__ import annotations

import json
import re
import shutil
import stat
import tempfile
import uuid
import zipfile
from contextlib import contextmanager
from pathlib import Path, PurePosixPath
from typing import Any

from src.skills_storage import registry_transaction
from src.capability_pack_storage import (
    _load_registry,
    _pack_install_dir,
    _packs_root,
    _registry_lock,
    _save_registry,
    _validated_pack_id,
    list_installed_packs,
)

_MAX_FILES = 2_000
_MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024


def installed_pack_hooks_paths() -> list[Path]:
    paths: list[Path] = []
    root = _packs_root().resolve()
    for record in list_installed_packs():
        raw = str(record.get("hooks_path") or "").strip()
        if not raw:
            continue
        candidate = Path(raw).expanduser().resolve()
        try:
            candidate.relative_to(root)
        except ValueError:
            continue
        if candidate.is_file():
            paths.append(candidate)
    return paths


def _validate_directory_source(
    source: Path, *, max_files: int = _MAX_FILES,
    max_bytes: int = _MAX_UNCOMPRESSED_BYTES,
) -> None:
    files = 0
    total_size = 0
    for candidate in source.rglob("*"):
        if candidate.is_symlink():
            raise ValueError("Capability packs cannot contain symbolic links")
        if not candidate.is_file():
            continue
        files += 1
        total_size += candidate.stat().st_size
        if files > max_files or total_size > max_bytes:
            raise ValueError("Capability pack exceeds the safe size limit")


def _safe_zip_member(info: zipfile.ZipInfo) -> PurePosixPath:
    member = PurePosixPath(info.filename.replace("\\", "/"))
    first = member.parts[0] if member.parts else ""
    if (
        member.is_absolute()
        or ".." in member.parts
        or not member.parts
        or ":" in first
    ):
        raise ValueError(f"Capability pack contains an unsafe path: {info.filename}")
    mode = info.external_attr >> 16
    if stat.S_ISLNK(mode):
        raise ValueError("Capability packs cannot contain symbolic links")
    return member


def _extract_zip(source: Path, destination: Path) -> None:
    with zipfile.ZipFile(source, "r") as bundle:
        members = bundle.infolist()
        if len(members) > _MAX_FILES:
            raise ValueError("Capability pack exceeds the safe file-count limit")
        total_size = sum(max(0, item.file_size) for item in members)
        if total_size > _MAX_UNCOMPRESSED_BYTES:
            raise ValueError("Capability pack exceeds the safe size limit")
        for info in members:
            member = _safe_zip_member(info)
            output = destination.joinpath(*member.parts)
            if info.is_dir():
                output.mkdir(parents=True, exist_ok=True)
                continue
            output.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(info, "r") as source_handle, output.open("wb") as target:
                shutil.copyfileobj(source_handle, target)


def _content_root(install_dir: Path) -> Path:
    component_names = {"pack.json", "skills", "hooks.json", "mcpServers.json", "agents", ".codebuddy-plugin"}
    if any((install_dir / name).exists() for name in component_names):
        return install_dir
    children = list(install_dir.iterdir())
    if len(children) == 1 and children[0].is_dir():
        nested = children[0]
        if any((nested / name).exists() for name in component_names):
            return nested
    return install_dir


def _read_manifest(content_root: Path, fallback_name: str) -> dict[str, Any]:
    path = content_root / "pack.json"
    if not path.is_file():
        return {"name": fallback_name}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError) as exc:
        raise ValueError(f"Invalid pack.json: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("pack.json must contain a JSON object")
    return data


@contextmanager
def _expert_source(source_path: str):
    """Read a bounded package, using only a temporary extraction for archives."""
    raw = Path(source_path).expanduser()
    if raw.is_symlink():
        raise ValueError("Expert packages cannot contain symbolic links")
    source = raw.resolve()
    if source.is_dir():
        _validate_directory_source(source)
        yield source, _content_root(source), False
    elif source.is_file() and source.suffix.lower() == ".zip":
        with tempfile.TemporaryDirectory(prefix="yunbao-expert-preview-") as directory:
            extracted = Path(directory)
            _extract_zip(source, extracted)
            yield source, _content_root(extracted), True
    else:
        raise ValueError("Expert package must be an existing directory or .zip file")


def _relative_package_path(root: Path, raw: str) -> Path:
    relative = PurePosixPath(raw.replace("\\", "/"))
    if (
        relative.is_absolute() or ".." in relative.parts or not relative.parts
        or any(":" in part for part in relative.parts)
    ):
        raise ValueError(f"Expert package contains an unsafe path: {raw}")
    return root.joinpath(*relative.parts)


def _expert_manifest(root: Path, fallback: str) -> dict[str, Any]:
    plugin = root / ".codebuddy-plugin" / "plugin.json"
    if (root / "pack.json").is_file() or not plugin.is_file():
        return _read_manifest(root, fallback)
    data = json.loads(plugin.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("plugin.json must contain an object")
    return data


def _declared_role_fields(text: str) -> tuple[dict[str, str], list[str], list[str], str]:
    """Map only supported picker fields; report other YAML rather than execute it."""
    from src.skills_scanner import _frontmatter_metadata

    metadata, body = _frontmatter_metadata(text)
    fields: list[str] = []
    methods: list[str] = []
    if text.startswith("---\n") or text.startswith("---\r\n"):
        header = text.split("---", 2)[1]
        fields = re.findall(r"^([\w-]+):", header, flags=re.MULTILINE)
        match = re.search(r"^skills:\s*\[([^\]\n]*)\]", header, flags=re.MULTILINE)
        if match:
            methods = [
                value.strip().strip("\"'")
                for value in match[1].split(",") if value.strip()
            ]
        else:
            block = re.search(r"^skills:\s*\n((?:[ \t]+-[^\n]*\n?)+)", header, flags=re.MULTILINE)
            if block:
                methods = [
                    value.strip().strip("\"'")
                    for value in re.findall(
                        r"^[ \t]+-\s*(.+)$", block[1], flags=re.MULTILINE,
                    )
                ]
    unmapped = [
        field for field in fields if field not in {"name", "description", "version"}
    ]
    return metadata, methods, unmapped, body.strip()


def _resource_license(text: str, package_license: str) -> str:
    if package_license.casefold() == "proprietary":
        return package_license
    header = text.split("---", 2)[1] if text.startswith("---") else ""
    match = re.search(r"^license:\s*([^\n]+)", header, flags=re.MULTILINE)
    return match[1].strip().strip("\"'") if match else package_license


def _copy_permitted(license: str) -> bool:
    return license.upper() in {"MIT", "ISC", "APACHE-2.0", "BSD-2-CLAUSE", "BSD-3-CLAUSE", "CC0-1.0"}


def _expert_preview(source: Path, root: Path, archive: bool, language: str = "zh") -> dict[str, Any]:
    from src.agent_storage import list_agents
    from src.skills_scanner import scan_mounted_directories
    from src.skills_storage import load_registry

    manifest = _expert_manifest(root, source.stem)
    package_id = str(manifest.get("id") or manifest.get("name") or source.stem)
    license = str(manifest.get("license") or "")
    defaults_by_role = manifest.get("expert_defaults", {})
    if not isinstance(defaults_by_role, dict):
        raise ValueError("expert_defaults must contain role-path objects")
    files = [
        {"path": path.relative_to(root).as_posix(), "size": path.stat().st_size,
         "modified_ns": "0" if archive else str(path.stat().st_mtime_ns)}
        for path in sorted(root.rglob("*")) if path.is_file()
    ]
    role_paths = manifest.get("agents")
    if role_paths is None:
        role_paths = [path.relative_to(root).as_posix() for path in sorted((root / "agents").rglob("*.md"))]
    if not isinstance(role_paths, list) or not all(isinstance(path, str) for path in role_paths):
        raise ValueError("agents must be a list of relative Markdown paths")
    skill_paths = manifest.get("skills")
    if skill_paths is None:
        skill_paths = [
            path.parent.relative_to(root).as_posix()
            for path in sorted((root / "skills").rglob("SKILL.md"))
        ]
    if not isinstance(skill_paths, list) or not all(isinstance(path, str) for path in skill_paths):
        raise ValueError("skills must be a list of relative skill directories")
    registry = load_registry()
    scanned = [] if archive else scan_mounted_directories(
        [str(root / "skills")], existing_skills=registry["skills"],
    )
    skills = []
    for raw in dict.fromkeys(skill_paths):
        directory = _relative_package_path(root, raw)
        relative = directory.relative_to(root).as_posix()
        if not relative.startswith("skills/") or not (directory / "SKILL.md").is_file():
            raise ValueError(f"Skill must point to a complete skills/ subtree: {raw}")
        text = (directory / "SKILL.md").read_text(encoding="utf-8")
        metadata, _, _, _ = _declared_role_fields(text)
        item = next((
            item for item in scanned
            if item["relativePath"] == directory.relative_to(root / "skills").as_posix()
        ), None)
        method_license = _resource_license(text, license)
        skills.append({
            "path": relative, "name": metadata.get("name") or directory.name,
            "description": metadata.get("description") or "", "license": method_license,
            "installable": _copy_permitted(method_license), "key": item["key"] if item else None,
            "registered": bool(item and any(
                existing["key"] == item["key"] for existing in registry["skills"]
            )),
        })
    roles = []
    for raw in dict.fromkeys(role_paths):
        path = _relative_package_path(root, raw)
        if not path.is_file() or path.suffix != ".md" or path.stat().st_size > 1024 * 1024:
            raise ValueError(f"Role must be a readable Markdown file no larger than 1 MiB: {raw}")
        text = path.read_text(encoding="utf-8")
        metadata, method_names, unmapped, body = _declared_role_fields(text)
        relative = path.relative_to(root).as_posix()
        defaults = defaults_by_role.get(relative, {})
        if not isinstance(defaults, dict):
            raise ValueError(f"Invalid role defaults: {relative}")
        presentation = {}
        for key in ("avatar", "tags", "adaptationNotes"):
            if key not in defaults:
                continue
            value = defaults[key]
            valid = isinstance(value, str) if key == "avatar" else (
                isinstance(value, list) and all(isinstance(item, str) for item in value)
            )
            if not valid:
                raise ValueError(f"Invalid role default {key}: {relative}")
            presentation[key] = value
        if "examplePrompts" in defaults:
            from pydantic import TypeAdapter
            from src.agent_storage import ExamplePrompts

            presentation["examplePrompts"] = TypeAdapter(ExamplePrompts).validate_python(
                defaults["examplePrompts"], strict=True,
            )
        unmapped.extend(f"expert_defaults.{key}" for key in defaults if key not in presentation)
        # Card identity is reference material, not the role's stable identity.
        display = {}
        if (manifest.get("expertType") == "agent"
                and relative == f"agents/{manifest.get('agentName')}.md"):
            for key in ("profession", "displayName", "displayDescription"):
                if key not in manifest:
                    continue
                localized = manifest[key]
                if not isinstance(localized, dict) or not isinstance(localized.get(language, ""), str):
                    raise ValueError(f"Invalid localized {key}")
                if localized.get(language, "").strip():
                    display[key] = localized[language].strip()
        # WorkBuddy's questions belong to its named Agent, never every Team member.
        if ("examplePrompts" not in presentation and manifest.get("expertType") == "agent"
                and relative == f"agents/{manifest.get('agentName')}.md"):
            prompts = manifest.get("quickPrompts", [])
            if not isinstance(prompts, list):
                raise ValueError("quickPrompts must be a localized question list")
            questions = []
            for value in [*prompts, manifest.get("defaultInitPrompt", {})]:
                if not isinstance(value, dict):
                    raise ValueError("quickPrompts/defaultInitPrompt must contain language objects")
                question = value.get(language, "")
                if not isinstance(question, str):
                    raise ValueError(f"Invalid {language} example question")
                if question.strip() and question.strip() not in questions:
                    questions.append(question.strip())
            if questions:
                from pydantic import TypeAdapter
                from src.agent_storage import ExamplePrompts

                presentation["examplePrompts"] = TypeAdapter(ExamplePrompts).validate_python(questions[:3], strict=True)
                presentation.setdefault("adaptationNotes", []).append(f"示例问题取自源包 {language} 文本，保存前可编辑；不采用默认自动发送。")
                for question in questions[3:]:
                    presentation["adaptationNotes"].append(f"额外源示例（未自动加入，可在编辑器替换）：{question}")
        matched = [] if method_names else [item["path"] for item in skills]
        unresolved = []
        for name in method_names:
            exact = [item for item in skills if item["path"] == name.removeprefix("./")]
            candidates = exact or [
                item for item in skills
                if item["name"] == name or Path(item["path"]).name == name
            ]
            if len(candidates) == 1:
                if candidates[0]["path"] not in matched:
                    matched.append(candidates[0]["path"])
            else:
                unresolved.append(name)
        existing = next((agent for agent in list_agents() if agent.get("profileKind") == "expert"
                         and (agent.get("expertSource") or {}).get("packageId") == package_id
                         and (agent.get("expertSource") or {}).get("rolePath") == relative), None)
        roles.append({
            "path": relative, "name": metadata.get("name") or path.stem,
            "description": metadata.get("description") or str(manifest.get("description") or ""),
            "markdownDoc": body, "method_paths": matched, "unresolved_methods": unresolved,
            "unmapped_fields": unmapped, "copy_allowed": _copy_permitted(license),
            "existing_agent_id": existing["id"] if existing else None,
            "defaults": presentation,
            **({"display": display} if display else {}),
        })
    if not roles:
        raise ValueError("Package contains no expert roles")
    unmapped = [key for key in ("rules", "tools", "maxTurns") if key in manifest]
    if (root / "hooks.json").is_file() or "hooks" in manifest:
        unmapped.append("hooks")
    if (root / "mcpServers.json").is_file() or "mcpServers" in manifest:
        unmapped.append("mcp")
    return {
        "source_path": str(source), "package_id": package_id,
        "language": language,
        "version": str(manifest.get("version") or ""), "license": license,
        "roles": roles, "skills": skills, "unmapped_fields": unmapped,
        "source": {"path": str(source), "files": files,
                   "archive_size": source.stat().st_size if archive else None,
                   "archive_modified_ns": str(source.stat().st_mtime_ns) if archive else None},
    }


def preview_expert_pack(source_path: str, language: str = "zh") -> dict[str, Any]:
    if language not in {"zh", "en"}:
        raise ValueError("Unsupported example language")
    with _expert_source(source_path) as (source, root, archive):
        return _expert_preview(source, root, archive, language)


def _copy_expert_methods(
    source_path: str, destination: Path, selected: list[str],
    previous: dict[str, Any] | None,
) -> dict[str, Any]:
    with _expert_source(source_path) as (source, root, archive):
        preview = _expert_preview(source, root, archive)
        if previous is None or preview["source"] != previous:
            raise ValueError("源包已变化或未预览，请重新核对；没有安装资源。")
        choices = {item["path"]: item for item in preview["skills"]}
        if not selected or len(set(selected)) != len(selected):
            raise ValueError("明确选择要安装的方法，不重复选择或默认安装整包。")
        for relative in selected:
            if relative not in choices:
                raise ValueError(f"Method was not in the reviewed package: {relative}")
            if not choices[relative]["installable"]:
                raise ValueError(f"资源许可未明确允许复制，未安装：{relative}")
            directory = root / relative
            for markdown in directory.rglob("*.md"):
                for reference in re.findall(
                    r"(?:\]\(|`)(\.\./[^\s)`]+)", markdown.read_text(encoding="utf-8"),
                ):
                    target = (markdown.parent / reference).resolve()
                    if not target.is_relative_to(directory.resolve()):
                        raise ValueError(
                            f"方法引用尚未适配，未复制其他组件：{relative}: {reference}"
                        )
            shutil.copytree(directory, destination / relative)
        for license_file in root.iterdir():
            if license_file.is_file() and license_file.name.upper().startswith(
                ("LICENSE", "NOTICE", "COPYING"),
            ):
                shutil.copy2(license_file, destination / license_file.name)
        (destination / "pack.json").write_text(json.dumps({
            "name": preview["package_id"], "version": preview["version"],
            "license": preview["license"],
            "description": "用户明确选择的方法资源；未启用源 Hook／MCP。",
        }, ensure_ascii=False), encoding="utf-8")
        return preview


def _mcp_configs(content_root: Path) -> list[tuple[str, dict[str, Any]]]:
    path = content_root / "mcpServers.json"
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError) as exc:
        raise ValueError(f"Invalid mcpServers.json: {exc}") from exc
    servers = data.get("mcpServers") if isinstance(data, dict) else None
    if not isinstance(servers, dict):
        raise ValueError("mcpServers.json must contain an mcpServers object")
    configs: list[tuple[str, dict[str, Any]]] = []
    from src.mcp_storage import validate_server_payload

    for raw_name, raw_config in servers.items():
        if not isinstance(raw_config, dict):
            raise ValueError(f"Invalid MCP configuration for {raw_name}")
        name = str(raw_name or "").strip()
        endpoint = str(
            raw_config.get("command") or raw_config.get("endpoint") or ""
        ).strip()
        transport = str(raw_config.get("transport") or "stdio").strip().lower()
        validate_server_payload(name=name, transport=transport, endpoint=endpoint)
        configs.append((name, dict(raw_config)))
    return configs


def _skill_count(content_root: Path) -> int:
    skills = content_root / "skills"
    return sum(1 for path in skills.rglob("SKILL.md") if path.is_file()) if skills.is_dir() else 0


def _unmount_skills(skills_mount: str) -> None:
    if not skills_mount:
        return
    from src.skills_storage import load_registry, save_registry

    data = load_registry()
    mounted = [item for item in data["mounted_directories"] if item != skills_mount]
    skills = [item for item in data["skills"] if item.get("source") != skills_mount]
    save_registry(mounted_directories=mounted, skills=skills)


def import_pack(
    source_path: str, *, selected_skills: list[str] | None = None,
    previous_source: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if selected_skills is not None:
        # The original registry records the installation recipe. The same
        # reviewed selection can reconcile a lost receipt without another copy.
        with _registry_lock, registry_transaction():
            preview = preview_expert_pack(source_path)
            if preview["source"] != previous_source:
                raise ValueError("源包已变化或未预览，请重新核对；没有安装资源。")
            selection = {"source": previous_source, "skills": sorted(selected_skills)}
            existing = next((record for record in list_installed_packs()
                             if record.get("expert_selection") == selection), None)
            if existing:
                return existing
            return _install_pack(
                source_path, selected_skills=selected_skills,
                previous_source=previous_source,
            )
    with _registry_lock, registry_transaction():
        return _install_pack(source_path)


def import_bundle_pack(
    source_path: str, *, selection: dict[str, Any], skills: list[dict[str, str]],
) -> dict[str, Any]:
    """Install an already decoded native Skill selection, not arbitrary hooks.

    The original pack registry owns retry identity and the original scanner
    owns local keys. A lost response does not create another installed copy.
    """
    with _registry_lock, registry_transaction():
        existing = next((record for record in list_installed_packs()
                         if record.get("bundle_selection") == selection), None)
        if existing is not None and existing.get("install_state") != "installing":
            return existing
        if existing is None:
            pack_id = f"pack_{uuid.uuid4().hex[:8]}"
            directory = _pack_install_dir(pack_id)
            existing = {"id": pack_id, "name": "导入的工作方法", "description": "方法安装待完成，可重试或移除。",
                        "version": "", "path": str(directory), "skills_mount": str(directory / "skills"),
                        "hooks_path": "", "mcp_server_ids": [],
                        "component_counts": {"skills": len(skills), "hooks": 0, "mcp": 0},
                        "bundle_selection": selection, "bundle_skills": skills, "install_state": "installing"}
            # Reserve in the original registry BEFORE files or mounts exist.
            # A process exit at any later write resumes this same pack ID.
            _save_registry([*_load_registry(), existing])
        else:
            _unmount_skills(existing["skills_mount"])
            directory = _packs_root() / existing["id"]
            if directory.is_symlink():
                raise ValueError("Pending installation directory became a symbolic link")
            if directory.exists():
                shutil.rmtree(directory)
        return _install_pack(source_path, bundle_selection=selection, bundle_skills=skills,
                             reserved_pack_id=existing["id"])


def _install_pack(
    source_path: str, *, selected_skills: list[str] | None = None,
    previous_source: dict[str, Any] | None = None,
    bundle_selection: dict[str, Any] | None = None,
    bundle_skills: list[dict[str, str]] | None = None,
    reserved_pack_id: str | None = None,
) -> dict[str, Any]:
    source = Path(source_path).expanduser().resolve()
    if not source.exists():
        raise ValueError(f"Pack path not found: {source_path}")
    if not source.is_dir() and not (
        source.is_file() and source.suffix.lower() == ".zip"
    ):
        raise ValueError("Pack must be a directory or .zip file")

    pack_id = reserved_pack_id or f"pack_{uuid.uuid4().hex[:8]}"
    install_dir = _pack_install_dir(pack_id)
    registered_mcp_ids: list[str] = []
    skills_mount = ""
    expert_preview = None
    try:
        install_dir.mkdir(parents=True, exist_ok=False)
        if selected_skills is not None:
            expert_preview = _copy_expert_methods(source_path, install_dir, selected_skills, previous_source)
        elif source.is_dir():
            if bundle_skills is not None:
                # Native archive already enforces 4096 files / 64 MiB. The
                # normalized directory adds only the host's pack.json.
                _validate_directory_source(source, max_files=4097, max_bytes=64 * 1024 * 1024 + 4096)
            else:
                _validate_directory_source(source)
            shutil.copytree(source, install_dir, dirs_exist_ok=True)
        else:
            _extract_zip(source, install_dir)

        content = _content_root(install_dir)
        manifest = _read_manifest(content, source.stem)
        skill_count = _skill_count(content)
        hooks_file = content / "hooks.json"
        hook_count = 1 if hooks_file.is_file() else 0
        mcp_configs = _mcp_configs(content)
        if bundle_skills is not None:
            if hook_count or mcp_configs:
                raise ValueError("Native Skill selection cannot activate hooks or MCP")
            skill_count = len(bundle_skills)
        if skill_count + hook_count + len(mcp_configs) == 0:
            raise ValueError("Capability pack contains no skills, hooks, or MCP servers")

        skills_dir = content / "skills"
        if skill_count:
            from src.skills_storage import load_registry, save_registry

            skills_mount = str(skills_dir.resolve())
            data = load_registry()
            mounted = list(data["mounted_directories"])
            if skills_mount not in mounted:
                mounted.append(skills_mount)
                save_registry(mounted_directories=mounted)

        from src.mcp_storage import register_server

        for name, config in mcp_configs:
            env = config.get("env") if isinstance(config.get("env"), dict) else None
            server = register_server(
                name=f"{pack_id}:{name}",
                transport=str(config.get("transport") or "stdio"),
                endpoint=str(config.get("command") or config.get("endpoint") or ""),
                env=env,
            )
            registered_mcp_ids.append(str(server["id"]))

        record: dict[str, Any] = {
            "id": pack_id,
            "name": str(manifest.get("name") or source.stem),
            "description": str(manifest.get("description") or ""),
            "version": str(manifest.get("version") or ""),
            "path": str(install_dir),
            "skills_mount": skills_mount,
            "hooks_path": str(hooks_file.resolve()) if hook_count else "",
            "mcp_server_ids": registered_mcp_ids,
            "component_counts": {
                "skills": skill_count,
                "hooks": hook_count,
                "mcp": len(registered_mcp_ids),
            },
        }
        if expert_preview is not None:
            from src.skills_scanner import scan_mounted_directories
            from src.skills_storage import load_registry, save_registry

            registry = load_registry()
            mapped = scan_mounted_directories(
                registry["mounted_directories"], existing_skills=registry["skills"],
            )
            save_registry(skills=mapped)
            record["skill_map"] = {
                relative: next(
                    item["key"] for item in mapped
                    if item["source"] == skills_mount
                    and "skills/" + item["relativePath"] == relative
                )
                for relative in selected_skills or []
            }
            record["source_package_id"] = expert_preview["package_id"]
            record["expert_selection"] = {"source": previous_source, "skills": sorted(selected_skills or [])}
        if bundle_skills is not None:
            from src.skills_scanner import scan_mounted_directories
            from src.skills_storage import load_registry, save_registry

            registry = load_registry()
            scanned = scan_mounted_directories([skills_mount])
            selected = []
            record["skill_map"] = {}
            for skill in bundle_skills:
                matches = [item for item in scanned if item["relativePath"] == skill["directory"]]
                if len(matches) != 1:
                    raise ValueError(f"Installed Skill entry unavailable: {skill['requirementId']}")
                # The native YAML parser validated this presentation metadata.
                # Preserve scanner identity, but do not re-interpret BOM/YAML.
                item = {**matches[0], "label": skill["name"], "desc": skill["description"]}
                selected.append(item)
                record["skill_map"][skill["requirementId"]] = item["key"]
            # A reference named SKILL.md is a file, not another selected method.
            # Do not rescan/change unrelated mounts or globally activate imports.
            save_registry(skills=[*[item for item in registry["skills"] if item.get("source") != skills_mount], *selected])
            record["bundle_selection"] = bundle_selection
            record["bundle_skills"] = bundle_skills
            record["install_state"] = "installed"
        with _registry_lock:
            records = [item for item in _load_registry() if item["id"] != reserved_pack_id]
            records.append(record)
            _save_registry(records)
        return record
    except Exception:
        if reserved_pack_id is not None:
            committed = next((item for item in _load_registry()
                              if item["id"] == reserved_pack_id and item.get("install_state") == "installed"), None)
            if committed is not None:
                return committed
        from src.mcp_storage import remove_server

        for server_id in registered_mcp_ids:
            try:
                remove_server(server_id)
            except ValueError:
                pass
        _unmount_skills(skills_mount)
        shutil.rmtree(install_dir, ignore_errors=True)
        if reserved_pack_id is not None:
            _save_registry([item for item in _load_registry() if item["id"] != reserved_pack_id])
        raise


def uninstall_pack(pack_id: str) -> dict[str, Any]:
    normalized = _validated_pack_id(pack_id)
    with _registry_lock, registry_transaction():
        records = _load_registry()
        target = next(
            (item for item in records if str(item.get("id") or "") == normalized),
            None,
        )
        if target is None:
            raise ValueError(f"Pack not found: {normalized}")

        _unmount_skills(str(target.get("skills_mount") or ""))
        from src.mcp_storage import remove_server

        for raw_id in target.get("mcp_server_ids") or []:
            try:
                remove_server(str(raw_id))
            except ValueError:
                pass
        shutil.rmtree(_pack_install_dir(normalized), ignore_errors=True)
        _save_registry(
            [item for item in records if str(item.get("id") or "") != normalized]
        )
    return {"id": normalized, "removed": True}
