"""One real authoring path publishes and revises a runnable native team.

Only model HTTP responses are scripted. Project, draft files, approvals,
delegation, native revisions and reports remain the production implementation.
"""
import asyncio
import json
import os
import re
import threading
from copy import deepcopy
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import yaml
from fastapi import FastAPI

from test_pragma_authoring_task import authoring_request
from test_pragma_task_host import bindings


@pytest.mark.parametrize("mode", ["api", "browser"])
async def test_authoring_team_atomic_revision_rejection_and_original_task_reuse(bindings, tmp_path, monkeypatch, mode):
    from src.agent_storage import list_agents
    from src.pragma_projects import read_workmethod_project
    from src.pragma_source import read_current_source
    from src.pragma_task_host import active_hosts, shutdown_task_hosts
    from src.routes.expert_teams import router as tasks
    from src.routes.runtime_sources import router as sources

    bundle = os.environ.get("YUNBAO_TEST_PRAGMA_BUNDLE")
    if not bundle:
        pytest.skip("Select the explicit packaged production SDK")
    if mode == "browser" and os.environ.get("YUNBAO_TEST_PRAGMA_BROWSER") != "1":
        pytest.skip("Explicit browser integration opt-in required")
    monkeypatch.setenv("YUNBAO_PRAGMA_BUNDLE", bundle)
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(tmp_path / "native"))
    template, models, _, workspace, _ = bindings
    if mode == "browser":
        from src.agent_storage import save_agents
        monkeypatch.setattr("src.skills_storage.discover_user_skill_directories", lambda: [])
        roles = deepcopy(list_agents())
        for role in roles:
            if not role.get("builtin"):
                role.update(description="核对真实材料", tags=[], deliverables=[])
        save_agents(roles)
    before_roles = deepcopy(list_agents())
    workspace.joinpath("evidence.txt").write_text("ACTUAL_TEAM_AUTHORING_EVIDENCE")
    errors, calls_seen, definitions = [], [], {}
    refs = {}
    candidates = {}
    phase = {"version": 1, "approve": True}
    evidence = []

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            try:
                wire = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                names = {tool["function"]["name"] for tool in wire["tools"]}
                calls = {item["id"]: item["function"] for message in wire["messages"]
                         for item in message.get("tool_calls", [])}
                # A continued root retains previous tool results. Only the
                # current request may satisfy this new delegation's checks.
                current_start = next((index for index in range(len(wire["messages"]) - 1, -1, -1)
                    if wire["messages"][index]["role"] == "user"
                    and "CHECK_ORIGINAL_BINDING" in str(wire["messages"][index]["content"])), 0)
                reusing = current_start > 0
                results = {}
                for message in wire["messages"][current_start:]:
                    if message["role"] != "tool" or message["tool_call_id"] not in calls:
                        continue
                    call = calls[message["tool_call_id"]]
                    args = json.loads(call["arguments"])
                    key = call["name"]
                    if key == "list_expert_options":
                        key += ":" + args["category"]
                    if key == "read_file":
                        key += ":" + args["path"]
                    if key == "read_authoring_reference":
                        key += ":" + args["path"]
                    content = message["content"]
                    results[key] = content if isinstance(content, str) else "".join(
                        item["text"] for item in content if item["type"] == "text")

                def result(name):
                    return json.loads(results[name])

                call, output = None, None
                if "start_dsl_draft" in names:
                    system = str([item for item in wire["messages"] if item["role"] == "system"])
                    version = (2 if 'mode: "edit"' in system else 1) if mode == "browser" else phase["version"]
                    if version == 2:
                        system = str([item for item in wire["messages"] if item["role"] == "system"])
                        assert refs["member"] in system and 'mode: "edit"' in system, system
                    if "read_authoring_reference:references/expert.md" not in results:
                        call = ("read_authoring_reference", {"path": "references/expert.md"})
                    elif "read_authoring_reference:references/expert-team.md" not in results:
                        call = ("read_authoring_reference", {"path": "references/expert-team.md"})
                    elif "list_expert_options:runtime-models" not in results:
                        call = ("list_expert_options", {"category": "runtime-models", "query": "connection-a", "limit": 10})
                    elif "list_expert_options:capabilities" not in results:
                        call = ("list_expert_options", {"category": "capabilities", "capabilityKind": "tools", "limit": 10})
                    elif "start_dsl_draft" not in results:
                        targets = [{"mode": "create", "key": key, "kind": kind,
                            "name": name, "description": "依据真实材料协作核查"} for key, kind, name in (
                            ("lead", "Expert", "云宝核查协调专家"),
                            ("member", "Expert", "云宝材料核验专家"),
                            ("team", "ExpertTeam", "云宝协作核查团队"))] if version == 1 else [
                                {"mode": "edit", "ref": ref} for ref in refs.values()]
                        call = ("start_dsl_draft", {"targets": targets})
                    else:
                        draft = result("start_dsl_draft")
                        assert len(draft["resources"]) == 3, draft
                        if version == 1:
                            refs.update({item["key"]: item["ref"] for item in draft["resources"]})
                        unread = next((item for item in draft["resources"]
                                       if "read_file:" + item["filePath"] not in results), None)
                        if unread:
                            call = ("read_file", {"path": unread["filePath"]})
                        elif "apply_patch" not in results:
                            runtime = next(item for item in result("list_expert_options:runtime-models")["items"]
                                           if item["key"] == "connection-a")["runtimeProfileRef"]
                            capability = next(item for item in result("list_expert_options:capabilities")["items"]
                                              if item["key"] == "workspace-tools")["ref"]
                            patch = "*** Begin Patch\n"
                            candidate = {}
                            for item in draft["resources"]:
                                key = next(key for key, ref in refs.items() if ref == item["ref"])
                                raw = results["read_file:" + item["filePath"]]
                                # This is the actual line-numbered file reader, not
                                # a test-created Project or retained model object.
                                value = yaml.safe_load(re.sub(r"^\d+\|", "", raw, flags=re.MULTILINE))
                                assert value["metadata"]["id"] == item["ref"].split(":")[1], raw
                                if version == 1:
                                    if key != "team":
                                        value["spec"].update(scope="核对原始资料并交付可验证结论",
                                            runtime={"ref": runtime}, capabilities=[{"ref": capability, "kind": "tools",
                                                "tools": ["read_file", "apply_patch"] if key == "member" else ["list_dir"]}])
                                    else:
                                        value["spec"].update(coordinator={"ref": refs["lead"]}, members=[{"ref": refs["member"]}])
                                        # The native coordinator already has member
                                        # authority. Permission maps only govern members.
                                else:
                                    if mode == "api":
                                        assert value == definitions[key], "Editing did not read the complete saved resource"
                                    assert value["spec"] == definitions[key]["spec"], "Editing did not read the original saved resource"
                                    assert all(value["metadata"][name] == field
                                        for name, field in definitions[key]["metadata"].items())
                                value["spec"]["instructions"] = f"{key.upper()}_RULES_V{version}"
                                path = str(Path(item["filePath"]).relative_to(workspace))
                                source = yaml.safe_dump(value, allow_unicode=True, sort_keys=False)
                                patch += f"*** Delete File: {path}\n*** Add File: {path}\n"
                                patch += "\n".join("+" + line for line in source.splitlines()) + "\n"
                                candidate[key] = value
                            candidates[draft["draftId"]] = candidate
                            call = ("apply_patch", {"patch": patch + "*** End Patch"})
                        elif "inspect_dsl_draft" not in results:
                            call = ("inspect_dsl_draft", {"draftId": draft["draftId"]})
                        elif "prepare_dsl_draft" not in results:
                            call = ("prepare_dsl_draft", {"draftId": draft["draftId"]})
                        elif "commit_dsl_changes" not in results:
                            prepared = result("prepare_dsl_draft")
                            assert prepared["status"] == "prepared", prepared
                            call = ("commit_dsl_changes", {"changeSetId": prepared["changeSet"]["changeSetId"]})
                        else:
                            approved = results["commit_dsl_changes"] != "User declined commit_dsl_changes."
                            if mode == "api":
                                assert approved is phase["approve"]
                            if approved:
                                assert result("commit_dsl_changes")["projectRevision"] == version
                                definitions.update(candidates[draft["draftId"]])
                            else:
                                assert results["commit_dsl_changes"] == "User declined commit_dsl_changes."
                            output = "AUTHORING_TEAM_FINISHED"
                elif "spawn_expert" in names:
                    system = " ".join(str(message["content"]) for message in wire["messages"] if message["role"] == "system")
                    version = 2 if "LEAD_RULES_V2" in system else 1
                    assert f"LEAD_RULES_V{version}" in system
                    # Pragma's always-on TEAM.md is reference context in the
                    # user message, not elevated into the system instruction.
                    context = " ".join(str(message["content"]) for message in wire["messages"] if message["role"] == "user")
                    assert "TEAM.md" in context and f"TEAM_RULES_V{version}" in context
                    marker = f"MEMBER_{'REUSED' if reusing else 'REPORT'}_V{version}"
                    if "spawn_expert" not in results:
                        call = ("spawn_expert", {"expertId": refs["member"].split(":")[1],
                            "task": "CHECK_ORIGINAL_BINDING 重新读取材料并输出独立报告" if reusing else "读取 evidence.txt 并写出核查报告"})
                    elif marker not in str(results):
                        call = ("wait_experts", {"invocationIds": [result("spawn_expert")["invocationId"]], "timeoutMs": 30000})
                    else:
                        output = f"ORIGINAL_BINDING_V{version}" if reusing else f"TEAM_VERIFIED_V{version}"
                else:
                    system = " ".join(str(message["content"]) for message in wire["messages"] if message["role"] == "system")
                    version = 2 if "MEMBER_RULES_V2" in system else 1
                    assert f"MEMBER_RULES_V{version}" in system
                    context = " ".join(str(message["content"]) for message in wire["messages"] if message["role"] == "user")
                    assert "TEAM.md" in context and f"TEAM_RULES_V{version}" in context
                    report = f"report-{'reused-' if reusing else ''}v{version}.txt"
                    marker = f"MEMBER_{'REUSED' if reusing else 'REPORT'}_V{version}"
                    if "read_file:evidence.txt" not in results:
                        call = ("read_file", {"path": "evidence.txt"})
                    elif "apply_patch" not in results:
                        assert "ACTUAL_TEAM_AUTHORING_EVIDENCE" in results["read_file:evidence.txt"]
                        call = ("apply_patch", {"patch": f"*** Begin Patch\n*** Add File: {report}\n"
                            f"+{marker}: ACTUAL_TEAM_AUTHORING_EVIDENCE\n*** End Patch"})
                    elif f"read_file:{report}" not in results:
                        call = ("read_file", {"path": report})
                    else:
                        assert marker in results[f"read_file:{report}"]
                        output = f"{marker}: ACTUAL_TEAM_AUTHORING_EVIDENCE"
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()

                def frame(delta, finish=None):
                    event = {"id": str(uuid4()), "object": "chat.completion.chunk", "model": wire["model"],
                             "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
                    self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())

                frame({"role": "assistant"})
                if call:
                    calls_seen.append(call)
                    frame({"tool_calls": [{"index": 0, "id": str(uuid4()), "type": "function",
                        "function": {"name": call[0], "arguments": json.dumps(call[1])}}]})
                    frame({}, "tool_calls")
                else:
                    frame({"content": output})
                    frame({}, "stop")
                self.wfile.write(b"data: [DONE]\n\n")
            except (AssertionError, KeyError, ValueError, TypeError) as error:
                errors.append(repr(error))
                self.send_response(500)
                self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    models.register_model(replace(models._models["connection-a"], base_url=f"http://127.0.0.1:{server.server_port}/v1"))
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    app = FastAPI()
    app.include_router(tasks)
    app.include_router(sources)
    try:
        if mode == "browser":
            from pragma_browser_backend import pragma_browser_backend
            from src.preferences_storage import save_language, save_onboarding_completed

            save_language("zh")
            save_onboarding_completed()
            repo = Path(__file__).resolve().parents[3]
            evidence_dir = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(tmp_path / "browser-evidence"))) / "authoring-team"
            evidence_dir.mkdir(parents=True, exist_ok=True)
            browser = None
            try:
                async with pragma_browser_backend(tmp_path, models, evidence_dir) as address:
                    with evidence_dir.joinpath("browser.log").open("w") as output:
                        browser = await asyncio.create_subprocess_exec("node", str(repo / "e2e/helpers/authoring-team-browser.mjs"),
                            address, str(workspace), str(evidence_dir), cwd=repo,
                            stdout=output, stderr=asyncio.subprocess.STDOUT)
                        await asyncio.wait_for(browser.wait(), 240)
                assert browser.returncode == 0, evidence_dir.joinpath("browser.log").read_text() + repr(errors)
                result_data = json.loads(evidence_dir.joinpath("result.json").read_text())
                for run_id in result_data["runIds"]:
                    source = await read_current_source(run_id)
                    assert source["execution"]["status"] == "succeeded"
                for version in (1, 2):
                    assert workspace.joinpath(f"report-v{version}.txt").read_text() == f"MEMBER_REPORT_V{version}: ACTUAL_TEAM_AUTHORING_EVIDENCE\n"
                reused = await read_current_source(result_data["oldRun"])
                assert reused["missionId"] == result_data["oldMission"]
                assert reused["execution"]["executionId"] != result_data["oldExecution"]
                assert "ORIGINAL_BINDING_V1" in json.dumps(reused) and "ORIGINAL_BINDING_V2" not in json.dumps(reused)
                assert workspace.joinpath("report-reused-v1.txt").read_text() == "MEMBER_REUSED_V1: ACTUAL_TEAM_AUTHORING_EVIDENCE\n"
                assert not workspace.joinpath("report-reused-v2.txt").exists()
                assert sum(call[0] == "commit_dsl_changes" for call in calls_seen) == 3
                assert sum(call[0] == "spawn_expert" for call in calls_seen) == 3
                assert list_agents() == before_roles and not errors
                return
            finally:
                if browser and browser.returncode is None:
                    browser.terminate()
                    await browser.wait()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated") as client:
            async def library():
                reply = await client.get("/api/expert-teams/library")
                assert reply.status_code == 200, reply.text
                return reply.json()

            async def start(body):
                reply = await client.post("/api/expert-teams/tasks", json={**body, "request_id": str(uuid4())})
                assert reply.status_code == 200, reply.text
                return reply.json()["run_id"]

            async def source_when(run_id, predicate):
                async with asyncio.timeout(40):
                    while True:
                        assert not errors, "\n".join(errors)
                        value = await read_current_source(run_id)
                        if predicate(value):
                            return value
                        assert value["execution"]["status"] != "failed", value
                        await asyncio.sleep(0.03)

            async def respond(run_id, source, approved):
                pending = source["pendingInteraction"]
                response = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                    "request_id": str(uuid4()), "kind": "respond", "execution_id": pending["executionId"],
                    "interaction_id": pending["interactionId"], "response": {"approved": approved}})
                assert response.status_code == 200, response.text

            async def settled(run_id):
                task = active_hosts[run_id]
                await asyncio.wait_for(asyncio.shield(task.reader), 40)
                assert not errors, errors
                assert task.failure is None and task.process.returncode == 0
                return await read_current_source(run_id)

            async def author(version, approve):
                phase.update(version=version, approve=approve)
                before = await library()
                run_id = await start({**authoring_request(template).model_dump(mode="json"),
                    **({"source": {"builtin": "authoring", "editTarget": {
                        "projectId": "workmethods", "revision": before["revision"], "ref": refs["member"]}}} if version == 2 else {}),
                    "prompt": "制作核查团队及协调、核验两位专家，一起审阅保存。" if version == 1
                        else "按试用反馈修订这三项已有定义的工作规则，保留模型、能力与协作关系。"})
                patch = await source_when(run_id, lambda value: value.get("pendingInteraction"))
                assert patch["pendingInteraction"]["interaction"]["data"]["toolName"] == "apply_patch"
                await respond(run_id, patch, True)
                saving = await source_when(run_id, lambda value: value.get("pendingInteraction")
                    and value["pendingInteraction"]["interaction"]["data"]["toolName"] == "commit_dsl_changes")
                review = saving["pendingInteraction"]["authoringReview"]
                changes = [item for item in review["changes"] if item["resourceKind"] in {"Expert", "ExpertTeam"}]
                assert len(changes) == 3 and {item["action"] for item in changes} == {"created" if version == 1 else "updated"}
                assert review["review"]["summary"]["errorCount"] == 0
                assert await library() == before, "Preparing/editing published partial resources"
                await respond(run_id, saving, approve)
                final = await settled(run_id)
                assert final["execution"]["status"] == "succeeded"
                receipt = next(item for item in final["interactionReceipts"]
                    if item["request"]["interactionId"] == saving["pendingInteraction"]["interactionId"])
                assert receipt["request"]["executionId"] == saving["execution"]["executionId"]
                assert receipt["response"]["approved"] is approve
                assert receipt["request"]["authoringReview"] == review
                after = await library()
                assert after["revision"] == before["revision"] + int(approve)
                if not approve:
                    assert after == before
                else:
                    # Compare actual published resources, including native
                    # default metadata (e.g. avatarId), on the next edit.
                    snapshot = await read_workmethod_project(after["revision"])
                    for key, ref in refs.items():
                        published = next(item for item in snapshot["resources"]
                            if item["metadata"]["id"] == ref.split(":")[1])
                        expected = definitions[key]
                        assert published["spec"] == expected["spec"]
                        assert all(published["metadata"][name] == value
                            for name, value in expected["metadata"].items())
                        definitions[key] = deepcopy(published)
                assert list_agents() == before_roles
                evidence.append({"stage": "author", "runId": run_id, "approved": approve,
                    "revision": after["revision"], "refs": list(refs.values()),
                    "interactionId": receipt["request"]["interactionId"]})
                return after

            async def trial(saved, version):
                team = saved["teams"][0]
                run_id = await start({**template.model_dump(mode="json"), "source": team["source"],
                    "instructions": team["instructions"],
                    "coordinator": {"expert_id": team["coordinatorId"], "model_id": "connection-a"},
                    "members": [{"expert_id": team["memberIds"][0], "model_id": "connection-a"}],
                    "permission_mode": "auto_edit", "prompt": "核查材料并生成报告"})
                pending = await source_when(run_id, lambda value: value.get("pendingInteraction"))
                assert not workspace.joinpath(f"report-v{version}.txt").exists()
                assert pending["pendingInteraction"]["interaction"]["data"]["toolName"] == "apply_patch"
                await respond(run_id, pending, True)
                final = await settled(run_id)
                assert f"TEAM_VERIFIED_V{version}" in json.dumps(final)
                assert workspace.joinpath(f"report-v{version}.txt").read_text() == f"MEMBER_REPORT_V{version}: ACTUAL_TEAM_AUTHORING_EVIDENCE\n"
                evidence.append({"stage": "trial", "runId": run_id, "revision": version,
                    "report": str(workspace / f"report-v{version}.txt")})
                return run_id, final

            first = await author(1, True)
            assert len(first["experts"]) == 2 and len(first["teams"]) == 1
            old_run, old_source = await trial(first, 1)
            await author(2, False)
            second = await author(2, True)
            assert {item["id"] for item in first["experts"]} == {item["id"] for item in second["experts"]}
            assert first["teams"][0]["source"]["ref"] == second["teams"][0]["source"]["ref"]
            await trial(second, 2)
            command = await client.post(f"/api/runs/{old_run}/runtime/commands", json={
                "request_id": str(uuid4()), "kind": "send", "execution_id": old_source["execution"]["executionId"],
                "prompt": "CHECK_ORIGINAL_BINDING"})
            assert command.status_code == 200, command.text
            pending = await source_when(old_run, lambda value: value.get("pendingInteraction"))
            assert pending["pendingInteraction"]["interaction"]["data"]["toolName"] == "apply_patch"
            assert not workspace.joinpath("report-reused-v1.txt").exists()
            await respond(old_run, pending, True)
            reused = await source_when(old_run, lambda value: value["execution"]["executionId"] != old_source["execution"]["executionId"]
                and value["execution"]["status"] == "succeeded")
            assert "ORIGINAL_BINDING_V1" in json.dumps(reused) and "ORIGINAL_BINDING_V2" not in json.dumps(reused)
            assert reused["missionId"] == old_source["missionId"]
            assert workspace.joinpath("report-reused-v1.txt").read_text() == "MEMBER_REUSED_V1: ACTUAL_TEAM_AUTHORING_EVIDENCE\n"
            assert not workspace.joinpath("report-reused-v2.txt").exists()
            assert sum(call[0] == "commit_dsl_changes" for call in calls_seen) == 3
            assert sum(call[0] == "spawn_expert" for call in calls_seen) == 3
            assert list_agents() == before_roles and not errors
            evidence.append({"stage": "reuse", "runId": old_run, "missionId": reused["missionId"],
                "previousExecution": old_source["execution"]["executionId"],
                "executionId": reused["execution"]["executionId"], "acceptedRevision": 1,
                "currentRevision": second["revision"], "report": str(workspace / "report-reused-v1.txt")})
            print(json.dumps({"verifiedStages": evidence, "errors": errors}, ensure_ascii=False))
    finally:
        await shutdown_task_hosts()
        await asyncio.to_thread(server.shutdown)
        thread.join()
        server.server_close()
