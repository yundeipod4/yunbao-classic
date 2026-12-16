"""Isolated App -> original task-record service -> localhost model boundary.

Start with the existing E2E sandbox env; never load production credentials or
start background runners. The browser uses the unmodified App and note API.
Successful replies include the provider's semantic completion marker; closing
the socket alone must not make a partial reply eligible for persistence.
"""

import asyncio
import json
import os
import sys
from contextlib import ExitStack
from pathlib import Path
from typing import Any
from unittest.mock import patch

import uvicorn
from fastapi import Request

root = Path(os.environ["CLUTCH_E2E_ROOT"]).resolve()
storage = Path(os.environ["CLUTCH_STORAGE_DIR"]).resolve()
if not storage.is_relative_to(root) or str(root) == "/":
    raise RuntimeError("An isolated E2E storage directory is required")
for key in ("CLUTCH_E2E_SANDBOX", "CLUTCH_WORKSPACES_FILE", "CLUTCH_RUN_HISTORY_DIR",
            "CLUTCH_MODELS_CONFIG", "CLUTCH_TOOLS_CONFIG", "CLUTCH_AGENTS_DIR"):
    if not Path(os.environ[key]).resolve().is_relative_to(root):
        raise RuntimeError(f"{key} must belong to this E2E sandbox")
os.environ["YUNBAO_STORAGE_DIR"] = str(storage)
os.environ["CLUTCH_USE_KEYCHAIN"] = "0"
os.environ["YUNBAO_SIDECAR_TOKEN"] = ""
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services/orchestrator"))

with ExitStack() as imports:
    imports.enter_context(patch("src.credentials.claude_code.bootstrap_claude_credentials", return_value={}))
    imports.enter_context(patch("src.credentials.claude_code.bootstrap_cc_switch_credentials"))
    imports.enter_context(patch("src.credentials.credential_store.load_keys_into_router"))
    imports.enter_context(patch("src.adapters.ollama_adapter.get_ollama_models", return_value=[]))
    from src import main, models_config

from src.llm.http_complete import async_http_chat_complete, http_chat_complete
from src.llm.router import LLMProviderRouter, ModelSpec
from src.preferences_storage import save_onboarding_completed
from src.run_history import upsert_session
from src.run_state_store import load_run_state, save_run_state
from src.state import initial_state
from src import task_notes_store
from src.task_notes_service import shutdown_note_updates

app = main.app
router = LLMProviderRouter()
router.set_api_key("custom", "local-fixture-only")
router._chat = http_chat_complete
router._async_chat = async_http_chat_complete
models_config.get_router = lambda: router
save_onboarding_completed()
calls: list[dict[str, Any]] = []


def story_sample(run_id: str) -> dict[str, Any]:
    path = Path(__file__).resolve().parents[2] / "packages/shared-types/fixtures/task-notes.json"
    return json.loads(path.read_text().replace('"run-a"', json.dumps(run_id)))


@app.post("/__record_fixture/seed")
async def seed(request: Request) -> dict[str, bool]:
    body = await request.json()
    for run_id in body["run_ids"]:
        if load_run_state(run_id) is not None:
            raise RuntimeError("Use a fresh E2E sandbox; do not overwrite a prior test record")
        state = initial_state(run_id)
        state.update(
            workspace_path=str(Path(os.environ["CLUTCH_E2E_SANDBOX"]).resolve()),
            messages=[{"id": "m-feedback", "agent": "User", "text": "暂停仍需安装验证"}],
            agent_goal={"title": "补安装验证", "progress": 0, "done": False},
            agent_todos=[{"id": "todo-1", "content": "验证暂停", "status": "pending"}],
        )
        if run_id.startswith("record-story-"):
            state["messages"] = story_sample(run_id)["input"]["messages"][:4]
        if "retained_document" in body:
            # Replay an unchanged real result in this fixture's isolated store.
            # Source reads then traverse the original API, not a browser stub.
            payload = {"document": body["retained_document"], "observation_requests": {}}
            task_notes_store.validate_recovery_payload(run_id, payload)
            if task_notes_store.load(run_id) is not None:
                raise RuntimeError("Use a fresh sandbox for retained records")
            state["messages"] = body["retained_messages"]
            task_notes_store._write_payload(run_id, payload)
        save_run_state(state)
        from src.memory_db import mirror_run
        mirror_run({**state, "title": run_id})
        upsert_session({"run_id": run_id, "workspace_id": body["workspace_id"],
                        "title": run_id, "workflow_id": "", "status": "idle",
                        "started_at": "2026-09-14T00:00:00Z"})
    return {"ok": True}


