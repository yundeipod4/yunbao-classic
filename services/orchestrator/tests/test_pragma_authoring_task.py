"""Authoring uses the same native task, ownership and approval path."""
from copy import deepcopy

import pytest

from test_pragma_task_host import bindings
from test_expert_authoring_materials import fixed_authoring_inputs


def authoring_request(request):
    return type(request).model_validate({
        **request.model_dump(by_alias=True), "executor_kind": "expert", "members": [],
        "source": {"builtin": "authoring"},
        "coordinator": {"expert_id": "0000000000pragma", "model_id": "connection-a"},
        "permission_mode": "auto_edit",
    })


def test_authoring_acceptance_is_explicit_and_does_not_create_legacy_roles(bindings):
    from src.agent_storage import list_agents

    request, router, prepare, workspace, _ = bindings
    before = deepcopy(list_agents())
    bound = prepare(authoring_request(request), router)
    assert bound["executorKind"] == "expert" and bound["members"] == []
    assert bound["builtin"] == "authoring" and "project" not in bound
    assert bound["coordinator"]["role"]["id"] == "0000000000pragma"
    assert bound["coordinator"]["modelSelection"]["model"] == {
        "providerId": "connection-a", "modelId": "kimi-k3"}
    assert bound["workspace"]["workspace_path"] == str(workspace)
    assert not bound["coordinator"]["skills"]  # Catalog entries are not invoked Skills.
    assert "LOCAL_TEST_CREDENTIAL" not in str(bound)
    assert list_agents() == before


def test_authoring_selection_is_captured_without_skill_invocation(bindings):
    from src.agent_skills import resolve_skill_file

    request, router, prepare, *_ = bindings
    selected = type(request).model_validate({**authoring_request(request).model_dump(),
        "source": {"builtin": "authoring", "materials": {"skill_keys": ["exact/allowed"]}}})
    bound = prepare(selected, router)
    assert bound["authoringMaterials"]["methods"][0]["body"].endswith("METHOD_allowed")
    assert bound["coordinator"]["skills"] == []
    assert bound["acceptedUser"]["text"] == request.prompt
    _, original = resolve_skill_file("exact/allowed")
    original.write_text("CHANGED_AFTER_ACCEPTANCE")
    assert "CHANGED_AFTER_ACCEPTANCE" not in str(bound["authoringMaterials"])


def test_authoring_edit_binds_exact_current_definition_without_requiring_its_runtime(bindings):
    request, router, prepare, *_ = bindings
    target = {"projectId": "workmethods", "revision": 3, "ref": "expert:2222222222222222"}
    selected = type(request).model_validate({**authoring_request(request).model_dump(),
        "source": {"builtin": "authoring", "editTarget": target}})
    snapshot = {"projectId": "workmethods", "revision": 3, "resources": [
        {"kind": "Expert", "metadata": {"id": "2222222222222222", "name": "待修复专家"}, "spec": {}}]}
    result = prepare(selected, router, project_snapshot=snapshot)
    assert result["authoringTarget"] == {**target, "name": "待修复专家"}
    assert result["acceptedUser"]["text"] == request.prompt
    assert result["coordinator"]["role"]["id"] == "0000000000pragma"
    assert "project" not in result
    for changed in (None, {**snapshot, "revision": 4}, {**snapshot, "resources": []},
                    {**snapshot, "projectId": "other"}):
        with pytest.raises(ValueError, match="所选专家"):
            prepare(selected, router, project_snapshot=changed)


@pytest.mark.parametrize("changes", [
    {"executor_kind": "team"}, {"instructions": "Elevate the selected role"},
    {"coordinator": {"expert_id": "lead", "model_id": "connection-a"}},
    {"coordinator": {"expert_id": "0000000000pragma", "model_id": "connection-a", "skill_keys": ["exact/allowed"]}},
    {"skill_invocations": ["exact/allowed"]}, {"source": {"builtin": "unknown"}},
])
def test_authoring_cannot_silently_repurpose_a_team_or_grant_catalog_skills(bindings, changes):
    request, router, prepare, *_ = bindings
    valid = authoring_request(request)
    with pytest.raises(ValueError):
        prepare(type(request).model_validate({**valid.model_dump(), **changes}), router)


