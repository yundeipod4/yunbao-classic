"""Real role/Host/CLI/approval chain; only model and cloud HTTP are controlled."""
from __future__ import annotations

import asyncio
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shlex
import shutil
import socket
import sys
import threading
from uuid import uuid4

import httpx
import pytest

from test_pragma_projects import native_project
from test_pragma_task_host import bindings


async def run_original_browser(app, workspace, tmp_path, expert=None):
    import uvicorn
    from src.preferences_storage import save_language, save_onboarding_completed

    save_language("zh")
    save_onboarding_completed()
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    backend = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, lifespan="off", log_level="warning"))
    serving = asyncio.create_task(backend.serve(sockets=[sock]))
    repo = Path(__file__).resolve().parents[3]
    evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(tmp_path / "browser"))) / (
        "research-single" if expert else "research-flow")
    evidence.mkdir(parents=True, exist_ok=True)
    browser = None
    try:
        async with asyncio.timeout(10):
            while not backend.started:
                if serving.done():
                    await serving
                await asyncio.sleep(.01)
        with evidence.joinpath("browser.log").open("w") as output:
            browser = await asyncio.create_subprocess_exec("node", str(repo / "e2e/helpers/research-expert-browser.mjs"),
                f"http://127.0.0.1:{sock.getsockname()[1]}", str(workspace), str(evidence),
                json.dumps({"id": expert["id"], "name": expert["name"], "source": expert["projectSource"]}) if expert else "", cwd=repo,
                stdout=output, stderr=asyncio.subprocess.STDOUT)
            await asyncio.wait_for(browser.wait(), 180)
        assert browser.returncode == 0, evidence.joinpath("browser.log").read_text()
        return json.loads(evidence.joinpath("result.json").read_text())
    finally:
        if browser and browser.returncode is None:
            browser.terminate()
            await browser.wait()
        backend.should_exit = True
        await serving
        sock.close()


