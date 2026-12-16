"""Opt-in checks use the original request owner, never a polling model loop."""

import asyncio
import json
from copy import deepcopy
from dataclasses import replace

import pytest

from src import task_notes_service as service, task_notes_store as store
from src.task_notes import TaskNoteError
from test_task_notes_service import check_candidate, evolution_candidate, merge, router_for, state


@pytest.fixture
def watch_case():
    service.resume_note_updates()
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    current = {**state(), "status": "idle", "assistant_stream": {"turn_id": "turn-0"}}
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        if json.loads(kwargs["messages"][1]["content"]).get("purpose", "organize") == "organize":
            return json.dumps({"updates": [], "creates": [], "evolution": {
                "overview": evolution_candidate()["evolution"]["overview"],
                "mainline": original.evolution.mainline, "creates": [], "updates": [],
            }})
        return json.dumps(check_candidate())

    router = router_for(response)
    limits = service.note_watch_limits("chosen", router)
    service.configure_note_watch(current, enabled=True, model_id="chosen", limits=limits, router=router)
    yield current, original, calls, router
    service.resume_note_updates()


def advance(current, number, *, feedback=False):
    current["assistant_stream"] = {"turn_id": f"turn-{number}"}
    if feedback:
        current["messages"].append({"id": f"feedback-{number}", "agent": "User", "text": "先看安装缺口",
                                    "metadata": {"steer": {"turnId": f"turn-{number}"}}})
    current["messages"].append({"id": f"new-{number}", "agent": "Assistant",
                                "turnId": f"turn-{number}", "text": "继续核对安装体验，未报告完成。"})


def trigger(current, router):
    return service.check_note_watch(current, router_factory=lambda: router, check_current=lambda: None)


async def test_watch_refreshes_trajectory_without_chaining_or_losing_unread_check(watch_case):
    current, original, calls, router = watch_case
    advance(current, 1)
    await trigger(current, router)
    attention = service.note_attention("run-a")

    async def organize(**kwargs):
        calls.append(kwargs)
        assert json.loads(kwargs["messages"][1]["content"]).get("purpose", "organize") == "organize"
        progress = {"text": "已有修复，安装仍待核对", "basis": "inference",
                    "sources": [{"key": {"kind": "message", "run_id": "run-a", "message_id": "new-2"},
                                 "excerpt": "继续核对安装体验，未报告完成。"}]}
        return json.dumps({"updates": [], "creates": [], "evolution": {
            "overview": progress, "mainline": original.evolution.mainline,
            "creates": [{"key": "installation", "kind": "branch", "title": "安装体验补验",
                         "origin_node_id": original.evolution.mainline[-1],
                         "report": {"summary": progress, "instruction": None, "choice": None, "result": None,
                                    "status": "awaiting", "evidence_refs": [], "remaining_questions": [progress],
                                    "return_to_node_id": None}}], "updates": [],
        }})

    router._async_chat = organize
    advance(current, 2)
    task = trigger(current, router)
    assert service.note_operation("run-a").purpose == "organize"
    await task
    saved = store.load("run-a")
    assert len(calls) == 2 and len(saved.checks) == 1
    assert len(saved.evolution.summaries) == 2
    assert saved.evolution.summaries[0] == original.evolution.summaries[0]
    assert saved.evolution.summaries[-1].source_range.last_message_id == "new-2"
    assert saved.evolution.mainline == original.evolution.mainline
    assert saved.evolution.nodes[-1].kind == "branch"
    assert saved.evolution.nodes[-1].origin_node_id == original.evolution.mainline[-1]
    assert saved.evolution.nodes[-1].reports[0].summary.sources[0].key.message_id == "new-2"
    assert service.note_attention("run-a") == attention
    assert service.note_watch("run-a").remaining == 2
    assert trigger(current, router) is None


