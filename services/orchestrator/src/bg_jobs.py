"""Background shell jobs owned by a single Chat run."""

from __future__ import annotations

import asyncio
import contextvars
import logging
import os
import subprocess
import threading
import time
import uuid
from collections import deque
from collections.abc import Callable
from typing import Any, Literal

from src.shell_result import shell_failure_line
from src.subprocess_isolation import stop_owned_process

logger = logging.getLogger(__name__)

BgJobStatus = Literal["running", "done", "failed", "killed", "lost"]
BgJobsNotifier = Callable[[str, list[dict[str, Any]], dict[str, Any] | None], None]

_MAX_OUTPUT_CHARS = 80_000
_RING_LINES = 500

_bg_context: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "bg_job_context", default=None
)
_jobs_by_run: dict[str, dict[str, "BgJob"]] = {}
_jobs_lock = threading.Lock()
_accepting_jobs = True
_notifier: BgJobsNotifier | None = None


def bind_bg_job_context(
    ctx: dict[str, Any],
) -> contextvars.Token[dict[str, Any] | None]:
    return _bg_context.set(ctx)


def release_bg_job_context(token: contextvars.Token[dict[str, Any] | None]) -> None:
    _bg_context.reset(token)


def get_bg_job_context() -> dict[str, Any] | None:
    return _bg_context.get()


def set_bg_jobs_notifier(notifier: BgJobsNotifier | None) -> None:
    """Bind the application persistence sink, independent of window lifetime."""
    global _notifier
    _notifier = notifier


def resume_job_admission() -> None:
    global _accepting_jobs
    with _jobs_lock:
        _accepting_jobs = True


def close_job_admission() -> list[tuple[str, str]]:
    """No launch or adoption can cross the shutdown snapshot."""
    global _accepting_jobs
    with _jobs_lock:
        _accepting_jobs = False
        return [
            (run_id, job_id)
            for run_id, jobs in _jobs_by_run.items()
            for job_id, job in jobs.items()
            if job.status == "running" or (job._thread and job._thread.is_alive())
        ]


def bind_job_owner(checkpoint: Callable[[str], None]) -> None:
    loop = asyncio.get_running_loop()
    resume_job_admission()
    # The registry is read on delivery, after any concurrent terminal callback.
    set_bg_jobs_notifier(
        lambda run_id, _jobs, _finished: loop.call_soon_threadsafe(checkpoint, run_id)
    )


async def shutdown_job_owner(checkpoint: Callable[[str], None]) -> None:
    try:
        owned = close_job_admission()
        results = await asyncio.gather(
            *(asyncio.to_thread(kill_job, run_id, job_id) for run_id, job_id in owned),
            return_exceptions=True,
        )
        for (run_id, job_id), result in zip(owned, results, strict=True):
            if isinstance(result, BaseException):
                logger.error("Unable to drain background job %s/%s: %s", run_id, job_id, result)
        # A reader may have set its terminal status just before its callback.
        for run_id in dict.fromkeys(run_id for run_id, _ in owned):
            checkpoint(run_id)
        await asyncio.sleep(0)
    finally:
        set_bg_jobs_notifier(None)


class BgJob:
    def __init__(
        self, run_id: str, job_id: str, command: str, cwd: str,
        *, started_at: float | None = None, tool_source: dict[str, str] | None = None,
    ) -> None:
        self.run_id = run_id
        self.job_id = job_id
        self.command = command
        self.cwd = cwd
        self.tool_source = tool_source
        self.status: BgJobStatus = "running"
        self._buffer: deque[str] = deque()
        self._buffer_chars = 0
        self._output_offset = 0
        self._failure_diagnostic: str | None = None
        self._output_lock = threading.Lock()
        self.exit_code: int | None = None
        self.started_at = time.time() if started_at is None else started_at
        self.finished_at: float | None = None
        self._proc: subprocess.Popen[str] | None = None
        self._process_group_id: int | None = None
        self._thread: threading.Thread | None = None
        self._reader_done = threading.Event()
        self._lifecycle_lock = threading.Lock()

    def finish(self, exit_code: int, *, killed: bool = False) -> None:
        """Caller holds _lifecycle_lock after the process has actually exited."""
        self.exit_code = exit_code
        with self._output_lock:
            failed = exit_code != 0 or self._failure_diagnostic is not None
        self.status = "killed" if killed else (
            "failed" if failed else "done"
        )
        self.finished_at = time.time()

    def append_output(self, value: str) -> None:
        if not value:
            return
        with self._output_lock:
            if self._failure_diagnostic is None:
                diagnostic = shell_failure_line(value)
                if diagnostic is not None:
                    self._failure_diagnostic = diagnostic[:512]
            for line in value.splitlines(keepends=True):
                self._buffer.append(line)
                self._buffer_chars += len(line)
                while len(self._buffer) > _RING_LINES or self._buffer_chars > _MAX_OUTPUT_CHARS:
                    first = self._buffer.popleft()
                    if len(self._buffer) >= _RING_LINES:
                        removed = first
                    else:
                        excess = self._buffer_chars - _MAX_OUTPUT_CHARS
                        removed = first[:excess]
                        if excess < len(first):
                            self._buffer.appendleft(first[excess:])
                    self._buffer_chars -= len(removed)
                    self._output_offset += len(removed.encode("utf-8"))

    def get_output(self) -> str:
        with self._output_lock:
            return "".join(self._buffer)

    def title_snippet(self) -> str:
        command = self.command.strip()
        return command[:60] + ("…" if len(command) > 60 else "")

    def to_dict(self) -> dict[str, Any]:
        with self._output_lock:
            output = "".join(self._buffer)
            offset = self._output_offset
            diagnostic = self._failure_diagnostic
        return {
            "id": self.job_id,
            "command": self.command,
            "title": self.title_snippet(),
            "status": self.status,
            "output": output,
            "output_offset": offset,
            **({"toolSource": self.tool_source} if self.tool_source else {}),
            **({"failure_diagnostic": diagnostic} if diagnostic else {}),
            "exit_code": self.exit_code,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
        }


