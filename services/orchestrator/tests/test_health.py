from fastapi.testclient import TestClient

from src.main import app

client = TestClient(app)


def test_health() -> None:
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["api_version"] == "2"
    assert body["product"] == "yunbao-workstation"
    assert body["build_id"].startswith("ybw-")
    assert len(body["source_fingerprint"]) == 64
    assert body["source_commit"]
    assert isinstance(body["source_dirty"], bool)
    assert body["built_at"]
