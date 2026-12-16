"""Read-only task-record source adapter over existing message and tool owners."""

from __future__ import annotations

import json
import stat
from bisect import bisect_right
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from uuid import uuid4

from pydantic import TypeAdapter

from src.attachment_context import FILE_MARKER_RE, attachment_display_name

from src.chat_message_blocks import (
    interaction_receipt_payload,
    message_prose_blocks,
    semantic_block_payload,
)
from src.task_notes import (
    TaskNoteCapturedSource as CapturedNoteSource,
    TaskNoteDiagnostics,
    TaskNoteError,
    TaskNoteId,
    TaskNoteMessageRange,
    TaskNoteSourceKey,
    TaskNoteSourceRange,
    TaskNotesDocument,
    TaskNoteToolStatistics,
    TaskNoteDocumentRead,
    TaskNoteUpdateRequest,
    TaskNoteKeyDocument,
    normalize_task_note_materials,
    utc_now,
)

from src.task_notes_evidence import (
    CapturedNoteSources, document_read_source, resolve_note_source, validate_note_references,
)
from src.task_notes_progress import requirement_states


MAX_DIAGNOSTIC_MESSAGES = 100
MAX_DIAGNOSTIC_SOURCES = 1000
MAX_DIAGNOSTIC_CHARACTERS = 200000
MAX_NOTE_ARCHIVE_BYTES = 16 * 1024 * 1024
MAX_NOTE_ARCHIVE_RECORDS = 20000
_source_id_adapter = TypeAdapter(TaskNoteId)


@dataclass
class NoteSourceArchive:
    """One read of the original archive, never written back into Runtime state."""

    messages: list[dict[str, Any]] = field(default_factory=list)
    limitations: list[str] = field(default_factory=list)


def _check_archive_message(row: Any) -> None:
    """Validate file-boundary shapes consumed by the existing source adapter."""
    if not isinstance(row, dict):
        raise ValueError("archive record is not a message")
    for key in ("id", "agent", "turnId", "executionTurnId"):
        value = row.get(key)
        if value is not None and not isinstance(value, str):
            raise ValueError("invalid message identity")
        if value and key != "agent":
            _source_id_adapter.validate_python(value)
    for key in ("contentBlocks", "toolSteps"):
        value = row.get(key)
        if value is not None and (
            not isinstance(value, list) or any(not isinstance(item, dict) for item in value)
        ):
            raise ValueError("invalid message children")
        for item in value or []:
            for name in ("id", "toolStepId", "kind", "status"):
                scalar = item.get(name)
                if scalar is not None and not isinstance(scalar, str):
                    raise ValueError("invalid block/tool identity or status")
                if scalar and name in {"id", "toolStepId"}:
                    _source_id_adapter.validate_python(scalar)
            activation = item.get("activation")
            if activation is not None and not isinstance(activation, dict):
                raise ValueError("invalid skill activation")
    for key in ("metadata", "skillActivation"):
        value = row.get(key)
        if value is not None and not isinstance(value, dict):
            raise ValueError("invalid message metadata")
    origin = (row.get("metadata") or {}).get("origin")
    if origin is not None and not isinstance(origin, dict):
        raise ValueError("invalid message origin")


def read_note_archive(
    state: dict[str, Any], message_range: TaskNoteMessageRange | None = None,
) -> NoteSourceArchive | None:
    """Read only the task's persisted workspace and current message cycle.

    The original writer appends whole snapshots, including overlaps. Its active
    workspace fallback and mkdir are intentionally not invoked by a reader.
    """
    from src.compaction import archive_dir_for_workspace

    current = state.get("messages") or []
    legacy_digests = [
        message for message in current if _is_public_compaction(message)
        and (message.get("metadata") or {}).get("origin", {}).get("historyRetained") is not True
    ]
    if not legacy_digests:
        return NoteSourceArchive()
    if message_range is not None:
        ids = {message.get("id") for message in current}
        if message_range.first_message_id in ids and message_range.last_message_id in ids:
            selected = _message_slice(current, message_range)
            if not any(_is_public_compaction(message) for message in selected):
                return None
    workspace_path = state.get("workspace_path")
    if state.get("workspace_id") and not workspace_path:
        return NoteSourceArchive(limitations=["任务所属项目路径缺失，未回退到其他项目或全局归档"])
    if workspace_path and not Path(workspace_path).is_absolute():
        raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "任务所属项目路径无效", 403)
    directory = archive_dir_for_workspace(
        str(Path(workspace_path).resolve()) if workspace_path else None,
    )
    # Only the server-owned run identity determines the filename. No text path,
    # active-project fallback, directory search, or recovery backup scanning.
    if not workspace_path:
        directory = directory.parent.resolve() / directory.name
    path = directory / f"{state['run_id']}.jsonl"
    try:
        if path.resolve() != path:
            raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "压缩归档路径超出任务来源范围", 403)
        if not stat.S_ISREG(path.stat().st_mode):
            raise TaskNoteError("STORAGE_FAILED", "压缩归档不是可读取的普通文件", 503)
        with path.open("rb") as archive:
            raw = archive.read(MAX_NOTE_ARCHIVE_BYTES + 1)
    except FileNotFoundError:
        return NoteSourceArchive(limitations=["压缩归档缺失，本次仅包含当前保留消息"])
    except OSError as exc:
        raise TaskNoteError("STORAGE_FAILED", "压缩归档读取失败，请稍后重试", 503) from exc
    if len(raw) > MAX_NOTE_ARCHIVE_BYTES or raw.count(b"\n") > MAX_NOTE_ARCHIVE_RECORDS:
        raise TaskNoteError(
            "MATERIAL_TOO_LARGE", "压缩归档超过单次读取上限，请先选择当前保留消息范围", 413,
        )
    try:
        if raw and not raw.endswith(b"\n"):
            raise ValueError("incomplete archive record")
        rows = [json.loads(line) for line in raw.splitlines()]
        for row in rows:
            _check_archive_message(row)
    except ValueError as exc:
        raise TaskNoteError(
            "STORAGE_FAILED", "压缩归档损坏或尚未写完，未将其当作空来源", 503,
        ) from exc
    if any(row.get("run_id", state["run_id"]) != state["run_id"] for row in rows):
        raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "压缩归档含其他任务来源", 403)
    messages = _expand_legacy_archive(current, rows)
    if messages is None:
        return NoteSourceArchive(limitations=["无法核对压缩归档与当前会话的连续范围，未接入旧归档"])
    limitations = ["压缩归档存在没有持久消息 ID 的内容，未伪造来源"] if any(
        not message.get("id") for message in messages
    ) else []
    return NoteSourceArchive(messages=messages, limitations=limitations)


