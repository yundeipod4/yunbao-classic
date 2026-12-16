from __future__ import annotations

import inspect
import asyncio
import json
import os
import shlex
import signal
import subprocess
import sys
import threading
import time
from contextlib import nullcontext
from types import SimpleNamespace

import pytest


def test_same_run_foreground_calls_keep_independent_output_and_completion(tmp_path):
    from src import foreground_shell as fg
    from src.subprocess_isolation import stop_owned_process

    run_id = "foreground-same-run"
    first = fg.start_foreground(run_id, "printf first; exit 7", str(tmp_path))
    second = fg.start_foreground(run_id, "printf second; exit 0", str(tmp_path))
    try:
        assert fg.get_foreground(run_id)["command"] == first.command
        assert fg.wait_foreground(first, timeout_sec=2) == ("first", None, 7)
        assert fg.get_foreground(run_id)["id"] == second.command_id
        assert fg.wait_foreground(second, timeout_sec=2) == ("second", None, 0)
        assert fg.get_foreground(run_id) is None
    finally:
        for command in (first, second):
            stop_owned_process(command.proc, command.proc.pid if os.name != "nt" else None)
            command._reader.join(3)
        fg.clear_foreground(run_id)


def test_run_stop_stops_every_owned_foreground_but_not_another_run(tmp_path):
    from src import foreground_shell as fg
    from src.subprocess_isolation import stop_owned_process

    run_id = "stop-concurrent-foreground"
    first = fg.start_foreground(run_id, "sleep 30", str(tmp_path))
    second = fg.start_foreground(run_id, "sleep 30", str(tmp_path))
    other = fg.start_foreground("stop-other-foreground", "sleep 30", str(tmp_path))
    try:
        fg.stop_foreground(run_id)
        assert first.proc.poll() is not None, "The first call lost its process owner"
        assert second.proc.poll() is not None
        assert first._reader_done.is_set() and second._reader_done.is_set()
        assert other.proc.poll() is None
        assert fg.get_foreground(run_id) is None
        # Stop may finish before the worker enters wait. Its original handle
        # must still return the actual exit rather than a fabricated timeout.
        assert fg.wait_foreground(first, timeout_sec=1)[2] == first.proc.returncode
    finally:
        for command in (first, second, other):
            stop_owned_process(command.proc, command.proc.pid if os.name != "nt" else None)
            command._reader.join(3)
            fg.clear_foreground(command.run_id)


def test_foreground_stop_one_call_and_stale_transfer_never_select_a_sibling(tmp_path):
    from src import foreground_shell as fg
    from src.subprocess_isolation import stop_owned_process

    run_id = "foreground-exact-control"
    first = fg.start_foreground(run_id, "sleep 30", str(tmp_path))
    second = fg.start_foreground(run_id, "sleep 30", str(tmp_path))
    try:
        assert first.command_id != second.command_id
        fg.stop_foreground(run_id, command_id=first.command_id)
        assert first.proc.poll() is not None
        assert second.proc.poll() is None
        assert fg.transfer_to_background(run_id, command_id=first.command_id) is None
        assert fg.get_foreground(run_id)["id"] == second.command_id
        fg.stop_foreground("different-run", command_id=second.command_id)
        assert second.proc.poll() is None
    finally:
        for command in (first, second):
            stop_owned_process(command.proc, command.proc.pid if os.name != "nt" else None)
            command._reader.join(3)
        fg.clear_foreground(run_id)


def test_run_stop_keeps_failed_call_addressable_and_stops_its_sibling(tmp_path, monkeypatch):
    from src import foreground_shell as fg
    from src.subprocess_isolation import stop_owned_process

    run_id = "stop-concurrent-failure"
    first = fg.start_foreground(run_id, "sleep 30", str(tmp_path))
    second = fg.start_foreground(run_id, "sleep 30", str(tmp_path))

    def stop(proc, pgid):
        if proc is first.proc:
            raise PermissionError("fixture cleanup denied")
        return stop_owned_process(proc, pgid)

    monkeypatch.setattr(fg, "stop_owned_process", stop)
    try:
        with pytest.raises(PermissionError, match="fixture cleanup denied"):
            fg.stop_foreground(run_id)
        assert first.proc.poll() is None
        assert second.proc.poll() is not None
        assert fg.get_foreground(run_id)["id"] == first.command_id
    finally:
        for command in (first, second):
            stop_owned_process(command.proc, command.proc.pid if os.name != "nt" else None)
            command._reader.join(3)
        fg.clear_foreground(run_id)


def test_waiter_released_only_after_original_process_is_adopted(tmp_path, monkeypatch):
    from src import bg_jobs, foreground_shell as fg
    from src.subprocess_isolation import stop_owned_process

    run_id = "foreground-adoption-receipt"
    foreground = fg.start_foreground(run_id, "printf before; sleep 30", str(tmp_path))
    adopting = threading.Event()
    release = threading.Event()
    waited = threading.Event()
    outcomes, jobs, errors = [], [], []
    original_adopt = bg_jobs.adopt_process

    def adopt(*args, **kwargs):
        adopting.set()
        assert release.wait(3)
        return original_adopt(*args, **kwargs)

    def transfer():
        try:
            jobs.append(fg.transfer_to_background(run_id))
        except Exception as exc:
            errors.append(exc)

    def wait():
        try:
            outcomes.append(fg.wait_foreground(foreground, timeout_sec=5, poll_interval=.01))
        except Exception as exc:
            errors.append(exc)
        finally:
            waited.set()

    monkeypatch.setattr(bg_jobs, "adopt_process", adopt)
    mover = threading.Thread(target=transfer)
    waiter = threading.Thread(target=wait)
    try:
        mover.start()
        assert adopting.wait(2)
        waiter.start()
        assert not waited.wait(.05), "A transfer is not complete before adoption"
        release.set()
        mover.join(3)
        waiter.join(3)
        assert not errors
        assert outcomes[0][1]["id"] == jobs[0]["id"]
        job = bg_jobs._jobs_by_run[run_id][jobs[0]["id"]]
        assert job._proc is foreground.proc
        assert job._reader_done is foreground._reader_done
        assert fg.get_foreground(run_id) is None
    finally:
        release.set()
        mover.join(5)
        if waiter.ident is not None:
            waiter.join(5)
        stop_owned_process(foreground.proc, foreground.proc.pid if os.name != "nt" else None)
        foreground._reader.join(3)
        fg.clear_foreground(run_id)


