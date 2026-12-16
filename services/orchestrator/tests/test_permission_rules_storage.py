"""Permission policy errors must never be indistinguishable from no rules."""

import json

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def rules_path(tmp_path, monkeypatch):
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path))
    return tmp_path / "permission_rules.json"


@pytest.mark.parametrize("body", [{}, {"rules": None}, {"rules": [{}]},
    {"rules": [{"pattern": "", "action": "deny"}]},
    {"rules": [{"pattern": "git", "action": "oops"}]},
    {"rules": [{"pattern": 123, "action": "deny"}]}])
def test_invalid_save_preserves_policy(rules_path, body):
    from src.main import app

    original = '[{"pattern":"git","action":"deny"}]'
    rules_path.write_text(original)
    response = TestClient(app).post("/api/preferences/permission-rules", json=body)
    assert response.status_code == 422
    assert rules_path.read_text() == original


@pytest.mark.parametrize("content", ['{broken', '{}', '[{}]', '[{"pattern":"git","action":"oops"}]'])
def test_corrupt_policy_is_visible_and_blocks_gate(rules_path, content):
    from src.main import app
    from src.permission_rules import resolve_tool_gate

    rules_path.write_text(content)
    response = TestClient(app, raise_server_exceptions=False).get("/api/preferences/permission-rules")
    assert response.status_code == 500
    assert "permission-rules" in response.json()["detail"]["message"]
    with pytest.raises(RuntimeError, match="permission-rules"):
        resolve_tool_gate(tool_name="run_terminal_cmd", func_args={"command": "git push"}, permission_mode="full")
    assert rules_path.read_text() == content


def test_failed_replace_does_not_truncate_existing_rules(rules_path, monkeypatch):
    import os
    from src.permission_rules import save_permission_rules

    rules_path.write_text('[{"pattern":"git","action":"deny"}]')
    before = rules_path.read_bytes()
    def fail(*_args):
        raise OSError("disk unavailable")
    monkeypatch.setattr(os, "replace", fail)
    with pytest.raises(OSError, match="disk unavailable"):
        save_permission_rules([{"pattern": "echo", "action": "ask"}])
    assert rules_path.read_bytes() == before
    assert list(rules_path.parent.iterdir()) == [rules_path]


def test_missing_file_and_explicit_clear_are_valid(rules_path):
    from src.permission_rules import load_permission_rules, save_permission_rules, resolve_tool_gate

    assert load_permission_rules() == []
    saved = save_permission_rules([{"pattern": " ^git push ", "action": "DENY"}, {"pattern": "git", "action": "allow"}])
    assert json.loads(rules_path.read_text()) == saved
    assert resolve_tool_gate(tool_name="run_terminal_cmd", func_args={"command": "git push"}, permission_mode="full") == "deny"
    assert save_permission_rules([]) == []
