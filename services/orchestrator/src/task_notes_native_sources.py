"""Read-only task-record evidence over the existing Pragma root source reader.

No Classic State, private member reads, task recovery or independent archive.
The SDK owns message order and cursors; keys retain its exact source identity.
"""

from __future__ import annotations

from collections import deque
from datetime import datetime
from typing import Any

from src.pragma_source import PragmaSourceError
from src.pragma_task_host import read_runtime_source
from src.task_notes import (
    NativeInteractionSourceKey,
    NativeMessageSourceKey,
    NativeUserSourceKey,
    TaskNoteCapturedSource,
    TaskNoteDiagnostics,
    TaskNoteError,
    TaskNoteSourceRange,
    TaskNotesDocument,
    utc_now,
)
from src.task_notes_evidence import CapturedNoteSources, resolve_note_source
from src.task_notes_sources import (
    MAX_DIAGNOSTIC_CHARACTERS,
    MAX_DIAGNOSTIC_SOURCES,
    bounded_note_source,
    source_text,
    _tool_statistics,
)

NativeNoteKey = NativeMessageSourceKey | NativeUserSourceKey | NativeInteractionSourceKey


async def capture_native_note_sources(
    run_id: str, mission_id: str, document: TaskNotesDocument | None, entry_ids: set[str],
) -> CapturedNoteSources:
    """Capture the SDK's bounded root history inside the existing note operation."""
    try:
        page = await read_runtime_source(run_id, page_limit=20)
    except PragmaSourceError as error:
        raise TaskNoteError(error.code, str(error), error.status) from error
    captured = capture_native_note_page(run_id, page, mission_id=mission_id)
    if not page.get("historyPage"):
        raise TaskNoteError("SOURCE_NOT_FOUND", "原生历史暂不可读取，原记录保留；未借用模型输入", 404)
    if document is not None:
        if document.run_id != run_id:
            raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "记录不属于当前任务", 403)
        for entry in document.entries:
            if entry.id in entry_ids:
                data = entry.model_dump(mode="json")
                captured.sources.append(TaskNoteCapturedSource(
                    key={"kind": "entry", "run_id": run_id, "document_id": document.id, "entry_id": entry.id},
                    text=source_text(data), data=data, limitations=[],
                ))
    return captured


def _public_message(message: dict[str, Any]) -> dict[str, Any] | None:
    """Same root visibility as pragmaRuntimeDecoder, with no thinking input."""
    role = message["role"]
    if role == "user" or (role == "custom" and message.get("display") is False):
        return None
    fields = {
        "assistant": ("stopReason", "errorMessage"),
        "toolResult": ("toolCallId", "toolName", "isError"),
        "custom": (),
        "compactionSummary": ("summary",),
        "branchSummary": ("summary",),
        "bashExecution": ("command", "output", "exitCode", "cancelled"),
    }
    if role not in fields:
        raise TaskNoteError("SOURCE_INVALID", "原生消息类型未适配；未忽略未知来源", 502)
    public = {name: message[name] for name in ("role", "timestamp", *fields[role]) if name in message}
    content = message.get("content")
    if isinstance(content, str):
        public["content"] = content
    elif isinstance(content, list):
        public["content"] = [
            {"type": "text", "text": part["text"]} if part["type"] == "text" else
            {name: part[name] for name in ("type", "id", "name", "arguments") if name in part}
            for part in content if part["type"] in {"text", "toolCall"}
        ]
    if role == "assistant" and not public.get("content") and not public.get("errorMessage"):
        return None
    return public


