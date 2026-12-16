"""Flow uses the existing task API/Host, original compiler and exact approvals."""
from copy import deepcopy
from uuid import uuid4

import pytest

from test_pragma_task_host import bindings
from test_pragma_projects import native_project, create_native_fixture
from test_pragma_native_experts import native_snapshot


def flow_request(request):
    return type(request).model_validate({**request.model_dump(), "executor_kind": "flow", "coordinator": None,
        "members": [{"expert_id": "pragma:workmethods:expert:" + "2" * 16, "model_id": "connection-b"}],
        "source": {"projectId": "workmethods", "revision": 3, "ref": "flow:" + "6" * 16},
        "flow_input": {"goal": "ORIGINAL_GOAL"}})


def flow_snapshot():
    snapshot = native_snapshot()
    snapshot.update(ref="flow:" + "6" * 16, externalRefs=[])
    snapshot["resources"].append({"kind": "Flow", "metadata": {"id": "6" * 16}, "spec": {
        "graph": {"steps": {"second": {"runtime": {"ref": "runtime-profile:" + "3" * 16,
            "modelSelection": {"model": {"providerId": "connection-a", "modelId": "kimi-k3"}, "thinkingLevel": "high"}}}}}}})
    return snapshot


async def test_flow_preparation_reports_model_without_connection_as_configuration_error():
    from src.pragma_projects import flow_preparation
    from src.pragma_source import PragmaSourceError

    snapshot = flow_snapshot()
    del snapshot["resources"][0]["spec"]["config"]["providerId"]
    with pytest.raises(PragmaSourceError, match="模型连接"):
        await flow_preparation(snapshot)


async def test_flow_binding_keeps_no_coordinator_and_accepts_node_models_and_methods(bindings):
    from src.pragma_projects import bind_saved_flow
    from src.pragma_task_host import prepare_bound_tool, _validate_continuation_resources

    request, router, prepare, _, _ = bindings
    request = flow_request(request)
    snapshot = flow_snapshot()
    original = deepcopy(snapshot)
    bound = await bind_saved_flow(request.source, prepare(request, router, project_snapshot=snapshot), [], project_snapshot=snapshot)
    assert "coordinator" not in bound and len(bound["members"]) == 1
    assert set(bound["modelConfigs"]) == {"connection-a", "connection-b"}
    assert bound["flowInput"] == {"goal": "ORIGINAL_GOAL"}
    assert bound["members"][0]["modelSelection"]["thinkingLevel"] == "low"
    assert snapshot == original and "LOCAL_TEST_CREDENTIAL" not in repr(bound)
    prepare_bound_tool(bound, bound["members"][0]["role"]["id"], "read_file", {"path": "evidence.txt"})
    _validate_continuation_resources(bound, router)
    for members in [[], bound["members"] * 2, [{**bound["members"][0], "role": {**bound["members"][0]["role"], "projectSource": None}}]]:
        with pytest.raises(ValueError):
            await bind_saved_flow(request.source, {**bound, "members": members}, [], project_snapshot=snapshot)
    snapshot["externalRefs"] = ["expert:" + "7" * 16]
    with pytest.raises(ValueError, match="参与者"):
        await bind_saved_flow(request.source, bound, [], project_snapshot=snapshot)


@pytest.mark.parametrize("change", ["missing", "wrong-model", "thinking", "runtime", "source"])
def test_flow_binding_rejects_unavailable_node_configuration(bindings, change):
    request, router, prepare, _, _ = bindings
    request, snapshot = flow_request(request), flow_snapshot()
    selection = snapshot["resources"][-1]["spec"]["graph"]["steps"]["second"]["runtime"]["modelSelection"]
    if change == "missing":
        selection["model"]["providerId"] = "unselected"
    elif change == "wrong-model":
        selection["model"]["modelId"] = "another-api-model"
    elif change == "thinking":
        selection["thinkingLevel"] = "impossible"
    elif change == "runtime":
        snapshot["resources"][0]["spec"]["config"]["runtimeId"] = "not-configured"
    else:
        snapshot["revision"] = 99
    with pytest.raises(ValueError):
        prepare(request, router, project_snapshot=snapshot)


def test_flow_request_does_not_impersonate_team_or_guess_input(bindings):
    request, *_ = bindings
    good = flow_request(request).model_dump()
    for changed in [{"coordinator": request.coordinator.model_dump()}, {"instructions": "hidden rules"},
                    {"source": None}, {"executor_kind": "team"}]:
        with pytest.raises(ValueError):
            type(request).model_validate({**good, **changed})
    del good["flow_input"]
    with pytest.raises(ValueError):
        type(request).model_validate(good)


