from __future__ import annotations


def test_drain_retains_merged_source_prompt_boundaries():
    from src.chat_queue import get_backend_chat_queue
    from src.yunbao_inject import drain_injected, mark_loop_active

    parts = [{"client_message_id": "a", "text": "first"}, {"client_message_id": "b", "text": "second"}]
    mark_loop_active("merged-sources", True)
    try:
        get_backend_chat_queue().enqueue("merged-sources", text="first\n\nsecond", client_message_id="a", source_prompts=parts, steer=True)
        assert drain_injected("merged-sources")[0]["source_prompts"] == parts
    finally:
        mark_loop_active("merged-sources", False)


def test_steer_route_checks_original_receipt_without_dispatching_or_guessing_target():
    from fastapi.testclient import TestClient
    from src.chat_queue import get_backend_chat_queue
    from src.main import app
    from src.run_state_runtime import get_or_create_run
    from src.yunbao_inject import mark_loop_active

    run_id = "typed-steer"
    state = get_or_create_run(run_id)
    state["status"] = "running"
    state["assistant_stream"] = {"turn_id": "turn-a"}
    queue = get_backend_chat_queue()
    queue.enqueue(run_id, text="A", client_message_id="a")
    client = TestClient(app)
    mark_loop_active(run_id, True)
    try:
        request = {"run_id": run_id, "client_message_id": "attempt", "text": "",
                   "expected_turn_id": "turn-a"}
        accepted = client.post("/api/yunbao/chat/steer", json=request).json()
        assert accepted["status"] == "accepted"
        assert accepted["target"] == {"turn_id": "turn-a"}
        queue.enqueue(run_id, text="B", client_message_id="b")
        checked = client.post("/api/yunbao/chat/steer", json={
            **request, "check_only": True, "text": "changed",
        }).json()
        assert checked["status"] == "already_requested"
        assert [item.text for item in queue.snapshot(run_id)] == ["A", "B"]
        empty = client.post("/api/yunbao/chat/steer", json={
            **request, "client_message_id": "missing", "check_only": True,
        }).json()
        assert empty["reason"] == "no_new_input"
        changed = client.post("/api/yunbao/chat/steer", json={
            **request, "expected_turn_id": "old-turn", "client_message_id": "fresh", "text": "C",
        }).json()
        assert changed["status"] == "queued"
        assert not changed["injected"]
        assert "target" not in changed
        assert [item.text for item in queue.snapshot(run_id)] == ["A", "B\n\nC"]
        assert not queue.snapshot(run_id)[1].steer
        queue.cancel(run_id, "a")
        current = get_or_create_run(run_id)
        current["messages"] = [{"agent": "User", "id": "a", "source_client_message_ids": ["attempt"]}]
        current["assistant_stream"] = {"turn_id": "turn-b"}
        consumed = client.post("/api/yunbao/chat/steer", json={**request, "check_only": True}).json()
        assert consumed["status"] == "consumed"
        assert "target" not in consumed  # Do not attach a later turn to the old receipt.
    finally:
        mark_loop_active(run_id, False)


