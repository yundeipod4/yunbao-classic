from __future__ import annotations

import pytest

from src.state import initial_state


def test_merge_preserves_ordered_source_prompts_on_reload_and_retry():
    from src.chat_queue import QueuedChatMessage, queue_snapshot_payload

    queue, _ = _queue()
    queue.enqueue("run", text="FIRST MATERIAL\nQuestion A", client_message_id="a")
    queue.enqueue("run", text="SECOND MATERIAL\nQuestion B", client_message_id="b")
    first = queue.steer_into_active("run", text="Question C", client_message_id="c",
                                    consumer=lambda _: True).item
    expected = [
        {"client_message_id": "a", "text": "FIRST MATERIAL\nQuestion A"},
        {"client_message_id": "b", "text": "SECOND MATERIAL\nQuestion B"},
        {"client_message_id": "c", "text": "Question C"},
    ]
    assert first.source_prompts == expected
    assert queue.snapshot("run")[0].source_prompts == expected
    retry = queue.steer_into_active("run", text="ignored", client_message_id="a",
                                    consumer=lambda _: pytest.fail("duplicate offer"))
    assert retry.item.source_prompts == expected
    stored = queue_snapshot_payload([first])[0]
    stored["text"] = "stale derived text"
    assert QueuedChatMessage.from_dict(stored).text == "\n\n".join(p["text"] for p in expected)


def test_merge_flattens_existing_source_prompts_without_recreating_alias_parts():
    queue, _ = _queue()
    parts = [{"client_message_id": "a", "text": "A"}, {"client_message_id": "b", "text": "B"}]
    queue.enqueue("run", text="unused", client_message_id="merge", source_prompts=parts,
                  source_client_message_ids=["a", "b"])
    merged = queue.steer_into_active("run", text="C", client_message_id="c",
                                     consumer=lambda _: False).item
    assert merged.source_prompts == [*parts, {"client_message_id": "c", "text": "C"}]
    assert merged.text == "A\n\nB\n\nC"


@pytest.mark.parametrize("offer_received", [False, True])
@pytest.mark.parametrize("bindings", [("pinned", None), (None, "pinned"), ("pinned", "pinned"), (None, None)])
def test_undelivered_batch_respects_each_persisted_model_in_both_orders(bindings, offer_received):
    queue, _ = _queue()
    for message_id, model in zip(("first", "second"), bindings):
        queue.enqueue("run", text=message_id, client_message_id=message_id, model_id=model,
                      model_snapshot={"id": model} if model else None)
    queue.steer_into_active("run", text="", client_message_id="click", consumer=lambda _: offer_received)
    queue.release_steers("run")
    restored = queue.snapshot("run")
    if bindings[0] == bindings[1]:
        assert len(restored) == 1
        assert restored[0].text == "first\n\nsecond"
        assert restored[0].model_id == bindings[0]
    else:
        assert [(item.client_message_id, item.model_id) for item in restored] == list(zip(("first", "second"), bindings))
        assert [item.model_snapshot for item in restored] == [{"id": model} if model else None for model in bindings]
    assert queue.check_steer("run", "click").status == "queued"


def test_empty_new_attempt_after_offer_has_specific_reason():
    queue, _ = _queue()
    queue.enqueue("run", text="A", client_message_id="u-a")
    delivered = []
    first = queue.steer_into_active(
        "run", text="", client_message_id="attempt-1",
        consumer=lambda item: delivered.append(item) or True,
    )
    second = queue.steer_into_active(
        "run", text="", client_message_id="attempt-2",
        consumer=lambda item: delivered.append(item) or True,
    )
    assert first.status == "accepted"
    assert second.status == "not_accepted"
    assert second.reason == "no_new_input"
    assert len(delivered) == 1
    assert len(queue.snapshot("run")) == 1


@pytest.mark.parametrize("consumed", [False, True])
def test_normal_send_unknown_then_same_identity_steer_never_duplicates(consumed):
    queue, states = _queue()
    queue.enqueue("run", text="A", client_message_id="original")
    if consumed:
        queue.cancel("run", "original")
        states["run"]["messages"] = [{"id": "original", "agent": "User", "text": "A"}]
    offers = []
    for _ in range(2):
        outcome = queue.steer_into_active(
            "run", text="A", client_message_id="original",
            consumer=lambda item: offers.append(item) or True,
        )
    assert len(offers) == (0 if consumed else 1)
    assert [item.text for item in queue.snapshot("run")] == ([] if consumed else ["A"])
    assert outcome.status == ("consumed" if consumed else "already_requested")


