"""Track a foreground Chat shell command and transfer it to background."""

from __future__ import annotations

import contextvars
from contextlib import contextmanager
import os
import subprocess
import threading
import time
import uuid
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from src.subprocess_isolation import stop_owned_process

if TYPE_CHECKING:
    from src.bg_jobs import BgJob

ForegroundNotifier = Callable[[str, dict[str, Any] | None], None]

_fg_context: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "foreground_shell_context", default=None
)
_active: dict[str, dict[str, "_ForegroundCmd"]] = {}
_lock = threading.Lock()
_notifiers: dict[str, ForegroundNotifier] = {}


class ForegroundCommandCancelled(RuntimeError):
    def __init__(self, reason: str, output: str) -> None:
        super().__init__(reason)
        self.output = output


def bind_foreground_context(
    ctx: dict[str, Any],
) -> contextvars.Token[dict[str, Any] | None]:
    return _fg_context.set(ctx)


def release_foreground_context(
    token: contextvars.Token[dict[str, Any] | None],
) -> None:
    _fg_context.reset(token)


def get_foreground_context() -> dict[str, Any] | None:
    return _fg_context.get()


@contextmanager
def bind_shell_tool_step(step_id: str | None):
    """Attach Classic's original tool step to processes started by this call."""
    from src.bg_jobs import get_bg_job_context

    owner = get_bg_job_context()
    if not step_id or not owner or not owner.get("run_id"):
        yield
        return
    token = bind_foreground_context({
        **(get_foreground_context() or {}),
        "tool_source": {"runId": owner["run_id"], "toolStepId": step_id},
    })
    try:
        yield
    finally:
        release_foreground_context(token)


def register_foreground_notifier(
    run_id: str, notifier: ForegroundNotifier
) -> None:
    _notifiers[run_id] = notifier


def unregister_foreground_notifier(
    run_id: str,
    notifier: ForegroundNotifier | None = None,
) -> None:
    """Unregister this window's notifier without clearing a replacement."""
    if notifier is not None and _notifiers.get(run_id) is not notifier:
        return
    _notifiers.pop(run_id, None)


class _ForegroundCmd:
    def __init__(
        self, run_id: str, command: str, cwd: str, proc: subprocess.Popen[str]
    ) -> None:
        self.run_id = run_id
        self.command_id = f"fg_{uuid.uuid4().hex}"
        context = get_foreground_context() or {}
        self.call_identity = context.get("call_identity")
        self.tool_source = context.get("tool_source")
        self.check_cancelled = context.get("check_cancelled")
        self.allow_background = context.get("allow_background", True)
        self.command = command
        self.cwd = cwd
        self.proc = proc
        self.started_at = time.time()
        self.transferred = False
        self._buffer: list[str] = []
        self._output_lock = threading.Lock()
        self._background_job: BgJob | None = None
        self._reader_done = threading.Event()
        self._reader = threading.Thread(target=self._read_stdout, daemon=True)
        self._reader.start()

    def _read_stdout(self) -> None:
        try:
            if self.proc.stdout is not None:
                for line in self.proc.stdout:
                    with self._output_lock:
                        job = self._background_job
                        if job is None:
                            self._buffer.append(line)
                        else:
                            job.append_output(line)
                    if job is not None:
                        from src.bg_jobs import _notify_run

                        _notify_run(self.run_id)
        finally:
            self._reader_done.set()

    def output_so_far(self) -> str:
        with self._output_lock:
            return "".join(self._buffer)

    def title_snippet(self) -> str:
        command = self.command.strip()
        return command[:60] + ("…" if len(command) > 60 else "")

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.command_id,
            **({"callIdentity": self.call_identity} if self.call_identity else {}),
            **({"toolSource": self.tool_source} if self.tool_source else {}),
            "command": self.command,
            "title": self.title_snippet(),
            "cwd": self.cwd,
            "status": "running",
            "output": self.output_so_far(),
        }


def _notify(run_id: str, payload: dict[str, Any] | None) -> None:
    notifier = _notifiers.get(run_id)
    if notifier:
        notifier(run_id, payload)


def start_foreground(run_id: str, command: str, cwd: str) -> _ForegroundCmd:
    trimmed = command.strip()
    if not trimmed:
        raise ValueError("command is required")
    from src.subprocess_isolation import command_shell

    shell = command_shell()
    with _lock:
        context = get_foreground_context()
        if context and context.get("check_cancelled"):
            context["check_cancelled"]()
        # Register the owned process under the same lock as Stop. A cancelled
        # worker cannot launch a command after Stop inspected an empty slot.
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
        foreground = _ForegroundCmd(run_id, trimmed, cwd, proc)
        _active.setdefault(run_id, {})[foreground.command_id] = foreground
    _notify(run_id, get_foreground(run_id))
    return foreground


def get_foreground(run_id: str) -> dict[str, Any] | None:
    with _lock:
        foreground = next(iter(_active.get(run_id, {}).values()), None)
    return foreground.to_dict() if foreground else None


