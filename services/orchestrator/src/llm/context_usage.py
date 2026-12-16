"""对话「当前上下文占用」token 的线程内传递 + 上下文窗口解析（对齐云宝 Context 4K/1.0M）。

分子（context_used）：真实 usage 就在 LLM 响应的 `data["usage"]` 里（OpenAI `prompt_tokens` /
Anthropic `input_tokens`+cache 读写），过去被 `len(text.split())` 估算顶替扔掉了。
这里用 contextvar 在同一次 route 的线程内，从 http 层把真实**输入** token（= 当前上下文
占用，故意不含 output，语义同云宝 reportTokens）带给 route_engine/mcp_react，再放进
EngineResult/McpRunOutcome。`asyncio.to_thread` 会 copy context，故并发对话互不串。
拿不到 usage 的引擎（CLI/hybrid）用 estimate_context_tokens 本地估算兜底（云宝 TokenEstimator）。

「逐轮覆盖」语义：每轮取最新一次响应的输入 token（compaction 后会自然回落），
不是累加——与省钱账本（累计 token）是两套东西。

分母（context_window）三层解析（#73，港自云宝 TokenEstimator.contextWindow 三层设计 +
claudian customContextLimits 思想）：
① 模型配置手动覆盖（ModelSpec.context_window > 0，自部署/中转模型校正入口）
② models.dev 真实规格（社区维护、opencode/云宝同源；启动异步刷新落盘缓存，离线用旧缓存）
③ 内置家族兜底表（首次离线/未收录模型）
注意：聊天 API 的 usage 只回报「已用多少」、从不带「上限」，上限只能查规格库——
没有「从模型检测」的捷径（云宝 ModelCatalog 注释同此结论）。
"""

from __future__ import annotations

import asyncio
import contextvars
import json
import logging
import re
import threading
import time
import urllib.error
import urllib.request
import uuid
from contextlib import contextmanager
from collections.abc import Callable
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlsplit

logger = logging.getLogger("clutch.context_usage")

_ctx_tokens: contextvars.ContextVar[int | None] = contextvars.ContextVar(
    "ctx_input_tokens", default=None
)


def normalize_request_usage(data: Any) -> dict[str, Any] | None:
    """Public provider counts only. Subsets are retained, never added twice."""
    if not isinstance(data, dict):
        return None
    if data.get("done") is True and any(key in data for key in (
        "prompt_eval_count", "eval_count", "prompt_eval_cached_count",
    )):
        fields = {"inputTokens": data.get("prompt_eval_count"),
                  "outputTokens": data.get("eval_count"),
                  "cacheReadTokens": data.get("prompt_eval_cached_count")}
        result = {"format": "ollama", **{
            key: value for key, value in fields.items() if type(value) is int and value >= 0
        }}
        return result if len(result) > 1 else None
    usage = data.get("usage")
    if not isinstance(usage, dict):
        return None
    result: dict[str, Any] = {}
    if any(key in usage for key in ("prompt_tokens", "completion_tokens", "completion_tokens_details")):
        result["format"] = "openai"
        fields = {"inputTokens": usage.get("prompt_tokens"),
                  "outputTokens": usage.get("completion_tokens")}
        for source, target, key in (
            ("prompt_tokens_details", "cacheReadTokens", "cached_tokens"),
            ("completion_tokens_details", "reasoningTokens", "reasoning_tokens"),
        ):
            details = usage.get(source)
            if isinstance(details, dict):
                fields[target] = details.get(key)
    else:
        result["format"] = "anthropic"
        parts = (usage.get("input_tokens"), usage.get("cache_read_input_tokens", 0),
                 usage.get("cache_creation_input_tokens", 0))
        fields = {"outputTokens": usage.get("output_tokens"),
                  "cacheReadTokens": usage.get("cache_read_input_tokens"),
                  "cacheWriteTokens": usage.get("cache_creation_input_tokens")}
        if all(type(part) is int and part >= 0 for part in parts):
            fields["inputTokens"] = sum(parts)
    result.update({key: value for key, value in fields.items()
                   if type(value) is int and value >= 0})
    return result if len(result) > 1 else None