def test_checking_lost_empty_offer_uses_original_attempt_without_reoffering():
    queue, states = _queue()
    queue.enqueue("run", text="A", client_message_id="a")
    queue.steer_into_active("run", text="", client_message_id="attempt",
                            consumer=lambda _: True)
    queue.enqueue("run", text="B", client_message_id="b")
    assert queue.check_steer("run", "attempt").status == "already_requested"
    queue.on_stop("run")
    assert queue.check_steer("run", "attempt").status == "queued"
    assert [item.text for item in queue.snapshot("run")] == ["A", "B"]
    assert not any(item.steer for item in queue.snapshot("run"))
    assert queue.check_steer("run", "never-received").reason == "no_new_input"
    states["run"]["messages"] = [{"id": "a", "agent": "User", "source_client_message_ids": ["attempt"]}]
    queue.cancel("run", "a")
    assert queue.check_steer("run", "attempt").status == "consumed"


def test_missing_lookup_then_late_offer_and_same_id_retry_delivers_once():
    queue, _ = _queue()
    delivered = []
    assert queue.check_steer("run", "original").reason == "no_new_input"
    for _ in range(2):
        queue.steer_into_active("run", text="same draft", client_message_id="original",
                                consumer=lambda item: delivered.append(item) or True)
    assert len(delivered) == 1
    assert [item.client_message_id for item in queue.snapshot("run")] == ["original"]


def test_steer_retry_distinguishes_requested_consumed_and_rejected():
    queue, states = _queue()
    delivered = []
    consume = lambda item: delivered.append(item) or True
    accepted = queue.steer_into_active(
        "run", text="A", client_message_id="u-a", consumer=consume,
    )
    retry = queue.steer_into_active(
        "run", text="changed", client_message_id="u-a", consumer=consume,
    )
    assert accepted.status == "accepted"
    assert retry.status == "already_requested"
    assert retry.item.text == "A"
    queue.cancel("run", "u-a")
    states["run"]["messages"] = [{"id": "u-a", "agent": "User", "text": "A"}]
    consumed = queue.steer_into_active(
        "run", text="A", client_message_id="u-a", consumer=consume,
    )
    assert consumed.status == "consumed"
    rejected = queue.steer_into_active(
        "run", text="B", client_message_id="u-b", consumer=lambda item: False,
    )
    assert rejected.status == "queued"
    assert rejected.reason is None
    assert len(delivered) == 1
    assert [item.text for item in queue.snapshot("run")] == ["B"]


@pytest.mark.parametrize("waiting", [True, False])
@pytest.mark.parametrize("following", [True, False])
def test_retry_of_accepted_pool_input_does_not_resubmit_or_merge_other_input(waiting, following):
    queue, states = _queue()
    states['run']['messages'] = [{'id': 'A', 'agent': 'User', 'text': 'A'}]
    states['run'].update(status='running' if waiting else 'idle', awaiting_continue=not waiting,
                         shell_session_status='queued_pool' if waiting else 'ready',
                         assistant_stream={'turn_id': 'A', 'blocks': [], 'last_seq': 0})
    queue.enqueue('run', text='A', client_message_id='A', persist_user=False)
    if following:
        queue.enqueue('run', text='B', client_message_id='B')
        queue.enqueue('run', text='C', client_message_id='C')
    original = queue.snapshot('run')
    delivered = []
    outcome = queue.steer_into_active(
        'run', text='A', client_message_id='A',
        consumer=lambda value: delivered.append(value) or True,
    )
    assert outcome.status == 'queued'
    assert outcome.item == original[0]
    assert delivered == []
    assert queue.snapshot('run') == original


def test_reorder_preserves_live_legacy_injected_input():
    queue, _ = _queue()
    queue.enqueue('run', text='injected', client_message_id='old', steer=True)
    queue.enqueue('run', text='A', client_message_id='a')
    queue.enqueue('run', text='B', client_message_id='b')
    assert queue.reorder('run', ['b', 'a']) is True
    assert [item.client_message_id for item in queue.snapshot('run')] == ['old', 'b', 'a']


