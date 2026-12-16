"""Keep SDK journal/output replay behind a consumable Host handshake."""

import json
from pathlib import Path
import subprocess


def test_original_observation_handshake_and_cleanup():
    repo = Path(__file__).resolve().parents[2]
    result = subprocess.run(
        ["node", str(repo / "scripts/tests/fixtures/pragma/observation-handshake.mjs"),
         "--repo", str(repo)],
        cwd=repo, capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    cases = [json.loads(line) for line in result.stdout.splitlines()][1:]
    assert len(cases) == 5
    assert all(not case["overflow"] and case["observationsRemaining"] == 0 for case in cases)
    assert cases[0]["missionReplay"] == 600
    assert cases[0]["outputs"] == 600
