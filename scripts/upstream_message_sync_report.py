#!/usr/bin/env python3
"""Validate and report upstream message-mechanism drift without merging it."""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any, Iterable


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_REGISTRY = ROOT / "docs/upstream-message-sync.v1.json"
ADOPTION_MODES = {"inherit-contract", "adapt-contract", "yunbao-product"}
SOURCE_ADOPTION_STATUSES = {"adopted", "review-only"}
COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
PRODUCT_DATA_DOMAIN_IDS = frozenset(
    {
        "session-lineage-handoff",
        "notes",
        "annotations",
        "side-chat",
        "museum",
        "memory",
        "workflow",
        "todo-plan-goal",
        "preferences",
        "desktop-pet",
    }
)
PRODUCT_G2_PRESENTATION_ADOPTION_MODES = {
    "exact-adopt",
    "g2-primitive-composition",
}
PRODUCT_DATA_UPSTREAM_POLICY = "preserve-yunbao-authority"
PRODUCT_DATA_STATUSES = {"source-verified", "open"}
FORBIDDEN_UI_RUNTIME_SYMBOLS = (
    "ClutchState",
    "clutchStore",
    "useClutchState",
    "USER_CHAT_AVATAR",
)
IMPORT_SPECIFIER_RE = re.compile(
    r"(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['\"]([^'\"]+)['\"]"
)


class SyncContractError(RuntimeError):
    """Raised when the checked-in upstream adoption contract is incomplete."""


def _require_list(value: object, label: str) -> list[Any]:
    if not isinstance(value, list) or not value:
        raise SyncContractError(f"{label} must be a non-empty list")
    return value


def _require_paths(root: Path, values: object, label: str) -> None:
    for relative in _require_list(values, label):
        if not isinstance(relative, str) or not relative.strip():
            raise SyncContractError(f"{label} contains an invalid path")
        if not (root / relative).exists():
            raise SyncContractError(f"{label} path does not exist: {relative}")