def capture_native_note_page(
    run_id: str, page: dict[str, Any], *, mission_id: str | None = None,
    recent_sources: int | None = None,
) -> CapturedNoteSources:
    """Capture one SDK history page, never promote injected input to User."""
    if page["runId"] != run_id or page["scope"] != {"kind": "root"} or (
        mission_id is not None and page["missionId"] != mission_id
    ):
        raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "原生来源不属于此任务的公开读取范围", 403)
    limits = ["仅包含根调用公开文本、工具调用与真实用户请求；未读取成员私有上下文、思考正文或图片内容。"]
    history = page.get("historyPage")
    partial = not history or not history["complete"] or history["nextBeforeCursor"] is not None
    if not history:
        limits.append("原生历史分页不可用；未借用当前模型输入补造任务记录。")
    elif history["nextBeforeCursor"] is not None:
        limits.append("此页之前还有历史执行，本次未包含。")
    for issue in page["issues"]:
        limits.append(issue["message"])
        partial = True
    sources: list[TaskNoteCapturedSource] = []
    for turn in history["turns"] if history else []:
        execution = turn["execution"]
        scope = {"run_id": run_id, "mission_id": page["missionId"], "execution_id": execution["executionId"]}
        users: list[TaskNoteCapturedSource] = []
        messages: list[TaskNoteCapturedSource] = []
        human: list[TaskNoteCapturedSource] = []
        for user in turn["acceptedUsers"]:
            data = {"agent": "User", "time": user["time"]}
            text = user["text"]
            if "attachments" in user:
                data["attachments"] = user["attachments"]
                text += "\n\n附件（原请求记录，不是文件正文）：\n" + source_text(user["attachments"])
            users.append(TaskNoteCapturedSource(
                key=NativeUserSourceKey(kind="native_user", **scope, message_id=user["messageId"]),
                text=text, data=data, limitations=[],
            ))
        for invocation in turn["histories"]:
            if invocation["invocationId"] != execution["rootInvocationId"]:
                continue
            for record in invocation["messages"]:
                if "parentSessionId" in record.get("source", {}):
                    continue
                message = _public_message(record["message"])
                if message is None:
                    continue
                data = {"kind": "native-message", "message": message,
                        "agent": "Assistant" if message["role"] == "assistant" else "Runtime"}
                if "runId" in record:
                    data["native_run_id"] = record["runId"]
                messages.append(TaskNoteCapturedSource(
                    key=NativeMessageSourceKey(kind="native_message", **scope,
                        invocation_id=invocation["invocationId"], context_id=invocation["contextId"], sequence=record["sequence"]),
                    text=source_text(message), data=data,
                    limitations=["消息或工具回执不等于任务已完成；仅证明该来源实际保留的内容。"],
                ))
        for receipt in turn["interactionReceipts"]:
            request = receipt["request"]
            if request["missionId"] != scope["mission_id"] or request["executionId"] != scope["execution_id"]:
                raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "人工回执不属于此任务执行", 403)
            # Origin.task and prepared authoring contents are not global record
            # input. The retained request/response remain distinct from User.
            data = {"kind": "native-interaction", "request": request["interaction"],
                    "response": receipt["response"], "time": receipt["time"]}
            human.append(TaskNoteCapturedSource(
                key=NativeInteractionSourceKey(kind="native_interaction", **scope,
                    interaction_id=request["interactionId"], sequence=receipt["sequence"]),
                text=source_text(data), data=data,
                limitations=["这是原人工请求与回应；批准操作不表示验收任务或产物。"],
            ))
        # Use the same merge as pragmaRuntimeDecoder: preserve Core sequence,
        # keep the initial enqueue first, insert human events by their own time.
        # Mission receipt sequences are not comparable to Core message cursors.
        users.sort(key=lambda source: datetime.fromisoformat(source.data["time"]).timestamp())
        if users:
            sources.append(users[0])
        pending = deque(sorted(users[1:] + human,
            key=lambda source: datetime.fromisoformat(source.data["time"]).timestamp()))
        for message in sorted(messages, key=lambda source: source.key.sequence):
            timestamp = message.data["message"].get("timestamp")
            while pending and timestamp is not None and datetime.fromisoformat(pending[0].data["time"]).timestamp() * 1000 <= timestamp:
                sources.append(pending.popleft())
            sources.append(message)
        sources.extend(pending)
    if recent_sources is not None and len(sources) > recent_sources:
        sources = sources[-recent_sources:]
        partial = True
        limits.append(f"本次仅读取最近 {recent_sources} 条公开来源位置（含真实用户请求和人工回执），不是完整执行历史。")
    captured = CapturedNoteSources(run_id=run_id, sources=sources, source_range=TaskNoteSourceRange(
        captured_at=utc_now(), first_message_id=None, last_message_id=None,
        coverage="partial" if partial else "retained_scope", limitations=limits,
    ))
    if len(sources) > MAX_DIAGNOSTIC_SOURCES or len(captured.model_dump_json()) > MAX_DIAGNOSTIC_CHARACTERS:
        raise TaskNoteError("MATERIAL_TOO_LARGE", "原生来源超出单次读取范围；未截断证据", 413)
    return captured


