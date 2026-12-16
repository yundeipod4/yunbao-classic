"""Clutch settings are owned by a router and expose runtime guard preferences."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def expert_preferences(tmp_path, monkeypatch):
    from src.agent_storage import save_agents
    from src.main import app

    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path / "preferences"))
    save_agents(
        [
            {"id": key, "name": key, "profileKind": "expert", "markdownDoc": "核对证据。"}
            for key in ["expert-a", "expert-b"]
        ]
        + [{"id": "legacy", "name": "Legacy", "markdownDoc": "Existing role"}]
    )
    return TestClient(app)


def test_expert_shortcuts_are_ordered_idempotent_and_not_session_selection(
    expert_preferences,
) -> None:
    client = expert_preferences
    assert client.get("/api/preferences").json()["expert_shortcut_ids"] == []
    for key in ["expert-b", "expert-a", "expert-b"]:
        response = client.post(
            "/api/preferences/expert-shortcuts",
            json={"agent_id": key, "pinned": True},
        )
        assert response.status_code == 200
    assert response.json() == {"expert_shortcut_ids": ["expert-b", "expert-a"]}
    for _ in range(2):
        response = client.post(
            "/api/preferences/expert-shortcuts",
            json={"agent_id": "expert-b", "pinned": False},
        )
        assert response.json() == {"expert_shortcut_ids": ["expert-a"]}
    assert "selected_expert_id" not in client.get("/api/preferences").json()


def test_working_mascot_defaults_and_persistence_preserve_other_preferences(
    expert_preferences,
) -> None:
    from src.preferences_storage import load_preferences

    client = expert_preferences
    assert client.get("/api/preferences").json()["working_mascot"] == {
        "shape": "square", "palette": "night",
    }
    client.post("/api/preferences/avatar", json={"avatar": "existing-avatar"})
    client.post("/api/preferences/expert-shortcuts", json={
        "agent_id": "expert-a", "pinned": True,
    })
    for shape in ["cloud", "tuft", "square"]:
        for palette in ["milk", "night", "coral"]:
            value = {"shape": shape, "palette": palette}
            response = client.post("/api/preferences/working-mascot", json=value)
            assert response.status_code == 200
            assert response.json()["working_mascot"] == value
            client.post("/api/preferences/theme", json={"theme_id": "dark"})
            # Read again from disk, including after an unrelated preference write.
            saved = load_preferences()
            assert saved["working_mascot"] == value
            assert saved["user_avatar"] == "existing-avatar"
            assert saved["expert_shortcut_ids"] == ["expert-a"]


@pytest.mark.parametrize("value", [
    {"shape": "orb", "palette": "night"},
    {"shape": "cloud", "palette": "invalid"},
    {"shape": "cloud"},
    {"shape": ["cloud"], "palette": "night"},
])
def test_working_mascot_rejects_invalid_input(expert_preferences, value) -> None:
    client = expert_preferences
    before = client.get("/api/preferences").json()
    assert client.post("/api/preferences/working-mascot", json=value).status_code == 422
    assert client.get("/api/preferences").json() == before


def test_working_mascot_failed_save_keeps_previous_choice(
    expert_preferences, monkeypatch,
) -> None:
    from src import preferences_storage

    client = expert_preferences
    client.post("/api/preferences/working-mascot", json={"shape": "cloud", "palette": "milk"})

    def denied(_payload):
        raise OSError("read-only preferences")

    monkeypatch.setattr(preferences_storage, "_write_preferences", denied)
    response = client.post("/api/preferences/working-mascot", json={"shape": "tuft", "palette": "coral"})
    assert response.status_code == 500
    assert "read-only" in response.json()["detail"]["message"]
    assert client.get("/api/preferences").json()["working_mascot"] == {
        "shape": "cloud", "palette": "milk",
    }


def test_other_preference_saves_preserve_expert_shortcuts(expert_preferences) -> None:
    client = expert_preferences
    client.post(
        "/api/preferences/expert-shortcuts",
        json={"agent_id": "expert-a", "pinned": True},
    )
    for route, body in [
        ("theme", {"theme_id": "dark"}),
        ("language", {"language": "zh"}),
        ("name", {"user_name": "Tester"}),
        ("font-size", {"font_size": "large"}),
        ("avatar", {"avatar": "avatar"}),
        ("permission-mode", {"mode": "plan"}),
        ("strict-sandbox", {"enabled": True}),
        ("allow-network", {"enabled": False}),
        ("cross-session-memory", {"enabled": True}),
        ("onboarding-complete", {}),
        ("onboarding-reset", {}),
    ]:
        assert client.post(f"/api/preferences/{route}", json=body).status_code == 200
        assert client.get("/api/preferences").json()["expert_shortcut_ids"] == [
            "expert-a"
        ]
    client.post(
        "/api/preferences/expert-shortcuts",
        json={"agent_id": "expert-b", "pinned": True},
    )
    prefs = client.get("/api/preferences").json()
    assert prefs["active_theme_id"] == "dark"
    assert prefs["permission_mode"] == "plan"
    assert prefs["user_name"] == "Tester"


def test_expert_shortcuts_reject_non_experts_but_allow_removing_deleted_definitions(
    expert_preferences,
) -> None:
    from src.agent_storage import save_agents

    client = expert_preferences
    for key in ["missing", "legacy", "clutch-agent"]:
        response = client.post(
            "/api/preferences/expert-shortcuts",
            json={"agent_id": key, "pinned": True},
        )
        assert response.status_code == 400
    for body in [
        {"agent_id": "", "pinned": True},
        {"agent_id": " expert-a ", "pinned": True},
        {"agent_id": "expert-a"},
        {"agent_id": "expert-a", "pinned": "false"},
    ]:
        response = client.post("/api/preferences/expert-shortcuts", json=body)
        assert response.status_code == 422
    client.post(
        "/api/preferences/expert-shortcuts",
        json={"agent_id": "expert-a", "pinned": True},
    )
    save_agents([])
    response = client.post(
        "/api/preferences/expert-shortcuts",
        json={"agent_id": "expert-a", "pinned": False},
    )
    assert response.json() == {"expert_shortcut_ids": []}


def test_preferences_failures_are_not_successful_shortcut_receipts(
    expert_preferences, monkeypatch,
) -> None:
    from src import preferences_storage

    def denied(_payload):
        raise OSError("read-only preferences")

    monkeypatch.setattr(preferences_storage, "_write_preferences", denied)
    client = expert_preferences
    response = client.post(
        "/api/preferences/expert-shortcuts",
        json={"agent_id": "expert-a", "pinned": True},
    )
    assert response.status_code == 500
    assert "read-only" in response.json()["detail"]["message"]
    assert client.get("/api/preferences").json()["expert_shortcut_ids"] == []


def test_shortcuts_do_not_require_skill_installation_or_write_agents(
    expert_preferences,
) -> None:
    from src.agent_storage import agents_dir, save_agents
    from src.preferences_storage import save_expert_shortcut

    save_agents([{
        "id": "expert-a", "name": "Expert", "profileKind": "expert",
        "markdownDoc": "Read required methods.", "skills": ["not-installed"],
        "skillUsage": {
            "not-installed": {"required": True, "when": "implementation"}
        },
    }])
    definition_file = agents_dir() / "agents.json"
    before = definition_file.read_bytes()
    assert save_expert_shortcut("expert-a", True) == ["expert-a"]
    assert definition_file.read_bytes() == before


def test_parallel_windows_do_not_overwrite_other_preferences(expert_preferences) -> None:
    from src.preferences_storage import (
        load_preferences, save_expert_shortcut, save_theme,
    )

    start = Barrier(3)

    def apply_change(action):
        start.wait(timeout=5)
        action()

    with ThreadPoolExecutor(max_workers=3) as pool:
        actions = [
            lambda: save_expert_shortcut("expert-a", True),
            lambda: save_expert_shortcut("expert-b", True),
            lambda: save_theme("dark"),
        ]
        futures = [pool.submit(apply_change, action) for action in actions]
        for future in futures:
            future.result(timeout=5)
    prefs = load_preferences()
    assert set(prefs["expert_shortcut_ids"]) == {"expert-a", "expert-b"}
    assert prefs["active_theme_id"] == "dark"


def test_typed_shortcuts_share_order_and_read_legacy_without_writing(
    expert_preferences, monkeypatch,
) -> None:
    import json
    from src import pragma_projects, preferences_storage

    path = preferences_storage.preferences_dir() / "preferences.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"expert_shortcut_ids": ["expert-b", "expert-a", "expert-b"],
                                "active_theme_id": "dark"}))
    before = path.read_bytes()
    client = expert_preferences
    first = client.get("/api/preferences").json()
    assert first["expert_shortcuts"] == [{"kind": "expert", "id": key} for key in ["expert-b", "expert-a"]]
    assert path.read_bytes() == before
    team = {"kind": "team", "projectId": "workmethods", "ref": "team:1111111111111111"}

    async def library():
        return {"projectId": "workmethods", "teams": [{"source": {"ref": team["ref"]}, "missingRefs": ["deleted-role"]}]}

    monkeypatch.setattr(pragma_projects, "team_library", library)
    for _ in range(2):
        reply = client.post("/api/preferences/expert-shortcuts", json={"target": team, "pinned": True})
        assert reply.status_code == 200, reply.text
        assert reply.json()["expert_shortcuts"] == [*first["expert_shortcuts"], team]
    # Legacy mutations use the same list; no competing field is persisted.
    client.post("/api/preferences/expert-shortcuts", json={"agent_id": "expert-a", "pinned": False})
    client.post("/api/preferences/theme", json={"theme_id": "light"})
    final = client.get("/api/preferences").json()
    assert final["expert_shortcuts"] == [{"kind": "expert", "id": "expert-b"}, team]
    assert final["expert_shortcut_ids"] == ["expert-b"]
    assert "expert_shortcut_ids" not in json.loads(path.read_text())


def test_team_favorite_rejects_wrong_identity_but_can_remove_unavailable(
    expert_preferences, monkeypatch,
) -> None:
    from src import pragma_projects

    async def empty():
        return {"projectId": "workmethods", "teams": []}

    monkeypatch.setattr(pragma_projects, "team_library", empty)
    target = {"kind": "team", "projectId": "workmethods", "ref": "team:1111111111111111"}
    client = expert_preferences
    assert client.post("/api/preferences/expert-shortcuts", json={"target": target, "pinned": True}).status_code == 400
    assert client.post("/api/preferences/expert-shortcuts", json={"target": target, "pinned": False}).status_code == 200
    for value in [{**target, "projectId": "other"}, {**target, "ref": "expert:1111111111111111"},
                  {**target, "revision": 3}, {"kind": "expert", "id": " expert-a "}]:
        assert client.post("/api/preferences/expert-shortcuts", json={"target": value, "pinned": True}).status_code == 422


def test_project_expert_favorite_uses_original_reference_and_existing_store(expert_preferences, monkeypatch) -> None:
    from src import pragma_projects

    target = {"kind": "project-expert", "projectId": "workmethods", "ref": "expert:2222222222222222"}
    experts = [{"projectSource": {"projectId": "workmethods", "ref": target["ref"], "revision": 3}}]

    async def library():
        return {"projectId": "workmethods", "teams": [], "experts": experts}

    monkeypatch.setattr(pragma_projects, "team_library", library)
    client = expert_preferences
    client.post("/api/preferences/expert-shortcuts", json={"agent_id": "expert-a", "pinned": True})
    for _ in range(2):
        saved = client.post("/api/preferences/expert-shortcuts", json={"target": target, "pinned": True})
        assert saved.status_code == 200, saved.text
        assert saved.json()["expert_shortcuts"] == [{"kind": "expert", "id": "expert-a"}, target]
    experts[0]["projectSource"]["revision"] = 4
    assert client.get("/api/preferences").json()["expert_shortcuts"][-1] == target
    assert client.get("/api/preferences").json()["expert_shortcut_ids"] == ["expert-a"]
    experts.clear()
    assert client.post("/api/preferences/expert-shortcuts", json={"target": target, "pinned": True}).status_code == 400
    assert client.post("/api/preferences/expert-shortcuts", json={"target": target, "pinned": False}).status_code == 200
    for invalid in [{**target, "ref": "team:2222222222222222"}, {**target, "projectId": "other"}, {**target, "revision": 4}]:
        assert client.post("/api/preferences/expert-shortcuts", json={"target": invalid, "pinned": True}).status_code == 422

    async def offline():
        raise AssertionError("Removing a favorite must not require reading the Project")

    monkeypatch.setattr(pragma_projects, "team_library", offline)
    assert client.post("/api/preferences/expert-shortcuts", json={"target": target, "pinned": False}).status_code == 200


def test_mixed_shortcut_mutations_keep_other_windows(expert_preferences) -> None:
    from src.preferences_storage import load_preferences, save_expert_shortcut, save_work_method_shortcut, save_theme

    team = {"kind": "team", "projectId": "workmethods", "ref": "team:1111111111111111"}
    start = Barrier(3)

    def apply(action):
        start.wait(timeout=5)
        action()

    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = [pool.submit(apply, action) for action in [
            lambda: save_expert_shortcut("expert-a", True),
            lambda: save_work_method_shortcut(team, True), lambda: save_theme("dark"),
        ]]
        for future in futures:
            future.result(timeout=5)
    result = load_preferences()
    assert len(result["expert_shortcuts"]) == 2
    assert team in result["expert_shortcuts"]
    assert result["expert_shortcut_ids"] == ["expert-a"]
    assert result["active_theme_id"] == "dark"


def test_failed_replacement_preserves_existing_preferences(
    expert_preferences, monkeypatch,
) -> None:
    from src import preferences_storage

    preferences_storage.save_expert_shortcut("expert-a", True)
    path = preferences_storage.preferences_dir() / "preferences.json"
    before = path.read_bytes()

    def failed_replace(*_args):
        raise OSError("read-only destination")

    monkeypatch.setattr(preferences_storage.os, "replace", failed_replace)
    with pytest.raises(OSError, match="read-only destination"):
        preferences_storage.save_expert_shortcut("expert-b", True)
    assert path.read_bytes() == before
    assert not list(path.parent.glob(".preferences-*.tmp"))


def test_runtime_preferences_routes_round_trip_and_clear_memory(
    tmp_path, monkeypatch
) -> None:
    from src.cross_session_memory import add_entry
    from src.main import app

    monkeypatch.setenv("CLUTCH_STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path / "preferences"))
    client = TestClient(app)

    rules = [{"pattern": "rm\\s+-rf", "action": "deny"}]
    saved_rules = client.post(
        "/api/preferences/permission-rules", json={"rules": rules}
    )
    assert saved_rules.status_code == 200
    assert client.get("/api/preferences/permission-rules").json()["rules"] == rules

    assert client.post(
        "/api/preferences/strict-sandbox", json={"enabled": True}
    ).status_code == 200
    assert client.get("/api/preferences/strict-sandbox").json() == {
        "strict_sandbox": True
    }
    assert client.post(
        "/api/preferences/allow-network", json={"enabled": False}
    ).status_code == 200
    assert client.get("/api/preferences/allow-network").json() == {
        "allow_network": False
    }

    enabled = client.post(
        "/api/preferences/cross-session-memory", json={"enabled": True}
    )
    assert enabled.status_code == 200
    add_entry("Keep answers concise")
    current = client.get("/api/preferences/cross-session-memory")
    assert current.status_code == 200
    assert current.json()["enabled"] is True
    assert current.json()["entries"][0]["text"] == "Keep answers concise"

    cleared = client.post("/api/preferences/cross-session-memory/clear")
    assert cleared.status_code == 200
    assert cleared.json()["cleared"] == 1
    assert cleared.json()["entries"] == []


def test_preference_endpoints_are_owned_by_preferences_router() -> None:
    from src.main import app
    from src.routes.preferences import router

    endpoints = {
        route.path: route.endpoint.__module__
        for route in router.routes
        if hasattr(route, "endpoint")
    }
    assert endpoints["/api/preferences/permission-mode"] == "src.routes.preferences"
    assert endpoints["/api/preferences/cross-session-memory"] == (
        "src.routes.preferences"
    )
    assert any(
        getattr(route, "original_router", None) is router for route in app.routes
    )
