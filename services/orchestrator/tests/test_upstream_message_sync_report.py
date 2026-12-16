from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "scripts/upstream_message_sync_report.py"
REGISTRY = ROOT / "docs/upstream-message-sync.v1.json"


def _load_report_module():
    spec = importlib.util.spec_from_file_location(
        "upstream_message_sync_report", SCRIPT
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_repository_upstream_message_contract_shape_is_machine_validated() -> None:
    module = _load_report_module()
    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))

    module.validate_registry_contract(registry, ROOT)


def test_g2_official_dist_abi_is_version_pinned_without_a_fake_git_commit() -> None:
    module = _load_report_module()
    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))

    source = next(
        source
        for source in registry["sources"]
        if source["id"] == "kimi-web-2.4.0-reference"
    )
    assert source["kind"] == "dist-manifest"
    assert source["runtime_version"] == "2.4.0"
    assert "source_commit" not in source
    assert source["manifest_path"] == (
        "apps/desktop/src/uiContract/directDistPresentationAbi.generated.json"
    )
    assert source["presentation_authority"] == "official-versioned-dist-web"
    assert source["conflict_rule"] == "direct-dist-web-wins"
    assert source["source_tree_role"] == "readonly-implementation-evidence"
    assert "snapshot_path" not in source
    assert "artifacts" not in source

    domains = [
        domain
        for domain in registry["domains"]
        if domain.get("source") == source["id"]
    ]
    assert domains
    assert all(domain.get("source_version") == "2.4.0" for domain in domains)
    assert all("source_commit" not in domain for domain in domains)
    module.validate_registry_contract(registry, ROOT)


def test_changed_upstream_paths_are_classified_by_adoption_mode() -> None:
    module = _load_report_module()
    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))

    module.validate_registry_contract(registry, ROOT)
    report = module.classify_changed_paths(
        registry,
        [
            "services/orchestrator/src/chat_runner.py",
            "apps/desktop/src/components/ChatFeed.tsx",
            "README.md",
        ],
    )

    assert report["inherit-contract"] == {
        "runtime-state-tools": ["services/orchestrator/src/chat_runner.py"]
    }
    assert report["adapt-contract"] == {}
    assert report["ui-proposal-only"] == ["apps/desktop/src/components/ChatFeed.tsx"]
    assert report["unmatched"] == ["README.md"]


def test_adopted_domain_without_contract_test_is_rejected() -> None:
    module = _load_report_module()
    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))
    runtime = next(
        domain
        for domain in registry["domains"]
        if domain["id"] == "runtime-state-tools"
    )
    runtime["contract_tests"] = []

    try:
        module.validate_registry(registry, ROOT)
    except module.SyncContractError as exc:
        assert "contract_tests" in str(exc)
    else:
        raise AssertionError("missing contract test must fail the upstream sync gate")


def test_checked_in_registry_keeps_one_owner_per_message_slot() -> None:
    module = _load_report_module()
    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))

    module.validate_registry_contract(registry, ROOT)
    slots = registry["owner_slots"]
    required_slots = {
        "backend_semantic_blocks",
        "backend_wire_compatibility",
        "canonical_block_contract",
        "canonical_block_route",
        "runtime_adapter",
        "runtime_decoder",
        "canonical_state",
        "chat_identity",
        "timeline_projection",
        "conversation_edit_projection",
        "conversation_undo_command",
        "conversation_undo_runtime",
        "dock",
        "scroll",
        "detail_track",
        "detail_target",
        "command_activity_projection",
        "command_activity_policy",
        "command_runtime_commands",
        "command_output_target",
        "socket",
        "surface_manifest",
        "tool_renderer_registry",
    }
    assert required_slots <= set(slots)
    assert all(isinstance(owner, str) and owner for owner in slots.values())
    assert slots["backend_semantic_blocks"] == (
        "services/orchestrator/src/chat_message_blocks.py"
    )
    assert slots["backend_wire_compatibility"] == (
        "services/orchestrator/src/chat_ws_events.py"
    )
    assert slots["canonical_block_contract"] == (
        "packages/shared-types/src/yunbaoRunSnapshot.ts"
    )
    assert slots["runtime_decoder"] == (
        "apps/desktop/src/services/clutchRuntimeDecoder.ts"
    )
    assert slots["canonical_state"] == (
        "apps/desktop/src/services/yunbaoRunSnapshotReducer.ts"
    )
    assert slots["canonical_block_route"] == (
        "apps/desktop/src/components/chat/canonicalBlockRoute.ts"
    )
    assert slots["tool_renderer_registry"] == (
        "apps/desktop/src/components/toolRenderers/toolRegistry.ts"
    )
    assert slots["surface_manifest"] == (
        "apps/desktop/src/uiContract/productSurfaceManifest.ts"
    )
    assert slots["conversation_edit_projection"] == (
        "apps/desktop/src/components/chatFeedProjection.ts"
    )
    assert slots["conversation_undo_command"] == (
        "apps/desktop/src/services/yunbaoRuntimeCommands.ts"
    )
    assert slots["conversation_undo_runtime"] == (
        "services/orchestrator/src/chat_turn_edit.py"
    )
    assert slots["command_activity_projection"] == (
        "apps/desktop/src/components/chatFeedProjection.ts"
    )
    assert slots["command_activity_policy"] == (
        "apps/desktop/src/services/commandActivityRuntime.ts"
    )
    assert slots["command_runtime_commands"] == (
        "apps/desktop/src/services/clutchYunbaoRuntimePort.ts"
    )
    assert slots["command_output_target"] == (
        "apps/desktop/src/services/chatOutputTarget.ts"
    )


def test_full_verify_runs_upstream_message_contract_gate() -> None:
    verify = (ROOT / "scripts/verify.sh").read_text(encoding="utf-8")

    assert "python3 scripts/upstream_message_sync_report.py --check" in verify


def test_remote_check_rejects_non_git_sources_cleanly() -> None:
    result = subprocess.run(
        [
            sys.executable,
            str(SCRIPT),
            "--source",
            "kimi-web-2.4.0-reference",
            "--remote-check",
        ],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode == 1
    assert "remote check requires a git source" in result.stderr
    assert "Traceback" not in result.stderr