def normalize_image_request_usage(data: Any) -> dict[str, Any] | None:
    """Image-generation protocol counts; never reinterpret as chat context."""
    usage = data.get("usage") if isinstance(data, dict) else None
    if not isinstance(usage, dict):
        return None
    fields = {"inputTokens": usage.get("input_tokens"), "outputTokens": usage.get("output_tokens")}
    for side in ("input", "output"):
        details = usage.get(f"{side}_tokens_details")
        if isinstance(details, dict):
            for kind in ("text", "image"):
                fields[f"{side}{kind.title()}Tokens"] = details.get(f"{kind}_tokens")
    result = {"format": "openai_images", **{
        key: value for key, value in fields.items() if type(value) is int and value >= 0
    }}
    return result if len(result) > 1 else None


@dataclass
class _RequestCapture:
    purpose: str
    data: dict[str, Any] = field(default_factory=lambda: {"requests": [], "omitted": 0, "incomplete": 0})
    active: bool = True
    sequence: int = 0
    lock: Any = field(default_factory=threading.Lock)
    on_update: Callable[[dict[str, Any]], None] | None = None

    def checkpoint(self) -> None:
        """Called under the capture lock; publish detached, ordered metadata only."""
        self.data["incomplete"] = self.sequence - len(self.data["requests"]) - self.data["omitted"]
        if self.on_update is not None:
            self.on_update(deepcopy(self.data))


_request_capture: contextvars.ContextVar[_RequestCapture | None] = contextvars.ContextVar(
    "model_request_capture", default=None,
)
_current_request: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "model_request", default=None,
)
_current_attempt: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "model_transport_attempt", default=None,
)


def transport_attempt_phase(phase: str) -> None:
    """The HTTP reader supplies its actual boundary, never elapsed-time inference."""
    attempt = _current_attempt.get()
    if attempt is not None:
        attempt["_phase"] = phase


def record_transport_retry(reason: str) -> None:
    """Annotate the failed attempt at the original retry decision, not a new log."""
    request = _current_request.get()
    if request is not None and request["attempts"]:
        request["attempts"][-1]["retryReason"] = reason


def current_model_request_id() -> str | None:
    request = _current_request.get()
    return request["id"] if request is not None else None


def record_provider_error(details: dict[str, Any]) -> None:
    """Attach normalized error metadata to the original attempt, never raw text."""
    attempt = _current_attempt.get()
    if attempt is None and details.get("source") == "http":
        request = _current_request.get()
        if request and request["attempts"]:
            attempt = request["attempts"][-1]
    if attempt is not None:
        attempt["providerError"] = dict(details)


def record_provider_response(headers=None, *, response_id=None, status=None) -> None:
    """Retain transport status and allowlisted identities, never arbitrary bodies."""
    attempt = _current_attempt.get()
    if attempt is None:
        return
    if type(status) is int:
        attempt["httpStatus"] = status
    from src.tool_result import has_sensitive_receipt_marker

    def identity(value):
        return (value if isinstance(value, str) and 0 < len(value) <= 256
                and value.isprintable() and not value.lower().startswith(("sk-", "sk_", "eyj", "http://", "https://"))
                and not has_sensitive_receipt_marker(value) else None)

    if headers is not None:
        selected = {key.lower(): value for key, raw in headers.items()
                    if key.lower() in {"x-request-id", "request-id", "x-trace-id", "traceparent", "cf-ray", "x-amzn-requestid"}
                    and (value := identity(raw)) is not None}
        if selected:
            attempt["providerResponseHeaders"] = selected
    value = identity(response_id)
    if value is not None:
        values = attempt.setdefault("providerResponseIds", [])
        if value not in values and len(values) < 8:
            values.append(value)


