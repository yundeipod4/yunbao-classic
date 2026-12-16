"""Font size preference persistence and endpoints."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.main import app
from src.preferences_storage import DEFAULT_FONT_SIZE, load_preferences, preferences_dir

client = TestClient(app)


@pytest.fixture
def preferences_data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    target = tmp_path / "preferences"
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(target))
    return target


def test_default_font_size_when_missing(preferences_data_dir: Path) -> None:
    response = client.get("/api/preferences")

    assert response.status_code == 200
    assert response.json()["font_size"] == DEFAULT_FONT_SIZE
    assert preferences_dir() == preferences_data_dir


def test_save_and_load_font_size(preferences_data_dir: Path) -> None:
    response = client.post("/api/preferences/font-size", json={"font_size": "xlarge"})

    assert response.status_code == 200
    assert response.json()["font_size"] == "xlarge"
    assert load_preferences()["font_size"] == "xlarge"

    reload = client.get("/api/preferences")
    assert reload.json()["font_size"] == "xlarge"


def test_rejects_unknown_font_size(preferences_data_dir: Path) -> None:
    response = client.post("/api/preferences/font-size", json={"font_size": "giant"})

    assert response.status_code == 400
    assert load_preferences()["font_size"] == DEFAULT_FONT_SIZE


@pytest.mark.parametrize(
    ("legacy", "canonical"),
    [("default", "medium"), ("xxlarge", "xlarge"), ("14px", "medium")],
)
def test_legacy_font_size_is_losslessly_mapped(
    preferences_data_dir: Path,
    legacy: str,
    canonical: str,
) -> None:
    preferences_data_dir.mkdir(parents=True)
    (preferences_data_dir / "preferences.json").write_text(
        json.dumps({"font_size": legacy}),
        encoding="utf-8",
    )

    response = client.get("/api/preferences")

    assert response.status_code == 200
    assert response.json()["font_size"] == canonical


def test_legacy_client_post_is_normalized(preferences_data_dir: Path) -> None:
    response = client.post("/api/preferences/font-size", json={"font_size": "default"})

    assert response.status_code == 200
    assert response.json()["font_size"] == "medium"
    assert load_preferences()["font_size"] == "medium"
