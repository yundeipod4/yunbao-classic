"""Claude Code credential bootstrap tests."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from src.credentials import claude_code
from src.llm import LLMProviderRouter


@pytest.fixture(autouse=True)
def reset_claude_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(claude_code, "_CLAUDE_SETTINGS", Path("/nonexistent/settings.json"))
    monkeypatch.setattr(claude_code, "_CC_SWITCH_DIR", Path("/nonexistent/.cc-switch"))
    # Unset env vars that would shadow file-based settings in tests
    for key in ("CLUTCH_ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"):
        monkeypatch.delenv(key, raising=False)


def test_resolve_anthropic_from_claude_settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = tmp_path / "settings.json"
    settings.write_text(
        json.dumps({"env": {"ANTHROPIC_AUTH_TOKEN": "sk-test-token"}}),
        encoding="utf-8",
    )
    monkeypatch.setattr(claude_code, "_CLAUDE_SETTINGS", settings)

    key, source = claude_code.resolve_anthropic_api_key()
    assert key == "sk-test-token"
    assert source == "claude_code_settings"


def test_bootstrap_sets_claude_active_model(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = tmp_path / "settings.json"
    settings.write_text(
        json.dumps(
            {
                "env": {
                    "ANTHROPIC_AUTH_TOKEN": "sk-test-token",
                    "ANTHROPIC_BASE_URL": "https://api.anthropic.com",
                    "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME": "agnes-2.0-flash",
                }
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(claude_code, "_CLAUDE_SETTINGS", settings)

    router = LLMProviderRouter()
    result = claude_code.bootstrap_claude_credentials(router)
    assert result["anthropic"]["configured"] is True
    assert router.active_model_id == "claude-3-7-sonnet"
    assert router.get_api_key("anthropic") == "sk-test-token"
    model = router.get_active_model()
    assert model.base_url == "https://api.anthropic.com/v1"
    assert model.api_model == "agnes-2.0-flash"


def test_normalize_claude_code_cli_base_url_strips_trailing_v1() -> None:
    assert claude_code.normalize_claude_code_cli_base_url("https://apihub.agnes-ai.com/v1") == (
        "https://apihub.agnes-ai.com"
    )
    assert claude_code.normalize_claude_code_cli_base_url("http://127.0.0.1:15721") == "http://127.0.0.1:15721"


def test_sanitize_claude_code_model_id_strips_1m_suffix() -> None:
    assert claude_code.sanitize_claude_code_model_id("agnes-2.0-flash[1m]") == "agnes-2.0-flash"
    assert claude_code.sanitize_claude_code_model_id("agnes-2.0-flash") == "agnes-2.0-flash"


def test_diagnose_claude_code_env_flags_double_v1_and_1m_suffix() -> None:
    issues = claude_code.diagnose_claude_code_env(
        {
            "ANTHROPIC_BASE_URL": "https://apihub.agnes-ai.com/v1",
            "ANTHROPIC_DEFAULT_SONNET_MODEL": "agnes-2.0-flash[1m]",
        }
    )
    codes = {item["code"] for item in issues}
    assert "claude_base_url_double_v1" in codes
    assert "claude_model_1m_suffix" in codes


def test_repair_claude_code_settings_fixes_cc_switch_sync(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = tmp_path / "settings.json"
    settings.write_text(
        json.dumps(
            {
                "env": {
                    "ANTHROPIC_BASE_URL": "https://apihub.agnes-ai.com/v1",
                    "ANTHROPIC_DEFAULT_SONNET_MODEL": "agnes-2.0-flash[1m]",
                }
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(claude_code, "_CLAUDE_SETTINGS", settings)
    result = claude_code.repair_claude_code_settings()
    assert result["ok"] is True
    assert len(result["changes"]) == 2
    repaired = json.loads(settings.read_text(encoding="utf-8"))["env"]
    assert repaired["ANTHROPIC_BASE_URL"] == "https://apihub.agnes-ai.com"
    assert repaired["ANTHROPIC_DEFAULT_SONNET_MODEL"] == "agnes-2.0-flash"


def test_normalize_anthropic_base_url_adds_v1_suffix() -> None:
    assert claude_code.normalize_anthropic_base_url("http://127.0.0.1:15721") == "http://127.0.0.1:15721/v1"
    assert claude_code.normalize_anthropic_base_url("https://api.anthropic.com/v1") == "https://api.anthropic.com/v1"


def test_resolve_anthropic_transport_uses_claude_code_proxy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = tmp_path / "settings.json"
    settings.write_text(
        json.dumps(
            {
                "env": {
                    "ANTHROPIC_AUTH_TOKEN": "PROXY_MANAGED",
                    "ANTHROPIC_BASE_URL": "http://127.0.0.1:15721",
                    "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME": "agnes-2.0-flash",
                }
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(claude_code, "_CLAUDE_SETTINGS", settings)

    base, model, key = claude_code.resolve_anthropic_transport(
        base_url="https://api.anthropic.com/v1",
        api_model="claude-3-7-sonnet-latest",
        api_key="PROXY_MANAGED",
    )
    assert base == "http://127.0.0.1:15721/v1"
    assert model == "agnes-2.0-flash"
    assert key == "PROXY_MANAGED"


def test_bootstrap_cc_switch_credentials(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cc_dir = tmp_path / ".cc-switch"
    cc_dir.mkdir()
    settings_file = cc_dir / "settings.json"
    settings_file.write_text(json.dumps({
        "currentProviderClaude": "test-prov-id"
    }))

    import sqlite3
    db_file = cc_dir / "cc-switch.db"
    conn = sqlite3.connect(str(db_file))
    c = conn.cursor()
    c.execute("CREATE TABLE providers (id TEXT, name TEXT, app_type TEXT, settings_config TEXT)")
    c.execute(
        "INSERT INTO providers VALUES (?, ?, ?, ?)",
        (
            "test-prov-id",
            "Mock Provider",
            "claude",
            json.dumps({
                "env": {
                    "ANTHROPIC_AUTH_TOKEN": "sk-cc-test",
                    "ANTHROPIC_BASE_URL": "https://api.cc-test.com",
                    "CLAUDE_CODE_SUBAGENT_MODEL": "glm-cc-model"
                }
            })
        )
    )
    conn.commit()
    conn.close()

    monkeypatch.setattr(claude_code, "_CC_SWITCH_DIR", cc_dir)

    router = LLMProviderRouter()
    claude_code.bootstrap_cc_switch_credentials(router)

    models = router.list_models()
    matching = [m for m in models if m.id == "cc-switch-test-pro"]
    assert len(matching) == 1
    model = matching[0]
    assert model.name == "Mock Provider (glm-cc-model)"
    assert model.api_model == "glm-cc-model"
    assert model.base_url == "https://api.cc-test.com/v1"
    assert router.get_api_key("anthropic") == "sk-cc-test"


def test_official_request_with_its_own_key_ignores_cli_gateway(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.llm.model_request_policy import resolve_http_target

    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "gateway-token")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://gateway.example")
    monkeypatch.setenv("ANTHROPIC_DEFAULT_SONNET_MODEL", "gateway-model")
    target = resolve_http_target("anthropic", "https://api.anthropic.com/v1", "claude-official", "official-key")
    assert target == ("anthropic_messages", "https://api.anthropic.com/v1", "claude-official", "official-key")


def test_loading_managed_key_keeps_builtin_connection_ownership(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from src import models_config
    from src.llm.model_request_policy import resolve_runtime_connection

    config = tmp_path / "models.json"
    monkeypatch.setenv("CLUTCH_MODELS_CONFIG", str(config))
    monkeypatch.setenv("CLUTCH_USE_KEYCHAIN", "0")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "gateway-token")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://gateway.example")
    monkeypatch.setenv("ANTHROPIC_DEFAULT_SONNET_MODEL", "gateway-model")
    monkeypatch.setattr(models_config, "sync_local_ollama_models", lambda router: None)
    for key, host, model in [
        ("official-key", "https://api.anthropic.com/v1", "claude-3-7-sonnet-latest"),
        ("gateway-token", "https://gateway.example/v1", "gateway-model"),
    ]:
        config.write_text(json.dumps({"api_keys": {"anthropic": key}, "active_model_id": "claude-3-7-sonnet"}))
        router = models_config.load_router()
        conn = resolve_runtime_connection(router, router.active_model_id)
        assert (conn.base_url, conn.api_model, conn.api_key) == (host, model, key)


def test_key_rotation_and_explicit_model_selection_keep_the_requested_target(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.llm.model_request_policy import resolve_http_target, resolve_runtime_connection

    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "gateway-token")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://gateway.example")
    monkeypatch.setenv("ANTHROPIC_DEFAULT_SONNET_MODEL", "gateway-default")
    router = LLMProviderRouter()
    claude_code.bootstrap_claude_credentials(router)
    router.set_api_key("anthropic", "independent-key")
    bound = resolve_runtime_connection(router, "claude-3-7-sonnet")
    assert bound.base_url == "https://api.anthropic.com/v1"
    assert bound.api_model == "claude-3-7-sonnet-latest"
    router.set_api_key("anthropic", "gateway-token")
    bound = resolve_runtime_connection(router, "claude-3-7-sonnet")
    assert (bound.base_url, bound.api_model) == ("https://gateway.example/v1", "gateway-default")
    assert resolve_http_target("anthropic", bound.base_url, "claude-chosen", "gateway-token")[2] == "claude-chosen"


def test_token_only_environment_uses_matching_settings_endpoint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = tmp_path / "settings.json"
    settings.write_text(json.dumps({"env": {
        "ANTHROPIC_AUTH_TOKEN": "same-gateway-token",
        "ANTHROPIC_BASE_URL": "https://gateway.example",
        "ANTHROPIC_DEFAULT_SONNET_MODEL": "gateway-default",
    }}))
    monkeypatch.setattr(claude_code, "_CLAUDE_SETTINGS", settings)
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "same-gateway-token")
    monkeypatch.delenv("ANTHROPIC_BASE_URL", raising=False)
    router = LLMProviderRouter()
    claude_code.bootstrap_claude_credentials(router)
    assert router.get_active_model().base_url == "https://gateway.example/v1"
    assert router.get_active_model().api_model == "gateway-default"


def test_accepted_cli_route_cannot_take_a_different_endpoints_key(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.llm.model_request_policy import resolve_runtime_connection
    from src.llm.router import MissingModelCredentialError, capture_execution_model, model_execution_scope

    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "gateway-token")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://gateway.example")
    monkeypatch.setenv("ANTHROPIC_DEFAULT_SONNET_MODEL", "gateway-default")
    router = LLMProviderRouter()
    claude_code.bootstrap_claude_credentials(router)
    accepted = router.get_active_model()
    # Editing CLI settings after acceptance must not erase the identity of the old binding.
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://other.example")
    router.set_api_key("anthropic", "official-key")
    current = router.get_active_model()
    assert current.base_url == "https://api.anthropic.com/v1"
    with pytest.raises(MissingModelCredentialError):
        resolve_runtime_connection(router, accepted.id, accepted_model=accepted)
    with model_execution_scope(accepted.id, capture_execution_model(accepted)):
        with pytest.raises(MissingModelCredentialError):
            router.resolve_for_model(accepted.id)
    router.set_api_key("anthropic", "rotated-official-key")
    assert resolve_runtime_connection(router, current.id, accepted_model=current).api_key == "rotated-official-key"


def test_stored_custom_entry_sharing_builtin_id_retains_its_explicit_endpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.custom_models import register_custom_models
    from src.llm.model_request_policy import resolve_runtime_connection

    config = tmp_path / "models.json"
    monkeypatch.setenv("CLUTCH_MODELS_CONFIG", str(config))
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "gateway-token")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://gateway.example")
    router = LLMProviderRouter()
    claude_code.bootstrap_claude_credentials(router)
    prior = router.get_active_model()
    config.write_text(json.dumps({"custom_models": [{
        "id": prior.id, "name": "Stored endpoint", "provider_id": "anthropic",
        "model_kind": "chat", "api_model": "explicit-model", "base_url": "https://explicit.invalid/v1",
    }]}))
    register_custom_models(router)
    router.set_api_key("anthropic", "synthetic-stored-key")
    current = resolve_runtime_connection(router, prior.id)
    assert (current.base_url, current.api_model, current.api_key) == (
        "https://explicit.invalid/v1", "explicit-model", "synthetic-stored-key",
    )
