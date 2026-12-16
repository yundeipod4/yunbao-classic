from __future__ import annotations

from copy import deepcopy

import pytest

from src.terminal_dispatch_runtime import finalize_handoff_dispatch


def _handoff_state() -> dict[str, object]:
    return {
        "run_id": "run-terminal",
        "dispatch_log": [
            {
                "id": "dispatch-1",
                "target": "OpenCode",
                "step_status": "generating_handoff",
            }
        ],
        "pty_lanes": [
            {
                "lane_id": "source",
                "agent_type": "claude-cli",
                "configured_agent_name": "Claude Code",
                "status": "running",
                "focused": True,
                "collapsed": False,
            },
            {
                "lane_id": "target",
                "agent_type": "opencode-cli",
                "configured_agent_name": "OpenCode",
                "status": "booting",
                "focused": False,
                "collapsed": True,
            },
        ],
    }


@pytest.mark.asyncio
async def test_finalize_handoff_overwrites_fallback_then_reveals_target(tmp_path):
    current = _handoff_state()
    published: list[dict[str, object]] = []
    writer_calls: list[dict[str, object]] = []

    def writer(_workspace_path, **kwargs):
        writer_calls.append(kwargs)
        return ".clutch/handoffs/existing.md", "existing.md"

    def apply_patch(_run_id, patch):
        current.update(deepcopy(patch))
        return deepcopy(current)

    async def publish(_run_id, _state, patch):
        published.append(deepcopy(patch))

    patch = await finalize_handoff_dispatch(
        run_id="run-terminal",
        workspace_path=str(tmp_path),
        sources=["Claude Code"],
        target="OpenCode",
        task="continue",
        prompt="handoff",
        file_refs=[],
        dispatch_history=[],
        lane_transcripts=[],
        chat_messages=[{"agent": "User", "text": "preserve data"}],
        custom_file_name="existing.md",
        entry_id="dispatch-1",
        load_state=lambda _run_id: deepcopy(current),
        apply_state_patch=apply_patch,
        publish_state_patch=publish,
        writer=writer,
    )

    assert writer_calls[0]["skip_llm_summary"] is False
    assert writer_calls[0]["custom_file_name"] == "existing.md"
    assert writer_calls[0]["chat_messages"] == [
        {"agent": "User", "text": "preserve data"}
    ]
    assert patch["dispatch_log"][0]["step_status"] == "opening_terminal"
    source, target = patch["pty_lanes"]
    assert source["collapsed"] is True
    assert target["collapsed"] is False
    assert target["focused"] is True
    assert patch["focused_lane_id"] == "target"
    assert published == [patch]


@pytest.mark.asyncio
async def test_finalize_handoff_keeps_fallback_usable_when_summary_fails(tmp_path):
    current = _handoff_state()

    def writer(_workspace_path, **_kwargs):
        raise RuntimeError("provider unavailable")

    def apply_patch(_run_id, patch):
        current.update(deepcopy(patch))
        return deepcopy(current)

    async def publish(_run_id, _state, _patch):
        return None

    patch = await finalize_handoff_dispatch(
        run_id="run-terminal",
        workspace_path=str(tmp_path),
        sources=["Claude Code"],
        target="OpenCode",
        task="continue",
        prompt="handoff",
        file_refs=[],
        dispatch_history=[],
        lane_transcripts=[],
        chat_messages=[],
        custom_file_name="existing.md",
        entry_id="dispatch-1",
        load_state=lambda _run_id: deepcopy(current),
        apply_state_patch=apply_patch,
        publish_state_patch=publish,
        writer=writer,
    )

    entry = patch["dispatch_log"][0]
    assert entry["step_status"] == "opening_terminal"
    assert entry["handoff_error"] == "provider unavailable"
    assert patch["focused_lane_id"] == "target"


@pytest.mark.asyncio
@pytest.mark.parametrize("step_status", ["generating_handoff", "done"])
async def test_finalize_targets_exact_lane_and_does_not_reopen_delivered_dispatch(tmp_path, step_status):
    current = _handoff_state()
    current["dispatch_log"][0].update(target_lane_id="target", step_status=step_status)
    current["pty_lanes"].insert(1, {
        "lane_id": "another-profile", "agent_type": "opencode-cli",
        "configured_agent_id": "other", "configured_agent_name": "OpenCode",
        "status": "running", "focused": False, "collapsed": True,
    })
    current["pty_lanes"][-1]["configured_agent_name"] = "Selected OpenCode"
    published = []

    async def publish(_run_id, _state, patch):
        published.append(patch)

    patch = await finalize_handoff_dispatch(
        run_id="run-terminal", workspace_path=str(tmp_path), sources=["Claude Code"],
        target="OpenCode", task="continue", prompt="handoff", file_refs=[],
        dispatch_history=[], lane_transcripts=[], chat_messages=[], custom_file_name="existing.md",
        entry_id="dispatch-1", load_state=lambda _: deepcopy(current),
        apply_state_patch=lambda _, patch: {**current, **patch}, publish_state_patch=publish,
        writer=lambda *_a, **_kw: ("existing.md", "existing.md"),
    )
    if step_status == "done":
        assert patch == {} and published == []
    else:
        assert patch["focused_lane_id"] == "target"
