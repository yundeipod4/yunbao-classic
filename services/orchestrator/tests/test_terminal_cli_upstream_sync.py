"""Clutch v1.3 terminal CLI support must stay connected across every layer."""

from __future__ import annotations

from pathlib import Path

import pytest


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("cursor-agent", "cursor-cli"),
        ("Z.AI ZCode CLI", "zcode-cli"),
        ("qodercli", "qoder-cli"),
        ("Baidu Comate", "comate-cli"),
        ("Devin CLI", "devin-cli"),
        ("GitHub Copilot CLI", "copilot-cli"),
        ("trae-agent", "trae-cli"),
    ],
)
def test_upstream_terminal_cli_aliases_are_valid_agent_types(
    raw: str,
    expected: str,
) -> None:
    from src.agent_type import validate_agent_type

    assert validate_agent_type(raw) == expected


def test_headless_capable_upstream_clis_have_safe_routing_configs() -> None:
    from src.engine_router import CLI_ROUTING_CONFIGS

    expected = {
        "zcode-cli": ("zcode", ["--json", "--mode", "yolo"], "history_only"),
        "qoder-cli": ("qodercli", ["--dangerously-skip-permissions"], "separate"),
        "devin-cli": ("devin", ["--permission-mode", "dangerous"], "separate"),
        "copilot-cli": ("copilot", [], "none"),
        "trae-cli": ("traecli", ["--yolo"], "separate"),
    }
    for agent_type, (binary, args, mode) in expected.items():
        config = CLI_ROUTING_CONFIGS[agent_type]
        assert config["binary_name"] == binary
        assert config["extra_args"] == args
        assert config["conversation_mode"] == mode

    assert CLI_ROUTING_CONFIGS["zcode-cli"]["supports_append_system_prompt"] is False
    assert CLI_ROUTING_CONFIGS["copilot-cli"]["prepend_system_prompt"] is True


def test_terminal_catalog_tool_probe_and_pty_maps_cover_upstream_clis() -> None:
    from src.interactive_pty_runtime import CLI_BINARY_MAP, _binary_for_agent_type
    from src.terminal_cli_catalog import CLI_TO_DISPLAY, DISPLAY_TO_CLI
    from src.tools_status import CLI_CANDIDATES, RECOMMENDED_CLI_IDS, _CLI_EXTRA_BIN_DIRS

    expected = {
        "zcode-cli": ("ZCode", "zcode"),
        "qoder-cli": ("Qoder", "qodercli"),
        "comate-cli": ("Baidu Comate", "comate"),
        "devin-cli": ("Devin", "devin"),
        "copilot-cli": ("GitHub Copilot", "copilot"),
        "trae-cli": ("Trae", "traecli"),
        "grok-cli": ("Grok", "grok"),
    }
    candidates = {item["id"]: item for item in CLI_CANDIDATES}
    for agent_type, (display, binary) in expected.items():
        assert CLI_TO_DISPLAY[agent_type] == display
        assert DISPLAY_TO_CLI[display] == agent_type
        assert CLI_BINARY_MAP[agent_type] == binary
        assert _binary_for_agent_type(agent_type) == binary
        assert candidates[agent_type]["binary"] == binary

    assert {
        "zcode-cli",
        "qoder-cli",
        "comate-cli",
        "devin-cli",
        "copilot-cli",
        "trae-cli",
    }.issubset(RECOMMENDED_CLI_IDS)
    search_dirs = {str(path) for path in _CLI_EXTRA_BIN_DIRS}
    assert str(Path.home() / ".qoder" / "bin") in search_dirs
    assert str(Path.home() / ".comate" / "bin") in search_dirs


def test_zcode_adapter_never_uses_clutch_session_ids_or_append_prompt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.adapters.zcode_cli_adapter import chat_zcode_cli

    captured: dict[str, object] = {}

    def fake_generic(prompt: str, **kwargs: object) -> str:
        captured.update({"prompt": prompt, **kwargs})
        return "ok"

    monkeypatch.setattr("src.adapters.cli_adapter.chat_generic_cli", fake_generic)

    result = chat_zcode_cli(
        "inspect",
        system_prompt="Follow project rules.",
        session_id="clutch-uuid",
    )

    assert result == "ok"
    assert captured["binary"] == "zcode"
    assert captured["conversation_mode"] == "history_only"
    assert captured["extra_args"] == ["--json", "--mode", "yolo"]
    assert captured["supports_append_system_prompt"] is False
    assert captured["prompt_flag"] == "-p"
