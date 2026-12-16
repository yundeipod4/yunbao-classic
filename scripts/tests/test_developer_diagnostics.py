"""Exercise developer commands without reading a business run or starting Tauri."""

import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
SPEC = importlib.util.spec_from_file_location("tauri_dev", SCRIPTS / "tauri-dev.py")
launcher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(launcher)


@contextmanager
def listen(handler):
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


@pytest.mark.parametrize("workspace", ["current", "other", "unidentified"])
def test_launcher_reuses_only_current_workspace(workspace, monkeypatch, tmp_path):
    location = launcher.DESKTOP if workspace == "current" else tmp_path

    class Page(BaseHTTPRequestHandler):
        def do_HEAD(self):
            self.send_response(200)
            if workspace != "unidentified":
                self.send_header("X-Yunbao-Dev-Workspace",
                                 hashlib.sha256(location.resolve().as_posix().encode()).hexdigest())
            self.end_headers()

        do_GET = do_HEAD

    # A regression must never start a real frontend or open Tauri on the test host.
    monkeypatch.setattr(launcher, "start_vite", lambda: pytest.fail("started a second server"))
    monkeypatch.setattr(launcher.subprocess, "call", lambda *a, **kw: pytest.fail("opened Tauri"))
    with listen(Page) as url:
        monkeypatch.setattr(launcher, "VITE_URL", url)
        if workspace == "current":
            assert launcher.vite_ready()
        else:
            with pytest.raises(RuntimeError, match="occupied"):
                launcher.main()


def test_default_export_requests_packaged_service(tmp_path):
    curl = tmp_path / "curl"
    curl.write_text("#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$REQUEST_LOG\"\nprintf '{}\\n'\n")
    curl.chmod(0o755)
    log = tmp_path / "request"
    result = subprocess.run(
        [SCRIPTS / "export-run-debug.sh", "example"], capture_output=True, text=True,
        env={**os.environ, "REQUEST_LOG": str(log), "PATH": str(tmp_path) + os.pathsep + os.environ["PATH"]},
        check=True,
    )
    assert json.loads(result.stdout) == {}
    assert "http://127.0.0.1:8125/api/runs/example/debug?logs_limit=20&audit_limit=50" in log.read_text().splitlines()


def test_export_preserves_previous_report_on_failed_response(tmp_path):
    class Sidecar(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.headers.get("Authorization") != "Bearer synthetic":
                self.send_error(401)
                return
            self.send_response(200)
            self.end_headers()
            if self.path.startswith("/api/runs/ok/debug?"):
                self.wfile.write(b'{"run_id":"ok"}')
            else:
                self.wfile.write(b'incomplete')

    out = tmp_path / "run.json"
    cmd = SCRIPTS / "export-run-debug.sh"
    with listen(Sidecar) as url:
        def export(run, *options):
            return subprocess.run([cmd, run, "--base-url", url, "--out", out, *options],
                                  input="synthetic\n", text=True, capture_output=True)

        export("ok", "--token-stdin").check_returncode()
        assert json.loads(out.read_text()) == {"run_id": "ok"}
        original = out.read_bytes()
        assert export("bad", "--token-stdin").returncode != 0
        assert export("ok").returncode != 0
        assert out.read_bytes() == original
        assert list(tmp_path.iterdir()) == [out]


@pytest.mark.parametrize(("node_version", "pnpm_version", "ok"), [
    ("20.18.0", "9.15.0", False), ("23.0.0", "9.15.0", False),
    ("22.19.0", "8.0.0", False), ("22.19.0", "9.15.0", True),
])
def test_doctor_checks_versions_and_health_identity(tmp_path, node_version, pnpm_version, ok):
    def tool(name, script):
        path = tmp_path / name
        path.write_text("#!/bin/sh\n" + script)
        path.chmod(0o755)

    tool("node", 'if [ "$2" = "process.versions.node" ]; then echo "$TEST_NODE"; '
                 'else exec "$REAL_NODE" "$@"; fi\n')
    # These are optional doctor probes. Real rustup shims would download
    # another toolchain when the test runs with an empty HOME.
    tool("rustc", "exit 1\n")
    tool("cargo", "exit 1\n")
    tool("pnpm", 'echo "$TEST_PNPM"\n')
    tool("curl", 'case "$*" in *8124/health*) echo \'{"status":"ok","product":"other"}\' ;; '
                 '*8125/health*) echo \'{"status":"ok","product":"yunbao-workstation"}\' ;; '
                 '*) exit 1 ;; esac\n')
    proc = subprocess.run([SCRIPTS / "doctor.sh"], capture_output=True, text=True, env={
        **os.environ, "PATH": str(tmp_path) + os.pathsep + os.environ["PATH"],
        "TEST_NODE": node_version, "TEST_PNPM": pnpm_version, "REAL_NODE": shutil.which("node"),
    })
    assert (proc.returncode == 0) == ok, proc.stdout
    assert "Sidecar health on :8125" in proc.stdout
    assert "Sidecar health on :8124" not in proc.stdout