def _validate_product_data_domains(
    registry: dict[str, Any], repo_root: Path
) -> None:
    """Keep Yunbao data, Runtime bridges and G2 presentation as separate owners."""

    domains = _require_list(
        registry.get("product_data_domains"), "product_data_domains"
    )
    domain_ids = [
        str(domain.get("id") or "").strip()
        for domain in domains
        if isinstance(domain, dict)
    ]
    counts = {domain_id: domain_ids.count(domain_id) for domain_id in domain_ids}
    invalid_ids = sorted(
        domain_id
        for domain_id in set(domain_ids) | PRODUCT_DATA_DOMAIN_IDS
        if domain_id not in PRODUCT_DATA_DOMAIN_IDS or counts.get(domain_id, 0) != 1
    )
    if len(domain_ids) != len(domains) or invalid_ids:
        raise SyncContractError(
            "product_data_domains must contain every required id exactly once: "
            f"{invalid_ids}"
        )

    for domain in domains:
        domain_id = str(domain["id"])
        for field in (
            "data_roots",
            "stable_ids",
            "data_owners",
            "command_owners",
            "runtime_bridges",
            "presentation_owners",
            "g2_source_evidence",
            "contract_tests",
        ):
            values = _require_list(
                domain.get(field), f"product data domain {domain_id} {field}"
            )
            if any(not isinstance(value, str) or not value.strip() for value in values):
                raise SyncContractError(
                    f"product data domain {domain_id} {field} contains an invalid value"
                )
            if len(values) != len(set(values)):
                raise SyncContractError(
                    f"product data domain {domain_id} {field} contains duplicates"
                )

        for field in ("data_owners", "command_owners", "runtime_bridges"):
            _require_paths(
                repo_root,
                domain[field],
                f"product data domain {domain_id} {field}",
            )

        runtime_bridges = [str(path) for path in domain["runtime_bridges"]]
        if any(path.endswith(".tsx") for path in runtime_bridges):
            raise SyncContractError(
                f"product data domain {domain_id} runtime_bridges cannot be presentation modules"
            )

        presentation_owners = [str(path) for path in domain["presentation_owners"]]
        _require_paths(
            repo_root,
            presentation_owners,
            f"product data domain {domain_id} presentation_owners",
        )
        if any(
            not path.startswith("apps/desktop/src/")
            or "/services/" in path
            or not path.endswith(".tsx")
            for path in presentation_owners
        ):
            raise SyncContractError(
                f"product data domain {domain_id} presentation_owners must be local TSX presentation modules"
            )
        if set(presentation_owners) & set(runtime_bridges):
            raise SyncContractError(
                f"product data domain {domain_id} cannot share a presentation owner with a runtime bridge"
            )

        presentation_adapters = [
            str(path) for path in domain.get("presentation_adapters", [])
        ]
        if "presentation_adapters" in domain:
            _require_list(
                domain.get("presentation_adapters"),
                f"product data domain {domain_id} presentation_adapters",
            )
            if (
                any(not path.strip() for path in presentation_adapters)
                or len(presentation_adapters) != len(set(presentation_adapters))
            ):
                raise SyncContractError(
                    f"product data domain {domain_id} presentation_adapters contains invalid values"
                )
            _require_paths(
                repo_root,
                presentation_adapters,
                f"product data domain {domain_id} presentation_adapters",
            )
            if any(
                not path.startswith("apps/desktop/src/")
                or not path.endswith(".ts")
                or path.endswith(".tsx")
                for path in presentation_adapters
            ):
                raise SyncContractError(
                    f"product data domain {domain_id} presentation_adapters must be local non-TSX projection modules"
                )
            if set(presentation_adapters) & (
                set(runtime_bridges) | set(presentation_owners)
            ):
                raise SyncContractError(
                    f"product data domain {domain_id} cannot share a presentation adapter with another owner layer"
                )

        for path in domain["g2_source_evidence"]:
            relative = Path(str(path))
            if (
                relative.is_absolute()
                or ".." in relative.parts
                or not str(path).startswith("src/")
            ):
                raise SyncContractError(
                    f"product data domain {domain_id} g2_source_evidence has an invalid path: {path}"
                )

        if "g2_adoption" in domain:
            raise SyncContractError(
                f"product data domain {domain_id} must separate "
                "g2_presentation_adoption from upstream_data_policy"
            )
        presentation_adoption = domain.get("g2_presentation_adoption")
        if presentation_adoption not in PRODUCT_G2_PRESENTATION_ADOPTION_MODES:
            raise SyncContractError(
                f"product data domain {domain_id} has an invalid "
                "g2_presentation_adoption"
            )
        if domain.get("upstream_data_policy") != PRODUCT_DATA_UPSTREAM_POLICY:
            raise SyncContractError(
                f"product data domain {domain_id} has an invalid "
                "upstream_data_policy"
            )
        status = domain.get("status")
        if status not in PRODUCT_DATA_STATUSES:
            raise SyncContractError(
                f"product data domain {domain_id} has an invalid status"
            )
        open_gaps = domain.get("open_gaps")
        if not isinstance(open_gaps, list) or any(
            not isinstance(gap, str) or not gap.strip() for gap in open_gaps
        ):
            raise SyncContractError(
                f"product data domain {domain_id} open_gaps must be a list of strings"
            )
        if status == "open" and not open_gaps:
            raise SyncContractError(
                f"product data domain {domain_id} open_gaps cannot be empty while status is open"
            )

        for field in ("lifecycle", "delete_restore_rule"):
            if not str(domain.get(field) or "").strip():
                raise SyncContractError(
                    f"product data domain {domain_id} is missing {field}"
                )

        contract_tests = [str(path) for path in domain["contract_tests"]]
        for contract_test in contract_tests:
            if not re.search(
                r"(?:^|/)(?:test_[^/]+\.py|[^/]+\.test\.(?:ts|tsx))$",
                contract_test,
            ):
                raise SyncContractError(
                    f"product data domain {domain_id} contract_tests contains a non-executable test path"
                )
        _require_paths(
            repo_root,
            contract_tests,
            f"product data domain {domain_id} contract_tests",
        )


def find_forbidden_ui_runtime_imports(source: str) -> list[str]:
    """Return Clutch runtime symbols imported by a presentation owner."""

    imports = re.findall(
        r"(?:^|\n)\s*import\s+[\s\S]*?\s+from\s+['\"][^'\"]+['\"]\s*;?",
        source,
    )
    imported = "\n".join(imports)
    return [
        symbol
        for symbol in FORBIDDEN_UI_RUNTIME_SYMBOLS
        if re.search(rf"\b{re.escape(symbol)}\b", imported)
    ]


def find_direct_upstream_ui_imports(
    source: str, forbidden_patterns: Iterable[str]
) -> list[str]:
    """Return UI module specifiers that bypass the local Yunbao contract."""

    specifiers = sorted(set(IMPORT_SPECIFIER_RE.findall(source)))
    return [
        specifier
        for specifier in specifiers
        if any(
            fnmatch.fnmatchcase(specifier, pattern)
            for pattern in forbidden_patterns
        )
    ]