def _expand_legacy_archive(
    current: list[dict[str, Any]], rows: list[dict[str, Any]],
) -> list[dict[str, Any]] | None:
    """Expand only each digest's summarized prefix, never its archived tail.

    The writer appends snapshots before creating a digest. Its source snapshot
    is immediately before the first snapshot containing that digest (or the
    last snapshot if it has not been archived yet). Current tail identities
    delimit the prefix, so undo cannot resurrect later archived exchanges.
    """
    root_id = current[0].get("id")
    starts = [i for i, row in enumerate(rows) if root_id and row.get("id") == root_id]
    if not starts:
        return None
    result = list(current)
    expanded: set[str] = set()
    while True:
        target = next((
            i for i, message in enumerate(result)
            if _is_public_compaction(message) and message.get("id") not in expanded
            and (message.get("metadata") or {}).get("origin", {}).get("historyRetained") is not True
        ), None)
        if target is None:
            return result
        digest_id = result[target].get("id")
        if not digest_id or target == 0:
            return None
        appearance = next((
            i for i in range(starts[0], len(rows)) if rows[i].get("id") == digest_id
        ), len(rows))
        containing_start = next((i for i in reversed(starts) if i <= appearance), None)
        candidates = [i for i in starts if i < containing_start] if appearance < len(rows) else starts
        if not candidates:
            return None
        start = candidates[-1]
        end = next((i for i in starts if i > start), len(rows))
        snapshot = rows[start:end]
        anchor = next((m.get("id") for m in result[target + 1:] if not _is_public_compaction(m)), None)
        cut = next((i for i, row in enumerate(snapshot) if anchor and row.get("id") == anchor), None)
        if cut is None or cut < target:
            return None
        prefix = snapshot[:cut]
        # Already readable prefix must agree; neither ordering nor source is
        # guessed from message text. Current versions remain authoritative.
        if [m.get("id") for m in prefix[:target]] != [m.get("id") for m in result[:target]]:
            return None
        result = [*result[:target], *prefix[target:], *result[target:]]
        expanded.add(digest_id)


def _messages_with_archive(
    state: dict[str, Any], archive: NoteSourceArchive | None,
) -> list[dict[str, Any]]:
    retained = list(state.get("messages") or [])
    if archive is None or not archive.messages:
        return retained
    # First appearance determines source order; later snapshots update the same
    # identity, and the current persisted snapshot wins over archived versions.
    by_id = {message["id"]: message for message in archive.messages if message.get("id")}
    for message in retained:
        if message.get("id"):
            by_id[message["id"]] = message
    return [*by_id.values(), *(message for message in retained if not message.get("id"))]


def _message_slice(
    messages: list[dict[str, Any]], message_range: TaskNoteMessageRange,
) -> list[dict[str, Any]]:
    ids = [message.get("id") for message in messages]
    try:
        start = ids.index(message_range.first_message_id)
        end = ids.index(message_range.last_message_id)
    except ValueError as exc:
        raise TaskNoteError("SOURCE_NOT_FOUND", "所选消息已不可定位", 404) from exc
    if end < start:
        raise TaskNoteError("INVALID_INPUT", "消息范围顺序无效")
    return messages[start:end + 1]


def _public_message_metadata(message: dict[str, Any]) -> dict[str, Any]:
    data = deepcopy({key: message[key] for key in (
        "time", "timestamp", "turnId", "executionTurnId", "runtimeEngine",
    ) if key in message})
    origin = (message.get("metadata") or {}).get("origin")
    if isinstance(origin, dict):
        data["metadata"] = {"origin": deepcopy({
            key: origin[key] for key in (
                "kind", "trigger", "tokensBefore", "tokensAfter",
            ) if key in origin
        })}
    return data


def _public_model_requests(measured: dict[str, Any]) -> dict[str, Any]:
    """Read the original HTTP measurement, never expose request/response bodies."""
    requests = []
    for request in measured["requests"]:
        data = {key: request[key] for key in (
            "id", "sequence", "provider", "model", "purpose", "status",
        )}
        composition = request.get("inputComposition")
        if composition is not None:
            data["inputComposition"] = {
                "measurement": composition["measurement"],
                "unmeasuredBlocks": composition["unmeasuredBlocks"],
                "parts": [{key: part[key] for key in (
                    "kind", "items", "characters", "estimatedTokens",
                )} for part in composition["parts"]],
            }
            if composition.get("sources") is not None:
                sources = composition["sources"]
                public_sources = []
                for item in sources["items"]:
                    public_source = {key: item[key] for key in (
                        "kind", "id", "characters", "messageIndex",
                    )}
                    if "messageEstimatedTokens" in item:
                        public_source["messageEstimatedTokens"] = item["messageEstimatedTokens"]
                    if item.get("role") is not None:
                        public_source["role"] = {key: item["role"][key] for key in (
                            "executionAgentId", "expertId", "definitionUpdatedAt",
                        )}
                    if item.get("components") is not None:
                        components = item["components"]
                        public_source["components"] = {
                            "items": [{key: part[key] for key in ("kind", "id", "characters", "truncated")}
                                      for part in components["items"]],
                            "omitted": components["omitted"],
                        }
                    public_sources.append(public_source)
                data["inputComposition"]["sources"] = {
                    "items": public_sources,
                    "omitted": sources["omitted"],
                    "unattributedMessages": sources["unattributedMessages"],
                }
        attempts = []
        for attempt in request["attempts"]:
            public = {key: attempt[key] for key in (
                "number", "transport", "startedAt", "elapsedMs", "status", "httpStatus",
                "errorType", "failurePhase", "retryReason",
            ) if key in attempt}
            usage = attempt["usage"]
            public["usage"] = {key: usage[key] for key in (
                "format", "inputTokens", "outputTokens", "cacheReadTokens",
                "cacheWriteTokens", "reasoningTokens",
                "inputTextTokens", "inputImageTokens", "outputTextTokens", "outputImageTokens",
            ) if key in usage} if usage is not None else None
            for key in ("providerResponseHeaders", "providerResponseIds", "providerError"):
                if key in attempt:
                    public[key] = deepcopy(attempt[key])
            if "toolStream" in attempt:
                stream = attempt["toolStream"]
                public["toolStream"] = {key: stream[key] for key in (
                    "fragmentCount", "omittedFragments", "finishReason", "complete",
                )}
                public["toolStream"]["evidence"] = {
                    key: stream["evidence"][key] for key in ("status", "characters", "retainedCharacters")
                }
            attempts.append(public)
        if "toolExecutorInputs" in request:
            data["toolExecutorInputs"] = {key: request["toolExecutorInputs"][key]
                                         for key in ("status", "characters", "retainedCharacters")}
        requests.append({**data, "attempts": attempts})
    public = {
        "requests": requests, "omitted": measured["omitted"],
        "incomplete": measured["incomplete"],
    }
    if "cliTurns" in measured:
        public["cliTurns"] = [{
            **{key: turn[key] for key in ("id", "engine", "scope", "outcome", "limitation") if key in turn},
            "usage": {key: turn["usage"][key] for key in (
                "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "reasoningTokens",
            ) if key in turn["usage"]} if turn["usage"] is not None else None,
            **({"inputMessages": {
                "items": [{
                    **{key: item[key] for key in ("messageId", "model") if key in item},
                    "usage": {key: item["usage"][key] for key in (
                        "inputTokens", "cacheReadTokens", "cacheWriteTokens",
                    ) if key in item["usage"]} if item["usage"] is not None else None,
                } for item in turn["inputMessages"]["items"]],
                "omittedReports": turn["inputMessages"]["omittedReports"],
            }} if "inputMessages" in turn else {}),
            **({"modelUsage": {
                "scope": turn["modelUsage"]["scope"],
                "items": [{"model": item["model"], "usage": {
                    key: item["usage"][key] for key in (
                        "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens",
                    ) if key in item["usage"]
                } if item["usage"] is not None else None} for item in turn["modelUsage"]["items"]],
                "omittedModels": turn["modelUsage"]["omittedModels"],
            }} if "modelUsage" in turn else {}),
        } for turn in measured["cliTurns"]]
        public["cliOmitted"] = measured.get("cliOmitted", 0)
    return deepcopy(public)


