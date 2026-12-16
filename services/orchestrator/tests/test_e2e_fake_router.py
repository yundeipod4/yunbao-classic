from __future__ import annotations

from unittest.mock import Mock


def test_e2e_fake_router_can_request_a_risky_tool_for_runtime_gates(
    monkeypatch,
) -> None:
    from src import models_config

    monkeypatch.setenv("CLUTCH_E2E_FAKE_LLM", "1")
    monkeypatch.setattr(models_config, "_E2E_ROUTER", None)
    router = models_config.get_router()
    result = router.chat(
        [{"role": "user", "content": "[E2E_RUN_COMMAND]"}],
        tools=[
            {
                "type": "function",
                "function": {
                    "name": "clutch-tools__run_command",
                    "parameters": {"type": "object"},
                },
            }
        ],
    )

    assert result["tool_calls"][0]["function"]["name"] == "clutch-tools__run_command"
    assert "runtime-tool-ok" in result["tool_calls"][0]["function"]["arguments"]


def test_e2e_fake_router_can_hold_a_real_working_state_for_visual_gates(
    monkeypatch,
) -> None:
    from src import models_config

    sleep = Mock()
    monkeypatch.setenv("CLUTCH_E2E_FAKE_LLM", "1")
    monkeypatch.setattr(models_config, "_E2E_ROUTER", None)
    monkeypatch.setattr(models_config.time, "sleep", sleep)
    router = models_config.get_router()

    result = router.chat(
        [{"role": "user", "content": "[E2E_WORKING_DELAY] keep the live state visible"}],
    )

    sleep.assert_called_once_with(1.5)
    assert result == "Echo: [E2E_WORKING_DELAY] keep the live state visible"
