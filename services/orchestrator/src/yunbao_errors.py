"""Shared Yunbao data-domain errors without artifact/data reverse imports."""

from __future__ import annotations


class YunbaoDataError(Exception):
    """Data directory missing or a requested path escaped its owner root."""


class WorkspaceError(PermissionError):
    """Raised when workspace is missing or path is outside whitelist."""