def test_failed_adoption_keeps_foreground_for_stop_and_output(tmp_path, monkeypatch):
    from src import bg_jobs, foreground_shell as fg
    from src.subprocess_isolation import stop_owned_process

    run_id = "foreground-adoption-failure"
    foreground = fg.start_foreground(run_id, "printf retained; sleep 30", str(tmp_path))

    def fail(*args, **kwargs):
        raise RuntimeError("adoption failed")

    monkeypatch.setattr(bg_jobs, "adopt_process", fail)
    try:
        with pytest.raises(RuntimeError, match="adoption failed"):
            fg.transfer_to_background(run_id)
        assert not foreground.transferred
        assert fg.get_foreground(run_id) is not None
        fg.stop_foreground(run_id)
        output, job, exit_code = fg.wait_foreground(foreground, timeout_sec=1)
        assert job is None
        assert exit_code == foreground.proc.returncode
    finally:
        stop_owned_process(foreground.proc, foreground.proc.pid if os.name != "nt" else None)
        foreground._reader.join(3)
        fg.clear_foreground(run_id)


def test_adoption_monitor_start_failure_rolls_back_background_registration(tmp_path, monkeypatch):
    from src import bg_jobs, foreground_shell as fg

    run_id = "foreground-monitor-start-failure"
    foreground = fg.start_foreground(run_id, "sleep 30", str(tmp_path))

    def fail(_thread):
        raise RuntimeError("cannot start new thread")

    monkeypatch.setattr(threading.Thread, "start", fail)
    try:
        with pytest.raises(RuntimeError, match="cannot start new thread"):
            fg.transfer_to_background(run_id, command_id=foreground.command_id)
        assert not foreground.transferred
        assert foreground._background_job is None
        assert fg.get_foreground(run_id)["id"] == foreground.command_id
        assert bg_jobs.list_jobs(run_id) == []
    finally:
        fg.stop_foreground(run_id)


@pytest.mark.parametrize("stale", [None, {"id": "finished-command", "command": "previous"}])
def test_delayed_foreground_projection_reads_current_owner_not_queued_payload(tmp_path, monkeypatch, stale):
    from src import main, foreground_shell as fg

    run_id = "foreground-delayed-projection"
    foreground = fg.start_foreground(run_id, "sleep 30", str(tmp_path))
    delivered = []

    async def notify(_socket, _run, _state, patch):
        delivered.append(patch)

    monkeypatch.setattr(main, "_notify_run_state", notify)
    try:
        asyncio.run(main._apply_foreground_shell_update(None, run_id, stale))
        assert main._run_states[run_id]["foreground_shell"]["id"] == foreground.command_id
        assert delivered[-1]["foreground_shell"]["id"] == foreground.command_id
    finally:
        fg.stop_foreground(run_id)


def test_websocket_foreground_controls_require_exact_identity_and_preserve_siblings(
    tmp_path, monkeypatch, isolated_app_bindings,
):
    from fastapi.testclient import TestClient
    from src import bg_jobs, foreground_shell as fg, main

    run_id = "foreground-websocket-identity"
    first = fg.start_foreground(run_id, "sleep 30", str(tmp_path))
    second = fg.start_foreground(run_id, "sleep 30", str(tmp_path))
    main._commit_run_state(run_id, main.initial_state(run_id))
    try:
        with TestClient(main.app) as client, client.websocket_connect(f"/ws/runs/{run_id}") as socket:
            socket.receive_json()

            def send_transfer(**identity):
                socket.send_json({"action": "move_fg_to_background", **identity})
                # A following unsupported action is an ordered transport fence,
                # so an absent result fails without waiting forever for an event.
                socket.send_json({"action": "identity-test-fence"})
                events = []
                for _ in range(30):
                    event = socket.receive_json()
                    if event["event"] == "error" and event["data"]["code"] == "unsupported_action":
                        return events
                    events.append(event)
                pytest.fail("The WebSocket command fence was not reached")

            for identity in ({}, {"command_id": 17}):
                events = send_transfer(**identity)
                assert any(event["event"] == "error" and event["data"]["code"] == "foreground_identity_required"
                           for event in events)
                assert first.proc.poll() is None and second.proc.poll() is None
                assert bg_jobs.list_jobs(run_id) == []
            with pytest.raises(ValueError, match="command_id"):
                fg.transfer_to_background(run_id)
            send_transfer(command_id=second.command_id)
            assert bg_jobs.list_jobs(run_id)[0]["id"] == fg.wait_foreground(second, timeout_sec=1)[1]["id"]
            assert fg.get_foreground(run_id)["id"] == first.command_id
            assert bg_jobs._jobs_by_run[run_id][bg_jobs.list_jobs(run_id)[0]["id"]]._proc is second.proc
            for identity in (second.command_id, "another-run-command"):
                events = send_transfer(command_id=identity)
                assert any(event["event"] == "error" and event["data"]["code"] == "foreground_command_unavailable"
                           for event in events)
                assert not first.transferred
            with monkeypatch.context() as patch:
                def fail(*_args, **_kwargs):
                    raise RuntimeError("cannot start new thread")
                patch.setattr(bg_jobs, "adopt_process", fail)
                events = send_transfer(command_id=first.command_id)
                assert any(event["event"] == "error" and event["data"]["code"] == "foreground_transfer_failed"
                           for event in events)
            assert fg.get_foreground(run_id)["id"] == first.command_id
            assert not first.transferred
            # The socket remains usable after the failed operation.
            send_transfer(command_id=first.command_id)
            assert fg.get_foreground(run_id) is None
            assert len(bg_jobs.list_jobs(run_id)) == 2
            assert main._run_states[run_id]["messages"] == []
    finally:
        fg.stop_foreground(run_id)
        for job in bg_jobs.list_jobs(run_id):
            bg_jobs.kill_job(run_id, job["id"])
        for command in (first, second):
            command._reader.join(3)


@pytest.fixture
def isolated_app_bindings(monkeypatch):
    """Full-lifespan clients must not leave closed loops in other unit tests."""
    from src import plain_chat_pool_queue, shell_pool_events
    from src.interactive_pty_runtime import interactive_pty_manager

    for owner, names in (
        (plain_chat_pool_queue, ("_main_loop", "_resume_handler", "_refresh_handler")),
        (shell_pool_events, ("_slot_notifier",)),
        (interactive_pty_manager, ("_loop", "_output_handler")),
    ):
        for name in names:
            monkeypatch.setattr(owner, name, getattr(owner, name))