def tool_stream_recorder():
    """Bind the attempt before async cancellation exits its context manager."""
    attempt = _current_attempt.get()
    capture = _request_capture.get()

    def record(text: str, *, arguments: str, fragments: int,
               omitted: int, finish_reason: str | None, complete: bool) -> None:
        if attempt is None or not fragments or capture is None:
            return
        from src.tool_result import retain_tool_result

        with capture.lock:
            if capture.active:
                attempt["toolStream"] = {
                    "fragmentCount": fragments, "omittedFragments": omitted,
                    "finishReason": finish_reason, "complete": complete,
                    "evidence": retain_tool_result(text, {"assembledArguments": arguments}),
                }
    return record


def record_tool_executor_input(request_id: str | None, call_id: str, arguments: Any,
                               *, step_id: str) -> None:
    """Link the actual executor boundary to its original measured request."""
    capture = _request_capture.get()
    if request_id is None or capture is None:
        return
    from src.tool_result import retain_tool_result

    text = json.dumps({"callId": call_id, "stepId": step_id, "arguments": arguments}, ensure_ascii=False) + "\n"
    with capture.lock:
        if not capture.active:
            return
        request = next((row for row in capture.data["requests"] if row["id"] == request_id), None)
        if request is None:  # Original request may be outside the retained window.
            return
        previous = request.get("toolExecutorInputs")
        if previous and previous["status"] != "complete":
            previous["characters"] += len(text)
            return
        request["toolExecutorInputs"] = retain_tool_result(
            (previous["text"] if previous else "") + text, {},
        )
        capture.checkpoint()


@contextmanager
def capture_model_requests(
    *, purpose: str, previous: dict[str, Any] | None = None,
    on_update: Callable[[dict[str, Any]], None] | None = None,
):
    """Turn-local transfer buffer, not a history store; late workers cannot append."""
    capture = _RequestCapture(purpose, on_update=on_update)
    if previous:
        capture.data = deepcopy(previous)
        capture.sequence = len(capture.data["requests"]) + capture.data["omitted"] + capture.data["incomplete"]
    token = _request_capture.set(capture)
    try:
        yield capture.data
    finally:
        with capture.lock:
            capture.active = False
            capture.data["incomplete"] = capture.sequence - len(capture.data["requests"]) - capture.data["omitted"]
        _request_capture.reset(token)


def begin_cli_turn(invocation_id: str, engine: str) -> Callable[[dict[str, Any] | None], None] | None:
    """Share the existing turn buffer; CLI identity is not a provider request ID."""
    capture = _request_capture.get()
    record = {"id": invocation_id, "engine": engine, "scope": "cli_turn",
              "outcome": "not_reported", "usage": None}
    retained = False
    if capture is not None:
        with capture.lock:
            if capture.active:
                turns = capture.data.setdefault("cliTurns", [])
                capture.data.setdefault("cliOmitted", 0)
                if len(turns) < 128:
                    turns.append(record)
                    retained = True
                else:
                    capture.data["cliOmitted"] += 1
                capture.checkpoint()

    def update(terminal: dict[str, Any] | None) -> None:
        if terminal is not None and retained and capture is not None:
            with capture.lock:
                if capture.active:
                    if "inputMessage" not in terminal:
                        if all(key in record and record[key] == value for key, value in terminal.items()):
                            return
                        record.update(terminal)
                        capture.checkpoint()
                        return
                    item = terminal["inputMessage"]
                    messages = record.setdefault("inputMessages", {"items": [], "omittedReports": 0})
                    existing = next((row for row in messages["items"]
                                     if row["messageId"] == item["messageId"]), None)
                    if existing is not None:
                        # Parallel tool reports share one model message. Missing
                        # later fields must not erase already observed input.
                        usage = {**(item["usage"] or {}), **(existing["usage"] or {})} or None
                        has_new_model = "model" in item and "model" not in existing
                        if usage == existing["usage"] and not has_new_model:
                            return
                        existing["usage"] = usage
                        if has_new_model:
                            existing.setdefault("model", item["model"])
                    elif len(messages["items"]) < 128:
                        messages["items"].append(deepcopy(item))
                    else:
                        # Count discarded reports, not unique unretained IDs.
                        messages["omittedReports"] += 1
                    capture.checkpoint()

    return update if retained else None


