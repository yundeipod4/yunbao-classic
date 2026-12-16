"""Grok CLI must be a first-class optional runtime, not a display-only entry."""

from __future__ import annotations


def test_grok_cli_is_detectable_and_routable() -> None:
    from src.engine_router import CLI_ROUTING_CONFIGS
    from src.tools_status import CLI_CANDIDATES, resolve_agent_type_for_tool

    assert "grok-cli" in {item["id"] for item in CLI_CANDIDATES}
    assert CLI_ROUTING_CONFIGS["grok-cli"]["binary_name"] == "grok"
    assert resolve_agent_type_for_tool("grok-cli") == "grok-cli"
    assert resolve_agent_type_for_tool("grok") == "grok-cli"


def test_grok_adapter_uses_noninteractive_prompt(monkeypatch) -> None:
    from src.adapters.grok_cli_adapter import chat_grok_cli

    captured: dict[str, object] = {}

    def fake_generic(prompt: str, **kwargs: object) -> str:
        captured.update({"prompt": prompt, **kwargs})
        return "ok"

    monkeypatch.setattr(
        "src.adapters.grok_cli_adapter.chat_generic_cli",
        fake_generic,
    )

    assert chat_grok_cli("hello", cwd="/tmp") == "ok"
    assert captured["binary"] == "grok"
    assert captured["prompt_flag"] == "-p"