def _is_public_compaction(message: dict[str, Any]) -> bool:
    origin = (message.get("metadata") or {}).get("origin") or {}
    return (
        message.get("agent") == "System"
        and origin.get("kind") == "compaction_summary"
    )


def note_range_options(
    state: dict[str, Any], *, before_message_id: str | None = None,
    include_archive: bool = False,
) -> dict[str, Any]:
    """Bounded readable choices, not another transcript or a generation call."""
    archive = read_note_archive(state) if include_archive else None
    messages = _messages_with_archive(state, archive)
    public = [message for message in messages if (
        message.get("agent") not in {"System", "Supervisor", "Orchestrator"}
        or _is_public_compaction(message)
    )]
    limitations = list(archive.limitations) if archive is not None else []
    if any(not message.get("id") for message in public):
        limitations.append("部分旧内容没有可定位身份，不能作为范围起止")
    choices = [message for message in public if message.get("id")]
    end = len(choices)
    if before_message_id is not None:
        try:
            end = next(i for i, message in enumerate(choices) if message["id"] == before_message_id)
        except StopIteration as exc:
            raise TaskNoteError("SOURCE_NOT_FOUND", "范围来源已变化，请重新读取并选择", 404) from exc
    start = max(0, end - 50)
    items = []
    compactions = sum(_is_public_compaction(message) for message in choices[:start])
    for position in range(start, end):
        message = choices[position]
        if _is_public_compaction(message):
            compactions += 1
            preview = f"第 {compactions} 次压缩"
        else:
            # Only canonical prose, never private thinking or tool result dumps.
            parts = []
            remaining = 240
            for block in message_prose_blocks(message):
                text = str(block.get("text") or "")[:remaining]
                if text:
                    parts.append(text)
                    remaining -= len(text)
                if remaining <= 0:
                    break
            preview = " ".join(parts)[:240] or "工具、附件或事件记录（无正文预览）"
        timestamp = message.get("time") or message.get("timestamp")
        items.append({
            "message_id": message["id"], "position": position,
            "role": message.get("agent") or "未知角色",
            "time": timestamp if isinstance(timestamp, str) else None,
            "preview": preview,
        })
    has_archive = any(_is_public_compaction(message) for message in state.get("messages") or [])
    if has_archive and not include_archive:
        limitations.append("仅列出当前保留对话；可另行读取压缩前记录，缺失来源无法补造")
    return {
        "run_id": state["run_id"], "captured_at": utc_now(), "items": items,
        "total": len(choices), "before_message_id": choices[start]["id"] if start else None,
        "has_archive": has_archive, "include_archive": include_archive,
        "limitations": list(dict.fromkeys(limitations)),
    }


def _public_skill(activation: dict[str, Any]) -> dict[str, Any]:
    return deepcopy({key: activation[key] for key in (
        "id", "name", "args", "source",
    ) if key in activation})


def _public_tool(step: dict[str, Any], *, include_result: bool = False) -> dict[str, Any]:
    result = step.get("result")
    if isinstance(result, dict) and result.get("status") == "withheld":
        from src.tool_result import tool_step_for_transport
        return deepcopy(tool_step_for_transport(step))
    data = deepcopy({key: step[key] for key in (
        "id", "kind", "tool", "status", "title", "arguments", "detail",
        "fileDiff", "verificationReport", "diffSummary", "truncated", "executionTiming", "skillRead",
        "mcpResult",
    ) if key in step})
    if isinstance(step.get("result"), dict):
        data["result"] = deepcopy({key: value for key, value in step["result"].items()
                                   if key != "text" or include_result})
    return data


def source_text(value: Any) -> str:
    """Visible values with real newlines, so exact multiline excerpts resolve."""
    if isinstance(value, dict):
        return "\n".join(f"{key}: {source_text(item)}" for key, item in value.items())
    if isinstance(value, list):
        return "\n".join(source_text(item) for item in value)
    return str(value) if value is not None else ""


def _tool_source_limitations(step: dict[str, Any], *, include_result: bool = False) -> list[str]:
    result = step.get("result")
    if isinstance(result, dict):
        if result.get("status") == "withheld":
            return ["含敏感标记，未保留工具返回正文；这不是通用密钥检测保证"]
        limits = ["保存的是本次工具返回文本，不保证工具自身未截断或后台进程已结束"]
        if result.get("status") == "truncated":
            limits.append("工具返回文本超出保留上限，只保留前 64000 字符")
        if not include_result:
            limits.append("本视图只含预览，已保留的工具正文需按需读取")
        return limits
    if step.get("truncated"):
        return ["原工具输出已截断，只能查看实际保留部分"]
    if step.get("detail") and step.get("status") in {"completed", "failed", "cancelled"}:
        return ["原工具 detail 保存结果预览，不能据此声称完整原始输出已保留"]
    return []


def capture_note_sources(
    state: dict[str, Any], message_range: TaskNoteMessageRange | None = None,
    *, document: TaskNotesDocument | None = None,
    entry_ids: set[str] | None = None,
    annotations: tuple[dict[str, Any], ...] | list[dict[str, Any]] = (),
    archive: NoteSourceArchive | None = None,
    include_tool_results: bool = False,
    include_model_requests: bool = False,
) -> CapturedNoteSources:
    """Capture retained messages without making block:0 a global identity.

    Callers provide persisted state. Live blocks without a real message ID are
    not given a synthetic message owner; their absence is stated explicitly.
    """
    messages = _messages_with_archive(state, archive)
    if message_range is not None:
        messages = _message_slice(messages, message_range)
    captured = _capture_note_sources(
        state, messages, include_live=message_range is None,
        document=document, entry_ids=entry_ids, annotations=annotations, archive=archive,
        include_tool_results=include_tool_results,
        include_model_requests=include_model_requests,
    )
    if include_model_requests:
        _deduplicate_model_requests(captured.sources)
    if document:
        # Historical file sources are already authorized snapshots in this
        # record, not fresh filesystem reads. Model input selects required keys.
        captured.sources.extend(document_read_source(read) for check in document.checks for read in check.document_reads)
    if message_range is None:
        current_reference: dict[str, Any] = {}
        if "agent_goal" in state:
            goal = state["agent_goal"]
            current_reference["agent_goal"] = None if goal is None else {
                key: deepcopy(goal[key]) for key in ("title", "progress", "done")
                if key in goal
            }
        if "agent_todos" in state:
            current_reference["agent_todos"] = [
                {key: deepcopy(todo[key]) for key in ("id", "content", "status")
                 if key in todo}
                for todo in state["agent_todos"]
            ]
        captured.current_reference = current_reference or None
    return captured


