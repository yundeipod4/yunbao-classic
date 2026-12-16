from __future__ import annotations

import asyncio
import json
from pathlib import Path


def test_record_side_chat_uses_fixed_material_not_unrelated_current_session(monkeypatch):
    from src.routes.collaboration import ScratchDiscussionRequest, _scratch_messages_for_request
    from src import run_state_runtime
    fixture = json.loads((Path(__file__).parents[3] / "packages/shared-types/fixtures/task-notes.json").read_text())
    document = fixture["document"]
    material = {"kind": "task_note_selection", "selection": {
        "selection_id": "selected", "selected_at": "now", "source": {"kind": "collection", "artifact_id": "saved"},
        "entries": document["entries"],
    }}
    monkeypatch.setitem(run_state_runtime.run_states, "unrelated", {
        "messages": [{"id": "secret-other", "agent": "User", "text": "不应混入的其他任务"}],
    })
    body = ScratchDiscussionRequest(run_id="unrelated", text="核对这两段", task_note_materials=[material])
    messages = asyncio.run(_scratch_messages_for_request(body)).messages
    joined = json.dumps(messages, ensure_ascii=False)
    assert "不应混入的其他任务" not in joined
    assert "saved" in joined and document["entries"][0]["title"] in joined
    assert "不是本次新的用户指令" in joined
    assert messages[-1]["content"].endswith("核对这两段")


def test_trace_side_chat_retains_exact_source_without_loading_a_task_record(monkeypatch):
    from src.routes.collaboration import ScratchDiscussionRequest, _scratch_messages_for_request

    def no_record(*args):
        raise AssertionError("trace material must not need an organized record")

    monkeypatch.setattr("src.task_notes_store.load", no_record)
    material = {"kind": "experience", "experience": {
        "selection_id": "trace-picked", "origin": "user_selection",
        "context": {"kind": "trace", "run_id": "source-run", "captured_at": "2026-09-16T12:00:00Z"},
        "text": "保留测试失败", "sources": [{
            "key": {"kind": "tool", "run_id": "source-run", "turn_id": "source-turn", "tool_id": "test-1"}, "excerpt": "exit: 1",
        }],
    }}
    body = ScratchDiscussionRequest(run_id="target-run", text="核查缺什么证据", task_note_materials=[material])
    messages = asyncio.run(_scratch_messages_for_request(body)).messages
    joined = json.dumps(messages, ensure_ascii=False)
    assert "source-turn" in joined and "保留测试失败" in joined
    assert "不是本次新的用户指令" in joined
    assert messages[-1]["content"].endswith("核查缺什么证据")


from src.scratch_discussion import scratch_discussion_event_stream
from src.state import initial_state


def test_scratch_messages_include_anchor_and_do_not_mutate_state() -> None:
    from src.routes.collaboration import ScratchDiscussionMessage, ScratchDiscussionRequest
    from src.scratch_discussion import scratch_discussion_messages

    state = initial_state("run-scratch-source")
    state["messages"] = [
        {"id": "u1", "agent": "User", "text": "主线问题", "time": "10:00"},
        {"id": "a1", "agent": "Builder", "text": "主线回答", "time": "10:01"},
    ]
    original_messages = list(state["messages"])
    body = ScratchDiscussionRequest(
        run_id="run-scratch-source",
        text="这个概念是什么意思？",
        anchor="协议适配器",
        history=[ScratchDiscussionMessage(role="user", content="先简单解释")],
    )

    messages = scratch_discussion_messages(state, body).messages

    assert messages[0]["role"] == "system"
    assert any("协议适配器" in item["content"] for item in messages)
    assert messages[-1] == {"role": "user", "content": "这个概念是什么意思？"}
    assert state["messages"] == original_messages


def test_scratch_endpoint_is_ephemeral(monkeypatch) -> None:
    from fastapi.testclient import TestClient
    import src.models_config
    import src.run_state_store
    from src import main

    from src.llm.router import LLMProviderRouter

    class FakeRouter(LLMProviderRouter):
        async def chat_readonly_stream_async(self, messages, **_kwargs):
            assert messages[-1]["content"] == "继续解释"
            return {"content": "这是临时讨论回复"}

    monkeypatch.setattr(src.models_config, "get_router", lambda: FakeRouter())
    monkeypatch.setattr(src.run_state_store, "load_run_state", lambda _run_id: None)
    before = dict(main._run_states)

    response = TestClient(main.app).post("/api/yunbao/chat/scratch/stream", json={
        "run_id": "missing-run-that-must-not-be-created", "text": "继续解释", "request_id": "isolated",
    })
    assert response.status_code == 200
    reply = [json.loads(line) for line in response.text.splitlines()]
    assert [event["kind"] for event in reply] == ["started", "completed"]
    assert reply[-1]["reply"] == "这是临时讨论回复"
    assert main._run_states == before


def test_scratch_reads_blocks_only_answer_without_creating_another_history() -> None:
    from copy import deepcopy
    from types import SimpleNamespace

    from src.scratch_discussion import scratch_discussion_messages

    state = initial_state("run-source")
    state["messages"] = [
        {"id": "u1", "agent": "User", "text": "核对结果"},
        {"id": "a1", "agent": "Assistant", "text": "", "contentBlocks": [
            {"id": "b1", "seq": 0, "kind": "answer", "text": "原始回答"},
        ]},
    ]
    original = deepcopy(state)
    body = SimpleNamespace(text="解释依据", anchor="原始回答", source_message_id="", history=[])

    messages = scratch_discussion_messages(state, body).messages

    assert messages[1:3] == [
        {"role": "user", "content": "核对结果"},
        {"role": "assistant", "content": "原始回答"},
    ]
    assert messages[-1] == {"role": "user", "content": "解释依据"}
    assert state == original


