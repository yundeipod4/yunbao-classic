"""Automatic normal Host exit may race the original Sidecar cleanup request."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from src.pragma_source import PragmaSourceError
from src.pragma_task_host import PragmaTaskHost


@pytest.mark.parametrize("exit_code,error_code,late_failure", [
    (0, "PRAGMA_HOST_EXITED", False),
    (1, "PRAGMA_HOST_EXITED", False),
    (0, "PRAGMA_HOST_TRANSPORT_FAILED", False),
    (0, "PRAGMA_HOST_EXITED", True),
])
async def test_close_racing_eof_only_accepts_reaped_success(exit_code, error_code, late_failure):
    host = PragmaTaskHost({}, None, run_id="run_test", mission_id="mission_test")
    host.process = SimpleNamespace(returncode=None)
    error = PragmaSourceError(503, error_code, "original transport result")
    host.request = AsyncMock(side_effect=error)

    async def reap():
        host.process.returncode = exit_code
        if late_failure:
            host.failure = PragmaSourceError(502, "PRAGMA_HOST_TRANSPORT_FAILED", "late protocol failure")

    host._reap = AsyncMock(side_effect=reap)
    if exit_code == 0 and error_code == "PRAGMA_HOST_EXITED" and not late_failure:
        await asyncio.gather(host.close(), host.close())
    else:
        with pytest.raises(PragmaSourceError) as caught:
            await host.close()
        assert caught.value is (host.failure or error)
    host.request.assert_awaited_once_with("shutdown", {})
    host._reap.assert_awaited_once()