def _document_segments(
    text: str, anchors: tuple[str, ...] = (), prior_reads: tuple[TaskNoteDocumentRead, ...] = (),
) -> tuple[list[dict[str, Any]], int, list[str]]:
    lines = text.splitlines(keepends=True)
    if len(text) <= 8000:
        return ([{"first_line": 1, "last_line": len(lines), "text": text}] if text else []), len(lines), []
    # A previous unknown may explicitly point to this partially read plan.
    # Re-read the file through its existing owner, then spend this check's
    # same budget on the gap. Exact unchanged passages are coverage only,
    # never proof of a stable document version or of having understood it.
    covered = set()
    for read in prior_reads:
        for part in read.segments:
            if "".join(lines[part.first_line - 1:part.last_line]) == part.text:
                covered.update(range(part.first_line - 1, part.last_line))
    if covered and len(covered) < len(lines):
        segments: list[dict[str, Any]] = []
        size = 0
        for index, line in enumerate(lines):
            if index in covered:
                continue
            adjacent = bool(segments) and segments[-1]["last_line"] == index
            if size + len(line) > 8000 or not adjacent and len(segments) == 6:
                break
            if adjacent:
                segments[-1]["last_line"] = index + 1
                segments[-1]["text"] += line
            else:
                segments.append({"first_line": index + 1, "last_line": index + 1, "text": line})
            size += len(line)
        return segments, len(lines), [
            "上次同范围检查的缺失信息引用了此文档；本次优先补读此前未纳入或原行已变化的正文。"
            "旧读取仍为历史依据，不是已理解／已验证游标；本次仅证明新选入的行，未合并声称全文或历史版本已核验。",
            *(["剩余正文超过本次选材上限，仍有未读取部分。"]
              if len(covered) + sum(part["last_line"] - part["first_line"] + 1 for part in segments) < len(lines) else []),
        ]
    # Preserve complete lines at both ends. Do not silently keep only the old
    # opening of a long plan and lose the recent changes at the end.
    head, tail = [], []
    size = 0
    for line in lines:
        if size + len(line) > 4000:
            break
        head.append(line)
        size += len(line)
    size = 0
    for line in reversed(lines[len(head):]):
        if size + len(line) > 4000:
            break
        tail.append(line)
        size += len(line)
    segments = []
    if head:
        segments.append({"first_line": 1, "last_line": len(head), "text": "".join(head)})
    if tail:
        segments.append({"first_line": len(lines) - len(tail) + 1, "last_line": len(lines), "text": "".join(reversed(tail))})
    anchors = tuple(dict.fromkeys(item.strip() for item in anchors if len(item.strip()) >= 4))
    matches = [(item, text.find(item), text.rfind(item)) for item in anchors]
    found = [item for item in matches if item[1] >= 0]
    missing = len(matches) - len(found)
    limits = [f"有 {missing} 条关联文字未定位到原文，不用近似匹配推定约定或版本失效。"] if missing else []
    if not found:
        return segments, len(lines), [*limits, "本次仅选入文件首尾的完整行，中间部分未选入；不能据此断言未见约定已遗失。" if segments else "单行超过选材上限，未选入正文，无法核对文档约定。"]

    # Reserve both ends, then spend the same 8000-character budget on literal
    # registered passages and their surrounding lines. Matching selects text;
    # it never establishes which instruction or document version is effective.
    offsets, offset = [], 0
    selected: set[int] = set()
    for line in lines:
        offsets.append(offset)
        offset += len(line)
    for indices in (range(len(lines)), range(len(lines) - 1, -1, -1)):
        size = 0
        for index in indices:
            if size + len(lines[index]) > 1000:
                break
            selected.add(index)
            size += len(lines[index])

    def ranges(indices: set[int]) -> list[tuple[int, int]]:
        result = []
        for index in sorted(indices):
            if result and result[-1][1] == index:
                result[-1] = (result[-1][0], index + 1)
            else:
                result.append((index, index + 1))
        return result

    omitted = 0
    for anchor, first, last in found:
        for position in dict.fromkeys((first, last)):
            start = bisect_right(offsets, position) - 1
            end = bisect_right(offsets, position + len(anchor) - 1)
            window = set(range(start, end))
            size = sum(len(lines[index]) for index in window)
            for distance in range(1, 4):
                for index in (start - distance, end - 1 + distance):
                    if 0 <= index < len(lines) and size + len(lines[index]) <= 1500:
                        window.add(index)
                        size += len(lines[index])
            combined = selected | window
            if sum(len(lines[index]) for index in combined) <= 8000 and len(ranges(combined)) <= 6:
                selected = combined
            else:
                omitted += 1
    segments = [{"first_line": start + 1, "last_line": end, "text": "".join(lines[start:end])}
                for start, end in ranges(selected)]
    limits.append("本次按关联约定、用途及决定中的原文匹配选取相关完整行；未选入部分仍未知，匹配不证明约定或版本有效。")
    if omitted:
        limits.append(f"另有 {omitted} 处相关原文因行长度或选材上限未选入；未将缺口判断为遗忘。")
    return segments, len(lines), limits