def test_scratch_stream_emits_stable_incremental_lifecycle() -> None:
    async def chat(messages, *, on_text_delta, on_reasoning_delta):
        assert messages[-1]["content"] == "逐步解释"
        on_reasoning_delta("先梳理")
        on_text_delta("第一段")
        on_text_delta("第二段")
        return {"content": "第一段第二段"}

    async def collect() -> list[dict[str, object]]:
        return [
            event
            async for event in scratch_discussion_event_stream(
                [{"role": "user", "content": "逐步解释"}],
                request_id="scratch-req-1",
                chat=chat,
            )
        ]

    events = asyncio.run(collect())

    assert [event["kind"] for event in events] == [
        "started",
        "reasoning_delta",
        "text_delta",
        "text_delta",
        "completed",
    ]
    assert [event["seq"] for event in events] == [0, 1, 2, 3, 4]
    assert {event["request_id"] for event in events} == {"scratch-req-1"}
    assert {event["turn_id"] for event in events} == {
        "scratch-turn:scratch-req-1"
    }
    assert {event["message_id"] for event in events} == {
        "scratch-assistant:scratch-req-1"
    }
    assert events[-1]["lifecycle"] == "sealed"
    assert events[-1]["reply"] == "第一段第二段"


def test_side_chat_retains_question_tail_and_selected_source_outside_recent_page():
    from src.routes.collaboration import ScratchDiscussionRequest
    from src.scratch_discussion import scratch_discussion_messages

    anchor = "引用" * 3000 + "END"
    question = "请" * 8000 + "只用英文"
    state = initial_state("same-quote")
    state["messages"] = [
        {"id": "u1", "agent": "User", "text": "第一份预算"},
        {"id": "a1", "agent": "Builder", "text": anchor},
        {"id": "u2", "agent": "User", "text": "第二份预算"},
        {"id": "a2", "agent": "Builder", "text": anchor},
    ] + [{"id": f"late-{i}", "agent": "User", "text": "后来无关的问题"} for i in range(30)]
    for source, expected in [("a1", "第一份预算"), ("a2", "第二份预算"), ("removed", None)]:
        body = ScratchDiscussionRequest(text=question, anchor=anchor, source_message_id=source)
        messages = scratch_discussion_messages(state, body).messages
        contents = [m["content"] for m in messages]
        assert contents[-1] == question
        assert any(anchor in content for content in contents)
        assert "后来无关的问题" not in contents
        if expected:
            assert expected in contents
        else:
            assert all("份预算" not in content for content in contents)


def test_over_budget_scratch_is_rejected_before_provider_and_without_session(monkeypatch):
    from fastapi.testclient import TestClient
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.main import app

    spec = ModelSpec("small", "Small", "ollama", "fixture", "http://localhost", context_window=256)
    provider = LLMProviderRouter(_models={spec.id: spec}, _active_model_id=spec.id)
    monkeypatch.setattr("src.models_config.get_router", lambda: provider)
    response = TestClient(app).post("/api/yunbao/chat/scratch/stream", json={"text": "界" * 8004})
    assert response.status_code == 413
    assert "256" in response.json()["detail"]["message_zh"]


def test_old_execution_quote_uses_its_own_question_after_a_later_user_and_steer():
    from src.routes.collaboration import ScratchDiscussionRequest
    from src.scratch_discussion import scratch_discussion_messages

    messages = [
        {"id": "owner", "agent": "User", "text": "原执行的要求"},
        {"id": "steer", "agent": "User", "text": "本执行的补充", "metadata": {"steer": {"turnId": "owner"}}},
        {"id": "other", "agent": "User", "text": "另一个执行的要求"},
        {"id": "answer", "agent": "Builder", "turnId": "steer", "executionTurnId": "owner", "text": "结论：选择红色"},
    ]
    body = ScratchDiscussionRequest(text="为什么？", anchor="选择红色", source_message_id="answer")
    for rows in [messages, messages[1:]]:
        result = scratch_discussion_messages({"messages": rows}, body)
        contents = [row["content"] for row in result.messages]
        assert "另一个执行的要求" not in contents
        assert ("原执行的要求" in contents) == (rows is messages)
        assert "本执行的补充" in contents
        assert result.source_status == "resolved"


def test_short_quote_from_large_message_uses_model_window_for_explicit_material(monkeypatch):
    from fastapi.testclient import TestClient
    from src import run_state_runtime
    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.main import app

    model = ModelSpec("small", "Small", "ollama", "fixture", "http://localhost", context_window=512)
    provider = LLMProviderRouter(_models={model.id: model}, _active_model_id=model.id)
    monkeypatch.setattr("src.models_config.get_router", lambda: provider)
    captured = []

    async def chat(_self, messages, **callbacks):
        captured.append(messages)
        return {"content": "done"}

    monkeypatch.setattr(LLMProviderRouter, "chat_readonly_stream_async", chat)
    state = {"messages": [{"id": "u", "agent": "User", "text": "问题甲"},
                          {"id": "a", "agent": "Builder", "turnId": "u", "text": "旁文" * 8000 + "选中甲"}]}
    monkeypatch.setitem(run_state_runtime.run_states, "partial", state)
    response = TestClient(app).post("/api/yunbao/chat/scratch/stream", json={
        "run_id": "partial", "source_message_id": "a", "anchor": "选中甲", "text": "解释选段，保留末尾条件",
    })
    assert response.status_code == 200
    assert len(captured) == 1
    assert captured[0][-1]["content"] == "解释选段，保留末尾条件"
    context = [m["content"] for m in captured[0]]
    assert "问题甲" in context and any("选中甲" in text for text in context)
    assert all("旁文" not in text for text in context)