async def test_flow_native_expert_can_use_only_node_runtime_without_inventing_default(bindings):
    from src.pragma_projects import bind_saved_flow

    request, router, prepare, _, _ = bindings
    request, snapshot = flow_request(request), flow_snapshot()
    del snapshot["resources"][3]["spec"]["runtime"]
    request.members[0].model_id = None
    bound = await bind_saved_flow(request.source, prepare(request, router, project_snapshot=snapshot), [], project_snapshot=snapshot)
    assert "modelSelection" not in bound["members"][0]
    assert bound["modelConfigs"]["connection-a"]
    request.members[0].model_id = "connection-b"
    with pytest.raises(ValueError, match="默认模型"):
        prepare(request, router, project_snapshot=snapshot)


async def test_flow_context_binding_reuses_material_reader_and_preserves_native_visibility(bindings):
    from src.pragma_projects import bind_saved_flow

    request, router, prepare, workspace, _ = bindings
    request, snapshot = flow_request(request), flow_snapshot()
    key = "8" * 16
    ref = "context-store:" + key
    slot = {"ref": ref, "namespace": "evidence", "required": True}
    snapshot["resources"][3]["spec"]["contextStores"] = [slot]
    snapshot["resources"].extend([
        {"kind": "ContextStore", "metadata": {"id": key, "name": "原依据"}, "spec": {
            "adapter": "pragma.context.host@v1", "binding": "binding:yunbao.task-file." + key, "config": {"key": key}}},
        {"kind": "ExpertTeam", "metadata": {"id": "9" * 16}, "spec": {"contextStores": [
            {**slot, "required": False, "visibility": {"mode": "whitelist", "expertIds": ["2" * 16]}}]}},
    ])
    before = deepcopy(snapshot)
    bound = prepare(request, router, project_snapshot=snapshot)
    with pytest.raises(ValueError, match="资料文件"):
        await bind_saved_flow(request.source, bound, [], project_snapshot=snapshot)
    material = workspace / "context.txt"
    material.write_text("ORIGINAL_FLOW_CONTEXT")
    sources = [{"ref": ref, "path": str(material)}]
    selected = await bind_saved_flow(request.source, bound, sources, project_snapshot=snapshot)
    assert len(selected["contextBindings"]) == 1
    assert "ORIGINAL_FLOW_CONTEXT" in selected["contextBindings"][0]["content"]
    assert snapshot == before
    for wrong in [sources * 2, [{"ref": "context-store:" + "7" * 16, "path": str(material)}]]:
        with pytest.raises(ValueError):
            await bind_saved_flow(request.source, bound, wrong, project_snapshot=snapshot)