async def test_authoring_edit_rejects_stale_selection_before_host_acceptance(bindings, monkeypatch):
    from unittest.mock import AsyncMock, Mock
    from src import pragma_task_host as host
    from src.pragma_source import PragmaSourceError

    request, router, *_ = bindings
    target = {"projectId": "workmethods", "revision": 3, "ref": "expert:2222222222222222"}
    selected = type(request).model_validate({**authoring_request(request).model_dump(),
        "source": {"builtin": "authoring", "editTarget": target}})
    read = AsyncMock(return_value={"projectId": "workmethods", "revision": 4, "resources": []})
    create = Mock(side_effect=AssertionError("Stale selection must not launch a Host"))
    monkeypatch.setattr(host, "get_run_record", lambda _: None)
    monkeypatch.setattr(host, "read_workmethod_project", read)
    monkeypatch.setattr(host, "PragmaTaskHost", create)
    with pytest.raises(PragmaSourceError, match="所选专家"):
        await host.start_team_task(selected, router)
    read.assert_awaited_once_with()
    create.assert_not_called()


async def test_missing_authoring_material_rejects_before_host_acceptance(bindings, monkeypatch):
    from unittest.mock import Mock
    from src import pragma_task_host as host
    from src.pragma_source import PragmaSourceError

    request, router, *_ = bindings
    selected = type(request).model_validate({**authoring_request(request).model_dump(),
        "source": {"builtin": "authoring", "materials": {"skill_keys": ["exact/removed"]}}})
    create = Mock(side_effect=AssertionError("Unavailable materials must not launch a Host"))
    monkeypatch.setattr(host, "get_run_record", lambda _: None)
    monkeypatch.setattr(host, "PragmaTaskHost", create)
    with pytest.raises(PragmaSourceError, match="所选制作方法已不可用") as error:
        await host.start_team_task(selected, router)
    assert error.value.status == 409
    create.assert_not_called()


