"""M1-03 — start_run API tests."""

from types import SimpleNamespace

from fastapi.testclient import TestClient
import pytest

from src.main import _run_states, app

client = TestClient(app)


@pytest.fixture(autouse=True)
def authorized_execution_root(tmp_path, monkeypatch):
    from src.workspace import set_workspace

    set_workspace(str(tmp_path))
    monkeypatch.setattr("src.evaluator.evaluate_node_data", lambda _data: ("passed", []))
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *_a, **_kw: [])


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
        return "ok"


def test_start_run_returns_run_id(monkeypatch) -> None:
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    response = client.post(
        "/api/runs/start",
        json={"workflow_id": "video-production", "instruction": "smoke test"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["run_id"].startswith("run_")
    assert body["status"] == "passed"
    assert body["state"]["workflow_id"] == "video-production"


def test_start_run_advances_active_node_via_compiled_graph(monkeypatch) -> None:
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    response = client.post(
        "/api/runs/start",
        json={"workflow_id": "video-production", "instruction": "graph smoke"},
    )
    assert response.status_code == 200
    run_id = response.json()["run_id"]

    state = _run_states[run_id]
    assert state["active_node_id"] == "end"
    assert state["active_agent"] == "Orchestrator"
    assert state["status"] == "passed"
    assert any(msg["agent"] == "云宝助手" for msg in state["messages"])


def test_stop_run_pauses_without_failing_or_losing_workflow_results(monkeypatch) -> None:
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    start = client.post("/api/runs/start", json={"workflow_id": "video-production"})
    run_id = start.json()["run_id"]
    messages = list(_run_states[run_id]["messages"])

    response = client.post(f"/api/runs/{run_id}/stop")
    assert response.status_code == 200
    assert response.json()["status"] == "refining"
    assert _run_states[run_id]["messages"] == messages
    assert _run_states[run_id]["refining_node_id"]