@pytest.mark.parametrize("node_only,browser_mode,collaboration,rework", [
    (False, False, False, None), (True, False, False, None),
    (False, True, False, None), (True, True, False, None),
    pytest.param(False, False, True, None, id="delegation-context"),
    pytest.param(False, False, False, "accept", id="rework-accept"),
    pytest.param(False, False, False, "limit", id="rework-limit"),
    pytest.param(False, False, False, "checkpoint", id="rework-cold-approval"),
    pytest.param(False, False, False, "skip-write", id="rework-skipped-approval"),
    pytest.param(False, True, False, "accept", id="browser-rework-accept"),
    pytest.param(False, True, False, "checkpoint", id="browser-rework-cold-approval"),
    pytest.param(False, True, False, "limit", id="browser-rework-limit"),
])
async def test_packaged_flow_api_subflow_node_model_approval_and_cold_response(native_project, monkeypatch, node_only, browser_mode, collaboration, rework):
    """Scripted HTTP only; actual API, bundled Host, Project, tools and disk."""
    import asyncio
    import json
    import threading
    import os
    from pathlib import Path
    from dataclasses import replace
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from src.pragma_projects import SavedFlowTarget, read_flow_definition
    from src.pragma_task_host import active_hosts, shutdown_task_hosts
    from src.routes.expert_teams import router as task_router
    from src.routes.runtime_sources import router as source_router
    from src.run_history import get_run_record

    if browser_mode and os.environ.get("YUNBAO_TEST_PRAGMA_BROWSER") != "1":
        pytest.skip("Explicit browser integration opt-in required")
    (request, models, _, workspace, _), home = native_project
    if browser_mode:
        from src.agent_storage import list_agents, save_agents
        roles = list_agents()
        for role in roles:
            if not role.get("builtin"):
                role.update(description="核对真实材料", tags=[], deliverables=[])
        save_agents(roles)
        monkeypatch.setattr("src.skills_storage.discover_user_skill_directories", lambda: [])
    wires, errors = [], []
    context_denials = set()

    def assert_context_denied(text, role):
        # Both SDKs deny the exact unmounted namespace. The newer SDK names
        # that discovery error specifically and offers a read-only next step.
        result = json.loads(text)
        assert result["ok"] is False and result["committed"] is False
        assert result["error"]["details"]["namespace"] == "evidence"
        if result["error"]["code"] == "store_unavailable":
            assert result["error"]["message"] == "Expert context store is not configured: evidence"
            assert "recovery" not in result
        else:
            assert result["error"]["code"] == "invalid_namespace"
            assert result["error"]["details"]["reason"] == "namespace_not_registered"
            assert result["recovery"]["tool"] == "list_context_stores"
            assert result["recovery"]["arguments"] == {}
        context_denials.add(role)
    production_visits = []
    host_processes = []
    if rework:
        from src.pragma_task_host import PragmaTaskHost
        drain_stderr = PragmaTaskHost._drain_stderr

        async def record_host_process(host):
            host_processes.append(host.process)
            await drain_stderr(host)

        monkeypatch.setattr(PragmaTaskHost, "_drain_stderr", record_host_process)
    workspace.joinpath("evidence.txt").write_text("FLOW_ACTUAL_EVIDENCE")
    patch = "*** Begin Patch\n*** Add File: .clutch/artifacts/flow-report.md\n+FLOW_ACTUAL_EVIDENCE\n*** End Patch"

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            try:
                wire = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                wires.append((self.path, wire))
                messages = wire["messages"]
                text = json.dumps(messages)
                if collaboration:
                    system = json.dumps([item for item in messages if item["role"] in ("system", "developer")])
                    if "ROLE_member" in system:
                        assert "Check evidence" in system and "Do not invent sources" in system
                        assert "Only on request" in system
                    else:
                        assert "Check evidence" not in system and "Do not invent sources" not in system
                assert "LATER_NATIVE_DEFINITION_MUST_NOT_REPLACE_ACCEPTED_TASK" not in text
                assert "LATER_FLOW_MUST_NOT_REPLACE_ACCEPTED_TASK" not in text
                call = None
                output = "FLOW_VERIFIED_RESULT"
                calls = {item["id"]: item["function"]["name"] for message in messages
                         for item in message.get("tool_calls", [])}
                results_by_name = {calls[item["tool_call_id"]]: item["content"] for item in messages
                                   if item.get("role") == "tool" and item.get("tool_call_id") in calls}
                if "FLOW_PRODUCE" in text:
                    assert self.path.startswith("/a/"), "Node override did not reach its accepted connection"
                    assert wire.get("reasoning_effort") == "high"
                    results = [item for item in messages if item.get("role") == "tool"]
                    if not results:
                        production_visits.append(len(wires))
                        call = ("read_file", {"path": "evidence.txt"})
                    elif "apply_patch" not in results_by_name or (
                        rework != "skip-write"
                        and "Execution checkpointed while waiting for human input:" in str(results_by_name["apply_patch"])
                    ):
                        # A paused tool result is not a write. Recreate that call only,
                        # as for the native member recovery in test_pragma_task_host.
                        if "apply_patch" in results_by_name:
                            assert "[Pragma interrupted-turn recovery]" in text
                        assert "FLOW_ACTUAL_EVIDENCE" in json.dumps(results)
                        selected_patch = patch if len(production_visits) == 1 else (
                            "*** Begin Patch\n*** Update File: .clutch/artifacts/flow-report.md\n@@\n"
                            "-FLOW_ACTUAL_EVIDENCE\n+FLOW_REWORKED_EVIDENCE\n*** End Patch")
                        call = ("apply_patch", {"patch": selected_patch})
                elif collaboration and "ROLE_lead" in text:
                    assert "FLOW_PRIVATE_CONTEXT" not in text, "Private context leaked into coordinator"
                    if "read_expert_context" not in results_by_name:
                        call = ("read_expert_context", {"namespace": "evidence", "id": "document"})
                    elif "spawn_expert" not in results_by_name:
                        assert_context_denied(results_by_name["read_expert_context"], "lead")
                        call = ("spawn_expert", {"expertId": native["refs"]["member"].split(":")[1],
                            "task": "FLOW_DELEGATED_REVIEW: read the private evidence, return only a verification receipt."})
                    elif "FLOW_CONTEXT_VERIFIED" not in str(results_by_name):
                        invocation = json.loads(results_by_name["spawn_expert"])
                        call = ("wait_experts", {"invocationIds": [invocation["invocationId"]], "timeoutMs": 30000})
                    else:
                        output = "FLOW_TEAM_VERIFIED"
                elif collaboration and "FLOW_DELEGATED_REVIEW" in text:
                    assert self.path.startswith("/b/"), "Delegated member lost its original model"
                    if "read_expert_context" not in results_by_name:
                        call = ("read_expert_context", {"namespace": "evidence", "id": "document"})
                    elif "review_receipt" not in results_by_name:
                        assert "FLOW_PRIVATE_CONTEXT" in results_by_name["read_expert_context"]
                        call = ("review_receipt", {"prompt": "Verify this receipt without requesting private materials."})
                    else:
                        assert "FLOW_INDIRECT_VERIFIED" in results_by_name["review_receipt"]
                        output = "FLOW_CONTEXT_VERIFIED"
                elif collaboration and "ROLE_indirect" in text:
                    assert self.path.startswith("/b/")
                    assert "FLOW_PRIVATE_CONTEXT" not in text, "Private Context leaked into indirect target"
                    if "read_expert_context" not in results_by_name:
                        call = ("read_expert_context", {"namespace": "evidence", "id": "document"})
                    else:
                        assert_context_denied(results_by_name["read_expert_context"], "indirect")
                        output = "FLOW_INDIRECT_VERIFIED"
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()

                def frame(delta, finish=None):
                    event = {"id": str(uuid4()), "object": "chat.completion.chunk", "model": wire["model"],
                             "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
                    self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())

                frame({"role": "assistant"})
                if call:
                    frame({"tool_calls": [{"index": 0, "id": str(uuid4()), "type": "function",
                        "function": {"name": call[0], "arguments": json.dumps(call[1])}}]})
                    frame({}, "tool_calls")
                else:
                    frame({"content": output})
                    frame({}, "stop")
                self.wfile.write(b"data: [DONE]\n\n")
            except (AssertionError, ValueError, KeyError) as error:
                errors.append(str(error))
                self.send_error(500, str(error))

    server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    for name, suffix in [("connection-a", "a"), ("connection-b", "b")]:
        models.register_model(replace(models._models[name], base_url=f"http://127.0.0.1:{server.server_port}/{suffix}/v1"))
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    native = await create_native_fixture(native_project, flow_source=True, flow_execution=True, node_only=node_only,
                                        browser_fields=browser_mode, flow_collaboration=collaboration,
                                        flow_rework=bool(rework), bundle_rules=collaboration)
    target = SavedFlowTarget(projectId="workmethods", revision=native["snapshot"]["revision"], ref=native["refs"]["flow"])
    closure = await read_flow_definition(target)
    profiles = {"runtime-profile:" + item["metadata"]["id"]: item["spec"]["config"]
                for item in closure["resources"] if item["kind"] == "RuntimeProfile"}
    members = [{"expert_id": "pragma:workmethods:expert:" + item["metadata"]["id"],
                "model_id": profiles[item["spec"]["runtime"]["ref"]]["providerId"] if item["spec"].get("runtime") else None}
               for item in closure["resources"] if item["kind"] == "Expert"]
    body = {**request.model_dump(mode="json"), "executor_kind": "flow", "coordinator": None,
            "members": members, "source": target.model_dump(), "flow_input": {"goal": "USER_FLOW_GOAL"},
            "permission_mode": "auto_edit"}
    if collaboration:
        material = workspace / "private-context.txt"
        material.write_text("FLOW_PRIVATE_CONTEXT")
        body["context_sources"] = [{"ref": native["refs"]["context"], "path": str(material)}]
    app = FastAPI()
    app.include_router(task_router)
    app.include_router(source_router)
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")

    async def publish_later_definition():
        # This is an independent authoring action while the old task is cold.
        bundle = Path(os.environ["YUNBAO_PRAGMA_BUNDLE"])
        fixture = Path(__file__).resolve().parents[3] / "scripts/tests/fixtures/pragma/native-expert-project.mjs"
        publisher = await asyncio.create_subprocess_exec(str(bundle / "bin/node"), str(fixture),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        stdout, stderr = await publisher.communicate(json.dumps({"bundle": str(bundle),
            "pragmaHome": str(home), "revise": True, "flowRework": True, "models": []}).encode())
        assert publisher.returncode == 0, stderr.decode()
        revision = json.loads(stdout)["revision"]
        assert revision == target.revision + 1
        latest = await read_flow_definition(target.model_copy(update={"revision": revision}))
        latest_flow = next(item for item in latest["resources"] if "flow:" + item["metadata"]["id"] == target.ref)
        assert latest_flow["spec"]["graph"]["loops"]["rework"]["maxIterations"] == 4
        return revision

    try:
        if browser_mode:
            import socket
            import uvicorn
            from src.main import app as product_app
            from src.preferences_storage import save_language, save_onboarding_completed
            from src.pragma_source import read_current_source

            save_language("zh")
            save_onboarding_completed()
            sock = socket.socket()
            sock.bind(("127.0.0.1", 0))
            backend = uvicorn.Server(uvicorn.Config(product_app, host="127.0.0.1", port=0, lifespan="off", log_level="warning"))
            serving = asyncio.create_task(backend.serve(sockets=[sock]))
            repo = Path(__file__).resolve().parents[3]
            evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(home / "browser-evidence"))) / (
                "rework-" + rework if rework else "node-only" if node_only else "default-model")
            evidence.mkdir(parents=True, exist_ok=True)
            checkpoints = home / "browser-checkpoints"
            checkpoints.mkdir()
            browser = checkpoint_task = None
            checkpoint_sources = []
            final_checkpoint_calls = None
            later_revision = target.revision

            async def checkpoint_browser_reviews():
                nonlocal final_checkpoint_calls, later_revision
                for round_number in (1, 2):
                    request_path = checkpoints / f"checkpoint-{round_number}.request"
                    async with asyncio.timeout(70):
                        while not request_path.exists():
                            if browser.returncode is not None:
                                raise AssertionError(evidence.joinpath("browser.log").read_text())
                            await asyncio.sleep(0.05)
                    requested = json.loads(request_path.read_text())
                    source = await read_current_source(requested["runId"])
                    assert source["execution"]["executionId"] == requested["executionId"]
                    assert source["pendingInteraction"]["interactionId"] == requested["interactionId"]
                    task = active_hosts.get(requested["runId"])
                    if task is not None:
                        assert task.binding["project"] == target.model_dump()
                        await task.close()
                        assert task.process.returncode == 0
                    else:
                        # A recovered Mission can already have checkpointed
                        # and released its Host before the browser observes it.
                        assert source["execution"]["status"] == "waiting"
                        assert host_processes
                        assert all(process.returncode == 0 for process in host_processes)
                    async with asyncio.timeout(10):
                        while requested["runId"] in active_hosts:
                            await asyncio.sleep(0.05)
                    cold = await read_current_source(requested["runId"])
                    assert cold["pendingInteraction"]["interactionId"] == requested["interactionId"]
                    checkpoint_sources.append(requested)
                    if round_number == 1:
                        later_revision = await publish_later_definition()
                    else:
                        final_checkpoint_calls = len(wires)
                    (checkpoints / f"checkpoint-{round_number}.ready").write_text("ready")

            try:
                async with asyncio.timeout(10):
                    while not backend.started:
                        if serving.done():
                            await serving
                        await asyncio.sleep(0.01)
                with evidence.joinpath("browser.log").open("w") as output:
                    browser = await asyncio.create_subprocess_exec("node", str(repo / "e2e/helpers/flow-preparation-browser.mjs"),
                        f"http://127.0.0.1:{sock.getsockname()[1]}", str(workspace), str(evidence), target.ref,
                        *([rework, str(checkpoints)] if rework else []),
                        cwd=repo, stdout=output, stderr=asyncio.subprocess.STDOUT)
                    if rework:
                        checkpoint_task = asyncio.create_task(checkpoint_browser_reviews())
                        await asyncio.wait_for(asyncio.gather(browser.wait(), checkpoint_task), 180)
                    else:
                        await asyncio.wait_for(browser.wait(), 150)
                assert browser.returncode == 0, evidence.joinpath("browser.log").read_text()
                result = json.loads(evidence.joinpath("result.json").read_text())
                final = await read_current_source(result["runId"])
                assert final["execution"]["status"] == ("failed" if rework == "limit" else "succeeded"), final
                if rework == "limit":
                    root = next(item for item in final["invocations"] if item["invocationId"] == final["execution"]["rootInvocationId"])
                    assert "Rework limit reached" in root["error"]
                else:
                    assert final["execution"]["output"] == {"type": "inline", "value": {"selection": "accept"}}
                assert final["acceptedUser"]["text"] == "核查原材料并生成报告"
                artifact = workspace.joinpath(".clutch/artifacts/flow-report.md").read_text()
                assert artifact == ("FLOW_REWORKED_EVIDENCE\n" if rework else "FLOW_ACTUAL_EVIDENCE\n")
                assert len(final["interactionReceipts"]) == (4 if rework else 2) and not errors
                if rework:
                    assert len(production_visits) == 2 and len(wires) == final_checkpoint_calls
                    assert len({item["executionId"] for item in checkpoint_sources}) == 1
                    assert len({item["interactionId"] for item in checkpoint_sources}) == 2
                    assert final["execution"]["executionId"] == checkpoint_sources[0]["executionId"]
                    async with asyncio.timeout(10):
                        while result["runId"] in active_hosts:
                            await asyncio.sleep(0.05)
                    assert host_processes and all(process.returncode == 0 for process in host_processes)
                    commands = {item["interaction_id"]: (item["execution_id"], item["response"]) for item in result["decisions"]}
                    receipts = {item["request"]["interactionId"]: (item["request"]["executionId"], item["response"])
                                for item in final["interactionReceipts"]}
                    assert receipts == commands
                    evidence.joinpath("native-result.json").write_text(json.dumps({"source": final,
                        "acceptedSource": target.model_dump(), "laterRevision": later_revision,
                        "checkpoints": checkpoint_sources, "productionVisits": len(production_visits),
                        "requestsAfterFinalColdResponse": len(wires) - final_checkpoint_calls,
                        "hostExitCodes": [process.returncode for process in host_processes],
                        "artifactText": artifact, "errors": errors}, ensure_ascii=False, indent=2))
                return
            finally:
                try:
                    if checkpoint_task and not checkpoint_task.done():
                        checkpoint_task.cancel()
                        await asyncio.gather(checkpoint_task, return_exceptions=True)
                    if browser and browser.returncode is None:
                        browser.terminate()
                        await browser.wait()
                finally:
                    backend.should_exit = True
                    await serving
        # Invalid original schema fails before Mission acceptance or model calls.
        invalid = {**body, "request_id": str(uuid4()), "flow_input": {"wrong": "value"}}
        bad = await client.post("/api/expert-teams/tasks", json=invalid)
        assert bad.status_code == 422, bad.text
        assert get_run_record("run_" + invalid["request_id"].replace("-", "")) is None and not wires
        started = await client.post("/api/expert-teams/tasks", json=body)
        assert started.status_code == 200, started.text
        run_id = started.json()["run_id"]

        async def pending(kind):
            async with asyncio.timeout(35):
                while True:
                    response = await client.get(f"/api/runs/{run_id}/runtime/source")
                    assert response.status_code == 200, response.text
                    value = response.json()
                    if value.get("pendingInteraction") and value["pendingInteraction"]["interaction"]["kind"] == kind:
                        return value
                    assert value.get("execution", {}).get("status") not in {"failed", "cancelled"}, (value, errors)
                    await asyncio.sleep(0.05)

        waiting = await pending("approval")
        assert not workspace.joinpath(".clutch/artifacts/flow-report.md").exists()

        expected_receipts = {}

        async def respond(source, answer):
            interaction = source["pendingInteraction"]
            reply = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                "request_id": str(uuid4()), "kind": "respond", "execution_id": source["execution"]["executionId"],
                "interaction_id": interaction["interactionId"], "response": answer})
            assert reply.status_code == 200, reply.text
            expected_answer = {"approved": True, "decision": "approve"} if answer == {"approved": True} else answer
            expected_receipts[interaction["interactionId"]] = (source["execution"]["executionId"], expected_answer)
            return reply

        await respond(waiting, {"approved": True})
        review = await pending("question")
        assert workspace.joinpath(".clutch/artifacts/flow-report.md").read_text() == "FLOW_ACTUAL_EVIDENCE\n"
        written_at = workspace.joinpath(".clutch/artifacts/flow-report.md").stat().st_mtime_ns
        task = active_hosts[run_id]
        original_pid = task.process.pid
        await task.close()
        async with asyncio.timeout(10):
            while run_id in active_hosts:
                await asyncio.sleep(0.05)
        assert task.process.returncode == 0
        calls = len(wires)
        cold = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
        assert cold["execution"]["executionId"] == review["execution"]["executionId"]
        assert cold["pendingInteraction"]["interactionId"] == review["pendingInteraction"]["interactionId"]
        assert len(wires) == calls
        revision_after_publish = target.revision
        if rework:
            # Publish a different graph and role while the accepted old task is
            # cold. Its answer must resume the pinned original, not latest.
            revision_after_publish = await publish_later_definition()
            first_review_id = review["pendingInteraction"]["interactionId"]
            await respond(cold, {"answers": {"是否接受？": "revise"}})
            correction = await pending("approval")
            assert correction["execution"]["executionId"] == review["execution"]["executionId"]
            assert workspace.joinpath(".clutch/artifacts/flow-report.md").read_text() == "FLOW_ACTUAL_EVIDENCE\n"
            assert workspace.joinpath(".clutch/artifacts/flow-report.md").stat().st_mtime_ns == written_at
            assert active_hosts[run_id].binding["project"] == target.model_dump()
            if rework in {"checkpoint", "skip-write"}:
                # The correction has already used the model and a read tool.
                # Recover its pending write, not a new invocation or a new turn.
                paused = active_hosts[run_id]
                await paused.close()
                assert paused.process.returncode == 0
                async with asyncio.timeout(10):
                    while run_id in active_hosts:
                        await asyncio.sleep(0.05)
                reopened = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
                assert reopened["pendingInteraction"]["interactionId"] == correction["pendingInteraction"]["interactionId"]
                assert reopened["execution"]["executionId"] == correction["execution"]["executionId"]
                assert workspace.joinpath(".clutch/artifacts/flow-report.md").stat().st_mtime_ns == written_at
                correction = reopened
            await respond(correction, {"approved": True})
            if rework == "skip-write":
                # The provider claims completion without retrying the pending
                # write. Do not advance to review on an approval receipt alone.
                async with asyncio.timeout(35):
                    while True:
                        final = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
                        if final["execution"]["status"] == "failed":
                            break
                        pending_review = final.get("pendingInteraction")
                        assert not pending_review or pending_review["interaction"]["kind"] != "question"
                        await asyncio.sleep(0.05)
                root = next(item for item in final["invocations"]
                            if item["invocationId"] == final["execution"]["rootInvocationId"])
                assert "未执行原审批对应的操作" in root["error"]
                assert workspace.joinpath(".clutch/artifacts/flow-report.md").stat().st_mtime_ns == written_at
                assert len(production_visits) == 2 and not errors
                return
            review = await pending("question")
            second_task = active_hosts[run_id]
            assert review["pendingInteraction"]["interactionId"] != first_review_id
            assert workspace.joinpath(".clutch/artifacts/flow-report.md").read_text() == "FLOW_REWORKED_EVIDENCE\n"
            written_at = workspace.joinpath(".clutch/artifacts/flow-report.md").stat().st_mtime_ns
            original_pid = second_task.process.pid
            # A pending question is not yet a persisted Execution checkpoint.
            # Close through the original control owner before testing recovery.
            await second_task.close()
            assert second_task.process.returncode == 0
            calls = len(wires)
            cold = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
            assert cold["pendingInteraction"]["interactionId"] == review["pendingInteraction"]["interactionId"]
        selection = "revise" if rework == "limit" else "accept"
        await respond(cold, {"answers": {"是否接受？": selection}})
        async with asyncio.timeout(35):
            while run_id in active_hosts:
                assert active_hosts[run_id].process.pid != original_pid
                await asyncio.sleep(0.05)
        final = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
        if rework:
            assert host_processes
            assert all(process.returncode == 0 for process in host_processes), [
                (process.pid, process.returncode) for process in host_processes]
        assert final["execution"]["status"] == ("failed" if rework == "limit" else "succeeded"), (final, errors)
        assert final["executorKind"] == "flow"
        if rework == "limit":
            root = next(item for item in final["invocations"]
                        if item["invocationId"] == final["execution"]["rootInvocationId"])
            assert "Rework limit reached" in root["error"]
        else:
            assert final["execution"]["output"] == {"type": "inline", "value": {"selection": "accept"}}
        assert final["execution"]["updatedAt"]
        assert final["execution"]["executionId"] == review["execution"]["executionId"]
        assert len(wires) == calls and not errors, (wires, errors)
        assert workspace.joinpath(".clutch/artifacts/flow-report.md").stat().st_mtime_ns == written_at
        receipt = next(item for item in final["interactionReceipts"]
                       if item["request"]["interactionId"] == review["pendingInteraction"]["interactionId"])
        assert receipt["request"]["executionId"] == review["execution"]["executionId"]
        assert receipt["response"]["answers"] == {"是否接受？": selection}
        assert {item["request"]["interactionId"]: (item["request"]["executionId"], item["response"])
                for item in final["interactionReceipts"]} == expected_receipts
        assert all(item.get("model") is None for item in final["invocations"]), "Default Expert model is not actual node evidence"
        assert final["acceptedUser"]["text"] == body["prompt"]
        assert "coordinator" not in task.binding and task.binding["project"] == target.model_dump()
        if rework:
            assert len(production_visits) == 2, "Original two-visit rework bound was not preserved"
            assert len(final["interactionReceipts"]) == 4
            assert any(item["request"]["interactionId"] == first_review_id
                       and item["response"].get("answers") == {"是否接受？": "revise"}
                       for item in final["interactionReceipts"])
            evidence_root = os.environ.get("YUNBAO_TEST_UI_EVIDENCE")
            if evidence_root:
                evidence = Path(evidence_root) / ("rework-" + rework)
                evidence.mkdir(parents=True, exist_ok=True)
                evidence.joinpath("result.json").write_text(json.dumps({"runId": run_id, "source": final,
                    "acceptedSource": target.model_dump(), "laterRevision": revision_after_publish,
                    "productionVisits": len(production_visits), "requestsAfterFinalColdResponse": len(wires) - calls,
                    "hostExitCodes": [process.returncode for process in host_processes],
                    "artifactText": workspace.joinpath(".clutch/artifacts/flow-report.md").read_text(),
                    "errors": errors}, ensure_ascii=False, indent=2))
        if collaboration:
            assert any("ROLE_indirect" in json.dumps(wire["messages"]) for _, wire in wires)
            assert any("FLOW_INDIRECT_VERIFIED" in json.dumps(wire["messages"]) for _, wire in wires)
            assert any("FLOW_CONTEXT_VERIFIED" in json.dumps(wire["messages"]) for _, wire in wires)
            assert context_denials == {"lead", "indirect"}
            assert any(path.startswith("/b/") and "FLOW_PRIVATE_CONTEXT" in json.dumps(wire["messages"])
                       for path, wire in wires)
            delegated = next(item for item in final["invocations"]
                             if item.get("prompt", "").startswith("FLOW_DELEGATED_REVIEW"))
            indirect = next(item for item in final["invocations"]
                            if item.get("executorId") == native["refs"]["indirect"].split(":")[1])
            assert delegated["executorId"] == native["refs"]["member"].split(":")[1]
            lead = next(item for item in final["invocations"]
                        if item["invocationId"] == delegated["parentInvocationId"])
            assert lead["executorId"] == native["refs"]["lead"].split(":")[1]
            assert delegated["status"] == indirect["status"] == "succeeded"
            assert indirect["parentInvocationId"] == delegated["invocationId"]
            assert indirect["terminalText"] == "FLOW_INDIRECT_VERIFIED"
            assert "FLOW_CONTEXT_VERIFIED" in delegated["terminalText"]
            evidence_root = os.environ.get("YUNBAO_TEST_UI_EVIDENCE")
            if evidence_root:
                evidence = Path(evidence_root) / "delegation-context"
                evidence.mkdir(parents=True, exist_ok=True)
                evidence.joinpath("result.json").write_text(json.dumps({
                    "runId": run_id, "source": final, "refs": native["refs"],
                    "artifact": str(workspace / ".clutch/artifacts/flow-report.md"),
                    "artifactText": workspace.joinpath(".clutch/artifacts/flow-report.md").read_text(),
                    "modelRequests": len(wires), "requestsAfterColdResponse": len(wires) - calls,
                    "contextDeniedToCoordinator": True, "contextDeniedToIndirectTarget": True,
                    "contextReadByMember": True,
                    "errors": errors,
                }, ensure_ascii=False, indent=2))
    finally:
        await client.aclose()
        try:
            await shutdown_task_hosts()
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
