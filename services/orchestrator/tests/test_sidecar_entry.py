from __future__ import annotations

import sidecar_entry
import json
import logging
import pytest


@pytest.fixture(autouse=True)
def close_diagnostic_handlers():
    logger=logging.getLogger("yunbao.lifecycle")
    before=list(logger.handlers)
    yield
    for handler in list(logger.handlers):
        if handler not in before:
            logger.removeHandler(handler)
            handler.close()


def test_packaged_entry_keeps_bounded_readable_diagnostics(monkeypatch,tmp_path):
    from src.chat_lifecycle_delivery import configure_delivery_diagnostics, log_delivery_diagnostic

    monkeypatch.setattr(sidecar_entry.uvicorn.Server,"run",lambda *_args,**_kwargs:None)
    sidecar_entry.main()
    handler=configure_delivery_diagnostics(tmp_path / "logs")
    assert handler.maxBytes==1_048_576 and handler.backupCount==2
    log_delivery_diagnostic("turn_no_progress",run_id="r",turn_id="t",pending_events=4)
    handler.flush()
    entries=[json.loads(line) for line in (tmp_path / "logs/lifecycle.log").read_text().splitlines()]
    assert len(entries)==1
    assert entries[0]["run_id"]=="r" and entries[0]["turn_id"]=="t"
    assert entries[0]["source"]=="chat_lifecycle_delivery"
    assert entries[0]["pending_events"]==4


@pytest.mark.parametrize(("configured", "expected"), [(None, 8125), ("8135", 8135)])
def test_sidecar_entry_binds_only_the_selected_loopback_port(monkeypatch, configured, expected):
    calls = []
    if configured is None:
        monkeypatch.delenv("YUNBAO_SIDECAR_PORT", raising=False)
    else:
        monkeypatch.setenv("YUNBAO_SIDECAR_PORT", configured)
    monkeypatch.setattr(sidecar_entry.uvicorn.Server, "run", lambda server: calls.append(server.config))
    sidecar_entry.main()
    config, = calls
    assert (config.host, config.port, config.log_level) == ("127.0.0.1", expected, "info")


@pytest.mark.asyncio
async def test_quit_checkpoints_experts_while_http_is_still_draining(monkeypatch):
    import asyncio
    from src import pragma_task_host

    checkpoint = asyncio.Event()
    entered_drain = asyncio.Event()

    async def close_hosts():
        await entered_drain.wait()
        checkpoint.set()

    async def drain(self, sockets=None):
        entered_drain.set()
        await checkpoint.wait()

    monkeypatch.setattr(pragma_task_host, "shutdown_task_hosts", close_hosts)
    monkeypatch.setattr(sidecar_entry.uvicorn.Server, "shutdown", drain)
    server = sidecar_entry.WorkstationServer(sidecar_entry.uvicorn.Config("src.main:app"))
    await asyncio.wait_for(server.shutdown(), timeout=1)
    assert checkpoint.is_set()