def _document_anchors(item: TaskNoteKeyDocument, document: TaskNotesDocument, request: TaskNoteUpdateRequest) -> tuple[str, ...]:
    entry_ids = {ref.entry_id for ref in item.requirement_refs}
    if request.entry_ids is not None:
        entry_ids &= set(request.entry_ids)
    statements = []
    related = {(ref.entry_id, ref.requirement_id, ref.revision) for ref in item.requirement_refs if ref.entry_id in entry_ids}
    for entry in document.entries:
        if entry.id not in entry_ids:
            continue
        pinned = {(ref.requirement_id, ref.revision) for ref in item.requirement_refs if ref.entry_id == entry.id}
        latest = {requirement.id: requirement for requirement in entry.requirements if requirement.id}
        for requirement in entry.requirements:
            if ((requirement.id, requirement.revision) in pinned
                    or requirement.state == "confirmed" and (requirement.id is None or latest[requirement.id] is requirement)):
                statements.append(requirement)
                if requirement.id:
                    related.add((entry.id, requirement.id, requirement.revision))
                statements.extend(value for value in (
                    requirement.applicability.detail if requirement.applicability else None,
                    requirement.change_reason,
                ) if value)
    # Follow only explicit confirmed replacement edges, including changes
    # recorded in another entry. A local check never pulls an unselected entry.
    while True:
        replacements = [(entry, requirement) for entry in document.entries
                        if request.entry_ids is None or entry.id in request.entry_ids
                        for requirement in entry.requirements if requirement.state == "confirmed" and requirement.replaces
                        and (requirement.replaces.entry_id, requirement.replaces.requirement_id, requirement.replaces.revision) in related
                        and (entry.id, requirement.id, requirement.revision) not in related]
        if not replacements:
            break
        for entry, requirement in replacements:
            related.add((entry.id, requirement.id, requirement.revision))
            statements.append(requirement)
            statements.extend(value for value in (
                requirement.applicability.detail if requirement.applicability else None,
                requirement.change_reason,
            ) if value)
    statements.extend(value for value in (item.purpose, item.version) if value)
    for ref in item.decision_refs:
        node = next(node for node in document.evolution.nodes if node.id == ref.node_id)
        report = next(report for report in node.reports if report.created_revision == ref.report_revision)
        statements.extend(value for value in (report.instruction, report.choice) if value)
    return tuple(dict.fromkeys([*(value.text for value in statements), item.title]))


def capture_check_documents(
    captured: CapturedNoteSources, document: TaskNotesDocument | None,
    request: TaskNoteUpdateRequest,
) -> CapturedNoteSources:
    """Read registered or explicitly attached MD via the original run/file owner."""
    from src.run_history import get_run_record
    from src.workspace import resolve_run_workspace_path, read_file, WorkspaceError

    documents = {}
    source_keys = {item.key.model_dump_json() for item in captured.sources
                   if item.key.kind in {"message", "block", "tool", "interaction"}}
    focus_entries = {entry.id for entry in document.entries if entry.evolution_target == request.focus} if request.focus and document else set()
    for summary in document.evolution.summaries if document and document.evolution else []:
        for item in summary.documents:
            # A newer registered interpretation replaces the choice, not the
            # older saved text. No URL fetching, file discovery or path guessing.
            documents.pop(item.location, None)
            documents[item.location] = item
    # Attachment markers are owned by the original composer/context format,
    # not guessed from prose, tool output or nested task-note materials. A local
    # entry/focus check still needs the existing explicit document relationship.
    if request.entry_ids is None and request.focus is None:
        for source in captured.sources:
            if source.key.kind not in {"message", "native_user"} or source.data.get("agent") != "User":
                continue
            attachments = ([item["path"] for item in source.data.get("attachments", [])]
                           if source.key.kind == "native_user" else source.data.get("file_attachments", []))
            for location in attachments:
                if location in documents:
                    continue
                documents[location] = TaskNoteKeyDocument(
                    title=attachment_display_name(Path(location)), location=location,
                    purpose={"text": "用户附入的参考文档，不代表全文已获确认。", "basis": "source",
                             "sources": [{"key": source.key, "excerpt": location}]},
                )
    if not documents:
        return captured
    selected = []
    for item in documents.values():
        if "://" in item.location or Path(item.location).suffix.lower() != ".md":
            continue
        if request.entry_ids is not None and not any(ref.entry_id in request.entry_ids for ref in item.requirement_refs):
            continue
        if request.focus and request.focus not in item.decision_refs and not any(ref.entry_id in focus_entries for ref in item.requirement_refs):
            continue
        if request.range and not any(ref.key.model_dump_json() in source_keys for statement in (item.purpose, item.version) if statement for ref in statement.sources):
            continue
        selected.append(item)
    limitations = list(captured.source_range.limitations)
    if not selected:
        limitations.append("本次范围没有可回读的已登记 MD 文档；未扫描项目或把路径摘录当成原文。")
        return captured.model_copy(update={"source_range": captured.source_range.model_copy(update={"coverage": "partial", "limitations": limitations})})
    if len(selected) > 3:
        # Goal/acceptance state belongs to the saved requirements, not to the
        # latest handoff or a filename. Prioritize only explicit current links;
        # selection does not approve the file's content or resolve its version.
        requirements = {(entry.id, item.id, item.revision): item for entry in document.entries
                        for item in entry.requirements} if document else {}
        comparison_refs = {
            (row["ref"]["entry_id"], row["ref"]["requirement_id"], row["ref"]["revision"])
            for row in requirement_states(document.entries) if row["status"] == "confirmed" and row["ref"]
            and requirements[(row["ref"]["entry_id"], row["ref"]["requirement_id"], row["ref"]["revision"])].purpose
            in {"goal", "acceptance"}
        } if document else set()
        ranked = sorted(reversed(selected), key=lambda item: not any(
            (ref.entry_id, ref.requirement_id, ref.revision) in comparison_refs for ref in item.requirement_refs
        ))
        paths = {item.location for item in ranked[:3]}
        omitted = [item.location for item in selected if item.location not in paths]
        selected = [item for item in selected if item.location in paths]
        limitations.append(
            f"本次最多回读 3 份相关 MD，优先与有效目标／验收有明确关联的文档，同类再按最近登记或附入选择；"
            f"另有 {len(omitted)} 份未读取：{'、'.join(omitted)}。选材优先不表示文件内容已获确认。"
        )
    same_scope = [check for check in document.checks if (
        check.range == request.range and check.entry_ids == request.entry_ids and check.focus == request.focus
    )] if document else []
    missing_refs = {ref.key.model_dump_json() for unknown in same_scope[-1].unknowns for ref in unknown.sources
                    if ref.key.kind == "file"} if same_scope else set()
    gap_paths = {read.key.path for check in same_scope for read in check.document_reads
                 if read.key.model_dump_json() in missing_refs and read.status == "read"
                 and sum(part.last_line - part.first_line + 1 for part in read.segments) < read.total_lines}
    document_id = document.id if document else f"notes-{uuid4().hex}"
    reads = []
    try:
        record = get_run_record(captured.run_id)
        if not record or not str(record.get("workspace_id") or "").strip():
            raise WorkspaceError("任务缺少持久项目归属，未回退到当前项目。")
        root = str(resolve_run_workspace_path(captured.run_id))
    except OSError as exc:
        root, root_issue = None, str(exc)
    for item in selected:
        key = {"kind": "file", "run_id": captured.run_id, "document_id": document_id,
               "request_id": request.request_id, "path": item.location}
        boundary = ["仅表示本次读取的文件片段；当前文件不证明历史版本，文件改写也不表示目标变更已获确认。"]
        try:
            if root is None:
                raise PermissionError(root_issue)
            text = read_file(item.location, workspace_path=root)
        except (OSError, ValueError) as exc:
            read = TaskNoteDocumentRead(key=key, title=item.title, captured_at=utc_now(), status="unavailable",
                                        segments=[], limitations=[*boundary, f"文档未读取：{exc}"])
        else:
            anchors = _document_anchors(item, document, request) if document else (item.title,)
            prior_reads = tuple(read for check in same_scope for read in check.document_reads
                                if read.key.path == item.location and read.status == "read") if item.location in gap_paths else ()
            segments, total, omitted = _document_segments(text, anchors, prior_reads)
            if "\ufffd" in text:
                omitted.append("原 UTF-8 读取结果含替换字符，精确原文核对受限。")
            read = TaskNoteDocumentRead(key=key, title=item.title, captured_at=utc_now(), status="read",
                                        total_lines=total, segments=segments, limitations=[*boundary, *omitted])
        reads.append(read)
    limitations.append("本次文件只表示读取时的选材，未核定历史版本或文件变更授权。")
    if any(read.status == "unavailable" or sum(part.last_line - part.first_line + 1 for part in read.segments) != read.total_lines for read in reads):
        limitations.append("部分文档未读或正文仅选入部分行；缺失部分保持未知。")
    return captured.model_copy(update={
        "sources": [*captured.sources, *(document_read_source(read) for read in reads)],
        "document_reads": reads,
        "document_id": document_id,
        "source_range": captured.source_range.model_copy(update={"coverage": "partial", "limitations": limitations}),
    })


