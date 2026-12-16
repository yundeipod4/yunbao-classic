"""HTTP completion with a shared provider policy and incremental decoders."""

from __future__ import annotations

import asyncio
import base64
import binascii
import io
import json
import re
import http.client
import urllib.error
import urllib.request
from collections.abc import Callable, Generator
from functools import wraps
from typing import Any

from src.llm.context_usage import (
    measure_model_request, measure_transport_attempt, normalize_request_usage,
    record_context_usage, take_context_tokens,
    transport_attempt_phase, record_transport_retry,
    current_model_request_id, record_provider_response, tool_stream_recorder,
    record_provider_error,
)
from src.llm.model_request_policy import (
    REQUIRED_OUTPUT_BUDGET_FALLBACK,
    resolve_output_budget,
    reasoning_request_fields,
    resolve_http_target as _http_target,
)
from src.llm.router import ProviderId

_TIMEOUT_SEC = 120
# 仅用于要求必填预算的协议；Chat Completions 的未知上限不发送。
_MAX_TOKENS = REQUIRED_OUTPUT_BUDGET_FALLBACK
_HTTP_USER_AGENT = "YunbaoWorkstation/1.0"


class LLMResponseError(RuntimeError):
    """A response was received but failed; never restart it as a JSON request."""

    partial_text = ""
    finish_reason: str | None = None
    tool_call_ids: tuple[str, ...] = ()

    def retain_response(self, content: str, reason: str | None, calls: list[Any]) -> None:
        from src.reasoning_filter import strip_reasoning_content

        self.partial_text = strip_reasoning_content(content)
        self.finish_reason = reason
        self.tool_call_ids = tuple(call["id"] for call in calls
                                   if isinstance(call, dict) and isinstance(call.get("id"), str))


class LLMEmptyResponseError(LLMResponseError):
    """A normal completion with no visible answer."""


class LLMProviderError(LLMResponseError):
    """A service error is not a transport failure or permission to replay tools.

    Adapt Kimi's typed provider errors and Pragma's error-body normalization to
    the existing Python attempt owner. Keep identifiers, never arbitrary bodies.
    """

    code = "provider_error"

    def __init__(self, payload: Any, *, source: str, http_status: int | None = None):
        from src.tool_result import has_sensitive_receipt_marker

        error = payload if isinstance(payload, dict) else {}
        message = str(error.get("message") or "").lower()
        details: dict[str, Any] = {"source": source}
        for key in ("code", "type"):
            value = error.get(key)
            if type(value) is int:
                value = str(value)
            if (isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", value)
                    and not value.lower().startswith(("sk-", "sk_", "eyj"))
                    and not has_sensitive_receipt_marker(value)):
                details[key] = value
        status = error.get("status", error.get("status_code"))
        if type(status) is int and 400 <= status <= 599:
            # A status inside a 200 response is not the transport HTTP status.
            details["reportedStatus"] = status
        kinds = {details.get("code", "").lower(), details.get("type", "").lower()}
        status = http_status if http_status is not None else status
        self.precharge = http_status == 403 and (
            "insufficient_user_quota" in kinds or "预扣费额度失败" in message or "precharge" in message
        )
        self.tools_unsupported = http_status in (400, 422) and "does not support tools" in message
        self.json_format_unsupported = (http_status in (400, 422)
                                        and "response_format" in message and "unsupported" in message)
        if self.precharge or kinds & {"insufficient_quota", "insufficient_user_quota", "quota_exhausted"}:
            category = "quota"
        elif kinds & {"authentication_error", "unauthorized"} or status == 401:
            category = "authentication"
        elif kinds & {"rate_limit_error", "rate_limit_exceeded"} or status == 429:
            category = "rate_limit"
        elif kinds & {"overloaded_error", "server_error", "internal_server_error"} or status in (500, 502, 503, 504, 529):
            category = "unavailable"
        elif kinds & {"invalid_request_error", "param_error", "invalid_argument"} or status in (400, 404, 422):
            category = "invalid_request"
        else:
            category = "unknown"
        details["category"] = category
        self.provider_error = details
        record_provider_error(details)
        record_provider_response(response_id=error.get("request_id"))
        summary = ("预扣额度超过当前 API 钱包" if self.precharge
                   else "response_format unsupported" if self.json_format_unsupported
                   else "模型接口返回错误，本轮未完成。")
        super().__init__(f"LLM API error {http_status}: {summary}" if http_status is not None
                         else f"provider_error: {summary}")

    def user_message(self) -> str:
        if self.precharge:
            return "网关预扣额度超过当前 API 钱包。请调低该连接的输出预算或补充钱包余额后继续。"
        if self.json_format_unsupported:
            return "该连接拒绝 JSON 输出参数。请核对供应商的结构化输出能力。"
        summary = {
            "quota": "模型接口报告额度不足，请核对网关额度后继续。",
            "authentication": "模型接口拒绝认证，请核对连接凭据后继续。",
            "rate_limit": "模型接口报告请求限流，可稍后继续。",
            "unavailable": "模型接口报告服务暂时不可用，可稍后继续。",
            "invalid_request": "模型接口拒绝了请求参数，请查看请求详情后核对配置。",
            "unknown": "模型接口返回错误，具体原因尚未确认。请查看请求详情后继续。",
        }[self.provider_error["category"]]
        tools = "本批工具未执行。" if self.tool_call_ids else ""
        return f"{summary}{tools}本轮未完成，先前结果已保留。"


def provider_error_reply(error: object) -> str | None:
    """Preserve typed guidance through the existing engine exception wrappers."""
    while isinstance(error, BaseException):
        if isinstance(error, LLMProviderError):
            return error.user_message()
        error = error.__cause__
    return None


class LLMStreamInterruptedError(LLMResponseError):
    """Incomplete transport, distinct from a completed but invalid response."""

    def __init__(self, *, timed_out: bool = False, timeout_sec: float = _TIMEOUT_SEC,
                 premature_eof: bool = False):
        if timed_out:
            detail = f"模型响应读取超时（连续 {timeout_sec:g} 秒未收到数据）"
        elif premature_eof:
            detail = "模型响应提前结束，未收到结束标记"
        else:
            detail = "模型响应连接中途断开"
        super().__init__(f"incomplete_stream: {detail}，未取得完整结果。")


class LLMOutputLimitError(LLMResponseError):
    """Retain readable text, never partial tool arguments, for the loop owner."""

    code = "output_limit"

    def __init__(self, partial_text: str, *, has_tool_calls: bool, reason: str = "length",
                 reasoning_observed: bool = False, usage: dict[str, Any] | None = None,
                 requested_max_tokens: int | None = None):
        from src.reasoning_filter import strip_reasoning_content

        self.partial_text = strip_reasoning_content(partial_text)
        reasoning_observed = reasoning_observed or self.partial_text.strip() != partial_text.strip()
        self.has_tool_calls = has_tool_calls
        self.requested_max_tokens = requested_max_tokens
        measured = usage or {}
        self.output_tokens = measured.get("outputTokens")
        self.reasoning_tokens = measured.get("reasoningTokens")
        self.reasoning_only = (
            not self.partial_text.strip() and not has_tool_calls
            and (reasoning_observed or bool(self.reasoning_tokens))
        )
        tool_notice = "；未执行本次返回的工具" if has_tool_calls else ""
        budget_notice = (
            f"云宝本次请求上限 {requested_max_tokens} tokens，不代表模型或网关硬上限。"
            if requested_max_tokens is not None else ""
        )
        counts = f"接口报告输出 {self.output_tokens} tokens" if self.output_tokens is not None else ""
        if self.reasoning_tokens is not None:
            counts += ("，其中" if counts else "接口报告") + f"推理 {self.reasoning_tokens} tokens"
        if counts:
            counts += "。"
        if self.reasoning_only:
            super().__init__(
                f"{reason}: 接口以输出截断状态结束，尚未生成正文。{budget_notice}{counts}"
                "已收到推理内容，不能视为任务完成；请核对请求预算与当前连接能力，未自动重试。"
            )
            return
        super().__init__(f"{reason}: 达到输出上限，回复被截断，不能视为完成{tool_notice}。{budget_notice}{counts}")