def clear_foreground(run_id: str) -> None:
    with _lock:
        _active.pop(run_id, None)
    _notify(run_id, None)


def _remove_foreground(foreground: _ForegroundCmd) -> bool:
    """Caller holds _lock; remove only this call, retaining its siblings."""
    commands = _active.get(foreground.run_id, {})
    if commands.get(foreground.command_id) is not foreground:
        return False
    del commands[foreground.command_id]
    if not commands:
        _active.pop(foreground.run_id, None)
    return True


def stop_foreground(run_id: str, *, command_id: str | None = None) -> None:
    """Stop one exact call, or all foreground calls in this run on task Stop."""
    errors: list[Exception] = []
    with _lock:
        commands = list(_active.get(run_id, {}).values())
        for foreground in commands:
            if command_id is not None and foreground.command_id != command_id:
                continue
            proc = foreground.proc
            try:
                stop_owned_process(proc, proc.pid if os.name != "nt" else None)
                if not foreground._reader_done.wait(timeout=2.0):
                    raise TimeoutError("Foreground output reader has not finished after stop")
            except (OSError, subprocess.SubprocessError) as exc:
                # A failure keeps this call retryable, but must not prevent
                # stopping the other commands owned by the same run.
                errors.append(exc)
                continue
            _remove_foreground(foreground)
    _notify(run_id, get_foreground(run_id))
    if len(errors) == 1:
        raise errors[0]
    if errors:
        raise ExceptionGroup("Could not stop all foreground commands", errors)


def wait_foreground(
    foreground: _ForegroundCmd,
    *,
    timeout_sec: float,
    poll_interval: float = 0.15,
) -> tuple[str, dict[str, Any] | None, int | None]:
    # Keep the handle returned by start, even if Stop or transfer finished
    # before the tool worker entered wait. Never rediscover it by run or order.
    deadline = time.monotonic() + max(1.0, timeout_sec)
    exit_code: int | None = None
    while time.monotonic() < deadline:
        if foreground.transferred:
            assert foreground._background_job is not None
            return foreground.output_so_far(), foreground._background_job.to_dict(), None
        if foreground.check_cancelled is not None:
            try:
                foreground.check_cancelled()
            except ValueError as cancelled:
                # Cancel the original process, not merely its worker Future.
                # Cleanup errors remain errors; never claim a stopped command
                # while its owned process tree or output reader is still live.
                stop_foreground(foreground.run_id, command_id=foreground.command_id)
                raise ForegroundCommandCancelled(str(cancelled), foreground.output_so_far()) from cancelled
        if foreground.proc.poll() is not None:
            exit_code = foreground.proc.returncode
            break
        time.sleep(poll_interval)
    # Timeout, Stop and transfer must decide ownership under the same lock.
    # Keep the original reader and registry until the owned tree is stopped and
    # its output is drained; a failed cleanup remains visible and retryable.
    with _lock:
        if foreground.transferred:
            assert foreground._background_job is not None
            return foreground.output_so_far(), foreground._background_job.to_dict(), None
        if foreground.proc.poll() is None:
            stop_owned_process(
                foreground.proc, foreground.proc.pid if os.name != "nt" else None,
            )
            # Preserve timeout as a distinct result, not a synthetic exit code.
            exit_code = None
        elif exit_code is None:
            exit_code = foreground.proc.returncode
        if not foreground._reader_done.wait(timeout=2.0):
            raise TimeoutError("Foreground output reader has not finished")
        output = foreground.output_so_far()
        still_owned = _remove_foreground(foreground)
    if still_owned:
        _notify(foreground.run_id, get_foreground(foreground.run_id))
    return output, None, exit_code


def transfer_to_background(
    run_id: str, *, command_id: str | None = None,
) -> dict[str, Any] | None:
    from src.bg_jobs import _notify_run, adopt_process

    with _lock:
        commands = _active.get(run_id, {})
        if command_id is None:
            if len(commands) > 1:
                raise ValueError("command_id is required for concurrent foreground commands")
            foreground = next(iter(commands.values()), None)
        else:
            foreground = commands.get(command_id)
        if foreground is None or foreground.transferred:
            return None
        if not foreground.allow_background:
            raise ValueError("This command does not allow background execution")
        # A late click must not rerun an already completed command. Leave its
        # output and exit code with wait_foreground, the completion owner.
        if foreground.proc.poll() is not None:
            return None
        proc = foreground.proc

        # The original reader remains the sole owner of stdout. Do not release
        # the tool waiter or foreground ownership until adoption succeeds.
        with foreground._output_lock:
            job = adopt_process(
                run_id,
                foreground.command,
                foreground.cwd,
                proc,
                "".join(foreground._buffer),
                foreground._reader_done,
                process_group_id=proc.pid if os.name != "nt" else None,
                started_at=foreground.started_at,
                tool_source=foreground.tool_source,
            )
            foreground._background_job = job
            foreground.transferred = True
            _remove_foreground(foreground)
    # Notify only after both registries agree and outside the lifecycle lock.
    _notify_run(run_id)
    _notify(run_id, get_foreground(run_id))
    return job.to_dict()
