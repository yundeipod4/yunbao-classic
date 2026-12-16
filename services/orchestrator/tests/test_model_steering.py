"""Exercise the actual steer routes, ReAct/Runner receipts, and a held TCP model stream."""
from __future__ import annotations

import asyncio
import json

import httpx
import pytest


@pytest.mark.asyncio
@pytest.mark.parametrize("promotion", [False, True])
@pytest.mark.parametrize("dialect", ["openai", "anthropic"])
@pytest.mark.parametrize("tool_first", [False, True])
async def test_steer_interrupts_text_but_preserves_a_started_tool(
    monkeypatch, tmp_path, promotion, dialect, tool_first,
):
    from src import main, mcp_react
    from src.chat_queue import get_backend_chat_queue
    from src.chat_runner import ChatTurnRequest
    from src.llm.http_complete import async_http_chat_complete, http_chat_complete
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.run_state_runtime import get_or_create_run
    from src.state import initial_state

    run_id = "interrupt-fixture"
    requests = []
    completed_tool = []
    release = asyncio.Event()
    disconnected = asyncio.Event()
    settled = asyncio.Event()
    marker = "已收到部分正文"
    supplement = "补充格式约束"
    function_name = "clutch-tools__list_dir"
    anthropic = dialect == "anthropic"

    def sse(payload):
        return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode()

    def text_delta(value):
        if anthropic:
            return sse({"type": "content_block_delta", "index": 0,
                        "delta": {"type": "text_delta", "text": value}})
        return sse({"choices": [{"delta": {"content": value}}]})

    def tool_delta():
        if anthropic:
            return sse({"type": "content_block_start", "index": 1, "content_block": {
                "type": "tool_use", "id": "tool-1", "name": function_name, "input": {"path": "."},
            }})
        return sse({"choices": [{"delta": {"tool_calls": [{
            "index": 0, "type": "function", "id": "tool-1",
            "function": {"name": function_name, "arguments": '{"path":"."}'},
        }]}}]})

    def finish(tool=False):
        if anthropic:
            return sse({"type": "message_delta", "delta": {
                "stop_reason": "tool_use" if tool else "end_turn",
            }, "usage": {"output_tokens": 15}}) + sse({"type": "message_stop"})
        return sse({"choices": [{"delta": {}, "finish_reason": "tool_calls" if tool else "stop"}],
                    "usage": {"prompt_tokens": 77, "completion_tokens": 6}}) + b"data: [DONE]\n\n"

    async def serve(reader, writer):
        try:
            headers = await reader.readuntil(b"\r\n\r\n")
            length = next(int(line.split(b":", 1)[1]) for line in headers.split(b"\r\n")
                          if line.lower().startswith(b"content-length:"))
            requests.append(json.loads(await reader.readexactly(length)))
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n")
            if anthropic:
                writer.write(sse({"type": "message_start", "message": {"usage": {"input_tokens": 77}}}))
            if len(requests) == 1:
                if tool_first:
                    writer.write(tool_delta())
                writer.write(text_delta(marker))
                await writer.drain()
                released = asyncio.create_task(release.wait())
                peer = asyncio.create_task(reader.read(1))
                done, _ = await asyncio.wait({peer, released}, return_when=asyncio.FIRST_COMPLETED)
                for task in (peer, released):
                    if task not in done:
                        task.cancel()
                await asyncio.gather(peer, released, return_exceptions=True)
                if peer in done:
                    disconnected.set()
                    return
                writer.write(finish(tool_first))
            else:
                writer.write(text_delta("处理补充后的正文") + finish())
            await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()

    class Transport:
        async def state_patch(self, patch):
            stream = patch.get("assistant_stream") or {}
            if any(marker in str(block.get("text", "")) for block in stream.get("blocks", [])):
                settled.set()

        async def message(self, *_args, **_kwargs):
            pass

        async def log(self, *_args, **_kwargs):
            pass

        async def error(self, *_args, **_kwargs):
            pass

    server = await asyncio.start_server(serve, "127.0.0.1", 0)
    task = None
    try:
        port = server.sockets[0].getsockname()[1]
        router = LLMProviderRouter()
        router._chat = http_chat_complete
        router._async_chat = async_http_chat_complete
        spec = ModelSpec("fixture", "Fixture", "anthropic" if anthropic else "custom",
                         "fixture", f"http://127.0.0.1:{port}/v1", capabilities=("tools",))
        router.register_model(spec, api_key="synthetic")
        router.set_active_model(spec.id)
        monkeypatch.setattr("src.models_config.get_router", lambda: router)
        monkeypatch.setattr("src.session_paths.require_clutch_session", lambda _: None)
        monkeypatch.setattr("src.agent_mcp.resolve_agent_mcp_servers",
                            lambda *_args, **_kwargs: [{"id": "clutch-tools", "virtual": True}])
        monkeypatch.setattr("src.preferences_storage.load_permission_mode", lambda: "full")
        monkeypatch.setattr("src.user_memory.update_from_messages", lambda _messages: None)
        monkeypatch.setattr(mcp_react, "_execute_tool_call",
                            lambda **kwargs: completed_tool.append(kwargs["func_name"]) or "读取完成")
        main._commit_run_state(run_id, {**initial_state(run_id), "workspace_path": str(tmp_path)})
        runner = main._get_chat_runner()
        task = asyncio.create_task(runner.run_turn(
            ChatTurnRequest(run_id=run_id, text="第一条问题", client_message_id="initial", model_id=spec.id),
            Transport(),
        ))
        await asyncio.wait_for(settled.wait(), 4)
        assert get_or_create_run(run_id)["chat_steer_available"]
        if promotion:
            get_backend_chat_queue().enqueue(run_id, text=supplement, client_message_id="supplement")
        turn = get_or_create_run(run_id)["assistant_stream"]["turn_id"]
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://app") as client:
            response = await client.post(
                "/api/yunbao/chat/queue/steer" if promotion else "/api/yunbao/chat/steer",
                json={"run_id": run_id, "client_message_id": "supplement", "expected_turn_id": turn,
                      **({} if promotion else {"text": supplement})},
            )
            assert response.json()["status"] == "accepted"
            if tool_first:
                with pytest.raises(TimeoutError):
                    await asyncio.wait_for(disconnected.wait(), 0.15)
                assert not completed_tool and len(requests) == 1
                assert get_backend_chat_queue().snapshot(run_id)[0].steer
                release.set()
            else:
                await asyncio.wait_for(disconnected.wait(), 2)
            result = await asyncio.wait_for(task, 4)
            assert result["status"] == "idle"
            assert len(requests) == 2 and all(r["stream"] for r in requests)
            assert supplement in str(requests[1]["messages"])
            assert marker in str(requests[1]["messages"])
            assert bool(completed_tool) is tool_first
            assert not result.get("pending_chat_queue")
            messages = result["messages"]
            index = next(i for i, m in enumerate(messages) if m["id"] == "supplement")
            def has_marker(message):
                return marker in message["text"] or any(
                    marker in str(block.get("text", "")) for block in message.get("contentBlocks", [])
                )

            assert sum(m["id"] == "supplement" for m in messages) == 1
            assert sum(map(has_marker, messages)) == 1
            assert has_marker(messages[index - 1])
            assert "处理补充后的正文" in messages[-1]["text"]
    finally:
        release.set()
        if task and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        server.close()
        await server.wait_closed()