@app.post("/__record_fixture/advance-story/{run_id}")
async def advance_story(run_id: str) -> dict[str, bool]:
    state = load_run_state(run_id)
    if not run_id.startswith("record-story-") or state is None or len(state["messages"]) != 4:
        raise RuntimeError("Only the seeded first stage of this anonymous story may advance")
    # Preserve message/block IDs and seq while a retained tool result gains
    # details; the next explicit organization must read the authoritative state.
    state["messages"][3]["toolSteps"][0]["detail"] += "；失败断言：stop 未收尾"
    state["messages"].append(story_sample(run_id)["input"]["messages"][4])
    save_run_state(state)
    return {"ok": True}


def story_candidate(run_id: str, material: dict[str, Any]) -> dict[str, Any]:
    entry = story_sample(run_id)["document"]["entries"][0]
    review = entry["reviews"][0]
    # The saved example contains manual questions; a model response must use
    # its actual source refs instead. No fixture bypasses production validation.
    review["sources"] = entry["feedback"][0]["sources"]
    for statement in [*review["remaining_questions"], *review["next_steps"]]:
        statement.update(basis="inference", sources=entry["requirements"][0]["sources"])
    existing = [item for item in material["existing_entries"] if item["origin"] == "machine"]
    if existing:
        return {"creates": [], "updates": [{
            "entry_id": existing[0]["id"], "attempts": entry["attempts"][1:],
            "evidence": entry["evidence"][2:], "reviews": [review],
        }]}
    for field in ("id", "origin", "created_revision", "updated_revision"):
        entry.pop(field)
    entry["attempts"] = entry["attempts"][:1]
    entry["evidence"] = entry["evidence"][:2]
    review.update(text="自动回归失败，暂停问题尚未核验", state="open", evidence_ids=["e-fail"])
    return {"updates": [], "creates": [entry]}