def verify_snapshot_artifacts(registry: dict[str, Any], repo_root: Path = ROOT) -> None:
    """Verify immutable snapshots or the tracked extraction of live Dist bytes."""

    for source in registry["sources"]:
        if source.get("kind") == "dist-manifest":
            source_id = str(source["id"])
            manifest_path = str(source["manifest_path"])
            manifest_file = (repo_root / Path(manifest_path)).resolve()
            if not manifest_file.is_file():
                raise SyncContractError(
                    f"dist manifest source {source_id} path does not exist: "
                    f"{manifest_path}"
                )
            try:
                manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as error:
                raise SyncContractError(
                    f"dist manifest source {source_id} is not valid JSON"
                ) from error
            if not isinstance(manifest, dict) or manifest.get("schemaVersion") != 1:
                raise SyncContractError(
                    f"dist manifest source {source_id} has an invalid schemaVersion"
                )
            authority = manifest.get("authority")
            manifest_version = str(manifest.get("runtimeVersion") or "")
            if isinstance(authority, dict) and not manifest_version:
                manifest_version = str(authority.get("referenceVersion") or "")
            if manifest_version != str(source["runtime_version"]):
                raise SyncContractError(
                    f"dist manifest source {source_id} runtime does not match runtime_version"
                )
            if not isinstance(authority, dict) or authority.get("kind") not in {
                "live-dist-executable-bytes",
                "direct-dist-generated-abi",
            }:
                raise SyncContractError(
                    f"dist manifest source {source_id} is not live Dist authority"
                )
            if authority.get("conflictRule") != "direct-dist-web-wins":
                raise SyncContractError(
                    f"dist manifest source {source_id} permits a second presentation authority"
                )
            if authority.get("kind") == "live-dist-executable-bytes" and authority.get(
                "sourceTreeRole"
            ) != "not-authority":
                raise SyncContractError(
                    f"dist manifest source {source_id} permits a second presentation authority"
                )
            if authority.get("kind") == "direct-dist-generated-abi" and (
                source.get("presentation_authority") != "official-versioned-dist-web"
                or source.get("source_tree_role") != "readonly-implementation-evidence"
            ):
                raise SyncContractError(
                    f"dist manifest source {source_id} has an invalid official Dist boundary"
                )
            artifacts = manifest.get("artifacts")
            if not isinstance(artifacts, dict):
                raise SyncContractError(
                    f"dist manifest source {source_id} artifacts must be an object"
                )
            for artifact_name in ("index", "boot", "script", "stylesheet"):
                artifact = artifacts.get(artifact_name)
                if not isinstance(artifact, dict):
                    raise SyncContractError(
                        f"dist manifest source {source_id} is missing {artifact_name}"
                    )
                artifact_path = str(artifact.get("path") or "").strip()
                digest = str(artifact.get("sha256") or "").strip()
                if not artifact_path or not SHA256_RE.fullmatch(digest):
                    raise SyncContractError(
                        f"dist manifest source {source_id} has an invalid {artifact_name} fingerprint"
                    )
            if authority.get("kind") == "live-dist-executable-bytes":
                font_assets = manifest.get("fontAssets")
                if not isinstance(font_assets, dict) or not font_assets:
                    raise SyncContractError(
                        f"dist manifest source {source_id} fontAssets must be a non-empty object"
                    )
                if any(
                    not str(path).strip() or not SHA256_RE.fullmatch(str(digest))
                    for path, digest in font_assets.items()
                ):
                    raise SyncContractError(
                        f"dist manifest source {source_id} has an invalid font fingerprint"
                    )
            else:
                javascript = manifest.get("javascript")
                if not isinstance(javascript, dict) or not isinstance(
                    javascript.get("workingIndicator"), dict
                ):
                    raise SyncContractError(
                        f"dist manifest source {source_id} is missing generated UI evidence"
                    )
            continue
        if source.get("kind") != "snapshot":
            continue
        source_id = str(source["id"])
        snapshot_path = str(source["snapshot_path"])
        snapshot_root = (repo_root / Path(snapshot_path)).resolve()
        if not snapshot_root.is_dir():
            raise SyncContractError(
                f"snapshot source {source_id} snapshot path does not exist: "
                f"{snapshot_path}"
            )
        for artifact in source["artifacts"]:
            artifact_path = str(artifact["path"])
            artifact_file = (snapshot_root / Path(artifact_path)).resolve()
            try:
                artifact_file.relative_to(snapshot_root)
            except ValueError as error:
                raise SyncContractError(
                    f"snapshot source {source_id} artifact {artifact_path} "
                    "escapes snapshot_path"
                ) from error
            if not artifact_file.is_file():
                raise SyncContractError(
                    f"snapshot source {source_id} artifact path does not exist: "
                    f"{artifact_path}"
                )
            actual_digest = hashlib.sha256(artifact_file.read_bytes()).hexdigest()
            expected_digest = str(artifact["sha256"])
            if actual_digest != expected_digest:
                raise SyncContractError(
                    f"snapshot source {source_id} artifact {artifact_path} sha256 "
                    f"mismatch: expected {expected_digest}, got {actual_digest}"
                )