@pytest.mark.parametrize("outcome", ["stop", "failed"])
async def test_automatic_organization_failure_or_stop_preserves_original_goal_and_check(watch_case, outcome):
    current, _, calls, router = watch_case
    advance(current, 1)
    await trigger(current, router)
    before = store.load("run-a")
    started = asyncio.Event()

    async def response(**kwargs):
        calls.append(kwargs)
        started.set()
        if outcome == "failed":
            return "not JSON"
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            return json.dumps({"updates": [], "creates": []})

    router._async_chat = response
    advance(current, 2)
    task = trigger(current, router)
    assert service.note_operation("run-a").purpose == "organize"
    await asyncio.wait_for(started.wait(), 1)
    if outcome == "stop":
        service.cancel_note_update("run-a")
    with pytest.raises(asyncio.CancelledError if outcome == "stop" else TaskNoteError):
        await task
    assert store.load("run-a") == before
    assert len(calls) == 2 and not service.note_watch("run-a").enabled
    advance(current, 3)
    assert trigger(current, router) is None


async def test_attention_is_saved_sourced_and_same_evidence_does_not_notify_again(watch_case):
    current, _, calls, router = watch_case
    assert service.note_attention("run-a") is None
    advance(current, 1)
    await trigger(current, router)
    attention = service.note_attention("run-a")
    saved = store.load("run-a")
    assert attention.document_id == saved.id
    assert attention.request_id == saved.checks[-1].request_id
    assert attention.finding_ids == [saved.checks[-1].findings[0].id]
    assert service.acknowledge_note_attention("run-a", "different-check") == attention
    assert service.acknowledge_note_attention("run-a", attention.request_id) is None
    advance(current, 2, feedback=True)
    await trigger(current, router)
    assert len(calls) == 2 and service.note_attention("run-a") is None
    assert len(store.load("run-a").checks) == 2, "quiet is not deletion"


@pytest.mark.parametrize("field", ["impact", "next_step"])
async def test_new_delivery_evidence_notifies_without_another_user_reminder(watch_case, field):
    current, original, calls, router = watch_case
    advance(current, 1)
    await trigger(current, router)
    first = service.note_attention("run-a")
    service.acknowledge_note_attention("run-a", first.request_id)
    advance(current, 2)
    await trigger(current, router)  # Ordinary work also gets a later check.

    candidate = check_candidate()
    candidate["check"]["findings"][0][field]["sources"] = [{
        "key": {"kind": "message", "run_id": "run-a", "message_id": "new-3"},
        "excerpt": "继续核对安装体验，未报告完成。",
    }]

    async def response(**kwargs):
        calls.append(kwargs)
        assert json.loads(kwargs["messages"][1]["content"])["purpose"] == "check"
        return json.dumps(candidate)

    router._async_chat = response
    advance(current, 3)
    before = deepcopy(current)
    await trigger(current, router)
    saved = store.load("run-a")
    attention = service.note_attention("run-a")
    assert attention is not None, "new delivery evidence must not depend on which comparison field cites it"
    assert attention.request_id == saved.checks[-1].request_id
    assert attention.finding_ids == [saved.checks[-1].findings[0].id]
    assert len(calls) == 3 and len(saved.checks) == 2
    assert saved.evolution.nodes == original.evolution.nodes and saved.entries == original.entries
    assert current == before, "observation does not steer the main task"
    assert trigger(current, router) is None


@pytest.mark.parametrize("field", ["impact", "next_step"])
async def test_moving_delivery_evidence_to_conclusion_does_not_repeat_attention(watch_case, field):
    current, _, calls, router = watch_case
    candidate = check_candidate()
    candidate["check"]["findings"][0][field]["sources"] = [{
        "key": {"kind": "message", "run_id": "run-a", "message_id": "m3"},
        "excerpt": "暂停又失效了",
    }]

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(candidate)

    router._async_chat = response
    advance(current, 1)
    await trigger(current, router)
    first = service.note_attention("run-a")
    service.acknowledge_note_attention("run-a", first.request_id)
    candidate["check"]["findings"][0]["conclusion"]["sources"] = deepcopy(
        candidate["check"]["findings"][0][field]["sources"])
    candidate["check"]["findings"][0]["conclusion"]["text"] = "已记录的安装问题仍待核对"
    advance(current, 2, feedback=True)
    await trigger(current, router)
    assert len(calls) == 2 and len(store.load("run-a").checks) == 2
    assert service.note_attention("run-a") is None, "changed wording or field placement is not new evidence"


