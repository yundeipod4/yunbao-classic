"""Flow editing uses the original Project service; validation never starts work."""
import asyncio
import json
import os
from copy import deepcopy
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from src.agent_storage import list_agents
from src.pragma_task_host import active_hosts
from src.routes.expert_teams import router
from test_pragma_projects import bindings, create_native_fixture, native_project


def client_for_editor():
    app = FastAPI()
    app.include_router(router)
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def flow_draft(native):
    resource = next(item for item in native["snapshot"]["resources"]
                    if item["kind"] == "Flow" and "flow:" + item["metadata"]["id"] == native["refs"]["flow"])
    return {"base_revision": native["snapshot"]["revision"], "resource": deepcopy(resource),
            "supporting_resources": [], "required_unchanged_refs": []}


async def test_flow_editor_validates_and_publishes_original_graph_without_running(native_project):
    native = await create_native_fixture(native_project, flow_source=True, flow_execution=True, flow_rework=True)
    agents, hosts = list_agents(), dict(active_hosts)
    draft = flow_draft(native)
    draft["resource"]["metadata"]["name"] = "审核与返工流程"
    draft["resource"]["spec"]["graph"]["loops"]["rework"]["maxIterations"] = 3
    async with client_for_editor() as client:
        before = await client.get("/api/expert-teams/flow-editor", params={"revision": draft["base_revision"]})
        assert before.status_code == 200, before.text
        assert before.json()["resources"] == native["snapshot"]["resources"]
        checked = await client.post("/api/expert-teams/flow-editor/validate", json=draft)
        assert checked.status_code == 200, checked.text
        assert not any(item["severity"] == "error" for item in checked.json()["diagnostics"])
        assert (await client.get("/api/expert-teams/flow-editor")).json() == before.json()
        publish = {**draft, "publication_id": str(uuid4())}
        saved = await client.post("/api/expert-teams/flow-editor/publish", json=publish)
        assert saved.status_code == 200, saved.text
        result = saved.json()
        assert result["revision"] == draft["base_revision"] + 1
        assert result["savedRef"] == native["refs"]["flow"]
        assert next(item for item in result["resources"] if item["metadata"]["id"] == draft["resource"]["metadata"]["id"]) == draft["resource"]
        assert (await client.post("/api/expert-teams/flow-editor/publish", json=publish)).json() == result
        # The original accepted revision remains readable after editing.
        assert (await client.get("/api/expert-teams/flow-editor", params={"revision": draft["base_revision"]})).json() == before.json()
        changed = deepcopy(publish)
        changed["resource"]["metadata"]["name"] = "不同内容复用回执"
        conflict = await client.post("/api/expert-teams/flow-editor/publish", json=changed)
        assert conflict.status_code == 409, conflict.text
        assert conflict.json()["detail"]["code"] == "FLOW_PUBLICATION_CONFLICT"
    assert list_agents() == agents and dict(active_hosts) == hosts
    assert not (native_project[1] / "data/missions").exists()


async def test_flow_editor_rejects_invalid_graph_and_non_flow_writes(native_project):
    native = await create_native_fixture(native_project, flow_source=True, flow_execution=True)
    draft = flow_draft(native)
    async with client_for_editor() as client:
        before = (await client.get("/api/expert-teams/flow-editor")).json()
        draft["resource"]["spec"]["graph"]["start"] = "missing_step"
        checked = await client.post("/api/expert-teams/flow-editor/validate", json=draft)
        assert checked.status_code == 200, checked.text
        assert any(item["severity"] == "error" for item in checked.json()["diagnostics"])
        saved = await client.post("/api/expert-teams/flow-editor/publish", json={**draft, "publication_id": str(uuid4())})
        assert saved.status_code == 422, saved.text
        for replacement in ["resource", "supporting_resources"]:
            invalid = flow_draft(native)
            expert = next(item for item in native["snapshot"]["resources"] if item["kind"] == "Expert")
            invalid[replacement] = expert if replacement == "resource" else [expert]
            response = await client.post("/api/expert-teams/flow-editor/publish", json={**invalid, "publication_id": str(uuid4())})
            assert response.status_code == 422, response.text
        assert (await client.get("/api/expert-teams/flow-editor")).json() == before
        missing = await client.get("/api/expert-teams/flow-editor", params={"revision": 999})
        assert missing.status_code == 409, missing.text