def test_steer_accepts_catalog_identity_and_keeps_it_after_lost_receipt(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from src.chat_queue import get_backend_chat_queue
    from src.main import app
    from src.skills_storage import save_registry
    from src.yunbao_inject import mark_loop_active

    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    mount = tmp_path / "methods"
    (mount / "evidence").mkdir(parents=True)
    (mount / "evidence" / "SKILL.md").write_text("# Evidence")
    save_registry(mounted_directories=[str(mount)], skills=[{
        "key": "accepted/evidence", "source": str(mount), "label": "证据方法",
    }])
    client = TestClient(app)
    mark_loop_active("skill-steer", True)
    try:
        response = client.post("/api/yunbao/chat/steer", json={
            "run_id": "skill-steer", "text": "材料 /skill:not/invoked",
            "client_message_id": "u1", "skill_invocations": ["evidence"],
        })
        assert response.status_code == 200
        assert {key: value for key, value in response.json().items() if key != "pending_chat_queue"} == {
            "injected": True, "status": "accepted",
            "run_id": "skill-steer", "client_message_id": "u1",
        }
        assert response.json()["pending_chat_queue"][0]["submitted_at"]
        save_registry(mounted_directories=[], skills=[])
        retry = client.post("/api/yunbao/chat/steer", json={
            "run_id": "skill-steer", "text": "retry", "client_message_id": "u1",
            "skill_invocations": ["new/unknown"],
        })
        assert retry.status_code == 200
        assert retry.json()["status"] == "already_requested"
        item = get_backend_chat_queue().snapshot("skill-steer")[0]
        assert item.text == "材料 /skill:not/invoked"
        assert item.skill_invocations == ("accepted/evidence",)
    finally:
        mark_loop_active("skill-steer", False)


def test_steer_rejects_missing_skill_before_queue_or_execution(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from src.chat_queue import get_backend_chat_queue
    from src.main import app
    from src.skills_storage import save_registry
    from src.run_state_runtime import get_or_create_run

    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    save_registry(mounted_directories=[], skills=[])
    response = TestClient(app).post("/api/yunbao/chat/steer", json={
        "run_id": "skill-missing", "text": "核对", "skill_invocations": ["missing/evidence"],
    })
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "skill_unavailable"
    assert get_backend_chat_queue().snapshot("skill-missing") == []
    assert get_or_create_run("skill-missing")["messages"] == []


def test_accepted_injection_survives_stop_and_disk_reload(task_note_material):
    from src.chat_queue import get_backend_chat_queue
    from src.run_state_runtime import run_states
    from src.yunbao_inject import drain_injected, mark_loop_active, push_injected

    mark_loop_active("pending-stop", True)
    try:
        assert push_injected(
            "pending-stop", "只补安装验证", client_message_id="pending-user",
            task_note_materials=[task_note_material],
        )
        assert not run_states["pending-stop"]["messages"]
    finally:
        mark_loop_active("pending-stop", False)
    run_states.pop("pending-stop", None)
    recovered = get_backend_chat_queue().snapshot("pending-stop")
    assert len(recovered) == 1
    assert recovered[0].client_message_id == "pending-user"
    assert recovered[0].task_note_materials == [task_note_material]
    assert drain_injected("pending-stop") == []


def test_poll_is_not_a_receipt_and_cancelled_item_is_not_delivered():
    from src.chat_queue import get_backend_chat_queue
    from src.yunbao_inject import drain_injected, mark_loop_active, push_injected

    mark_loop_active("poll", True)
    try:
        assert push_injected("poll", "same", client_message_id="one")
        assert push_injected("poll", "same", client_message_id="one")
        assert drain_injected("poll") == [{"text": "same", "client_message_id": "one"}]
        queue = get_backend_chat_queue()
        assert [item.client_message_id for item in queue.snapshot("poll")] == ["one"]
        assert queue.cancel("poll", "one")
        assert drain_injected("poll") == []
    finally:
        mark_loop_active("poll", False)


def test_process_reload_preserves_unconsumed_steer_without_a_live_lease(task_note_material):
    from src.chat_queue import get_backend_chat_queue
    from src.run_state_runtime import run_states
    from src.yunbao_inject import mark_loop_active, push_injected

    mark_loop_active("restart", True)
    try:
        push_injected("restart", "frozen", client_message_id="u", task_note_materials=[task_note_material])
        # Cold load without graceful loop cleanup: only the durable owner remains.
        run_states.pop("restart", None)
        item = get_backend_chat_queue().snapshot("restart")[0]
        assert not item.steer
        assert item.task_note_materials == [task_note_material]
    finally:
        mark_loop_active("restart", False)


def test_failed_acceptance_does_not_publish_unsaved_material(monkeypatch):
    import pytest
    from src.chat_queue import get_backend_chat_queue
    from src.run_state_runtime import get_or_create_run
    from src.yunbao_inject import mark_loop_active, push_injected

    get_or_create_run("disk-failure")
    def fail(_state):
        raise OSError("disk full")

    monkeypatch.setattr("src.run_state_store.save_run_state", fail)
    mark_loop_active("disk-failure", True)
    try:
        with pytest.raises(OSError, match="disk full"):
            push_injected("disk-failure", "not accepted", client_message_id="u")
        assert get_backend_chat_queue().snapshot("disk-failure") == []
    finally:
        mark_loop_active("disk-failure", False)


def test_injection_preserves_client_message_id_through_fifo() -> None:
    from src.yunbao_inject import drain_injected, mark_loop_active, push_injected

    mark_loop_active("run", True)
    try:
        assert push_injected("run", "same", client_message_id="m1") is True
        assert push_injected("run", "same", client_message_id="m2") is True
        assert drain_injected("run") == [
            {"text": "same", "client_message_id": "m1"},
            {"text": "same", "client_message_id": "m2"},
        ]
    finally:
        mark_loop_active("run", False)


def test_injection_rejects_when_loop_is_not_active() -> None:
    from src.yunbao_inject import push_injected

    assert push_injected("inactive", "message", client_message_id="m1") is False


def test_retried_consumed_steer_reads_durable_receipt_even_after_model_removed(monkeypatch):
    from fastapi.testclient import TestClient
    from src import main
    from src.llm.router import LLMProviderRouter
    from src.run_state_runtime import get_or_create_run, run_states
    from src.run_state_store import save_run_state

    run_id = "steer-retry-model-removed"
    state = get_or_create_run(run_id)
    state["messages"] = [{"agent": "User", "id": "merged", "text": "one",
                          "source_client_message_ids": ["alias"],
                          "metadata": {"steer": {"turnId": "original-turn"}}}]
    state["assistant_stream"] = {"turn_id": "unrelated-turn"}
    save_run_state(state)
    run_states.pop(run_id)
    router = LLMProviderRouter(_models={}, _active_model_id="removed")
    monkeypatch.setattr("src.models_config.get_router", lambda: router)
    client = TestClient(main.app, raise_server_exceptions=False)
    for check_only in [False, True]:
        result = client.post("/api/yunbao/chat/steer", json={
            "run_id": run_id, "client_message_id": "alias", "text": "retry",
            "check_only": check_only, "expected_turn_id": "original-turn",
        })
        assert result.status_code == 200
        assert result.json()["status"] == "consumed"
        assert result.json()["target"] == {"turn_id": "original-turn"}
    single = client.post("/api/yunbao/chat/queue/steer", json={
        "run_id": run_id, "client_message_id": "alias", "expected_turn_id": "original-turn",
    })
    assert single.status_code == 200
    assert single.json()["status"] == "consumed"
    assert single.json()["target"] == {"turn_id": "original-turn"}
    assert not get_or_create_run(run_id).get("pending_chat_queue")


def test_promoting_parked_admission_does_not_offer_it_again(monkeypatch):
    from unittest.mock import AsyncMock
    from fastapi.testclient import TestClient
    from src import main
    from src.chat_queue import get_backend_chat_queue
    from src.run_state_runtime import get_or_create_run
    from src.yunbao_inject import mark_loop_active, drain_injected

    drain = AsyncMock()
    monkeypatch.setattr("src.routes.collaboration.drain_submitted_chat", drain)
    run_id = "parked-admission"
    get_or_create_run(run_id).update(
        status="running", shell_session_status="queued_pool", assistant_stream={"turn_id": "parked"},
        messages=[{"agent": "User", "id": "parked", "text": "first"}],
    )
    queue = get_backend_chat_queue()
    queue.enqueue(run_id, text="first", client_message_id="parked", persist_user=False)
    queue.enqueue(run_id, text="next", client_message_id="second")
    original = queue.snapshot(run_id)
    mark_loop_active(run_id, True)
    try:
        client = TestClient(main.app)
        result = client.post("/api/yunbao/chat/queue/steer", json={
            "run_id": run_id, "client_message_id": "parked", "expected_turn_id": "parked",
        })
        assert result.json()["status"] == "queued"
        assert queue.snapshot(run_id) == original
        drain.assert_not_awaited()
        assert drain_injected(run_id) == []
    finally:
        mark_loop_active(run_id, False)
