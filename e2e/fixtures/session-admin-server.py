"""Original history/archive HTTP routes with synthetic, isolated metadata."""
import os
import json
from pathlib import Path
import socket
import sys
import tempfile
from unittest.mock import patch
from contextlib import ExitStack

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services/orchestrator"))

with tempfile.TemporaryDirectory(prefix="yunbao-session-admin-") as temporary:
    os.environ.update({
        "CLUTCH_STORAGE_DIR": temporary, "YUNBAO_STORAGE_DIR": temporary,
        "CLUTCH_RUN_HISTORY_DIR": temporary, "CLUTCH_USE_KEYCHAIN": "0",
        "YUNBAO_USE_KEYCHAIN": "0", "YUNBAO_SIDECAR_TOKEN": "",
        "CLUTCH_WORKSPACES_FILE": str(Path(temporary) / "workspaces.json"),
        "CLUTCH_MODELS_CONFIG": str(Path(temporary) / "models.json"),
        "CLUTCH_TOOLS_CONFIG": str(Path(temporary) / "tools.json"),
        "CLUTCH_AGENTS_DIR": str(Path(temporary) / "agents"),
        "CLUTCH_SKILLS_DIR": str(Path(temporary) / "skills"),
    })
    with ExitStack() as stack:
        stack.enter_context(patch("src.credentials.claude_code.bootstrap_claude_credentials", return_value={}))
        stack.enter_context(patch("src.credentials.claude_code.bootstrap_cc_switch_credentials"))
        stack.enter_context(patch("src.credentials.credential_store.load_keys_into_router"))
        stack.enter_context(patch("src.adapters.ollama_adapter.get_ollama_models", return_value=[]))
        from src.main import app
    from src.run_history import _mutate_records
    import uvicorn

    rows = [{
        "run_id": f"session_{i:03}", "title": f"合成会话 {i:03}",
        "workspace_id": "fixture", "workspace_name": "合成项目",
        "workflow_id": "", "status": "running" if i == 504 else "idle",
        "started_at": "2026-10-01T00:00:00Z", "archived": False,
    } for i in range(505)]
    rows[500]["title"] = "长标题布局验收：" + "客户需求与工作安排 English_without_break_" * 12
    _mutate_records(lambda records: records.extend(rows))
    # Saved evidence exercised through the production, run-scoped result reader.
    from src.state import initial_state
    from src.run_state_store import save_run_state
    from src.mcp_react import _tool_step_payload

    steps = []
    for call_id, tool, payload in [
        ("hit", "web_search", {"results": [{"url": "https://example.com/source", "title": "合成搜索命中"}]}),
        ("read", "web_fetch", {"url": "https://example.com/read", "status": 200, "text": "正文", "truncated": False}),
        ("cut", "web_fetch", {"url": "https://example.com/cut", "status": 200, "text": "部分正文", "truncated": True}),
        ("redirect", "web_fetch", {"results": [{"url": "https://example.com/redirect-result", "title": "搜索重定向命中"}], "redirected_from_web_fetch": True}),
    ]:
        steps.append(_tool_step_payload(tool_call_id=call_id, name=tool,
            arguments={"url": f"https://example.com/{call_id}"} if tool == "web_fetch" else {"query": "synthetic"},
            status="completed", step_idx=1, detail=json.dumps(payload)))
        # ChatRunner stamps the original assistant turn on retained result metadata.
        steps[-1]["result"]["turnId"] = "source-turn"
    state = initial_state("run_source")
    state["messages"] = [{
        "id": "source-message", "agent": "Assistant", "turnId": "source-turn", "text": "合成结果",
        "toolSteps": steps,
        "contentBlocks": [{"id": f"block-{step['id']}", "seq": i, "kind": "tool",
            "lifecycle": "sealed", "toolStepId": step["id"]} for i, step in enumerate(steps)],
    }]
    save_run_state(state)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    print(f"SESSION_ADMIN_PORT={sock.getsockname()[1]}", flush=True)
    try:
        uvicorn.Server(uvicorn.Config(app, lifespan="off", log_level="error")).run(sockets=[sock])
    finally:
        sock.close()
