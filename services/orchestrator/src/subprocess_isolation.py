"""Subprocess crash isolation — Sidecar survives child failure (M3-07)."""

from __future__ import annotations

import os
import signal
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path


def command_shell() -> str:
    """Shell used by all built-in command executors and their prompt contract."""
    if os.name == "nt":
        return os.environ.get("ComSpec") or "cmd.exe"
    shell = os.environ.get("SHELL") or "/bin/bash"
    return shell if Path(shell).is_file() else "/bin/sh"


def signal_owned_group(pgid: int, signum: int) -> None:
    try:
        os.killpg(pgid, signum)
    except ProcessLookupError:
        return
    except PermissionError:
        if sys.platform != "darwin":
            raise
        # Darwin rejects zombie-only groups with EPERM. Only an exact group
        # snapshot with no live members can discharge this error.
        snapshot = subprocess.check_output(
            ["/bin/ps", "-axo", "pgid=,stat="], text=True, timeout=2,
        )
        for line in snapshot.splitlines():
            group, state = line.split()
            if int(group) == pgid and not state.startswith("Z"):
                raise


def stop_owned_process(
    proc: subprocess.Popen[str], process_group_id: int | None,
) -> int:
    """Shared stop primitive; group identity comes only from an owned launch."""
    if process_group_id is not None:
        signal_owned_group(process_group_id, signal.SIGTERM)
    elif proc.poll() is None:
        proc.terminate()
    try:
        proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
        pass
    # A leader may exit while a child ignores SIGTERM or closes its output.
    if process_group_id is not None:
        signal_owned_group(process_group_id, signal.SIGKILL)
    elif proc.poll() is None:
        proc.kill()
    return proc.wait(timeout=1)


@dataclass(frozen=True)
class IsolatedRunResult:
    exit_code: int
    stdout: str
    stderr: str
    crashed: bool


def run_isolated(command: list[str], *, cwd: str | None = None, timeout: float = 10.0) -> IsolatedRunResult:
    proc = subprocess.run(
        command,
        cwd=cwd,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )
    crashed = proc.returncode not in {0} and "Traceback" in proc.stderr
    return IsolatedRunResult(
        exit_code=proc.returncode,
        stdout=proc.stdout,
        stderr=proc.stderr,
        crashed=crashed or proc.returncode != 0,
    )