def _capture_note_sources(
    state: dict[str, Any], messages: list[dict[str, Any]], *, include_live: bool,
    include_model_requests: bool = False,
    include_tool_results: bool = False,
    document: TaskNotesDocument | None = None,
    entry_ids: set[str] | None = None,
    annotations: tuple[dict[str, Any], ...] | list[dict[str, Any]] = (),
    archive: NoteSourceArchive | None = None,
) -> CapturedNoteSources:
    run_id = state["run_id"]
    limitations = list(archive.limitations) if archive is not None else []
    retained_ids = {message.get("id") for message in state.get("messages") or []}

    messages = [
        message for message in messages
        if message.get("agent") not in {"System", "Supervisor", "Orchestrator"}
        or _is_public_compaction(message)
    ]
    sources: list[CapturedNoteSource] = []
    for message in messages:
        source_start = len(sources)
        message_id = message.get("id")
        if not message_id:
            limitations.append("存在没有持久消息 ID 的旧内容，未伪造来源")
            continue
        root = {"run_id": run_id, "message_id": message_id}
        public_metadata = _public_message_metadata(message)
        if _is_public_compaction(message):
            # The public boundary is a fact; the generated digest is not an
            # original transcript or permission to expose other System text.
            sources.append(CapturedNoteSource(
                key={"kind": "message", **root},
                text="上下文压缩\n" + source_text(public_metadata["metadata"]["origin"]),
                data={"agent": "System", **public_metadata},
                limitations=["压缩前后用量来自原会话估算，不是逐请求实测 token"],
            ))
            if archive is None:
                limitations.append("压缩归档尚未读取，本次仅包含当前保留消息")
            if message_id not in retained_ids:
                sources[-1].data["source_location"] = "compaction_archive"
            continue
        prose = "\n".join(
            str(block.get("text") or "") for block in message_prose_blocks(message)
        )
        raw_tools = message.get("toolSteps") or []
        tools = {
            str(item["id"]): item for item in raw_tools
            if isinstance(item, dict) and item.get("id")
        }
        if any(not isinstance(item, dict) or not item.get("id") for item in raw_tools):
            limitations.append("存在没有持久工具 ID 的旧内容，未计入可定位调用")
        block_kinds = {block.get("kind") for block in message.get("contentBlocks") or []}
        legacy: dict[str, Any] = {}
        if message.get("skillActivation") and "skill" not in block_kinds:
            legacy["skill"] = _public_skill(message["skillActivation"])
        for kind in ("todo-receipt", "verification", "diff", "subtask", "background-job"):
            if kind not in block_kinds:
                payload = semantic_block_payload(message, kind=kind)
                if payload is not None:
                    legacy[kind] = deepcopy(payload)
        for interaction in ("plan", "question"):
            receipt = interaction_receipt_payload(message, interaction=interaction)
            if receipt is None:
                continue
            if "interaction-receipt" not in block_kinds:
                legacy[interaction] = deepcopy(receipt)
            interaction_id = receipt.get("questionId" if interaction == "question" else "toolCallId")
            if interaction_id:
                sources.append(CapturedNoteSource(
                    key={"kind": "interaction", "run_id": run_id,
                         "interaction_id": interaction_id},
                    text=source_text(receipt), data=deepcopy(receipt), limitations=[],
                ))
        if tools and not message.get("turnId"):
            linked_tools = {
                str(block["toolStepId"])
                for block in message.get("contentBlocks") or []
                if block.get("id") and block.get("kind") == "tool"
                and block.get("toolStepId")
            }
            unlinked_tools = [
                _public_tool(step, include_result=include_tool_results) for tool_id, step in tools.items()
                if tool_id not in linked_tools
            ]
            if unlinked_tools:
                legacy["tools"] = unlinked_tools
        message_data = {
            "agent": message.get("agent", ""),
            **public_metadata,
            "filesChanged": deepcopy(message.get("filesChanged") or []),
            "legacy_evidence": legacy,
        }
        material_texts = []
        if message.get("agent") == "User":
            attachments = list(dict.fromkeys(
                match.group(1).strip() for match in FILE_MARKER_RE.finditer(prose)
                if "://" not in match.group(1) and Path(match.group(1).strip()).suffix.lower() == ".md"
            ))
            if attachments:
                message_data["file_attachments"] = attachments
            corrections = []
            experience_uses = []
            for material in normalize_task_note_materials(message.get("task_note_materials")):
                if material["kind"] != "experience":
                    continue
                experience = material["experience"]
                correction = experience.get("correction")
                if correction is not None:
                    corrections.append({"material_id": experience["selection_id"],
                                        "context": experience["context"], **correction})
                    material_texts.append(experience["text"])
                if material.get("use") is not None:
                    experience_uses.append({
                        "material_id": experience["selection_id"], "context": experience["context"],
                        **({"reference": experience["reference"]} if "reference" in experience else {}),
                        "purpose": material["use"]["purpose"], "title": experience["content"]["title"],
                    })
                    material_texts.extend([material["use"]["text"], experience["text"]])
            if corrections:
                message_data["task_note_corrections"] = corrections
            if experience_uses:
                message_data["task_note_experience_uses"] = experience_uses
        if include_model_requests and message.get("modelRequests") is not None:
            message_data["modelRequests"] = _public_model_requests(message["modelRequests"])
        sources.append(CapturedNoteSource(
            key={"kind": "message", **root},
            text="\n".join(part for part in (
                prose, source_text(legacy), source_text(message_data["filesChanged"]),
                *material_texts,
            ) if part),
            data=message_data,
            limitations=list(dict.fromkeys(
                item for step in legacy.get("tools", [])
                for item in _tool_source_limitations(step, include_result=include_tool_results)
            )),
        ))
        if "modelRequests" in message_data:
            sources[-1].limitations.append(
                "请求计量仅覆盖原消息已保存的调用或 CLI 回合；未返回、容量省略和未知用量不能补零，不能据此计算完整费用"
            )
        for block in message.get("contentBlocks") or []:
            if block.get("kind") in {"thinking", "system"}:
                continue
            if not block.get("id"):
                limitations.append("存在没有持久 block ID 的内容，使用消息出处")
                continue
            data = deepcopy({key: block[key] for key in (
                "kind", "text", "lifecycle", "seq", "payload", "interaction",
                "toolStepId", "items",
            ) if key in block})
            if message.get("turnId"):
                data["turnId"] = message["turnId"]
            if block.get("kind") == "skill" and block.get("activation"):
                data["activation"] = _public_skill(block["activation"])
            step = tools.get(str(block.get("toolStepId") or ""))
            if step:
                data["tool"] = _public_tool(step, include_result=include_tool_results)
            text = str(data.get("text") or "")
            if not text:
                text = source_text(data)
            missing = _tool_source_limitations(step, include_result=include_tool_results) if step else []
            if block.get("kind") == "tool" and not step:
                missing.append("未保留此工具块的调用／结果数据，不能由卡片收尾推定成功")
            sources.append(CapturedNoteSource(
                key={"kind": "block", **root, "block_id": block["id"]},
                text=text, data=data, limitations=missing,
            ))
        turn_id = message.get("turnId")
        if turn_id:
            for tool_id, step in tools.items():
                data = _public_tool(step, include_result=include_tool_results)
                sources.append(CapturedNoteSource(
                    key={"kind": "tool", "run_id": run_id,
                         "turn_id": turn_id, "tool_id": tool_id},
                    text=source_text(data),
                    data={**data, **({"executionTurnId": message["executionTurnId"]}
                                    if message.get("executionTurnId") else {})},
                    limitations=_tool_source_limitations(step, include_result=include_tool_results),
                ))
        if message_id not in retained_ids:
            for source in sources[source_start:]:
                source.data["source_location"] = "compaction_archive"
    stream = state.get("assistant_stream") or {}
    if include_model_requests and include_live and state.get("pending_model_requests"):
        limitations.append("当前请求计量尚未封存到消息；本次不将它推挂到最近消息，请在封存后刷新")
    sealed_turns = {message.get("turnId") for message in messages}
    # Locate by display segment; keep the execution identity for work counting.
    turn_id = stream.get("segment_id") or stream.get("turn_id")
    if include_live and turn_id and turn_id not in sealed_turns:
        for step in state.get("pending_tool_steps") or []:
            if not step.get("id"):
                limitations.append("存在没有持久工具 ID 的旧内容，未计入可定位调用")
                continue
            data = _public_tool(step, include_result=include_tool_results)
            sources.append(CapturedNoteSource(
                key={"kind": "tool", "run_id": run_id,
                     "turn_id": turn_id, "tool_id": step["id"]},
                text=source_text(data),
                data={**data, **({"executionTurnId": stream["turn_id"]}
                                if stream.get("segment_id") and stream.get("turn_id") else {})},
                limitations=_tool_source_limitations(step, include_result=include_tool_results),
            ))
    if include_live and stream.get("blocks") and turn_id not in sealed_turns:
        limitations.append("当前回答尚未封存为可定位消息；保留可关联工具，不编造正文出处")
    if include_live and any(state.get(key) for key in (
        "agent_goal", "agent_todos", "question_card", "approval_required",
        "pending_subtasks", "bg_jobs", "verification_report", "diff_summary",
        "changed_files",
    )):
        limitations.append(
            "本次来源按消息／工具／回执定位；当前状态中的目标、待办等未作为独立历史来源捕获"
        )
    if document is not None:
        if document.run_id != run_id:
            raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "记录不属于当前任务", 403)
        for entry in document.entries:
            if entry_ids is not None and entry.id not in entry_ids:
                continue
            data = entry.model_dump(mode="json")
            sources.append(CapturedNoteSource(
                key={"kind": "entry", "run_id": run_id,
                     "document_id": document.id, "entry_id": entry.id},
                text=source_text(data), data=data, limitations=[],
            ))
    for annotation in annotations:
        if annotation.get("run_id") != run_id:
            raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "评论不属于当前任务", 403)
        data = {key: annotation[key] for key in ("quote", "comment", "status")}
        sources.append(CapturedNoteSource(
            key={"kind": "annotation", "annotation_id": annotation["id"]},
            text=source_text(data), data=data, limitations=[],
        ))
    if any(source.limitations for source in sources):
        limitations.append("部分来源有保留或计量限制，详见对应来源说明")
    # Match the same-key source resolver: the last retained representation wins,
    # while the original identity order remains. No inferred turn or total count.
    compactions = {}
    for source in sources:
        if source.key.kind == "message" and source.data.get("agent") == "System" and (
            source.data.get("metadata", {}).get("origin", {}).get("kind") == "compaction_summary"
        ):
            time = source.data.get("time", source.data.get("timestamp"))
            compactions[source.key.message_id] = {
                "key": source.key, "time": time if isinstance(time, str) else None,
                "turn_id": source.data.get("turnId"),
            }
    return CapturedNoteSources(
        run_id=run_id,
        source_range=TaskNoteSourceRange(
            captured_at=utc_now(),
            first_message_id=messages[0].get("id") if messages else None,
            last_message_id=messages[-1].get("id") if messages else None,
            coverage="partial" if limitations else "retained_scope",
            limitations=list(dict.fromkeys(limitations)),
            compactions=list(compactions.values()),
        ), sources=sources,
    )


