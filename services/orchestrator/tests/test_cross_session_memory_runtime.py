"""Explicit cross-session preferences coexist with Yunbao's long-term memory."""

from __future__ import annotations

import json


def test_explicit_preferences_are_a_separate_prompt_layer(
    tmp_path, monkeypatch
) -> None:
    from src.agent_prompt import compose_agent_prompt_assembly
    from src.cross_session_memory import add_entry
    from src.preferences_storage import save_cross_session_memory_enabled

    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path / "preferences"))
    monkeypatch.setattr(
        "src.user_memory.injection_text",
        lambda: "YUNBAO_LONG_TERM_PROFILE",
    )
    monkeypatch.setattr("src.workspace.get_workspace_for_run", lambda _run_id: None)
    save_cross_session_memory_enabled(True)
    add_entry("Commit messages should be written in Chinese")

    assembly = compose_agent_prompt_assembly(
        {
            "name": "云宝助手",
            "agentType": "clutch",
            "builtin": True,
            "markdownDoc": "Follow the protocol.",
        },
        model_name="Test",
        model_api="test",
        run_id="run-memory",
    )
    layers = {layer.name: layer.content for layer in assembly.layers}

    assert "YUNBAO_LONG_TERM_PROFILE" in layers["long_term_memory"]
    assert "Commit messages should be written in Chinese" in layers[
        "explicit_preferences"
    ]


def test_remember_preference_is_toggle_guarded_and_deduplicated(
    tmp_path, monkeypatch
) -> None:
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool, list_builtin_tools
    from src.cross_session_memory import list_entries
    from src.preferences_storage import save_cross_session_memory_enabled

    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path / "preferences"))

    save_cross_session_memory_enabled(False)
    assert "remember_preference" not in {
        tool["name"] for tool in list_builtin_tools()
    }
    disabled = execute_builtin_tool(
        "remember_preference", {"text": "Use pytest for tests"}
    )
    assert disabled.startswith("Error executing tool:")

    save_cross_session_memory_enabled(True)
    assert "remember_preference" in {
        tool["name"] for tool in list_builtin_tools()
    }
    token = bind_bg_job_context({"run_id": "run-memory"})
    try:
        first = json.loads(
            execute_builtin_tool(
                "remember_preference", {"text": "Use pytest for tests"}
            )
        )
        second = json.loads(
            execute_builtin_tool(
                "remember_preference", {"text": "  Use pytest for tests  "}
            )
        )
    finally:
        release_bg_job_context(token)

    assert first["ok"] is True
    assert second["ok"] is True
    assert second["deduplicated"] is True
    assert len(list_entries()) == 1
    assert list_entries()[0]["source_run_id"] == "run-memory"


def test_explicit_memory_never_silently_evicts_older_entries(
    tmp_path, monkeypatch
) -> None:
    from src.cross_session_memory import add_entry, list_entries

    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path / "storage"))
    for index in range(70):
        add_entry(f"Explicit preference {index}", source_run_id=f"run-{index}")

    entries = list_entries()

    assert len(entries) == 70
    assert entries[0]["text"] == "Explicit preference 0"
    assert entries[-1]["text"] == "Explicit preference 69"
