"""Original SDK + scoped localhost Provider + actual process/approval evidence."""
from __future__ import annotations

import asyncio
import json
import os
import re
import socket
import threading
import time
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI

from test_pragma_projects import create_native_fixture, native_project
from test_pragma_task_host import bindings


@pytest.mark.parametrize("kind, mode", [
    ("temporary", "approve"), ("temporary", "reject"), ("temporary", "changed"),
    ("temporary", "stop"), ("temporary", "stop-force"), ("temporary", "shutdown"),
    ("temporary", "member-stop"), ("temporary", "eof"), ("temporary", "recover"),
    ("temporary", "continue"), ("expert", "approve"), ("team", "approve"), ("flow", "approve"),
    ("temporary", "browser"), ("temporary", "browser-stop"),
])
async def test_managed_command_approval_identity_and_process_lifetime(native_project, monkeypatch, kind, mode):
    from src import foreground_shell as fg
    from src.pragma_task_host import PragmaTaskHost, active_hosts, shutdown_task_hosts
    from src.pragma_source import read_current_source
    from src.routes.expert_teams import router as team_router
    from src.routes.runtime_sources import router as source_router

    browser_mode = mode in {"browser", "browser-stop"}
    if browser_mode and os.environ.get("YUNBAO_TEST_PRAGMA_BROWSER") != "1":
        pytest.skip("Explicit browser integration opt-in required")
    fixture, _home = native_project
    request, models, _prepare, workspace, _roles = fixture
    member_id = "member"
    command = "printf 'COMMAND_OUTPUT\\n'; printf 'written\\n' >> command-evidence.txt"
    stopping = mode in {"stop", "stop-force", "shutdown", "member-stop", "eof", "browser-stop"}
    if stopping:
        command += "; sleep 30"
    if mode == "stop-force":
        command = "trap '' TERM; " + command
    handles, wires, errors = [], [], []
    port_methods, failed_writes = {}, []
    original_port, original_write = PragmaTaskHost._port, PragmaTaskHost._write

    async def observed_port(self, frame, cancelled=None):
        port_methods[frame["id"]] = frame["method"]
        return await original_port(self, frame, cancelled)

    async def observed_write(self, frame):
        try:
            return await original_write(self, frame)
        except Exception:
            failed_writes.append((frame["type"], port_methods.get(frame.get("id")), self.closing))
            raise

    monkeypatch.setattr(PragmaTaskHost, "_port", observed_port)
    monkeypatch.setattr(PragmaTaskHost, "_write", observed_write)
    original_start = fg.start_foreground

    def observed_start(*args, **kwargs):
        if browser_mode:
            # A different operation writes after the command's before-scan.
            # The UI must not attribute this file to the approved command.
            workspace.joinpath("parallel-operation.txt").write_text("SEPARATE_OPERATION")
        result = original_start(*args, **kwargs)
        handles.append(result)
        return result

    monkeypatch.setattr(fg, "start_foreground", observed_start)

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            try:
                wire = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                wires.append(wire)
                messages = wire["messages"]
                # Recovery is the original interrupted turn, not a new job.
                # Preserve its completed spawn and recreate only the pending
                # human-gated command, as Core's recoveryPrompt requests.
                continuations = [index for index, item in enumerate(messages)
                                 if item["role"] == "user" and "Run another independent command." in json.dumps(item)]
                turn = messages[continuations[-1]:] if continuations else messages
                text = json.dumps(turn)
                call = None
                if self.path.startswith("/lead/"):
                    spawn_result = re.search(r'\\"invocationId\\"\s*:\s*\\"([^\\"]+)\\"', text)
                    if not any(item.get("tool_calls") for item in turn):
                        call = ("spawn_expert", {"expertId": member_id, "task": "Run the approved command once."})
                    elif spawn_result and "MEMBER_COMMAND_SETTLED" not in text and "interrupted" not in text:
                        call = ("wait_experts", {"invocationIds": [spawn_result.group(1)], "timeoutMs": 30000})
                    output = "TEAM_COMMAND_SETTLED"
                else:
                    assert "run_command" in {tool["function"]["name"] for tool in wire["tools"]}
                    assert not {"bash", "run_terminal_cmd", "bg_start"}.intersection(tool["function"]["name"] for tool in wire["tools"])
                    command_calls = {call["id"] for item in turn for call in item.get("tool_calls", [])
                                     if call["function"]["name"] == "run_command"}
                    resolved = any(item["role"] == "tool" and item.get("tool_call_id") in command_calls
                                   and "Execution checkpointed while waiting for human input:" not in json.dumps(item)
                                   for item in turn)
                    if not resolved:
                        call = ("run_command", {"command": command})
                    output = "MEMBER_COMMAND_SETTLED"
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()

                def frame(delta, finish=None):
                    value = {"id": str(uuid4()), "object": "chat.completion.chunk", "model": wire["model"],
                             "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
                    self.wfile.write(("data: " + json.dumps(value) + "\n\n").encode())

                frame({"role": "assistant"})
                if call:
                    frame({"tool_calls": [{"index": 0, "id": str(uuid4()), "type": "function",
                        "function": {"name": call[0], "arguments": json.dumps(call[1])}}]})
                    frame({}, "tool_calls")
                else:
                    frame({"content": output})
                    frame({}, "stop")
                self.wfile.write(b"data: [DONE]\n\n")
            except (AssertionError, KeyError, ValueError) as error:
                errors.append(error)
                self.send_error(500)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    for name, suffix in [("connection-a", "lead"), ("connection-b", "member")]:
        models.register_model(replace(models._models[name], base_url=f"http://127.0.0.1:{server.server_port}/{suffix}/v1"))
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    app = FastAPI()
    app.include_router(team_router)
    app.include_router(source_router)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated-test")
    task = None
    try:
        if browser_mode:
            import uvicorn
            from src.agent_storage import save_agents
            from src.main import app as product_app
            from src.preferences_storage import save_language, save_onboarding_completed

            save_language("zh")
            save_onboarding_completed()
            for role, name in zip(_roles, ("云宝研发专家", "云宝全栈交付专家")):
                role.update(name=name, avatar="yunbao-form:f_00", description="核对命令并交付实际文件。", tags=[], deliverables=[])
            save_agents(_roles)
            sock = socket.socket()
            sock.bind(("127.0.0.1", 0))
            backend = uvicorn.Server(uvicorn.Config(product_app, lifespan="off", log_level="warning"))
            serving = asyncio.create_task(backend.serve(sockets=[sock]))
            browser = None
            browser_scenario = "command-stop-browser" if stopping else "command-browser"
            evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(_home.parent / "browser-evidence"))) / browser_scenario
            evidence.mkdir(parents=True, exist_ok=True)
            try:
                async with asyncio.timeout(15):
                    while not backend.started:
                        if serving.done():
                            await serving
                        await asyncio.sleep(.01)
                repo = Path(__file__).resolve().parents[3]
                with evidence.joinpath("browser.log").open("w") as browser_log:
                    browser = await asyncio.create_subprocess_exec("node", str(repo / "e2e/helpers/team-delivery-browser.mjs"),
                        f"http://127.0.0.1:{sock.getsockname()[1]}", str(workspace), str(evidence), browser_scenario, cwd=repo,
                        env={key: value for key, value in os.environ.items() if key not in {"NODE_OPTIONS", "NODE_PATH"}},
                        stdout=browser_log, stderr=asyncio.subprocess.STDOUT)
                    await asyncio.wait_for(browser.wait(), 180)
                assert browser.returncode == 0, evidence.joinpath("browser.log").read_text()
                result = json.loads(evidence.joinpath("result.json").read_text())
                source = await read_current_source(result["accepted"]["run_id"])
                assert source["execution"]["status"] == ("cancelled" if stopping else "succeeded")
                assert source["permissionMode"] == "read_only" and source["commandExecution"] == "confirm_each_call"
                assert len(handles) == 1 and handles[0].proc.poll() is not None and not handles[0]._reader.is_alive()
                assert handles[0].proc.returncode != 0 if stopping else handles[0].proc.returncode == 0
                assert handles[0].call_identity["executionId"] == source["execution"]["executionId"]
                assert handles[0].call_identity["toolCallId"] == source["interactionReceipts"][0]["request"]["interaction"]["data"]["toolCallId"]
                assert (workspace / "command-evidence.txt").read_text() == "written\n"
                assert source["fileChanges"][0]["paths"] == ["command-evidence.txt", "parallel-operation.txt"]
                assert source["fileChanges"][0]["provenance"] == "workspace-observation"
                assert not errors
            finally:
                if browser and browser.returncode is None:
                    browser.terminate()
                    await browser.wait()
                backend.should_exit = True
                await serving
                sock.close()
            return
        body = {**request.model_dump(mode="json"), "command_execution": "confirm_each_call"}
        if kind != "temporary":
            native = await create_native_fixture(native_project, command_tools=True, flow_source=kind == "flow")
            member_id = native["refs"]["member"].split(":")[1]
            catalog = (await client.get("/api/expert-teams/library")).json()
            definition = catalog["teams"][0]
            participants = [{"expert_id": definition["coordinatorId"], "model_id": "connection-a"},
                            {"expert_id": definition["memberIds"][0], "model_id": "connection-b"}]
            if kind == "expert":
                body.update(executor_kind="expert", coordinator=participants[1], members=[],
                    source={"projectId": "workmethods", "revision": native["snapshot"]["revision"], "ref": native["refs"]["member"]})
            elif kind == "flow":
                body.update(executor_kind="flow", coordinator=None, members=participants, flow_input={"goal": "Verify command approval"},
                    source={"projectId": "workmethods", "revision": native["snapshot"]["revision"], "ref": native["refs"]["flow"]})
            else:
                body.update(coordinator=participants[0], members=participants[1:],
                            source=definition["source"], instructions=definition["instructions"])
        created = await client.post("/api/expert-teams/tasks", json=body)
        assert created.status_code == 200, created.text
        run_id = created.json()["run_id"]
        task = active_hosts[run_id]

        async def pending():
            async with asyncio.timeout(20):
                while True:
                    source = await read_current_source(run_id)
                    if source.get("pendingInteraction"):
                        return source, source["pendingInteraction"]
                    assert source["execution"]["status"] in {"running", "waiting", "queued"}, (source, errors)
                    await asyncio.sleep(0.02)

        async def respond(interaction, answer):
            request_id = str(uuid4())
            result = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                "request_id": request_id, "kind": "respond", "execution_id": interaction["executionId"],
                "interaction_id": interaction["interactionId"], "response": answer})
            assert result.status_code == 200, result.text
            result = await client.get(f"/api/runs/{run_id}/runtime/commands/{request_id}?wait=true")
            assert result.json()["state"] == "applied", result.text

        before, approval = await pending()
        data = approval["interaction"]["data"]
        assert data["toolName"] == "run_command" and data["toolCallId"]
        assert data["input"] == {"command": command}
        assert not handles and not (workspace / "command-evidence.txt").exists()
        assert before["commandExecution"] == "confirm_each_call" and before["permissionMode"] == "read_only"
        if mode == "recover":
            await asyncio.wait_for(task.close(), 15)
            assert run_id not in active_hosts
            cold = await read_current_source(run_id)
            assert cold["pendingInteraction"] == approval and not handles
            assert cold["commandExecution"] == "confirm_each_call"
        if mode == "changed":
            # LocalHost's toCoreResponse does not carry updatedInput. Silently
            # stripping it would approve the original, not the user's edit.
            changed = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                "request_id": str(uuid4()), "kind": "respond", "execution_id": approval["executionId"],
                "interaction_id": approval["interactionId"],
                "response": {"approved": True, "updatedInput": {"command": "printf forged"}}})
            assert changed.status_code == 422, changed.text
            assert not handles and (await read_current_source(run_id))["pendingInteraction"] == approval
        await respond(approval, {"approved": mode not in {"reject", "changed"}})
        task = active_hosts.get(run_id, task)
        if stopping:
            async with asyncio.timeout(10):
                while not handles or "COMMAND_OUTPUT" not in handles[0].output_so_far():
                    await asyncio.sleep(0.01)
            handle = handles[0]
            assert handle.proc.poll() is None and handle.allow_background is False
            identity = handle.call_identity
            assert identity["executionId"] == approval["executionId"] and identity["toolCallId"] == data["toolCallId"]
            stopped_at = time.monotonic()
            if mode in {"stop", "stop-force", "member-stop"}:
                result = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                    "request_id": str(uuid4()), "kind": "interrupt", "execution_id": identity["executionId"],
                    **({"invocation_id": identity["invocationId"]} if mode == "member-stop" else {})})
                assert result.status_code == 200, result.text
            elif mode == "shutdown":
                await task.close()
            else:
                task.process.stdin.close()
        elif kind == "flow":
            _source, review = await pending()
            assert review["interactionId"] != approval["interactionId"]
            await respond(review, {"selection": "accept"})
        await asyncio.wait_for(asyncio.shield(task.reader), 20)
        if task.tasks:
            await asyncio.wait_for(asyncio.gather(*task.tasks), 5)
        source = await read_current_source(run_id)
        assert run_id not in active_hosts and fg.get_foreground(run_id) is None
        assert all(handle.proc.poll() is not None and not handle._reader.is_alive() for handle in handles)
        assert task.failure is None, (task.failure, failed_writes)
        if stopping:
            assert time.monotonic() - stopped_at < 10, "Stop waited for the command's natural 30-second exit"
            # Stopping cannot undo a command's actual writes or printed output.
            # They must remain in the same native history after the Host exits.
            member_source = await read_current_source(run_id,
                invocation_id=handles[0].call_identity["invocationId"], execution_id=approval["executionId"])
            command_results = [record["message"] for history in member_source["histories"] for record in history["messages"]
                               if record["message"]["role"] == "toolResult"
                               and record["message"]["toolCallId"] == handles[0].call_identity["toolCallId"]]
            if mode == "stop-force" and not command_results:
                # The existing bounded native cancellation can end before a
                # TERM-resistant process settles. Never invent a tool result;
                # the decoder must expose uncertainty from this missing fact.
                assert not source["fileChanges"]
                assert member_source["invocations"][0]["status"] in {"interrupted", "cancelled"}
            elif mode == "eof":
                # A closed pipe cannot return the final process result. Native
                # history must say unknown, never zero effects or auto-retry.
                assert len(command_results) == 1, member_source["histories"]
                assert command_results[0]["isError"] is True
                assert "执行结果未确认" in json.dumps(command_results[0], ensure_ascii=False)
            else:
                assert len(command_results) == 1, member_source["histories"]
                assert command_results[0]["isError"] is True
                assert any("command-evidence.txt" in item["paths"] for item in source["fileChanges"]), source["fileChanges"]
                assert "COMMAND_OUTPUT" in json.dumps(command_results[0]["content"]), command_results
                assert "before execution" not in json.dumps(command_results[0]["content"]), command_results
        if mode == "member-stop":
            assert source["execution"]["status"] == "succeeded"
            assert next(item for item in source["invocations"] if item["invocationId"] == handles[0].call_identity["invocationId"])["status"] == "interrupted"
        assert all(change["provenance"] == "workspace-observation" for change in source["fileChanges"])
        if mode in {"reject", "changed"}:
            assert handles == [] and not (workspace / "command-evidence.txt").exists()
        else:
            assert len(handles) == 1 and (workspace / "command-evidence.txt").read_text() == "written\n"
            if mode == "recover":
                # Core consumes the exact durable human response, while the
                # restored model creates a new managed tool call identity.
                assert handles[0].call_identity["toolCallId"] != data["toolCallId"]
                assert source["pendingInteraction"] is None
                assert [receipt["request"]["interactionId"] for receipt in source["interactionReceipts"]] == [approval["interactionId"]]
            else:
                assert handles[0].call_identity["toolCallId"] == data["toolCallId"]
            assert handles[0].call_identity["executionId"] == approval["executionId"]
            assert handles[0].call_identity["invocationId"] in {item["invocationId"] for item in source["invocations"]}
            if not stopping:
                assert any("command-evidence.txt" in item["paths"] for item in source["fileChanges"])
        if mode == "continue":
            prior = source["execution"]["executionId"]
            request_id = str(uuid4())
            sent = await client.post(f"/api/runs/{run_id}/runtime/commands", json={"request_id": request_id,
                "kind": "send", "execution_id": prior, "prompt": "Run another independent command."})
            assert sent.status_code == 200, sent.text
            # Submission can still be queued while source points at the prior
            # execution. Use the same durable applied receipt as the UI.
            receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{request_id}?wait=true")
            assert receipt.status_code == 200 and receipt.json()["state"] == "applied", receipt.text
            again, second = await pending()
            assert second["executionId"] == receipt.json()["result"]["executionId"]
            assert second["executionId"] != prior and second["interactionId"] != approval["interactionId"]
            assert again["commandExecution"] == "confirm_each_call" and len(handles) == 1
            task = active_hosts[run_id]
            await respond(second, {"approved": True})
            await asyncio.wait_for(asyncio.shield(task.reader), 20)
            assert len(handles) == 2 and handles[1].call_identity["executionId"] == second["executionId"]
            assert handles[1].call_identity["toolCallId"] != handles[0].call_identity["toolCallId"]
            assert (workspace / "command-evidence.txt").read_text() == "written\nwritten\n"
        assert not errors
    finally:
        if task is not None:
            await task.close()
        await shutdown_task_hosts()
        await client.aclose()
        await asyncio.to_thread(server.shutdown)
        server.server_close()
        thread.join(timeout=5)