async def test_flow_editor_merges_other_edits_but_rejects_changed_target_or_dependency(native_project):
    native = await create_native_fixture(native_project, flow_source=True, flow_execution=True)
    first = flow_draft(native)
    second = deepcopy(first)
    second["resource"]["metadata"]["id"] = "0123456789abcdef"
    second["resource"]["metadata"]["name"] = "另一流程"
    async with client_for_editor() as client:
        saved = await client.post("/api/expert-teams/flow-editor/publish", json={**second, "publication_id": str(uuid4())})
        assert saved.status_code == 200, saved.text
        first["resource"]["metadata"]["name"] = "原流程修改"
        accepted = await client.post("/api/expert-teams/flow-editor/publish", json={**first, "publication_id": str(uuid4())})
        assert accepted.status_code == 200, accepted.text
        assert {item["metadata"]["name"] for item in accepted.json()["resources"] if item["kind"] == "Flow"} >= {"另一流程", "原流程修改"}
        stale = deepcopy(first)
        stale["resource"]["metadata"]["name"] = "过期改稿"
        rejected = await client.post("/api/expert-teams/flow-editor/publish", json={**stale, "publication_id": str(uuid4())})
        assert rejected.status_code == 409, rejected.text
        second["resource"]["metadata"]["name"] = "依赖变化"
        second["base_revision"] = saved.json()["revision"]
        second["required_unchanged_refs"] = [native["refs"]["flow"]]
        rejected = await client.post("/api/expert-teams/flow-editor/publish", json={**second, "publication_id": str(uuid4())})
        assert rejected.status_code == 409, rejected.text
        assert (await client.get("/api/expert-teams/flow-editor")).json()["revision"] == accepted.json()["revision"]


async def test_flow_editor_atomic_runtime_support_and_unknown_fields_survive_retry(native_project):
    native = await create_native_fixture(native_project, flow_source=True, flow_execution=True)
    draft = flow_draft(native)
    profile = deepcopy(next(item for item in native["snapshot"]["resources"] if item["kind"] == "RuntimeProfile"))
    profile["metadata"]["id"] = "0123456789abcdeg"
    profile["metadata"]["name"] = "节点独立运行配置"
    draft["supporting_resources"] = [profile]
    draft["resource"]["spec"]["graph"]["steps"]["produce"]["runtime"]["ref"] = "runtime-profile:" + profile["metadata"]["id"]
    draft["resource"]["spec"]["futureReviewPolicy"] = {"evidenceRequired": True}
    publish = {**draft, "publication_id": str(uuid4())}
    async with client_for_editor() as client:
        # Concurrent duplicate delivery is one original Project publication.
        replies = await asyncio.gather(*(client.post("/api/expert-teams/flow-editor/publish", json=publish) for _ in range(2)))
        assert all(reply.status_code == 200 for reply in replies), [reply.text for reply in replies]
        saved = replies[0].json()
        assert replies[1].json() == saved
        assert saved["revision"] == draft["base_revision"] + 1
        assert next(item for item in saved["resources"] if item["metadata"]["id"] == profile["metadata"]["id"]) == profile
        edit = deepcopy(draft)
        edit["base_revision"] = saved["revision"]
        edit["supporting_resources"] = []
        edit["resource"]["metadata"]["description"] = "修改说明，不清除未知扩展"
        del edit["resource"]["spec"]["futureReviewPolicy"]
        updated = await client.post("/api/expert-teams/flow-editor/publish", json={**edit, "publication_id": str(uuid4())})
        assert updated.status_code == 200, updated.text
        resource = next(item for item in updated.json()["resources"] if "flow:" + item["metadata"]["id"] == saved["savedRef"])
        assert resource["spec"]["futureReviewPolicy"] == {"evidenceRequired": True}
        # A later revision cannot replace the durable response to the first save.
        assert (await client.post("/api/expert-teams/flow-editor/publish", json=publish)).json() == saved
        checked = await client.post("/api/expert-teams/flow-source", json={"projectId": "workmethods", "revision": updated.json()["revision"], "ref": saved["savedRef"]})
        assert checked.status_code == 200, checked.text
        assert any(item["metadata"]["id"] == profile["metadata"]["id"] for item in checked.json()["resources"])


