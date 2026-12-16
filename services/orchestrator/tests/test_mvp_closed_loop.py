"""MVP closed-loop API test — proposal §10.1 (T-03 backend)."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

from src.main import _run_states, app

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
        return "ok"


def test_mvp_closed_loop_check_fail_human_approve(tmp_path: Path, monkeypatch) -> None:
    """模板运行 → 检查失败 → 人工审批 → 通过。"""
    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers", lambda *_a, **_kw: [])
    workspace = tmp_path / "workspace"
    workspace.mkdir()

    ws = client.post("/api/workspace", json={"path": str(workspace)})
    assert ws.status_code == 200

    start = client.post("/api/runs/start", json={"workflow_id": "video-production"})
    assert start.status_code == 200
    body = start.json()
    assert body["status"] == "awaiting_human"
    run_id = body["run_id"]

    state = _run_states[run_id]
    assert state["active_node_id"] == "n3"
    assert state["active_agent"] == "Supervisor"

    approve = client.post(
        f"/api/runs/{run_id}/human-decision",
        json={"decision": "approve", "tool_call_id": f"workflow-gate:{state['human_checkpoint_id']}"},
    )
    assert approve.status_code == 200
    # This template explicitly permits a human override; failed check logs remain.
    assert approve.json()["status"] == "passed"
    assert _run_states[run_id]["status"] == "passed"
    assert any("file_exists FAILED" in line for line in _run_states[run_id]["terminal_logs"])
