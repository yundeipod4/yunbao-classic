"""Pytest collection must never resolve the user's Yunbao data directory."""

from __future__ import annotations

import os
from pathlib import Path

from src.storage_helper import get_storage_dir


COLLECTION_STORAGE_DIR = get_storage_dir()


def test_collection_uses_an_explicit_isolated_storage_root() -> None:
    real_dev_storage = (
        Path.home() / "Library" / "Application Support" / "yunbao-workstation-dev"
    )

    assert os.environ.get("YUNBAO_STORAGE_DIR")
    assert COLLECTION_STORAGE_DIR != real_dev_storage
