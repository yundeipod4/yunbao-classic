"""Workflow execution streams terminal logs via run log forwarder."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from src.main import _run_states, app
from src.run_log_forwarder import clear_forwarder

client = TestClient(app)


class _FakeRouter:
    def resolve_for_model(self, model_id=None):
        from src.llm.router import LLMProviderRouter
        spec = self.get_active_model()
        models = getattr(self, "_models", {spec.id: spec})
        return LLMProviderRouter(_models=models, _active_model_id=spec.id).resolve_for_model(model_id)

    from src.llm.router import BUILTIN_MODELS as _models
    active_model_id = "deepseek-v4pro"

    def get_active_model(self) -> SimpleNamespace:
        return self._models[self.active_model_id]

    def chat(self, history: list[dict[str, str]], **_kwargs) -> str:
        return "builder streamed output"


@pytest.fixture(autouse=True)
def _clear_forwarders() -> None:
    clear_forwarder("run_wf_stream")


def test_workflow_start_streams_orchestrator_and_builder_logs(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    from src.workspace import set_workspace
    set_workspace(str(tmp_path))
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *_a, **_kw: [])

    response = client.post(
        "/api/runs/run_wf_stream/start",
        json={"workflow_id": "video-production", "instruction": "stream logs"},
    )
    assert response.status_code == 200

    logs = _run_states["run_wf_stream"]["terminal_logs"]
    assert any("Starting workflow" in line for line in logs)
    assert any("Workflow graph entered" in line for line in logs)
    assert any("Starting:" in line for line in logs)
    assert any("Active node" in line for line in logs)
    assert logs == response.json()["state"]["terminal_logs"]