def test_parked_pool_merge_with_new_composer_keeps_new_receipt_after_stop():
    queue, states = _queue()
    states['run']['messages'] = [{'id': 'A', 'agent': 'User', 'text': 'A'}]
    queue.enqueue('run', text='A', client_message_id='A', persist_user=False)
    outcome = queue.steer_into_active(
        'run', text='C', client_message_id='C', consumer=lambda _: True,
    )
    accepted, item = outcome.accepted, outcome.item
    assert accepted and item.persist_user is True
    assert item.text == 'A\n\nC'
    queue.on_stop('run')
    assert queue.snapshot('run')[0].persist_user is True
    assert queue.snapshot('run')[0].client_message_id == 'C'


def test_skill_invocations_survive_retry_reload_and_steer_without_reparsing_text():
    from src.chat_queue import BackendChatQueue
    from src.chat_runner import ChatTurnRequest

    queue, states = _queue()
    queue.enqueue("run", text="材料 /skill:not/invoked", client_message_id="first",
                  skill_invocations=("exact/evidence",))
    queue.enqueue("run", text="retry", client_message_id="first",
                  skill_invocations=("other/evidence",))
    outcome = queue.steer_into_active(
        "run", text="live", client_message_id="live", consumer=lambda _: True,
        skill_invocations=("exact/review", "exact/evidence"),
    )
    accepted, _ = outcome.accepted, outcome.item
    assert accepted
    queue.on_stop("run")
    restored = BackendChatQueue(load_state=lambda r: states[r],
                               store_state=lambda r, s: states.__setitem__(r, s))
    item = restored.snapshot("run")[0]
    assert item.skill_invocations == ("exact/evidence", "exact/review")
    assert ChatTurnRequest.from_queued("run", item).skill_invocations == item.skill_invocations
    assert states["run"]["pending_chat_queue"][0]["skill_invocations"] == list(item.skill_invocations)
    states["run"]["pending_chat_queue"] = [{"text": "/skill:legacy/method", "client_message_id": "old"}]
    assert restored.snapshot("run")[0].skill_invocations == ()


def test_skill_invocation_source_survives_actual_run_file_reload():
    from src.chat_queue import get_backend_chat_queue
    from src.run_state_runtime import run_states
    from src.run_state_store import load_run_state, save_run_state

    queue = get_backend_chat_queue()
    queue.enqueue("skill-disk", text="核对", client_message_id="u1",
                  skill_invocations=("accepted/evidence",))
    run_states.pop("skill-disk", None)
    restored = load_run_state("skill-disk")
    assert restored["pending_chat_queue"][0]["skill_invocations"] == ["accepted/evidence"]
    restored["messages"] = [{"id": "accepted", "agent": "User", "text": "原输入",
                             "skill_invocations": ["accepted/evidence"]}]
    save_run_state(restored)
    assert load_run_state("skill-disk")["messages"][0]["skill_invocations"] == ["accepted/evidence"]



def test_steer_uses_active_role_and_restores_each_original_role_on_stop():
    queue, _ = _queue()
    queue.enqueue("run", text="next", client_message_id="b", expert_snapshot={"id": "b"})
    outcome = queue.steer_into_active(
        "run", text="now", client_message_id="live", consumer=lambda _: True,
        expert_snapshot={"id": "a"},
    )
    accepted, _ = outcome.accepted, outcome.item
    assert accepted
    queue.release_steers("run")
    assert outcome.item.expert_snapshot == {"id": "a"}
    assert [item.expert_snapshot for item in queue.snapshot("run")] == [{"id": "b"}, {"id": "a"}]
    assert queue.snapshot("run")[0].steer is False