@pytest.mark.parametrize("signal", ["steer", "compaction", "correction", "missing_boundary"])
async def test_explicit_feedback_or_unknown_coverage_takes_check_priority(watch_case, signal):
    current, _, calls, router = watch_case
    advance(current, 1)
    await trigger(current, router)
    if signal == "steer":
        advance(current, 2, feedback=True)
    else:
        if signal == "compaction":
            current["messages"].append({"id": "compact", "agent": "System", "text": "接续公开摘要",
                                        "metadata": {"origin": {"kind": "compaction_summary"}}})
        elif signal == "correction":
            from test_task_notes_service import correction_case

            _, _, material, _ = correction_case()
            current["messages"].append({"id": "correction", "agent": "User", "text": "按此继续",
                                        "task_note_materials": [material]})
        else:
            current["messages"] = [message for message in current["messages"] if message["id"] != "new-1"]
        advance(current, 2)
    await trigger(current, router)
    assert len(calls) == 2 and len(store.load("run-a").checks) == 2
    assert json.loads(calls[-1]["messages"][1]["content"]).get("purpose", "organize") == "check"


async def test_no_change_organization_does_not_repeat_and_plain_text_is_not_a_drift_classifier(watch_case):
    current, _, calls, router = watch_case
    advance(current, 1)
    await trigger(current, router)
    async def no_change(**kwargs):
        calls.append(kwargs)
        return json.dumps({"updates": [], "creates": []})
    original_response = router._async_chat
    router._async_chat = no_change
    current["messages"].append({"id": "ordinary", "agent": "User", "text": "漂移 纠偏 跑偏"})
    advance(current, 2)
    await trigger(current, router)
    assert json.loads(calls[-1]["messages"][1]["content"]).get("purpose", "organize") == "organize"
    router._async_chat = original_response
    advance(current, 3)
    await trigger(current, router)
    assert json.loads(calls[-1]["messages"][1]["content"]).get("purpose", "organize") == "check"
    assert len(calls) == 3


@pytest.mark.parametrize("partial", [False, True])
async def test_manual_organization_updates_only_its_real_scope(watch_case, partial):
    from src.task_notes import TaskNoteUpdateRequest

    current, _, calls, router = watch_case
    advance(current, 1)
    await trigger(current, router)
    saved = store.load("run-a")
    attention = service.note_attention("run-a")
    async def no_change(**kwargs):
        return json.dumps({"updates": [], "creates": []})
    original_response = router._async_chat
    router._async_chat = no_change
    await service.start_note_update(current, TaskNoteUpdateRequest(
        request_id="manual-organize", model_id="chosen", document_id=saved.id,
        expected_revision=saved.revision, purpose="organize", entry_ids=None,
        range={"first_message_id": "m1", "last_message_id": "m2"} if partial else None,
    ), router_factory=lambda: router, check_current=lambda: None)
    assert store.load("run-a").checks == saved.checks
    assert service.note_attention("run-a") == attention, "updating the trajectory does not read or replace a check"
    assert service.acknowledge_note_attention("run-a", "manual-organize") == attention
    router._async_chat = original_response
    advance(current, 2)
    await trigger(current, router)
    assert json.loads(calls[-1]["messages"][1]["content"]).get("purpose", "organize") == ("organize" if partial else "check")
    assert service.note_watch("run-a").remaining == 2