async def capture_native_note_diagnostics(run_id: str, mission_id: str, recent_sources: int = 100) -> TaskNoteDiagnostics:
    try:
        page = await read_runtime_source(run_id, page_limit=20)
    except PragmaSourceError as error:
        raise TaskNoteError(error.code, str(error), error.status) from error
    captured = capture_native_note_page(run_id, page, mission_id=mission_id, recent_sources=recent_sources)
    if not page.get("historyPage"):
        raise TaskNoteError("SOURCE_NOT_FOUND", "原生历史暂不可读取，未用当前模型输入生成诊断", 404)
    captured.source_range.limitations.append("本次未读取请求计量、调用耗时和模型输入组成；未知不按零计算。")
    return TaskNoteDiagnostics(
        run_id=run_id, source_range=captured.source_range, sources=captured.sources,
        tool_statistics=_tool_statistics(captured),
        availability={"tool_duration": "unavailable", "request_usage": "unavailable",
                      "context_composition": "unavailable", "skill_usage": "explicit_only"},
    )


async def read_native_note_source(run_id: str, key: NativeNoteKey) -> TaskNoteCapturedSource:
    """Locate one saved reference through original root cursors, read-only."""
    if key.run_id != run_id:
        raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "来源不属于当前任务", 403)
    cursor = None
    seen_cursors: set[str] = set()
    while True:
        try:
            page = await read_runtime_source(run_id, page_limit=20, before_cursor=cursor)
        except PragmaSourceError as error:
            raise TaskNoteError(error.code, str(error), error.status) from error
        if page["runId"] != run_id or page["missionId"] != key.mission_id or page["scope"] != {"kind": "root"}:
            raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "原生来源不属于所引用的任务", 403)
        history = page.get("historyPage")
        if not history:
            raise TaskNoteError("SOURCE_NOT_FOUND", "原生历史不可读取；未借用当前执行", 404)
        turns = [turn for turn in history["turns"] if turn["execution"]["executionId"] == key.execution_id]
        if turns:
            # A single saved reference has the existing single-source budget,
            # not the combined size of every unrelated message in its execution.
            turns = [{**turn,
                "acceptedUsers": [user for user in turn["acceptedUsers"]
                    if key.kind == "native_user" and user["messageId"] == key.message_id],
                "histories": [{**invocation, "messages": [record for record in invocation["messages"]
                    if record["sequence"] == key.sequence]}
                    for invocation in turn["histories"] if key.kind == "native_message"
                    and invocation["invocationId"] == key.invocation_id and invocation["contextId"] == key.context_id],
                "interactionReceipts": [receipt for receipt in turn["interactionReceipts"]
                    if key.kind == "native_interaction" and receipt["sequence"] == key.sequence
                    and receipt["request"]["interactionId"] == key.interaction_id],
            } for turn in turns]
            captured = capture_native_note_page(run_id, {**page, "historyPage": {**history, "turns": turns}}, mission_id=key.mission_id)
            source = resolve_note_source(key, captured)
            if source is not None:
                return bounded_note_source(source)
            raise TaskNoteError("SOURCE_NOT_FOUND", "原引用不在该执行的公开记录中；未借用其他消息或成员", 404)
        cursor = history["nextBeforeCursor"]
        if cursor is None:
            raise TaskNoteError("SOURCE_NOT_FOUND", "原执行已不可定位；保存摘录不代替原始证据", 404)
        if cursor in seen_cursors:
            raise TaskNoteError("SOURCE_INVALID", "原生历史游标未前进；读取已停止", 502)
        seen_cursors.add(cursor)
