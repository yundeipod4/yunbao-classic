"""Catalog -> favorites -> native preparation using real UI, HTTP and Project."""
from __future__ import annotations

import asyncio
import os
import socket
from pathlib import Path

import pytest
import uvicorn

from test_pragma_task_host import bindings
from test_pragma_projects import native_project, create_native_fixture


@pytest.mark.parametrize("journey", ["project-expert-favorites", "expert-examples"])
async def test_project_expert_favorite_journey(native_project, monkeypatch, tmp_path, journey):
    if os.environ.get("YUNBAO_TEST_PRAGMA_BROWSER") != "1":
        pytest.skip("Explicit browser integration opt-in required")
    from src.agent_storage import list_agents, save_agents
    from src.main import app
    from src.preferences_storage import save_language, save_onboarding_completed

    binding, home = native_project
    _, models, _, workspace, roles = binding
    for role in roles:
        role.update(description="核对材料并交付证据。", tags=["材料核查"], deliverables=[])
    save_agents(roles)
    before = list_agents()
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    await create_native_fixture(native_project, example_prompts=["请核对材料，列出还缺哪些依据。"])
    save_language("zh")
    save_onboarding_completed()
    repo = Path(__file__).resolve().parents[3]
    evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(tmp_path / "evidence"))) / journey
    evidence.mkdir(parents=True, exist_ok=True)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    backend = uvicorn.Server(uvicorn.Config(app, lifespan="off", log_level="warning"))
    serving = asyncio.create_task(backend.serve(sockets=[sock]))
    browser = None
    try:
        async with asyncio.timeout(10):
            while not backend.started:
                if serving.done():
                    await serving
                await asyncio.sleep(0.01)
        with evidence.joinpath("browser.log").open("w") as output:
            browser = await asyncio.create_subprocess_exec(
                "node", str(repo / f"e2e/helpers/{journey}-browser.mjs"),
                f"http://127.0.0.1:{sock.getsockname()[1]}", str(workspace), str(evidence),
                cwd=repo, stdout=output, stderr=asyncio.subprocess.STDOUT,
            )
            await asyncio.wait_for(browser.wait(), 180)
        assert browser.returncode == 0, evidence.joinpath("browser.log").read_text()
        assert list_agents() == before
        assert not (home / "data/missions").exists(), "Favorites must not execute"
    finally:
        if browser and browser.returncode is None:
            browser.terminate()
            await browser.wait()
        backend.should_exit = True
        await serving
        sock.close()
