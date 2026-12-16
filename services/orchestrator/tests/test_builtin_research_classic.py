"""Classic research card through real tools, records and a fresh Sidecar process.

Only model/cloud HTTP is controlled. No Pragma Host, fake tool result or real
cloud credential participates in this path.
"""
import json
import os
from pathlib import Path
import shlex
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4

import httpx
import pytest


@pytest.mark.skipif(os.environ.get("YUNBAO_TEST_BUILTIN_BROWSER") != "1", reason="Explicit browser opt-in required")
def test_classic_research_cli_records_and_cold_recovery(tmp_path):
    from src.skills_storage import BUILTIN_SKILLS_ROOT
    from test_task_notes_service import organization_candidate

    repo = Path(__file__).resolve().parents[3]
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    state_root = tmp_path / "state"
    state_root.mkdir()
    evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(tmp_path / "evidence"))) / "classic-continuity"
    evidence.mkdir(parents=True, exist_ok=True)
    cli = BUILTIN_SKILLS_ROOT / "ctyun-research/cli-kyzs"
    config = tmp_path / "isolated-cloud-config"
    config.write_text("[fixture]\naccess_key=LOCAL_RESEARCH_AK\nsecret_key=LOCAL_RESEARCH_SK\n")
    config.chmod(0o600)
    resource = {"id": 301, "name": "research-case", "state": "RUNNING", "regionName": "fixture-region"}
    cloud_calls, requests, errors, pids = [], [], [], []
    backend = None
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        backend_port = sock.getsockname()[1]
    backend_url = f"http://127.0.0.1:{backend_port}"

    def start_backend():
        nonlocal backend
        env = {**os.environ, "YUNBAO_STORAGE_DIR": str(state_root), "CLUTCH_STORAGE_DIR": str(state_root),
               "CLUTCH_RUN_HISTORY_DIR": str(state_root), "CLUTCH_AGENTS_DIR": str(state_root / "agents"),
               "CLUTCH_SKILLS_DIR": str(state_root / "skills"), "CLUTCH_USE_KEYCHAIN": "0",
               "YUNBAO_SIDECAR_TOKEN": "", "CLUTCH_E2E_FAKE_LLM": "1"}
        backend = subprocess.Popen([sys.executable, str(bootstrap)], cwd=repo / "services/orchestrator",
                                   env=env, stdout=log, stderr=subprocess.STDOUT)
        pids.append(backend.pid)
        with httpx.Client(trust_env=False) as client:
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                assert backend.poll() is None, evidence.joinpath("sidecar.log").read_text()
                try:
                    if client.get(backend_url + "/health").is_success:
                        return
                except httpx.ConnectError:
                    pass  # Process is starting; no production retry policy is changed.
                time.sleep(.05)
        raise AssertionError("Isolated Sidecar did not become ready")

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def json_response(self, body):
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(body).encode())

        def do_POST(self):
            wire = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))) or "{}")
            try:
                if self.path == "/restart":
                    backend.terminate()
                    backend.wait(timeout=15)
                    start_backend()
                    self.json_response({"pids": pids})
                    return
                if self.path == "/observations":
                    self.json_response({"cloudCalls": cloud_calls, "pids": pids})
                    return
                if self.path.startswith("/api/bc/v2/"):
                    assert self.headers.get("ctyun-eop-request-id")
                    cloud_calls.append({"path": self.path, "body": wire})
                    if self.path.endswith("/createIde"):
                        assert wire == {"name": "research-case", "imageId": 10, "queueId": 20,
                                        "regionName": "fixture-region", "specId": 30}
                        assert sum(c["path"].endswith("/createIde") for c in cloud_calls) == 1
                        result = {"ideId": 301}
                    else:
                        assert self.path.endswith("/getIdeDetail") and wire == {"ideId": 301}
                        result = {"ide": resource}
                    self.json_response({"statusCode": "200", "message": "success", "returnObj": result})
                    return
                requests.append(wire)
                messages = wire["messages"]
                text = json.dumps(messages, ensure_ascii=False)
                assert "LOCAL_RESEARCH_SK" not in text
                call = None
                if wire.get("tools"):
                    assert "# 云宝天翼云科研助手专家" in text
                    last_user = max(i for i, m in enumerate(messages) if m["role"] == "user")
                    prompt = messages[last_user]["content"]
                    current = messages[last_user + 1:]
                    called = [c["function"] for m in current for c in m.get("tool_calls", [])]
                    receipts = json.dumps([m for m in current if m["role"] == "tool"], ensure_ascii=False)
                    if "解释状态边界" in prompt:
                        output = "RUNNING 仅表示开发机状态，不代表框架或训练验证通过。"
                    elif not any(c["name"].endswith("read_skill") for c in called):
                        call = ("read_skill", {"key": "yunbao-builtin/ctyun-research"})
                    elif not any(json.loads(c["arguments"]).get("path") == "references/workflows.md" for c in called):
                        assert "云宝科研计算方法" in receipts
                        call = ("read_skill", {"key": "yunbao-builtin/ctyun-research", "path": "references/workflows.md"})
                    else:
                        commands = [c for c in called if c["name"].endswith("run_command")]
                        recheck = "RESEARCH_RECHECK" in prompt
                        assert "command failed" not in receipts, receipts[-1200:]
                        if not commands and not recheck:
                            call = ("run_command", {"command": create})
                        elif len(commands) < (1 if recheck else 2):
                            call = ("run_command", {"command": query})
                        elif not any(c["name"].endswith("read_file") for c in called):
                            assert "exit code: 0" in receipts.lower() or "exit_code=0" in receipts.lower() or "RUNNING" in receipts
                            call = ("read_file", {"path": "research-status.json"})
                        else:
                            assert "RUNNING" in receipts
                            output = "科研复核已完成，仅查询原开发机。" if recheck else "科研状态已核对，查询结果已保存。"
                    if call:
                        alias = next(t["function"]["name"] for t in wire["tools"] if t["function"]["name"].endswith(call[0]))
                        message = {"role": "assistant", "content": None, "tool_calls": [{"id": str(uuid4()), "type": "function",
                                   "function": {"name": alias, "arguments": json.dumps(call[1])}}]}
                    else:
                        message = {"role": "assistant", "content": output}
                elif '"sources"' in messages[-1]["content"] and messages[-1]["content"].startswith("{"):
                    payload = json.loads(messages[-1]["content"])
                    sources = payload["sources"]["sources"]
                    user = next(s for s in sources if s["key"]["kind"] == "message" and "创建指定科研开发机" in s["text"])
                    answer = next(s for s in sources if s["key"]["kind"] == "message" and "科研状态已核对，查询结果已保存。" in s["text"])
                    statement = {"text": "创建并核验科研开发机", "basis": "source", "sources": [user["reference_id"]]}
                    entry = {"title": "核验科研开发机", "task_context": statement,
                             "requirements": [{**statement, "state": "confirmed"}], "feedback": [],
                             "attempts": [], "reviews": [], "relations": [],
                             "evidence": [{"id": "research-report", "scope": "专家公开回复", "basis": "source",
                                           "text": "已报告开发机 RUNNING；不等于训练通过", "kind": "agent_claim", "outcome": "reported",
                                           "sources": [answer["reference_id"]]}]}
                    candidate = ({"check": {"findings": [], "unknowns": [{"text": "开发机状态不等于框架或训练已通过验证。",
                                  "basis": "inference", "sources": [answer["reference_id"]]}]}}
                                 if messages[0]["content"].startswith("本次用途是检查") else organization_candidate(entry))
                    message = {"role": "assistant", "content": json.dumps(candidate, ensure_ascii=False)}
                else:
                    message = {"role": "assistant", "content": "开发机 301 已创建并查询为 RUNNING，查询产物 research-status.json；仅可复核，不重复创建。"}
                if wire.get("stream"):
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.end_headers()
                    # A successful tool response must carry the same finish
                    # reason in SSE and JSON; production rejects mismatches.
                    event = {"choices": [{"index": 0, "delta": message,
                                          "finish_reason": "tool_calls" if call else "stop"}]}
                    self.wfile.write(("data: " + json.dumps(event) + "\n\ndata: [DONE]\n\n").encode())
                else:
                    self.json_response({"id": str(uuid4()), "object": "chat.completion", "model": "fixture",
                                        "choices": [{"index": 0, "message": message, "finish_reason": "tool_calls" if call else "stop"}]})
            except (AssertionError, KeyError, ValueError, StopIteration) as error:
                errors.append(repr(error))
                self.send_error(500)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    control = f"http://127.0.0.1:{server.server_port}"
    cli_bootstrap = tmp_path / "isolated-research-cli.py"
    cli_bootstrap.write_text(
        "import os, sys\nfor key in tuple(os.environ):\n    if key.startswith('CTYUN_'): os.environ.pop(key)\n"
        f"sys.path.insert(0, {str(cli)!r})\nfrom core import config\nfrom core.api_client import BCClient\n"
        f"config._DEFAULT_CONFIG_FILE = {str(config)!r}\nBCClient.BASE_URL = {control!r}\nfrom main import main\nmain()\n")
    command = "PYTHONDONTWRITEBYTECODE=1 " + shlex.join([sys.executable, str(cli_bootstrap), "--profile", "fixture"])
    create = command + " ide create --name research-case --image-id 10 --queue-id 20 --region-name fixture-region --spec-id 30"
    query = command + " ide detail --ide-id 301 > research-status.json"
    bootstrap = tmp_path / "isolated-sidecar.py"
    bootstrap.write_text(
        f"import sys\nsys.path.insert(0, {str(repo / 'services/orchestrator')!r})\n"
        "from src.llm.router import LLMProviderRouter, ModelSpec\nfrom src import models_config, agent_mcp, engine_router\n"
        "from src.builtin_tools import resolve_clutch_tools_server\n"
        "router = LLMProviderRouter(_models={})\n"
        "from src.llm.http_complete import http_chat_complete, async_http_chat_complete\n"
        "router._chat = http_chat_complete\nrouter._async_chat = async_http_chat_complete\n"
        f"router.register_model(ModelSpec('fixture', 'Fixture', 'custom', 'fixture', {control + '/v1'!r}, capabilities=('text', 'tools')))\n"
        "router.set_active_model('fixture')\nrouter.set_api_key('custom', 'LOCAL_TEST_CREDENTIAL')\n"
        "models_config.get_router = lambda: router\n"
        "engine_router.tool_available_for_routing = lambda _: False\n"
        "agent_mcp.resolve_agent_mcp_servers = lambda agent, workspace=None: [resolve_clutch_tools_server(workspace)]\n"
        "from src.preferences_storage import save_language, save_onboarding_completed\n"
        "save_language('zh')\nsave_onboarding_completed()\n"
        f"from src.workspace import add_workspace\nadd_workspace({str(workspace)!r})\n"
        "from src.main import app\nimport uvicorn\n"
        f"uvicorn.run(app, host='127.0.0.1', port={backend_port}, lifespan='off', log_level='warning')\n")
    with evidence.joinpath("sidecar.log").open("w") as log:
        try:
            start_backend()
            with evidence.joinpath("browser.log").open("w") as browser_log:
                result = subprocess.run(["node", str(repo / "e2e/helpers/builtin-expert-browser.mjs"),
                    backend_url, str(evidence), str(workspace), control], cwd=repo,
                    stdout=browser_log, stderr=subprocess.STDOUT, timeout=180)
            assert not errors, errors
            assert result.returncode == 0, evidence.joinpath("browser.log").read_text()
            assert len(pids) == 2 and pids[0] != pids[1]
            assert [c["path"].rsplit("/", 1)[-1] for c in cloud_calls] == ["createIde", "getIdeDetail", "getIdeDetail"]
            assert json.loads(workspace.joinpath("research-status.json").read_text())["ide"] == resource
        finally:
            if backend is not None and backend.poll() is None:
                backend.terminate()
                backend.wait(timeout=15)
            server.shutdown()
            thread.join(timeout=5)
            server.server_close()
            evidence.joinpath("provider-evidence.json").write_text(json.dumps(
                {"requests": requests, "cloudCalls": cloud_calls, "errors": errors, "pids": pids}, ensure_ascii=False, indent=2))
