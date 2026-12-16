"""Explicit read-only transport to the bundled original Mission/Core reader.

The existing task index selects identity; the original SDK owns its archives.
This does not start a model/owner, submit commands or create Clutch state.
"""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from typing import Any

from src.run_history import get_run_runtime
from src.storage_helper import get_storage_dir


class PragmaSourceError(RuntimeError):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code


def _reader_paths() -> tuple[Path, Path, Path]:
    raw = os.environ.get("YUNBAO_PRAGMA_BUNDLE", "")
    if not raw or not Path(raw).is_absolute():
        raise PragmaSourceError(
            503, "PRAGMA_SOURCE_UNAVAILABLE",
            "未配置准确的专家团运行包；未改用开发目录或其他引擎。",
        )
    bundle = Path(raw).resolve()
    node, reader = bundle / "bin/node", bundle / "host/read-source.mjs"
    if not node.is_file() or not os.access(node, os.X_OK) or not reader.is_file():
        raise PragmaSourceError(
            503, "PRAGMA_SOURCE_UNAVAILABLE",
            "专家团运行包的 Node 或来源读取入口缺失；未从 PATH 补用。",
        )
    raw_home = os.environ.get("YUNBAO_PRAGMA_HOME")
    if raw_home is not None and (not raw_home or not Path(raw_home).is_absolute()):
        raise PragmaSourceError(
            503, "PRAGMA_SOURCE_UNAVAILABLE", "专家团档案目录必须是准确的绝对路径。",
        )
    home = Path(raw_home).resolve() if raw_home is not None else get_storage_dir() / "pragma"
    return node, reader, home


async def read_current_source(
    run_id: str, invocation_id: str | None = None,
    *, execution_id: str | None = None, before_cursor: str | None = None, page_limit: int = 5,
) -> dict[str, Any]:
    query = {**native_source_target(invocation_id, execution_id), "pageLimit": page_limit}
    if before_cursor is not None:
        query["beforeCursor"] = before_cursor
    return await _read_original_record(run_id, query, "source")


def native_source_target(invocation_id: str | None, execution_id: str | None) -> dict[str, Any]:
    """A member read is one exact call, never the Session's current execution."""
    if invocation_id is None and execution_id is None:
        return {"scope": {"kind": "root"}}
    if not invocation_id or not invocation_id.strip() or not execution_id or not execution_id.strip():
        raise PragmaSourceError(
            400, "PRAGMA_MEMBER_TARGET_INVALID",
            "成员读取必须同时指定原执行和调用；未改读最新成员。",
        )
    return {"scope": {"kind": "invocation", "invocationId": invocation_id}, "executionId": execution_id}


async def read_task_operation(run_id: str, request_id: str, *, wait: bool = False) -> dict[str, Any]:
    """Read the SDK's durable receipt even after its ordinary Host has exited."""
    query: dict[str, Any] = {"operationRequestId": request_id}
    if wait:
        query["waitForOperation"] = True
    return await _read_original_record(run_id, query, "operation")


async def read_prepared_definition(
    run_id: str, *, execution_id: str, interaction_id: str, ref: str,
    offset: int = 0, limit_chars: int = 20000,
) -> dict[str, Any]:
    """Explicit original-candidate page; does not run or recover the task."""
    return await _read_original_record(run_id, {"preparedDefinition": {
        "executionId": execution_id, "interactionId": interaction_id,
        "ref": ref, "offset": offset, "limitChars": limit_chars,
    }}, "definition")


async def read_skill_source(run_id: str, *, execution_id: str, invocation_id: str, sequence: int) -> dict[str, Any]:
    """Original successful receipt selects its accepted native capability file."""
    return await _read_original_record(run_id, {"skillSource": {
        "executionId": execution_id, "invocationId": invocation_id, "sequence": sequence,
    }}, "file")


