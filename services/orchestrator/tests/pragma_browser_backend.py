"""Run existing expert browser scenarios against source or a signed App backend."""

import asyncio
import json
import os
import signal
import socket
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import TYPE_CHECKING

import httpx

if TYPE_CHECKING:
    from src.llm.router import LLMProviderRouter


@asynccontextmanager
async def pragma_browser_backend(
    tmp_path: Path, models: "LLMProviderRouter", evidence: Path,
) -> AsyncIterator[str]:
    app_path = os.environ.get("YUNBAO_TEST_FROZEN_APP")
    if not app_path:
        import uvicorn
        from src.main import app

        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            address = f"http://127.0.0.1:{sock.getsockname()[1]}"
            backend = uvicorn.Server(uvicorn.Config(
                app, host="127.0.0.1", port=0, lifespan="off", log_level="warning",
            ))
            serving = asyncio.create_task(backend.serve(sockets=[sock]))
            try:
                async with asyncio.timeout(10):
                    while not backend.started:
                        if serving.done():
                            await serving
                        await asyncio.sleep(0.01)
                yield address
            finally:
                backend.should_exit = True
                await serving
        return

    from src.custom_models import add_custom_model
    from src.model_config_path import config_path
    from src.models_config import save_router
    from src.workspace import list_workspaces

    app = Path(app_path).resolve(strict=True)
    resources = app / "Contents/Resources"
    manifest = json.loads((resources / "yunbao-build-info.json").read_text())
    bundle = resources / "pragma-runtime"
    assert Path(os.environ["YUNBAO_TEST_PRAGMA_BUNDLE"]).resolve() == bundle.resolve()
    assert not manifest["source_dirty"]
    # Persist through the original model owner. The frozen process cannot use
    # the in-process get_router patch or credentials from the developer Home.
    assert config_path().resolve().is_relative_to(tmp_path.resolve())
    pragma_home = Path(os.environ["YUNBAO_PRAGMA_HOME"]).resolve()
    assert pragma_home.is_relative_to(tmp_path.resolve())
    for model in list(models._models.values()):
        add_custom_model(models, name=model.name, model_id=model.id,
                         api_model=model.api_model, provider_id=model.provider_id,
                         base_url=model.base_url, model_kind="chat",
                         capabilities=list(model.capabilities),
                         api_key=models.get_api_key(model.provider_id))
    models.set_active_model("connection-a")
    save_router(models)
    home = tmp_path / "frozen-home"
    home.mkdir()
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
    address = f"http://127.0.0.1:{port}"
    env = {
        "HOME": str(home), "TMPDIR": str(tmp_path), "PATH": "/usr/bin:/bin",
        "LANG": "en_US.UTF-8", "CLUTCH_USE_KEYCHAIN": "0",
        "YUNBAO_STORAGE_DIR": str(tmp_path), "CLUTCH_STORAGE_DIR": str(tmp_path),
        "CLUTCH_RUN_HISTORY_DIR": str(tmp_path),
        "CLUTCH_AGENTS_DIR": str(tmp_path / "agents"),
        "CLUTCH_SKILLS_DIR": str(tmp_path / "registry"),
        "CLUTCH_MODELS_CONFIG": str(config_path()),
        "YUNBAO_PRAGMA_HOME": str(pragma_home),
        "YUNBAO_PRAGMA_BUNDLE": str(bundle), "YUNBAO_SIDECAR_PORT": str(port),
        "YUNBAO_SIDECAR_TOKEN": "",
        # Isolate startup catalog/prefetch traffic too. The only model service
        # is the test's loopback HTTP provider; no production bypass flag.
        "HTTPS_PROXY": "http://127.0.0.1:1", "HTTP_PROXY": "http://127.0.0.1:1",
        "NO_PROXY": "127.0.0.1,localhost",
    }
    with evidence.joinpath("frozen-sidecar.log").open("w") as output:
        process = await asyncio.create_subprocess_exec(
            str(app / "Contents/MacOS/orchestrator"), cwd=tmp_path, env=env,
            stdout=output, stderr=asyncio.subprocess.STDOUT, start_new_session=True,
        )
        try:
            async with httpx.AsyncClient(base_url=address, trust_env=False) as client:
                async with asyncio.timeout(45):
                    while True:
                        assert process.returncode is None, evidence.joinpath("frozen-sidecar.log").read_text()
                        try:
                            response = await client.get("/health")
                            response.raise_for_status()
                            health = response.json()
                            break
                        except httpx.ConnectError:
                            await asyncio.sleep(0.05)
                assert health["build_id"] == manifest["build_id"]
                assert health["source_commit"] == manifest["source_commit"]
                assert health["source_dirty"] is False
                # clear_workspace_for_tests disables persistence in the source
                # fixture. Authorize its same directories through the real API.
                workspaces = list_workspaces()
                for workspace in workspaces["workspaces"]:
                    assert Path(workspace["workspace_path"]).resolve().is_relative_to(tmp_path.resolve())
                    reply = await client.post("/api/workspaces", json={"path": workspace["workspace_path"]})
                    reply.raise_for_status()
                    assert reply.json()["id"] == workspace["id"]
                if workspaces["active_id"]:
                    reply = await client.post(f"/api/workspaces/{workspaces['active_id']}/activate")
                    reply.raise_for_status()
                evidence.joinpath("frozen-build.json").write_text(json.dumps({
                    "app": str(app), "build_id": health["build_id"],
                    "source_commit": health["source_commit"], "source_dirty": False,
                    "port": port, "native_window_verified": False,
                }, ensure_ascii=False, indent=2))
            yield address
        finally:
            if process.returncode is None:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    await asyncio.wait_for(process.wait(), 15)
                except TimeoutError:
                    os.killpg(process.pid, signal.SIGKILL)
                    await process.wait()