async def test_attention_does_not_treat_unknown_coverage_as_a_finding(watch_case):
    current, _, _, router = watch_case
    candidate = check_candidate()
    candidate["check"]["findings"] = []

    async def response(**kwargs):
        return json.dumps(candidate)

    router._async_chat = response
    advance(current, 1)
    await trigger(current, router)
    assert service.note_attention("run-a") is None


async def test_unread_attention_tracks_repeated_saved_evidence_until_read(watch_case):
    current, _, _, router = watch_case
    advance(current, 1)
    await trigger(current, router)
    first = service.note_attention("run-a")
    advance(current, 2, feedback=True)
    await trigger(current, router)
    latest = service.note_attention("run-a")
    assert latest.request_id != first.request_id
    assert latest.request_id == store.load("run-a").checks[-1].request_id
    assert service.acknowledge_note_attention("run-a", first.request_id) == latest
    assert service.acknowledge_note_attention("run-a", latest.request_id) is None


async def test_manual_saved_check_retires_automatic_hint(watch_case):
    from src.task_notes import TaskNoteUpdateRequest

    current, _, _, router = watch_case
    advance(current, 1)
    await trigger(current, router)
    saved = store.load("run-a")
    await service.start_note_update(current, TaskNoteUpdateRequest(
        request_id="manual-check", model_id="chosen", document_id=saved.id,
        expected_revision=saved.revision, purpose="check", range=None, entry_ids=None,
    ), router_factory=lambda: router, check_current=lambda: None)
    assert service.note_attention("run-a") is None
    assert len(store.load("run-a").checks) == 2


async def test_attention_clears_on_stop_and_does_not_survive_restart(watch_case):
    current, _, _, router = watch_case
    advance(current, 1)
    await trigger(current, router)
    assert service.note_attention("run-a") is not None
    service.cancel_note_update("run-a")
    assert service.note_attention("run-a") is None
    assert store.load("run-a").checks
    service.resume_note_updates()
    assert service.note_attention("run-a") is None


async def test_watch_starts_only_on_new_stable_turn_and_bounds_twelve_turns(watch_case):
    current, original, calls, router = watch_case
    assert trigger(current, router) is None and not calls, "enabling/reading must not generate"
    before = deepcopy(current)
    for number in range(1, 14):
        advance(current, number)
        task = trigger(current, router)
        if task:
            assert service.note_operation("run-a").origin == "automatic"
            await task
        assert trigger(current, router) is None, "duplicate finish must not spend again"
    saved = store.load("run-a")
    assert len(calls) == 4 and len(saved.checks) == 2 and len(saved.evolution.summaries) == 3
    assert saved.evolution.nodes == original.evolution.nodes and saved.entries == original.entries
    assert before["messages"] == current["messages"][:3]
    view = service.note_watch("run-a")
    assert not view.enabled and view.remaining == 0 and "用完" in view.reason
    assert [json.loads(call["messages"][1]["content"]).get("purpose", "organize") for call in calls] == ["check", "organize", "check", "organize"]
    unread = service.note_attention("run-a")
    service.configure_note_watch(current, enabled=True, model_id="chosen", limits=view.limits, router=router)
    assert unread is not None and service.note_attention("run-a") == unread
    assert len(calls) == 4, "renewing consent neither acknowledges nor generates"


@pytest.mark.parametrize("change", [
    {"status": "running"}, {"status": "failed"}, {"awaiting_continue": True},
    {"assistant_stream": {}}, {"workflow_id": "workflow"},
])
async def test_unstable_or_unidentified_turn_does_not_start(watch_case, change):
    current, _, calls, router = watch_case
    advance(current, 1)
    current.update(change)
    assert trigger(current, router) is None
    assert not calls and service.note_watch("run-a").remaining == 4


async def test_new_turn_cancels_only_automatic_operation_before_late_save(watch_case):
    current, original, calls, router = watch_case
    started = asyncio.Event()

    async def late(**kwargs):
        calls.append(kwargs)
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            return json.dumps(check_candidate())

    router._async_chat = late
    advance(current, 1)
    task = trigger(current, router)
    await asyncio.wait_for(started.wait(), 1)
    service.interrupt_automatic_note_update("run-a")
    with pytest.raises(asyncio.CancelledError):
        await task
    assert store.load("run-a") == original
    assert service.note_watch("run-a").enabled
    assert trigger(current, router) is None, "cancelled input must not auto retry"