async def prepare_task_continuation(run_id: str, command: dict[str, Any]) -> dict[str, Any]:
    """Internal original-binding read; never returned as public chat source."""
    return await _read_original_record(run_id, {"continuation": {
        "requestId": command["requestId"], "executionId": command["target"]["executionId"],
        "prompt": command["payload"]["input"]["prompt"],
        **({"attachments": command["payload"]["input"]["attachments"]}
           if "attachments" in command["payload"]["input"] else {}),
        **({"responseMaxChars": command["payload"]["input"]["responseMaxChars"]}
           if "responseMaxChars" in command["payload"]["input"] else {}),
    }}, "continuation")


async def prepare_task_human_response(run_id: str, command: dict[str, Any]) -> dict[str, Any]:
    """Read an exact saved checkpoint or the original response receipt; no recovery."""
    return await _read_original_record(run_id, {"humanResponse": {
        "requestId": command["requestId"], **command["target"], "response": command["payload"]["response"],
    }}, "humanResponse")


async def _native_identity(run_id: str) -> dict[str, Any]:
    try:
        identity = await asyncio.to_thread(get_run_runtime, run_id)
    except LookupError as error:
        raise PragmaSourceError(404, "TASK_NOT_FOUND", str(error)) from error
    except ValueError as error:
        raise PragmaSourceError(409, "RUN_RUNTIME_MISMATCH", str(error)) from error
    if identity["runtime"] != "pragma":
        raise PragmaSourceError(
            409, "RUN_RUNTIME_MISMATCH", "此任务不是专家团原生任务，未改变原执行者。",
        )
    return identity


async def _read_original_record(
    run_id: str, query: dict[str, Any], result_key: str,
) -> dict[str, Any]:
    identity = await _native_identity(run_id)
    node, reader, home = _reader_paths()
    request = {
        "record": {"run_id": run_id, "runtime_ref": identity["runtime_ref"]},
        "pragmaHome": str(home), **query,
    }
    return await call_packaged_source(node, reader, request, result_key)


async def call_packaged_source(
    node: Path, reader: Path, request: dict[str, Any], result_key: str,
) -> dict[str, Any]:
    """One-shot bundled SDK transport, also used by explicit Project operations.

    No background process, credentials, PATH fallback or independent store.
    """
    env = {key: os.environ[key] for key in ("HOME", "TMPDIR", "LANG", "LC_ALL", "SYSTEMROOT") if key in os.environ}
    env["PATH"] = ""
    try:
        process = await asyncio.create_subprocess_exec(
            str(node), str(reader), cwd=str(reader.parent.parent), env=env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError as error:
        raise PragmaSourceError(503, "PRAGMA_SOURCE_UNAVAILABLE", str(error)) from error
    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(json.dumps(request, ensure_ascii=False).encode()), 30,
        )
    except (TimeoutError, asyncio.CancelledError) as error:
        if process.returncode is None:
            process.kill()
        await process.wait()
        if isinstance(error, asyncio.CancelledError):
            raise
        raise PragmaSourceError(
            504, "PRAGMA_SOURCE_READ_TIMEOUT",
            "原生操作未及时返回；未停止或重启任务。写入结果需核对原请求，不应另建副本。",
        ) from error
    try:
        result = json.loads(stdout)
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise PragmaSourceError(
            502, "PRAGMA_SOURCE_TRANSPORT_FAILED",
            f"来源读取器未返回有效响应：{stderr.decode(errors='replace').strip()}",
        ) from error
    if not isinstance(result, dict):
        raise PragmaSourceError(
            502, "PRAGMA_SOURCE_TRANSPORT_FAILED", "来源读取器返回了无效结构。",
        )
    error = result.get("error")
    if isinstance(error, dict):
        if (
            type(error.get("status")) is not int
            or not 400 <= error["status"] <= 599
            or not isinstance(error.get("code"), str)
            or not isinstance(error.get("message"), str)
        ):
            raise PragmaSourceError(
                502, "PRAGMA_SOURCE_TRANSPORT_FAILED", "来源读取器返回了无效错误结构。",
            )
        raise PragmaSourceError(error["status"], error["code"], error["message"])
    if process.returncode != 0 or not isinstance(result.get(result_key), dict):
        raise PragmaSourceError(
            502, "PRAGMA_SOURCE_TRANSPORT_FAILED",
            f"来源读取器未完成：{stderr.decode(errors='replace').strip()}",
        )
    return result[result_key]