@pytest.mark.parametrize("connected_first", [False, True])
def test_background_completion_persists_without_a_window(
    tmp_path, monkeypatch, connected_first, isolated_app_bindings,
):
    from fastapi.testclient import TestClient
    from src import bg_jobs, main
    from src.run_state_store import _state_path, load_run_state

    run_id = f"run_bg_no_window_{connected_first}"
    state = main.initial_state(run_id)
    historical = {"id": "bg_previous", "command": "previous", "status": "done",
                  "output": "previous evidence", "exit_code": 0}
    state["bg_jobs"] = [historical]
    main._commit_run_state(run_id, state)
    release = tmp_path / "release"
    code = (
        "import pathlib, time; print('before', flush=True); "
        f"p=pathlib.Path({str(release)!r})\n"
        "while not p.exists(): time.sleep(.01)\n"
        "print('after', flush=True)"
    )
    command = f"exec {shlex.quote(sys.executable)} -u -c {shlex.quote(code)}"
    with TestClient(main.app) as client:
        with client.websocket_connect(f"/ws/runs/{run_id}") if connected_first else nullcontext():
            payload = bg_jobs.start_job(run_id, command, str(tmp_path))
            job = bg_jobs._jobs_by_run[run_id][payload["id"]]
        try:
            release.touch()
            job._thread.join(5)
            assert not job._thread.is_alive()
            for _ in range(200):
                raw = json.loads(_state_path(run_id).read_text())
                saved = next((item for item in raw["bg_jobs"] if item["id"] == job.job_id), None)
                if saved and saved["status"] == "done":
                    break
                time.sleep(.01)
            assert saved is not None, "Background fact was never saved without a socket"
            assert saved["status"] == "done", "Disconnect discarded the completion receipt"
            assert saved["output"] == "before\nafter\n"
            assert raw["bg_jobs"][0] == historical, "New runtime must preserve completed history"
            assert raw["messages"] == []
            monkeypatch.delitem(bg_jobs._jobs_by_run, run_id)
            main._run_states.pop(run_id)
            recovered = load_run_state(run_id)
            assert recovered["bg_jobs"] == raw["bg_jobs"]
            with client.websocket_connect(f"/ws/runs/{run_id}") as reopened:
                event = reopened.receive_json()
                assert event["event"] == "state_patch"
                assert event["data"]["patch"]["bg_jobs"] == raw["bg_jobs"]
        finally:
            release.touch()
            job._proc.wait(timeout=5)
            job._thread.join(5)