def _notify_run(run_id: str, *, finished: dict[str, Any] | None = None) -> None:
    notifier = _notifier
    if notifier:
        notifier(run_id, list_jobs(run_id), finished)


def _reader_thread(job: BgJob, reader_done: threading.Event | None = None) -> None:
    proc = job._proc
    if proc is None or proc.stdout is None:
        return
    try:
        if reader_done is not None:
            # An adopted foreground process already has a stdout reader.
            # Only monitor its completion; never compete for the same pipe.
            reader_done.wait()
        else:
            for line in proc.stdout:
                if job.status == "killed":
                    break
                job.append_output(line)
                _notify_run(job.run_id)
    finally:
        # Release Stop before taking the lifecycle lock. It must preserve the
        # last output without joining a reader waiting on that same lock.
        job._reader_done.set()
        try:
            exit_code = proc.wait()
        except OSError:
            logger.exception("Unable to read exit receipt for %s/%s", job.run_id, job.job_id)
            exit_code = None
        with job._lifecycle_lock:
            if job.status != "running":
                return
            if exit_code is None:
                job.status = "lost"
            else:
                job.finish(exit_code)
        _notify_run(job.run_id, finished=job.to_dict())


def adopt_process(
    run_id: str,
    command: str,
    cwd: str,
    proc: subprocess.Popen[str],
    initial_output: str,
    reader_done: threading.Event,
    *,
    process_group_id: int | None,
    started_at: float,
    tool_source: dict[str, str] | None = None,
) -> BgJob:
    """Move a running foreground subprocess into the per-run registry."""
    job_id = f"bg_{uuid.uuid4().hex[:8]}"
    job = BgJob(run_id, job_id, command.strip(), cwd, started_at=started_at, tool_source=tool_source)
    job._proc = proc
    job._process_group_id = process_group_id
    job._reader_done = reader_done
    if initial_output:
        job.append_output(initial_output)
    job._thread = threading.Thread(
        target=_reader_thread,
        args=(job, reader_done),
        daemon=True,
    )
    with _jobs_lock:
        if not _accepting_jobs:
            raise RuntimeError("Background command owner is shutting down")
        _jobs_by_run.setdefault(run_id, {})[job_id] = job
        try:
            job._thread.start()
        except RuntimeError:
            del _jobs_by_run[run_id][job_id]
            if not _jobs_by_run[run_id]:
                del _jobs_by_run[run_id]
            raise
    # The foreground owner publishes after committing the stdout sink and
    # releasing its lifecycle lock. A failed adoption must leave it intact.
    return job


def start_job(
    run_id: str, command: str, cwd: str, *, tool_source: dict[str, str] | None = None,
) -> dict[str, Any]:
    trimmed = command.strip()
    if not trimmed:
        raise ValueError("command is required")
    job_id = f"bg_{uuid.uuid4().hex[:8]}"
    job = BgJob(run_id, job_id, trimmed, cwd, tool_source=tool_source)
    from src.subprocess_isolation import command_shell

    shell = command_shell()
    with _jobs_lock:
        if not _accepting_jobs:
            raise RuntimeError("Background command owner is shutting down")
        try:
            proc = subprocess.Popen(
                trimmed,
                shell=True,
                cwd=cwd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                errors="replace",
                bufsize=1,
                env={**os.environ, "PWD": cwd},
                executable=shell,
                start_new_session=os.name != "nt",
            )
        except OSError as exc:
            job.status = "failed"
            job.finished_at = time.time()
            job.append_output(f"[job error] {exc}\n")
        else:
            job._proc = proc
            job._process_group_id = proc.pid if os.name != "nt" else None
            job._thread = threading.Thread(target=_reader_thread, args=(job,), daemon=True)
            try:
                job._thread.start()
            except RuntimeError:
                stop_owned_process(proc, job._process_group_id)
                raise
        _jobs_by_run.setdefault(run_id, {})[job_id] = job
    payload = job.to_dict()
    _notify_run(run_id, finished=payload if job._proc is None else None)
    return payload


def get_output(run_id: str, job_id: str) -> str | None:
    with _jobs_lock:
        job = _jobs_by_run.get(run_id, {}).get(job_id)
    return job.get_output() if job else None


def kill_job(run_id: str, job_id: str) -> dict[str, Any] | None:
    with _jobs_lock:
        job = _jobs_by_run.get(run_id, {}).get(job_id)
    if job is None:
        return None
    with job._lifecycle_lock:
        if job.status != "running":
            return job.to_dict()
        proc = job._proc
        assert proc is not None
        interrupted = proc.poll() is None
        exit_code = stop_owned_process(proc, job._process_group_id)
        if not job._reader_done.wait(timeout=2):
            raise TimeoutError("Background output reader has not finished after stop")
        # A stop request is not an exit receipt. Failures propagate and leave
        # the existing reader responsible for any later natural completion.
        job.finish(exit_code, killed=interrupted)
        finished = job.to_dict()
    _notify_run(run_id, finished=finished)
    return finished


def list_jobs(run_id: str) -> list[dict[str, Any]]:
    with _jobs_lock:
        jobs = list(_jobs_by_run.get(run_id, {}).values())
    return [job.to_dict() for job in jobs]


def get_job(run_id: str, job_id: str) -> dict[str, Any] | None:
    with _jobs_lock:
        job = _jobs_by_run.get(run_id, {}).get(job_id)
    return job.to_dict() if job else None