def _input_composition(messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None,
                       *, for_budget: bool = False, transport: str | None = None) -> dict[str, Any]:
    """Finite role aggregates of pre-transport text, not provider token allocation."""
    parts: dict[str, dict[str, Any]] = {}
    unmeasured = 0
    sources: list[dict[str, Any]] = []
    omitted_sources = 0
    unattributed_messages = 0

    def add(kind: str, text: str) -> None:
        if not text:
            return
        part = parts.setdefault(kind, {"kind": kind, "items": 0, "characters": 0, "estimatedTokens": 0})
        part["items"] += 1
        part["characters"] += len(text)
        estimate = estimate_text_tokens(text)
        if for_budget:
            # Allocation must be more conservative than the UI's chars/4
            # indicator (e.g. repeated short ASCII words tokenize much denser).
            estimate = max(estimate, (len(text.encode("utf-8")) + 1) // 2)
        part["estimatedTokens"] += estimate

    for message_index, message in enumerate(messages):
        tokens_before = sum(part["estimatedTokens"] for part in parts.values())
        media_before = unmeasured
        sources_before = len(sources)
        role = message.get("role")
        kind = role if role in {"system", "user", "assistant", "tool"} else "other"
        content = message.get("content")
        included = message.get("yunbao_input_sources", [])
        if role == "tool" and message.get("tool_call_id") and isinstance(content, str):
            included = [{"kind": "tool_result", "id": message["tool_call_id"], "characters": len(content)}]
        if not included:
            unattributed_messages += 1
        for source in included:
            if len(sources) < 128:
                item = {
                    "kind": source["kind"], "id": source["id"],
                    "characters": source["characters"], "messageIndex": message_index,
                }
                if source.get("role") is not None:
                    item["role"] = dict(source["role"])
                if source.get("components") is not None:
                    components = source["components"]
                    item["components"] = {
                        "items": [{key: part[key] for key in ("kind", "id", "characters", "truncated")}
                                  for part in components["items"][:128]],
                        "omitted": components["omitted"] + max(0, len(components["items"]) - 128),
                    }
                sources.append(item)
            else:
                omitted_sources += 1
        if isinstance(content, str):
            add(kind, content)
        elif isinstance(content, list):
            for block in content:
                if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str):
                    add(kind, block["text"])
                else:
                    unmeasured += 1
        elif content is not None:
            unmeasured += 1
        if role == "assistant" and transport == "anthropic_messages":
            # Visible text and tool arguments are counted by their canonical
            # fields. Only the signed/opaque reasoning adds new request input.
            for block in message.get("anthropic_content", []):
                if block.get("type") == "thinking":
                    add(kind, block.get("thinking", ""))
                    add(kind, block.get("signature", ""))
                elif block.get("type") == "redacted_thinking":
                    add(kind, block["data"])
        if role == 'assistant':
            for field in ('reasoning_content', 'reasoning'):
                if isinstance(message.get(field), str):
                    add(kind, message[field])
        for call in message.get("tool_calls") or []:
            function = call.get("function") or {}
            add("tool_calls", json.dumps(function, ensure_ascii=False, separators=(",", ":")))
        # Keep only the already assembled size, never attachment bodies or a
        # second context store. Compaction can reuse this for immutable User IDs
        # instead of reopening a file that may have changed since the request.
        if role == "user":
            message_tokens = (sum(part["estimatedTokens"] for part in parts.values()) - tokens_before
                              + 4 + 2000 * (unmeasured - media_before))
            for source in sources[sources_before:]:
                if source["kind"] == "message":
                    source["messageEstimatedTokens"] = message_tokens
    for tool in tools or []:
        add("tool_definitions", json.dumps(tool, ensure_ascii=False, separators=(",", ":")))
    return {
        "measurement": "text_heuristic_v1", "parts": list(parts.values()), "unmeasuredBlocks": unmeasured,
        "sources": {"items": sources, "omitted": omitted_sources, "unattributedMessages": unattributed_messages},
    }


