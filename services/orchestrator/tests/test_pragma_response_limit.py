"""Explicit per-turn output constraints use the original Prompt and command owners."""
from __future__ import annotations

import asyncio
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import threading
from uuid import uuid4

import httpx
import pytest
from pydantic import ValidationError

from test_pragma_task_host import bindings


def test_bound_is_explicit_and_captured_at_acceptance(bindings):
    request, router, prepare, *_ = bindings
    assert "responseMaxChars" not in prepare(request, router)["acceptedUser"]
    bounded = type(request).model_validate({**request.model_dump(), "response_max_chars": 180})
    accepted = prepare(bounded, router)
    assert accepted["acceptedUser"]["responseMaxChars"] == 180
    assert accepted["acceptedUser"]["text"] == request.prompt
    for invalid in (0, -1, 1.5, "180", True, 100001):
        with pytest.raises(ValidationError):
            type(request).model_validate({**request.model_dump(), "response_max_chars": invalid})


async def test_cold_command_preparation_preserves_bound(monkeypatch):
    from src import pragma_source
    captured = []

    async def read(run_id, query, result_key):
        captured.append((run_id, query, result_key))
        return {"existing": {}}

    monkeypatch.setattr(pragma_source, "_read_original_record", read)
    await pragma_source.prepare_task_continuation("same-task", {
        "requestId": "same-request", "target": {"executionId": "previous"},
        "payload": {"input": {"prompt": "原文", "responseMaxChars": 180}},
    })
    assert captured == [("same-task", {"continuation": {
        "requestId": "same-request", "executionId": "previous", "prompt": "原文", "responseMaxChars": 180,
    }}, "continuation")]


@pytest.mark.parametrize("correct_on_retry", [False, True])
async def test_packaged_host_keeps_failed_answer_and_can_continue_same_task(bindings, tmp_path, monkeypatch, correct_on_retry):
    from fastapi import FastAPI
    from src.pragma_task_host import active_hosts, shutdown_task_hosts
    from src.routes.expert_teams import router as team_router
    from src.routes.runtime_sources import router as source_router

    bundle = os.environ.get("YUNBAO_TEST_PRAGMA_BUNDLE")
    if not bundle:
        pytest.skip("Select the packaged runtime for real Host integration")
    request, models, *_ = bindings
    monkeypatch.setenv("YUNBAO_PRAGMA_BUNDLE", bundle)
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(tmp_path / "pragma"))
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    wires = []
    answer = "超过限制的原文。" * 60 + "准确来源在末尾。"

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            wire = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            wires.append(wire)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            result = "证据。" if correct_on_retry and len(wires) == 2 else answer
            for delta, finish in (({"role": "assistant", "content": result}, None), ({}, "stop")):
                event = {"id": str(uuid4()), "object": "chat.completion.chunk", "model": wire["model"],
                         "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
                self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
            self.wfile.write(b"data: [DONE]\n\n")

    provider = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=provider.serve_forever, daemon=True)
    thread.start()
    for model in list(models._models.values()):
        models.register_model(replace(model, base_url=f"http://127.0.0.1:{provider.server_port}/v1"))
    app = FastAPI()
    app.include_router(team_router)
    app.include_router(source_router)
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://local") as client:
            response = await client.post("/api/expert-teams/tasks", json={**request.model_dump(mode="json"), "response_max_chars": 5})
            assert response.status_code == 200, response.text
            run_id = response.json()["run_id"]

            async def finished():
                async with asyncio.timeout(30):
                    while True:
                        response = await client.get(f"/api/runs/{run_id}/runtime/source")
                        assert response.status_code == 200, response.text
                        source = response.json()
                        if source["execution"]["status"] in {"succeeded", "failed"} and run_id not in active_hosts:
                            return source
                        await asyncio.sleep(.1)

            first = await finished()
            assert first["execution"]["status"] == ("succeeded" if correct_on_retry else "failed"), first["execution"]
            if correct_on_retry:
                assert first["execution"]["terminalText"] == "证据。"
            else:
                assert answer in first["invocations"][0]["error"], "Original error must retain the complete attempted output"
            assert len(wires) == 2, "At most one original Runtime correction"
            assert wires[0].get("tools") and not wires[1].get("tools"), "Correction cannot repeat tool actions"
            assert '"maxLength": 5' in json.dumps(wires[0]["messages"], ensure_ascii=False).replace('\\"', '"')
            correction = json.dumps(wires[1]["messages"][-1], ensure_ascii=False)
            assert f"Actual length: {len(answer)} characters" in correction
            assert f"Shorten by at least {len(answer) - 5} characters" in correction
            # A fresh Host recovers the same Mission and native Context.
            answer = "仅依材料。"
            command_id = str(uuid4())
            command = {"request_id": command_id, "kind": "send", "execution_id": first["execution"]["executionId"],
                       "prompt": "更正并保留依据范围", "response_max_chars": 6}
            response = await client.post(f"/api/runs/{run_id}/runtime/commands", json=command)
            assert response.status_code == 200, response.text
            second = await finished()
            assert second["execution"]["status"] == "succeeded", second["execution"]
            assert second["execution"]["terminalText"] == answer
            assert second["missionId"] == first["missionId"]
            assert second["invocations"][0]["contextId"] == first["invocations"][0]["contextId"]
            assert len(wires) == 3
            assert '"maxLength": 6' in json.dumps(wires[2]["messages"], ensure_ascii=False).replace('\\"', '"')
            response = await client.post(f"/api/runs/{run_id}/runtime/commands", json=command)
            assert response.status_code == 200, response.text
            response = await client.post(f"/api/runs/{run_id}/runtime/commands", json={**command, "response_max_chars": 7})
            assert response.status_code == 409 and response.json()["detail"]["code"] == "PRAGMA_CONTINUE_REQUEST_CONFLICT"
            assert len(wires) == 3, "Receipt reconciliation cannot execute another answer"
    finally:
        await shutdown_task_hosts()
        provider.shutdown()
        provider.server_close()
        thread.join(timeout=5)
