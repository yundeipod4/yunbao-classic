"""Model discovery is read-only and never proves chat generation works."""

from __future__ import annotations

import io
import json
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.routes.models import router


@pytest.fixture
def probe(monkeypatch: pytest.MonkeyPatch):
    app = FastAPI()
    app.include_router(router)
    monkeypatch.setattr("src.routes.models.tr", lambda en, _zh: en)
    opener = Mock()
    monkeypatch.setattr(urllib.request, "build_opener", lambda *_args: opener)
    # Discovery must not access saved model/credential state or send chat requests.
    monkeypatch.setattr("src.models_config.get_router", Mock(side_effect=AssertionError("not discovery")))

    def call(payload=None, *, error=None):
        opener.open.side_effect = error
        opener.open.return_value = io.BytesIO(
            payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        )
        response = TestClient(app).post("/api/models/custom/probe", json={
            "base_url": "https://gateway.invalid/v1/", "api_key": "synthetic-key",
        })
        assert response.status_code == 200
        request = opener.open.call_args.args[0]
        assert request.full_url == "https://gateway.invalid/v1/models"
        assert request.get_method() == "GET"
        assert request.get_header("Authorization") == "Bearer synthetic-key"
        return response.json()

    return call


@pytest.mark.parametrize("status", [401, 403, 404, 405, 429, 500])
def test_rejected_list_is_never_a_successful_connection(probe, status: int):
    result = probe(error=urllib.error.HTTPError(
        "https://gateway.invalid/v1/models", status, "synthetic-key", {}, None,
    ))
    assert result["ok"] is False
    assert result["models"] == []
    assert str(status) in result["message"]
    assert "synthetic-key" not in result["message"]


@pytest.mark.parametrize("payload", [b"<html>login</html>", b"\xff", {}, [], None,
                                      {"error": "denied"}, {"data": {"id": "x"}}])
def test_invalid_model_list_does_not_become_empty_success(probe, payload):
    result = probe(payload)
    assert result["ok"] is False
    assert result["models"] == []


def test_valid_list_normalizes_string_ids_without_inventing_models(probe):
    result = probe({"data": [
        {"id": " z-model "}, {"id": "a-model"}, {"id": "a-model"},
        {"id": 123}, {"id": " "}, None, {"slug": "b-model"},
    ]})
    assert result["ok"] is True
    assert result["models"] == ["a-model", "b-model", "z-model"]
    assert "Model list" in result["message"]
    assert "Connected" not in result["message"]


def test_models_envelope_and_empty_list_are_valid(probe):
    assert probe({"models": [{"name": "models/model-one"}]})["models"] == ["model-one"]
    assert probe({"data": [{"id": "models/opaque-id"}]})["models"] == ["models/opaque-id"]
    result = probe({"data": []})
    assert result["ok"] is True
    assert result["models"] == []
    assert "empty" in result["message"]


@pytest.mark.parametrize("error", [TimeoutError("synthetic-key"),
    urllib.error.URLError(TimeoutError("synthetic-key")),
    urllib.error.URLError("https://synthetic-key@gateway.invalid"), OSError("synthetic-key")])
def test_transport_failure_is_actionable_without_echoing_credentials(probe, error):
    result = probe(error=error)
    assert result["ok"] is False
    assert result["message"]
    assert "synthetic-key" not in result["message"]


def test_programming_error_is_not_downgraded_to_gateway_failure(probe):
    with pytest.raises(RuntimeError, match="implementation bug"):
        probe(error=RuntimeError("implementation bug"))