@pytest.mark.parametrize("action", ["disable", "stop", "shutdown"])
async def test_revoked_authorization_cannot_save_or_schedule_again(watch_case, action):
    current, original, calls, router = watch_case
    advance(current, 1)
    task = trigger(current, router)
    if action == "disable":
        service.configure_note_watch(current, enabled=False, router=router)
    elif action == "stop":
        service.cancel_note_update("run-a")
    else:
        await service.shutdown_note_updates()
    with pytest.raises(asyncio.CancelledError):
        await task
    advance(current, 2)
    assert trigger(current, router) is None and not calls
    assert store.load("run-a") == original
    assert not service.note_watch("run-a").enabled


async def test_error_pauses_without_retry_or_masking_and_restart_is_manual(watch_case):
    current, original, calls, router = watch_case

    async def broken(**kwargs):
        calls.append(kwargs)
        return "incomplete output"

    router._async_chat = broken
    advance(current, 1)
    with pytest.raises(TaskNoteError):
        await trigger(current, router)
    advance(current, 2)
    assert trigger(current, router) is None and len(calls) == 1
    assert store.load("run-a") == original
    assert "JSON" in service.note_watch("run-a").reason
    service.resume_note_updates()
    assert service.note_watch("run-a") is None


async def test_manual_operation_has_priority_and_no_catchup_queue(watch_case):
    from test_task_notes_service import request

    current, original, calls, router = watch_case
    body = request(original, purpose="check", model_id="chosen")
    manual = service.start_note_update(current, body, router_factory=lambda: router, check_current=lambda: None)
    advance(current, 1)
    assert trigger(current, router) is None
    service.interrupt_automatic_note_update("run-a")
    assert not manual.cancelling(), "a new main turn must not cancel a manual check"
    await manual
    assert trigger(current, router) is None, "do not catch up the skipped finish"
    assert len(calls) == 1 and service.note_watch("run-a").remaining == 4


async def test_mid_turn_enable_observes_that_turn_only_after_it_finishes(watch_case):
    current, _, calls, router = watch_case
    service.configure_note_watch(current, enabled=False)
    advance(current, 1)
    current["status"] = "running"
    service.configure_note_watch(current, enabled=True, model_id="chosen",
                                 limits=service.note_watch_limits("chosen", router), router=router)
    assert trigger(current, router) is None
    current["status"] = "idle"
    await trigger(current, router)
    assert len(calls) == 1 and trigger(current, router) is None


async def test_midtask_manual_organization_does_not_start_or_authorize_a_check():
    from src.task_notes import TaskNoteUpdateRequest

    service.resume_note_updates()
    current = {**state(), "status": "idle", "assistant_stream": {"turn_id": "turn-0"}}
    calls = []

    async def response(**kwargs):
        calls.append(kwargs)
        return json.dumps(evolution_candidate() if len(calls) == 1 else check_candidate())

    router = router_for(response)
    assert store.load("run-a") is None
    assert trigger(current, router) is None
    saved = await service.start_note_update(current, TaskNoteUpdateRequest(
        request_id="midtask-organize", model_id="chosen", document_id=None,
        expected_revision=0, purpose="organize", range=None, entry_ids=None,
    ), router_factory=lambda: router, check_current=lambda: None)
    assert saved.evolution is not None and saved.checks == []
    assert service.note_watch("run-a") is None
    advance(current, 1)
    assert trigger(current, router) is None
    assert len(calls) == 1
    service.configure_note_watch(current, enabled=True, model_id="chosen",
                                 limits=service.note_watch_limits("chosen", router), router=router)
    assert trigger(current, router) is None, "enabling does not catch up the old turn"
    advance(current, 2)
    checked = await trigger(current, router)
    assert len(calls) == 2 and len(checked.checks) == 1
    assert checked.evolution == saved.evolution
    service.resume_note_updates()