def estimate_request_budget_tokens(messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None,
                                   *, conservative: bool = True, transport: str | None = None) -> int:
    """Conservative allocation estimate, not provider tokenizer measurement.

    Use Kimi's 2000-token media placeholder; actual resolution/provider costs
    vary. Do not tokenize base64 bytes or count opaque media as zero.
    """
    composition = _input_composition(messages, tools, for_budget=conservative, transport=transport)
    return (sum(part["estimatedTokens"] for part in composition["parts"])
            + 4 * len(messages) + 2000 * composition["unmeasuredBlocks"])


@contextmanager
def measure_model_request(
    provider: str, model: str, *, messages: list[dict[str, Any]] | None = None,
    tools: list[dict[str, Any]] | None = None, transport: str | None = None,
):
    capture = _request_capture.get()
    if capture is None or not capture.active:
        yield
        return
    record = {"id": uuid.uuid4().hex, "provider": provider, "model": model,
              "purpose": capture.purpose, "status": "completed", "attempts": []}
    with capture.lock:
        capture.sequence += 1
        record["sequence"] = capture.sequence
        capture.checkpoint()
    token = _current_request.set(record)
    try:
        # Reserve the request before counting text: cancellation can close the
        # capture while a worker counts a large input, and must count it incomplete.
        if messages is not None:
            record["inputComposition"] = _input_composition(messages, tools, transport=transport)
        yield
    except BaseException as exc:
        record["status"] = "cancelled" if isinstance(exc, asyncio.CancelledError) else "failed"
        raise
    finally:
        _current_request.reset(token)
        with capture.lock:
            if capture.active:
                if len(capture.data["requests"]) < 128:
                    capture.data["requests"].append(record)
                    capture.data["requests"].sort(key=lambda item: item["sequence"])
                else:
                    capture.data["omitted"] += 1
                capture.checkpoint()


@contextmanager
def measure_transport_attempt(transport: str):
    request = _current_request.get()
    if request is None:
        yield None
        return
    attempt = {"number": len(request["attempts"]) + 1, "transport": transport,
               "startedAt": datetime.now(timezone.utc).isoformat(),
               "status": "completed", "usage": None}
    started = time.perf_counter()
    token = _current_attempt.set(attempt)
    try:
        yield attempt
    except BaseException as exc:
        import httpx

        attempt["status"] = "cancelled" if isinstance(exc, asyncio.CancelledError) else "failed"
        attempt["errorType"] = type(exc).__name__
        phase = attempt.get("_phase", "unknown")
        if isinstance(exc, urllib.error.HTTPError):
            attempt["httpStatus"] = exc.code
            phase = "response_headers"
        elif isinstance(exc, asyncio.CancelledError):
            phase = "cancel"
        elif isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout)):
            phase = "connect"
        elif isinstance(exc, httpx.ReadTimeout) and phase == "unknown":
            phase = "response_headers"
        attempt["failurePhase"] = phase
        raise
    finally:
        _current_attempt.reset(token)
        attempt.pop("_phase", None)
        attempt["elapsedMs"] = max(0, round((time.perf_counter() - started) * 1000))
        request["attempts"].append(attempt)


def record_context_usage(data: dict[str, Any]) -> None:
    """覆盖最新输入用量；缺失／非法 usage 为未知，合法零值不丢弃。"""
    usage = normalize_request_usage(data)
    _ctx_tokens.set(usage.get("inputTokens") if usage else None)


def take_context_tokens() -> int | None:
    """读并清空（一次 route 结束时取一次；ReAct 多轮会保留最后一轮的值）。"""
    value = _ctx_tokens.get()
    _ctx_tokens.set(None)
    return value


# ── run 级暂存：_llm_chat_reply（主协程）拿到引擎返回的 context_tokens 后 stash，
#    _handle_plain_chat / _handle_plain_chat_mcp_decision 用 run_id pop 写进 state。
_run_context: dict[str, int] = {}
_run_window: dict[str, int] = {}


