"""One native Expert through the same product task API, Host and source reader.

The only simulated boundary is a local HTTP model. Project authoring, Core,
workspace tools, human approval, artifacts and cold continuation are real.
"""
from __future__ import annotations

import asyncio
import json
import os
import threading
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI

from test_pragma_task_host import bindings
from test_pragma_projects import native_project, create_native_fixture


@pytest.mark.parametrize("mode", ["approve", "reject", "checkpoint", "browser", "import", "import-payload"])
async def test_native_single_expert_delivery_and_cold_continuation(native_project, monkeypatch, tmp_path, mode):
    from src.agent_storage import list_agents, save_agents
    from src.pragma_source import prepare_task_continuation, read_current_source
    from src.pragma_task_host import active_hosts, shutdown_task_hosts
    from src.routes.expert_teams import router as task_router
    from src.routes.runtime_sources import router as source_router

    if mode == "browser" and os.environ.get("YUNBAO_TEST_PRAGMA_BROWSER") != "1":
        pytest.skip("Explicit browser integration opt-in required")
    binding_fixture, home = native_project
    template, models, _, workspace, _ = binding_fixture
    if mode == "browser":
        # The runtime-only fixture omits presentation fields. Use complete
        # product definitions before recording the untouched legacy library.
        browser_roles = binding_fixture[4]
        for role in browser_roles:
            role.update(description="核对材料并交付证据。", tags=["材料核查"], deliverables=[])
        save_agents(browser_roles)
    before_agents = list_agents()
    imported_mode = mode in ("import", "import-payload")
    skill_key = "exact/allowed"
    native = await create_native_fixture(native_project, bundle_rules=imported_mode)
    exported = None
    if imported_mode:
        from src.pragma_bundles import BundleExport, SavedBundleTarget, export_workmethod_bundle

        if mode == "import-payload":
            from test_pragma_bundle_skills import skill_tree
            skill_tree(binding_fixture)
        exported = await export_workmethod_bundle(BundleExport(projectId="workmethods", revision=1,
            ref=native["refs"]["team"], skill_keys=[skill_key] if mode == "import-payload" else []))
        home = tmp_path / "imported-native-home"
        monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(home))
    bundle = os.environ["YUNBAO_PRAGMA_BUNDLE"]
    workspace.joinpath("evidence.txt").write_text("ACTUAL_SINGLE_EXPERT_EVIDENCE")
    artifact = workspace / ".clutch/artifacts/report.md"
    wires, errors, note_wires = [], [], []

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            try:
                wire = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if wire["messages"] == [{"role": "user", "content": "Reply with exactly: ok"}]:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"choices": [{"message": {"role": "assistant", "content": "ok"},
                        "finish_reason": "stop"}]}).encode())
                    return
                if not wire.get("tools"):
                    from test_task_notes_native_generation import native_candidate
                    note_wires.append(wire)
                    payload = json.loads(wire["messages"][-1]["content"])
                    if wire["messages"][0]["content"].startswith("本次用途是检查"):
                        user = next(row for row in payload["sources"]["sources"] if row["key"]["kind"] == "native_user")
                        candidate = {"check": {"findings": [], "unknowns": [{"text": "报告已保存，仍需用户核验内容", "basis": "inference", "sources": [user["reference_id"]]}]}}
                    else:
                        candidate = native_candidate(payload)
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.end_headers()
                    event = {"choices": [{"delta": {"role": "assistant", "content": json.dumps(candidate)}, "finish_reason": "stop"}]}
                    self.wfile.write(("data: " + json.dumps(event) + "\n\ndata: [DONE]\n\n").encode())
                    return
                wires.append(wire)
                serialized = json.dumps(wire, ensure_ascii=False)
                assert wire["model"] == "kimi-k3" and wire["reasoning_effort"] == "low"
                assert "ROLE_member" in serialized and "ROLE_lead" not in serialized
                assert "LATER_NATIVE_DEFINITION_MUST_NOT_REPLACE_ACCEPTED_TASK" not in serialized
                tools = {tool["function"]["name"] for tool in wire["tools"]}
                assert {"read_file", "read_skill", "apply_patch"}.issubset(tools)
                assert not tools.intersection({"spawn_expert", "list_dir", "bash", "write", "edit", "run_command"})
                assert "exact/other" not in serialized
                if imported_mode:
                    system = json.dumps([message for message in wire["messages"]
                                         if message["role"] in ("system", "developer")], ensure_ascii=False)
                    assert "Check evidence" in system and "Do not invent sources" in system
                    assert "Only on request" in system and "optional, unavailable" in system
                    assert "METHOD_allowed" not in system and "METHOD_manual" not in serialized
                    if mode == "import-payload":
                        assert skill_key in system and "exact/allowed" not in system
                messages = wire["messages"]
                rework = "NATIVE_SINGLE_REWORK" in serialized
                if rework:
                    assert "SINGLE_EXPERT_DELIVERED" in serialized, "Continuation lost the original context"
                    start = max(index for index, message in enumerate(messages)
                                if message["role"] == "user" and "NATIVE_SINGLE_REWORK" in json.dumps(message))
                    messages = messages[start:]
                receipts = json.dumps([message for message in messages if message["role"] == "tool"], ensure_ascii=False)
                assert "Error executing tool:" not in receipts, receipts
                called = [call["function"] for message in messages for call in message.get("tool_calls", [])]
                patch_ids = {call["id"] for message in messages for call in message.get("tool_calls", [])
                             if call["function"]["name"] == "apply_patch"}
                # Original recovery recreates only the pending operation. An
                # interrupted tool call is not evidence of a completed write.
                patch_resolved = any(message["role"] == "tool" and message.get("tool_call_id") in patch_ids
                                     and "Execution checkpointed while waiting for human input:" not in json.dumps(message)
                                     for message in messages)
                call = None
                output = "SINGLE_EXPERT_REWORKED" if rework else "SINGLE_EXPERT_DELIVERED"
                if "METHOD_allowed" not in receipts:
                    call = ("read_skill", {"key": skill_key})
                elif "ACTUAL_SINGLE_EXPERT_EVIDENCE" not in receipts:
                    call = ("read_file", {"path": "evidence.txt"})
                elif not patch_resolved:
                    patch = ("*** Begin Patch\n*** Update File: .clutch/artifacts/report.md\n@@\n-SINGLE_EXPERT_REPORT\n+SINGLE_EXPERT_REVISED_REPORT\n*** End Patch"
                             if rework else "*** Begin Patch\n*** Add File: report.md\n+SINGLE_EXPERT_REPORT\n*** End Patch")
                    call = ("apply_patch", {"patch": patch})
                elif mode == "reject":
                    assert "本次操作未获批准，未执行文件修改。" in receipts
                    output = "SINGLE_EXPERT_WRITE_REJECTED"
                elif not any(item["name"] == "read_file" and json.loads(item["arguments"])["path"] == ".clutch/artifacts/report.md" for item in called):
                    call = ("read_file", {"path": ".clutch/artifacts/report.md"})
                else:
                    assert ("SINGLE_EXPERT_REVISED_REPORT" if rework else "SINGLE_EXPERT_REPORT") in receipts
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
            except (AssertionError, KeyError, ValueError) as error:
                errors.append(str(error))
                self.send_response(500)
                self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    models.register_model(replace(models._models["connection-b"], base_url=f"http://127.0.0.1:{server.server_port}/v1"))
    if mode == "browser" and not os.environ.get("YUNBAO_TEST_FROZEN_APP"):
        # Source mode needs editable product connections too; frozen mode
        # already persists these once in pragma_browser_backend.
        from src.custom_models import add_custom_model
        for model in list(models._models.values()):
            add_custom_model(models, name=model.name, model_id=model.id,
                api_model=model.api_model, provider_id=model.provider_id,
                base_url=model.base_url, model_kind="chat", capabilities=list(model.capabilities),
                api_key=models.get_api_key(model.provider_id))
    from src.llm.http_complete import async_http_chat_complete
    models._async_chat = async_http_chat_complete
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    app = FastAPI()
    app.include_router(task_router)
    app.include_router(source_router)
    from src.routes.task_notes import router as notes_router
    from src.task_notes_native_sources import capture_native_note_page

    app.include_router(notes_router)
    from src.main import delete_run_endpoint
    app.delete("/api/runs/{run_id}")(delete_run_endpoint)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated-test")

    async def source_when(run_id, condition):
        async with asyncio.timeout(30):
            while True:
                source = await read_current_source(run_id)
                if condition(source):
                    return source
                assert not errors, errors
                await asyncio.sleep(0.025)

    async def settled(run_id):
        async with asyncio.timeout(30):
            while run_id in active_hosts:
                assert not errors, errors
                await asyncio.sleep(0.025)
        source = await read_current_source(run_id)
        assert source["execution"]["status"] == "succeeded", source
        assert len(source["invocations"]) == 1
        assert source["invocations"][0]["executorId"] == native["refs"]["member"].removeprefix("expert:")
        return source

    async def respond(run_id, pending, approved=True):
        interaction = pending["pendingInteraction"]
        assert interaction["interaction"]["kind"] == "approval"
        assert interaction["interaction"]["data"]["toolName"] == "apply_patch"
        command = {"request_id": str(uuid4()), "kind": "respond", "execution_id": interaction["executionId"],
                   "interaction_id": interaction["interactionId"], "response": {"approved": approved}}
        response = await client.post(f"/api/runs/{run_id}/runtime/commands", json=command)
        assert response.status_code == 200, response.text
        receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{command['request_id']}?wait=true")
        assert receipt.status_code == 200 and receipt.json()["state"] == "applied", receipt.text
        return command

    async def revise_definition():
        process = await asyncio.create_subprocess_exec(str(Path(bundle, "bin/node")),
            str(Path(__file__).resolve().parents[3] / "scripts/tests/fixtures/pragma/native-expert-project.mjs"),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        stdout, stderr = await process.communicate(json.dumps({"bundle": bundle, "pragmaHome": str(home), "revise": True, "models": []}).encode())
        assert process.returncode == 0, stderr.decode()
        assert json.loads(stdout)["revision"] == 2

    try:
        if exported:
            from test_pragma_bundle_binding import environment_choices

            body = {"content_base64": exported["bytes"], "base_revision": 0}
            review = await client.post("/api/expert-teams/bundles/import-review", json=body)
            assert review.status_code == 200, review.text
            environment = environment_choices(review.json())
            if mode == "import-payload":
                selected = {item["requirementId"] for item in review.json()["skillPayloads"]}
                environment = [{"kind": "skill-payload", "requirementId": item["requirementId"]}
                    if item.get("requirementId") in selected else item for item in environment]
            imported = await client.post("/api/expert-teams/bundles/import", json={**body,
                "publication_id": str(uuid4()), "conflicts": [], "environment": environment})
            assert imported.status_code == 200, imported.text
            assert imported.json()["unresolvedRequirements"] == []
            # Loss of an optional local method after import must not stop the
            # original compiler or fabricate a replacement method contribution.
            workspace.parent.joinpath("methods/manual/SKILL.md").unlink()
            if mode == "import-payload":
                workspace.parent.joinpath("methods/allowed/SKILL.md").unlink()
        catalog = (await client.get("/api/expert-teams/library")).json()
        expert = next(item for item in catalog["experts"] if item["projectSource"]["ref"] == native["refs"]["member"])
        if mode == "import-payload":
            skill_key = next(key for key in expert["skillUsage"] if key != "exact/manual")
            assert skill_key != "exact/allowed"
        if exported:
            assert expert["deliverables"] == ["核查报告"]
            assert expert["skillUsage"]["exact/manual"]["required"] is False
            portable = await export_workmethod_bundle(SavedBundleTarget(**expert["projectSource"]))
            optional = next(item for item in portable["resources"] if item["kind"] == "Capability" and item["spec"]["config"]["key"] == "exact/manual")
            assert next(item for item in portable["manifest"]["requirements"] if item["ownerRef"] == "capability:" + optional["metadata"]["id"])["required"] is False
        if mode == "browser":
            from pragma_browser_backend import pragma_browser_backend
            from src.preferences_storage import save_language, save_onboarding_completed

            save_language("zh")
            save_onboarding_completed()
            repo = Path(__file__).resolve().parents[3]
            evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(tmp_path / "browser-evidence"))) / "single-expert"
            evidence.mkdir(parents=True, exist_ok=True)
            browser = None
            try:
                async with pragma_browser_backend(tmp_path, models, evidence) as address:
                    with evidence.joinpath("browser.log").open("w") as output:
                        browser = await asyncio.create_subprocess_exec("node", str(repo / "e2e/helpers/single-expert-browser.mjs"),
                            address, str(workspace), str(evidence), cwd=repo,
                            stdout=output, stderr=asyncio.subprocess.STDOUT)
                        await asyncio.wait_for(browser.wait(), 180)
                assert browser.returncode == 0, evidence.joinpath("browser.log").read_text()
                result = json.loads(evidence.joinpath("result.json").read_text())
                assert result["originDraftPreserved"] is True
                final = await settled(result["accepted"]["run_id"])
                assert artifact.read_text() == "SINGLE_EXPERT_REVISED_REPORT\n"
                assert final["missionId"] == result["source"]["missionId"]
                assert len(final["historyPage"]["turns"]) == 2
                assert len(note_wires) == 2, "One explicit organize and check, no automatic note generation"
                assert all(wire["model"] == "kimi-k3" for wire in note_wires)
                assert not errors, errors
            finally:
                if browser and browser.returncode is None:
                    browser.terminate()
                    await browser.wait()
        else:
            request = {**template.model_dump(mode="json"), "executor_kind": "expert", "permission_mode": "auto_edit",
                "coordinator": {"expert_id": expert["id"], "model_id": "connection-b"}, "members": [], "source": expert["projectSource"],
                "prompt": "读取 evidence.txt 和绑定方法，生成一份报告，修改前确认。"}
            if mode == "import-payload":
                # The imported fixture deliberately preserves explicit-only
                # metadata. Binding/installing a method is not user invocation.
                request["skill_invocations"] = [skill_key]
            response = await client.post("/api/expert-teams/tasks", json=request)
            assert response.status_code == 200, response.text
            accepted = response.json()
            run_id = accepted["run_id"]
            pending = await source_when(run_id, lambda value: value["pendingInteraction"] is not None)
            assert not artifact.exists()
            if mode in ("checkpoint", "import", "import-payload"):
                task = active_hosts[run_id]
                old_pid = task.process.pid
                await task.close()
                assert run_id not in active_hosts
                calls = len(wires)
                cold = await read_current_source(run_id)
                assert cold["pendingInteraction"] == pending["pendingInteraction"]
                assert len(wires) == calls and not artifact.exists()
                await revise_definition()
            command = await respond(run_id, pending, mode != "reject")
            if mode in ("checkpoint", "import", "import-payload"):
                assert active_hosts[run_id].process.pid != old_pid
            source = await settled(run_id)
            assert source["missionId"] == accepted["receipt"]["missionId"]
            assert source["interactionReceipts"][0]["response"]["approved"] == (mode != "reject")
            assert artifact.exists() == (mode != "reject")
            if mode != "reject":
                assert artifact.read_text() == "SINGLE_EXPERT_REPORT\n"
                assert len(source["fileChanges"]) == 1
            count = len(wires)
            retry = await client.post(f"/api/runs/{run_id}/runtime/commands", json=command)
            assert retry.status_code == 200 and retry.json()["operation"]["state"] == "applied", retry.text
            cold = await read_current_source(run_id)
            assert cold["histories"] == source["histories"] and len(wires) == count
            captured = capture_native_note_page(run_id, cold)
            original_answer = next(item for item in reversed(captured.sources)
                if item.key.kind == "native_message" and item.data["agent"] == "Assistant")
            if mode != "reject":
                assert "SINGLE_EXPERT_DELIVERED" in original_answer.text
            for kind in ("native_user", "native_message", "native_interaction"):
                evidence = next(item for item in captured.sources if item.key.kind == kind)
                read = await client.post(f"/api/yunbao/task-notes/{run_id}/source", json=evidence.key.model_dump())
                assert read.status_code == 200, read.text
                assert read.json()["key"] == evidence.key.model_dump() and read.json()["text"] == evidence.text
            assert len(wires) == count, "Reading task-note evidence must not call the model"
            from src import task_notes_store
            from src.run_state_store import load_run_state
            from test_task_notes_native_generation import update_body
            note_path = f"/api/yunbao/task-notes/{run_id}"
            note = await client.post(note_path + "/update", json=update_body(model_id="connection-b"))
            assert note.status_code == 200, note.text
            saved_note = task_notes_store.load(run_id)
            assert len(note_wires) == 1 and len(wires) == count and load_run_state(run_id) is None
            assert saved_note.entries[0].requirements[0].sources[0].key.execution_id == source["execution"]["executionId"]
            snapshot = task_notes_store.snapshot_for_recovery(run_id)
            native_files = {path: path.read_bytes() for path in home.rglob("*") if path.is_file()}
            deleted = await client.request("DELETE", f"/api/runs/{run_id}", json={
                "document_id": saved_note.id, "revision": saved_note.revision,
                "entry_count": len(saved_note.entries), "observation_count": 0,
            })
            assert deleted.status_code == 200, deleted.text
            assert task_notes_store.load(run_id) is None
            from src.main import _restore_chat_archive
            from src.session_paths import sessions_data_dir
            archive = next(path for path in (sessions_data_dir() / "recovery/clear-messages" / run_id).glob("*.json")
                           if not path.name.endswith(".task-notes.json"))
            _restore_chat_archive(archive, None)
            assert task_notes_store.snapshot_for_recovery(run_id) == snapshot
            assert load_run_state(run_id) is None
            assert {path: path.read_bytes() for path in home.rglob("*") if path.is_file()} == native_files
            assert len(note_wires) == 1 and len(wires) == count, "Product recovery must not replay SDK work"
            reopened = await client.get(note_path)
            assert reopened.status_code == 200 and reopened.json()["document"] == saved_note.model_dump(mode="json")
            inspect = {"requestId": str(uuid4()), "target": {"executionId": source["execution"]["executionId"]},
                       "payload": {"input": {"prompt": "NATIVE_SINGLE_REWORK"}}}
            original = await prepare_task_continuation(run_id, inspect)
            assert original["pin"]["command"] == "expert.run"
            assert original["pin"]["executor"]["ref"] == {"kind": "expert", "id": native["refs"]["member"].removeprefix("expert:")}
            assert original["binding"]["members"] == [] and original["binding"]["executorKind"] == "expert"
            if mode in ("approve", "import", "import-payload"):
                if mode == "approve":
                    await revise_definition()
                continued = await client.post(f"/api/runs/{run_id}/runtime/commands", json={"request_id": inspect["requestId"],
                    "kind": "send", "execution_id": source["execution"]["executionId"], "prompt": "NATIVE_SINGLE_REWORK"})
                assert continued.status_code == 200, continued.text
                next_pending = await source_when(run_id, lambda value: value["pendingInteraction"] is not None)
                assert next_pending["execution"]["executionId"] != source["execution"]["executionId"]
                assert next_pending["invocations"][0]["contextId"] == source["invocations"][0]["contextId"]
                assert artifact.read_text() == "SINGLE_EXPERT_REPORT\n"
                await respond(run_id, next_pending)
                final = await settled(run_id)
                assert final["missionId"] == source["missionId"] and len(final["historyPage"]["turns"]) == 2
                assert artifact.read_text() == "SINGLE_EXPERT_REVISED_REPORT\n"
                count = len(wires)
                old = await client.post(f"/api/yunbao/task-notes/{run_id}/source", json=original_answer.key.model_dump())
                assert old.status_code == 200 and old.json()["text"] == original_answer.text
                assert "SINGLE_EXPERT_REWORKED" not in old.text and len(wires) == count
                reopened = await client.get(note_path)
                assert reopened.json()["document"] == saved_note.model_dump(mode="json")
                evidence = saved_note.entries[0].evidence[0].sources[0]
                original = await client.post(note_path + "/source", json=evidence.key.model_dump(mode="json"))
                assert original.status_code == 200 and evidence.excerpt in original.json()["text"]
                assert len(note_wires) == 1 and len(wires) == count
        assert not errors, errors
        assert list_agents() == before_agents, "Native summon or continuation wrote legacy roles"
        for archive in home.rglob("*.json*"):
            assert "LOCAL_TEST_CREDENTIAL" not in archive.read_text(errors="replace")
    finally:
        await shutdown_task_hosts()
        await client.aclose()
        await asyncio.to_thread(server.shutdown)
        server.server_close()
        thread.join()