def test_expert_snapshot_is_preserved_on_retry_reload_and_request_conversion():
    from src.chat_queue import BackendChatQueue
    from src.chat_runner import ChatTurnRequest

    queue, states = _queue()
    role = {"id": "expert-a", "markdownDoc": "ACCEPTED", "skills": []}
    queue.enqueue("run", text="first", client_message_id="u1", expert_snapshot=role)
    role["markdownDoc"] = "EDITED"
    queue.enqueue("run", text="retry", client_message_id="u1",
                  expert_snapshot={"id": "expert-b", "markdownDoc": "OTHER"})
    restored = BackendChatQueue(load_state=lambda r: states[r],
                               store_state=lambda r, s: states.__setitem__(r, s))
    item = restored.snapshot("run")[0]
    assert item.text == "first"
    assert item.expert_snapshot["markdownDoc"] == "ACCEPTED"
    assert ChatTurnRequest.from_queued("run", item).expert_snapshot == item.expert_snapshot
    queue.enqueue("run", text="legacy", client_message_id="old")
    assert "expert_snapshot" not in states["run"]["pending_chat_queue"][1]


def test_accepted_steer_keeps_merged_material_until_consumption(task_note_material):
    from src.chat_queue import BackendChatQueue

    queue, states = _queue()
    queue.enqueue("run", text="first", client_message_id="one", task_note_materials=[task_note_material])
    outcome = queue.steer_into_active(
        "run", text="live", client_message_id="live", consumer=lambda _item: True,
    )
    accepted, payload = outcome.accepted, outcome.item
    assert accepted
    recovered = BackendChatQueue(
        load_state=lambda run_id: states[run_id],
        store_state=lambda run_id, state: states.__setitem__(run_id, state),
    )
    assert recovered.snapshot("run") == [payload]
    assert payload.text == "first\n\nlive"
    assert payload.task_note_materials == [task_note_material]
    assert states["run"]["messages"] == []


def test_pending_and_consumed_steer_retries_do_not_merge_or_execute_twice():
    queue, states = _queue()
    queue.enqueue("run", text="first", client_message_id="first")
    accepted = []

    def consume(item):
        accepted.append(item.client_message_id)
        return True

    queue.steer_into_active("run", text="live", client_message_id="live", consumer=consume)
    queue.steer_into_active("run", text="live", client_message_id="live", consumer=consume)
    # A WS retry of a source ID is already owned by the merged pending item.
    queue.enqueue("run", text="first", client_message_id="first")
    queue.enqueue("run", text="later", client_message_id="later")
    queue.steer_into_active("run", text="next", client_message_id="next", consumer=consume)
    assert accepted == ["live", "next"]
    assert [item.text for item in queue.snapshot("run")] == ["first\n\nlive", "later\n\nnext"]
    # Model the canonical Runner receipt here; atomic consumption is covered by
    # test_chat_runner, not a second queue-owned User-message writer.
    queue.cancel("run", "live")
    states["run"]["messages"] = [{"id": "live", "agent": "User", "source_client_message_ids": ["first"]}]
    assert queue.was_consumed("run", "first")
    queue.enqueue("run", text="first", client_message_id="first")
    queue.steer_into_active("run", text="live", client_message_id="live", consumer=consume)
    assert accepted == ["live", "next"]
    assert [item.client_message_id for item in queue.snapshot("run")] == ["next"]


def test_material_survives_queue_recovery_reorder_and_stop(task_note_material):
    from copy import deepcopy
    from src.chat_queue import BackendChatQueue

    queue, states = _queue()
    frozen = deepcopy(task_note_material)
    queue.enqueue("run", text="只补验证", client_message_id="m1", task_note_materials=[task_note_material])
    task_note_material["selection"]["entries"][0]["title"] = "后来修改"
    queue.enqueue("run", text="next", client_message_id="m2")
    assert queue.reorder("run", ["m2", "m1"])
    queue.on_stop("run", preserve=True)
    recovered = BackendChatQueue(load_state=lambda run_id: states[run_id], store_state=lambda run_id, state: states.__setitem__(run_id, state))
    assert recovered.snapshot("run")[0].text == "next"
    recovered.cancel("run", "m2")
    restored = recovered.snapshot("run")[0]
    assert restored.task_note_materials == [frozen]
    assert restored.text == "只补验证"


