"""Dependency-neutral location for the shared model configuration file."""

from __future__ import annotations

import os
from pathlib import Path


CONFIG_ENV = "CLUTCH_MODELS_CONFIG"


def config_path() -> Path:
    override = os.environ.get(CONFIG_ENV)
    if override:
        return Path(override)

    from src.storage_helper import get_storage_dir

    return get_storage_dir() / "models.json"