def validate_registry_contract(
    registry: dict[str, Any], repo_root: Path = ROOT
) -> None:
    """Validate the local owner/schema contract without reading external bytes."""

    if registry.get("version") != 1:
        raise SyncContractError("registry version must be 1")

    sources = _require_list(registry.get("sources"), "sources")
    source_ids: set[str] = set()
    for source in sources:
        if not isinstance(source, dict):
            raise SyncContractError("source entry must be an object")
        source_id = str(source.get("id") or "").strip()
        if not source_id or source_id in source_ids:
            raise SyncContractError(f"source id is missing or duplicated: {source_id!r}")
        source_ids.add(source_id)
        if source.get("kind") not in {
            "git",
            "snapshot",
            "dist-manifest",
            "external-pin",
        }:
            raise SyncContractError(f"source {source_id} has an invalid kind")
        for field in ("source_commit", "candidate_commit", "reviewed_commit"):
            commit = source.get(field)
            if commit is not None and (
                not isinstance(commit, str) or not COMMIT_RE.fullmatch(commit)
            ):
                raise SyncContractError(f"source {source_id} has an invalid {field}")
        if source.get("kind") == "git":
            for field in ("remote", "branch", "reviewed_commit", "compare_ref"):
                if not str(source.get(field) or "").strip():
                    raise SyncContractError(f"git source {source_id} is missing {field}")
            family = str(source.get("family") or "").strip()
            if not family:
                raise SyncContractError(f"git source {source_id} is missing family")
            adoption_status = source.get("adoption_status")
            if adoption_status not in SOURCE_ADOPTION_STATUSES:
                raise SyncContractError(
                    f"git source {source_id} has an invalid adoption_status"
                )
            if adoption_status == "adopted" and not source.get("source_commit"):
                raise SyncContractError(
                    f"adopted git source {source_id} is missing source_commit"
                )
            if adoption_status == "review-only":
                if source.get("source_commit") is not None:
                    raise SyncContractError(
                        f"review-only git source {source_id} must not set source_commit"
                    )
                if not source.get("candidate_commit"):
                    raise SyncContractError(
                        f"review-only git source {source_id} is missing candidate_commit"
                    )
        if source.get("kind") == "snapshot":
            runtime_version = str(source.get("runtime_version") or "").strip()
            if not runtime_version:
                raise SyncContractError(
                    f"snapshot source {source_id} is missing runtime_version"
                )
            if source.get("source_commit") is not None or source.get(
                "reviewed_commit"
            ) is not None:
                raise SyncContractError(
                    f"snapshot source {source_id} must use runtime_version, not a git commit"
                )
            snapshot_path = str(source.get("snapshot_path") or "").strip()
            if not snapshot_path:
                raise SyncContractError(f"snapshot source {source_id} is missing snapshot_path")
            snapshot_relative = Path(snapshot_path)
            if snapshot_relative.is_absolute() or ".." in snapshot_relative.parts:
                raise SyncContractError(
                    f"snapshot source {source_id} has an invalid snapshot_path"
                )
            artifacts = _require_list(
                source.get("artifacts"), f"snapshot source {source_id} artifacts"
            )
            for artifact in artifacts:
                if not isinstance(artifact, dict):
                    raise SyncContractError(
                        f"snapshot source {source_id} artifacts contains an invalid entry"
                    )
                artifact_path = str(artifact.get("path") or "").strip()
                digest = str(artifact.get("sha256") or "").strip()
                if not artifact_path:
                    raise SyncContractError(
                        f"snapshot source {source_id} artifacts contains an invalid path"
                    )
                artifact_relative = Path(artifact_path)
                if artifact_relative.is_absolute() or ".." in artifact_relative.parts:
                    raise SyncContractError(
                        f"snapshot source {source_id} artifact {artifact_path} "
                        "has an invalid path"
                    )
                if not SHA256_RE.fullmatch(digest):
                    raise SyncContractError(
                        f"snapshot source {source_id} artifact {artifact_path} has an invalid sha256"
                    )
        if source.get("kind") == "dist-manifest":
            runtime_version = str(source.get("runtime_version") or "").strip()
            if not runtime_version:
                raise SyncContractError(
                    f"dist manifest source {source_id} is missing runtime_version"
                )
            if any(
                source.get(field) is not None
                for field in (
                    "source_commit",
                    "reviewed_commit",
                    "source_snapshot_commit",
                    "snapshot_path",
                    "artifacts",
                )
            ):
                raise SyncContractError(
                    f"dist manifest source {source_id} cannot retain snapshot or git authority fields"
                )
            manifest_path = str(source.get("manifest_path") or "").strip()
            manifest_relative = Path(manifest_path)
            if (
                not manifest_path
                or manifest_relative.is_absolute()
                or ".." in manifest_relative.parts
            ):
                raise SyncContractError(
                    f"dist manifest source {source_id} has an invalid manifest_path"
                )

    required_capabilities = _require_list(
        registry.get("required_non_ui_capabilities"),
        "required_non_ui_capabilities",
    )
    if any(not isinstance(item, str) or not item.strip() for item in required_capabilities):
        raise SyncContractError("required_non_ui_capabilities contains an invalid id")
    if len(set(required_capabilities)) != len(required_capabilities):
        raise SyncContractError("required_non_ui_capabilities contains duplicate ids")

    _validate_product_data_domains(registry, repo_root)

    domains = _require_list(registry.get("domains"), "domains")
    domain_ids: set[str] = set()
    capability_owners: dict[str, list[str]] = defaultdict(list)
    visible_presentation_owners: dict[str, list[str]] = defaultdict(list)
    sources_by_id = {str(source["id"]): source for source in sources}
    for domain in domains:
        if not isinstance(domain, dict):
            raise SyncContractError("domain entry must be an object")
        domain_id = str(domain.get("id") or "").strip()
        if not domain_id or domain_id in domain_ids:
            raise SyncContractError(f"domain id is missing or duplicated: {domain_id!r}")
        domain_ids.add(domain_id)
        adoption = domain.get("adoption")
        if adoption not in ADOPTION_MODES:
            raise SyncContractError(f"domain {domain_id} has an invalid adoption mode")
        if adoption != "yunbao-product":
            source_id = str(domain.get("source") or "")
            if source_id not in source_ids:
                raise SyncContractError(f"domain {domain_id} has an unknown source")
            source = sources_by_id[source_id]
            if source.get("kind") in {"snapshot", "dist-manifest"}:
                source_version = str(domain.get("source_version") or "").strip()
                if not source_version:
                    raise SyncContractError(
                        f"domain {domain_id} is missing source_version"
                    )
                if domain.get("source_commit") is not None:
                    raise SyncContractError(
                        f"domain {domain_id} must use source_version for versioned Dist source {source_id}"
                    )
                if source_version != str(source.get("runtime_version") or ""):
                    raise SyncContractError(
                        f"domain {domain_id} source_version does not match source {source_id}"
                    )
            else:
                if source.get("kind") == "git" and source.get(
                    "adoption_status"
                ) == "review-only":
                    raise SyncContractError(
                        f"domain {domain_id} cannot use review-only source {source_id}"
                    )
                source_commit = str(domain.get("source_commit") or "")
                if not COMMIT_RE.fullmatch(source_commit):
                    raise SyncContractError(
                        f"domain {domain_id} has an invalid source_commit"
                    )
                if source_commit != str(source.get("source_commit") or ""):
                    raise SyncContractError(
                        f"domain {domain_id} source_commit does not match source {source_id}"
                    )
            _require_list(domain.get("upstream_paths"), f"domain {domain_id} upstream_paths")
        local_owners = _require_list(domain.get("local_owners"), f"domain {domain_id} local_owners")
        if len(set(local_owners)) != len(local_owners):
            raise SyncContractError(f"domain {domain_id} local_owners contains duplicates")
        _require_paths(repo_root, local_owners, f"domain {domain_id} local_owners")
        for owner in local_owners:
            if isinstance(owner, str) and owner.endswith(".tsx"):
                visible_presentation_owners[owner].append(domain_id)
        contract_tests = _require_list(
            domain.get("contract_tests"), f"domain {domain_id} contract_tests"
        )
        for contract_test in contract_tests:
            if not isinstance(contract_test, str) or not re.search(
                r"(?:^|/)(?:test_[^/]+\.py|[^/]+\.test\.(?:ts|tsx))$",
                contract_test,
            ):
                raise SyncContractError(
                    f"domain {domain_id} contract_tests contains a non-executable test path"
                )
        _require_paths(
            repo_root,
            contract_tests,
            f"domain {domain_id} contract_tests",
        )
        domain_source = sources_by_id.get(str(domain.get("source") or ""), {})
        if (
            domain_source.get("family") == "clutch"
            and domain_source.get("adoption_status") == "adopted"
        ):
            _require_list(domain.get("covered_contracts"), f"domain {domain_id} covered_contracts")
            for capability_id in _require_list(
                domain.get("capability_ids"), f"domain {domain_id} capability_ids"
            ):
                if capability_id not in required_capabilities:
                    raise SyncContractError(
                        f"domain {domain_id} has unknown capability id: {capability_id}"
                    )
                capability_owners[str(capability_id)].append(domain_id)

    duplicated_visible_owners = {
        owner: owners
        for owner, owners in visible_presentation_owners.items()
        if len(owners) != 1
    }
    if duplicated_visible_owners:
        raise SyncContractError(
            "visible presentation owner is assigned to multiple sync domains: "
            f"{duplicated_visible_owners}"
        )

    missing_or_duplicated = {
        capability_id: capability_owners.get(capability_id, [])
        for capability_id in required_capabilities
        if len(capability_owners.get(capability_id, [])) != 1
    }
    if missing_or_duplicated:
        raise SyncContractError(
            "required_non_ui_capabilities must be covered exactly once: "
            f"{missing_or_duplicated}"
        )

    exclusions = _require_list(registry.get("ui_exclusions"), "ui_exclusions")
    source_families = {
        str(source.get("family") or "")
        for source in sources
        if str(source.get("family") or "")
    }
    clutch_exclusion_patterns: list[str] = []
    for exclusion in exclusions:
        if not isinstance(exclusion, dict):
            raise SyncContractError("ui_exclusions contains an invalid entry")
        source_id = str(exclusion.get("source") or "")
        source_family = str(exclusion.get("source_family") or "")
        if not source_id and not source_family:
            raise SyncContractError(
                "ui_exclusions must name source or source_family"
            )
        if source_id and source_id not in source_ids:
            raise SyncContractError(f"ui_exclusions has an unknown source: {source_id}")
        if source_family and source_family not in source_families:
            raise SyncContractError(
                f"ui_exclusions has an unknown source_family: {source_family}"
            )
        if exclusion.get("policy") != "proposal-only-never-auto-adopt":
            raise SyncContractError("ui_exclusions must be proposal-only-never-auto-adopt")
        paths = _require_list(exclusion.get("paths"), "ui_exclusions paths")
        excluded_family = source_family or str(
            sources_by_id.get(source_id, {}).get("family") or ""
        )
        if excluded_family == "clutch":
            clutch_exclusion_patterns.extend(str(path) for path in paths)
    for required_ui_path in (
        "apps/desktop/src/components/ChatFeed.tsx",
        "apps/desktop/src/index.css",
    ):
        if not any(
            fnmatch.fnmatchcase(required_ui_path, pattern)
            for pattern in clutch_exclusion_patterns
        ):
            raise SyncContractError(
                f"Clutch UI exclusion does not cover {required_ui_path}"
            )

    local_ui_contract = registry.get("local_ui_contract")
    if not isinstance(local_ui_contract, dict):
        raise SyncContractError("local_ui_contract must be an object")
    for field in ("manifest", "active_graph_guard", "design_guard", "runtime_adapter"):
        value = str(local_ui_contract.get(field) or "").strip()
        if not value or not (repo_root / value).exists():
            raise SyncContractError(
                f"local_ui_contract {field} path does not exist: {value}"
            )
    if local_ui_contract["runtime_adapter"] != registry.get("owner_slots", {}).get(
        "runtime_adapter"
    ):
        raise SyncContractError(
            "local_ui_contract runtime_adapter must match the sole runtime adapter owner"
        )
    forbidden_upstream_imports = _require_list(
        local_ui_contract.get("forbidden_upstream_imports"),
        "local_ui_contract forbidden_upstream_imports",
    )
    if any(
        not isinstance(pattern, str) or not pattern.strip()
        for pattern in forbidden_upstream_imports
    ):
        raise SyncContractError(
            "local_ui_contract forbidden_upstream_imports contains an invalid pattern"
        )
    component_root = repo_root / "apps/desktop/src/components"
    for owner_path in sorted(component_root.rglob("*")):
        if owner_path.suffix not in {".ts", ".tsx", ".js", ".jsx"}:
            continue
        forbidden_imports = find_direct_upstream_ui_imports(
            owner_path.read_text(encoding="utf-8"),
            forbidden_upstream_imports,
        )
        if forbidden_imports:
            owner = owner_path.relative_to(repo_root).as_posix()
            raise SyncContractError(
                f"presentation module {owner} directly imports upstream UI: "
                f"{forbidden_imports}"
            )

    known_gaps = registry.get("known_contract_gaps")
    if not isinstance(known_gaps, list):
        raise SyncContractError("known_contract_gaps must be a list")
    if known_gaps:
        visual = next(
            (domain for domain in domains if domain.get("id") == "message-visual-system"),
            None,
        )
        if not isinstance(visual, dict) or visual.get("ui_policy") != (
            "local-freeze-reopened-by-user-gate"
        ):
            raise SyncContractError(
                "known_contract_gaps require local-freeze-reopened-by-user-gate"
            )

    slots = registry.get("owner_slots")
    if not isinstance(slots, dict) or not slots:
        raise SyncContractError("owner_slots must be a non-empty object")
    for slot, owner in slots.items():
        if not isinstance(slot, str) or not isinstance(owner, str) or not owner:
            raise SyncContractError("owner_slots contains an invalid entry")
        if not (repo_root / owner).exists():
            raise SyncContractError(f"owner slot {slot} path does not exist: {owner}")

    routes = registry.get("presentation_routes")
    if not isinstance(routes, dict) or not routes:
        raise SyncContractError("presentation_routes must be a non-empty object")
    presentation_owners = {
        str(route.get("owner") or "")
        for route in routes.values()
        if isinstance(route, dict)
    }
    if "" in presentation_owners:
        raise SyncContractError("presentation_routes contains an invalid owner")
    for owner in sorted(presentation_owners):
        owner_path = repo_root / owner
        if not owner_path.exists():
            raise SyncContractError(f"presentation owner path does not exist: {owner}")
        forbidden = find_forbidden_ui_runtime_imports(
            owner_path.read_text(encoding="utf-8")
        )
        if forbidden:
            raise SyncContractError(
                f"presentation owner {owner} imports Clutch runtime symbols: {forbidden}"
            )