def test_material_queue_survives_real_run_state_reload(task_note_material):
    from src.chat_queue import get_backend_chat_queue, queue_snapshot_payload
    from src.run_state_runtime import run_states
    from src.run_state_store import load_run_state
    queue = get_backend_chat_queue()
    queue.enqueue("material-disk", text="核对", client_message_id="u1", task_note_materials=[task_note_material])
    run_states.pop("material-disk", None)
    assert load_run_state("material-disk")["pending_chat_queue"][0]["task_note_materials"] == [task_note_material]
    assert queue_snapshot_payload(queue.snapshot("material-disk"))[0]["task_note_materials"] == [task_note_material]


def test_steer_materials_dedupe_identical_selection_before_durable_submission(task_note_material):
    from copy import deepcopy
    from src.task_notes import TaskNoteError
    import pytest

    queue, states = _queue()
    queue.enqueue("run", text="first", client_message_id="m1", task_note_materials=[task_note_material])
    before = deepcopy(states)
    conflicting = deepcopy(task_note_material)
    conflicting["selection"]["entries"][0]["title"] = "changed under same identity"
    with pytest.raises(TaskNoteError, match="同一选材"):
        queue.steer_into_active("run", text="live", client_message_id="m2", task_note_materials=[conflicting], consumer=lambda item: True)
    assert states == before
    outcome = queue.steer_into_active("run", text="live", client_message_id="m2", task_note_materials=[task_note_material], consumer=lambda item: False)
    assert outcome.status == "queued"
    assert outcome.item.task_note_materials == [task_note_material]
    assert queue.snapshot("run") == [outcome.item]


def test_steer_materials_only_remove_snapshot_ids_and_keep_late_arrivals(task_note_material):
    queue, _states = _queue()
    queue.enqueue("run", text="first", client_message_id="m1", task_note_materials=[task_note_material])

    def consumer(item):
        assert item.task_note_materials == [task_note_material]
        queue.enqueue("run", text="later", client_message_id="later", task_note_materials=[task_note_material])
        return True

    assert queue.steer_into_active("run", text="live", client_message_id="m2", consumer=consumer).accepted
    assert [item.client_message_id for item in queue.snapshot("run")] == ["m2", "later"]
    assert queue.snapshot("run")[0].task_note_materials == [task_note_material]


def _queue():
    from src.chat_queue import BackendChatQueue

    states = {"run": initial_state("run")}
    queue = BackendChatQueue(
        load_state=lambda run_id: states[run_id],
        store_state=lambda run_id, state: states.__setitem__(run_id, state),
    )
    return queue, states


def test_queue_preserves_fifo_stable_ids_and_duplicate_text() -> None:
    queue, _states = _queue()

    first = queue.enqueue("run", text="same", client_message_id="m1")
    second = queue.enqueue("run", text="same", client_message_id="m2")

    assert first.client_message_id == "m1"
    assert second.client_message_id == "m2"
    assert [item.client_message_id for item in queue.snapshot("run")] == ["m1", "m2"]
    queue.cancel("run", "m1")
    assert queue.snapshot("run")[0].client_message_id == "m2"


def test_queue_generates_id_and_reconnects_from_persisted_snapshot() -> None:
    from src.chat_queue import BackendChatQueue

    queue, states = _queue()
    created = queue.enqueue("run", text="queued")
    reconnected = BackendChatQueue(
        load_state=lambda run_id: states[run_id],
        store_state=lambda run_id, state: states.__setitem__(run_id, state),
    )

    snapshot = reconnected.snapshot("run")
    assert snapshot[0].client_message_id == created.client_message_id
    assert snapshot[0].text == "queued"


def test_queue_preserves_yunbao_continuation_context() -> None:
    """Queued turns must not borrow continuation data from a later WS message."""
    from src.chat_queue import BackendChatQueue

    queue, states = _queue()
    queue.enqueue(
        "run",
        text="continue this task",
        client_message_id="m-context",
        continue_from="run_source",
        handoff_summary="verified handoff summary",
        goal_objective="finish the fixed G2 contract",
    )
    reconnected = BackendChatQueue(
        load_state=lambda run_id: states[run_id],
        store_state=lambda run_id, state: states.__setitem__(run_id, state),
    )

    restored = reconnected.snapshot("run")[0]

    assert restored is not None
    assert restored.continue_from == "run_source"
    assert restored.handoff_summary == "verified handoff summary"
    assert restored.goal_objective == "finish the fixed G2 contract"


