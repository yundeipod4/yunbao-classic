from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[2]
TAURI_E2E_SCRIPT = REPO_ROOT / "scripts" / "tauri-e2e.sh"
SCHEMA_NAMES = (
    "acl-manifests.json",
    "capabilities.json",
    "desktop-schema.json",
    "macOS-schema.json",
)


def test_tauri_e2e_restores_temporary_capability_and_schemas(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    script_dir = repo / "scripts"
    desktop = repo / "apps" / "desktop"
    capabilities = desktop / "src-tauri" / "capabilities"
    e2e_capabilities = desktop / "src-tauri" / "e2e-capabilities"
    schemas = desktop / "src-tauri" / "gen" / "schemas"
    fake_bin = tmp_path / "bin"

    for directory in (
        script_dir,
        capabilities,
        e2e_capabilities,
        schemas,
        fake_bin,
    ):
        directory.mkdir(parents=True, exist_ok=True)

    copied_script = script_dir / "tauri-e2e.sh"
    shutil.copy2(TAURI_E2E_SCRIPT, copied_script)
    copied_script.chmod(0o755)
    (e2e_capabilities / "e2e.json").write_text('{"identifier":"e2e"}\n')

    expected_schema_contents = {
        name: f'{{"before":"{name}"}}\n' for name in SCHEMA_NAMES
    }
    for name, content in expected_schema_contents.items():
        (schemas / name).write_text(content)

    fake_pnpm = fake_bin / "pnpm"
    fake_pnpm.write_text(
        "#!/bin/sh\n"
        "for schema in src-tauri/gen/schemas/*.json; do\n"
        "  printf '%s\\n' '{\"during\":\"e2e\"}' > \"$schema\"\n"
        "done\n"
    )
    fake_pnpm.chmod(0o755)

    env = os.environ.copy()
    env["PATH"] = f"{fake_bin}:{env['PATH']}"
    subprocess.run([str(copied_script)], check=True, env=env)

    assert not (capabilities / "e2e.json").exists()
    for name, expected in expected_schema_contents.items():
        assert (schemas / name).read_text() == expected


@pytest.mark.parametrize("runner", ["run-e2e.sh", "run-e2e-real.sh"])
@pytest.mark.parametrize("port_status, message", [(0, "occupied"), (2, "Cannot inspect")])
def test_e2e_refuses_occupied_ports_before_setup_or_cleanup(
    tmp_path: Path, runner: str, port_status: int, message: str,
) -> None:
    """Exercise the entry, intercept destructive commands; never touch real ports."""
    repo = tmp_path / "repo"
    scripts = repo / "scripts"
    fake_bin = tmp_path / "bin"
    scripts.mkdir(parents=True)
    fake_bin.mkdir()
    for name in (runner, "e2e-processes.sh"):
        shutil.copy2(REPO_ROOT / "scripts" / name, scripts / name)
    trace = tmp_path / "trace"
    for name in ("e2e-preflight.sh", "e2e-sandbox-setup.sh"):
        path = scripts / name
        path.write_text('#!/bin/sh\necho setup >> "$TRACE"\nexit 91\n')
        path.chmod(0o755)
    for name, body in {
        "lsof": f"echo 999999; exit {port_status}",
        "pkill": 'echo unowned-kill >> "$TRACE"; exit 97',
        "xargs": 'echo unowned-kill >> "$TRACE"; exit 97',
    }.items():
        path = fake_bin / name
        path.write_text(f"#!/bin/sh\n{body}\n")
        path.chmod(0o755)
    result = subprocess.run(
        ["bash", str(scripts / runner)], cwd=repo, capture_output=True, text=True,
        env={**os.environ, "PATH": f"{fake_bin}:{os.environ['PATH']}", "TRACE": str(trace)},
        timeout=10,
    )
    assert result.returncode != 0
    assert message in result.stderr
    assert not trace.exists(), "refusal must precede setup, credentials and cleanup"


def test_e2e_cleanup_stops_only_the_owned_process_tree(tmp_path: Path) -> None:
    helper = REPO_ROOT / "scripts/e2e-processes.sh"
    assert helper.exists()
    unrelated = subprocess.Popen(["sleep", "300"])
    try:
        result = subprocess.run(
            ["bash", "-c", 'source "$1"; '
             '(sleep 300 & echo $! > "$2"; wait) & owned=$!; '
             'while [[ ! -s "$2" ]]; do sleep 0.01; done; child=$(cat "$2"); '
             'kill_process_tree "$owned"; '
             '! kill -0 "$owned" 2>/dev/null && ! kill -0 "$child" 2>/dev/null',
             "e2e-test", str(helper), str(tmp_path / "child.pid")],
            capture_output=True, text=True, timeout=10,
        )
        assert result.returncode == 0, result.stderr
        assert unrelated.poll() is None
    finally:
        unrelated.terminate()
        unrelated.wait(timeout=5)