def response_failure_details(error: BaseException | None) -> dict[str, Any]:
    """Carry only protocol identity across the existing friendly-error wrapper."""
    while error is not None:
        if isinstance(error, LLMResponseError):
            return {"providerFinishReason": error.finish_reason,
                    "toolCallIds": list(error.tool_call_ids)}
        error = error.__cause__
    return {}


def _decode_json_response(raw: str | bytes) -> dict[str, Any]:
    """A received body cannot be retried as a new paid generation."""
    transport_attempt_phase("parse")
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise LLMResponseError("malformed_response: 模型返回了无效 JSON；未自动重试。") from exc
    if not isinstance(data, dict):
        raise LLMResponseError("malformed_response: 模型响应不是 JSON 对象；未自动重试。")
    record_provider_response(response_id=data.get("id"))
    if data.get("error") or data.get("type") == "error":
        raise LLMProviderError(data.get("error"), source="json")
    return data


def _require_visible_content(content: str) -> str:
    from src.reasoning_filter import strip_reasoning_content

    if not strip_reasoning_content(content).strip():
        raise LLMEmptyResponseError("empty_response: 模型已结束响应，但未返回正文或可用工具调用；不能视为完成。")
    # Validation must not alter exact whitespace needed by bounded continuation.
    return content


def _stream_object(value: Any) -> dict[str, Any]:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise LLMResponseError("malformed_stream: 模型流数据字段应为对象；未自动重试。")
    return value


def _stream_list(value: Any) -> list[Any]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise LLMResponseError("malformed_stream: 模型流数据字段应为列表；未自动重试。")
    return value


def _stream_index(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError, OverflowError) as exc:
        raise LLMResponseError("malformed_stream: 模型流数据索引无效；未自动重试。") from exc


def _response_text(value: Any, *, code: str = "malformed_stream") -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise LLMResponseError(f"{code}: 模型正文不是文本；未自动重试。")
    return value


def _response_lines(response):
    try:
        yield from response
    except (OSError, http.client.HTTPException) as exc:
        raise LLMResponseError(
            "incomplete_stream: 模型响应中途断开；已收到的内容保留，请检查后继续。"
        ) from exc


# 云宝定制（#63，Image#73/77）：网关瞬时故障自动重试——502/503/504/529/超时按指数退避
# 重试 3 次。此前零重试：网关抖一下错误原文直接变聊天气泡、用户要手动"继续"。
# 2026-07-22（GLM 断连诊断）：429 限流纳入重试（GLM 免费档限流频繁，此前直接抛错）；
# 读 Retry-After 头对齐服务端退避（无头用默认指数）。
_RETRYABLE_CODES = (429, 502, 503, 504, 529)
_RETRY_DELAYS = (2.0, 5.0, 10.0)
_async_retry_sleep = asyncio.sleep


def _check_sync_cancelled() -> None:
    from src.foreground_shell import get_foreground_context

    context = get_foreground_context()
    if context and context.get("check_cancelled"):
        context["check_cancelled"]()


def _sync_retry_sleep(delay: float) -> None:
    """Kimi sleepForRetry semantics, using the existing invocation cancellation."""
    import time

    _check_sync_cancelled()
    remaining = delay
    while remaining > 0:
        interval = min(remaining, 0.05)
        time.sleep(interval)
        _check_sync_cancelled()
        remaining -= interval


def _retry_after_seconds(exc: urllib.error.HTTPError) -> float | None:
    """读 Retry-After 头（秒数或 HTTP 日期），非法返回 None。"""
    try:
        raw = exc.headers.get("Retry-After") if exc.headers else None
    except Exception:
        return None
    if not raw:
        return None
    try:
        return max(0.5, min(30.0, float(raw.strip())))
    except (TypeError, ValueError):
        return None


def _runtime_error_from_http_error(exc: urllib.error.HTTPError) -> LLMProviderError:
    """Read one HTTP error body and map deterministic gateway failures once."""
    try:
        detail = exc.read(8192).decode("utf-8", errors="replace")
    except (OSError, http.client.HTTPException):
        detail = ""
    finally:
        exc.close()
    try:
        envelope = json.loads(detail)
    except json.JSONDecodeError:
        envelope = None
    error = envelope.get("error", envelope) if isinstance(envelope, dict) else None
    payload = error if isinstance(error, dict) else {"message": error if isinstance(error, str) else detail}
    if exc.code == 403 and payload.get("message") == "insufficient_user_quota":
        payload = {**payload, "code": "insufficient_user_quota"}
    return LLMProviderError(payload, source="http", http_status=exc.code)


def _measured_stream(function):
    @wraps(function)
    def measured(*args, **kwargs):
        _check_sync_cancelled()
        with measure_transport_attempt("stream") as attempt:
            data = function(*args, **kwargs)
            if attempt is not None:
                attempt["usage"] = normalize_request_usage(data)
            return data
    return measured


def _consume_provider_stream(response, decoder) -> dict[str, Any]:
    next(decoder)
    try:
        transport_attempt_phase("stream_read")
        for raw_line in _response_lines(response):
            _check_sync_cancelled()
            transport_attempt_phase("parse")
            decoder.send(raw_line)
            transport_attempt_phase("stream_read")
        transport_attempt_phase("parse")
        decoder.send(None)
    except StopIteration as completed:
        return completed.value
    except (OSError, http.client.HTTPException) as exc:
        # A local delta consumer can also fail after receipt. It must not be
        # mistaken for failure to connect and start another generation.
        raise LLMResponseError("response_processing_failed: 模型响应处理失败；未自动重试。") from exc
    finally:
        decoder.close()
    raise AssertionError("Provider decoder did not finish at EOF")