def stash_run_context(run_id: str, tokens: int | None) -> None:
    if not run_id:
        return
    if type(tokens) is int and tokens >= 0:
        _run_context[run_id] = tokens
    else:
        _run_context.pop(run_id, None)


def pop_run_context(run_id: str) -> int | None:
    return _run_context.pop(run_id, None)


def stash_run_window(run_id: str, window: int | None) -> None:
    """窗口在 _llm_chat_reply 内解析（那里有 ModelSpec 的 api_model/覆盖值），出口只管取。"""
    if run_id and isinstance(window, int) and window > 0:
        _run_window[run_id] = window


def pop_run_window(run_id: str) -> int | None:
    return _run_window.pop(run_id, None)


# ── 本地 token 估算（port 自云宝 TokenEstimator）：CJK ≈ 1 token/字，其余 ≈ 0.25 token/字符。
#    用途：CLI/hybrid 引擎拿不到 API usage 时的分子兜底 + compact/清空后的立即重估。
#    不追求精确——给用户「占了多少上下文」的直观感受，真精确得引各家 tokenizer，不值得。

_CJK_RANGES = (
    (0x4E00, 0x9FFF),  # CJK 统一表意
    (0x3400, 0x4DBF),  # 扩展 A
    (0x3040, 0x30FF),  # 日文假名
    (0xAC00, 0xD7AF),  # 韩文音节
)


def estimate_text_tokens(text: str) -> int:
    cjk = 0
    other = 0
    for ch in text:
        v = ord(ch)
        if any(lo <= v <= hi for lo, hi in _CJK_RANGES):
            cjk += 1
        else:
            other += 1
    return int(cjk * 1.0 + other * 0.25)


def estimate_context_tokens(texts: list[str]) -> int:
    """估算多条消息合计 token（每条 +4 结构开销，贴近真实请求体）。"""
    return sum(estimate_text_tokens(t) + 4 for t in texts if t)


# ── ② models.dev 真实规格目录（port 自云宝 ModelCatalog）。
#    缓存落 get_storage_dir()/modelsdev.json；启动时 refresh_models_dev() 异步刷新，
#    失败静默（用旧缓存/家族表兜底）。同 modelID 多 provider 窗口不同时取最大
#    （规格上限语义；中转限死的场景走 ① 手动覆盖校正）。

_MODELS_DEV_URL = "https://models.dev/api.json"
_catalog_lock = threading.Lock()
_catalog: dict[str, int] | None = None  # modelID(小写) → context 上限；None=未加载
_connection_limits: dict[tuple[str, str], dict[str, int]] = {}


def _catalog_endpoint(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme.lower()}://{parts.netloc.lower()}{parts.path.rstrip('/')}"


def _parse_connection_limits(raw: bytes) -> dict[tuple[str, str], dict[str, int]]:
    """Output limits belong to a connection, not the largest same-name model."""
    data = json.loads(raw)
    result: dict[tuple[str, str], dict[str, int]] = {}
    if not isinstance(data, dict):
        return result
    sdk_endpoints = {"openai": "https://api.openai.com/v1", "anthropic": "https://api.anthropic.com/v1"}
    for provider_id, provider in data.items():
        if not isinstance(provider, dict) or not isinstance(provider.get("models"), dict):
            continue
        for model_id, model in provider["models"].items():
            if not isinstance(model, dict) or not isinstance(model.get("limit"), dict):
                continue
            override = model.get("provider")
            endpoint = (override.get("api") if isinstance(override, dict) else None) or provider.get("api") or sdk_endpoints.get(provider_id)
            if not isinstance(endpoint, str) or not endpoint.startswith(("https://", "http://")):
                continue
            limits = {key: value for key, value in model["limit"].items()
                      if key in {"context", "input", "output"} and type(value) is int and value > 0}
            result[(_catalog_endpoint(endpoint), str(model_id).lower())] = limits
    return result


def connection_token_limits(base_url: str, api_model: str) -> dict[str, int]:
    _load_catalog()
    with _catalog_lock:
        return dict(_connection_limits.get((_catalog_endpoint(base_url), api_model.strip().lower()), {}))