def validate_registry(registry: dict[str, Any], repo_root: Path = ROOT) -> None:
    """Validate local contract shape first, then fail closed on external bytes."""

    validate_registry_contract(registry, repo_root)
    verify_snapshot_artifacts(registry, repo_root)


def load_registry(path: Path = DEFAULT_REGISTRY) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise SyncContractError("registry root must be an object")
    return payload


def classify_changed_paths(
    registry: dict[str, Any], changed_paths: Iterable[str], source_id: str | None = None
) -> dict[str, Any]:
    """Bucket upstream paths without choosing or applying a merge strategy."""

    selected_source_family = ""
    if source_id is not None:
        selected_source_family = str(_source(registry, source_id).get("family") or "")
    sources_by_id = {
        str(source["id"]): source
        for source in registry.get("sources", [])
        if isinstance(source, dict) and source.get("id")
    }
    buckets: dict[str, dict[str, list[str]]] = {
        "inherit-contract": defaultdict(list),
        "adapt-contract": defaultdict(list),
    }
    ui_proposal_only: list[str] = []
    unmatched: list[str] = []
    for path in sorted(set(changed_paths)):
        excluded = any(
            (
                source_id is None
                or exclusion.get("source") == source_id
                or (
                    selected_source_family
                    and exclusion.get("source_family") == selected_source_family
                )
            )
            and exclusion.get("policy") == "proposal-only-never-auto-adopt"
            and any(
                fnmatch.fnmatchcase(path, pattern)
                for pattern in exclusion.get("paths", [])
            )
            for exclusion in registry.get("ui_exclusions", [])
        )
        if excluded:
            ui_proposal_only.append(path)
            continue
        matched = False
        for domain in registry.get("domains", []):
            if source_id is not None:
                domain_source_id = str(domain.get("source") or "")
                domain_source_family = str(
                    sources_by_id.get(domain_source_id, {}).get("family") or ""
                )
                if (
                    domain_source_id != source_id
                    and (
                        not selected_source_family
                        or domain_source_family != selected_source_family
                    )
                ):
                    continue
            adoption = domain.get("adoption")
            if adoption not in buckets:
                continue
            patterns = domain.get("upstream_paths", [])
            if any(fnmatch.fnmatchcase(path, pattern) for pattern in patterns):
                buckets[adoption][str(domain["id"])].append(path)
                matched = True
        if not matched:
            unmatched.append(path)
    return {
        "inherit-contract": dict(buckets["inherit-contract"]),
        "adapt-contract": dict(buckets["adapt-contract"]),
        "ui-proposal-only": ui_proposal_only,
        "unmatched": unmatched,
    }