def evolution_story_candidate(run_id: str, material: dict[str, Any]) -> dict[str, Any]:
    """Deterministic interpretation for the same story, not model-quality proof."""
    candidate = story_candidate(run_id, material)
    sample = story_sample(run_id)["document"]["entries"][0]

    def statement(text: str, source: dict[str, Any]) -> dict[str, Any]:
        return {"text": text, "basis": "inference", "sources": source["sources"]}

    report = {
        "summary": statement("暂停回归失败后展开必要修复", sample["task_context"]),
        "instruction": sample["task_context"],
        "choice": statement("助手报告修复，但自动回归仍失败", sample["evidence"][1]),
        "result": statement("修复 A 的回归失败，安装验证仍缺", sample["evidence"][1]),
        "status": "blocked", "evidence_refs": [],
        "remaining_questions": [statement("安装验证仍缺，不能宣布交付", sample["task_context"])],
        "return_to_node_id": None,
    }
    previous = material["existing_evolution"]
    if previous and material["partial_update"]:
        source = next(source for source in material["sources"]["sources"]
                      if source["key"].get("tool_id") == "tool-b")
        result = {"text": "本段自动回归返回 5 passed", "basis": "source",
                  "sources": [source["reference_id"]]}
        return {"creates": [], "updates": [], "evolution": {
            "mainline": [*previous["mainline"], "local-regression"], "creates": [{
                "key": "local-regression", "kind": "stage", "title": "本段回归结果",
                "origin_node_id": None, "report": {
                    "summary": result, "instruction": None, "choice": None,
                    "result": result, "status": "unknown", "evidence_refs": [],
                    "remaining_questions": [], "return_to_node_id": None,
                },
            }],
        }}
    if previous:
        branch = next(node for node in previous["nodes"] if node["kind"] == "branch")
        issue = next(entry for entry in material["existing_entries"] if entry["origin"] == "machine")
        responses = []
        for entry in material["existing_entries"]:
            if entry.get("evolution_target", {}).get("node_id") != branch["id"]:
                continue
            source = next(source for source in material["sources"]["sources"]
                          if source["key"].get("kind") == "entry"
                          and source["key"].get("entry_id") == entry["id"])
            responses.append({"entry_id": entry["id"], "response": {
                "text": "更正已纳入：必要修复未改变目标，安装验证仍缺", "basis": "inference",
                "sources": [{"key": source["key"], "excerpt": entry["task_context"]["text"]}],
            }})
        report.update(
            summary=statement("自动回归已通过，回到主线补安装验证", sample["evidence"][2]),
            result=statement("修复 B 的定向回归通过，不代表安装验收", sample["evidence"][2]),
            status="awaiting", return_to_node_id=previous["mainline"][-1],
            evidence_refs=[{"entry_id": issue["id"], "evidence_id": evidence_id}
                           for evidence_id in ("e-fail", "e-pass")],
            observation_responses=responses,
        )
        candidate["evolution"] = {"overview": report["summary"], "updates": [
            {"node_id": branch["id"], "report": report},
        ]}
    else:
        candidate["evolution"] = {
            "overview": report["summary"], "mainline": ["goal", "verify"], "updates": [],
            "creates": [
                {"key": "goal", "kind": "goal", "title": "暂停后可靠停止",
                 "origin_node_id": None, "report": {**report, "status": "running"}},
                {"key": "verify", "kind": "stage", "title": "修复与核验",
                 "origin_node_id": None, "report": {**report, "status": "running"}},
                {"key": "repair", "kind": "branch", "title": "回归失败后的修复",
                 "origin_node_id": "verify", "report": report},
            ],
        }
    return candidate


@app.get("/__record_fixture/calls")
async def read_calls() -> list[dict[str, Any]]:
    return calls


@app.get("/__record_fixture/state/{run_id}")
async def original_state(run_id: str) -> dict[str, Any] | None:
    return load_run_state(run_id)


