"""Transport EOF is not completion, and malformed intent is never dropped."""
import io
import json

import pytest

from src.llm import http_complete as http


def payload(provider, reason, calls=None):
    if provider == "anthropic":
        blocks = [{"type": "text", "text": "Partial narration"}]
        if calls:
            blocks.extend(calls)
        return {"stop_reason": reason, "content": blocks}
    return {"choices": [{"finish_reason": reason, "message": {
        "content": "Partial narration", **({"tool_calls": calls} if calls else {}),
    }}]}


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("reason", [None, "unknown"])
@pytest.mark.parametrize("stream", [False, True])
def test_unconfirmed_finish_preserves_body_without_success(monkeypatch, provider, reason, stream):
    data = payload(provider, reason)
    if stream and provider == "custom":
        wire = 'data: ' + json.dumps({"choices": [{"delta": {"content": "Partial narration"},
                                                  "finish_reason": reason}]}) + '\n\ndata: [DONE]\n'
    elif stream:
        wire = '\n\n'.join('data: ' + json.dumps(item) for item in [
            {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Partial narration"}},
            {"type": "message_delta", "delta": {"stop_reason": reason}},
            {"type": "message_stop"},
        ])
    else:
        wire = json.dumps(data)
    calls = []
    def receive(*args, **kwargs):
        calls.append(args)
        return io.BytesIO(wire.encode())
    monkeypatch.setattr("urllib.request.urlopen", receive)
    monkeypatch.setattr("src.llm.model_request_policy.resolve_anthropic_transport",
                        lambda **kw: (kw["base_url"], kw["api_model"], kw["api_key"]))
    deltas = []
    with pytest.raises(http.LLMResponseError) as failure:
        http.http_chat_complete(provider_id=provider, base_url=("https://api.anthropic.com/v1" if provider == "anthropic" else "https://fixture.invalid/v1"),
                                api_model="fixture", api_key="", messages=[], on_text_delta=deltas.append)
    assert len(calls) == 1
    assert failure.value.partial_text == "Partial narration" or ''.join(deltas) == "Partial narration"
    assert "Partial narration" not in str(failure.value)


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("with_valid", [False, True])
def test_malformed_tool_batch_is_never_dropped_or_partially_accepted(provider, with_valid):
    if provider == "custom":
        valid = {"id": "valid", "type": "function", "function": {"name": "read", "arguments": "{}"}}
        bad = {"id": "bad", "function": {"arguments": "{}"}}
        decode, reason = http._openai_result, "tool_calls"
    else:
        valid = {"id": "valid", "type": "tool_use", "name": "read", "input": {}}
        bad = {"id": "bad", "type": "tool_use", "name": "", "input": {}}
        decode, reason = http._anthropic_result, "tool_use"
    calls = [valid, bad] if with_valid else [bad]
    with pytest.raises(http.LLMResponseError) as failure:
        decode(payload(provider, reason, calls), [{}])
    assert failure.value.partial_text == "Partial narration"
    assert failure.value.finish_reason == reason
    assert failure.value.tool_call_ids == tuple(call["id"] for call in calls)


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
def test_tool_finish_without_tools_is_not_narration_success(provider):
    decode = http._openai_result if provider == "custom" else http._anthropic_result
    with pytest.raises(http.LLMResponseError):
        decode(payload(provider, "tool_calls" if provider == "custom" else "tool_use"), [{}])


@pytest.mark.parametrize("provider", ["custom", "anthropic"])
@pytest.mark.parametrize("field", ["id", "name", "type_or_input", "arguments"])
@pytest.mark.parametrize("invalid", [7, 0, [], {}])
def test_stream_cannot_repair_invalid_tool_wire_into_executable_batch(monkeypatch, provider, field, invalid):
    if provider == "custom":
        tool = {"index": 1, "id": "bad", "type": "function", "function": {"name": "write", "arguments": "{}"}}
        if field == "id":
            tool["id"] = invalid
        elif field == "name":
            tool["function"]["name"] = invalid
        elif field == "arguments":
            tool["function"]["arguments"] = invalid
        else:
            tool["type"] = "not_function"
        valid = {"index": 0, "id": "valid", "type": "function", "function": {"name": "read", "arguments": "{}"}}
        events = [{"choices": [{"delta": {"tool_calls": [valid, tool]}, "finish_reason": "tool_calls"}]}]
    else:
        tool = {"type": "tool_use", "id": "bad", "name": "write", "input": {}}
        if field != "arguments":
            # A dictionary is the valid Anthropic input shape.
            tool[{"id": "id", "name": "name", "type_or_input": "input"}[field]] = [] if field == "type_or_input" else invalid
        events = [
            {"type": "content_block_start", "index": 0, "content_block": {"type": "tool_use", "id": "valid", "name": "read", "input": {}}},
            {"type": "content_block_start", "index": 1, "content_block": tool},
            {"type": "message_delta", "delta": {"stop_reason": "tool_use"}},
        ]
        if field == "arguments":
            events.insert(-1, {"type": "content_block_delta", "index": 1,
                               "delta": {"type": "input_json_delta", "partial_json": invalid}})
    wire = ''.join('data: ' + json.dumps(event) + '\n\n' for event in events)
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: io.BytesIO(wire.encode()))
    monkeypatch.setattr("src.llm.model_request_policy.resolve_anthropic_transport",
                        lambda **kw: (kw["base_url"], kw["api_model"], kw["api_key"]))
    with pytest.raises(http.LLMResponseError) as failure:
        http.http_chat_complete(provider_id=provider,
                                base_url="https://api.anthropic.com/v1" if provider == "anthropic" else "https://fixture.invalid/v1",
                                api_model="fixture", api_key="", messages=[], tools=[{"type": "function", "function": {"name": "read", "parameters": {"type": "object"}}}])
    assert "valid" in failure.value.tool_call_ids
    if field != "id":
        assert "bad" in failure.value.tool_call_ids
    if provider == "custom":
        assert failure.value.finish_reason == "tool_calls"


def test_friendly_wrapper_retains_provider_identity_only():
    error = http.LLMResponseError("malformed_tool_call")
    error.retain_response("private body", "tool_calls", [{"id": "bad", "function": {"arguments": "private args"}}])
    try:
        raise RuntimeError("friendly notice") from error
    except RuntimeError as wrapped:
        assert http.response_failure_details(wrapped) == {"providerFinishReason": "tool_calls", "toolCallIds": ["bad"]}
