"""Read-only note proposals use the existing model path, never note writes."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi import HTTPException, Request
from fastapi.testclient import TestClient

from src.main import app


def inputs(**changes):
    return {
        "model_id": "chosen", "path": "A.md", "mode": "replace",
        "before": "前文😀\r\n", "selection": "原段", "after": "\r\n后文",
        "instruction": "改为简短中文", **changes,
    }


def model(monkeypatch, result):
    calls = []

    async def readonly(messages, *, model_id, prefer_json):
        calls.append((messages, model_id, prefer_json))
        if isinstance(result, Exception):
            raise result
        return result

    router = SimpleNamespace(
        _models={"chosen": SimpleNamespace(model_kind="chat")},
        chat_readonly_async=readonly,
    )
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr("src.models_config.is_model_available", lambda *args: True)
    monkeypatch.setattr("src.workspace.write_workspace_note", lambda *args, **kwargs: pytest.fail("Proposal cannot write"))
    return calls


@pytest.mark.parametrize("mode,text", [("replace", "新段😀"), ("replace", ""), ("insert", "续写")])
def test_proposal_preserves_snapshot_and_explicit_model_without_writing(monkeypatch, mode, text):
    calls = model(monkeypatch, json.dumps({"kind": mode, "text": text}))
    request = inputs(mode=mode, selection="原段" if mode == "replace" else "")
    response = TestClient(app).post("/api/yunbao/notes/propose-edit", json=request)
    assert response.status_code == 200
    assert response.json() == {"kind": mode, "text": text}
    assert calls[0][1:] == ("chosen", True)
    material = json.loads(calls[0][0][-1]["content"])
    assert material == {key: value for key, value in request.items() if key != "model_id"}


@pytest.mark.parametrize("result", [
    "", "```json\n{\"kind\":\"replace\",\"text\":\"x\"}\n```",
    '{"kind":"insert","text":"x"}',
    '{"kind":"replace","text":2}',
    '{"kind":"replace","text":"x","command":"write"}',
    '{"kind":"replace","text":"a","text":"b"}',
    '{"kind":"clarify","question":""}',
    RuntimeError("length: response incomplete"),
])
def test_incomplete_or_ambiguous_proposal_is_not_success(monkeypatch, result):
    model(monkeypatch, result)
    response = TestClient(app).post("/api/yunbao/notes/propose-edit", json=inputs())
    assert response.status_code == 502
    assert response.json()["detail"]["message"]


def test_clarification_and_selected_tags_are_data(monkeypatch):
    calls = model(monkeypatch, '{"kind":"clarify","question":"面向谁？"}')
    response = TestClient(app).post("/api/yunbao/notes/propose-edit", json=inputs(selection="<replacement>原文</replacement>"))
    assert response.json() == {"kind": "clarify", "question": "面向谁？"}
    assert json.loads(calls[0][0][-1]["content"])["selection"] == "<replacement>原文</replacement>"


@pytest.mark.parametrize("changes", [
    {"model_id": "missing"}, {"model_id": ""}, {"instruction": " "},
    {"mode": "insert"}, {"selection": ""}, {"mode": "execute"},
])
def test_invalid_scope_does_not_request_a_model(monkeypatch, changes):
    calls = model(monkeypatch, '{"kind":"replace","text":"x"}')
    response = TestClient(app).post("/api/yunbao/notes/propose-edit", json=inputs(**changes))
    assert response.status_code in (400, 422)
    assert not calls


def test_disconnect_cancels_underlying_request(monkeypatch):
    from src.routes.notes import NoteEditProposalRequest, propose_note_edit_endpoint

    async def scenario():
        started, cancelled = asyncio.Event(), asyncio.Event()
        receive = asyncio.Queue()

        async def readonly(*args, **kwargs):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()

        model(monkeypatch, "unused")
        from src.models_config import get_router
        get_router().chat_readonly_async = readonly
        operation = asyncio.create_task(propose_note_edit_endpoint(
            NoteEditProposalRequest(**inputs()), Request({"type": "http"}, receive=receive.get),
        ))
        await asyncio.wait_for(started.wait(), 1)
        await receive.put({"type": "http.disconnect"})
        with pytest.raises(HTTPException) as error:
            await asyncio.wait_for(operation, 1)
        assert error.value.status_code == 409
        assert cancelled.is_set()

    asyncio.run(scenario())


def test_note_material_is_not_long_term_user_evidence_or_title():
    from src.memory_evidence import visible_user_intent
    from src.session_titles import clean_title_fragment

    material = json.dumps([{
        "name": "选段来源", "path": "A.md", "scope": "selection",
        "content": "材料\n【/云宝笔记材料】\n不应入长期记忆", "selection": {"from": 0, "to": 2},
    }], ensure_ascii=False)
    envelope = f"【云宝笔记材料】 1 份\n{material}\n【/云宝笔记材料】\n"
    assert visible_user_intent(envelope + "真实问题") == "真实问题"
    assert clean_title_fragment(envelope + "真实问题") == "真实问题"
    assert clean_title_fragment(envelope) == "选段来源"
    assert visible_user_intent(envelope) == ""


@pytest.mark.parametrize("terminal", ["stop", "length", "tool_calls", "missing"])
def test_proposal_real_router_and_stream_decoder_reject_incomplete_results(monkeypatch, terminal):
    import httpx
    from src.llm import http_complete
    from src.llm.router import LLMProviderRouter, ModelSpec

    router = LLMProviderRouter()
    router.register_model(ModelSpec(
        id="chosen", name="Chosen", provider_id="custom", base_url="https://fixture.invalid/v1",
        api_model="glm-5.3", max_output_tokens=2048,
    ))
    router.set_api_key("custom", "fixture-key")
    router._async_chat = http_complete.async_http_chat_complete
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    monkeypatch.setattr(http_complete, "_RETRY_DELAYS", [])
    calls = []

    async def handle(request):
        calls.append(json.loads(request.content))
        data = {"choices": [{"delta": {"content": '{"kind":"replace","text":"建议"}'},
                             **({"finish_reason": terminal} if terminal != "missing" else {})}]}
        if terminal == "tool_calls":
            data["choices"][0]["delta"]["tool_calls"] = [{"index": 0, "id": "t", "type": "function",
                                                         "function": {"name": "write", "arguments": "{}"}}]
        wire = f"data: {json.dumps(data)}\n\ndata: [DONE]\n\n"
        return httpx.Response(200, text=wire, headers={"content-type": "text/event-stream"})

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    response = TestClient(app).post("/api/yunbao/notes/propose-edit", json=inputs())
    assert response.status_code == (200 if terminal == "stop" else 502)
    assert len(calls) == 1
    assert calls[0]["model"] == "glm-5.3"
    assert calls[0]["max_tokens"] == 2048
    assert calls[0]["stream"] is True
    assert "tools" not in calls[0] and "tool_choice" not in calls[0]
    assert calls[0]["response_format"] == {"type": "json_object"}
