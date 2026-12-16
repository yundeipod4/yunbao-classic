#!/usr/bin/env python3
"""Cross-platform Tauri dev launcher.

Starts Vite when needed, waits for it on :3000, then runs Tauri without the
dev-server wait because this script owns the readiness check.
"""

from __future__ import annotations

import hashlib
import http.client
import os
import shutil
import subprocess
import sys
import sysconfig
import time
from pathlib import Path
from urllib.parse import urlsplit


REPO_ROOT = Path(__file__).resolve().parents[1]
DESKTOP = REPO_ROOT / "apps" / "desktop"
VITE_URL = "http://127.0.0.1:3000/"
VITE_LOG = REPO_ROOT / ".yunbao-vite-dev.log"


def candidate_uv_paths() -> list[Path | None]:
    home = Path.home()
    user_scripts = sysconfig.get_path("scripts", scheme="nt_user") if os.name == "nt" else None
    current_scripts = sysconfig.get_path("scripts")
    return [
        Path(os.environ["YUNBAO_UV_BIN"]) if os.environ.get("YUNBAO_UV_BIN") else None,
        Path(os.environ["CLUTCH_UV_BIN"]) if os.environ.get("CLUTCH_UV_BIN") else None,
        Path(os.environ["UV_EXE"]) if os.environ.get("UV_EXE") else None,
        Path(os.environ["UV"]) if os.environ.get("UV") else None,
        Path(user_scripts) / "uv.exe" if user_scripts else None,
        Path(current_scripts) / "uv.exe" if current_scripts else None,
        home / ".local" / "bin" / "uv.exe",
        home / ".cargo" / "bin" / "uv.exe",
        home / "AppData" / "Roaming" / "uv" / "uv.exe",
    ]


def command(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    if os.name == "nt":
        found = shutil.which(f"{name}.cmd")
        if found:
            return found
    return name


def resolve_uv() -> str:
    found = command("uv")
    if found != "uv":
        return found
    if os.name == "nt":
        for path in candidate_uv_paths():
            if path and path.is_file():
                return str(path)
    return found


def vite_ready() -> bool:
    address = urlsplit(VITE_URL)
    connection = http.client.HTTPConnection(address.hostname, address.port, timeout=1)
    try:
        connection.request("HEAD", "/")
        response = connection.getresponse()
        expected = hashlib.sha256(DESKTOP.resolve().as_posix().encode()).hexdigest()
        if response.getheader("X-Yunbao-Dev-Workspace") != expected:
            raise RuntimeError(
                f"{VITE_URL} is occupied by another or older dev server. "
                "Use this checkout's Vite server before launching Tauri."
            )
        if response.status != 200:
            raise RuntimeError(f"This checkout's Vite returned HTTP {response.status} at {VITE_URL}.")
        return True
    except ConnectionRefusedError:
        return False
    finally:
        connection.close()


def start_vite() -> subprocess.Popen[bytes]:
    VITE_LOG.parent.mkdir(parents=True, exist_ok=True)
    creationflags = 0
    start_new_session = True
    if os.name == "nt":
        creationflags = subprocess.CREATE_NEW_PROCESS_GROUP
        start_new_session = False
    with VITE_LOG.open("ab") as log:
        return subprocess.Popen(
            [
                command("corepack"),
                "pnpm",
                "--filter",
                "@yunbao/workstation-desktop",
                "dev",
            ],
            cwd=REPO_ROOT,
            stdout=log,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            creationflags=creationflags,
            start_new_session=start_new_session,
        )


def wait_for_vite(proc: subprocess.Popen[bytes]) -> None:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if vite_ready():
            return
        if proc.poll() is not None:
            tail = ""
            try:
                tail = "".join(VITE_LOG.read_text(encoding="utf-8", errors="replace").splitlines(True)[-30:])
            except OSError:
                pass
            raise RuntimeError(f"Vite exited before {VITE_URL} became ready.\n{tail}")
        time.sleep(0.25)
    raise TimeoutError(f"Timed out waiting for Vite on {VITE_URL}. See {VITE_LOG}.")


def main() -> int:
    if vite_ready():
        print(f"[tauri-dev] Reusing this checkout's Vite on {VITE_URL}")
    else:
        proc = start_vite()
        wait_for_vite(proc)
        print(f"[tauri-dev] Vite ready at {VITE_URL} (pid {proc.pid}, log {VITE_LOG})")

    env = os.environ.copy()
    env.setdefault("CLUTCH_RUNTIME_MODE", "hybrid")
    env["YUNBAO_UV_BIN"] = resolve_uv()
    return subprocess.call(
        [command("corepack"), "pnpm", "tauri", "dev", "--no-dev-server-wait"],
        cwd=DESKTOP,
        env=env,
    )


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, RuntimeError, http.client.HTTPException) as exc:
        sys.exit(f"[tauri-dev] {exc}")
    except KeyboardInterrupt:
        raise SystemExit(130)
