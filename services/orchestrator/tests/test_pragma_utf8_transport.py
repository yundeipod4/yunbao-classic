"""Actual packaged command input must preserve multibyte text across pipe chunks."""

import asyncio
import json
import os
from pathlib import Path
from uuid import uuid4

import pytest


def team_save(home: Path, instructions: str = "Read the supplied evidence.") -> dict:
    expert = "expert:0000000000000001"
    return {
        "operation": "save", "pragmaHome": str(home), "externalRefs": [expert],
        "team": {
            "publicationId": str(uuid4()), "baseRevision": 0,
            "name": "Research", "description": "Transport test",
            "coordinatorRef": expert, "memberRefs": [expert],
            "instructions": instructions,
        },
    }


async def command(bundle: Path, script: str, payload: dict, *, split: bool = False) -> dict:
    process = await asyncio.create_subprocess_exec(
        str(bundle / "bin/node"), str(bundle / "host" / script),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    raw = json.dumps({"padding": "a" * 262144, **payload}, ensure_ascii=False).encode()
    if split:
        # Drain a full pipe before deliberately separating the first UTF-8 byte.
        boundary = raw.index("前".encode()) + 1
        process.stdin.write(raw[:boundary])
        await process.stdin.drain()
        await asyncio.sleep(0.1)
        process.stdin.write(raw[boundary:])
        await process.stdin.drain()
        process.stdin.close()
        stdout, stderr = await asyncio.wait_for(process.communicate(), 30)
    else:
        stdout, stderr = await asyncio.wait_for(process.communicate(raw), 30)
    assert stdout, stderr.decode()
    return json.loads(stdout)


@pytest.mark.parametrize("script", ["project-command.mjs", "read-source.mjs"])
async def test_packaged_input_preserves_split_unicode_paths(tmp_path: Path, script: str):
    target = os.environ.get("YUNBAO_TEST_PRAGMA_BUNDLE")
    if not target:
        pytest.skip("Supply the explicit candidate bundle for actual pipe tests")
    bundle = Path(target)
    home = tmp_path / "前端科研🧪"
    payload = {"operation": "get", "externalRefs": [], "pragmaHome": str(home)}
    if script == "read-source.mjs":
        mission = str(uuid4())
        (home / "data" / "missions" / mission).mkdir(parents=True)
        payload["record"] = {"runtime_ref": {"missionId": mission}}
    else:
        saved = await command(bundle, script, team_save(home))
        assert saved.get("project", {}).get("revision") == 1, saved
        payload["externalRefs"] = ["expert:0000000000000001"]
    original = await command(bundle, script, payload)
    fragmented = await command(bundle, script, payload, split=True)
    assert fragmented == original
    # A second, garbled root must never be created by a request for this home.
    assert [item.name for item in tmp_path.iterdir()] == [home.name]


async def test_packaged_team_instructions_survive_split_unicode(tmp_path: Path):
    target = os.environ.get("YUNBAO_TEST_PRAGMA_BUNDLE")
    if not target:
        pytest.skip("Supply the explicit candidate bundle for actual pipe tests")
    bundle = Path(target)
    instructions = "前端科研🧪：区分已查明的问题与尚未提供的材料。"
    saved = await command(
        bundle, "project-command.mjs", team_save(tmp_path, instructions), split=True,
    )
    assert saved.get("project", {}).get("revision") == 1, saved
    restored = await command(bundle, "project-command.mjs", {
        "operation": "get", "pragmaHome": str(tmp_path),
        "externalRefs": ["expert:0000000000000001"],
    })
    assert restored["project"]["resources"][0]["spec"]["instructions"] == instructions
