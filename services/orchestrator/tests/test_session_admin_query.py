from fastapi.testclient import TestClient

from src.main import app


def test_admin_query_filters_and_pages_original_history(monkeypatch):
    rows = [
        {"run_id": "a", "title": "Alpha", "workspace_id": "w",
         "started_at": "2026-10-01T00:00:00Z", "archived": False},
        {"run_id": "b", "title": "Alpha older", "workspace_id": "w",
         "started_at": "2026-09-01T00:00:00Z", "archived": True},
        {"run_id": "c", "title": "Alpha note", "workspace_id": "w",
         "started_at": "2026-10-02T00:00:00Z", "is_notes": True},
        {"run_id": "d", "title": "Other", "workspace_id": "other",
         "started_at": "2026-10-03T00:00:00Z"},
    ]
    monkeypatch.setattr("src.run_history.list_runs", lambda **_: rows)
    with TestClient(app) as client:
        result = client.get("/api/runs/history", params={
            "page_size": 1, "q": "alpha", "workspace_ids": "w",
        }).json()
        assert result["total"] == 2
        assert [row["run_id"] for row in result["runs"]] == ["a"]
        result = client.get("/api/runs/history", params={
            "page_size": 1, "q": "alpha", "workspace_ids": "w", "page": 2,
        }).json()
        assert [row["run_id"] for row in result["runs"]] == ["b"]
        assert result["has_more"] is False
        result = client.get("/api/runs/history", params={
            "page_size": 20, "archived": True,
            "activity_before": 1759276800000,  # 2025-10-01; no match
        }).json()
        assert result["total"] == 0


def test_id_scan_has_stable_cursor_and_no_message_content(monkeypatch):
    rows = [{"run_id": key, "started_at": f"2026-10-0{i}T00:00:00Z",
             "title": "private", "last_prompt": "private"} for i, key in enumerate("cba", 1)]
    monkeypatch.setattr("src.run_history.list_runs", lambda **_: rows)
    with TestClient(app) as client:
        first = client.get("/api/runs/history", params={"page_size": 2, "fields": "ids"}).json()
        assert first["runs"] == [{"run_id": "a", "archived": False}, {"run_id": "b", "archived": False}]
        assert first["next_cursor"] == "b"
        second = client.get("/api/runs/history", params={
            "page_size": 2, "fields": "ids", "cursor": first["next_cursor"],
        }).json()
        assert second["runs"] == [{"run_id": "c", "archived": False}]
        assert second["next_cursor"] is None


def test_admin_validates_limits_and_date_range():
    with TestClient(app) as client:
        assert client.get("/api/runs/history?page_size=501").status_code == 422
        assert client.get("/api/runs/history?page_size=20&activity_after=2&activity_before=1").status_code == 422
