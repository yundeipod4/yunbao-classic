"""The validation hook must not leak its repository into Git test fixtures."""

import os
from pathlib import Path
import subprocess


def test_verify_runs_without_inherited_repository_environment(tmp_path):
    source = Path(__file__).resolve().parents[2]
    repo = tmp_path / "release"
    repo.mkdir()
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    app = repo / "apps/desktop/src/App.tsx"
    app.parent.mkdir(parents=True)
    app.write_text("export {}\n")
    subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
    scripts = repo / "scripts"
    scripts.mkdir()
    fixture = tmp_path / "fixture"
    fixture.mkdir()
    result = tmp_path / "actual-git-dir"
    verify = scripts / "verify.sh"
    verify.write_text(
        '#!/bin/sh\nset -e\ngit init -q "$FIXTURE"\n'
        'git -C "$FIXTURE" rev-parse --absolute-git-dir > "$RESULT"\n'
    )
    verify.chmod(0o755)
    drift = scripts / "check-doc-drift.sh"
    drift.write_text("#!/bin/sh\nexit 0\n")
    drift.chmod(0o755)
    environment = {**os.environ, "GIT_DIR": str(repo / ".git"),
                   "GIT_WORK_TREE": str(repo), "GIT_INDEX_FILE": str(repo / ".git/index"),
                   "FIXTURE": str(fixture), "RESULT": str(result)}
    subprocess.run(["sh", str(source / ".husky/pre-commit")], cwd=repo,
                   env=environment, check=True, capture_output=True)
    assert Path(result.read_text().strip()) == fixture / ".git"