def test_queue_cancellation_targets_id_not_text() -> None:
    queue, _states = _queue()
    queue.enqueue("run", text="same", client_message_id="m1")
    queue.enqueue("run", text="same", client_message_id="m2")

    assert queue.cancel("run", "m1") is True
    assert [item.client_message_id for item in queue.snapshot("run")] == ["m2"]
    assert queue.cancel("run", "missing") is False


def test_queue_reorder_requires_the_exact_stable_id_set() -> None:
    queue, _states = _queue()
    queue.enqueue("run", text="one", client_message_id="m1")
    queue.enqueue("run", text="two", client_message_id="m2")
    queue.enqueue("run", text="three", client_message_id="m3")

    assert queue.reorder("run", ["m3", "m1", "m2"]) is True
    assert [item.client_message_id for item in queue.snapshot("run")] == [
        "m3",
        "m1",
        "m2",
    ]
    assert queue.reorder("run", ["m1", "m2"]) is False
    assert queue.reorder("run", ["m1", "m2", "missing"]) is False
    assert [item.client_message_id for item in queue.snapshot("run")] == [
        "m3",
        "m1",
        "m2",
    ]


def test_stop_policy_preserves_queue_unless_explicitly_cleared() -> None:
    queue, _states = _queue()
    queue.enqueue("run", text="one", client_message_id="m1")
    queue.enqueue("run", text="two", client_message_id="m2")

    queue.on_stop("run", preserve=True)
    assert len(queue.snapshot("run")) == 2
    queue.on_stop("run", preserve=False)
    assert queue.snapshot("run") == []


def test_steer_merges_fifo_but_keeps_it_pending_after_acceptance() -> None:
    queue, _states = _queue()
    queue.enqueue("run", text="first", client_message_id="m1")
    queue.enqueue("run", text="second", client_message_id="m2")
    accepted: list[tuple[str, str]] = []

    outcome = queue.steer_into_active(
        "run",
        text="live",
        client_message_id="m-live",
        consumer=lambda item: accepted.append(
            (item.client_message_id, item.text)
        )
        is None,
    )
    injected, payload = outcome.accepted, outcome.item

    assert injected is True
    assert payload is not None
    assert payload.client_message_id == "m-live"
    assert payload.text == "first\n\nsecond\n\nlive"
    assert accepted == [("m-live", "first\n\nsecond\n\nlive")]
    assert queue.snapshot("run") == [payload]


def test_finished_turn_keeps_merged_submission_and_retry_identity() -> None:
    queue, _states = _queue()
    queue.enqueue("run", text="first", client_message_id="m1")
    queue.enqueue("run", text="second", client_message_id="m2")

    outcome = queue.steer_into_active(
        "run",
        text="live",
        client_message_id="m-live",
        consumer=lambda _item: False,
    )
    injected, payload = outcome.accepted, outcome.item

    assert injected is True
    assert outcome.status == "queued"
    assert payload is not None
    assert payload.text == "first\n\nsecond\n\nlive"
    assert payload.submitted_at
    assert not payload.steer
    assert queue.snapshot("run") == [payload]
    retry = queue.steer_into_active(
        "run", text="changed", client_message_id="m-live",
        consumer=lambda _: (_ for _ in ()).throw(AssertionError("must not reoffer")),
    )
    assert retry.status == "queued"
    assert retry.item == payload


def test_submitted_input_is_not_merged_or_reordered_with_later_drafts():
    queue, _ = _queue()
    first = queue.steer_into_active("run", text="one", client_message_id="one",
                                   consumer=lambda _: False)
    queue.enqueue("run", text="draft a", client_message_id="a")
    queue.enqueue("run", text="draft b", client_message_id="b")
    assert queue.reorder("run", ["b", "a"])
    assert [item.client_message_id for item in queue.snapshot("run")] == ["one", "b", "a"]
    second = queue.steer_into_active("run", text="two", client_message_id="two",
                                    consumer=lambda _: True)
    assert second.item.text == "draft b\n\ndraft a\n\ntwo"
    queue.on_stop("run")
    assert [(item.text, bool(item.submitted_at), item.steer) for item in queue.snapshot("run")] == [
        (first.item.text, True, False), (second.item.text, True, False),
    ]