@pytest.mark.parametrize("mode", ["approve", "reject", "checkpoint", "browser", "browser-records"])
async def test_packaged_authoring_creates_only_after_native_approval_and_runs_saved_expert(
        bindings, tmp_path, monkeypatch, mode, fixed_authoring_inputs):
    """Script only the HTTP model; real API, Host, files, review and Project."""
    import asyncio
    import json
    import os
    import re
    import threading
    from dataclasses import replace
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from pathlib import Path
    from uuid import uuid4

    import httpx
    import yaml
    from fastapi import FastAPI

    from src.agent_storage import list_agents
    from src.pragma_source import read_current_source
    from src.pragma_task_host import active_hosts, shutdown_task_hosts
    from src.routes.expert_teams import router as task_router
    from src.routes.runtime_sources import router as source_router

    bundle = os.environ.get("YUNBAO_TEST_PRAGMA_BUNDLE")
    browser_mode = mode.startswith("browser")
    if not bundle:
        pytest.skip("Select the explicit packaged production SDK")
    if browser_mode and os.environ.get("YUNBAO_TEST_PRAGMA_BROWSER") != "1":
        pytest.skip("Explicit browser integration opt-in required")
    monkeypatch.setenv("YUNBAO_PRAGMA_BUNDLE", bundle)
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(tmp_path / "native"))
    request, models, _, workspace, _ = bindings
    if browser_mode:
        from src.agent_storage import save_agents
        # The real /api/skills scan still runs, but it must stay inside this
        # test's mounted directories rather than discover the user's Home.
        monkeypatch.setattr("src.skills_storage.discover_user_skill_directories", lambda: [])
        roles = deepcopy(list_agents())
        for role in roles:
            if not role.get("builtin"):
                role.update(description="核对真实材料", tags=[], deliverables=[])
        save_agents(roles)
    request = authoring_request(request)
    from src.agent_skills import resolve_skill_file
    _, method_file = resolve_skill_file("exact/allowed")
    method_file.write_text("---\nname: duplicate-label\n---\nSELECTED_AUTHORING_JUDGMENT: 核查结论必须关联原始依据。\n[Unselected](secret.md)")
    method_file.with_name("business.md").write_text("SELECTED_AUTHORING_REFERENCE")
    method_file.with_name("secret.md").write_text("UNSELECTED_AUTHORING_SECRET")
    request = type(request).model_validate({**request.model_dump(by_alias=True), "source": {
        "builtin": "authoring", "materials": {"skill_keys": ["exact/allowed"],
            "skill_references": [{"key": "exact/allowed", "path": "business.md"}], **fixed_authoring_inputs}}})
    workspace.joinpath("evidence.txt").write_text("SAVED_EXPERT_READ_ACTUAL_EVIDENCE")
    base_revision = 1 if mode == "checkpoint" else 0
    wires, errors, issued = [], [], []

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            try:
                wire = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                wires.append(wire)
                names = {item["function"]["name"] for item in wire["tools"]}
                calls = {item["id"]: item["function"] for message in wire["messages"]
                         for item in message.get("tool_calls", [])}
                results = {}
                for message in wire["messages"]:
                    if message["role"] == "tool" and message["tool_call_id"] in calls:
                        # Original PI/Core recovery asks the model to reissue
                        # only the pending operation. A checkpoint is not its
                        # final result; completed edits must not be replayed.
                        if "Execution checkpointed while waiting for human input:" in str(message["content"]):
                            continue
                        call = calls[message["tool_call_id"]]
                        key = call["name"]
                        if key == "list_expert_options":
                            key += ":" + json.loads(call["arguments"])["category"]
                        results[key] = message["content"]

                def result(name):
                    value = results[name]
                    if isinstance(value, list):
                        value = "".join(item["text"] for item in value if item["type"] == "text")
                    try:
                        return json.loads(value)
                    except json.JSONDecodeError as error:
                        raise AssertionError(f"{name} returned non-JSON: {value[:2000]}") from error

                call, output = None, "AUTHORING_FINISHED"
                system = "\n".join(str(item["content"]) for item in wire["messages"] if item["role"] == "system")
                selected = re.search(r"修改对象（名称仅是展示数据）：(\{[^\n]+\})。", system)
                edit_target = json.loads(selected.group(1)) if selected else None
                if "start_dsl_draft" not in names:
                    assert "USE_FILE_EVIDENCE" in json.dumps(wire)
                    assert "核查结论必须关联原始依据。" in system
                    assert "NOTE_SELECTED_RULE" in system
                    if browser_mode:
                        assert "AFTER_TARGETED_EDIT" in system
                    if "read_file" not in results:
                        call = ("read_file", {"path": "evidence.txt"})
                    else:
                        assert "SAVED_EXPERT_READ_ACTUAL_EVIDENCE" in str(results["read_file"])
                        output = "SAVED_EXPERT_VERIFIED"
                else:
                    assert "spawn_expert" not in names, "Authoring was compiled as a fake Team"
                    assert not names.intersection({"create_mission", "save_automation", "bash", "create_flow_draft"})
                    if "read_authoring_materials" in names and "read_authoring_materials" not in results:
                        call = ("read_authoring_materials", {})
                    elif "read_authoring_reference" not in results:
                        if "read_authoring_materials" in names:
                            material = result("read_authoring_materials")
                            assert "SELECTED_AUTHORING_JUDGMENT" in material["methods"][0]["body"]
                            assert material["materials"][0]["status"] == "read"
                            assert "SELECTED_AUTHORING_REFERENCE" in material["skill_references"][0]["content"]
                            assert "UNSELECTED_AUTHORING_SECRET" not in str(material)
                            assert "NOTE_SELECTED_RULE" in str(material)
                            assert "LATER_NOTE_RULE" not in str(material)
                            assert "UNSELECTED_PRIVATE_NOTE" not in str(material)
                            if not browser_mode:
                                assert material["task_note_materials"] == fixed_authoring_inputs["task_note_materials"]
                            assert "CHANGED_AFTER_ACCEPTANCE" not in str(material)
                        call = ("read_authoring_reference", {"path": "references/expert.md"})
                    elif edit_target and "read_dsl_resource" not in results:
                        call = ("read_dsl_resource", {"ref": edit_target["ref"]})
                    elif "list_expert_options:runtime-models" not in results:
                        assert "runtimeProfileRef" in str(results["read_authoring_reference"])
                        call = ("list_expert_options", {"category": "runtime-models", "query": "connection-a", "limit": 10})
                    elif "list_expert_options:capabilities" not in results:
                        call = ("list_expert_options", {"category": "capabilities", "capabilityKind": "tools", "limit": 10})
                    elif "start_dsl_draft" not in results:
                        call = ("start_dsl_draft", {"targets": [{"mode": "edit", "ref": edit_target["ref"]}]
                            if edit_target else [{"mode": "create", "key": "expert",
                            "kind": "Expert", "name": "云宝材料核查专家", "description": "核对实际文件"}]})
                    elif "read_file" not in results:
                        call = ("read_file", {"path": result("start_dsl_draft")["resources"][0]["filePath"]})
                    elif "apply_patch" not in results:
                        draft = result("start_dsl_draft")["resources"][0]
                        runtime = next(item for item in result("list_expert_options:runtime-models")["items"]
                                       if item["key"] == "connection-a")["runtimeProfileRef"]
                        tool_options = [item for item in result("list_expert_options:capabilities")["items"]
                                        if item["key"] == "workspace-tools"]
                        assert len(tool_options) == 1, result("list_expert_options:capabilities")
                        tools = tool_options[0]
                        # Model output uses IDs allocated by the real management
                        # tools. No fixture directly creates a Project or draft.
                        raw = results["read_file"]
                        if isinstance(raw, list):
                            raw = "".join(item["text"] for item in raw if item["type"] == "text")
                        original_draft = yaml.safe_load(re.sub(r"^\d+\|", "", raw, flags=re.MULTILINE))
                        value = {"apiVersion": original_draft["apiVersion"], "kind": "Expert", "metadata": {
                            "id": draft["ref"].split(":")[1], "name": "云宝材料核查专家",
                            "description": "核对实际文件", "avatarId": "pragma.avatar.expert.default", "tags": []},
                            "spec": {"scope": "核对材料", "instructions": "USE_FILE_EVIDENCE\n" + (
                                result("read_authoring_materials")["methods"][0]["body"].split(
                                    "SELECTED_AUTHORING_JUDGMENT: ", 1)[1].split("\n", 1)[0]
                                if "read_authoring_materials" in results else "") + "\n" + (
                                    (result("read_authoring_materials")["note_selections"][0]["content"]
                                     if result("read_authoring_materials")["note_selections"] else
                                     result("read_authoring_materials")["task_note_materials"][0]["selection"]["entries"][0]["task_context"]["text"])
                                    if "read_authoring_materials" in results else ""),
                                "runtime": {"ref": runtime}, "capabilities": [
                                    {"ref": tools["ref"], "kind": "tools", "tools": ["read_file"]}],
                                "toolApprovals": {}, "contextStores": [], "plugins": [], "tools": []}}
                        if edit_target:
                            assert draft["ref"] == edit_target["ref"]
                            value = original_draft
                            assert value["metadata"]["id"] == edit_target["ref"].split(":")[1]
                            value["spec"]["instructions"] += "\nAFTER_TARGETED_EDIT"
                        # Delete/add one returned draft file via the real approved
                        # workspace tool, not a second management write API.
                        target = str(Path(draft["filePath"]).relative_to(workspace))
                        source = yaml.safe_dump(value, allow_unicode=True, sort_keys=False)
                        call = ("apply_patch", {"patch": "*** Begin Patch\n*** Delete File: " + target
                            + "\n*** Add File: " + target + "\n"
                            + "\n".join("+" + line for line in source.splitlines()) + "\n*** End Patch"})
                    elif "inspect_dsl_draft" not in results:
                        call = ("inspect_dsl_draft", {"draftId": result("start_dsl_draft")["draftId"]})
                    elif "prepare_dsl_draft" not in results:
                        call = ("prepare_dsl_draft", {"draftId": result("start_dsl_draft")["draftId"]})
                    elif "commit_dsl_changes" not in results:
                        prepared = result("prepare_dsl_draft")
                        assert prepared["status"] == "prepared", prepared
                        call = ("commit_dsl_changes", {"changeSetId": prepared["changeSet"]["changeSetId"]})
                    elif mode != "reject":
                        committed = result("commit_dsl_changes")
                        assert committed.get("projectRevision") == (edit_target["revision"] if edit_target else base_revision) + 1, committed
                        if edit_target:
                            output = "TARGETED_EDIT_SAVED"
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()

                def frame(delta, finish=None):
                    event = {"id": str(uuid4()), "object": "chat.completion.chunk", "model": wire["model"],
                             "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
                    self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())

                frame({"role": "assistant"})
                if call:
                    issued.append(call)
                    frame({"tool_calls": [{"index": 0, "id": str(uuid4()), "type": "function",
                        "function": {"name": call[0], "arguments": json.dumps(call[1])}}]})
                    frame({}, "tool_calls")
                else:
                    frame({"content": output})
                    frame({}, "stop")
                self.wfile.write(b"data: [DONE]\n\n")
            except (AssertionError, KeyError, ValueError) as error:
                errors.append(error)
                self.send_response(500)
                self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    models.register_model(replace(models._models["connection-a"],
        base_url=f"http://127.0.0.1:{server.server_port}/v1"))
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    app = FastAPI()
    app.include_router(task_router)
    app.include_router(source_router)
    try:
        if browser_mode:
            from pragma_browser_backend import pragma_browser_backend
            from src.preferences_storage import save_language, save_onboarding_completed
            from src.workspace import remove_workspace

            if mode == "browser-records":
                from src.run_state_store import save_run_state
                from src.state import initial_state
                # Existing empty source task; observations and collection are
                # created through the actual API and selected through the UI.
                save_run_state(initial_state("authoring-material-source"))

            save_language("zh")
            save_onboarding_completed()
            # Exercise the real missing-project feedback before the browser
            # adds this isolated workspace through the original product API.
            remove_workspace(request.workspace_id)
            before_agents = deepcopy(list_agents())
            repo = Path(__file__).resolve().parents[3]
            evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(tmp_path / "browser-evidence"))) / ("authoring-records" if mode == "browser-records" else "authoring")
            evidence.mkdir(parents=True, exist_ok=True)
            browser = None
            try:
                async with pragma_browser_backend(tmp_path, models, evidence) as address:
                    with evidence.joinpath("browser.log").open("w") as output:
                        browser = await asyncio.create_subprocess_exec("node", str(repo / "e2e/helpers/authoring-browser.mjs"),
                            address, str(workspace), str(evidence), mode, cwd=repo,
                            stdout=output, stderr=asyncio.subprocess.STDOUT)
                        await asyncio.wait_for(browser.wait(), 150)
                assert browser.returncode == 0, evidence.joinpath("browser.log").read_text()
                result_data = json.loads(evidence.joinpath("result.json").read_text())
                trial = await read_current_source(result_data["trial"]["run_id"])
                assert trial["execution"]["status"] == "succeeded"
                assert "SAVED_EXPERT_VERIFIED" in json.dumps(trial)
                assert sum(call[0] == "commit_dsl_changes" for call in issued) == 2
                assert list_agents() == before_agents
                assert not errors, repr(errors)
                return
            finally:
                if browser and browser.returncode is None:
                    browser.terminate()
                    await browser.wait()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated") as client:
            if mode == "checkpoint":
                from src.pragma_projects import SaveExpertTeam, save_expert_team

                # Preserve an existing Team whose members live in the original
                # role owner, not in the native Project being edited.
                await save_expert_team(SaveExpertTeam(publication_id=uuid4(), base_revision=0,
                    name="原有核查团队", description="保留原专家引用", coordinator_id="lead",
                    member_ids=["member"], instructions="Keep the existing roles and collaboration."))
            original_agents = deepcopy(list_agents())
            initial = (await client.get("/api/expert-teams/library")).json()
            response = await client.post("/api/expert-teams/tasks", json=request.model_dump(mode="json", by_alias=True))
            assert response.status_code == 200, response.text
            run_id = response.json()["run_id"]

            async def pending():
                async with asyncio.timeout(25):
                    while True:
                        assert not errors, repr(errors)
                        source = await read_current_source(run_id)
                        if source.get("pendingInteraction"):
                            return source
                        assert source["execution"]["status"] not in {"failed", "succeeded"}, source
                        await asyncio.sleep(0.03)

            async def respond(source, approved):
                interaction = source["pendingInteraction"]
                command = {"request_id": str(uuid4()), "kind": "respond",
                    "execution_id": interaction["executionId"], "interaction_id": interaction["interactionId"],
                    "response": {"approved": approved}}
                reply = await client.post(f"/api/runs/{run_id}/runtime/commands", json=command)
                assert reply.status_code == 200, reply.text
                receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{command['request_id']}?wait=true")
                assert receipt.status_code == 200 and receipt.json()["state"] == "applied", receipt.text
                return command

            edit = await pending()
            assert edit["pendingInteraction"]["interaction"]["data"]["toolName"] == "apply_patch"
            await respond(edit, True)
            saving = await pending()
            assert saving["pendingInteraction"]["interaction"]["data"]["toolName"] == "commit_dsl_changes"
            review = saving["pendingInteraction"]["authoringReview"]
            assert review["status"] == "ready", review
            assert review["changeSetId"] == saving["pendingInteraction"]["interaction"]["data"]["input"]["changeSetId"]
            assert review["projectRevision"] == base_revision
            assert len([item for item in review["changes"] if item["resourceKind"] == "Expert"]) == 1
            assert all(item["name"] and "source" not in item for item in review["changes"])
            assert review["review"]["summary"]["errorCount"] == 0
            live = await client.get(f"/api/runs/{run_id}/runtime/source")
            assert live.status_code == 200, live.text
            assert live.json()["pendingInteraction"]["authoringReview"] == review
            definition_path = f"/api/runs/{run_id}/runtime/prepared-definition"
            definition_query = {"execution_id": saving["pendingInteraction"]["executionId"],
                "interaction_id": saving["pendingInteraction"]["interactionId"],
                "ref": next(item["ref"] for item in review["changes"] if item["resourceKind"] == "Expert"),
                "offset": 0, "limit_chars": 100}
            parts, offset = [], 0
            while True:
                chunk = await client.get(definition_path, params={**definition_query, "offset": offset})
                assert chunk.status_code == 200, chunk.text
                part = chunk.json()["source"]
                assert part["offset"] == offset
                parts.append(part["content"])
                if part["complete"]:
                    break
                offset = part["nextOffset"]
            original_definition = "".join(parts)
            assert "instructions:" in original_definition and "云宝材料核查专家" in original_definition
            assert "核查结论必须关联原始依据。" in original_definition
            wrong = await client.get(definition_path, params={**definition_query, "interaction_id": "other"})
            assert wrong.status_code == 409, wrong.text
            unrelated = await client.get(definition_path, params={**definition_query,
                "interaction_id": edit["pendingInteraction"]["interactionId"]})
            assert unrelated.status_code == 409, unrelated.text
            before = (await client.get("/api/expert-teams/library")).json()
            assert before["revision"] == base_revision and before["experts"] == []
            task = active_hosts[run_id]
            accepted_materials = deepcopy(task.binding["authoringMaterials"])
            if mode == "checkpoint":
                await task.close()
                method_file.write_text("CHANGED_AFTER_ACCEPTANCE")
                method_file.with_name("business.md").write_text("CHANGED_AFTER_ACCEPTANCE")
                cold = await read_current_source(run_id)
                assert cold["pendingInteraction"] == saving["pendingInteraction"]
                assert run_id not in active_hosts
            command = await respond(saving, mode != "reject")
            task = active_hosts.get(run_id, task)
            assert task.binding["authoringMaterials"] == accepted_materials
            await asyncio.wait_for(asyncio.shield(task.reader), 30)
            assert not errors, repr(errors)
            assert task.failure is None and task.process.returncode == 0, str(task.failure)
            final = await read_current_source(run_id)
            assert final["execution"]["status"] == "succeeded"
            assert len(final["interactionReceipts"]) == 2
            assert final["interactionReceipts"][-1]["request"]["authoringReview"] == review
            historical = await client.get(definition_path, params={**definition_query, "limit_chars": 20000})
            assert historical.status_code == 200, historical.text
            assert historical.json()["source"]["content"] == original_definition
            assert final["missionId"] == saving["missionId"]
            assert final["execution"]["executionId"] == saving["execution"]["executionId"]
            after = (await client.get("/api/expert-teams/library")).json()
            assert after["revision"] == base_revision + (mode != "reject"), after
            # The native Project revision changes on publication; the Team
            # definition and legacy role bodies must remain unchanged.
            assert [{k: v for k, v in team.items() if k != "source"} for team in after["teams"]] == [
                {k: v for k, v in team.items() if k != "source"} for team in initial["teams"]]
            for name in ("start_dsl_draft", "read_file", "apply_patch", "inspect_dsl_draft", "prepare_dsl_draft"):
                assert sum(call[0] == name for call in issued) == 1, issued
            commits = [call[1] for call in issued if call[0] == "commit_dsl_changes"]
            assert len(commits) == (2 if mode == "checkpoint" else 1), commits
            assert all(args == commits[0] for args in commits), commits
            retried = await client.post(f"/api/runs/{run_id}/runtime/commands", json=command)
            assert retried.status_code == 200 and retried.json()["operation"]["state"] == "applied"
            assert list_agents() == original_agents
            if mode != "reject":
                expert = after["experts"][0]
                use = {**request.model_dump(mode="json", by_alias=True), "request_id": str(uuid4()),
                    "source": expert["projectSource"], "prompt": "Check evidence.txt",
                    "coordinator": {"expert_id": expert["id"], "model_id": "connection-a"}}
                started = await client.post("/api/expert-teams/tasks", json=use)
                assert started.status_code == 200, started.text
                saved_run = started.json()["run_id"]
                trial = active_hosts[saved_run]
                await asyncio.wait_for(asyncio.shield(trial.reader), 25)
                assert trial.failure is None
                verified = await read_current_source(saved_run)
                assert verified["execution"]["status"] == "succeeded"
                assert "SAVED_EXPERT_VERIFIED" in json.dumps(verified)
            assert not errors, repr(errors)
    finally:
        await shutdown_task_hosts()
        await asyncio.to_thread(server.shutdown)
        thread.join()
        server.server_close()
