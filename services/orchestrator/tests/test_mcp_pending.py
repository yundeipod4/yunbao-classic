from __future__ import annotations


def _pending():
    from src.mcp_pending import McpPendingApproval

    return McpPendingApproval(
        agent_id="clutch-agent",
        reply_label="GLM 5.2",
        chat_messages=[
            {"role": "user", "content": "inspect runtime"},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": "call_1",
                        "type": "function",
                        "function": {
                            "name": "clutch-tools__run_command",
                            "arguments": '{"command":"pwd"}',
                        },
                    }
                ],
            },
        ],
        servers=[{"id": "builtin", "env": {"SECRET": "must-not-persist"}}],
        tool_call_id="call_1",
        func_name="clutch-tools__run_command",
        func_args={"command": "pwd"},
        step_idx=0,
        logs=["approval required"],
        kind="plan",
        step_id="step-plan-1",
    )


def test_pending_approval_survives_process_memory_reset_without_server_secrets() -> None:
    from src.mcp_pending import _pending as memory, get_pending, store_pending

    store_pending("run_resume_approval", _pending())
    memory.clear()

    restored = get_pending("run_resume_approval")

    assert restored is not None
    assert restored.tool_call_id == "call_1"
    assert restored.chat_messages[-1]["tool_calls"][0]["id"] == "call_1"
    assert restored.servers == []
    assert restored.kind == "plan"
    assert restored.step_id == "step-plan-1"


def test_pending_expert_role_survives_definition_deletion_and_restart():
    from src.agent_storage import save_agents
    from src.mcp_pending import _pending as memory, get_pending, store_pending

    pending = _pending()
    pending.expert_snapshot = {"id": "deleted", "name": "Accepted", "markdownDoc": "ORIGINAL"}
    store_pending("run_expert_approval", pending)
    save_agents([])
    memory.clear()
    assert get_pending("run_expert_approval").expert_snapshot == pending.expert_snapshot


def test_pending_retains_artifact_evidence_and_reminder_state_after_restart():
    from src.mcp_pending import _pending as memory, get_pending, store_pending

    pending = _pending()
    pending.files_changed = ["preview.html"]
    pending.html_wrapup_nudged = True
    store_pending("run_html_approval", pending)
    memory.clear()
    restored = get_pending("run_html_approval")
    assert restored.files_changed == ["preview.html"]
    assert restored.html_wrapup_nudged is True


def test_pending_retains_text_continuation_and_consumed_retry_after_restart():
    from src.mcp_pending import _pending as memory, get_pending, store_pending

    pending = _pending()
    pending.answer_prefix = "001 首段\n\n"
    pending.output_limit_recoveries = 1
    store_pending("run_text_continuation", pending)
    memory.clear()
    restored = get_pending("run_text_continuation")
    assert restored.answer_prefix == "001 首段\n\n"
    assert restored.output_limit_recoveries == 1


def test_skill_invocations_survive_approval_restart_without_reading_model_arguments():
    from src.mcp_pending import _pending as memory, get_pending, store_pending

    pending = _pending()
    pending.skill_invocations = ("accepted/evidence",)
    pending.func_args["userInvoked"] = True
    store_pending("run_skill_approval", pending)
    memory.clear()
    assert get_pending("run_skill_approval").skill_invocations == ("accepted/evidence",)



def test_pop_pending_removes_the_persisted_resume_record() -> None:
    from src.mcp_pending import _pending as memory, get_pending, pop_pending, store_pending

    store_pending("run_pop_approval", _pending())
    memory.clear()

    assert pop_pending("run_pop_approval") is not None
    memory.clear()
    assert get_pending("run_pop_approval") is None


def test_pending_retains_accepted_model_after_restart():
    from src.mcp_pending import _pending as memory, get_pending, store_pending

    pending = _pending()
    pending.model_id = "accepted-model"
    store_pending("run_model_approval", pending)
    memory.clear()
    assert get_pending("run_model_approval").model_id == "accepted-model"


def test_approval_delete_failure_cannot_consume_or_replay_a_receipt(monkeypatch):
    import pytest
    from pathlib import Path
    from src import mcp_pending as approvals

    run_id = "run_delete_failure"
    approvals.store_pending(run_id, _pending())
    path = approvals._pending_path(run_id)
    unlink = Path.unlink

    def read_only(entry, *args, **kwargs):
        if entry == path:
            raise PermissionError("test file currently read-only")
        return unlink(entry, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", read_only)
        with pytest.raises(OSError):
            approvals.pop_pending(run_id)
        assert approvals.get_pending(run_id).tool_call_id == "call_1"
    assert approvals.pop_pending(run_id).tool_call_id == "call_1"
    assert approvals.get_pending(run_id) is None


def test_failed_approval_save_preserves_same_card_across_restart(monkeypatch):
    import pytest
    from src import mcp_pending as approvals

    run_id = "run_write_failure"
    old = _pending()
    approvals.store_pending(run_id, old)
    replacement = _pending()
    replacement.tool_call_id = "replacement"

    def full(*args):
        raise OSError("fixture: storage unavailable")

    monkeypatch.setattr(approvals, "_persist_pending", full)
    with pytest.raises(OSError):
        approvals.store_pending(run_id, replacement)
    assert approvals.get_pending(run_id).tool_call_id == "call_1"
    approvals._pending.clear()
    assert approvals.get_pending(run_id).tool_call_id == "call_1"
