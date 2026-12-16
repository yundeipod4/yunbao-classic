"""Custom image model persistence API."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from src.custom_models import is_custom_model_id
from src.llm.router import LLMProviderRouter
from src.main import app


@pytest.fixture
def models_config(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    config = tmp_path / "models.json"
    monkeypatch.setenv("CLUTCH_MODELS_CONFIG", str(config))
    monkeypatch.setattr("src.credentials.claude_code._CLAUDE_SETTINGS", tmp_path / "no-claude.json")
    router = LLMProviderRouter()
    router._chat = lambda **_kwargs: "ok"  # type: ignore[method-assign, assignment]
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    return config


def test_add_custom_image_model_persists(models_config: Path) -> None:
    client = TestClient(app)
    response = client.post(
        "/api/models/custom/image",
        json={
            "name": "My Flux",
            "api_model": "flux-pro",
            "base_url": "https://gateway.example.com",
            "provider_id": "custom",
            "image_backend": "openai_images",
            "api_key": "sk-test",
        },
    )
    assert response.status_code == 200
    body = response.json()
    model_id = body["model_id"]
    assert model_id.startswith("custom-")
    assert is_custom_model_id(model_id)

    stored = models_config.read_text(encoding="utf-8")
    assert "flux-pro" in stored
    assert "custom_models" in stored

    listed = client.get("/api/models/config").json()
    created = next(m for m in listed["models"] if m["id"] == model_id)
    assert created["model_kind"] == "image"
    assert created["is_custom"] is True
    assert created["available"] is True


def test_connection_capability_declaration_roundtrip_and_validation(models_config: Path) -> None:
    client = TestClient(app)
    response = client.post('/api/models/custom/chat', json={
        "name": "Proxy", "api_model": "proxy-unknown", "base_url": "https://fixture.invalid/v1",
        "reasoning_capabilities": {"toggle_supported": False, "efforts_supported": ["low", "high"]},
    })
    assert response.status_code == 200
    model_id = response.json()["model_id"]
    model = next(m for m in response.json()["config"]["models"] if m["id"] == model_id)
    assert model["reasoning_efforts_supported"] == ["low", "high"]
    assert model["reasoning_capability_source"] == "configured"
    before = models_config.read_bytes()
    args = {"name": "Proxy", "api_model": "proxy-unknown", "base_url": "https://fixture.invalid/v1"}
    assert client.patch(f'/api/models/custom/{model_id}', json={**args, "reasoning_effort": "max"}).status_code == 400
    assert models_config.read_bytes() == before
    response = client.patch(f'/api/models/custom/{model_id}', json={**args, "reasoning_effort": "high"})
    assert response.status_code == 200
    saved = json.loads(models_config.read_text())["custom_models"][0]
    assert saved["reasoning_capabilities"]["efforts_supported"] == ["low", "high"]
    assert saved["reasoning_effort"] == "high"


@pytest.mark.parametrize("api_model", ["glm-5.3", "kimi-k3", "deepseek-v4-pro-0813"])
def test_partial_model_updates_preserve_other_settings_and_accepted_task(models_config: Path, api_model: str) -> None:
    from src.llm.router import capture_execution_model, model_execution_scope
    from src.models_config import get_router

    client = TestClient(app)
    response = client.post("/api/models/custom/chat", json={
        "name": "Custom gateway", "api_model": api_model, "base_url": "https://fixture.invalid/v1",
    })
    assert response.status_code == 200
    model_id = response.json()["model_id"]
    assert client.patch(f"/api/models/custom/{model_id}", json={
        "name": "Custom gateway", "api_model": api_model, "base_url": "https://fixture.invalid/v1",
        "max_output_tokens": 8192, "reasoning_effort": "max", "context_window": 1024000,
    }).status_code == 200
    router = get_router()
    accepted = capture_execution_model(router.resolve_model_spec(model_id))
    other = client.post("/api/models/custom/chat", json={
        "name": "Kimi", "api_model": "kimi-k3", "base_url": "https://other.invalid/v1",
    })
    assert other.status_code == 200
    other_id = other.json()["model_id"]
    before = json.loads(models_config.read_text())["custom_models"]

    # A different settings entry restores automatic output while a task is running.
    assert client.patch(f"/api/models/custom/{model_id}", json={"max_output_tokens": 0}).status_code == 200
    # Composer changes only effort; it must not replay stale identity or budget fields.
    assert client.patch(f"/api/models/custom/{model_id}", json={"reasoning_effort": "low"}).status_code == 200
    saved = json.loads(models_config.read_text())["custom_models"]
    original = next(m for m in before if m["id"] == model_id)
    assert next(m for m in saved if m["id"] == model_id) == {
        **original, "max_output_tokens": 0, "reasoning_effort": "low",
    }
    assert next(m for m in saved if m["id"] == other_id) == next(m for m in before if m["id"] == other_id)
    with model_execution_scope(model_id, accepted):
        assert router.resolve_model_spec(model_id).max_output_tokens == 8192
        assert router.resolve_model_spec(model_id).reasoning_effort == "max"
    assert router.resolve_model_spec(model_id).max_output_tokens == 0
    assert router.resolve_model_spec(model_id).reasoning_effort == "low"
    # Explicit clears are updates, unlike omitted fields.
    assert client.patch(f"/api/models/custom/{model_id}", json={
        "reasoning_effort": "", "context_window": 0,
    }).status_code == 200
    cleared = next(m for m in json.loads(models_config.read_text())["custom_models"] if m["id"] == model_id)
    assert cleared == {**original, "max_output_tokens": 0, "reasoning_effort": "", "context_window": 0}


@pytest.mark.parametrize("change", [{"api_model": ""}, {"base_url": ""}, {"reasoning_effort": "unsupported"}])
def test_invalid_partial_model_update_preserves_saved_configuration(models_config: Path, change: dict) -> None:
    client = TestClient(app)
    created = client.post("/api/models/custom/chat", json={
        "name": "GLM", "api_model": "glm-5.3", "base_url": "https://fixture.invalid/v1",
    })
    assert created.status_code == 200
    before = models_config.read_bytes()
    response = client.patch(f'/api/models/custom/{created.json()["model_id"]}', json=change)
    assert response.status_code == 400
    assert models_config.read_bytes() == before


def test_kimi_invalid_effort_cannot_be_saved_but_legacy_entry_remains_readable(models_config: Path) -> None:
    from src.custom_models import _spec_from_entry, add_custom_model, update_custom_model

    router = LLMProviderRouter()
    args = dict(name="K3", api_model="kimi-k3", base_url="https://fixture.invalid", model_kind="chat")
    with pytest.raises(ValueError, match="kimi-k3"):
        add_custom_model(router, **args, reasoning_effort="medium")
    assert not models_config.exists()
    spec = add_custom_model(router, **args, reasoning_effort="max")
    before = models_config.read_text()
    with pytest.raises(ValueError, match="kimi-k3"):
        update_custom_model(router, spec.id, name="K3", api_model="kimi-k3",
                            base_url="https://fixture.invalid", reasoning_effort="xhigh")
    assert models_config.read_text() == before
    legacy = _spec_from_entry({**args, "reasoning_effort": "xhigh"})
    assert legacy.reasoning_effort == "xhigh"  # Repairable in Settings, never hidden on load.


@pytest.mark.parametrize("legacy_effort", ["medium", "xhigh"])
def test_deepseek_legacy_effort_is_read_and_saved_as_high(models_config: Path, legacy_effort: str) -> None:
    from src.custom_models import add_custom_model, register_custom_models, update_custom_model
    from src.llm.http_complete import _openai_body
    from src.models_config import serialize_models_config

    entry = dict(id="custom-deepseek", name="DeepSeek", api_model="deepseek-v4-pro-0813",
                 base_url="https://fixture.invalid", model_kind="chat", reasoning_effort=legacy_effort)
    models_config.write_text(json.dumps({"custom_models": [entry]}))
    before = models_config.read_text()
    router = LLMProviderRouter()
    register_custom_models(router)
    spec = router._models[entry["id"]]
    assert spec.reasoning_effort == "high"
    model = next(m for m in serialize_models_config(router)["models"] if m["id"] == spec.id)
    assert model["reasoning_effort"] == "high"
    assert model["reasoning_efforts_supported"] == ["low", "high", "max"]
    assert _openai_body(spec.api_model, [], 4096, spec.reasoning, spec.reasoning_effort)["reasoning_effort"] == "high"
    assert models_config.read_text() == before  # Loading never migrates the file.
    args = dict(name=entry["name"], api_model=entry["api_model"], base_url=entry["base_url"])
    for effort, expected in ((legacy_effort, "high"), ("low", "low"), ("max", "max"), ("", "")):
        updated = update_custom_model(router, spec.id, **args, reasoning_effort=effort)
        stored = json.loads(models_config.read_text())["custom_models"][0]
        assert updated.reasoning_effort == stored["reasoning_effort"] == expected
    added = add_custom_model(router, **args, model_kind="chat", reasoning_effort=legacy_effort)
    assert added.reasoning_effort == "high"
    assert json.loads(models_config.read_text())["custom_models"][-1]["reasoning_effort"] == "high"


def test_delete_custom_image_model(models_config: Path) -> None:
    client = TestClient(app)
    created = client.post(
        "/api/models/custom/image",
        json={
            "name": "Temp Image",
            "api_model": "temp-img",
            "base_url": "https://api.example.com",
            "provider_id": "custom",
            "image_backend": "openai_images",
            "api_key": "sk-test",
        },
    )
    assert created.status_code == 200
    model_id = created.json()["model_id"]
    deleted = client.delete(f"/api/models/custom/{model_id}")
    assert deleted.status_code == 200
    assert not is_custom_model_id(model_id)
    listed = client.get("/api/models/config").json()
    assert not any(m["id"] == model_id for m in listed["models"])


def test_hide_builtin_image_model(models_config: Path) -> None:
    client = TestClient(app)
    response = client.delete("/api/models/custom/agnes-image-2.1-flash")
    assert response.status_code == 200
    listed = client.get("/api/models/config").json()
    assert not any(m["id"] == "agnes-image-2.1-flash" for m in listed["models"])
    stored = models_config.read_text(encoding="utf-8")
    assert "agnes-image-2.1-flash" in stored


def test_custom_model_not_deduped_against_builtin(models_config: Path) -> None:
    client = TestClient(app)
    client.post(
        "/api/models/config",
        json={"provider_id": "custom", "api_key": "sk-test"},
    )
    created = client.post(
        "/api/models/custom/image",
        json={
            "name": "My Agnes Copy",
            "api_model": "agnes-image-2.1-flash",
            "base_url": "https://apihub.agnes-ai.com",
            "provider_id": "custom",
            "image_backend": "agnes",
        },
    )
    assert created.status_code == 200
    custom_id = created.json()["model_id"]
    listed = client.get("/api/models/config").json()
    ids = {m["id"] for m in listed["models"] if m.get("model_kind") == "image"}
    assert custom_id in ids
    assert "agnes-image-2.1-flash" in ids


def test_add_custom_image_model_rejects_invalid_backend(models_config: Path) -> None:
    client = TestClient(app)
    response = client.post(
        "/api/models/custom/image",
        json={
            "name": "Bad",
            "api_model": "x",
            "base_url": "https://api.example.com",
            "image_backend": "unknown-backend",
        },
    )
    assert response.status_code == 400


@pytest.mark.parametrize("replace_via_delete", [False, True])
def test_accepted_connection_does_not_use_key_for_a_replaced_endpoint(
    models_config: Path, monkeypatch: pytest.MonkeyPatch, replace_via_delete: bool,
) -> None:
    from src.llm.model_request_policy import resolve_runtime_connection
    from src.llm.router import MissingModelCredentialError, capture_execution_model, model_execution_scope
    from src.models_config import get_router

    monkeypatch.setenv("CLUTCH_USE_KEYCHAIN", "0")
    client = TestClient(app)
    body = {"name": "Isolated", "api_model": "fixture", "base_url": "https://one.invalid/v1",
            "api_key": "synthetic-one"}
    first = client.post("/api/models/custom/chat", json=body)
    assert first.status_code == 200
    model_id = first.json()["model_id"]
    router = get_router()
    accepted = router.resolve_model_spec(model_id)
    changed = {"base_url": "https://two.invalid/v1", "api_key": "synthetic-two"}
    if not replace_via_delete:
        from src import custom_models

        write_config = custom_models._write_config
        def check_during_save(data):
            connection = resolve_runtime_connection(router, model_id, accepted_model=accepted)
            assert (connection.base_url, connection.api_key) == (body["base_url"], body["api_key"])
            write_config(data)
        monkeypatch.setattr(custom_models, "_write_config", check_during_save)
    if replace_via_delete:
        assert client.delete(f"/api/models/custom/{model_id}").status_code == 200
        result = client.post("/api/models/custom/chat", json={**body, **changed})
    else:
        result = client.patch(f"/api/models/custom/{model_id}", json=changed)
    assert result.status_code == 200 and result.json()["model_id"] == model_id
    for checkout in [router, LLMProviderRouter()]:
        if checkout is not router:
            from src.custom_models import register_custom_models
            from src.credentials.credential_store import load_keys_into_router
            register_custom_models(checkout)
            load_keys_into_router(checkout, json.loads(models_config.read_text()))
        with pytest.raises(MissingModelCredentialError):
            resolve_runtime_connection(checkout, model_id, accepted_model=accepted)
        with model_execution_scope(model_id, capture_execution_model(accepted)):
            with pytest.raises(MissingModelCredentialError):
                checkout.chat([], model_id=model_id)
        current = resolve_runtime_connection(checkout, model_id)
        assert (current.base_url, current.api_key) == (changed["base_url"], changed["api_key"])