@pytest.mark.skipif(os.name == "nt", reason="POSIX owned process groups")
@pytest.mark.parametrize("transferred", [False, True])
def test_background_stop_terminates_resistant_children_and_preserves_other_run(tmp_path, transferred):
    from src import bg_jobs, foreground_shell as fg

    run_id = f"bg-stop-tree-{transferred}"
    child_code = (
        "import os, signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); "
        "print('ready', flush=True); os.close(1); os.close(2); time.sleep(30)"
    )
    parent_code = (
        "import subprocess, sys, time; "
        f"p = subprocess.Popen([sys.executable, '-u', '-c', {child_code!r}], stdout=subprocess.PIPE); "
        "p.stdout.readline(); print(p.pid, flush=True); time.sleep(30)"
    )
    command = f"exec {shlex.quote(sys.executable)} -u -c {shlex.quote(parent_code)}"
    other = fg.start_foreground("bg-stop-other", "exec sleep 30", str(tmp_path))
    child_pid = None
    job = None
    try:
        if transferred:
            fg.start_foreground(run_id, command, str(tmp_path))
            payload = fg.transfer_to_background(run_id)
        else:
            payload = bg_jobs.start_job(run_id, command, str(tmp_path))
        job = bg_jobs._jobs_by_run[run_id][payload["id"]]
        for _ in range(200):
            if job.get_output().strip():
                child_pid = int(job.get_output().strip())
                break
            time.sleep(0.01)
        assert child_pid is not None
        stopped = bg_jobs.kill_job(run_id, job.job_id)
        assert stopped["status"] == "killed"
        assert other.proc.poll() is None
        for _ in range(100):
            state = subprocess.run(
                ["/bin/ps", "-p", str(child_pid), "-o", "stat="],
                capture_output=True, text=True, check=False,
            ).stdout.strip()
            if not state or state.startswith("Z"):
                break
            time.sleep(0.01)
        assert not state or state.startswith("Z"), "Background child is still executing after killed receipt"
        assert str(child_pid) in stopped["output"]
    finally:
        if child_pid is not None:
            try:
                os.kill(child_pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        if job is not None:
            if job._proc.poll() is None:
                job._proc.kill()
            job._proc.wait(timeout=2)
            job._thread.join(timeout=2)
        fg.stop_foreground("bg-stop-other")
        fg.clear_foreground(run_id)


def test_foreground_deadline_stops_owned_child_and_keeps_other_run(tmp_path):
    from src import foreground_shell as fg

    child = "import time; time.sleep(30)"
    parent = (
        "import subprocess,sys,time; "
        f"p=subprocess.Popen([sys.executable,'-c',{child!r}]); "
        "print(p.pid,flush=True); time.sleep(30)"
    )
    owned = fg.start_foreground("deadline-tree", f"exec {shlex.quote(sys.executable)} -u -c {shlex.quote(parent)}", str(tmp_path))
    other = fg.start_foreground("deadline-other", "exec sleep 30", str(tmp_path))
    try:
        output, transferred, exit_code = fg.wait_foreground(owned, timeout_sec=1)
        assert exit_code is None and not transferred
        assert owned.proc.poll() is not None
        child_pid = int(output.strip())
        state = subprocess.run(["/bin/ps", "-p", str(child_pid), "-o", "stat="],
                               text=True, capture_output=True, check=False).stdout.strip()
        assert not state or state.startswith("Z")
        assert other.proc.poll() is None
        assert fg.get_foreground("deadline-tree") is None
    finally:
        fg.stop_foreground("deadline-tree")
        fg.stop_foreground("deadline-other")


@pytest.mark.skipif(sys.platform != "darwin", reason="Darwin zombie-only group returns EPERM")
def test_stop_completed_unreaped_foreground_is_not_a_permission_failure(tmp_path):
    from src.foreground_shell import clear_foreground, get_foreground, start_foreground, stop_foreground

    run_id = "stop-exited-unreaped"
    foreground = start_foreground(run_id, "exit 0", str(tmp_path))
    try:
        assert foreground._reader_done.wait(2)
        # Do not poll/wait the Popen: keep the exited leader unreaped so Darwin
        # still has this zombie-only group, matching the real failure window.
        state = subprocess.check_output(
            ["/bin/ps", "-p", str(foreground.proc.pid), "-o", "stat="], text=True,
        ).strip()
        assert state.startswith("Z")
        stop_foreground(run_id)
        assert foreground.proc.returncode == 0
        assert get_foreground(run_id) is None
    finally:
        foreground.proc.wait(timeout=2)
        clear_foreground(run_id)


@pytest.mark.skipif(os.name == "nt", reason="POSIX owned process groups")
@pytest.mark.parametrize("resistant", [False, True])
def test_foreground_timeout_cleans_children_and_drains_output(tmp_path, resistant):
    from src import foreground_shell as fg
    from src.subprocess_isolation import stop_owned_process

    run_id = f"timeout-tree-{resistant}"
    child_code = "import os, signal, time; "
    if resistant:
        child_code += "signal.signal(signal.SIGTERM, signal.SIG_IGN); "
    child_code += "print('ready', flush=True); os.close(1); os.close(2); time.sleep(30)"
    parent_code = (
        "import subprocess, sys, time; "
        f"p = subprocess.Popen([sys.executable, '-u', '-c', {child_code!r}], stdout=subprocess.PIPE); "
        "p.stdout.readline(); print(p.pid, flush=True); time.sleep(30)"
    )
    command = f"exec {shlex.quote(sys.executable)} -u -c {shlex.quote(parent_code)}"
    other = fg.start_foreground("timeout-other-run", "exec sleep 30", str(tmp_path))
    foreground = fg.start_foreground(run_id, command, str(tmp_path))
    try:
        for _ in range(200):
            if foreground.output_so_far().strip():
                break
            time.sleep(0.01)
        child_pid = int(foreground.output_so_far().strip())
        output, transferred, exit_code = fg.wait_foreground(
            foreground, timeout_sec=1, poll_interval=0.01,
        )
        for _ in range(100):
            state = subprocess.run(
                ["/bin/ps", "-p", str(child_pid), "-o", "stat="],
                capture_output=True, text=True, check=False,
            ).stdout.strip()
            if not state or state.startswith("Z"):
                break
            time.sleep(0.01)
        assert not state or state.startswith("Z"), "Timeout left an executing child"
        assert foreground.proc.poll() is not None
        assert foreground._reader_done.is_set()
        assert output == f"{child_pid}\n"
        assert transferred is None
        assert exit_code is None, "Timeout is not a normal command exit"
        assert fg.get_foreground(run_id) is None
        assert other.proc.poll() is None
    finally:
        # Reap every test-owned tree even on the pre-fix failing path.
        for owned in (foreground, other):
            stop_owned_process(owned.proc, owned.proc.pid)
            owned._reader.join(timeout=3)
            fg.clear_foreground(owned.run_id)


def test_foreground_timeout_cleanup_failure_preserves_owner(tmp_path, monkeypatch):
    from src import foreground_shell as fg
    from src.subprocess_isolation import stop_owned_process

    run_id = "timeout-cleanup-failure"
    foreground = fg.start_foreground(run_id, "sleep 30", str(tmp_path))

    def denied(*_):
        raise PermissionError("cannot stop owned process")

    monkeypatch.setattr(fg, "stop_owned_process", denied)
    try:
        with pytest.raises(PermissionError, match="cannot stop owned process"):
            fg.wait_foreground(foreground, timeout_sec=1, poll_interval=0.01)
        assert fg.get_foreground(run_id) is not None
        assert foreground.proc.poll() is None
    finally:
        stop_owned_process(foreground.proc, foreground.proc.pid if os.name != "nt" else None)
        foreground._reader.join(timeout=3)
        fg.clear_foreground(run_id)


def test_foreground_drain_failure_does_not_publish_completion(tmp_path, monkeypatch):
    from src import foreground_shell as fg

    run_id = "foreground-drain-failure"
    foreground = fg.start_foreground(run_id, "printf complete", str(tmp_path))
    foreground.proc.wait(timeout=5)
    foreground._reader.join(timeout=5)
    monkeypatch.setattr(foreground._reader_done, "wait", lambda timeout: False)
    try:
        with pytest.raises(TimeoutError, match="output reader"):
            fg.wait_foreground(foreground, timeout_sec=1)
        assert fg.get_foreground(run_id) is not None
    finally:
        fg.clear_foreground(run_id)


def test_foreground_timeout_and_transfer_have_one_lifecycle_owner(tmp_path, monkeypatch):
    from src import bg_jobs, foreground_shell as fg
    from src.subprocess_isolation import stop_owned_process

    run_id = "timeout-versus-transfer"
    foreground = fg.start_foreground(run_id, "sleep 30", str(tmp_path))
    stopping = threading.Event()
    release_stop = threading.Event()
    transferring = threading.Event()
    transferred = threading.Event()
    outcomes, jobs, errors = [], [], []

    def controlled_stop(*args):
        stopping.set()
        assert release_stop.wait(5)
        return stop_owned_process(*args)

    def wait():
        try:
            outcomes.append(fg.wait_foreground(foreground, timeout_sec=1, poll_interval=0.01))
        except BaseException as exc:
            errors.append(exc)

    def transfer():
        try:
            transferring.set()
            jobs.append(fg.transfer_to_background(run_id))
        except BaseException as exc:
            errors.append(exc)
        finally:
            transferred.set()

    monkeypatch.setattr(fg, "stop_owned_process", controlled_stop)
    waiter = threading.Thread(target=wait)
    mover = threading.Thread(target=transfer)
    waiter.start()
    try:
        assert stopping.wait(3)
        mover.start()
        assert transferring.wait(1)
        assert not transferred.wait(0.05), "Transfer raced an in-progress timeout"
    finally:
        release_stop.set()
        waiter.join(timeout=5)
        if mover.ident is not None:
            mover.join(timeout=5)
        stop_owned_process(foreground.proc, foreground.proc.pid if os.name != "nt" else None)
        foreground._reader.join(timeout=3)
        fg.clear_foreground(run_id)
    assert not errors
    assert not waiter.is_alive() and not mover.is_alive()
    assert outcomes == [("", None, None)]
    assert jobs == [None]
    assert bg_jobs.list_jobs(run_id) == []


@pytest.mark.skipif(sys.platform != "darwin", reason="Darwin permission diagnostic")
@pytest.mark.parametrize("failure", ["live_group", "inspection_failed"])
def test_stop_permission_failure_keeps_owner_when_no_exit_proof(monkeypatch, tmp_path, failure):
    from src import foreground_shell as fg

    run_id = "stop-denied-owner"
    foreground = fg.start_foreground(run_id, "exec sleep 30", str(tmp_path))
    actual_killpg = os.killpg
    try:
        def denied(*_):
            raise PermissionError("signal denied")

        monkeypatch.setattr(fg.os, "killpg", denied)
        if failure == "inspection_failed":
            def unavailable(*args, **kwargs):
                raise subprocess.CalledProcessError(1, "/bin/ps")
            monkeypatch.setattr(fg.subprocess, "check_output", unavailable)
        with pytest.raises((PermissionError, subprocess.CalledProcessError)):
            fg.stop_foreground(run_id)
        assert fg.get_foreground(run_id) is not None
        assert foreground.proc.poll() is None
    finally:
        actual_killpg(foreground.proc.pid, signal.SIGKILL)
        foreground.proc.wait(timeout=2)
        foreground._reader_done.wait(2)
        fg.clear_foreground(run_id)


@pytest.mark.parametrize("state,allowed", [("Z", True), ("Z+", True), ("S", False), ("T", False), ("?", False)])
def test_darwin_permission_diagnostic_is_limited_to_the_owned_group(monkeypatch, state, allowed):
    from src import subprocess_isolation as control

    monkeypatch.setattr(control.sys, "platform", "darwin")
    def denied(*_):
        raise PermissionError("signal denied")
    monkeypatch.setattr(control.os, "killpg", denied)
    monkeypatch.setattr(control.subprocess, "check_output", lambda *a, **k: f"42 {state}\n99 R\n")
    if allowed:
        control.signal_owned_group(42, signal.SIGKILL)
    else:
        with pytest.raises(PermissionError, match="signal denied"):
            control.signal_owned_group(42, signal.SIGKILL)


def test_background_stop_publishes_terminal_only_after_process_exit(monkeypatch) -> None:
    from src import bg_jobs

    requested = threading.Event()
    released = threading.Event()

    class Process:
        stdout = iter(())
        returncode = None

        def poll(self):
            return self.returncode

        def terminate(self):
            requested.set()

        def wait(self, timeout=None):
            assert released.wait(timeout=5)
            self.returncode = -15
            return self.returncode

    job = bg_jobs.BgJob("stop-order", "bg-order", "controlled", "/tmp")
    job._proc = Process()
    monkeypatch.setitem(bg_jobs._jobs_by_run, job.run_id, {job.job_id: job})
    events = []
    monkeypatch.setattr(bg_jobs, "_notifier", lambda _run, _jobs, end: events.append(end))
    reader = threading.Thread(target=bg_jobs._reader_thread, args=(job,))
    stopper = threading.Thread(target=bg_jobs.kill_job, args=(job.run_id, job.job_id))
    reader.start()
    stopper.start()
    try:
        assert requested.wait(timeout=5)
        assert job.status == "running"
        assert job.finished_at is None
        assert events == []
    finally:
        released.set()
        reader.join(timeout=5)
        stopper.join(timeout=5)
    assert job.status == "killed"
    assert job.exit_code == -15
    assert [event["status"] for event in events] == ["killed"]


def test_background_stop_waits_for_original_reader_tail_before_terminal(monkeypatch):
    from src import bg_jobs

    terminated = threading.Event()
    release_tail = threading.Event()
    stop_done = threading.Event()
    receipts = []

    def output():
        yield "before\n"
        assert terminated.wait(3)
        assert release_tail.wait(3)
        yield "shutdown evidence\n"

    class Process:
        stdout = output()
        returncode = None

        def poll(self):
            return self.returncode

        def terminate(self):
            self.returncode = -15
            terminated.set()

        def wait(self, timeout=None):
            assert terminated.wait(3)
            return self.returncode

    job = bg_jobs.BgJob("stop-tail", "bg-tail", "controlled", "/tmp")
    job._proc = Process()
    monkeypatch.setitem(bg_jobs._jobs_by_run, job.run_id, {job.job_id: job})
    monkeypatch.setattr(bg_jobs, "_notifier",
                        lambda _run, _jobs, end: receipts.append(end) if end else None)

    def stop():
        try:
            bg_jobs.kill_job(job.run_id, job.job_id)
        finally:
            stop_done.set()

    reader = threading.Thread(target=bg_jobs._reader_thread, args=(job,))
    stopper = threading.Thread(target=stop)
    reader.start()
    stopper.start()
    try:
        assert terminated.wait(3)
        assert not stop_done.wait(0.05), "Do not seal before the sole reader drains"
        assert job.status == "running"
    finally:
        release_tail.set()
        reader.join(3)
        stopper.join(3)
    assert stop_done.is_set()
    assert len(receipts) == 1
    assert receipts[0]["output"] == "before\nshutdown evidence\n"
    assert receipts[0]["status"] == "killed"


@pytest.mark.parametrize("owned_group", [False, True])
def test_background_stop_failure_is_not_swallowed_or_marked_complete(monkeypatch, owned_group) -> None:
    from src import bg_jobs

    def fail():
        raise OSError("terminate denied")

    job = bg_jobs.BgJob("stop-error", "bg-error", "controlled", "/tmp")
    job._proc = SimpleNamespace(poll=lambda: None, terminate=fail)
    if owned_group:
        job._process_group_id = 12345
        monkeypatch.setattr("src.subprocess_isolation.signal_owned_group", lambda *_: fail())
    monkeypatch.setitem(bg_jobs._jobs_by_run, job.run_id, {job.job_id: job})
    with pytest.raises(OSError, match="terminate denied"):
        bg_jobs.kill_job(job.run_id, job.job_id)
    assert job.status == "running"
    assert job.finished_at is None


def test_background_stop_drain_timeout_does_not_publish_success(monkeypatch):
    from src import bg_jobs

    job = bg_jobs.BgJob("stop-tail-timeout", "bg-tail-timeout", "controlled", "/tmp")
    job._proc = SimpleNamespace(
        poll=lambda: None, terminate=lambda: None, kill=lambda: None, wait=lambda **_: -15,
    )
    monkeypatch.setattr(job._reader_done, "wait", lambda timeout: False)
    monkeypatch.setitem(bg_jobs._jobs_by_run, job.run_id, {job.job_id: job})
    receipts = []
    monkeypatch.setattr(bg_jobs, "_notifier", lambda *args: receipts.append(args))
    with pytest.raises(TimeoutError, match="reader has not finished"):
        bg_jobs.kill_job(job.run_id, job.job_id)
    assert job.status == "running"
    assert job.finished_at is None
    assert receipts == []


def test_background_stop_error_keeps_websocket_usable(monkeypatch) -> None:
    from fastapi.testclient import TestClient

    from src.main import app

    def fail(_run_id, _job_id):
        raise OSError("terminate denied")

    monkeypatch.setattr("src.bg_jobs.kill_job", fail)
    with TestClient(app).websocket_connect("/ws/runs/stop_ws_error") as ws:
        ws.receive_json()
        ws.send_json({"action": "kill_bg_job", "job_id": "bg-denied"})
        error = ws.receive_json()
        assert error["event"] == "error"
        assert error["data"]["code"] == "background_stop_failed"
        assert "terminate denied" in error["data"]["message"]
        ws.send_json({"action": "unsupported_for_test"})
        assert ws.receive_json()["data"]["code"] == "unsupported_action"


def test_background_job_start_finish_keeps_structured_lifecycle(tmp_path) -> None:
    from src.bg_jobs import get_job, start_job

    job = start_job("run_bg_finish", "printf done-bg", str(tmp_path))
    deadline = time.time() + 5
    final = job
    while time.time() < deadline:
        current = get_job("run_bg_finish", job["id"])
        assert current is not None
        final = current
        if current["status"] != "running":
            break
        time.sleep(0.05)

    assert final["status"] == "done"
    assert "done-bg" in final["output"]
    assert isinstance(final["started_at"], float)
    assert isinstance(final["finished_at"], float)
    assert final["finished_at"] >= final["started_at"]


def test_background_job_rejects_shell_diagnostic_even_when_last_command_succeeds(
    tmp_path,
) -> None:
    from src.bg_jobs import get_job, start_job

    command = "yunbao_command_that_does_not_exist; true"
    job = start_job("run_bg_shell_failure", command, str(tmp_path))
    deadline = time.time() + 5
    final = job
    while time.time() < deadline:
        current = get_job("run_bg_shell_failure", job["id"])
        assert current is not None
        final = current
        if current["status"] != "running":
            break
        time.sleep(0.05)

    assert final["exit_code"] == 0
    assert final["status"] == "failed"
    assert "command not found" in final["output"]


def test_builtin_background_list_and_kill_use_bound_run_context(tmp_path) -> None:
    from src.bg_jobs import bind_bg_job_context, release_bg_job_context
    from src.builtin_tools import execute_builtin_tool, list_builtin_tools
    from src.foreground_shell import bind_shell_tool_step

    names = {tool["name"] for tool in list_builtin_tools()}
    assert {"run_terminal_cmd", "list_background_jobs", "kill_background_job"} <= names

    token = bind_bg_job_context({"run_id": "run_bg_builtin"})
    try:
        with bind_shell_tool_step("owning-call"):
            started = json.loads(
                execute_builtin_tool(
                    "run_terminal_cmd",
                    {"command": "sleep 30", "background": True},
                    workspace_path=str(tmp_path),
                )
            )
        listed = json.loads(
            execute_builtin_tool(
                "list_background_jobs", {}, workspace_path=str(tmp_path)
            )
        )
        job = next(item for item in listed if item["id"] == started["job_id"])
        assert job["toolSource"] == {"runId": "run_bg_builtin", "toolStepId": "owning-call"}
        killed = json.loads(
            execute_builtin_tool(
                "kill_background_job",
                {"job_id": started["job_id"]},
                workspace_path=str(tmp_path),
            )
        )
        assert killed["status"] == "killed"
    finally:
        release_bg_job_context(token)


def test_foreground_command_can_transfer_to_background(tmp_path) -> None:
    from src.bg_jobs import bind_bg_job_context, get_job, kill_job, release_bg_job_context
    from src.foreground_shell import (
        bind_shell_tool_step,
        get_foreground,
        start_foreground,
        transfer_to_background,
    )

    token = bind_bg_job_context({"run_id": "run_fg_transfer"})
    try:
        with bind_shell_tool_step("owning-call"):
            start_foreground("run_fg_transfer", "sleep 30", str(tmp_path))
    finally:
        release_bg_job_context(token)
    foreground = get_foreground("run_fg_transfer")
    assert foreground is not None
    assert foreground["status"] == "running"
    assert foreground["toolSource"] == {"runId": "run_fg_transfer", "toolStepId": "owning-call"}
    job = transfer_to_background("run_fg_transfer")
    assert job is not None
    assert job["status"] == "running"
    assert job["toolSource"] == foreground["toolSource"]
    assert get_foreground("run_fg_transfer") is None
    assert get_job("run_fg_transfer", job["id"])["status"] == "running"
    kill_job("run_fg_transfer", job["id"])


def test_transfer_after_process_exit_does_not_reexecute_or_consume_completion(
    tmp_path, monkeypatch,
) -> None:
    from src import bg_jobs
    from src.foreground_shell import (
        start_foreground,
        transfer_to_background,
        wait_foreground,
    )

    run_id = "run_fg_already_finished"
    foreground = start_foreground(run_id, "printf finished-once", str(tmp_path))
    foreground.proc.wait(timeout=5)
    foreground._reader_done.wait(timeout=5)
    starts = []
    monkeypatch.setattr(bg_jobs, "start_job", lambda *args: starts.append(args))
    try:
        assert transfer_to_background(run_id) is None
        assert starts == []
        assert wait_foreground(foreground, timeout_sec=1) == (
            "finished-once", None, 0,
        )
    finally:
        wait_foreground(foreground, timeout_sec=1)


def test_transfer_keeps_one_stdout_reader_and_every_output_line(monkeypatch) -> None:
    from src import foreground_shell
    from src.bg_jobs import get_job

    before = threading.Event()
    release = threading.Event()
    finished = threading.Event()

    class Output:
        readers = 0

        def __iter__(self):
            self.readers += 1
            if self.readers > 1:
                return
            try:
                yield "before\n"
                before.set()
                assert release.wait(timeout=5)
                yield "after\n"
                yield "last\n"
            finally:
                finished.set()

    output = Output()

    def wait():
        assert finished.wait(timeout=5)
        return 0

    proc = SimpleNamespace(pid=12345, stdout=output, poll=lambda: None, wait=wait)
    run_id = "run_fg_single_reader"
    clock = [100.0]
    monkeypatch.setattr(foreground_shell.time, "time", lambda: clock[0])
    foreground = foreground_shell._ForegroundCmd(run_id, "controlled", "/tmp", proc)
    monkeypatch.setitem(foreground_shell._active, run_id, {foreground.command_id: foreground})
    assert before.wait(timeout=5)
    clock[0] = 300.0
    job = foreground_shell.transfer_to_background(run_id)
    assert job is not None
    release.set()
    assert finished.wait(timeout=5)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        final = get_job(run_id, job["id"])
        if final["status"] != "running":
            break
        time.sleep(0.01)
    assert output.readers == 1
    assert final["output"] == "before\nafter\nlast\n"
    assert final["status"] == "done"
    assert final["started_at"] == 100.0, "Transfer must not reset elapsed execution time"
    assert final["finished_at"] == 300.0


def test_real_process_output_is_complete_after_transfer(tmp_path) -> None:
    from src.bg_jobs import get_job
    from src.foreground_shell import start_foreground, transfer_to_background

    run_id = "run_fg_real_output"
    foreground = start_foreground(
        run_id,
        "printf 'before\\n'; while [ ! -f release ]; do sleep 0.01; done; "
        "printf 'after\\nlast\\n'",
        str(tmp_path),
    )
    try:
        job = transfer_to_background(run_id)
        assert job is not None
    finally:
        (tmp_path / "release").touch()
        foreground.proc.wait(timeout=5)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        final = get_job(run_id, job["id"])
        if final["status"] != "running":
            break
        time.sleep(0.01)
    assert final["output"] == "before\nafter\nlast\n"
    assert final["status"] == "done"


def test_background_completion_updates_structured_state_without_fabricating_chat(monkeypatch) -> None:
    from src.main import _apply_bg_jobs_update, _run_states, initial_state
    from src.run_log_forwarder import get_forwarder

    run_id = "run_bg_monitor"
    _run_states[run_id] = initial_state(run_id)
    finished = {
        "id": "bg_done",
        "command": "printf ok",
        "title": "printf ok",
        "status": "done",
        "output": "ok",
        "exit_code": 0,
    }
    monkeypatch.setattr("src.bg_jobs.list_jobs", lambda _run: [finished])
    events = []
    monkeypatch.setattr(type(get_forwarder(run_id)), "emit_state_patch",
                        lambda _self, patch, _status: events.append(patch))
    _apply_bg_jobs_update(run_id)
    _apply_bg_jobs_update(run_id)

    state = _run_states[run_id]
    assert state["bg_jobs"] == [finished]
    assert state["messages"] == []
    assert events == [{"bg_jobs": [finished]}]


def test_foreground_tool_receipt_cannot_block_real_background_completion(tmp_path, monkeypatch):
    from src import bg_jobs, main
    from src.builtin_tools import execute_builtin_tool
    from src.chat_runner import ChatRunner
    from src.mcp_react import ReActLifecycleCallbacks, _emit_semantic_tool_callback

    run_id = "foreground-receipt-bg-completion"
    main._commit_run_state(run_id, main.initial_state(run_id))
    monkeypatch.setattr(bg_jobs, "_notifier", None)
    monkeypatch.setitem(bg_jobs._jobs_by_run, run_id, {})
    started = bg_jobs.start_job(run_id, "printf background-done", str(tmp_path))
    job = bg_jobs._jobs_by_run[run_id][started["id"]]
    job._thread.join(5)
    assert not job._thread.is_alive()

    def project(payload):
        state, _ = ChatRunner._merge_event_patch(
            main._run_states[run_id], {"__background_job__": payload},
        )
        main._commit_run_state(run_id, state)

    token = bg_jobs.bind_bg_job_context({"run_id": run_id})
    try:
        arguments = {"command": "printf foreground-done", "timeout_sec": 5}
        result = execute_builtin_tool("run_terminal_cmd", arguments, workspace_path=str(tmp_path))
        _emit_semantic_tool_callback(
            ReActLifecycleCallbacks(on_background_job=project),
            tool_name="run_terminal_cmd", arguments=arguments, result=result,
        )
        main._apply_bg_jobs_update(run_id)
    finally:
        bg_jobs.release_bg_job_context(token)

    assert len(main._run_states[run_id]["bg_jobs"]) == 1
    saved = main._run_states[run_id]["bg_jobs"][0]
    assert saved["id"] == started["id"]
    assert saved["status"] == "done"
    assert saved["output"] == "background-done"
    assert saved["exit_code"] == 0


@pytest.mark.parametrize("snapshot", ["single", "list", "empty_list"])
def test_late_background_tool_callback_cannot_reopen_or_hide_completed_job(tmp_path, monkeypatch, snapshot):
    from src import bg_jobs
    from src.chat_runner import ChatRunner
    from src.state import initial_state

    run_id = "late-bg-tool-callback"
    monkeypatch.setattr(bg_jobs, "_notifier", None)
    monkeypatch.setitem(bg_jobs._jobs_by_run, run_id, {})
    started = bg_jobs.start_job(run_id, "printf completed-evidence", str(tmp_path))
    job = bg_jobs._jobs_by_run[run_id][started["id"]]
    job._thread.join(5)
    assert not job._thread.is_alive()
    finished = bg_jobs.get_job(run_id, started["id"])
    state = initial_state(run_id)
    state["bg_jobs"] = [] if snapshot == "empty_list" else [finished]
    stale = {**started, "status": "running", "output": "", "exit_code": None}
    payload = stale
    if snapshot != "single":
        payload = {"jobs": [stale] if snapshot == "list" else [], "replace": True}
    projected, _ = ChatRunner._merge_event_patch(state, {"__background_job__": payload})
    assert projected["bg_jobs"] == [finished]


def test_background_checkpoint_failure_preserves_previous_state_and_does_not_publish(monkeypatch):
    from src import main
    from src.run_log_forwarder import get_forwarder

    run_id = "run_bg_save_failure"
    original = main._commit_run_state(run_id, main.initial_state(run_id))
    monkeypatch.setattr("src.bg_jobs.list_jobs", lambda _run: [{"id": "bg-unwritten"}])
    events = []
    monkeypatch.setattr(type(get_forwarder(run_id)), "emit_state_patch",
                        lambda *args: events.append(args))

    def fail(_state):
        raise OSError("disk full")

    monkeypatch.setattr("src.run_state_store.save_run_state", fail)
    with pytest.raises(OSError, match="disk full"):
        main._apply_bg_jobs_update(run_id)
    assert main._run_states[run_id] is original
    assert original["bg_jobs"] == []
    assert events == []


def test_foreground_transfer_branch_relies_on_structured_notifier_only() -> None:
    from src.main import ws_run

    source = inspect.getsource(ws_run)
    branch = source.split('payload.get("action") == "move_fg_to_background"', 1)[1]
    branch = branch.split('payload.get("action") == "continue_run"', 1)[0]

    assert "transfer_to_background" in branch
    assert "_chat_message" not in branch
    assert "_send_message_event" not in branch


def test_background_persistence_callback_belongs_to_application_not_socket(isolated_app_bindings) -> None:
    from fastapi.testclient import TestClient
    from src import bg_jobs, main

    with TestClient(main.app) as client:
        callback = bg_jobs._notifier
        assert callback is not None
        with client.websocket_connect("/ws/runs/bg_reopened") as first:
            first.receive_json()
            with client.websocket_connect("/ws/runs/bg_reopened") as second:
                second.receive_json()
                assert bg_jobs._notifier is callback
        assert bg_jobs._notifier is callback
    assert bg_jobs._notifier is None


def test_stale_foreground_notifier_cleanup_keeps_reopened_window_subscription() -> None:
    from src.foreground_shell import (
        _notify,
        register_foreground_notifier,
        unregister_foreground_notifier,
    )

    run_id = "run_fg_reopened"
    notified: list[str] = []

    def old_notifier(_run_id, _payload) -> None:
        notified.append("old")

    def reopened_notifier(_run_id, _payload) -> None:
        notified.append("reopened")

    register_foreground_notifier(run_id, old_notifier)
    register_foreground_notifier(run_id, reopened_notifier)
    unregister_foreground_notifier(run_id, old_notifier)
    _notify(run_id, {"status": "running"})
    unregister_foreground_notifier(run_id, reopened_notifier)

    assert notified == ["reopened"]


@pytest.mark.parametrize("diagnostic_first", [False, True])
def test_background_tail_separates_exit_evidence_from_utf8_preview(diagnostic_first):
    from src.bg_jobs import BgJob, _MAX_OUTPUT_CHARS

    job = BgJob("fixture", "bg-fixture", "fixture", "/tmp")
    diagnostic = "sh: missing-fixture: command not found\n"
    long_line = "中" * _MAX_OUTPUT_CHARS + "\n"
    ordinary_stdout = 'An example that says "permission denied"\n'
    pieces = [diagnostic, long_line] if diagnostic_first else [long_line, diagnostic]
    pieces.append(ordinary_stdout)
    for piece in pieces:
        job.append_output(piece)
    job.finish(0)

    result = job.to_dict()
    assert result["status"] == "failed"
    assert result["exit_code"] == 0
    assert result["failure_diagnostic"] == diagnostic.strip()
    assert result["output"].endswith(ordinary_stdout)
    assert len(result["output"]) <= _MAX_OUTPUT_CHARS
    complete_bytes = "".join(pieces).encode("utf-8")
    offset = result["output_offset"]
    assert 0 < offset < len(complete_bytes)
    assert complete_bytes[offset:].decode("utf-8") == result["output"]


def test_background_preview_ring_never_treats_plain_error_words_as_failure():
    from src.bg_jobs import BgJob, _RING_LINES

    job = BgJob("fixture", "bg-fixture", "fixture", "/tmp")
    line = 'Plain example: "command not found"\n'
    job.append_output(line * (_RING_LINES + 12))
    job.finish(0)
    result = job.to_dict()
    assert result["status"] == "done"
    assert "failure_diagnostic" not in result
    assert result["output"] == line * _RING_LINES
    assert result["output_offset"] == len(line.encode("utf-8")) * 12


def test_quit_drains_process_and_saves_actual_receipt_without_window(tmp_path):
    from fastapi.testclient import TestClient
    from src import bg_jobs, main
    from src.run_state_store import load_run_state

    run_id = "quit-owned-process"
    with TestClient(main.app):
        receipt = bg_jobs.start_job(run_id, "printf 'started\n'; exec sleep 30", str(tmp_path))
        job = bg_jobs._jobs_by_run[run_id][receipt["id"]]
        for _ in range(100):
            if job.get_output():
                break
            time.sleep(.01)
        assert job.get_output() == "started\n"
        assert job._proc.poll() is None
    assert job._proc.poll() is not None
    cold = load_run_state(run_id)["bg_jobs"][0]
    assert cold["status"] == "killed"
    assert cold["exit_code"] == job._proc.returncode
    assert cold["finished_at"]
    assert cold["output"] == "started\n"
    with pytest.raises(RuntimeError, match="shutting down"):
        bg_jobs.start_job(run_id, "echo late", str(tmp_path))


@pytest.mark.skipif(os.name == "nt", reason="independent process group fixture")
def test_crashed_owner_never_signals_persisted_pid_or_claims_exit(tmp_path):
    from pathlib import Path
    from src.run_state_store import _state_path, load_run_state

    run_id = "crashed-owner"
    # The only process allowed to terminate this synthetic orphan is the test
    # cleanup. A real owner death leaves no handle in the next app process.
    script = """
import os
from pathlib import Path
from src.bg_jobs import start_job, _jobs_by_run
from src.state import initial_state
from src.run_state_store import save_run_state
run_id = 'crashed-owner'
record = start_job(run_id, 'exec sleep 50', '.')
pid = _jobs_by_run[run_id][record['id']]._proc.pid
state = initial_state(run_id)
state['bg_jobs'] = [dict(record, pid=pid)]
save_run_state(state)
Path(os.environ['ORPHAN_PID_FILE']).write_text(str(pid))
os._exit(14)
"""
    pid_file = tmp_path / "pid"
    cwd = Path(__file__).resolve().parents[1]
    process = subprocess.run([sys.executable, "-c", script], cwd=cwd,
                             env={**os.environ, "ORPHAN_PID_FILE": str(pid_file)}, timeout=10)
    pid = int(pid_file.read_text())
    try:
        assert process.returncode == 14
        assert load_run_state(run_id)["bg_jobs"][0]["status"] == "lost"
        assert load_run_state(run_id)["bg_jobs"][0]["exit_code"] is None
        os.kill(pid, 0)
        # Simulate reuse by a completely unrelated live process. Recovery
        # must never trust a numeric PID from this historical record.
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        try:
            path = _state_path(run_id)
            raw = json.loads(path.read_text())
            raw["bg_jobs"][0]["pid"] = other.pid
            path.write_text(json.dumps(raw))
            restored = load_run_state(run_id)["bg_jobs"][0]
            assert (restored["status"], restored["exit_code"]) == ("lost", None)
            assert other.poll() is None
        finally:
            other.terminate()
            other.wait(timeout=3)
    finally:
        os.killpg(pid, signal.SIGKILL)
