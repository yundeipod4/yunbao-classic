"""Tests for context message compaction and archiving."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
import pytest
from fastapi.testclient import TestClient

from src.state import ClutchState, initial_state
from src.compaction import (_build_critical_context, _generate_llm_digest,
                            _build_task_state_context, _is_critical_message,
                            compact_run_messages, should_compact)


@pytest.fixture(autouse=True)
def _force_llm_plain_chat(monkeypatch: pytest.MonkeyPatch) -> None:
    """Plain-chat WS tests must not invoke the real local Claude CLI."""
    monkeypatch.setattr("src.engine_router.tool_available_for_routing", lambda _tool_id: False)


@pytest.mark.asyncio
async def test_critical_context_happy_path(monkeypatch: pytest.MonkeyPatch) -> None:
    state = initial_state("run_critical")
    state.update(status="awaiting_human", active_node_id="check_1",
                 changed_files=["src/app.py", "src/app.py"])
    messages = [
        {"agent": "Supervisor", "text": "Human approval: Approved, continuing workflow."},
        {"agent": "Builder", "text": "Updated.",
         "outputEvents": [{"type": "tool", "content": "write src/app.py"}]},
    ]
    critical_context = _build_critical_context(state, messages)
    router = SimpleNamespace(chat=lambda messages, model_id=None: {"content": "General summary."})
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    digest = await _generate_llm_digest(messages, critical_context=critical_context)

    assert "General summary." in digest
    assert "[files_changed] src/app.py" in digest
    assert "Human approval: Approved" in digest
    assert "tool=write src/app.py" in digest


def test_critical_context_empty_input() -> None:
    state = initial_state("run_empty")

    assert _build_critical_context(state, []) == []
    assert not _is_critical_message({})


def test_task_state_is_pinned_in_compaction_context() -> None:
    state = initial_state("run_task_state")
    state["agent_todos"] = [
        {"id": "1", "content": "Add state contract", "status": "completed"},
        {"id": "2", "content": "Preserve open work", "status": "in_progress"},
        {"id": "3", "content": "Render next step", "status": "pending"},
    ]
    state["agent_goal"] = {
        "title": "Migrate runtime foundation",
        "progress": 40,
        "done": False,
    }
    messages = [
        {
            "agent": "云宝助手",
            "text": "",
            "planCard": {
                "title": "Foundation plan",
                "status": "approved",
                "steps": ["State contract", "Compaction", "Work status"],
            },
        }
    ]

    lines = _build_critical_context(state, messages)
    joined = "\n".join(lines)

    assert "[task_state]" in joined
    assert "Foundation plan" in joined
    assert "Preserve open work" in joined
    assert "Render next step" in joined
    assert "Migrate runtime foundation" in joined
    assert _is_critical_message(messages[0])


@pytest.mark.parametrize("scenario", [
    "new_goal_without_plan", "current_plan_in_middle", "current_plan_in_tail",
    "boundary_in_tail", "archived_boundary", "ordinary_continue",
    "legacy_without_boundary",
])
def test_compaction_current_plan_respects_goal_scope(scenario: str) -> None:
    state = initial_state("run_goal_scope")
    old_plan = {"id": "old-plan", "text": "Historical plan evidence", "planCard": {
        "title": "OLD_PLAN", "status": "approved", "steps": ["OLD_STEP"],
    }}
    start = {"id": "new-goal", "agent": "User", "text": "New goal"}
    current_plan = {"id": "current-plan", "contentBlocks": [{
        "kind": "interaction-receipt", "interaction": "plan", "payload": {
            "title": "CURRENT_PLAN", "status": "approved", "steps": ["CURRENT_STEP"],
        },
    }]}
    tail = [{"id": f"tail-{index}", "text": "Continue"} for index in range(4)]
    state["agent_goal"] = {
        "title": "NEW_GOAL", "progress": 0, "done": False, "startMessageId": "new-goal",
    }
    state["messages"] = [{"id": "first"}, old_plan, start, *tail]
    expected_plan = ""
    if scenario in {"current_plan_in_middle", "ordinary_continue"}:
        state["messages"].insert(3, current_plan)
        expected_plan = "CURRENT_PLAN"
    elif scenario == "current_plan_in_tail":
        state["messages"].append(current_plan)
        expected_plan = "CURRENT_PLAN"
    elif scenario == "boundary_in_tail":
        state["messages"] = [{"id": "first"}, old_plan, *tail[:3], start]
    elif scenario == "archived_boundary":
        state["messages"] = [{"id": "first"}, old_plan, current_plan, *tail]
    elif scenario == "legacy_without_boundary":
        del state["agent_goal"]["startMessageId"]
        expected_plan = "OLD_PLAN"
    if scenario == "ordinary_continue":
        state["messages"].append({"id": "continue", "agent": "User", "text": "继续"})

    before = json.dumps(state, sort_keys=True)
    context = _build_task_state_context(state, state["messages"][1:-4])
    assert "goal=NEW_GOAL" in context
    if expected_plan:
        assert f"plan={expected_plan}" in context
    else:
        assert "; plan=" not in context
    if expected_plan != "OLD_PLAN":
        assert "OLD_PLAN" not in context
        assert "OLD_STEP" not in context
    assert json.dumps(state, sort_keys=True) == before


@pytest.mark.asyncio
async def test_compaction_keeps_old_plan_as_history_not_current_goal(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    state = initial_state("run_goal_scope_archive")
    state["agent_goal"] = {
        "title": "NEW_GOAL", "progress": 0, "done": False, "startMessageId": "new-goal",
    }
    originals = [
        {"id": "first", "agent": "User", "text": "Original request"},
        {"id": "old-plan", "agent": "Assistant", "text": "Historical plan",
         "planCard": {"title": "OLD_PLAN", "status": "approved", "steps": ["OLD_STEP"]}},
        {"id": "new-goal", "agent": "User", "text": "New goal"},
        *[{"id": f"tail-{i}", "agent": "User", "text": "Continue"} for i in range(4)],
    ]
    state["messages"] = originals.copy()
    captured: dict = {}

    async def summarize(messages, *, model_id=None, critical_context=None, cwd=None):
        captured["history"] = messages
        captured["context"] = critical_context
        return "\n".join(critical_context)

    monkeypatch.setattr("src.compaction.get_archive_dir", lambda _: tmp_path)
    monkeypatch.setattr("src.compaction._generate_llm_digest", summarize)
    monkeypatch.setattr("src.run_state_store.save_run_state", lambda _: None)
    await compact_run_messages(state["run_id"], state)
    current = next(line for line in captured["context"] if line.startswith("[task_state]"))
    assert "goal=NEW_GOAL" in current
    assert "OLD_PLAN" not in current
    assert captured["history"][0]["planCard"]["title"] == "OLD_PLAN"
    archive = tmp_path / f"{state['run_id']}.jsonl"
    archived = [json.loads(line) for line in archive.read_text().splitlines()]
    assert archived == originals
    assert state["messages"][-4:] == originals[-4:]
    assert state["agent_goal"]["startMessageId"] == "new-goal"


def test_sealed_trajectory_is_pinned_without_copying_raw_log_noise() -> None:
    state = initial_state("run_trajectory")
    messages = [
        {
            "id": "assistant_1",
            "agent": "云宝助手",
            "text": "Implemented and checked.",
            "rawOutput": "RAW_NOISE_SHOULD_NOT_ENTER_COMPACTION_CONTEXT",
            "toolSteps": [
                {
                    "id": "tool_1",
                    "tool": "run_terminal_cmd",
                    "status": "completed",
                    "title": "Run state tests",
                    "detail": "12 passed",
                }
            ],
            "verificationReport": {
                "title": "Focused checks",
                "conclusion": "passed",
                "steps": [{"id": "v1", "name": "state tests", "status": "passed"}],
            },
            "diffSummary": {
                "title": "Runtime contract",
                "files": [{"path": "src/state.py", "status": "M"}],
            },
        }
    ]

    lines = _build_critical_context(state, messages)
    joined = "\n".join(lines)

    assert _is_critical_message(messages[0])
    assert "tool=run_terminal_cmd" in joined
    assert "Run state tests" in joined
    assert "verification=passed" in joined
    assert "diff_files=src/state.py" in joined
    assert "RAW_NOISE_SHOULD_NOT_ENTER_COMPACTION_CONTEXT" not in joined


@pytest.mark.asyncio
async def test_critical_context_does_not_turn_llm_failure_into_success(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(*args, **kwargs):
        raise RuntimeError("tool unavailable")

    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=fail))
    critical_context = ["[critical_message] status=FAILED; text=Checks failed"]
    with pytest.raises(RuntimeError, match="压缩失败") as error:
        await _generate_llm_digest(
            [{"agent": "Evaluator", "text": "Checks failed"}],
            critical_context=critical_context,
        )
    assert str(error.value.__cause__) == "tool unavailable"


@pytest.mark.asyncio
async def test_generate_llm_digest_existing_usage_compatibility(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    router = SimpleNamespace(chat=lambda messages, model_id=None: {"content": "Legacy summary."})
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    digest = await _generate_llm_digest([{"agent": "User", "text": "Original call"}])

    assert digest == "Legacy summary."


@pytest.mark.asyncio
async def test_digest_does_not_expand_every_historical_tool_preview(monkeypatch):
    requests = []

    def summarize(messages, model_id=None):
        requests.append(messages)
        return "保留关键摘要"

    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    await _generate_llm_digest([{
        "id": "historical", "agent": "Assistant", "text": "旧的阶段结论", "toolSteps": [{
            "id": "old-tool", "tool": "read_file", "status": "completed", "detail": "OMIT_OLD_RAW_PREVIEW",
        }],
    }], critical_context=["原筛选的关键证据"])
    assert "旧的阶段结论" in requests[0][1]["content"]
    assert "原筛选的关键证据" in requests[0][1]["content"]
    assert "OMIT_OLD_RAW_PREVIEW" not in requests[0][1]["content"]


@pytest.mark.asyncio
async def test_digest_reads_canonical_answer_instead_of_stale_text(monkeypatch):
    def summarize(messages, model_id=None):
        assert "真实结论" in messages[1]["content"]
        assert "过时副本" not in messages[1]["content"]
        return "保留的总结"

    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=summarize))
    result = await _generate_llm_digest([{
        "agent": "Assistant", "text": "过时副本", "contentBlocks": [{
            "id": "answer", "seq": 0, "kind": "answer", "lifecycle": "sealed", "text": "真实结论",
        }],
    }])
    assert result == "保留的总结"


def test_should_compact() -> None:
    state = initial_state("run_test")
    # <= 5 messages, should always return False
    state["messages"] = [{"agent": "User", "text": "hello"}] * 5
    state["session_tokens"] = 20000
    assert not should_compact(state)

    # Lifetime usage does not describe the next request's context.
    state["messages"] = [{"agent": "User", "text": "hello"}] * 6
    state["session_tokens"] = 500_000
    assert not should_compact(state)

    # A genuinely large Chinese conversation still compacts.
    state["messages"] = [{"agent": "User", "text": "资料" * 10000}] * 6
    assert should_compact(state)


def test_compaction_estimate_uses_canonical_prose_not_stale_compatibility_text():
    state = initial_state("canonical-context")
    state["messages"] = [{"agent": "Assistant", "text": "stale", "contentBlocks": [{
        "id": f"answer-{i}", "kind": "answer", "seq": 0, "lifecycle": "sealed",
        "text": "资料" * 10000,
    }]} for i in range(6)]
    assert should_compact(state)


def test_small_model_window_caps_default_compaction_threshold():
    state = initial_state("small-window")
    state["context_window"] = 32_000
    state["messages"] = [{"agent": "User", "text": "中" * 5000}] * 6
    assert should_compact(state)


def test_compaction_uses_last_actual_chat_catalog_instead_of_fixed_allowance():
    from src.llm.context_usage import capture_model_requests, measure_model_request

    state = initial_state("measured-catalog")
    state["messages"] = [{"id": f"m-{i}", "agent": "User", "text": "hello"} for i in range(6)]
    with capture_model_requests(purpose="chat") as measured:
        with measure_model_request("fixture", "model", messages=[{"role": "system", "content": "规则" * 15_000}]):
            pass
    state["messages"].append({"id": "reply", "agent": "Assistant", "text": "done", "modelRequests": measured})
    assert should_compact(state, threshold=20_000)
    # The next assembled request can remove tools/prompts. Old maxima and
    # cumulative provider usage must not survive the actual catalog replacement.
    with capture_model_requests(purpose="chat") as small:
        with measure_model_request("fixture", "model", messages=[{"role": "system", "content": "short"}]):
            pass
    state["messages"][-1]["modelRequests"] = small
    assert not should_compact(state, threshold=4_000)


def test_compaction_reuses_expanded_user_measurement_without_rereading_file(tmp_path):
    from src.chat_history import history_for_llm
    from src.llm.context_usage import capture_model_requests, measure_model_request
    from src.compaction import _current_context_tokens, retained_compaction_state

    attachment = tmp_path / "source.txt"
    attachment.write_text("资料" * 15_000)
    state = initial_state("measured-attachment")
    state["messages"] = [{"id": f"m-{i}", "agent": "User", "text": "hello"} for i in range(8)]
    state["messages"][2]["text"] = f"[file: {attachment}]"
    actual = history_for_llm(state["messages"], expand_files=True, with_sources=True)
    with capture_model_requests(purpose="chat") as measured:
        with measure_model_request("fixture", "model", messages=actual):
            pass
    state["messages"].append({"id": "reply", "agent": "Assistant", "text": "done", "modelRequests": measured})
    attachment.unlink()
    assert _current_context_tokens(state) > 30_000
    digest = {"id": "digest", "agent": "System", "text": "summary", "metadata": {"origin": {"kind": "compaction_summary"}}}
    compacted = retained_compaction_state(state, digest, keep_count=4)
    assert _current_context_tokens(compacted) < 500


def test_compaction_never_borrows_child_or_previous_turn_request_measurements():
    state = initial_state("measurement-scope")
    state["messages"] = [{"id": f"m-{i}", "agent": "User", "text": "hello"} for i in range(6)]
    big = {"sequence": 1, "purpose": "subagent", "inputComposition": {"parts": [
        {"kind": "system", "estimatedTokens": 100_000}], "sources": {"items": []}}}
    state["messages"].append({"id": "reply", "agent": "Assistant", "text": "done", "modelRequests": {"requests": [big]}})
    assert not should_compact(state, threshold=4_000)
    big["purpose"] = "chat"
    state["messages"].append({"id": "new-reply", "agent": "Assistant", "text": "new engine, no measurement"})
    assert not should_compact(state, threshold=4_000)


@pytest.mark.asyncio
async def test_digest_uses_actual_attachment_assembly_and_refuses_missing_material(monkeypatch, tmp_path):
    from src.compaction import CompactionError

    path = tmp_path / "source.txt"
    path.write_text("SYNTHETIC ATTACHMENT BODY FOR SUMMARY")
    calls = []
    def chat(messages, **kwargs):
        calls.append(messages)
        return {"content": "summary"}
    monkeypatch.setattr("src.models_config.get_router", lambda: SimpleNamespace(chat=chat))
    await _generate_llm_digest([{"agent": "User", "text": f"[file: {path}]"}])
    assert "SYNTHETIC ATTACHMENT BODY FOR SUMMARY" in calls[0][1]["content"]
    path.unlink()
    with pytest.raises(CompactionError, match="附件"):
        await _generate_llm_digest([{"agent": "User", "text": f"[file: {path}]"}])
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_archive_failure_never_folds_or_summarizes_messages(monkeypatch, tmp_path):
    from copy import deepcopy
    import builtins

    state = initial_state("archive-failure")
    state["messages"] = [{"id": f"m-{i}", "agent": "User", "text": str(i)} for i in range(8)]
    before = deepcopy(state)
    monkeypatch.setattr("src.compaction.get_archive_dir", lambda _run: tmp_path)
    original_open = builtins.open

    def fail_archive(path, *args, **kwargs):
        if Path(path) == tmp_path / "archive-failure.jsonl":
            raise OSError("disk full")
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", fail_archive)

    async def forbidden_summary(*args, **kwargs):
        pytest.fail("Archive must succeed before requesting a summary")

    monkeypatch.setattr("src.compaction._generate_llm_digest", forbidden_summary)
    with pytest.raises(RuntimeError, match="归档失败"):
        await compact_run_messages("archive-failure", state)
    assert state == before


def test_should_compact_with_env_override(monkeypatch: pytest.MonkeyPatch) -> None:
    state = initial_state("run_test")
    state["messages"] = [{"agent": "User", "text": "中" * 1000}] * 6
    state["session_tokens"] = 5000

    # Actual short history is below the default; lifetime usage is irrelevant.
    assert not should_compact(state)

    # Override threshold to 4000
    monkeypatch.setenv("CLUTCH_COMPACT_THRESHOLD", "4000")
    assert should_compact(state)

    # Invalid override falls back to the normal threshold.
    monkeypatch.setenv("CLUTCH_COMPACT_THRESHOLD", "invalid")
    assert not should_compact(state)


@pytest.mark.asyncio
async def test_compact_run_messages_too_short() -> None:
    state = initial_state("run_test")
    state["messages"] = [{"agent": "User", "text": "hello"}] * 5
    state["session_tokens"] = 20000

    new_state = await compact_run_messages("run_test", state)
    # returned unchanged
    assert len(new_state["messages"]) == 5
    assert new_state["session_tokens"] == 20000


def test_compaction_archive_uses_run_workspace_after_active_switch(tmp_path: Path) -> None:
    from src import run_history, workspace
    from src.compaction import get_archive_dir

    original = tmp_path / "original"
    current = tmp_path / "current"
    original.mkdir()
    current.mkdir()
    original_entry = workspace.add_workspace(str(original))
    run_history.upsert_session(
        {
            "run_id": "run_compact_background",
            "workspace_id": original_entry["id"],
            "title": "压缩中的后台任务",
        }
    )
    workspace.add_workspace(str(current))

    archive_dir = get_archive_dir("run_compact_background")

    assert archive_dir == original / "runs" / "archive"


@pytest.mark.asyncio
async def test_compact_run_messages_success(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    # Set up active workspace mock so that get_archive_dir uses workspace path
    workspace_dir = tmp_path / "my_project"
    workspace_dir.mkdir()

    def mock_get_workspace():
        return {
            "id": "ws_123",
            "workspace_path": str(workspace_dir),
            "name": "my_project"
        }

    monkeypatch.setattr("src.workspace.get_workspace", mock_get_workspace)

    # Set up initial state with 8 messages
    state = initial_state("run_test")
    state["messages"] = [
        {"id": "msg_0", "agent": "System", "text": "Initial task instructions"},
        {"id": "msg_1", "agent": "User", "text": "Message 1"},
        {"id": "msg_2", "agent": "The Artist", "text": "Message 2", "toolSteps": [{
            "id": "skill-read", "tool": "read_skill", "status": "completed",
            "skillRead": {"key": "skills/review", "path": "/skills/review/SKILL.md",
                          "readAt": "2026-09-17T00:00:00Z", "declaredVersion": "2.1",
                          "bodyCharacters": 123, "source": "registered_skill_file"},
        }]},
        {"id": "msg_3", "agent": "User", "text": "Message 3"},
        {"id": "msg_4", "agent": "User", "text": "Message 4"},
        {"id": "msg_5", "agent": "The Artist", "text": "Message 5"},
        {"id": "msg_6", "agent": "User", "text": "Message 6"},
        {"id": "msg_7", "agent": "The Artist", "text": "Message 7"},
    ]
    state.update(token_input=3000, token_output=17000, session_tokens=20000, session_cost_usd=1.25)

    # Mock router.chat to return a specific digest
    class FakeRouter:
        def chat(self, messages: list[dict[str, str]], model_id: str | None = None) -> dict[str, str]:
            # Verify the structure passed to LLM
            assert len(messages) == 2
            assert messages[0]["role"] == "system"
            assert "Summarize the following AI agent conversation" in messages[0]["content"]
            assert "User: Message 1" in messages[1]["content"]
            assert "The Artist: Message 2" in messages[1]["content"]
            assert "User: Message 3" in messages[1]["content"]
            # messages[-4:] are NOT summarized: User 4, Artist 5, User 6, Artist 7
            assert "Message 4" not in messages[1]["content"]
            return {"content": "LLM digest summary text here"}

    monkeypatch.setattr("src.models_config.get_router", lambda: FakeRouter())

    original_skill_steps = state["messages"][2]["toolSteps"]
    # Perform compaction
    new_state = await compact_run_messages("run_test", state)

    # Verify state updates
    # Readable history retains all eight originals and the summary event.
    assert len(new_state["messages"]) == 9
    assert new_state["messages"][0]["id"] == "msg_0"

    digest_msg = new_state["messages"][-5]
    assert digest_msg["agent"] == "System"
    assert "LLM digest summary text here" in digest_msg["text"]
    assert "runs/archive/run_test.jsonl" in digest_msg["text"]
    assert "上下文已压缩" in digest_msg["text"]
    assert digest_msg["badge_text"] == "上下文压缩摘要"
    assert digest_msg["badgeText"] == "上下文压缩摘要"
    assert digest_msg["metadata"]["origin"]["kind"] == "compaction_summary"


    # Last 4 messages preserved: msg_4, msg_5, msg_6, msg_7
    assert [m["id"] for m in new_state["messages"][-4:]] == [f"msg_{i}" for i in range(4, 8)]
    from src.chat_history import model_request_messages
    assert len(model_request_messages(new_state["messages"])) == 6

    # Folding context must not erase the lifetime usage ledger or invent cost.
    assert new_state["token_input"] == 3000
    assert new_state["token_output"] == 17000
    assert new_state["session_tokens"] == 20000
    assert new_state["session_cost_usd"] == 1.25
    from src.compaction import _current_context_tokens
    assert new_state["context_used"] == _current_context_tokens(new_state)
    assert 0 < new_state["context_used"] < 6000
    assert new_state["context_used"] == digest_msg["metadata"]["origin"]["tokensAfter"]

    # Verify archive file contents
    archive_file = workspace_dir / "runs" / "archive" / "run_test.jsonl"
    assert archive_file.is_file()
    lines = archive_file.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 8
    first_archived = json.loads(lines[0])
    assert first_archived["id"] == "msg_0"
    last_archived = json.loads(lines[-1])
    assert last_archived["id"] == "msg_7"
    assert json.loads(lines[2])["toolSteps"] == original_skill_steps


@pytest.mark.asyncio
async def test_task_record_reader_consumes_two_original_compactions_without_writes(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    from copy import deepcopy

    from src import run_history, workspace
    from src.run_state_store import load_run_state
    from src.task_notes_sources import capture_note_diagnostics, read_note_archive

    project = tmp_path / "original-project"
    project.mkdir()
    entry = workspace.add_workspace(str(project))
    run_history.upsert_session({
        "run_id": "run-reader", "workspace_id": entry["id"], "title": "Two compactions",
    })

    async def deterministic_digest(*args, **kwargs):
        return "生成摘要不能冒充原始来源"

    monkeypatch.setattr("src.compaction._generate_llm_digest", deterministic_digest)
    originals = [
        {"id": f"m-{i}", "agent": "User", "text": f"原始事实 {i}"} for i in range(12)
    ]
    state = initial_state("run-reader")
    state.update(workspace_id=entry["id"], workspace_path=str(project), messages=originals[:8])
    await compact_run_messages("run-reader", state)
    first_digest = state["messages"][-5]["id"]
    state["messages"].extend(originals[8:])
    await compact_run_messages("run-reader", state)
    last_digest = state["messages"][-5]["id"]
    before = deepcopy(load_run_state("run-reader"))
    files = {str(p): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}

    result = capture_note_diagnostics(before, archive=read_note_archive(before))

    message_ids = [s.key.message_id for s in result.sources if s.key.kind == "message"]
    assert set(message_ids) == {*(m["id"] for m in originals), first_digest, last_digest}
    assert len(message_ids) == 14
    assert "生成摘要不能冒充原始来源" not in result.model_dump_json()
    assert load_run_state("run-reader") == before
    assert files == {str(p): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}


@pytest.mark.asyncio
async def test_compact_run_messages_rejects_count_only_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    # Set up initial state with 8 messages
    state = initial_state("run_test_fallback")
    state["messages"] = [
        {"id": "msg_0", "agent": "System", "text": "Initial task instructions"},
        {"id": "msg_1", "agent": "User", "text": "Message 1"},
        {"id": "msg_2", "agent": "The Artist", "text": "Message 2"},
        {"id": "msg_3", "agent": "User", "text": "Message 3"},
        {"id": "msg_4", "agent": "User", "text": "Message 4"},
        {"id": "msg_5", "agent": "The Artist", "text": "Message 5"},
        {"id": "msg_6", "agent": "User", "text": "Message 6"},
        {"id": "msg_7", "agent": "The Artist", "text": "Message 7"},
    ]
    state["session_tokens"] = 20000

    # Mock router.chat to raise Exception
    class BrokenRouter:
        def chat(self, messages, model_id=None):
            raise RuntimeError("API failure")

    monkeypatch.setattr("src.models_config.get_router", lambda: BrokenRouter())

    with pytest.raises(RuntimeError, match="压缩失败"):
        await compact_run_messages("run_test_fallback", state)
    assert [msg["id"] for msg in state["messages"]] == [f"msg_{i}" for i in range(8)]
    assert state["session_tokens"] == 20000


@pytest.mark.parametrize("force_compaction", [False, True])
def test_ws_plain_chat_compaction_integration(monkeypatch, force_compaction) -> None:
    from src.main import _run_states, app

    # 1. Setup mock router that returns an echo response or summary
    class EchoRouter:
        def resolve_for_model(self, model_id=None):
            from src.llm.router import LLMProviderRouter
            spec = self.get_active_model()
            models = getattr(self, "_models", {spec.id: spec})
            return LLMProviderRouter(_models=models, _active_model_id=spec.id).resolve_for_model(model_id)

        def get_active_model(self):
            from src.llm.router import ModelSpec
            return ModelSpec(
                id="test-model",
                name="Test Model",
                api_model="test-api-model",
                model_kind="chat",
                provider_id="custom", base_url="https://fixture.invalid", capabilities=("text",),
            )

        def get_api_key(self, _provider):
            return None

        @property
        def active_model_id(self) -> str:
            return "test-model"

        def chat(self, messages: list[dict[str, str]], model_id: str | None = None) -> str:
            # If system message is present, it's the compaction request!
            if messages[0]["role"] == "system" and "Summarize" in messages[0]["content"]:
                return "Mocked summary of conversation"
            # Otherwise it's regular chat
            return "Mocked reply"

    monkeypatch.setattr("src.models_config.get_router", lambda: EchoRouter())
    if force_compaction:
        monkeypatch.setenv("CLUTCH_COMPACT_THRESHOLD", "10")
    else:
        monkeypatch.delenv("CLUTCH_COMPACT_THRESHOLD", raising=False)

    # 2. Setup state with 6 messages
    # This ensures len(messages) > 5 and token counts will trigger compaction
    run_id = "run_compaction_int_test"
    state = initial_state(run_id)
    state["messages"] = [
        {"id": "msg_0", "agent": "System", "text": "Start instruction"},
        {"id": "msg_1", "agent": "User", "text": "Message one"},
        {"id": "msg_2", "agent": "Clutch Agent", "text": "Message two"},
        {"id": "msg_3", "agent": "User", "text": "Message three"},
        {"id": "msg_4", "agent": "Clutch Agent", "text": "Message four"},
        {"id": "msg_5", "agent": "User", "text": "Message five"},
    ]
    state["token_input"] = 50
    state["token_output"] = 50
    state["session_tokens"] = 500_000
    _run_states[run_id] = state

    client = TestClient(app)
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        ws.receive_json()  # initial state_patch
        ws.send_json({"text": "User message triggering reply"})

        # Collect events until status is idle
        events = []
        while True:
            event = ws.receive_json()
            events.append(event)
            if (
                event.get("event") == "state_patch"
                and event.get("data", {}).get("patch", {}).get("status") == "idle"
            ):
                break

    # Find the state patch where compaction was applied
    compaction_patches = [
        e["data"]["patch"]
        for e in events
        if e["event"] == "state_patch" and "messages" in e["data"].get("patch", {})
    ]

    # The authoritative patch keeps originals, including after reconnect.
    final_messages = compaction_patches[-1]["messages"]

    if not force_compaction:
        expected_ids = {f"msg_{i}" for i in range(6)}
        for patch in compaction_patches:
            assert expected_ids <= {message["id"] for message in patch["messages"]}
        assert len(final_messages) == 8
        with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
            restored = ws.receive_json()["data"]["patch"]["messages"]
            assert [message["id"] for message in restored] == [message["id"] for message in final_messages]
        return

    assert len(final_messages) == 9
    assert final_messages[0]["text"] == "Start instruction"
    assert "Mocked summary of conversation" in final_messages[-5]["text"]
    assert "上下文已压缩" in final_messages[-5]["text"]
    assert {f"msg_{i}" for i in range(6)} <= {m["id"] for m in final_messages}
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        restored = ws.receive_json()["data"]["patch"]["messages"]
        assert [m["id"] for m in restored] == [m["id"] for m in final_messages]