@pytest.mark.parametrize("mode", ["complete", "business-error", "unknown", "browser", "revision-recovery"])
@pytest.mark.parametrize("executor", ["team", "expert"])
async def test_research_expert_cli_business_and_reuse(native_project, tmp_path, monkeypatch, mode, executor):
    from src import foreground_shell as fg
    from src.agent_storage import get_agent_by_id, save_agents
    from src.builtin_experts import RESEARCH_EXPERT_ID, RESEARCH_SKILL_KEY
    from src.main import app
    from src.pragma_source import read_current_source
    from src.pragma_task_host import PragmaTaskHost, active_hosts, shutdown_task_hosts
    from src.skills_storage import BUILTIN_SKILLS_ROOT

    if mode == "browser" and os.environ.get("YUNBAO_TEST_PRAGMA_BROWSER") != "1":
        pytest.skip("Explicit browser integration opt-in required")
    fixture, _home = native_project
    revision_recovery = mode == "revision-recovery"
    if revision_recovery:
        upstream = json.loads(Path(os.environ["YUNBAO_PRAGMA_BUNDLE"], "pragma/UPSTREAM.json").read_text())
        if upstream["revision"] == "5232703bb8e9802b38b2f0befb71fa53528a7314":
            pytest.skip("The adopted 5232703 SDK predates native Skill content revisions; run this case with the upgrade candidate")
    check_member_continuation = revision_recovery and executor == "team"
    model_reference = "references/model-serving.md"
    method_files = ("SKILL.md", "references/workflows.md", model_reference)
    if revision_recovery:
        # Edit only an isolated copy of the actual shipped research method.
        # Keep the real role, exact builtin key, CLI and native task entry.
        isolated_methods = tmp_path / "shipped-methods"
        shutil.copytree(BUILTIN_SKILLS_ROOT / "ctyun-research", isolated_methods / "ctyun-research")
        monkeypatch.setattr("src.skills_storage.BUILTIN_SKILLS_ROOT", isolated_methods)
        BUILTIN_SKILLS_ROOT = isolated_methods
        for relative in method_files:
            path = isolated_methods / "ctyun-research" / relative
            path.write_text(path.read_text() + "\nRESEARCH_REVISION_ONE\n")
    template, models, _, workspace, roles = fixture
    for role in roles:
        role.update(tags=[], deliverables=[], description="隔离测试角色")
    roles[0].update(name="云宝研发专家", description="组织科研任务并核对交付。")
    save_agents(roles)
    if check_member_continuation:
        (workspace / "baseline-a.md").write_text("A-771: historical p95 46 ms at concurrency 1")
    original = get_agent_by_id(RESEARCH_EXPERT_ID)
    cli = BUILTIN_SKILLS_ROOT / "ctyun-research/cli-kyzs"
    config = tmp_path / "isolated-cloud-config"
    config.write_text("[fixture]\naccess_key=LOCAL_RESEARCH_AK\nsecret_key=LOCAL_RESEARCH_SK\n")
    config.chmod(0o600)
    bootstrap = tmp_path / "isolated-research-cli.py"
    artifact = workspace / "research-status.json"
    handles, cloud_calls, wires, errors, note_wires = [], [], [], [], []
    expected_method_marker = "RESEARCH_REVISION_ONE"
    original_start = fg.start_foreground

    def observe_start(*args, **kwargs):
        handle = original_start(*args, **kwargs)
        handles.append(handle)
        return handle

    monkeypatch.setattr(fg, "start_foreground", observe_start)
    host_starts = []
    original_boot = PragmaTaskHost._boot

    async def observe_host_boot(self):
        host_starts.append(self.run_id)
        await original_boot(self)

    monkeypatch.setattr(PragmaTaskHost, "_boot", observe_host_boot)
    resource = {"id": 301, "name": "research-case", "state": "RUNNING", "regionName": "fixture-region"}
    remote = {"ide": None}

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            try:
                raw = self.rfile.read(int(self.headers["Content-Length"]))
                wire = json.loads(raw) if raw else {}
                if self.path.startswith("/api/bc/v2/"):
                    cloud_calls.append({"path": self.path, "body": wire})
                    assert self.headers.get("ctyun-eop-request-id")
                    if self.path.endswith("/createIde"):
                        assert wire == {"name": "research-case", "imageId": 10, "queueId": 20,
                                        "regionName": "fixture-region", "specId": 30}
                        assert remote["ide"] is None, "Do not recreate an accepted resource"
                        if mode != "business-error":
                            remote["ide"] = resource
                        if mode == "unknown":
                            # The remote accepted the write, then lost its reply.
                            self.connection.shutdown(socket.SHUT_RDWR)
                            self.connection.close()
                            return
                        result = ({"status": {"code": "PermissionDenied", "message": "Fixture access denied"}}
                                  if mode == "business-error" else {"status": {"code": "ok"}, "ideId": 301})
                    elif self.path.endswith("/listIdes"):
                        assert wire == {}
                        assert remote["ide"] is not None
                        result = {"status": {"code": "ok"}, "ides": [remote["ide"]], "totalRecord": 1}
                    else:
                        assert self.path.endswith("/getIdeDetail") and wire == {"ideId": 301}
                        assert remote["ide"] is not None
                        result = {"status": {"code": "ok"}, "ide": remote["ide"]}
                    payload = json.dumps({"statusCode": "200", "returnObj": result}).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                    return

                if not wire.get("tools"):
                    from test_task_notes_service import organization_candidate

                    payload = json.loads(wire["messages"][-1]["content"])
                    sources = payload["sources"]["sources"]
                    user = next(row for row in sources if row["key"]["kind"] == "native_user")
                    # Team members' private histories are excluded. A single
                    # expert's own tools are root evidence, not member history.
                    answer = next(row for row in sources
                                  if row["key"]["kind"] == "native_message"
                                  and row["data"].get("message", {}).get("role") == "assistant"
                                  and "科研状态已核对，查询结果已保存。" in row["text"])
                    note_wires.append({"wire": wire, "sources": sources,
                                       "host_starts": list(host_starts),
                                       "active_runs": list(active_hosts), "cloud_calls": len(cloud_calls)})
                    statement = {"text": "创建科研开发机、核对状态并保存报告。", "basis": "source",
                                 "sources": [user["reference_id"]]}
                    if wire["messages"][0]["content"].startswith("本次用途是检查"):
                        candidate = {"check": {"findings": [], "unknowns": [{
                            "text": "开发机状态不等于框架或训练已通过验证。", "basis": "inference",
                            "sources": [answer["reference_id"]]}]}}
                    else:
                        candidate = organization_candidate({
                            "title": "核验科研开发机", "task_context": statement,
                            "requirements": [{**statement, "state": "confirmed"}],
                            "feedback": [], "attempts": [], "reviews": [], "relations": [],
                            "evidence": [{"id": "research-report", "kind": "agent_claim",
                                          "scope": "专家公开回复", "outcome": "reported",
                                          "text": "专家报告查询结果已保存；不代表框架或训练成功。",
                                          "basis": "source", "sources": [answer["reference_id"]]}]})
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.end_headers()
                    event = {"choices": [{"delta": {"role": "assistant", "content": json.dumps(candidate)},
                                          "finish_reason": "stop"}]}
                    self.wfile.write(("data: " + json.dumps(event) + "\n\ndata: [DONE]\n\n").encode())
                    return

                wires.append(wire)
                messages = wire["messages"]
                recheck = any(item["role"] == "user" and "RESEARCH_RECHECK" in json.dumps(item)
                              for item in messages)
                if recheck:
                    start = max(i for i, item in enumerate(messages)
                                if item["role"] == "user" and "RESEARCH_RECHECK" in json.dumps(item))
                    previous = messages[:start]
                    messages = messages[start:]
                text = json.dumps(messages, ensure_ascii=False)
                call = None
                if self.path.startswith("/lead/"):
                    submitted = [c["function"] for item in messages for c in item.get("tool_calls", [])]
                    launches = {c["id"] for item in messages for c in item.get("tool_calls", [])
                                if c["function"]["name"] in {"spawn_expert", "continue_expert"}}
                    receipts = [json.loads(item["content"]) for item in messages
                                if item.get("tool_call_id") in launches]
                    if check_member_continuation and not recheck and not submitted:
                        call = ("spawn_expert", {"expertId": "member", "task": "核对 baseline-a.md 中的 A 机记录"})
                    elif check_member_continuation and recheck and not submitted:
                        original_call = next(c["id"] for item in previous for c in item.get("tool_calls", [])
                                             if c["function"]["name"] == "spawn_expert"
                                             and json.loads(c["function"]["arguments"])["expertId"] == RESEARCH_EXPERT_ID)
                        original_receipt = next(json.loads(item["content"]) for item in previous
                                                if item.get("tool_call_id") == original_call)
                        call = ("continue_expert", {"contextId": original_receipt["contextId"],
                                "task": "RESEARCH_RECHECK：读取 research-followup.log，只核对 B。"})
                    elif not submitted or (check_member_continuation and not recheck and len(submitted) == 1):
                        if recheck and mode in {"browser", "revision-recovery"}:
                            assert "research-followup.log" in text
                        call = ("spawn_expert", {"expertId": RESEARCH_EXPERT_ID,
                            "task": ("RESEARCH_RECHECK：读取 research-followup.log，区分本地日志与云端事实。"
                                     if mode in {"browser", "revision-recovery"} else "RESEARCH_RECHECK") if recheck else "按选定科研方法创建开发机、查询验证并保存报告。"})
                    # In this case the lead returns before B's approval. Core
                    # must auto-wait and preserve that wait on Host shutdown.
                    elif (receipts and not (check_member_continuation and not recheck)
                          and not any(marker in text for marker in ("RESEARCH_MEMBER_VERIFIED", "RESEARCH_MEMBER_FAILED"))):
                        call = ("wait_experts", {"invocationIds": [r["invocationId"] for r in receipts], "timeoutMs": 30000})
                    output = ("科研创建失败：账号无权操作，未创建资源。" if mode == "business-error"
                              else "科研复核已完成，仅查询原开发机。" if recheck
                              else "科研状态已核对，查询结果已保存。")
                elif check_member_continuation and any(
                    item["role"] == "system" and "ROLE_member" in item["content"] for item in messages
                ):
                    if not any(item["role"] == "tool" for item in messages):
                        call = ("read_file", {"path": "baseline-a.md"})
                    output = "A-771: historical p95 46 ms at concurrency 1"
                else:
                    if executor == "expert":
                        assert "spawn_expert" not in {tool["function"]["name"] for tool in wire["tools"]}
                    assert "云宝天翼云科研助手专家" in json.dumps(wire, ensure_ascii=False)
                    injected = "\n".join(item["content"] for item in wire["messages"]
                                         if isinstance(item.get("content"), str))
                    assert original["markdownDoc"].strip() in injected
                    if mode == "browser" and executor == "expert":
                        assert "核验口径甲" in injected and "核验口径乙" not in injected
                    assert "LOCAL_RESEARCH_SK" not in json.dumps(wire)
                    receipts = json.dumps([item for item in messages if item["role"] == "tool"], ensure_ascii=False)
                    functions = [c["function"] for item in messages for c in item.get("tool_calls", [])]
                    command_receipts = []
                    for item in messages:
                        for tool in item.get("tool_calls", []):
                            if tool["function"]["name"] != "run_command":
                                continue
                            reply = next((r for r in messages if r["role"] == "tool"
                                          and r.get("tool_call_id") == tool["id"]), None)
                            if reply is not None and "Execution checkpointed" not in json.dumps(reply):
                                command_receipts.append(reply)
                    if "# 云宝科研计算方法" not in receipts:
                        call = ("read_skill", {"key": RESEARCH_SKILL_KEY})
                    elif not any(f["name"] == "read_skill" and "workflows.md" in f["arguments"] for f in functions):
                        call = ("read_skill", {"key": RESEARCH_SKILL_KEY, "path": "references/workflows.md"})
                    elif revision_recovery and not any(
                        f["name"] == "read_skill" and model_reference in f["arguments"] for f in functions
                    ):
                        call = ("read_skill", {"key": RESEARCH_SKILL_KEY, "path": model_reference})
                    elif recheck and mode in {"browser", "revision-recovery"} and "RESEARCH_LOG_READ" not in receipts:
                        user_input = next(item["content"] for item in messages if item["role"] == "user")
                        if isinstance(user_input, list):
                            user_input = "\n".join(part["text"] for part in user_input if part.get("type") == "text")
                        prefix = "## research-followup.log: "
                        log_path = next(line.removeprefix(prefix) for line in user_input.splitlines() if line.startswith(prefix))
                        call = ("read_file", {"path": log_path})
                    elif not command_receipts:
                        if revision_recovery:
                            # Same declared version, different chapter bytes. Check
                            # this turn's actual tool result, not the Skill index.
                            chapter_call = next(tool["id"] for item in messages for tool in item.get("tool_calls", [])
                                                if model_reference in tool["function"]["arguments"])
                            chapter = next(item for item in messages if item.get("tool_call_id") == chapter_call)
                            assert expected_method_marker in json.dumps(chapter)
                            assert ("RESEARCH_REVISION_TWO" if expected_method_marker.endswith("ONE")
                                    else "RESEARCH_REVISION_ONE") not in receipts
                        call = ("run_command", {"command": query if recheck else create})
                    elif mode == "business-error":
                        assert "PermissionDenied" in json.dumps(command_receipts[-1])
                        output = "RESEARCH_MEMBER_FAILED：账号无权创建，不能当作空资源或成功。"
                    elif mode == "unknown" and len(command_receipts) == 1 and not recheck:
                        assert "云端结果未确认" in receipts
                        call = ("run_command", {"command": listing})
                    elif len(command_receipts) < (3 if mode == "unknown" and not recheck else 1 if recheck else 2):
                        assert "301" in receipts
                        call = ("run_command", {"command": query})
                    elif not any(f["name"] == "read_file" and artifact.name in f["arguments"] for f in functions):
                        call = ("read_file", {"path": artifact.name})
                    else:
                        assert "RUNNING" in receipts and "research-case" in receipts
                    if mode != "business-error" or call:
                        output = "RESEARCH_MEMBER_VERIFIED：已实际查询开发机状态，未验证框架或训练成功。"
                    if executor == "expert" and call is None:
                        output = ("科研创建失败：账号无权操作，未创建资源。" if mode == "business-error"
                                  else "科研复核已完成，仅查询原开发机。" if recheck
                                  else "科研状态已核对，查询结果已保存。")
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
                errors.append(repr(error))
                self.send_error(500)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    # Change external endpoint and credential source only. Parsing, signatures,
    # business errors, dispatch, actual HTTP and process exit stay production.
    bootstrap.write_text(
        "import os, sys\n"
        "for key in tuple(os.environ):\n"
        "    if key.startswith('CTYUN_'): os.environ.pop(key)\n"
        f"sys.path.insert(0, {str(cli)!r})\n"
        "from core import config\nfrom core.api_client import BCClient\n"
        f"config._DEFAULT_CONFIG_FILE = {str(config)!r}\n"
        f"BCClient.BASE_URL = 'http://127.0.0.1:{server.server_port}'\n"
        "from main import main\nmain()\n"
    )
    command = "PYTHONDONTWRITEBYTECODE=1 " + shlex.join([sys.executable, str(bootstrap), "--profile", "fixture"])
    create = command + " ide create --name research-case --image-id 10 --queue-id 20 --region-name fixture-region --spec-id 30"
    listing = command + " ide list"
    query = command + " ide detail --ide-id 301 > research-status.json"
    for name, suffix in [("connection-a", "lead"), ("connection-b", "research")]:
        models.register_model(replace(models._models[name], base_url=f"http://127.0.0.1:{server.server_port}/{suffix}/v1"))
    from src.llm.http_complete import async_http_chat_complete

    models._async_chat = async_http_chat_complete
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated-test")

    async def source_when(run_id, check):
        async with asyncio.timeout(40):
            while True:
                assert not errors, errors
                source = await read_current_source(run_id)
                if check(source):
                    return source
                await asyncio.sleep(.03)

    async def respond(run_id, interaction):
        request_id = str(uuid4())
        response = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
            "request_id": request_id, "kind": "respond", "execution_id": interaction["executionId"],
            "interaction_id": interaction["interactionId"], "response": {"approved": True}})
        assert response.status_code == 200, response.text
        result = await client.get(f"/api/runs/{run_id}/runtime/commands/{request_id}?wait=true")
        assert result.json()["state"] == "applied", result.text

    try:
        expert = None
        if executor == "expert":
            from src.pragma_bundles import BundleImport, BundleImportReview, SavedBundleTarget, export_workmethod_bundle, import_workmethod_bundle
            from src.pragma_projects import save_expert_team, team_library
            from test_pragma_bundle_binding import environment_choices
            from test_pragma_bundle_import import choices
            from test_pragma_projects import new_team

            # Follow the existing portable definition path. Do not manufacture
            # a Project identity or use a Team with a different display label.
            saved = await save_expert_team(new_team(member_ids=[RESEARCH_EXPERT_ID]))
            exported = await export_workmethod_bundle(SavedBundleTarget(**saved["teams"][0]["source"]))
            request = {"content_base64": exported["bytes"], "base_revision": saved["revision"]}
            review = await import_workmethod_bundle(BundleImportReview(**request), router=models)
            environment = environment_choices(review)
            environment.extend({"kind": "expert-runtime", "expertRef": ref, "key": "connection-b",
                                "modelId": "kimi-k3", "thinkingLevel": "low"} for ref in review["unboundExperts"])
            imported = await import_workmethod_bundle(BundleImport(**request, publication_id=uuid4(),
                conflicts=choices(review, "copy"), environment=environment), router=models)
            assert not imported["unresolvedRequirements"] and not imported["unboundExperts"]
            catalog = await team_library(imported["snapshot"])
            original_ref = "expert:" + get_agent_by_id(RESEARCH_EXPERT_ID)["pragmaResourceId"]
            source_ref = imported["mappings"][original_ref]
            expected_source = {"projectId": imported["snapshot"]["projectId"],
                               "revision": imported["snapshot"]["revision"], "ref": source_ref}
            expert = next(item for item in catalog["experts"] if item["projectSource"] == expected_source)
            assert expert["name"] == original["name"] + " (copy)"
            assert expert["avatar"] == original["avatar"] == "yunbao-form:f_02"
            assert expert["scope"] == expert["description"] == original["description"]
            assert expert["examplePrompts"] == original["examplePrompts"]
            assert expert["skills"] == [RESEARCH_SKILL_KEY] and expert["configurationIssue"] is None
            assert get_agent_by_id(RESEARCH_EXPERT_ID)["markdownDoc"] == original["markdownDoc"]
        if mode == "browser":
            result = await run_original_browser(app, workspace, tmp_path, expert)
            run_id = result["accepted"]["run_id"]
            source = await read_current_source(run_id)
            assert source["missionId"] == result["source"]["missionId"]
            assert source["execution"]["status"] == "succeeded"
            assert source["acceptedUsers"][-1]["attachments"][0]["name"] == "research-followup.log"
            assert "RESEARCH_LOG_READ" in json.dumps(wires)
            assert [c["path"].rsplit("/", 1)[-1] for c in cloud_calls] == ["createIde", "getIdeDetail", "getIdeDetail"]
            assert json.loads(artifact.read_text())["ide"] == resource
            assert len(handles) == 3 and all(h.proc.returncode == 0 and not h._reader.is_alive() for h in handles)
            assert len(note_wires) == 2, "Only explicit organization and checking may call the note model"
            assert all(item["cloud_calls"] == 2 and item["host_starts"] == [run_id] for item in note_wires), \
                "Record generation must read original evidence without starting another Host or cloud action"
            assert ("# 云宝科研计算方法" in json.dumps(note_wires, ensure_ascii=False)) is (executor == "expert")
            assert "LOCAL_RESEARCH_SK" not in json.dumps(note_wires)
            if expert:
                assert len(source["invocations"]) == 1
                assert source["invocations"][0]["executorId"] == result["acceptedSource"]["ref"].removeprefix("expert:")
                assert result["acceptedSource"]["ref"] != expert["projectSource"]["ref"]
                for note in note_wires:
                    skill_receipt = next(row for row in note["sources"]
                        if row.get("data", {}).get("message", {}).get("role") == "toolResult"
                        and row["data"]["message"].get("toolName") == "read_skill"
                        and "# 云宝科研计算方法" in row["text"])
                    assert skill_receipt["key"]["invocation_id"] == result["source"]["execution"]["rootInvocationId"]
                    assert skill_receipt["key"]["execution_id"] == result["source"]["execution"]["executionId"]
            assert result["savedNotes"]["document"]["entries"][0]["evidence"][0]["kind"] == "agent_claim"
            assert source["execution"]["executionId"] != result["source"]["execution"]["executionId"]
            assert source["invocations"][0]["contextId"] == result["source"]["invocations"][0]["contextId"]
            assert not errors
            return
        body = {**template.model_dump(mode="json"), "command_execution": "confirm_each_call",
                "skill_invocations": [RESEARCH_SKILL_KEY],
                "members": [{"expert_id": RESEARCH_EXPERT_ID, "model_id": "connection-b"}],
                "prompt": "创建指定科研开发机，核对状态并保留查询文件。 /skill:" + RESEARCH_SKILL_KEY}
        if check_member_continuation:
            body["members"].append({"expert_id": "member", "model_id": "connection-b", "skill_keys": []})
        if expert:
            body.update(executor_kind="expert", coordinator={"expert_id": expert["id"], "model_id": "connection-b"},
                        members=[], source=expert["projectSource"])
        created = await client.post("/api/expert-teams/tasks", json=body)
        assert created.status_code == 200, created.text
        run_id = created.json()["run_id"]
        count = 1 if mode == "business-error" else 3 if mode == "unknown" else 2
        previous_interaction = None
        for index in range(count):
            source = await source_when(run_id, lambda s: s.get("pendingInteraction") is not None
                and s["pendingInteraction"]["interactionId"] != previous_interaction)
            interaction = source["pendingInteraction"]
            previous_interaction = interaction["interactionId"]
            assert interaction["interaction"]["data"]["toolName"] == "run_command"
            assert len(handles) == index
            if index == 0:
                assert not cloud_calls and not artifact.exists()
                if revision_recovery:
                    original_host = active_hosts[run_id]
                    original_pid = original_host.process.pid
                    member = next(item for item in ([original_host.binding["coordinator"]]
                        if original_host.binding.get("coordinator") else []) + original_host.binding["members"]
                        if any(skill["key"] == RESEARCH_SKILL_KEY for skill in item["skills"]))
                    original_skill = next(skill for skill in member["skills"] if skill["key"] == RESEARCH_SKILL_KEY)
                    assert original_skill["nativeRevision"]["revision"] == 1
                    pinned_cli = Path(original_skill["path"]).parent / "cli-kyzs"
                    # The real approved CLI imports the pinned scripts too.
                    bootstrap.write_text(bootstrap.read_text().replace(repr(str(cli)), repr(str(pinned_cli))))
                    await asyncio.wait_for(original_host.close(), 20)
                    assert original_host.process.returncode == 0 and run_id not in active_hosts
                    cold = await read_current_source(run_id)
                    assert cold["pendingInteraction"] == interaction
                    assert cold["execution"]["status"] == "waiting"
                    for relative in method_files:
                        path = cli.parent / relative
                        path.write_text(path.read_text().replace("RESEARCH_REVISION_ONE", "RESEARCH_REVISION_TWO"))
                    # Reading/using a live source on recovery would fail here.
                    (cli / "core/api_client.py").write_text("raise RuntimeError('LIVE_SCRIPT_CHANGED')\n")
            await respond(run_id, interaction)
            if revision_recovery and index == 0:
                restored = active_hosts[run_id]
                assert restored.process.pid != original_pid
                assert restored.binding["acceptedUser"] == original_host.binding["acceptedUser"]
        final = await source_when(run_id, lambda s: s["execution"]["status"] == "succeeded")
        if executor == "team":
            directory = next(tool["function"]["description"] for wire in wires
                             for tool in wire["tools"] if tool["function"]["name"] == "spawn_expert")
            assert original["name"] + ". " + original["description"] in directory
        method_receipt = next(item for item in final["skillReferences"]
                              if item["skillRead"].get("relativePath") == "references/workflows.md")
        calls_before_preview = len(cloud_calls)
        preview_query = {"execution_id": final["execution"]["executionId"],
                         "invocation_id": method_receipt["invocationId"], "sequence": method_receipt["sequence"]}
        preview = await client.get(f"/api/runs/{run_id}/runtime/skill-source", params=preview_query)
        assert preview.status_code == 200, preview.text
        assert preview.json()["name"] == "references/workflows.md"
        assert preview.json()["key"] == RESEARCH_SKILL_KEY
        assert preview.json()["nativeRevision"] == method_receipt["skillRead"]["nativeRevision"]
        if revision_recovery:
            assert "RESEARCH_REVISION_ONE" in preview.json()["content"]
            assert "RESEARCH_REVISION_TWO" not in preview.json()["content"]
        assert len(cloud_calls) == calls_before_preview
        if expert:
            assert len(final["invocations"]) == 1
            assert final["invocations"][0]["executorId"] == expert["projectSource"]["ref"].removeprefix("expert:")
        assert len(handles) == count and len(final["interactionReceipts"]) == count
        assert len([c for c in cloud_calls if c["path"].endswith("/createIde")]) == 1
        if mode == "business-error":
            assert not artifact.exists() and handles[0].proc.returncode == 1
            assert "PermissionDenied" in handles[0].output_so_far()
            assert remote["ide"] is None and len(cloud_calls) == 1
            assert "科研创建失败" in json.dumps(final, ensure_ascii=False)
        else:
            assert json.loads(artifact.read_text())["ide"] == resource
            assert handles[0].proc.returncode == (1 if mode == "unknown" else 0)
            assert handles[-1].proc.returncode == 0
            if mode == "unknown":
                assert [c["path"].rsplit("/", 1)[-1] for c in cloud_calls] == ["createIde", "listIdes", "getIdeDetail"]
            request_id = str(uuid4())
            attachments = []
            if revision_recovery:
                if check_member_continuation:
                    a = next(i for i in final["invocations"] if i["executorId"] == "member")
                    a_history = await read_current_source(run_id, a["invocationId"], execution_id=final["execution"]["executionId"])
                    assert "A-771" in json.dumps(a_history["histories"])
                await shutdown_task_hosts()
                assert run_id not in active_hosts
                (workspace / "research-followup.log").write_text("RESEARCH_LOG_READ: local exit_code=0; cloud training unverified.")
                attachments = [{"id": str(uuid4()), "kind": "file", "name": "research-followup.log", "path": "research-followup.log"}]
            again = await client.post(f"/api/runs/{run_id}/runtime/commands", json={"request_id": request_id,
                "kind": "send", "execution_id": final["execution"]["executionId"], "prompt": "RESEARCH_RECHECK：再次核对同一开发机，不重复创建。",
                "attachments": attachments})
            assert again.status_code == 200, again.text
            receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{request_id}?wait=true")
            assert receipt.json()["state"] == "applied", receipt.text
            pending = await source_when(run_id, lambda s: s.get("pendingInteraction") is not None)
            assert pending["pendingInteraction"]["interaction"]["data"]["input"] == {"command": query}
            await respond(run_id, pending["pendingInteraction"])
            reused = await source_when(run_id, lambda s: s["execution"]["status"] == "succeeded")
            assert reused["missionId"] == final["missionId"]
            assert len([c for c in cloud_calls if c["path"].endswith("/createIde")]) == 1
            if revision_recovery:
                if check_member_continuation:
                    assert reused["execution"]["executionId"] != final["execution"]["executionId"]
                    first_b = next(i for i in final["invocations"] if i["executorId"] == RESEARCH_EXPERT_ID)
                    children = [i for i in reused["invocations"] if i.get("parentInvocationId")]
                    assert [(i["executorId"], i["contextId"]) for i in children] == [(RESEARCH_EXPERT_ID, first_b["contextId"])]
                    assert children[0]["invocationId"] != first_b["invocationId"]
                    reopened = await read_current_source(run_id, a["invocationId"], execution_id=final["execution"]["executionId"])
                    assert reopened["histories"] == a_history["histories"]
                assert reused["acceptedUsers"][-1]["attachments"] == attachments
                assert reused["invocations"][0]["contextId"] == final["invocations"][0]["contextId"]
                assert "RESEARCH_LOG_READ" in json.dumps(wires)
                # New task resolves the new revision; stop at its actual native
                # approval without executing the deliberately broken new CLI.
                expected_method_marker = "RESEARCH_REVISION_TWO"
                new_request = {**body, "request_id": str(uuid4())}
                fresh = await client.post("/api/expert-teams/tasks", json=new_request)
                assert fresh.status_code == 200, fresh.text
                fresh_id = fresh.json()["run_id"]
                await source_when(fresh_id, lambda s: s.get("pendingInteraction") is not None)
                fresh_host = active_hosts[fresh_id]
                new_skills = [skill for item in ([fresh_host.binding["coordinator"]]
                    if fresh_host.binding.get("coordinator") else []) + fresh_host.binding["members"]
                    for skill in item["skills"] if skill["key"] == RESEARCH_SKILL_KEY]
                assert [skill["nativeRevision"]["revision"] for skill in new_skills] == [2]
                assert "RESEARCH_REVISION_TWO" in Path(new_skills[0]["path"]).read_text()
                await fresh_host.close()
        assert all(h.proc.poll() is not None and not h._reader.is_alive() for h in handles)
        assert not errors
    finally:
        await shutdown_task_hosts()
        await client.aclose()
        await asyncio.to_thread(server.shutdown)
        server.server_close()
        thread.join(timeout=5)