@_measured_stream
def _post_openai_stream(
    url: str,
    headers: dict[str, str],
    body: dict[str, Any],
    *,
    timeout_sec: float = _TIMEOUT_SEC,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """云宝定制（#63 二阶段·502 治本）：SSE 流式请求，聚合后返回与非流式同构的响应。

    对齐云宝 APIClient（stream:true + include_usage）——移植遗漏补齐：云宝对话全链流式
    所以从不撞网关 upstream 超时；工作台沿用 clutch 非流式层导致长生成必 502。
    流式让网关持续收到字节流不掐超时；对外仍返回完整 dict，循环与前端零改动。
    """
    payload_body = {**body, "stream": True, "stream_options": {"include_usage": True}}
    payload = json.dumps(payload_body).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={
            **headers,
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "User-Agent": _HTTP_USER_AGENT,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        record_provider_response(getattr(resp, "headers", {}), status=getattr(resp, "status", None))
        return _consume_provider_stream(
            resp, _openai_stream_decoder(body, on_text_delta, on_reasoning_delta),
        )


def _openai_stream_decoder(
    body: dict[str, Any],
    on_text_delta: Callable[[str], None] | None,
    on_reasoning_delta: Callable[[str], None] | None,
    on_tool_call: Callable[[], None] | None = None,
) -> Generator[None, bytes | None, dict[str, Any]]:
    """Shared incremental decoder for synchronous and cancellable HTTP readers."""
    content_parts: list[str] = []
    reasoning_parts: dict[str, list[str]] = {}
    tool_calls_acc: list[dict[str, Any]] = []
    calls_by_index: dict[int, dict[str, Any]] = {}
    calls_by_id: dict[str, dict[str, Any]] = {}
    declared_tool_names = {
        tool["function"]["name"] for tool in body.get("tools") or []
        if tool.get("function", {}).get("name")
    }
    usage: dict[str, Any] = {}
    finish_reason: str | None = None
    saw_sse = False
    saw_done = False
    reasoning_observed = False
    plain_lines: list[str] = []
    frame_sequence = 0
    fragment_count = 0
    trace_parts: list[str] = []
    trace_characters = 0
    omitted_fragments = 0
    stream_complete = False
    record_stream = tool_stream_recorder()
    try:
        while True:
            raw_line = yield
            if raw_line is None:
                break
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line.startswith("data:"):
                if not saw_sse and line:
                    plain_lines.append(line)
                continue
            saw_sse = True
            data_str = line[5:].strip()
            if data_str == "[DONE]":
                saw_done = True
                break
            if not data_str:
                continue
            try:
                chunk = json.loads(data_str)
            except json.JSONDecodeError as exc:
                raise LLMResponseError("malformed_stream: 模型返回了无效流数据。") from exc
            if not isinstance(chunk, dict):
                raise LLMResponseError("malformed_stream: 模型流数据不是对象。")
            frame_sequence += 1
            record_provider_response(response_id=chunk.get("id"))
            if chunk.get("error"):
                raise LLMProviderError(chunk["error"], source="stream")
            if chunk.get("usage"):
                usage = _stream_object(chunk["usage"])
            choices = _stream_list(chunk.get("choices"))
            if not choices:
                continue
            ch = _stream_object(choices[0])
            if ch.get("finish_reason"):
                finish_reason = ch["finish_reason"]
            delta = _stream_object(ch.get("delta"))
            if on_tool_call is not None and (
                delta.get("tool_calls") or delta.get("function_call") or finish_reason == "tool_calls"
            ):
                on_tool_call()
            # Kimi 2.1.1 openai/{format,lower}: retain the provider's reasoning
            # dialect on the original assistant tool decision, not only in UI deltas.
            for field in ('reasoning_content', 'reasoning'):
                if isinstance(delta.get(field), str):
                    reasoning_parts.setdefault(field, []).append(delta[field])
            reasoning_delta = delta.get("reasoning_content")
            if reasoning_delta is None:
                reasoning_delta = delta.get("reasoning")
            if isinstance(reasoning_delta, dict):
                reasoning_delta = reasoning_delta.get("text") or reasoning_delta.get(
                    "content"
                )
            if reasoning_delta:
                reasoning_observed = True
                if on_reasoning_delta is not None:
                    on_reasoning_delta(_response_text(reasoning_delta))
            if delta.get("content"):
                text_delta = _response_text(delta["content"])
                content_parts.append(text_delta)
                if on_text_delta is not None:
                    on_text_delta(text_delta)
            # Kimi's indexed early-argument buffering + PI's index/id association.
            # Missing index is NOT index zero. Never overwrite an established ID.
            for raw_tc in _stream_list(delta.get("tool_calls")):
                fragment_count += 1
                event = json.dumps({"frame": frame_sequence, "fragment": fragment_count,
                                    "received": raw_tc}, ensure_ascii=False) + "\n"
                # Bound the diagnostic buffer, not the actual execution input.
                available = max(0, 64000 - trace_characters)
                if len(event) > available:
                    omitted_fragments += 1
                if available:
                    trace_parts.append(event[:available])
                    trace_characters += min(len(event), available)
                tc = _stream_object(raw_tc)
                raw_index = tc.get("index")
                idx = None
                if raw_index is not None:
                    if not (type(raw_index) is int and raw_index >= 0
                            or isinstance(raw_index, str) and raw_index.isascii() and raw_index.isdecimal()):
                        raise LLMResponseError("malformed_stream: tool_stream_identity: 工具分片索引无效；未执行本批工具。")
                    idx = int(raw_index)
                call_id = tc.get("id")
                if call_id is not None and not isinstance(call_id, str):
                    raise LLMResponseError("tool_stream_identity: 工具分片 ID 无效；未执行本批工具。")
                call_id = call_id or None
                if idx is None and call_id is None:
                    raise LLMResponseError("tool_stream_identity: 工具分片缺少可关联的 index 或 ID；未执行本批工具。")
                indexed = calls_by_index.get(idx) if idx is not None else None
                identified = calls_by_id.get(call_id) if call_id is not None else None
                if indexed is not None and identified is not None and indexed is not identified:
                    raise LLMResponseError("tool_stream_identity: 工具分片 index 与 ID 指向不同调用；未执行本批工具。")
                acc = indexed if indexed is not None else identified
                if acc is not None:
                    if call_id and acc["id"] and acc["id"] != call_id:
                        raise LLMResponseError("tool_stream_identity: 同一 index 中途更换调用 ID；未执行本批工具。")
                    if idx is not None and any(key != idx and value is acc for key, value in calls_by_index.items()):
                        raise LLMResponseError("tool_stream_identity: 同一调用 ID 对应不同 index；未执行本批工具。")
                else:
                    acc = {"id": "", "type": "function", "function": {"name": "", "arguments": ""}}
                    tool_calls_acc.append(acc)
                if idx is not None:
                    calls_by_index[idx] = acc
                if call_id is not None:
                    acc["id"] = call_id
                    calls_by_id[call_id] = acc
                if "type" in tc:
                    if tc["type"] != "function":
                        raise LLMResponseError("tool_stream_identity: 工具分片类型冲突；未执行本批工具。")
                    acc["type"] = tc["type"]
                f = _stream_object(tc.get("function"))
                if "name" in f and f["name"] is not None:
                    current_name = acc["function"]["name"]
                    name_delta = _response_text(f["name"])
                    candidate = current_name + name_delta
                    if (current_name in declared_tool_names and name_delta in declared_tool_names
                            and name_delta != current_name
                            and not any(name.startswith(candidate) for name in declared_tool_names)):
                        raise LLMResponseError("tool_stream_identity: 同一调用中途更换工具名称；未执行本批工具。")
                    # Some compatible gateways repeat full name metadata on
                    # argument deltas. Never deduplicate genuine name fragments
                    # (including a repeated fragment forming a declared name).
                    repeated_name = (
                        name_delta == current_name
                        and name_delta in declared_tool_names
                        and not any(name.startswith(candidate) for name in declared_tool_names)
                    )
                    if not repeated_name:
                        acc["function"]["name"] = candidate
                if "arguments" in f and f["arguments"] is not None:
                    argument_delta = _response_text(f["arguments"])
                    previous = acc["function"]["arguments"]
                    if argument_delta.strip() and previous.rstrip().endswith(("}", "]")):
                        try:
                            json.loads(previous)
                        except json.JSONDecodeError:
                            pass  # A nested object can end before the full call does.
                        else:
                            raise LLMResponseError("tool_stream_arguments: 完整参数之后又收到内容；未执行本批工具，未自动去重或覆盖。")
                    acc["function"]["arguments"] = previous + argument_delta
        # 网关忽略 stream 参数直接回普通 JSON（200 非 SSE）的兼容兜底
        if not saw_sse:
            if not plain_lines:
                raise LLMStreamInterruptedError(premature_eof=True)
            return _decode_json_response("".join(plain_lines))
        if not saw_done and finish_reason is None:
            raise LLMStreamInterruptedError(premature_eof=True)
        message: dict[str, Any] = {"role": "assistant", "content": "".join(content_parts)}
        if tool_calls_acc:
            # Preserve explicit provider order when every call has an index,
            # including indices learned after ID-only fragments. For a mixed
            # batch, retain arrival order rather than inventing missing indices.
            if len(calls_by_index) == len(tool_calls_acc):
                tool_calls_acc = [calls_by_index[index] for index in sorted(calls_by_index)]
            message["tool_calls"] = tool_calls_acc
            message.update({field: ''.join(parts) for field, parts in reasoning_parts.items()})
        stream_complete = True
        return {"choices": [{"message": message, "finish_reason": finish_reason}], "usage": usage,
                "_reasoning_observed": reasoning_observed}
    except LLMResponseError as exc:
        exc.retain_response("".join(content_parts), finish_reason, tool_calls_acc)
        raise
    finally:
        record_stream(
            "".join(trace_parts) + json.dumps({"assembledCalls": tool_calls_acc}, ensure_ascii=False),
            arguments="\n".join(call["function"]["arguments"] for call in tool_calls_acc),
            fragments=fragment_count, omitted=omitted_fragments,
            finish_reason=finish_reason, complete=stream_complete,
        )


@_measured_stream
def _post_anthropic_stream(
    url: str,
    headers: dict[str, str],
    body: dict[str, Any],
    *,
    timeout_sec: float = _TIMEOUT_SEC,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Read native Anthropic SSE without inventing a second UI stream format."""

    payload = json.dumps({**body, "stream": True}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={
            **headers,
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "User-Agent": _HTTP_USER_AGENT,
        },
        method="POST",
    )
    stream_idle_timeout = min(timeout_sec, 90.0)
    with urllib.request.urlopen(req, timeout=stream_idle_timeout) as resp:
        record_provider_response(getattr(resp, "headers", {}), status=getattr(resp, "status", None))
        return _consume_provider_stream(
            resp, _anthropic_stream_decoder(body, on_text_delta, on_reasoning_delta),
        )


def _anthropic_stream_decoder(
    body: dict[str, Any],
    on_text_delta: Callable[[str], None] | None,
    on_reasoning_delta: Callable[[str], None] | None,
    on_tool_call: Callable[[], None] | None = None,
) -> Generator[None, bytes | None, dict[str, Any]]:
    """Shared incremental decoder for synchronous and cancellable HTTP readers."""
    blocks: dict[int, dict[str, Any]] = {}
    usage: dict[str, Any] = {}
    stop_reason: str | None = None
    saw_sse = False
    saw_stop = False
    plain_lines: list[str] = []

    try:
        while True:
            raw_line = yield
            if raw_line is None:
                break
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line.startswith("data:"):
                if not saw_sse and line and not line.startswith("event:"):
                    plain_lines.append(line)
                continue
            saw_sse = True
            data_str = line[5:].strip()
            if not data_str:
                continue
            try:
                event = json.loads(data_str)
            except json.JSONDecodeError as exc:
                raise LLMResponseError("malformed_stream: 模型返回了无效流数据。") from exc
            event = _stream_object(event)
            event_type = str(event.get("type") or "")
            if event_type == "message_stop":
                saw_stop = True
                break
            if event_type == "error":
                raise LLMProviderError(event.get("error"), source="stream")
            if event_type == "message_start":
                usage.update(_stream_object(_stream_object(event.get("message")).get("usage")))
                continue
            if event_type == "content_block_start":
                index = _stream_index(event.get("index"))
                raw_block = _stream_object(event.get("content_block"))
                kind = str(raw_block.get("type") or "")
                if kind == "text":
                    initial_text = _response_text(raw_block.get("text"))
                    blocks[index] = {"type": "text", "text": initial_text}
                    if initial_text and on_text_delta is not None:
                        on_text_delta(initial_text)
                elif kind == "tool_use":
                    if on_tool_call is not None:
                        on_tool_call()
                    blocks[index] = {
                        "type": "tool_use",
                        "id": raw_block.get("id"),
                        "name": raw_block.get("name"),
                        "input_json": "",
                        "input": raw_block.get("input"),
                    }
                elif kind == "thinking":
                    initial_thinking = str(raw_block.get("thinking") or "")
                    blocks[index] = {
                        "type": "thinking",
                        "thinking": initial_thinking,
                        **({"signature": raw_block["signature"]} if "signature" in raw_block else {}),
                    }
                    if initial_thinking and on_reasoning_delta is not None:
                        on_reasoning_delta(initial_thinking)
                elif kind == "redacted_thinking":
                    blocks[index] = {"type": kind, "data": _response_text(raw_block.get("data"))}
                continue
            if event_type == "content_block_delta":
                index = _stream_index(event.get("index"))
                delta = _stream_object(event.get("delta"))
                delta_type = str(delta.get("type") or "")
                if delta_type == "text_delta":
                    text_delta = _response_text(delta.get("text"))
                    block = blocks.setdefault(index, {"type": "text", "text": ""})
                    block["text"] = str(block.get("text") or "") + text_delta
                    if text_delta and on_text_delta is not None:
                        on_text_delta(text_delta)
                elif delta_type == "thinking_delta":
                    thinking_delta = str(delta.get("thinking") or "")
                    block = blocks.setdefault(
                        index,
                        {"type": "thinking", "thinking": ""},
                    )
                    block["thinking"] = str(block.get("thinking") or "") + thinking_delta
                    if thinking_delta and on_reasoning_delta is not None:
                        on_reasoning_delta(thinking_delta)
                elif delta_type == "signature_delta":
                    block = blocks.get(index)
                    if not block or block["type"] != "thinking":
                        raise LLMResponseError("malformed_stream: 思考签名没有对应的思考块。")
                    block["signature"] = block.get("signature", "") + _response_text(delta.get("signature"))
                elif delta_type == "input_json_delta":
                    if on_tool_call is not None:
                        on_tool_call()
                    block = blocks.setdefault(
                        index,
                        {"type": "tool_use", "id": "", "name": "", "input_json": ""},
                    )
                    block["input_json"] = str(block.get("input_json") or "") + _response_text(delta.get("partial_json"))
                continue
            if event_type == "message_delta":
                stop_reason = str(_stream_object(event.get("delta")).get("stop_reason") or "") or None
                if stop_reason == "tool_use" and on_tool_call is not None:
                    on_tool_call()
                usage.update(_stream_object(event.get("usage")))

        if not saw_sse:
            if not plain_lines:
                raise LLMStreamInterruptedError(premature_eof=True)
            return _decode_json_response("".join(plain_lines))
        if stop_reason is None and not saw_stop:
            raise LLMStreamInterruptedError(premature_eof=True)

        content: list[dict[str, Any]] = []
        for index in sorted(blocks):
            block = dict(blocks[index])
            if block.get("type") == "tool_use":
                partial_json = str(block.pop("input_json", "") or "")
                if partial_json:
                    try:
                        block["input"] = json.loads(partial_json)
                    except json.JSONDecodeError:
                        block["input"] = partial_json
            content.append(block)
        return {"content": content, "usage": usage, "stop_reason": stop_reason}
    except LLMResponseError as exc:
        exc.retain_response("".join(block.get("text", "") for block in blocks.values() if block.get("type") == "text"),
                            stop_reason, [block for block in blocks.values() if block.get("type") == "tool_use"])
        raise


def _post_json(
    url: str, headers: dict[str, str], body: dict[str, Any], *, timeout_sec: float = _TIMEOUT_SEC
) -> dict[str, Any]:
    payload = json.dumps(body).encode("utf-8")
    last_exc: BaseException | None = None
    for attempt in range(len(_RETRY_DELAYS) + 1):
        _check_sync_cancelled()
        if attempt > 0:
            delay = _RETRY_DELAYS[attempt - 1]
            if isinstance(last_exc, urllib.error.HTTPError):
                delay = _retry_after_seconds(last_exc) or delay
            _sync_retry_sleep(delay)
        req = urllib.request.Request(
            url,
            data=payload,
            headers={**headers, "Content-Type": "application/json", "User-Agent": _HTTP_USER_AGENT},
            method="POST",
        )
        try:
            with measure_transport_attempt("json") as measured:
                with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                    record_provider_response(getattr(resp, "headers", {}), status=getattr(resp, "status", None))
                    transport_attempt_phase("json_read")
                    try:
                        raw = resp.read()
                    except (OSError, http.client.HTTPException) as exc:
                        raise LLMResponseError("incomplete_response: 模型响应中途断开；未自动重试。") from exc
                data = _decode_json_response(raw)
                if measured is not None:
                    measured["usage"] = normalize_request_usage(data)
                return data
        except urllib.error.HTTPError as exc:
            if exc.code in _RETRYABLE_CODES and attempt < len(_RETRY_DELAYS):
                # 重试前读掉并关闭 error body，避免 socket 悬挂（R3）
                try:
                    exc.read()
                except Exception:
                    pass
                finally:
                    exc.close()
                _check_sync_cancelled()
                record_transport_retry("retryable_http_status")
                last_exc = exc
                continue
            raise _runtime_error_from_http_error(exc) from exc
        except (TimeoutError, urllib.error.URLError) as exc:
            if attempt < len(_RETRY_DELAYS):
                _check_sync_cancelled()
                record_transport_retry("pre_response_transport")
                last_exc = exc
                continue
            raise RuntimeError(f"LLM API unreachable after retries: {exc}") from exc
    raise RuntimeError(f"LLM API error after retries: {last_exc}")  # 理论不可达，保险


def _project_rejected_tool_arguments(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep unexecuted invalid arguments as feedback, not invalid provider wire.

    Only an adjacent, matching executor rejection permits this projection. Other
    calls and their receipts stay paired, and the source history is not changed.
    """
    projected: list[dict[str, Any]] = []
    omitted: set[int] = set()
    for index, message in enumerate(messages):
        if index in omitted:
            continue
        calls = message.get("tool_calls") if message.get("role") == "assistant" else None
        if not calls:
            projected.append(message)
            continue
        receipts: dict[str, list[int]] = {}
        for offset in range(index + 1, len(messages)):
            receipt = messages[offset]
            if receipt.get("role") != "tool":
                break
            receipts.setdefault(receipt.get("tool_call_id"), []).append(offset)
        retained = []
        feedback = []
        for call in calls:
            args = (call.get("function") or {}).get("arguments")
            try:
                valid = isinstance(json.loads(args), dict) if isinstance(args, str) else isinstance(args, dict)
            except json.JSONDecodeError:
                valid = False
            matches = receipts.get(call.get("id"), [])
            rejection = messages[matches[0]].get("content") if len(matches) == 1 else None
            if (not valid and isinstance(rejection, str)
                    and rejection.startswith("Tool call not executed: invalid_tool_arguments:")
                    and sum(other.get("id") == call.get("id") for other in calls) == 1):
                omitted.add(matches[0])
                feedback.append(json.dumps({"rejected_tool_call": call, "executor_feedback": rejection}, ensure_ascii=False))
            else:
                retained.append(call)
        if not feedback:
            projected.append(message)
            continue
        out = dict(message)
        content = out.get("content") or ""
        text = "\n\n".join(feedback)
        out["content"] = ([*content, {"type": "text", "text": text}] if isinstance(content, list)
                          else "\n\n".join(part for part in (content, text) if part))
        if retained:
            out["tool_calls"] = retained
        else:
            out.pop("tool_calls", None)
        projected.append(out)
    return projected


def _format_openai_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Normalize chat history for OpenAI-compatible gateways (strict serde on many proxies)."""
    formatted: list[dict[str, Any]] = []
    for message in _project_rejected_tool_arguments(messages):
        role = str(message.get("role", ""))
        if role == "system":
            content = message.get("content")
            if content:
                formatted.append({"role": "system", "content": str(content)})
            continue
        if role == "assistant":
            out: dict[str, Any] = {
                "role": "assistant",
                "content": message.get("content") or "",
            }
            for field in ('reasoning_content', 'reasoning'):
                if isinstance(message.get(field), str):
                    out[field] = message[field]
            if message.get("tool_calls"):
                tool_calls: list[dict[str, Any]] = []
                for i, tool_call in enumerate(message["tool_calls"]):
                    # 云宝定制（'name' 根因 P0-3）：历史回传同样防御——缺 name 条目跳过、缺 id 补齐，
                    # 防审批恢复路径重放畸形 tool_calls 时 KeyError。
                    func = tool_call.get("function") or {}
                    name = str(func.get("name") or "").strip()
                    if not name:
                        continue
                    args = func.get("arguments", "{}")
                    if not isinstance(args, str):
                        args = json.dumps(args)
                    tool_calls.append(
                        {
                            "id": str(tool_call.get("id") or f"call_auto_{i}"),
                            "type": tool_call.get("type") or "function",
                            "function": {
                                "name": name,
                                "arguments": args,
                            },
                        }
                    )
                if tool_calls:
                    out["tool_calls"] = tool_calls
            formatted.append(out)
            continue
        if role == "tool":
            formatted.append(
                {
                    "role": "tool",
                    "tool_call_id": message["tool_call_id"],
                    "content": str(message.get("content") or ""),
                }
            )
            continue
        content = message.get("content")
        if isinstance(content, list):
            formatted.append({"role": role, "content": content})
            continue
        formatted.append(
            {
                "role": role,
                "content": str(message.get("content") or ""),
            }
        )
    return formatted


def _openai_body(
    api_model: str, messages: list[dict[str, Any]], max_tokens: int | None,
    reasoning: str = "", reasoning_effort: str = "",
    tools: list[dict[str, Any]] | None = None, tool_choice: str | None = None,
    reasoning_capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "model": api_model,
        "messages": _format_openai_messages(messages),
    }
    if max_tokens is not None:
        body["max_tokens"] = max_tokens
    if tools:
        body["tools"] = tools
        body["tool_choice"] = tool_choice or "auto"
    # 同步／异步请求与配置展示共用模型能力策略，包含档位别名及思考开关。
    body.update(
        reasoning_request_fields(
            api_model=api_model,
            reasoning=reasoning,
            reasoning_effort=reasoning_effort,
            declared=reasoning_capabilities,
        )
    )
    return body


def _openai_result(data: dict[str, Any], tools: list[dict[str, Any]] | None, *,
                   requested_max_tokens: int | None = None) -> dict[str, Any] | str:
    record_context_usage(data)
    if isinstance(data, dict) and data.get("error"):
        raise LLMProviderError(data["error"], source="json")
    content, reason, calls = "", None, []
    try:
        choice = data["choices"][0]
        reason = choice.get("finish_reason")
        msg = choice["message"]
        content = _response_text(msg.get("content"), code="malformed_response")
        calls = msg.get("tool_calls") or []
        if reason == "length":
            message = choice.get("message") or {}
            content = message.get("content")
            raise LLMOutputLimitError(
                content if isinstance(content, str) else "",
                has_tool_calls=bool(message.get("tool_calls")),
                reasoning_observed=bool(data.get("_reasoning_observed") or message.get("reasoning_content")
                                        or message.get("reasoning")),
                usage=normalize_request_usage(data),
                requested_max_tokens=requested_max_tokens,
            )
        if reason == "content_filter":
            cause = "触发内容过滤"
            tool_notice = (
                "；未执行本次返回的工具"
                if tools and choice.get("message", {}).get("tool_calls") else ""
            )
            raise LLMResponseError(
                f"{reason}: {cause}，不能视为完成{tool_notice}。"
            )
        if (calls or msg.get("function_call")) and not tools:
            raise LLMResponseError("unexpected_tool_call: 模型返回未授权工具请求，未执行且不作为完成结果。")
        if reason not in ("stop", "tool_calls"):
            raise LLMResponseError(f"incomplete_response: 模型结束原因 {reason!r} 未确认完成；未自动重试。")
        if reason == "tool_calls" or calls or msg.get("function_call"):
            if reason != "tool_calls" or not calls or msg.get("function_call"):
                raise LLMResponseError("malformed_tool_call: 工具结束原因与调用内容不一致；未执行本批工具。")
            validated = _validate_tool_calls_message(msg)
            request_id = current_model_request_id()
            return {**validated, "yunbao_model_request_id": request_id} if request_id else validated
        # Transport preserves the provider's exact body, including a leading
        # newline that may join a preceding length-limited response. Display
        # consumers already normalize complete answers via extract_content.
        return _require_visible_content(content)
    except LLMResponseError as exc:
        exc.retain_response(content, reason, calls if isinstance(calls, list) else [])
        raise
    except (KeyError, IndexError, TypeError, AttributeError) as exc:
        raise LLMResponseError("malformed_response: Unexpected OpenAI-compatible response；未自动重试。") from exc


def _openai_chat(
    *,
    base_url: str,
    api_model: str,
    api_key: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    tool_choice: str | None = None,
    timeout_sec: float = _TIMEOUT_SEC,
    max_tokens: int | None = None,
    reasoning: str = "",
    reasoning_effort: str = "",
    reasoning_capabilities: dict[str, Any] | None = None,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
) -> dict[str, Any] | str:
    url = f"{base_url.rstrip('/')}/chat/completions"
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    body = _openai_body(api_model, messages, max_tokens, reasoning, reasoning_effort, tools, tool_choice, reasoning_capabilities)
    # 思考模型看门狗放宽（Image#54 诊断实锤：GLM thinking 首 token 可超 90s 被误杀）——
    # thinking enabled 或 effort high+ 时，流式空闲判定 90s→180s
    thinking_heavy = reasoning == "enabled" or reasoning_effort in ("high", "xhigh", "max")
    effective_timeout = 180.0 if thinking_heavy and timeout_sec == _TIMEOUT_SEC else timeout_sec
    # Only pre-response transport failures / retryable HTTP statuses may fall back.
    try:
        data = _post_openai_stream(
            url,
            headers,
            body,
            timeout_sec=effective_timeout,
            on_text_delta=on_text_delta,
            on_reasoning_delta=on_reasoning_delta,
        )
    except urllib.error.HTTPError as exc:
        if exc.code in _RETRYABLE_CODES:
            exc.close()
            _check_sync_cancelled()
            record_transport_retry("stream_http_fallback")
            data = _post_json(url, headers, body, timeout_sec=effective_timeout)
        else:
            # Authentication, permission and wallet/precharge failures are
            # deterministic; never send the same chargeable request twice.
            raise _runtime_error_from_http_error(exc) from exc
    except LLMResponseError:
        raise
    except (OSError, http.client.HTTPException):
        _check_sync_cancelled()
        record_transport_retry("stream_transport_fallback")
        data = _post_json(url, headers, body, timeout_sec=effective_timeout)
    return _openai_result(data, tools, requested_max_tokens=max_tokens)


def _validate_tool_calls_message(msg: dict[str, Any]) -> dict[str, Any]:
    """Reject the entire malformed batch without inventing IDs or deleting intent.

    Argument JSON/schema errors remain the tool executor's visible failure
    receipts; transport validates the identity and wire shape only.
    """
    calls = msg.get("tool_calls")
    if not isinstance(calls, list) or not calls:
        raise LLMResponseError("malformed_tool_call: 工具调用列表无效；未执行本批工具。")
    ids: set[str] = set()
    for call in calls:
        func = call.get("function") if isinstance(call, dict) else None
        if (not isinstance(func, dict)
                or not isinstance(call.get("id"), str) or not call["id"].strip()
                or call["id"] in ids or call.get("type", "function") != "function"
                or not isinstance(func.get("name"), str) or not func["name"].strip()
                or not isinstance(func.get("arguments"), str)):
            raise LLMResponseError("malformed_tool_call: 工具身份或调用结构无效；未执行本批工具。")
        ids.add(call["id"])
    return msg


def _anthropic_image(part: dict[str, Any]) -> dict[str, Any]:
    image = part.get("image_url")
    url = image.get("url") if isinstance(image, dict) else None
    if not isinstance(url, str):
        raise LLMResponseError("invalid_image: 图片地址缺失。")
    if url.startswith("data:"):
        header, separator, data = url[5:].partition(";base64,")
        media_type = "image/jpeg" if header == "image/jpg" else header
        if not separator or not data or media_type not in {"image/png", "image/jpeg", "image/gif", "image/webp"}:
            raise LLMResponseError("invalid_image: Anthropic 仅支持 PNG、JPEG、GIF、WebP 的 base64 图片。")
        try:
            base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise LLMResponseError("invalid_image: 图片的 base64 数据无效。") from exc
        source = {"type": "base64", "media_type": media_type, "data": data}
    elif re.match(r"^https?://[^/\s?#]+(?:[/?#]|$)", url, re.IGNORECASE):
        source = {"type": "url", "url": url}
    else:
        raise LLMResponseError("invalid_image: 图片需要 HTTP(S) 地址或 base64 数据。")
    return {"type": "image", "source": source}


def _anthropic_body(
    api_model: str, messages: list[dict[str, Any]], max_tokens: int,
    tools: list[dict[str, Any]] | None = None, tool_choice: str | None = None,
) -> dict[str, Any]:
    system_parts: list[str] = []
    anthropic_messages: list[dict[str, Any]] = []

    for message in _project_rejected_tool_arguments(messages):
        role = message["role"]
        content = message.get("content")
        if role == "system":
            if content:
                system_parts.append(content)
            continue

        if isinstance(content, list):
            content = [_anthropic_image(part) if part.get("type") == "image_url" else part for part in content]

        if role == "assistant" and message.get("anthropic_content") and message.get("tool_calls"):
            # Signed decisions must be replayed in their original block order.
            anthropic_messages.append({"role": role, "content": message["anthropic_content"]})
        elif role == "assistant" and message.get("tool_calls"):
            content_list: list[dict[str, Any]] = []
            if isinstance(content, list):
                content_list.extend(content)
            elif content:
                content_list.append({"type": "text", "text": content})
            for tc in message["tool_calls"]:
                args = tc["function"]["arguments"]
                if isinstance(args, str):
                    try:
                        args = json.loads(args)
                    except Exception:
                        pass
                content_list.append({
                    "type": "tool_use",
                    "id": tc["id"],
                    "name": tc["function"]["name"],
                    "input": args,
                })
            anthropic_messages.append({"role": "assistant", "content": content_list})
        elif role == "tool" or (role == "user" and "tool_call_id" in message):
            tc_id = message.get("tool_call_id") or message.get("id")
            tool_msg = {
                "role": "user",
                "content": [{
                    "type": "tool_result",
                    "tool_use_id": tc_id,
                    "content": content,
                }],
            }
            if (
                anthropic_messages
                and anthropic_messages[-1]["role"] == "user"
                and isinstance(anthropic_messages[-1]["content"], list)
                and anthropic_messages[-1]["content"]
                and anthropic_messages[-1]["content"][0]["type"] == "tool_result"
            ):
                anthropic_messages[-1]["content"].append({
                    "type": "tool_result",
                    "tool_use_id": tc_id,
                    "content": content,
                })
            else:
                anthropic_messages.append(tool_msg)
        else:
            anthropic_messages.append({
                "role": "user" if role == "user" else "assistant",
                "content": content or "",
            })

    body: dict[str, Any] = {
        "model": api_model,
        "max_tokens": max_tokens,
        "messages": anthropic_messages or [{"role": "user", "content": ""}],
    }
    if system_parts:
        body["system"] = "\n\n".join(system_parts)
    if tools:
        anthropic_tools = []
        for t in tools:
            func = t["function"]
            anthropic_tools.append({
                "name": func["name"],
                "description": func.get("description", ""),
                "input_schema": func.get("parameters", {"type": "object", "properties": {}}),
            })
        body["tools"] = anthropic_tools
        if tool_choice == "required":
            body["tool_choice"] = {"type": "any"}

    return body


def _anthropic_result(data: dict[str, Any], tools: list[dict[str, Any]] | None, *,
                      requested_max_tokens: int | None = None) -> dict[str, Any] | str:
    record_context_usage(data)
    if data.get("type") == "error" or data.get("error"):
        raise LLMProviderError(data.get("error"), source="json")
    reason = data.get("stop_reason") if isinstance(data, dict) else None
    if reason == "refusal":
        raise LLMResponseError(f"{reason}: 模型输出未正常完成，未执行本次返回的工具。")
    text_content, tool_uses = "", []
    try:
        blocks = data["content"]
        tool_uses = [b for b in blocks if b.get("type") == "tool_use"]
        text_blocks = [b for b in blocks if b.get("type") == "text"]
        text_content = "".join(_response_text(b.get("text"), code="malformed_response") for b in text_blocks)
        if reason == "max_tokens":
            raise LLMOutputLimitError(
                text_content, has_tool_calls=bool(tool_uses), reason=reason,
                reasoning_observed=any(b.get("type") == "thinking" for b in blocks),
                usage=normalize_request_usage(data),
                requested_max_tokens=requested_max_tokens,
            )

        if tool_uses and not tools:
            raise LLMResponseError("unexpected_tool_call: 模型返回未授权工具请求，未执行且不作为完成结果。")
        if reason not in ("end_turn", "stop_sequence", "tool_use"):
            raise LLMResponseError(f"incomplete_response: 模型结束原因 {reason!r} 未确认完成；未自动重试。")
        if reason == "tool_use" or tool_uses:
            if reason != "tool_use" or not tool_uses:
                raise LLMResponseError("malformed_tool_call: 工具结束原因与调用内容不一致；未执行本批工具。")
            tool_calls = []
            for tu in tool_uses:
                tool_calls.append({
                    "id": tu.get("id"),
                    "type": "function",
                    "function": {
                        "name": tu.get("name"),
                        "arguments": json.dumps(tu["input"]) if isinstance(tu.get("input"), dict) else None,
                    },
                })
            return _validate_tool_calls_message({
                "role": "assistant",
                "content": text_content or None,
                "tool_calls": tool_calls,
                **({"anthropic_content": blocks}
                   if any(b.get("type") in ("thinking", "redacted_thinking") for b in blocks) else {}),
            })
        return _require_visible_content(text_content)
    except LLMResponseError as exc:
        exc.retain_response(text_content, reason, tool_uses)
        raise
    except (KeyError, TypeError, AttributeError) as exc:
        raise LLMResponseError("malformed_response: Unexpected Anthropic response；未自动重试。") from exc


def _anthropic_chat(
    *,
    base_url: str,
    api_model: str,
    api_key: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    tool_choice: str | None = None,
    timeout_sec: float = _TIMEOUT_SEC,
    max_tokens: int = _MAX_TOKENS,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
) -> dict[str, Any] | str:
    url = f"{base_url.rstrip('/')}/messages"
    headers = {
        "x-api-key": api_key,
        "anthropic-version": "2023-06-01",
    }
    body = _anthropic_body(api_model, messages, max_tokens, tools, tool_choice)

    try:
        data = _post_anthropic_stream(
            url,
            headers,
            body,
            timeout_sec=timeout_sec,
            on_text_delta=on_text_delta,
            on_reasoning_delta=on_reasoning_delta,
        )
    except urllib.error.HTTPError as exc:
        if exc.code not in _RETRYABLE_CODES:
            raise _runtime_error_from_http_error(exc) from exc
        exc.close()
        _check_sync_cancelled()
        record_transport_retry("stream_http_fallback")
        data = _post_json(url, headers, body, timeout_sec=timeout_sec)
    except LLMResponseError:
        raise
    except (OSError, http.client.HTTPException):
        _check_sync_cancelled()
        record_transport_retry("stream_transport_fallback")
        data = _post_json(url, headers, body, timeout_sec=timeout_sec)
    return _anthropic_result(data, tools, requested_max_tokens=max_tokens)


def http_chat_complete(
    *,
    provider_id: ProviderId,
    base_url: str,
    api_model: str,
    api_key: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    tool_choice: str | None = None,
    timeout_sec: float = _TIMEOUT_SEC,
    max_tokens: int | None = None,
    context_window: int = 0,
    execution_output_budget: dict[str, Any] | None = None,
    reasoning: str = "",
    reasoning_effort: str = "",
    reasoning_capabilities: dict[str, Any] | None = None,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
) -> dict[str, Any] | str:
    take_context_tokens()  # Failure/cancellation must not retain a previous request's usage.
    transport, base_url, api_model, api_key = _http_target(provider_id, base_url, api_model, api_key)
    max_tokens = resolve_output_budget(
        provider_id=provider_id, base_url=base_url, api_model=api_model, transport=transport,
        max_tokens=max_tokens, context_window=context_window, messages=messages, tools=tools,
        execution_output_budget=execution_output_budget,
    ).max_tokens
    reasoning_request_fields(api_model=api_model, reasoning=reasoning, reasoning_effort=reasoning_effort,
                             transport=transport, declared=reasoning_capabilities)
    with measure_model_request(provider_id, api_model, messages=messages, tools=tools, transport=transport):
        kwargs = dict(base_url=base_url, api_model=api_model, api_key=api_key, messages=messages,
                      tools=tools, tool_choice=tool_choice, timeout_sec=timeout_sec, max_tokens=max_tokens,
                      on_text_delta=on_text_delta, on_reasoning_delta=on_reasoning_delta)
        if transport == "anthropic_messages":
            return _anthropic_chat(**kwargs)
        return _openai_chat(**kwargs, reasoning=reasoning, reasoning_effort=reasoning_effort,
                            reasoning_capabilities=reasoning_capabilities)


async def _async_http_error(response) -> urllib.error.HTTPError:
    import httpx

    try:
        detail = await response.aread()
    except httpx.TransportError:
        # HTTP status is already known. Losing its body cannot turn a rejected
        # request into an unreachable connection or a new paid generation.
        detail = "错误响应正文未完整接收。".encode("utf-8")
    return urllib.error.HTTPError(
        str(response.url), response.status_code, "", response.headers, io.BytesIO(detail),
    )


async def _async_post_json(
    url: str, headers: dict[str, str], body: dict[str, Any], *, timeout_sec: float,
) -> dict[str, Any]:
    import httpx

    # One request owns its connection and backoff. CancelledError propagates
    # through the context manager; no worker thread, detached retry or pool.
    async with httpx.AsyncClient(timeout=timeout_sec) as client:
        for attempt in range(len(_RETRY_DELAYS) + 1):
            delay = _RETRY_DELAYS[attempt] if attempt < len(_RETRY_DELAYS) else None
            response_started = False
            try:
                with measure_transport_attempt("json") as measured:
                    async with client.stream("POST", url, headers={
                        **headers, "Content-Type": "application/json", "User-Agent": _HTTP_USER_AGENT,
                    }, json=body) as response:
                        if response.is_error:
                            raise await _async_http_error(response)
                        record_provider_response(response.headers, status=response.status_code)
                        response_started = True
                        transport_attempt_phase("json_read")
                        data = _decode_json_response(await response.aread())
                    if measured is not None:
                        measured["usage"] = normalize_request_usage(data)
                    return data
            except httpx.TransportError as exc:
                if response_started:
                    raise LLMResponseError("incomplete_response: 模型响应中途断开；未自动重试。") from exc
                if delay is None:
                    if isinstance(exc, httpx.ReadTimeout):
                        raise RuntimeError("等待模型响应超时，尚未取得完整结果；请稍后重试。") from exc
                    raise RuntimeError("LLM API unreachable after retries") from exc
                record_transport_retry("pre_response_transport")
            except urllib.error.HTTPError as error:
                try:
                    if error.code not in _RETRYABLE_CODES or delay is None:
                        raise _runtime_error_from_http_error(error)
                    delay = _retry_after_seconds(error) or delay
                    record_transport_retry("retryable_http_status")
                finally:
                    error.close()
            await _async_retry_sleep(delay)
    raise AssertionError("retry loop exhausted without a result")


class _AsyncStreamFallback(Exception):
    """No stream was received, so the existing JSON fallback is still valid."""


async def _async_post_stream(
    url: str, headers: dict[str, str], body: dict[str, Any], *, timeout_sec: float,
    anthropic: bool, on_text_delta: Callable[[str], None] | None,
    on_reasoning_delta: Callable[[str], None] | None,
    structured_result: bool = False,
    on_tool_call: Callable[[], None] | None = None,
) -> dict[str, Any] | str:
    import httpx

    payload = {**body, "stream": True}
    if not anthropic:
        payload["stream_options"] = {"include_usage": True}
    async with httpx.AsyncClient(timeout=timeout_sec) as client:
        for attempt in range(len(_RETRY_DELAYS) + 1):
            delay = _RETRY_DELAYS[attempt] if attempt < len(_RETRY_DELAYS) else None
            response_started = False
            decoder = None
            try:
                with measure_transport_attempt("stream") as measured:
                    async with client.stream("POST", url, headers={
                        **headers, "Content-Type": "application/json",
                        "Accept": "text/event-stream", "User-Agent": _HTTP_USER_AGENT,
                    }, json=payload) as response:
                        if response.is_error:
                            raise await _async_http_error(response)
                        response_started = True
                        record_provider_response(response.headers, status=response.status_code)
                        factory = _anthropic_stream_decoder if anthropic else _openai_stream_decoder
                        decoder = factory(body, on_text_delta, on_reasoning_delta, on_tool_call)
                        next(decoder)
                        try:
                            transport_attempt_phase("stream_read")
                            async for line in response.aiter_lines():
                                transport_attempt_phase("parse")
                                decoder.send(line.encode("utf-8"))
                                transport_attempt_phase("stream_read")
                            transport_attempt_phase("parse")
                            decoder.send(None)
                        except StopIteration as completed:
                            data = completed.value
                            if measured is not None:
                                measured["usage"] = normalize_request_usage(data)
                            if structured_result:
                                decode = _anthropic_result if anthropic else _openai_result
                                return decode(data, None, requested_max_tokens=body.get("max_tokens"))
                            return data
            except LLMEmptyResponseError:
                if delay is None or on_tool_call is not None:
                    raise
                record_transport_retry("readonly_empty_response")
            except httpx.TransportError as exc:
                if response_started:
                    failure = LLMStreamInterruptedError(
                        timed_out=isinstance(exc, httpx.ReadTimeout), timeout_sec=timeout_sec,
                    )
                    # The decoder owns accumulated text and tool identities. Do
                    # not close it before transferring the interrupted response.
                    try:
                        decoder.throw(failure)
                    except LLMStreamInterruptedError:
                        pass
                    if (not isinstance(exc, (httpx.ReadTimeout, httpx.ReadError, httpx.RemoteProtocolError))
                            or on_tool_call is not None
                            or not _can_retry_readonly_stream(failure, delay, on_text_delta, on_reasoning_delta)):
                        raise failure from exc
                    record_transport_retry("readonly_stream_interrupted")
                else:
                    if on_tool_call is not None:
                        raise _AsyncStreamFallback("stream_transport_fallback") from exc
                    if delay is None:
                        if isinstance(exc, httpx.ReadTimeout):
                            raise RuntimeError("等待模型响应超时，尚未取得完整结果；请稍后重试。") from exc
                        raise RuntimeError("LLM API unreachable after retries") from exc
                    record_transport_retry("pre_response_transport")
            except LLMStreamInterruptedError as exc:
                if (on_tool_call is not None
                        or not _can_retry_readonly_stream(exc, delay, on_text_delta, on_reasoning_delta)):
                    raise
                record_transport_retry("readonly_stream_interrupted")
            except urllib.error.HTTPError as error:
                try:
                    if on_tool_call is not None and error.code in _RETRYABLE_CODES:
                        raise _AsyncStreamFallback("stream_http_fallback") from error
                    if error.code not in _RETRYABLE_CODES or delay is None:
                        raise _runtime_error_from_http_error(error)
                    delay = _retry_after_seconds(error) or delay
                    record_transport_retry("retryable_http_status")
                finally:
                    error.close()
            finally:
                if decoder is not None:
                    decoder.close()
            await _async_retry_sleep(delay)
    raise AssertionError("retry loop exhausted without a result")


def _can_retry_readonly_stream(
    error: LLMStreamInterruptedError, delay: float | None,
    on_text_delta: Callable[[str], None] | None,
    on_reasoning_delta: Callable[[str], None] | None,
) -> bool:
    # Kimi's bounded, abortable recovery, adapted to this no-tools completion
    # owner. Visible deltas and completed semantic decisions cannot be replayed.
    return (delay is not None and on_text_delta is None and on_reasoning_delta is None
            and error.finish_reason is None and not error.tool_call_ids)


async def async_http_chat_complete(
    *, provider_id: ProviderId, base_url: str, api_model: str, api_key: str,
    messages: list[dict[str, Any]], timeout_sec: float = _TIMEOUT_SEC,
    max_tokens: int | None = None, reasoning: str = "", reasoning_effort: str = "",
    context_window: int = 0,
    execution_output_budget: dict[str, Any] | None = None,
    reasoning_capabilities: dict[str, Any] | None = None,
    prefer_json: bool = False,
    stream: bool = False,
    on_text_delta: Callable[[str], None] | None = None,
    on_reasoning_delta: Callable[[str], None] | None = None,
    on_tool_call: Callable[[], None] | None = None,
    tools: list[dict[str, Any]] | None = None,
    tool_choice: str | None = None,
) -> dict[str, Any] | str:
    """Use the same decoder and budget for read-only and cancellable ReAct requests."""
    take_context_tokens()
    transport, base_url, api_model, api_key = _http_target(provider_id, base_url, api_model, api_key)
    max_tokens = resolve_output_budget(
        provider_id=provider_id, base_url=base_url, api_model=api_model, transport=transport,
        max_tokens=max_tokens, context_window=context_window, messages=messages, tools=tools,
        execution_output_budget=execution_output_budget,
    ).max_tokens
    reasoning_request_fields(api_model=api_model, reasoning=reasoning, reasoning_effort=reasoning_effort,
                             transport=transport, declared=reasoning_capabilities)
    if transport == "anthropic_messages":
        body = _anthropic_body(api_model, messages, max_tokens, tools, tool_choice)
        headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
        url = f"{base_url.rstrip('/')}/messages"
    else:
        body = _openai_body(api_model, messages, max_tokens, reasoning, reasoning_effort,
                            tools=tools, tool_choice=tool_choice,
                            reasoning_capabilities=reasoning_capabilities)
        if prefer_json:
            # Declare format, not factual validity. Rejection is not a reason
            # to silently remove the user's structured-output requirement.
            body["response_format"] = {"type": "json_object"}
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        url = f"{base_url.rstrip('/')}/chat/completions"
    # Respect the same heavy-thinking timeout policy, never the context limit.
    thinking_heavy = reasoning == "enabled" or reasoning_effort in ("high", "xhigh", "max")
    heavy_timeout = thinking_heavy and timeout_sec == _TIMEOUT_SEC
    if on_tool_call is not None and transport == "anthropic_messages":
        heavy_timeout = False  # Match the original native Anthropic timeout.
    effective_timeout = 180.0 if heavy_timeout else timeout_sec
    with measure_model_request(provider_id, api_model, messages=messages, tools=tools, transport=transport):
        if stream or on_tool_call is not None or on_text_delta is not None or on_reasoning_delta is not None:
            stream_timeout = (min(effective_timeout, 90.0)
                              if on_tool_call is not None and transport == "anthropic_messages"
                              else effective_timeout)
            try:
                data = await _async_post_stream(
                    url, headers, body, timeout_sec=stream_timeout,
                    anthropic=transport == "anthropic_messages",
                    on_text_delta=on_text_delta, on_reasoning_delta=on_reasoning_delta,
                    structured_result=prefer_json and on_text_delta is None and on_reasoning_delta is None,
                    on_tool_call=on_tool_call,
                )
            except _AsyncStreamFallback as exc:
                record_transport_retry(str(exc))
                data = await _async_post_json(url, headers, body, timeout_sec=effective_timeout)
            if isinstance(data, str):
                return data
        else:
            data = await _async_post_json(url, headers, body, timeout_sec=effective_timeout)
        decode = _anthropic_result if transport == "anthropic_messages" else _openai_result
        return decode(data, tools, requested_max_tokens=max_tokens)