async def test_flow_editor_can_create_in_empty_project_and_rejects_incomplete_runtime_batch(native_project):
    # A human-only Flow is valid without a fabricated coordinator or model.
    bundle = Path(os.environ["YUNBAO_TEST_PRAGMA_BUNDLE"])
    process = await asyncio.create_subprocess_exec(str(bundle / "bin/node"), "--input-type=module", "-e",
        "const {loadPragmaSdk}=await import(process.argv[1]);"
        "const sdk=await loadPragmaSdk({bundle:process.argv[2]});"
        "console.log(sdk.ast.PRAGMA_DSL_WRITE_API_VERSION);",
        (bundle / "host/sdk.mjs").as_uri(), str(bundle),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    stdout, stderr = await process.communicate()
    assert process.returncode == 0, stderr.decode()
    resource = {"apiVersion": stdout.decode().strip(), "kind": "Flow", "metadata": {
        "id": "0123456789abcdef", "name": "人工确认流程", "description": "只做明确人工确认。", "tags": []}, "spec": {
        "graph": {"start": "review", "steps": {"review": {"human": {
            "selectionMode": "single", "prompt": {"segments": [{"text": "是否接受？"}]},
            "options": [{"value": "accept", "label": "接受"}, {"value": "reject", "label": "不接受"}]} }},
            "transitions": {"review": {"end": True}}, "loops": {}}}}
    async with client_for_editor() as client:
        empty = await client.get("/api/expert-teams/flow-editor", params={"revision": 0})
        assert empty.status_code == 200 and empty.json()["revision"] == 0
        body = {"resource": resource, "base_revision": 0, "publication_id": str(uuid4())}
        created = await client.post("/api/expert-teams/flow-editor/publish", json=body)
        assert created.status_code == 200, created.text
        assert created.json()["revision"] == 1
        # A bad supporting resource must not leave the edited Flow published.
        body["base_revision"] = 1
        body["publication_id"] = str(uuid4())
        body["resource"]["metadata"]["name"] = "不能部分保存"
        body["supporting_resources"] = [{"kind": "RuntimeProfile"}]
        rejected = await client.post("/api/expert-teams/flow-editor/publish", json=body)
        assert rejected.status_code == 422, rejected.text
        assert (await client.get("/api/expert-teams/flow-editor")).json()["revision"] == 1


@pytest.mark.skipif(os.environ.get("YUNBAO_TEST_PRAGMA_BROWSER") != "1", reason="explicit browser integration")
async def test_flow_editor_browser_transport_replays_committed_publication(native_project):
    import socket
    import uvicorn

    native = await create_native_fixture(native_project, flow_source=True, flow_execution=True, flow_rework=True)
    agents, hosts = list_agents(), dict(active_hosts)
    app = FastAPI()
    app.include_router(router)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    backend = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, lifespan="off", log_level="warning"))
    serving = asyncio.create_task(backend.serve(sockets=[sock]))
    repo = Path(__file__).resolve().parents[3]
    evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(native_project[1] / "browser-evidence"))) / "flow-editor-transport"
    evidence.mkdir(parents=True, exist_ok=True)
    browser = None
    try:
        async with asyncio.timeout(10):
            while not backend.started:
                if serving.done():
                    await serving
                await asyncio.sleep(0.01)
        with evidence.joinpath("browser.log").open("w") as output:
            browser = await asyncio.create_subprocess_exec("node", str(repo / "e2e/helpers/flow-editor-transport-browser.mjs"),
                f"http://127.0.0.1:{sock.getsockname()[1]}", str(evidence), native["refs"]["flow"],
                cwd=repo, stdout=output, stderr=asyncio.subprocess.STDOUT)
            await asyncio.wait_for(browser.wait(), 120)
        assert browser.returncode == 0, evidence.joinpath("browser.log").read_text()
        result = json.loads(evidence.joinpath("result.json").read_text())
        assert result["publishedRevision"] == native["snapshot"]["revision"] + 1
        assert result["sameRequestReplay"] and result["finalRevision"] == result["publishedRevision"]
        assert list_agents() == agents and dict(active_hosts) == hosts
        assert not (native_project[1] / "data/missions").exists()
    finally:
        try:
            if browser and browser.returncode is None:
                browser.terminate()
                await browser.wait()
        finally:
            backend.should_exit = True
            await serving