async def complete(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    # Same raw-socket observation as test_http_complete_async.local_response;
    # middleware request polling is not evidence that a peer socket is open.
    try:
        header = await reader.readuntil(b"\r\n\r\n")
        length = next(int(line.split(b":", 1)[1]) for line in header.split(b"\r\n")
                      if line.lower().startswith(b"content-length:"))
        body = json.loads(await reader.readexactly(length))
        await respond(body, reader, writer)
    finally:
        writer.close()
        await writer.wait_closed()


async def respond(
    body: dict[str, Any], reader: asyncio.StreamReader, writer: asyncio.StreamWriter,
) -> None:
    content = body["messages"][-1]["content"]
    if body["messages"][0]["content"].startswith("你是云宝工作台的临时讨论助手"):
        calls.append({"kind": "sidechat", "model": body["model"], "prompt": content,
                      "has_tools": "tools" in body})
        result = "侧聊核查：自动回归不能代替安装验证，保留修复 A 的失败证据。"
        response = json.dumps({"choices": [{"message": {"role": "assistant", "content": result}, "finish_reason": "stop"}]}).encode()
        writer.write(f"HTTP/1.1 200 OK\r\nContent-Length: {len(response)}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n".encode() + response)
        await writer.drain()
        return
    if content.startswith("下面是任务「"):
        # Exercise the original handoff prompt/Router/HTTP path, not a browser
        # mock. Never contact a real provider or run an execution tool.
        call = {"kind": "handoff", "model": body["model"], "prompt": content,
                "has_tools": "tools" in body, "disconnected": False}
        calls.append(call)
        if "handoff-cancel" in content:
            call["disconnected"] = await reader.read() == b""
            return
        result = "【任务目标与要求】补齐安装验证\n【任务计划】只验证暂停\n【进度】代码修复，安装未验证\n【注意事项】不重复开发"
        response = json.dumps({"choices": [{"message": {"role": "assistant", "content": result}, "finish_reason": "stop"}]}).encode()
        writer.write(f"HTTP/1.1 200 OK\r\nContent-Length: {len(response)}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n".encode() + response)
        await writer.drain()
        return
    if not content.lstrip().startswith("{"):
        if any("【云宝任务记录参考材料】" in item["content"] for item in body["messages"]):
            calls.append({"kind": "chat", "model": body["model"],
                          "messages": body["messages"], "has_tools": "tools" in body})
        response = json.dumps({"choices": [{"message": {"role": "assistant", "content": "本地测试，无执行。"}, "finish_reason": "stop"}]}).encode()
        writer.write(f"HTTP/1.1 200 OK\r\nContent-Length: {len(response)}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n".encode() + response)
        await writer.drain()
        return
    material = json.loads(body["messages"][-1]["content"])
    run_id = material["sources"]["run_id"]
    call = {"model": body["model"], "material": material,
            "has_tools": "tools" in body, "disconnected": False}
    calls.append(call)
    if run_id.endswith("-cancel"):
        call["disconnected"] = await reader.read() == b""
        return
    statement = {"text": "暂停仍需安装验证", "basis": "inference", "sources": [{
        "key": {"kind": "message", "run_id": run_id, "message_id": "m-feedback"},
        "excerpt": "暂停仍需安装验证",
    }]}
    candidate = {"updates": [], "creates": [{
        "title": f"{run_id} 待核验", "task_context": statement,
        "requirements": [{**statement, "state": "confirmed"}],
        "feedback": [], "attempts": [], "evidence": [], "reviews": [], "relations": [],
    }]}
    if run_id.startswith("record-story-"):
        # Both continuous journeys use the current first-organization shape,
        # including a readable overview; keep their shared story in one place.
        candidate = evolution_story_candidate(run_id, material)
    elif not material["existing_evolution"]:
        candidate["evolution"] = {
            "overview": statement, "mainline": ["goal"], "creates": [{
                "key": "goal", "kind": "goal", "title": "补安装验证",
                "origin_node_id": None, "report": {
                    "summary": statement, "instruction": statement,
                    "choice": None, "result": None, "status": "awaiting",
                    "evidence_refs": [], "remaining_questions": [statement],
                    "return_to_node_id": None,
                },
            }],
        }
    response = json.dumps({"choices": [{"message": {"role": "assistant", "content": json.dumps(candidate)}, "finish_reason": "stop"}]}).encode()
    writer.write(f"HTTP/1.1 200 OK\r\nContent-Length: {len(response)}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n".encode() + response)
    await writer.drain()


async def serve() -> None:
    model_server = await asyncio.start_server(complete, "127.0.0.1", 0)
    port = model_server.sockets[0].getsockname()[1]
    for model_id in ("record-global", "record-session", "record-bound"):
        router.register_model(ModelSpec(
            id=model_id, name=model_id, provider_id="custom", api_model=model_id,
            base_url=f"http://127.0.0.1:{port}/v1", context_window=32000,
            max_output_tokens=4096, capabilities=("text", "tools"),
        ))
    router.set_active_model("record-global")
    try:
        # No task scheduling, catalog refresh or CLI startup in this fixture.
        await uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=8124, lifespan="off")).serve()
    finally:
        await shutdown_note_updates()
        model_server.close()
        await model_server.wait_closed()


if __name__ == "__main__":
    asyncio.run(serve())