def bounded_note_source(source: CapturedNoteSource) -> CapturedNoteSource:
    """One response bound for retained Runtime and product evidence alike."""
    if len(source.model_dump_json()) > MAX_DIAGNOSTIC_CHARACTERS:
        raise TaskNoteError(
            "MATERIAL_TOO_LARGE", "单个来源过大，请选择更小的来源；未截断证据", 413,
        )
    return source


def capture_note_source(
    state: dict[str, Any], key: TaskNoteSourceKey,
    *, archive: NoteSourceArchive | None = None,
) -> CapturedNoteSource | None:
    """Exact evidence lookup, not a diagnostic window or a replay into chat."""
    if key.kind not in {"message", "block", "tool", "interaction"}:
        raise TaskNoteError("INVALID_INPUT", "此入口只读取消息、块、工具和交互来源")
    if key.run_id != state["run_id"]:
        raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "来源不属于当前任务", 403)
    messages = _messages_with_archive(state, archive)
    if key.kind in {"message", "block"}:
        messages = [m for m in messages if m.get("id") == key.message_id]
    elif key.kind == "tool":
        messages = [m for m in messages if m.get("turnId") == key.turn_id]
    else:
        messages = [m for m in messages if any(
            (interaction_receipt_payload(m, interaction=kind) or {}).get(
                "questionId" if kind == "question" else "toolCallId"
            )
            == key.interaction_id for kind in ("plan", "question")
        )]
    captured = _capture_note_sources(
        state, messages, include_live=key.kind == "tool", archive=archive,
        include_model_requests=True,
        include_tool_results=True,
    )
    source = resolve_note_source(key, captured)
    if source is not None:
        if archive is not None:
            source.limitations = list(dict.fromkeys([
                *source.limitations, *archive.limitations,
            ]))
        return bounded_note_source(source)
    return source