def test_saved_model_discovery_uses_its_connection_without_mutating_config(monkeypatch):
    from dataclasses import asdict
    from src.llm.router import LLMProviderRouter, ModelSpec

    models = LLMProviderRouter()
    model = ModelSpec(id="custom-saved", name="Manual", provider_id="custom",
                      api_model="manual-not-listed", base_url="https://saved.invalid/v1",
                      max_output_tokens=32768)
    models.register_model(model)
    models.set_api_key("custom", "synthetic-saved-secret")
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    before = (asdict(models.resolve_model_spec(model.id)), models.active_model_id)
    opener = Mock()
    opener.open.return_value = io.BytesIO(b'{"data":[{"id":"new-model"}]}')
    monkeypatch.setattr(urllib.request, "build_opener", lambda *_args: opener)
    app = FastAPI()
    app.include_router(router)
    response = TestClient(app).post("/api/models/custom/probe", json={"model_id": model.id})
    assert response.status_code == 200
    assert response.json()["models"] == ["new-model"]
    request = opener.open.call_args.args[0]
    assert request.full_url == "https://saved.invalid/v1/models"
    assert request.get_header("Authorization") == "Bearer synthetic-saved-secret"
    assert "synthetic-saved-secret" not in response.text
    assert (asdict(models.resolve_model_spec(model.id)), models.active_model_id) == before


@pytest.mark.parametrize("details", [{"base_url": "https://other.invalid"}, {"api_key": "new-key"}])
def test_saved_connection_cannot_send_its_key_to_a_supplied_endpoint(monkeypatch, details):
    get_router = Mock(side_effect=AssertionError("must not read credentials"))
    monkeypatch.setattr("src.models_config.get_router", get_router)
    app = FastAPI()
    app.include_router(router)
    response = TestClient(app).post("/api/models/custom/probe", json={"model_id": "saved", **details})
    assert response.status_code == 400
    get_router.assert_not_called()


def test_removed_saved_model_does_not_probe_the_default_model(monkeypatch):
    from src.llm.router import LLMProviderRouter

    monkeypatch.setattr("src.models_config.get_router", LLMProviderRouter)
    opener = Mock(side_effect=AssertionError("must not send"))
    monkeypatch.setattr(urllib.request, "build_opener", opener)
    app = FastAPI()
    app.include_router(router)
    response = TestClient(app).post("/api/models/custom/probe", json={"model_id": "removed"})
    assert response.status_code == 404
    opener.assert_not_called()
    assert TestClient(app).post("/api/models/custom/probe", json={"model_id": ""}).status_code == 422


@pytest.mark.parametrize("base_url,api_key", [
    ("file:///tmp/models", ""), ("http://", ""), ("http://localhost:bad", ""),
    ("https://user:secret@example.invalid", ""), ("https://example.invalid?key=secret", ""),
    ("https://example.invalid#models", ""), ("https://example.invalid", "key\r\ninjected"),
])
def test_invalid_discovery_request_is_rejected_before_transport(monkeypatch, base_url, api_key):
    opener = Mock(side_effect=AssertionError("must not open"))
    monkeypatch.setattr(urllib.request, "build_opener", opener)
    app = FastAPI()
    app.include_router(router)
    response = TestClient(app).post("/api/models/custom/probe", json={"base_url": base_url, "api_key": api_key})
    assert response.status_code == 400
    opener.assert_not_called()
    assert "secret" not in response.text


@pytest.mark.parametrize("status", [302, 307])
def test_actual_transport_does_not_follow_model_list_redirect(status):
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            requests.append((self.path, self.headers.get("Authorization")))
            self.send_response(status if self.path == "/v1/models" else 200)
            self.send_header("Location", "/untrusted/models")
            self.end_headers()
            self.wfile.write(b'{"data": [{"id": "wrong-host-model"}]}')

        def log_message(self, *_args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever)
    thread.start()
    try:
        app = FastAPI()
        app.include_router(router)
        response = TestClient(app).post("/api/models/custom/probe", json={
            "base_url": f"http://127.0.0.1:{server.server_port}/v1", "api_key": "synthetic-only",
        })
        assert response.status_code == 200
        assert response.json()["ok"] is False
        assert str(status) in response.json()["message"]
        assert requests == [("/v1/models", "Bearer synthetic-only")]
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