def _catalog_cache_path():
    from src.storage_helper import get_storage_dir

    return get_storage_dir() / "modelsdev.json"


def _parse_models_dev(raw: bytes) -> dict[str, int]:
    data = json.loads(raw)
    table: dict[str, int] = {}
    if not isinstance(data, dict):
        return table
    for prov in data.values():
        models = prov.get("models") if isinstance(prov, dict) else None
        if not isinstance(models, dict):
            continue
        for model_id, spec in models.items():
            limit = spec.get("limit") if isinstance(spec, dict) else None
            ctx = limit.get("context") if isinstance(limit, dict) else None
            if isinstance(ctx, int) and ctx > 0:
                key = str(model_id).lower()
                table[key] = max(table.get(key, 0), ctx)
    return table


def _load_catalog() -> dict[str, int]:
    global _catalog, _connection_limits
    with _catalog_lock:
        if _catalog is not None:
            return _catalog
        try:
            raw = _catalog_cache_path().read_bytes()
            _catalog = _parse_models_dev(raw)
            _connection_limits = _parse_connection_limits(raw)
        except (OSError, ValueError, TypeError):
            _catalog = {}
            _connection_limits = {}
        return _catalog


def refresh_models_dev() -> None:
    """拉最新 models.dev 落盘并热更内存表。同步阻塞——调用方放线程（asyncio.to_thread）。"""
    global _catalog, _connection_limits
    try:
        req = urllib.request.Request(_MODELS_DEV_URL, headers={"User-Agent": "yunbao-workstation"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read()
        table = _parse_models_dev(raw)
        connection_limits = _parse_connection_limits(raw)
        if not table:
            return
        path = _catalog_cache_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        with _catalog_lock:
            _catalog = table
            _connection_limits = connection_limits
        logger.info("models.dev catalog refreshed: %d models", len(table))
    except Exception as exc:  # 离线/拉取失败——旧缓存或家族表兜底，不打扰用户
        logger.debug("models.dev refresh skipped: %s", exc)


def _catalog_window(api_model: str) -> int | None:
    if not api_model:
        return None
    return _load_catalog().get(api_model.strip().lower())


# ── ③ 内置家族兜底表。GLM 按版本精确区分（#73 官方实锤：glm-5.2=1M「Solid 1M」、
#    glm-5.1/glm-5=200K、glm-4v/4=128K）；其余家族沿用云宝兜底值。
#    按 (正则, 窗口) 有序匹配，先精确后宽泛。

_FAMILY_RULES: list[tuple[re.Pattern[str], int]] = [
    (re.compile(r"glm-?5\.2"), 1_000_000),
    (re.compile(r"glm-?5"), 200_000),
    (re.compile(r"glm|zhipu"), 200_000),
    (re.compile(r"gemini"), 1_000_000),
    (re.compile(r"deepseek"), 1_000_000),
    (re.compile(r"kimi|moonshot|k2"), 256_000),
    (re.compile(r"qwen"), 256_000),
    (re.compile(r"minimax"), 204_800),
    (re.compile(r"claude|sonnet|opus|haiku|fable"), 200_000),
    (re.compile(r"codex"), 272_000),
    (re.compile(r"gpt|o1|o3|o4"), 272_000),
]
_DEFAULT_CONTEXT_WINDOW = 128_000


def context_window_for(model_name: str) -> int:
    """按模型标识解析窗口（家族兜底层）。保留旧签名给存量调用；新代码用 resolve_context_window。"""
    low = (model_name or "").lower()
    for pattern, win in _FAMILY_RULES:
        if pattern.search(low):
            return win
    return _DEFAULT_CONTEXT_WINDOW


def resolve_context_window(*, api_model: str = "", name: str = "", override: int = 0) -> int:
    """三层解析：① 模型配置手动覆盖 → ② models.dev（按 api_model 精确查）→ ③ 家族兜底表。"""
    if isinstance(override, int) and override > 0:
        return override
    real = _catalog_window(api_model)
    if real:
        return real
    return context_window_for(f"{api_model} {name}")
