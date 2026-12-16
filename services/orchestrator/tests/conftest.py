"""Shared pytest fixtures — isolate module-level run/workspace state."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from types import SimpleNamespace

import pytest


# Test modules import ``src.main`` during collection, before any fixture can run.
# Establish an isolated root at conftest import time so those module-level stores
# can never bind to the user's ``yunbao-workstation-dev`` directory.
_SESSION_STORAGE = tempfile.TemporaryDirectory(prefix="yunbao-orchestrator-pytest-")
_SESSION_STORAGE_ROOT = Path(_SESSION_STORAGE.name)
os.environ["YUNBAO_STORAGE_DIR"] = str(_SESSION_STORAGE_ROOT)
os.environ["CLUTCH_STORAGE_DIR"] = str(_SESSION_STORAGE_ROOT)
# The modern variables take precedence over their legacy aliases. Never inherit
# a developer's opt-in during collection, before autouse fixtures are active.
os.environ.pop("YUNBAO_USE_KEYCHAIN", None)
os.environ.pop("YUNBAO_KEYCHAIN_ACL", None)
os.environ["CLUTCH_USE_KEYCHAIN"] = "0"
os.environ["CLUTCH_KEYCHAIN_ACL"] = "0"


@pytest.fixture(autouse=True)
def isolate_platform_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.credentials import keychain_store

    def unmocked_access(*args, **kwargs):
        pytest.fail("Test tried to access an OS credential store. Supply a test double.")

    # Patch this module only. A fake keyring alone misses macOS native calls.
    monkeypatch.setattr(keychain_store, "_keyring", unmocked_access)
    monkeypatch.setattr(keychain_store, "subprocess", SimpleNamespace(run=unmocked_access))


@pytest.fixture(autouse=True)
def isolate_orchestrator_globals(
    tmp_path, monkeypatch: pytest.MonkeyPatch, isolate_platform_credentials
) -> None:
    monkeypatch.setenv("YUNBAO_STORAGE_DIR", str(tmp_path))
    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path))
    monkeypatch.setenv("CLUTCH_RUN_HISTORY_DIR", str(tmp_path))
    monkeypatch.setenv("CLUTCH_USE_KEYCHAIN", "0")
    monkeypatch.setenv("CLUTCH_E2E_FAKE_LLM", "1")

    from src.main import _run_sessions, _run_states
    from src.mcp_pending import _approved_keys, _pending
    from src.workspace import clear_workspace_for_tests
    from src.shell_session import get_shell_session_manager
    from src.task_notes_service import resume_note_updates

    from src.bg_jobs import resume_job_admission

    # Each test is a fresh service lifetime, including clients without lifespan.
    resume_job_admission()
    resume_note_updates()

    # App lifespan starts best-effort catalog/bundle refreshes.  Their worker
    # threads cannot be cancelled once urllib is reading, so a unit-test client
    # must never inherit real network I/O or wait for it during loop shutdown.
    monkeypatch.setattr("src.llm.context_usage.refresh_models_dev", lambda: None)
    monkeypatch.setattr(
        "src.cli_agent_config.prefetch_cc_switch_cli_bundle",
        lambda: {"ok": False, "message": "disabled in pytest"},
    )

    def clean_sessions():
        manager = get_shell_session_manager()
        with manager._lock:
            run_ids = list(manager._sessions.keys())
        for run_id in run_ids:
            try:
                manager.release(run_id)
            except Exception:
                pass

    if os.environ.get("CLUTCH_E2E_SANDBOX") and os.environ.get("CLUTCH_E2E_SKIP_ONBOARDING") == "1":
        from src.preferences_storage import save_onboarding_completed

        save_onboarding_completed()
    clear_workspace_for_tests()
    clean_sessions()
    _run_states.clear()
    _run_sessions.clear()
    _pending.clear()
    _approved_keys.clear()
    yield
    clear_workspace_for_tests()
    clean_sessions()
    _run_states.clear()
    _run_sessions.clear()
    _pending.clear()
    _approved_keys.clear()


@pytest.fixture
def task_note_material():
    """Frozen selection of the existing shared contract, not a second fixture schema."""
    import json
    from pathlib import Path

    fixture = Path(__file__).resolve().parents[3] / "packages/shared-types/fixtures/task-notes.json"
    document = json.loads(fixture.read_text(encoding="utf-8"))["document"]
    return {"kind": "task_note_selection", "selection": {
        "selection_id": "selection-one",
        "source": {"kind": "live", "run_id": document["run_id"],
                   "document_id": document["id"], "revision": document["revision"]},
        "selected_at": "2026-09-09T01:00:00Z",
        "entries": document["entries"][:1],
    }}


@pytest.fixture(autouse=True)
def mock_route_engine_for_workflow_tests(monkeypatch: pytest.MonkeyPatch, request: pytest.FixtureRequest) -> None:
    if request.node.get_closest_marker("real_route_engine"):
        return

    def fake_route_engine(
        agent_name: str,
        prompt: str,
        system_prompt: str | None = None,
        history: list[dict[str, str]] | None = None,
        *,
        source: str = "flow",
        **_kwargs,
    ):
        from src.engine_router import EngineResult

        if os.environ.get("CLUTCH_E2E_FAKE_LLM") == "1" and source in {"plain_chat", "flow_refine"}:
            from src.models_config import get_router

            router = get_router()
            model = router.get_active_model()
            chat_history = list(history or [])
            if not chat_history:
                chat_history = [{"role": "user", "content": prompt}]
            output = router.chat(chat_history)
            return EngineResult(engine=model.name, output=output, logs=["[ROUTER] mocked"])

        return EngineResult(
            engine=f"Mock ({agent_name})",
            output=f"Mocked output for: {prompt[:120]}",
            logs=["[ROUTER] mocked"],
        )

    monkeypatch.setattr("src.engine_router.route_engine", fake_route_engine)