def _tool_statistics(captured: CapturedNoteSources) -> TaskNoteToolStatistics:
    # Block and tool are two ways to locate one call. They are not two calls.
    # Without a real turn, preserve message-local identity rather than inventing it.
    calls: dict[tuple[str | int, ...], str] = {}
    tool_sources = []
    for source in captured.sources:
        key, data = source.key, source.data
        if key.kind == "tool":
            tool_sources.append(source)
        elif (
            key.kind == "block" and data.get("kind") == "tool"
            and data.get("toolStepId")
        ):
            scope = (
                ("turn", data["turnId"]) if data.get("turnId")
                else ("message", key.message_id)
            )
            step = data.get("tool") or {}
            calls[(*scope, data["toolStepId"])] = step.get("status") or "unknown"
        elif key.kind == "message":
            for step in (data.get("legacy_evidence") or {}).get("tools", []):
                calls[("message", key.message_id, step["id"])] = (
                    step.get("status") or "unknown"
                )
    # The actual step is authoritative over a disclosure block's lifecycle.
    for source in tool_sources:
        calls[("turn", source.key.turn_id, source.key.tool_id)] = (
            source.data.get("status") or "unknown"
        )
    # Core can reuse a call ID after resuming the same invocation/context.
    # Match the runtime projection's model-run scope as well as the execution.
    from src.task_notes_evidence import source_tool_result

    native_receipts = []
    for source in captured.sources:
        if source.key.kind != "native_message":
            continue
        key, message = source.key, source.data["message"]
        scope = (key.execution_id, key.invocation_id, key.context_id, source.data.get("native_run_id", ""))
        if message["role"] == "assistant":
            for part in message.get("content", []):
                if isinstance(part, dict) and part.get("type") == "toolCall":
                    calls[(*scope, part["id"])] = "unknown"
        result = source_tool_result(source)
        if result:
            identity = (*scope, message["toolCallId"]) if message["role"] == "toolResult" else (*scope, key.sequence)
            native_receipts.append((identity, result["status"]))
    calls.update(native_receipts)
    counts = dict.fromkeys((
        "completed", "failed", "cancelled", "awaiting", "running", "rejected",
        "unknown",
    ), 0)
    for status in calls.values():
        counts[status if status in counts else "unknown"] += 1
    terminal = counts["completed"] + counts["failed"]
    return TaskNoteToolStatistics(
        total=len(calls), **counts,
        failure_rate=counts["failed"] / terminal if terminal else None,
    )


def _deduplicate_model_requests(sources: list[CapturedNoteSource]) -> None:
    # A request can survive on more than one historical message representation.
    # Keep the last retained owner without modifying the original evidence.
    seen_requests: set[str] = set()
    seen_cli_turns: set[str] = set()
    seen_turns: set[str] = set()
    for source in reversed(sources):
        measured = source.data.get("modelRequests")
        if measured is None:
            continue
        requests = []
        for request in measured["requests"]:
            if request["id"] not in seen_requests:
                requests.append(request)
                seen_requests.add(request["id"])
        measured["requests"] = requests
        if "cliTurns" in measured:
            cli_turns = []
            for cli_turn in measured["cliTurns"]:
                if cli_turn["id"] not in seen_cli_turns:
                    cli_turns.append(cli_turn)
                    seen_cli_turns.add(cli_turn["id"])
            measured["cliTurns"] = cli_turns
        turn = source.data.get("turnId")
        if turn and turn in seen_turns:
            measured["omitted"] = measured["incomplete"] = 0
            if "cliOmitted" in measured:
                measured["cliOmitted"] = 0
        if turn:
            seen_turns.add(turn)
        if (not requests and not measured["omitted"] and not measured["incomplete"]
                and not measured.get("cliTurns") and not measured.get("cliOmitted")):
            del source.data["modelRequests"]


def capture_note_diagnostics(
    state: dict[str, Any], message_range: TaskNoteMessageRange | None = None,
    *, archive: NoteSourceArchive | None = None, recent_messages: int | None = None,
) -> TaskNoteDiagnostics:
    """One bounded projection; archive I/O is explicit at the product boundary."""
    messages = _messages_with_archive(state, archive)
    if message_range is not None:
        messages = _message_slice(messages, message_range)
        if len(messages) > MAX_DIAGNOSTIC_MESSAGES:
            raise TaskNoteError(
                "MATERIAL_TOO_LARGE", "诊断范围超过 100 条消息，请缩小范围", 413,
            )
    message_limit = recent_messages if recent_messages is not None else MAX_DIAGNOSTIC_MESSAGES
    windowed = len(messages) > message_limit
    captured = _capture_note_sources(
        state, messages[-message_limit:],
        include_live=message_range is None, archive=archive,
        include_model_requests=True,
    )
    _deduplicate_model_requests(captured.sources)
    if windowed:
        captured.source_range.coverage = "partial"
        captured.source_range.limitations.append(f"本次仅读取最近 {message_limit} 条保留消息及当前可关联工具")
    if (
        len(captured.sources) > MAX_DIAGNOSTIC_SOURCES
        or len(captured.model_dump_json()) > MAX_DIAGNOSTIC_CHARACTERS
    ):
        raise TaskNoteError(
            "MATERIAL_TOO_LARGE", "诊断来源过大，请缩小消息范围；未截断证据", 413,
        )
    has_tool_timing = any(
        step.get("executionTiming")
        for source in captured.sources
        for step in (
            [source.data] if source.key.kind == "tool"
            else [source.data.get("tool") or {}] if source.key.kind == "block"
            else (source.data.get("legacy_evidence") or {}).get("tools", [])
        )
    )
    has_request_usage = any(
        attempt["usage"] is not None
        for source in captured.sources
        for request in (source.data.get("modelRequests") or {}).get("requests", [])
        for attempt in request["attempts"]
    )
    has_input_composition = any(
        request.get("inputComposition") is not None
        for source in captured.sources
        for request in (source.data.get("modelRequests") or {}).get("requests", [])
    )
    return TaskNoteDiagnostics(
        run_id=captured.run_id, source_range=captured.source_range,
        sources=captured.sources, tool_statistics=_tool_statistics(captured),
        availability={
            "tool_duration": "partial" if has_tool_timing else "unavailable",
            "request_usage": "partial" if has_request_usage else "unavailable",
            "context_composition": "partial" if has_input_composition else "unavailable",
            "skill_usage": "explicit_only",
        },
    )