def test_enable_requires_saved_goal_and_explicit_unchanged_limits():
    router = router_for(None)
    current = state()
    limits = service.note_watch_limits("chosen", router)
    with pytest.raises(TaskNoteError, match="目标"):
        service.configure_note_watch(current, enabled=True, model_id="chosen", limits=limits, router=router)
    original = merge(candidate=evolution_candidate())
    store.save(original, None, 0)
    with pytest.raises(TaskNoteError, match="上限"):
        service.configure_note_watch(current, enabled=True, model_id="chosen",
                                     limits=limits.model_copy(update={"output_tokens": 1}), router=router)


def test_watch_discloses_actual_output_cap_not_the_four_k_admission_reserve():
    router = router_for(None)
    spec, _ = router.resolve_for_model("chosen")
    router.register_model(replace(spec, max_output_tokens=16384))
    limits = service.note_watch_limits("chosen", router)
    assert limits.input_tokens == 32000 - 4096
    assert limits.output_tokens == 16384
    router.register_model(replace(spec, context_window=0, max_output_tokens=None))
    with pytest.raises(TaskNoteError, match="上限尚未明确"):
        service.note_watch_limits("chosen", router)


@pytest.mark.parametrize("change", ["identity", "limits", "move"])
async def test_watch_pins_request_without_hiding_current_limit_validation(
    watch_case, monkeypatch, change,
):
    from threading import Event

    current, original, calls, router = watch_case
    accepted = router._models["chosen"]
    entered, release = Event(), Event()
    capture = service.capture_check_documents

    def capture_after_release(*args, **kwargs):
        entered.set()
        assert release.wait(3), "The test must release document capture"
        return capture(*args, **kwargs)

    monkeypatch.setattr(service, "capture_check_documents", capture_after_release)
    advance(current, 1)
    task = trigger(current, router)
    try:
        assert await asyncio.to_thread(entered.wait, 1)
        replacement = replace(
            accepted, api_model="gpt-4o", base_url="https://replacement.invalid" if change == "move" else accepted.base_url,
        )
        if change == "limits":
            replacement = replace(replacement, context_window=64000, max_output_tokens=4096)
        router.register_model(replacement)
        router.set_api_key("custom", "rotated-test-only")
    finally:
        release.set()
    if change == "move":
        with pytest.raises(TaskNoteError, match="模型服务地址") as failure:
            await task
        assert failure.value.status == 409 and failure.value.detail["retryable"] is False
        assert calls == [] and store.load("run-a") == original
        assert not service.note_watch("run-a").enabled
        return
    if change == "limits":
        with pytest.raises(TaskNoteError, match="上限已变化"):
            await task
        assert store.load("run-a") == original
        assert not service.note_watch("run-a").enabled
    else:
        saved = await task
        assert store.load("run-a") == saved
        assert service.note_watch("run-a").enabled
    assert len(calls) == 1
    assert calls[0]["api_model"] == accepted.api_model
    assert calls[0]["base_url"] == accepted.base_url
    assert calls[0]["context_window"] == accepted.context_window
    assert calls[0]["max_tokens"] == accepted.max_output_tokens
    assert calls[0]["api_key"] == "rotated-test-only"


async def test_next_watch_turn_rechecks_current_model_limits(watch_case):
    current, _, calls, router = watch_case
    advance(current, 1)
    saved = await trigger(current, router)
    remaining = service.note_watch("run-a").remaining
    router.register_model(replace(router._models["chosen"], context_window=64000))
    advance(current, 2)
    assert trigger(current, router) is None
    assert len(calls) == 1
    assert store.load("run-a") == saved
    watch = service.note_watch("run-a")
    assert not watch.enabled and "上限已变化" in watch.reason
    assert watch.remaining == remaining