def assert_no_unmatched(report: dict[str, Any]) -> None:
    unmatched = report.get("unmatched", [])
    if unmatched:
        raise SyncContractError(
            f"UNMATCHED upstream paths fail review closed: {', '.join(unmatched)}"
        )


def _git(repo_root: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", *args],
        cwd=repo_root,
        text=True,
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        raise SyncContractError(result.stderr.strip() or "git command failed")
    return result.stdout.strip()


def _source(registry: dict[str, Any], source_id: str) -> dict[str, Any]:
    for source in registry["sources"]:
        if source.get("id") == source_id:
            return source
    raise SyncContractError(f"unknown source: {source_id}")


def _source_patterns(registry: dict[str, Any], source_id: str) -> list[str]:
    patterns: list[str] = []
    for domain in registry["domains"]:
        if domain.get("source") == source_id:
            patterns.extend(str(path) for path in domain.get("upstream_paths", []))
    return sorted(set(patterns))


def _print_bucket(label: str, bucket: dict[str, list[str]]) -> None:
    print(f"{label}: {sum(len(paths) for paths in bucket.values())}")
    for domain_id, paths in sorted(bucket.items()):
        print(f"  {domain_id}")
        for path in paths:
            print(f"    {path}")


def _source_revision_summaries(registry: dict[str, Any]) -> list[str]:
    """Describe adopted and reviewed git revisions without conflating them."""

    revisions: dict[str, dict[str, list[str]]] = defaultdict(
        lambda: {"adopted": [], "candidate": [], "reviewed": []}
    )
    for source in registry["sources"]:
        if source.get("kind") != "git":
            continue
        family = str(source.get("family") or "").strip()
        if not family:
            continue
        status = source.get("adoption_status")
        if status == "adopted":
            revisions[family]["adopted"].append(str(source["source_commit"])[:12])
        if status == "review-only":
            revisions[family]["candidate"].append(str(source["candidate_commit"])[:12])
            revisions[family]["reviewed"].append(str(source["reviewed_commit"])[:12])
    summaries: list[str] = []
    for family, values in sorted(revisions.items()):
        fields = [
            f"{label}={','.join(dict.fromkeys(values[label]))}"
            for label in ("adopted", "candidate", "reviewed")
            if values[label]
        ]
        summaries.append(f"{family}: {' '.join(fields)}")
    return summaries


def report_source(registry: dict[str, Any], source_id: str, repo_root: Path) -> None:
    source = _source(registry, source_id)
    if source["kind"] != "git":
        pin = (
            f"version {source['runtime_version']}"
            if source["kind"] in {"snapshot", "dist-manifest"}
            else str(source.get("reviewed_commit") or source.get("source_commit"))
        )
        print(
            f"{source_id}: pinned {pin} "
            "(refresh through an isolated source audit; no automatic merge)"
        )
        return
    base = str(source["reviewed_commit"])
    target = str(source["compare_ref"])
    output = _git(repo_root, "diff", "--name-only", f"{base}..{target}")
    changed = [line for line in output.splitlines() if line]
    report = classify_changed_paths(registry, changed, source_id)
    print(f"source: {source_id} {base[:12]}..{target}")
    _print_bucket("INHERIT-CONTRACT review", report["inherit-contract"])
    _print_bucket("ADAPT-CONTRACT review", report["adapt-contract"])
    print(f"UI-PROPOSAL-ONLY: {len(report['ui-proposal-only'])}")
    for path in report["ui-proposal-only"]:
        print(f"  {path}")
    print(f"UNMATCHED review: {len(report['unmatched'])}")
    for path in report["unmatched"]:
        print(f"  {path}")
    assert_no_unmatched(report)


def remote_head(source: dict[str, Any], repo_root: Path) -> tuple[str, str]:
    if source.get("kind") != "git":
        raise SyncContractError(
            f"remote check requires a git source: {source.get('id', '<unknown>')}"
        )
    remote = str(source["remote"])
    branch = str(source["branch"])
    output = _git(repo_root, "ls-remote", "--heads", remote, branch)
    fields = output.split()
    if len(fields) < 2:
        raise SyncContractError(f"remote branch not found: {remote}/{branch}")
    current = fields[0]
    local = _git(repo_root, "rev-parse", str(source["compare_ref"]))
    return current, local


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--registry", type=Path, default=DEFAULT_REGISTRY)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--source")
    parser.add_argument("--remote-check", action="store_true")
    args = parser.parse_args(argv)
    try:
        registry = load_registry(args.registry)
        validate_registry_contract(registry, ROOT)
        if args.source and args.remote_check:
            source = _source(registry, args.source)
            if source.get("kind") != "git":
                raise SyncContractError(
                    f"remote check requires a git source: {source.get('id', '<unknown>')}"
                )
        verify_snapshot_artifacts(registry, ROOT)
        if args.check:
            counts = {
                mode: sum(1 for domain in registry["domains"] if domain["adoption"] == mode)
                for mode in sorted(ADOPTION_MODES)
            }
            summary = " ".join(f"{mode}={count}" for mode, count in counts.items())
            print(f"upstream message sync contract: valid ({summary})")
            product_domains = registry["product_data_domains"]
            product_open = sum(
                1 for domain in product_domains if domain.get("status") == "open"
            )
            print(
                f"product-data={len(product_domains)} "
                f"product-data-open={product_open}"
            )
            for source_summary in _source_revision_summaries(registry):
                print(source_summary)
        if args.source:
            source = _source(registry, args.source)
            if args.remote_check:
                current, local = remote_head(source, ROOT)
                state = "current" if current == local else "stale-local-ref"
                print(f"remote head: {current} local ref: {local} ({state})")
            report_source(registry, args.source, ROOT)
        if not args.check and not args.source:
            parser.error("choose --check and/or --source")
    except (OSError, ValueError, json.JSONDecodeError, SyncContractError) as exc:
        print(f"upstream message sync contract: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
