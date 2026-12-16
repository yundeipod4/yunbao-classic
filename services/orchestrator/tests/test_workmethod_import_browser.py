"""Real App -> import -> exact method -> native team -> approved file -> reuse."""
import asyncio
import base64
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import threading
from uuid import uuid4

import pytest

from test_pragma_projects import native_project, new_team
from test_pragma_task_host import bindings


async def test_research_bundle_main_window_import_and_execute(native_project, tmp_path, monkeypatch):
    if os.environ.get("YUNBAO_TEST_PRAGMA_BROWSER") != "1":
        pytest.skip("Explicit browser integration opt-in required")
    from pragma_browser_backend import pragma_browser_backend
    from src.agent_storage import get_agent_by_id, save_agent
    from src.builtin_experts import RESEARCH_EXPERT_ID, RESEARCH_SKILL_KEY
    from src.capability_pack import list_installed_packs
    from src.pragma_bundles import BundleExport, export_workmethod_bundle
    from src.pragma_projects import read_workmethod_project, save_expert_team, project_expert_binding
    from src.pragma_source import read_current_source
    from src.pragma_task_host import shutdown_task_hosts
    from src.preferences_storage import save_language, save_onboarding_completed
    from src.skills_storage import load_registry

    fixture, _home = native_project
    _, models, _, workspace, roles = fixture
    workspace.joinpath("research-input.txt").write_text("课题 A：样本数据必须持久化；训练结果尚未验证。\n")
    artifact = workspace / ".clutch/artifacts/research-review.md"
    wires, provider_errors = [], []

    class Provider(BaseHTTPRequestHandler):
        """Script only the external model; all readers, approvals and writes are real."""
        def log_message(self, *_args):
            pass

        def do_POST(self):
            try:
                wire = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                wires.append(wire)
                messages = wire["messages"]
                recheck = any(item["role"] == "user" and "IMPORT_RECHECK" in json.dumps(item)
                              for item in messages)
                if recheck:
                    start = max(index for index, item in enumerate(messages)
                                if item["role"] == "user" and "IMPORT_RECHECK" in json.dumps(item))
                    messages = messages[start:]
                receipts = json.dumps([item for item in messages if item["role"] == "tool"], ensure_ascii=False)
                tools = {tool["function"]["name"]: tool["function"] for tool in wire["tools"]}
                call = None
                if "spawn_expert" in tools:
                    member = re.search(r"- ([^:\s]+): 云宝天翼云科研助手专家", tools["spawn_expert"]["description"])
                    assert member is not None, tools["spawn_expert"]["description"]
                    assert member.group(1) != RESEARCH_EXPERT_ID
                    invocation = re.search(r'\\"invocationId\\"\s*:\s*\\"([^\\"]+)\\"', receipts)
                    if invocation is None:
                        call = ("spawn_expert", {"expertId": member.group(1),
                            "task": "IMPORT_RECHECK：复核原报告并补充复核结论。" if recheck
                            else "读取准确科研方法及原资料，形成报告；写入前等待批准。"})
                    elif "IMPORTED_RESEARCH_VERIFIED" not in receipts:
                        call = ("wait_experts", {"invocationIds": [invocation.group(1)], "timeoutMs": 30000})
                    output = "导入科研团队已完成复核。" if recheck else "导入科研团队已交付核查报告。"
                else:
                    assert {"read_skill", "read_file", "apply_patch"}.issubset(tools), sorted(tools)
                    assert "云宝天翼云科研助手专家" in json.dumps(wire, ensure_ascii=False)
                    injected = "\n".join(item["content"] for item in wire["messages"]
                                         if isinstance(item.get("content"), str))
                    assert original_role["markdownDoc"].strip() in injected
                    # The model only knows its messages. Reading the local registry here
                    # used to hide contradictory bindings after an export and import.
                    keys = re.findall(r"read_skill\(key='([^']+)'\)", injected)
                    assert len(set(keys)) == 1
                    key = keys[0]
                    functions = [tool["function"] for item in messages for tool in item.get("tool_calls", [])]
                    patches = {tool["id"] for item in messages for tool in item.get("tool_calls", [])
                               if tool["function"]["name"] == "apply_patch"}
                    written = any(item["role"] == "tool" and item.get("tool_call_id") in patches
                                  and "Execution checkpointed" not in json.dumps(item) for item in messages)
                    if "# 云宝科研计算方法" not in receipts:
                        call = ("read_skill", {"key": key})
                    elif not any(f["name"] == "read_skill" and "workflows.md" in f["arguments"] for f in functions):
                        catalog = re.search(r"Catalog key: `([^`]+)`", receipts)
                        assert catalog and catalog.group(1) == key
                        call = ("read_skill", {"key": catalog.group(1), "path": "references/workflows.md"})
                    elif "课题 A：样本数据必须持久化" not in receipts:
                        call = ("read_file", {"path": "research-input.txt"})
                    elif recheck and not any(f["name"] == "read_file" and "research-review.md" in f["arguments"] for f in functions):
                        call = ("read_file", {"path": ".clutch/artifacts/research-review.md"})
                    elif not written:
                        if recheck:
                            assert "训练结果尚未验证" in receipts
                            patch = ("*** Begin Patch\n*** Update File: .clutch/artifacts/research-review.md\n@@\n"
                                     "-训练结果尚未验证。\n+复核：训练结果仍未验证，不把方案当作训练成功。\n*** End Patch")
                        else:
                            patch = ("*** Begin Patch\n*** Add File: .clutch/artifacts/research-review.md\n"
                                     "+# 科研材料核查\n+课题 A：样本数据必须持久化。\n+训练结果尚未验证。\n*** End Patch")
                        call = ("apply_patch", {"patch": patch})
                    elif not any(f["name"] == "read_file" and "research-review.md" in f["arguments"] for f in functions) or (
                        recheck and "复核：训练结果仍未验证" not in receipts
                    ):
                        call = ("read_file", {"path": ".clutch/artifacts/research-review.md"})
                    else:
                        assert "科研材料核查" in receipts
                        assert artifact.exists()
                    output = "IMPORTED_RESEARCH_VERIFIED：报告按实际材料核查；未执行云资源或训练。"
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()

                def frame(delta, finish=None):
                    data = {"id": str(uuid4()), "object": "chat.completion.chunk", "model": wire["model"],
                            "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
                    self.wfile.write(("data: " + json.dumps(data) + "\n\n").encode())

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
                provider_errors.append(repr(error))
                self.send_error(500)

    provider = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=provider.serve_forever, daemon=True)
    for name in ("connection-a", "connection-b"):
        models.register_model(replace(models._models[name], base_url=f"http://127.0.0.1:{provider.server_port}/v1"))
    # Keep the same endpoint/model aliases: preparation must still resolve the
    # imported exact connection even when chat displays only one option.
    for role in roles:
        current = get_agent_by_id(role["id"])
        save_agent({**current, "tags": [], "deliverables": [], "description": "隔离测试角色"}, current)
    lead = get_agent_by_id("lead")
    save_agent({**lead, "name": "科研协调专家", "skills": [], "skillUsage": {}, "tags": [], "deliverables": []}, lead)
    team = await save_expert_team(new_team(name="科研复用团队", description="核对科研环境并交付依据",
                                         member_ids=[RESEARCH_EXPERT_ID]))
    original_role = get_agent_by_id(RESEARCH_EXPERT_ID)
    exported = await export_workmethod_bundle(BundleExport(**team["teams"][0]["source"], skill_keys=[RESEARCH_SKILL_KEY]))
    bundle_file = tmp_path / "research.pragma"
    bundle_file.write_bytes(base64.b64decode(exported["bytes"]))
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    save_language("zh")
    save_onboarding_completed()
    repo = Path(__file__).resolve().parents[3]
    evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(tmp_path / "browser"))) / "workmethod-import"
    evidence.mkdir(parents=True, exist_ok=True)
    browser = None
    try:
        thread.start()
        async with pragma_browser_backend(tmp_path, models, evidence) as address:
            with evidence.joinpath("browser.log").open("w") as output:
                browser = await asyncio.create_subprocess_exec("node", str(repo / "e2e/helpers/workmethod-import-browser.mjs"),
                    address, str(bundle_file), str(evidence), str(workspace), cwd=repo,
                    stdout=output, stderr=asyncio.subprocess.STDOUT)
                await asyncio.wait_for(browser.wait(), 180)
        assert browser.returncode == 0, {"browser": evidence.joinpath("browser.log").read_text(),
                                         "provider": provider_errors}
        result = json.loads(evidence.joinpath("result.json").read_text())
        snapshot = await read_workmethod_project()
        assert snapshot["revision"] == 2
        assert len(list_installed_packs()) == 1
        assert len(result["requests"]) == 2 and result["requests"][0] == result["requests"][1]
        imported = result["receipt"]
        research_ref = next(item for item in imported["snapshot"]["resources"]
                            if item["kind"] == "Expert" and "expert:" + item["metadata"]["id"] in imported["mappings"].values()
                            and "科研助手" in item["metadata"]["name"])
        role = project_expert_binding(snapshot, "pragma:workmethods:expert:" + research_ref["metadata"]["id"])["role"]
        key = role["skills"][0]
        assert key != RESEARCH_SKILL_KEY
        entry = next(item for item in load_registry()["skills"] if item["key"] == key)
        assert entry["source"] == list_installed_packs()[0]["skills_mount"]
        method = Path(entry["source"], entry["relativePath"], "SKILL.md").read_text()
        assert "disable-model-invocation: true" in method and "云宝科研计算方法" in method
        assert get_agent_by_id(RESEARCH_EXPERT_ID)["skills"] == [RESEARCH_SKILL_KEY]
        assert result["writesBeforeSend"] == []  # Import and preparation never send.
        assert result["taskWrites"].count(result["taskWrites"][0]) == 1
        source = await read_current_source(result["accepted"]["run_id"])
        assert source["execution"]["status"] == "succeeded"
        assert source["missionId"] == result["source"]["missionId"] == result["reused"]["missionId"]
        assert "复核：训练结果仍未验证" in artifact.read_text()
        # Each projection is scoped to its exact Execution, not all Mission receipts.
        assert len(result["source"]["interactionReceipts"]) == len(source["interactionReceipts"]) == 1
        assert all(item["response"]["approved"] for item in source["interactionReceipts"])
        assert wires and not provider_errors, provider_errors
        member_wires = [wire for wire in wires if not any(tool["function"]["name"] == "spawn_expert" for tool in wire["tools"])]
        calls = [call["function"] for wire in member_wires for item in wire["messages"] for call in item.get("tool_calls", [])]
        assert any(call["name"] == "read_skill" and json.loads(call["arguments"]) == {"key": key} for call in calls)
        assert any(call["name"] == "read_skill" and json.loads(call["arguments"]) == {"key": key, "path": "references/workflows.md"} for call in calls)
        assert not any(call["name"] == "read_skill" and json.loads(call["arguments"])["key"] == RESEARCH_SKILL_KEY for call in calls)
        wrong_scope = {item["role"] for wire in member_wires for item in wire["messages"]
                       if item["role"] in {"system", "tool"} and RESEARCH_SKILL_KEY in str(item.get("content"))}
        assert not wrong_scope, f"Original key leaked into imported method: {sorted(wrong_scope)}"
    finally:
        if browser and browser.returncode is None:
            browser.terminate()
            await browser.wait()
        await shutdown_task_hosts()
        evidence.joinpath("model-requests.json").write_text(json.dumps(wires, ensure_ascii=False, indent=2))
        evidence.joinpath("provider-errors.json").write_text(json.dumps(provider_errors, ensure_ascii=False, indent=2))
        await asyncio.to_thread(provider.shutdown)
        provider.server_close()
        thread.join(timeout=5)
