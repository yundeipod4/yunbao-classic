"""Production bindings and transport, without real credentials or user data."""

from __future__ import annotations

from uuid import uuid4

import pytest

from src.agent_storage import save_agents
from src.llm.router import LLMProviderRouter, ModelSpec
from src.skills_storage import save_registry
from src.workspace import add_workspace


@pytest.fixture
def bindings(tmp_path, monkeypatch):
    from src.pragma_task_host import TeamTaskRequest, prepare_team_binding

    monkeypatch.setenv("CLUTCH_AGENTS_DIR", str(tmp_path / "agents"))
    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    workspace = tmp_path / "selected"
    workspace.mkdir()
    entry = add_workspace(str(workspace))
    methods = tmp_path / "methods"
    for name in ("allowed", "manual", "other"):
        folder = methods / name
        folder.mkdir(parents=True)
        folder.joinpath("SKILL.md").write_text(
            "---\nname: duplicate-label\n"
            + ("disable-model-invocation: true\n" if name == "manual" else "")
            + "---\nMETHOD_" + name,
        )
    save_registry(mounted_directories=[str(methods)], skills=[
        {"key": "exact/" + name, "source": str(methods), "relativePath": name,
         "label": "duplicate-label"}
        for name in ("allowed", "manual", "other")
    ])
    roles = [
        {"id": name, "name": "同名专家", "type": "clutch", "profileKind": "expert",
         "markdownDoc": "ROLE_" + name, "lastModified": "original-version",
         "skills": ["exact/allowed", "exact/manual"],
         "skillUsage": {"exact/allowed": {"required": True, "when": "Check evidence"}}}
        for name in ("lead", "member")
    ]
    save_agents(roles)
    router = LLMProviderRouter(_models={})
    for name in ("connection-a", "connection-b"):
        router.register_model(ModelSpec(
            id=name, name=name, provider_id="custom", api_model="kimi-k3",
            base_url="http://127.0.0.1:1/v1", capabilities=("text", "tools"),
        ))
    router.set_api_key("custom", "LOCAL_TEST_CREDENTIAL")
    request = TeamTaskRequest(
        request_id=uuid4(), workspace_id=entry["id"], title="Independent task",
        prompt="Read the selected workspace.",
        coordinator={"expert_id": "lead", "model_id": "connection-a", "skill_keys": []},
        members=[{"expert_id": "member", "model_id": "connection-b"}],
    )
    return request, router, prepare_team_binding, workspace, roles


def test_coordinator_preserves_authored_evidence_rules_and_delegation_scope(bindings):
    request, router, prepare, _, roles = bindings
    roles[0].update(
        markdownDoc="按已匹配负载的记录判断，不要求每轮重测。",
        skills=[],
        skillUsage={},
    )
    save_agents(roles)
    request = request.model_copy(update={
        "instructions": "沿用未变对象的原依据，只汇总本轮变更。",
    })

    accepted = prepare(request, router)

    # Keep authored evidence rules and the accepted team context. Transport
    # guidance preserves the user's task; it must not invent a retest policy.
    instructions = accepted["coordinator"]["instructions"]
    assert instructions.startswith(roles[0]["markdownDoc"] + "\n")
    assert "缺少本次测量时标为待核" not in instructions
    assert "不扩写成新的任务或报告要求" in instructions
    assert accepted["instructions"] == request.instructions


def test_commands_need_separate_opt_in_and_native_approval(bindings):
    from src.pragma_task_host import call_bound_tool, prepare_bound_tool

    request, router, prepare, workspace, _ = bindings
    for mode in ("read_only", "auto_edit"):
        original = prepare(request.model_copy(update={"permission_mode": mode}), router)
        assert original["commandExecution"] == "disabled"
        assert "run_command" not in {tool["name"] for tool in original["tools"]}
        with pytest.raises(ValueError, match="not accepted"):
            prepare_bound_tool(original, "member", "run_command", {"command": "printf nope"})
    request = type(request).model_validate({**request.model_dump(), "command_execution": "confirm_each_call"})
    binding = prepare(request, router)
    names = {tool["name"] for tool in binding["tools"]}
    assert "run_command" in names and not names.intersection({"run_terminal_cmd", "bg_start", "apply_patch"})
    assert binding["permissionMode"] == "read_only"
    args = {"command": "printf verified > report.txt"}
    assert prepare_bound_tool(binding, "member", "run_command", args)["requiresApproval"] is True
    denied = call_bound_tool(binding, "member", "run_command", args)
    assert denied["isError"] and "approval required" in denied["text"]
    assert not workspace.joinpath("report.txt").exists()
    legacy = {key: value for key, value in binding.items() if key != "commandExecution"}
    with pytest.raises(ValueError, match="not accepted"):
        prepare_bound_tool(legacy, "member", "run_command", args)


@pytest.mark.parametrize("extra", [{"background": True}, {"executionId": "model-forgery"}, {"cwd": ".."}])
def test_command_arguments_cannot_supply_background_or_host_identity(bindings, extra):
    from src.pragma_task_host import prepare_bound_tool

    request, router, prepare, *_ = bindings
    binding = prepare(request.model_copy(update={"command_execution": "confirm_each_call"}), router)
    with pytest.raises(ValueError, match="command"):
        prepare_bound_tool(binding, "member", "run_command", {"command": "printf nope", **extra})


def test_approved_command_uses_original_foreground_owner_and_records_actual_artifact(bindings, monkeypatch):
    from src import foreground_shell as fg
    from src.pragma_task_host import call_bound_tool

    request, router, prepare, workspace, _ = bindings
    binding = prepare(request.model_copy(update={"command_execution": "confirm_each_call"}), router)
    identity = {"executionId": "execution", "invocationId": "member-call", "toolCallId": "shell-call"}
    observed = []
    original = fg.start_foreground

    def start(*args, **kwargs):
        handle = original(*args, **kwargs)
        observed.append(handle)
        return handle

    monkeypatch.setattr(fg, "start_foreground", start)
    args = {"command": "printf VERIFIED_COMMAND > report.txt; printf COMMAND_OUTPUT"}
    result = call_bound_tool(binding, "member", "run_command", args,
                             run_id="command-run", call_identity=identity, approval_confirmed=True)
    assert not result["isError"] and "COMMAND_OUTPUT" in result["text"]
    assert workspace.joinpath("report.txt").read_text() == "VERIFIED_COMMAND"
    assert result["details"]["workspaceChanges"] == ["report.txt"]
    assert len(observed) == 1
    assert observed[0].run_id == "command-run" and observed[0].call_identity == identity
    assert observed[0].proc.returncode == 0 and fg.get_foreground("command-run") is None
    with pytest.raises(ValueError, match="identity"):
        call_bound_tool(binding, "member", "run_command", args, approval_confirmed=True)


def test_command_approval_rechecks_workspace_and_rules(bindings, monkeypatch):
    from src.pragma_task_host import call_bound_tool, prepare_bound_tool
    from src.workspace import remove_workspace

    request, router, prepare, workspace, _ = bindings
    binding = prepare(request.model_copy(update={"command_execution": "confirm_each_call"}), router)
    args = {"command": "printf forbidden > report.txt"}
    plan = prepare_bound_tool(binding, "member", "run_command", args)
    assert plan["requiresApproval"]
    identity = {"executionId": "execution", "invocationId": "member-call", "toolCallId": "shell-call"}
    monkeypatch.setattr("src.permission_rules.resolve_tool_gate", lambda **_kwargs: "deny")
    with pytest.raises(ValueError, match="permission rule"):
        call_bound_tool(binding, "member", "run_command", plan["arguments"],
                         run_id="command-run", call_identity=identity, approval_confirmed=True)
    monkeypatch.setattr("src.permission_rules.resolve_tool_gate", lambda **_kwargs: None)
    remove_workspace(request.workspace_id)
    with pytest.raises(PermissionError, match="工作区"):
        call_bound_tool(binding, "member", "run_command", plan["arguments"],
                         run_id="command-run", call_identity=identity, approval_confirmed=True)
    assert not workspace.joinpath("report.txt").exists()


def test_parallel_command_snapshots_are_workspace_observations_not_authorship(bindings, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from src import foreground_shell as fg
    from src.pragma_task_host import call_bound_tool

    request, router, prepare, workspace, _ = bindings
    binding = prepare(request.model_copy(update={"command_execution": "confirm_each_call"}), router)
    ready = Barrier(2, timeout=5)
    original_start = fg.start_foreground

    def start(*args, **kwargs):
        # Both before-snapshots exist before either real subprocess writes.
        ready.wait()
        return original_start(*args, **kwargs)

    def call(index):
        return call_bound_tool(binding, "member", "run_command", {"command": (
            f"printf result{index} > result{index}.txt; "
            f"for attempt in $(seq 1 100); do [ -f result{1 - index}.txt ] && break; sleep .01; done"
        )}, run_id="parallel-observation", approval_confirmed=True,
            call_identity={"executionId": "execution", "invocationId": f"member-{index}", "toolCallId": f"tool-{index}"})

    monkeypatch.setattr(fg, "start_foreground", start)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.submit(call, 0), pool.submit(call, 1)
        try:
            results = [first.result(timeout=8), second.result(timeout=8)]
        finally:
            fg.stop_foreground("parallel-observation")
    for index, result in enumerate(results):
        assert not result["isError"], result
        assert workspace.joinpath(f"result{index}.txt").read_text() == f"result{index}"
        assert "filesChanged" not in result["details"], "A workspace snapshot cannot prove command authorship"
        assert result["details"]["workspaceChanges"] == ["result0.txt", "result1.txt"]
    assert fg.get_foreground("parallel-observation") is None


def test_command_stdout_cannot_claim_unobserved_file_changes(tmp_path):
    from src.mcp_react import _record_file_change
    from src.workspace import snapshot_workspace_mtimes

    files = []
    _record_file_change(files, tool_name="run_command", func_args={"command": "printf JSON"},
                        result_str='{"changed_paths":["invented.txt"],"local_media_path":"invented.png"}',
                        shell_before=snapshot_workspace_mtimes(workspace_path=str(tmp_path)),
                        workspace_path=str(tmp_path))
    assert files == []


@pytest.mark.parametrize("failed_scan", [1, 2])
def test_command_scan_failure_preserves_output_without_claiming_zero_effects(bindings, monkeypatch, failed_scan):
    from src.pragma_task_host import call_bound_tool
    from src import workspace as workspace_module

    request, router, prepare, workspace, _ = bindings
    binding = prepare(request.model_copy(update={"command_execution": "confirm_each_call"}), router)
    original_scan = workspace_module.snapshot_workspace_mtimes
    scans = 0

    def scan(**kwargs):
        nonlocal scans
        scans += 1
        if scans == failed_scan:
            raise workspace_module.WorkspaceError("scan unavailable")
        return original_scan(**kwargs)

    monkeypatch.setattr(workspace_module, "snapshot_workspace_mtimes", scan)
    result = call_bound_tool(binding, "member", "run_command",
        {"command": "printf ACTUAL_OUTPUT; printf written > report.txt"},
        run_id="scan-failure", approval_confirmed=True,
        call_identity={"executionId": "execution", "invocationId": "member-call", "toolCallId": "tool"})
    assert workspace.joinpath("report.txt").read_text() == "written"
    assert not result["isError"] and "ACTUAL_OUTPUT" in result["text"]
    assert "文件变化核对未完成：scan unavailable" in result["text"]
    assert not result.get("details", {}).get("filesChanged")
    assert not result.get("details", {}).get("workspaceChanges")


def test_member_command_cancellation_stops_only_its_process_and_retains_partial_output(bindings, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    import time

    from src import foreground_shell as fg
    from src.pragma_task_host import call_bound_tool

    request, router, prepare, workspace, _ = bindings
    binding = prepare(request.model_copy(update={"command_execution": "confirm_each_call"}), router)
    handles = []
    original = fg.start_foreground
    cancelled = [Event(), Event()]

    def start(*args, **kwargs):
        handle = original(*args, **kwargs)
        handles.append(handle)
        return handle

    def call(index):
        def check():
            if cancelled[index].is_set():
                raise ValueError("Original member invocation cancelled")
        return call_bound_tool(binding, "member", "run_command",
                               {"command": f"printf part{index}; printf partial > partial{index}.txt; sleep 30"},
                               run_id="two-member-calls", approval_confirmed=True, check_cancelled=check,
                               call_identity={"executionId": "execution", "invocationId": f"call-{index}", "toolCallId": f"tool-{index}"})

    monkeypatch.setattr(fg, "start_foreground", start)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.submit(call, 0), pool.submit(call, 1)
        try:
            deadline = time.monotonic() + 5
            while len(handles) < 2 or not all(workspace.joinpath(f"partial{i}.txt").exists() for i in (0, 1)):
                assert time.monotonic() < deadline, "Real commands did not start"
                time.sleep(.01)
            first_handle = next(handle for handle in handles if handle.call_identity["toolCallId"] == "tool-0")
            second_handle = next(handle for handle in handles if handle.call_identity["toolCallId"] == "tool-1")
            with pytest.raises(ValueError, match="background"):
                fg.transfer_to_background("two-member-calls", command_id=second_handle.command_id)
            cancelled[0].set()
            result = first.result(timeout=5)
            assert result["isError"] and "cancelled" in result["text"] and "part0" in result["text"]
            assert "partial0.txt" in result["details"]["workspaceChanges"]
            assert first_handle.proc.poll() is not None and first_handle._reader_done.is_set()
            assert second_handle.proc.poll() is None and not second.done()
            assert fg.get_foreground("two-member-calls")["id"] == second_handle.command_id
        finally:
            for event in cancelled:
                event.set()
            fg.stop_foreground("two-member-calls")
            first.result(timeout=5)
            second.result(timeout=5)


def test_prepare_reads_original_ids_without_credentials_or_global_selection(bindings):
    request, router, prepare, workspace, roles = bindings
    active = router.active_model_id
    router.get_api_key = lambda *_: pytest.fail("preparation resolved credentials")
    result = prepare(request, router)
    assert result["workspace"]["workspace_path"] == str(workspace.resolve())
    assert result["coordinator"]["role"]["markdownDoc"] == "ROLE_lead"
    assert result["coordinator"]["skills"] == []
    assert result["members"][0]["skills"][0]["key"] == "exact/allowed"
    assert result["members"][0]["modelSelection"]["model"]["providerId"] == "connection-b"
    assert result["members"][0]["modelSelection"]["model"]["modelId"] == "kimi-k3"
    assert router.active_model_id == active
    assert "LOCAL_TEST_CREDENTIAL" not in repr(result)
    assert roles[0]["skills"] == ["exact/allowed", "exact/manual"]
    roles[1]["markdownDoc"] = "CHANGED_AFTER_ACCEPTANCE"
    save_agents(roles)
    assert result["members"][0]["role"]["markdownDoc"] == "ROLE_member"


def test_default_team_binding_keeps_missing_optional_method_visible_without_blocking(bindings):
    request, router, prepare, workspace, _ = bindings
    workspace.parent.joinpath("methods/manual/SKILL.md").unlink()
    result = prepare(request, router)
    member = result["members"][0]
    assert [item["key"] for item in member["skills"]] == ["exact/allowed"]
    assert "`exact/manual` (optional, unavailable)" in member["instructions"]
    assert "do not substitute a same-named Skill" in member["instructions"]
    assert member["role"]["skills"] == ["exact/allowed", "exact/manual"]


@pytest.mark.parametrize("selection", ["required", "explicit-optional"])
def test_missing_required_or_explicit_team_methods_still_fail(bindings, selection):
    request, router, prepare, workspace, _ = bindings
    key = "allowed" if selection == "required" else "manual"
    workspace.parent.joinpath(f"methods/{key}/SKILL.md").unlink()
    data = request.model_dump()
    if selection == "explicit-optional":
        data["members"][0]["skill_keys"] = ["exact/manual"]
    with pytest.raises(ValueError, match="[Ss]kill|Skills"):
        prepare(type(request).model_validate(data), router)


def test_model_selection_uses_original_sdk_shapes_with_expert_maximum_default(bindings):
    from dataclasses import replace

    request, router, prepare, *_ = bindings
    router.register_model(replace(router._models["connection-b"], reasoning_effort="low"))
    binding = prepare(request, router)
    assert binding["coordinator"]["modelSelection"] == {
        "model": {"providerId": "connection-a", "modelId": "kimi-k3"},
        "thinkingLevel": "max",
    }
    assert binding["members"][0]["modelSelection"] == {
        "model": {"providerId": "connection-b", "modelId": "kimi-k3"}, "thinkingLevel": "max",
    }
    assert binding["providers"][1]["models"][0]["thinking"]["supportedLevels"] == ["low", "high", "max"]


def test_binding_keeps_product_user_separate_from_role_and_model_context(bindings):
    request, router, prepare, *_ = bindings
    binding = prepare(request, router)
    assert binding["acceptedUser"] == {
        "messageId": str(request.request_id), "text": request.prompt,
    }
    assert "ROLE_lead" not in binding["acceptedUser"]["text"]


def test_task_materials_use_the_selected_workspace_and_original_user_identity(bindings, monkeypatch):
    from src import workspace as workspace_owner

    request, router, prepare, workspace, _ = bindings
    workspace.joinpath("evidence.md").write_text("SELECTED_MATERIAL")
    workspace.joinpath("sources").mkdir()
    attachments = [
        {"id": str(uuid4()), "kind": "file", "name": "evidence.md", "path": "evidence.md"},
        {"id": str(uuid4()), "kind": "directory", "name": "sources", "path": "sources"},
    ]
    workspace_owner.set_workspace(str(workspace.parent))
    monkeypatch.setattr(router, "get_api_key", lambda *_: pytest.fail("preparation resolved credentials"))
    selected = type(request).model_validate({**request.model_dump(), "attachments": attachments})
    binding = prepare(selected, router)
    expected = [{**item, "path": str(workspace / item["path"])} for item in attachments]
    assert binding["acceptedUser"] == {
        "messageId": str(request.request_id), "text": request.prompt, "attachments": expected,
    }
    assert "SELECTED_MATERIAL" not in repr(binding), "Acceptance stores references, not eager file contents"
    assert [item["path"] for item in attachments] == ["evidence.md", "sources"]


@pytest.mark.parametrize("case", ["outside", "symlink", "missing", "wrong-kind", "duplicate", "strict"])
def test_invalid_task_materials_fail_before_any_host_or_native_acceptance(bindings, tmp_path, monkeypatch, case):
    from src import pragma_task_host, preferences_storage

    request, router, prepare, workspace, _ = bindings
    outside = tmp_path / "outside.md"
    outside.write_text("OUTSIDE_SCOPE")
    workspace.joinpath("evidence.md").write_text("WITHIN_SCOPE")
    workspace.joinpath("escape.md").symlink_to(outside)
    monkeypatch.setattr(preferences_storage, "load_strict_sandbox", lambda: case == "strict")
    monkeypatch.setattr(pragma_task_host, "PragmaTaskHost", lambda *_: pytest.fail("Invalid input started a Host"))
    path = {"outside": str(outside), "symlink": "escape.md", "missing": "missing.md"}.get(case, "evidence.md")
    if case == "strict":
        path = str(workspace / path)
    attachment = {"id": str(uuid4()), "kind": "directory" if case == "wrong-kind" else "file",
                  "name": "evidence.md", "path": path}
    selected = type(request).model_validate({**request.model_dump(), "attachments": [attachment] * (2 if case == "duplicate" else 1)})
    with pytest.raises((PermissionError, ValueError)):
        prepare(selected, router)


def test_task_material_shape_does_not_silently_accept_images_or_overflow(bindings):
    from pydantic import ValidationError

    request, *_ = bindings
    attachment = {"id": str(uuid4()), "kind": "file", "name": "a.md", "path": "a.md"}
    for values in ([{**attachment, "kind": "image", "mimeType": "image/png"}],
                   [attachment] * 21, [{**attachment, "id": "not-a-native-uuid"}],
                   [{**attachment, "path": "  "}]):
        with pytest.raises(ValidationError):
            type(request).model_validate({**request.model_dump(), "attachments": values})


@pytest.mark.asyncio
@pytest.mark.parametrize("case, status", [("outside", 403), ("missing", 409), ("image", 422)])
async def test_task_material_http_rejection_does_not_start_a_host(bindings, monkeypatch, tmp_path, case, status):
    import httpx
    from fastapi import FastAPI

    from src import pragma_task_host
    from src.routes.expert_teams import router as team_router
    from src.run_history import get_run_record

    request, models, *_ = bindings
    outside = tmp_path / "outside.txt"
    outside.write_text("OUTSIDE_SCOPE")
    body = request.model_dump(mode="json")
    body["attachments"] = [{"id": str(uuid4()), "kind": "image" if case == "image" else "file",
                            "name": "selected.txt", "path": str(outside) if case == "outside" else "missing.txt"}]
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    monkeypatch.setattr(pragma_task_host, "PragmaTaskHost", lambda *_: pytest.fail("Rejected materials started a Host"))
    app = FastAPI()
    app.include_router(team_router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated-test") as client:
        response = await client.post("/api/expert-teams/tasks", json=body)
    assert response.status_code == status, response.text
    run_id = "run_" + request.request_id.hex
    assert run_id not in pragma_task_host.active_hosts
    assert get_run_record(run_id) is None


def test_missing_workspace_is_rejected_as_scope_not_internal_error(bindings):
    request, router, prepare, workspace, *_ = bindings
    workspace.rmdir()
    with pytest.raises(PermissionError, match="unavailable"):
        prepare(request, router)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["invalid-frame", "broken-reply"])
async def test_failed_transport_reaps_child_before_forgetting_handle(bindings, failure):
    import asyncio

    from src.pragma_source import PragmaSourceError
    from src.pragma_task_host import PragmaTaskHost, active_hosts

    request, router, prepare, *_ = bindings
    task = PragmaTaskHost(prepare(request, router), router, request)
    exited = asyncio.Event()

    class Input:
        closed = False

        def write(self, _payload):
            raise BrokenPipeError("Transport closed")

        def close(self):
            self.closed = True
            exited.set()

    class Process:
        stdin = Input()
        stdout = asyncio.StreamReader()
        returncode = None

        async def wait(self):
            await exited.wait()
            self.returncode = 1

    process = Process()
    task.process = process
    active_hosts[task.run_id] = task
    pending = asyncio.get_running_loop().create_future()
    task.pending["awaiting-reply"] = pending
    try:
        if failure == "invalid-frame":
            process.stdout.feed_data(b"not-json\n")
            await asyncio.wait_for(task._read(), 2)
        else:
            await asyncio.wait_for(task._port({"id": "port", "method": "fields", "input": {
                "id": "connection-a", "level": None,
            }}), 2)
        assert task.failure is not None
        assert process.stdin.closed and process.returncode == 1
        assert task.run_id not in active_hosts
        with pytest.raises(PragmaSourceError):
            await pending
    finally:
        active_hosts.pop(task.run_id, None)
        if pending.done():
            pending.exception()
        else:
            pending.cancel()


@pytest.mark.parametrize("change", ["workspace", "model", "duplicate", "unbound-skill", "invocation"])
def test_binding_rejects_ambiguity_instead_of_borrowing_active_resources(bindings, change):
    request, router, prepare, *_ = bindings
    data = request.model_dump()
    if change == "workspace":
        data["workspace_id"] = "not-authorized"
    elif change == "model":
        data["members"][0]["model_id"] = "kimi-k3"  # Wire name is not a configuration ID.
    elif change == "duplicate":
        data["members"][0]["expert_id"] = "lead"
    elif change == "unbound-skill":
        data["members"][0]["skill_keys"] = ["exact/other"]
    else:
        data["skill_invocations"] = ["exact/other"]
    with pytest.raises((ValueError, PermissionError)):
        prepare(type(request).model_validate(data), router)


def test_model_port_uses_frozen_config_but_original_credential_owner(bindings):
    from dataclasses import replace
    from src.llm.router import ModelCredentialEndpointChangedError
    from src.pragma_task_host import resolve_bound_provider, bound_request_fields

    request, router, prepare, *_ = bindings
    binding = prepare(request, router)
    # Configuration changes do not silently change the accepted execution.
    router.register_model(ModelSpec(
        id="connection-b", name="new", provider_id="custom", api_model="glm-5.2",
        base_url="http://127.0.0.1:1/v1",
    ))
    provider = resolve_bound_provider(binding, router, "connection-b")
    assert provider["id"] == "connection-b"
    assert provider["models"][0]["id"] == "kimi-k3"
    assert provider["models"][0]["maxTokens"] == 1048576
    assert provider["apiKey"] == "LOCAL_TEST_CREDENTIAL"
    assert provider["baseUrl"] == "http://127.0.0.1:1/v1"
    assert bound_request_fields(binding, "connection-b", "low") == {"reasoning_effort": "low", "max_tokens": 1048576}
    with pytest.raises(ValueError):
        resolve_bound_provider(binding, router, "unselected")
    router.register_model(replace(router._models["connection-b"], base_url="http://127.0.0.1:2/v1"),
                          api_key="OTHER_SERVICE_KEY")
    with pytest.raises(ModelCredentialEndpointChangedError):
        resolve_bound_provider(binding, router, "connection-b")


def test_sdk_request_budget_uses_current_payload_not_metadata_reserve(bindings):
    from dataclasses import replace
    from src.pragma_task_host import bound_request_fields

    request, router, prepare, *_ = bindings
    spec = router.resolve_for_model("connection-b")[0]
    router.register_model(replace(spec, context_window=1000, max_output_tokens=5000))
    binding = prepare(request, router)
    fields = bound_request_fields(binding, "connection-b", "low",
                                  messages=[{"role": "user", "content": "测" * 400}])
    assert fields["max_tokens"] == 271


def test_tools_keep_exact_skill_scope_and_original_workspace_guards(bindings):
    from src.pragma_task_host import call_bound_tool

    request, router, prepare, workspace, _ = bindings
    binding = prepare(request, router)
    assert "`exact/manual` (optional, available); requires explicit user selection before reading" in binding["members"][0]["instructions"]
    assert "/skill:exact/manual" not in binding["members"][0]["instructions"]
    assert "explicitly selected by the user" not in binding["members"][0]["instructions"]
    assert call_bound_tool(binding, "member", "read_skill", {"key": "exact/allowed"})["text"].endswith("METHOD_allowed")
    for expert, key in (("lead", "exact/allowed"), ("member", "exact/other")):
        with pytest.raises(ValueError):
            call_bound_tool(binding, expert, "read_skill", {"key": key}, explicit_keys=("exact/manual",))
    with pytest.raises(ValueError):
        call_bound_tool(binding, "member", "run_command", {"command": "touch forbidden"})
    result = call_bound_tool(binding, "member", "read_skill", {"key": "exact/manual"}, explicit_keys=("exact/manual",))
    assert result["isError"] and "METHOD_manual" not in result["text"]
    result = call_bound_tool(binding, "member", "read_file", {"path": "../outside"})
    assert result["isError"] and "工作区外" in result["text"]
    assert not (workspace / "forbidden").exists()
    explicit = request.model_copy(update={"skill_invocations": ["exact/manual"]})
    enabled = prepare(explicit, router)
    assert "`exact/manual` (optional, available); explicitly selected by the user" in enabled["members"][0]["instructions"]
    assert "explicitly selected by the user" not in enabled["coordinator"]["instructions"]
    assert "METHOD_manual" in call_bound_tool(enabled, "member", "read_skill", {"key": "exact/manual"}, explicit_keys=("exact/manual",))["text"]


def test_bound_tool_does_not_silently_follow_a_remounted_skill(bindings, tmp_path):
    from src.pragma_task_host import call_bound_tool

    request, router, prepare, *_ = bindings
    binding = prepare(request, router)
    other = tmp_path / "replaced"
    other.joinpath("allowed").mkdir(parents=True)
    other.joinpath("allowed/SKILL.md").write_text("REPLACED_SOURCE")
    save_registry(mounted_directories=[str(other)], skills=[
        {"key": "exact/allowed", "source": str(other), "relativePath": "allowed"},
    ])
    with pytest.raises(ValueError, match="source|来源"):
        call_bound_tool(binding, "member", "read_skill", {"key": "exact/allowed"})


def test_native_skill_files_use_original_reader_without_leaking_into_other_calls(bindings, tmp_path):
    from src.agent_skills import resolve_skill_file
    from src.pragma_task_host import call_bound_tool

    request, router, prepare, *_ = bindings
    binding = prepare(request, router)
    original = resolve_skill_file("exact/allowed")[1]
    pinned = tmp_path / "native-revision"
    pinned.joinpath("references").mkdir(parents=True)
    pinned.joinpath("SKILL.md").write_text("---\nname: original\n---\nOLD_BODY")
    pinned.joinpath("references/method.md").write_text("OLD_REFERENCE")
    skill = binding["members"][0]["skills"][0]
    revision = {"capabilityId": "native-id", "revision": 1, "contentHash": "a" * 64}
    skill.update(path=str(pinned / "SKILL.md"), nativeRevision=revision)
    original.write_text("LIVE_NEW_BODY")
    body = call_bound_tool(binding, "member", "read_skill", {"key": skill["key"]})
    reference = call_bound_tool(binding, "member", "read_skill", {
        "key": skill["key"], "path": "references/method.md"})
    assert "OLD_BODY" in body["text"] and "LIVE_NEW_BODY" not in body["text"]
    assert "OLD_REFERENCE" in reference["text"]
    assert body["details"]["skillRead"]["nativeRevision"] == revision
    assert reference["details"]["skillRead"]["nativeRevision"] == revision
    assert reference["details"]["skillRead"]["relativePath"] == "references/method.md"
    assert str(pinned / "references" / "method.md") in reference["text"]
    assert resolve_skill_file(skill["key"])[1] == original
    denied = call_bound_tool(binding, "member", "read_skill", {"key": skill["key"], "path": "../escape"})
    assert denied["isError"]
    with pytest.raises(ValueError, match="accepted"):
        call_bound_tool(binding, "lead", "read_skill", {"key": skill["key"]})
    pinned.joinpath("SKILL.md").unlink()
    with pytest.raises(ValueError, match="unavailable"):
        call_bound_tool(binding, "member", "read_skill", {"key": skill["key"]})


def test_bound_skill_read_retains_inline_commands_as_method_text(bindings):
    from src.pragma_task_host import call_bound_tool

    request, router, prepare, workspace, _ = bindings
    marker = workspace / "must-not-execute"
    inline = f"!`touch {marker}`"
    workspace.parent.joinpath("methods/allowed/SKILL.md").write_text(
        "---\nname: duplicate-label\n---\nMethod example: " + inline,
    )
    result = call_bound_tool(prepare(request, router), "member", "read_skill", {"key": "exact/allowed"})
    assert inline in result["text"], "Reading methods must not run a command renderer"
    assert result["details"]["skillRead"], "Keep evidence of the actual method read"
    assert not marker.exists()


def test_file_task_requires_explicit_mode_and_each_native_approval(bindings):
    from src.pragma_task_host import call_bound_tool, prepare_bound_tool

    request, router, prepare, workspace, _ = bindings
    args = {"patch": "*** Begin Patch\n*** Add File: report.md\n+Verified report\n*** End Patch"}
    readonly = prepare(request, router)
    with pytest.raises(ValueError, match="not accepted"):
        prepare_bound_tool(readonly, "member", "apply_patch", args)
    writable = prepare(type(request).model_validate({**request.model_dump(), "permission_mode": "auto_edit"}), router)
    assert {tool["name"] for tool in writable["tools"]} == {"read_file", "list_dir", "grep", "read_skill", "apply_patch"}
    plan = prepare_bound_tool(writable, "member", "apply_patch", args)
    assert plan["requiresApproval"] is True
    assert "*** Add File: .clutch/artifacts/report.md" in plan["arguments"]["patch"]
    assert not workspace.joinpath(".clutch/artifacts/report.md").exists()
    denied = call_bound_tool(writable, "member", "apply_patch", plan["arguments"])
    assert denied["isError"] and "approval required" in denied["text"]
    result = call_bound_tool(writable, "member", "apply_patch", plan["arguments"], approval_confirmed=True)
    assert not result["isError"]
    assert result["details"]["filesChanged"] == [".clutch/artifacts/report.md"]
    assert workspace.joinpath(".clutch/artifacts/report.md").read_text() == "Verified report\n"
    assert not workspace.joinpath("report.md").exists()
    # No session-level permission cache, including for a different member.
    again = call_bound_tool(writable, "lead", "apply_patch", plan["arguments"])
    assert again["isError"] and "approval required" in again["text"]


@pytest.mark.parametrize("case", ["partial", "post-hook"])
def test_native_file_result_preserves_effects_and_failure_together(bindings, case):
    import json
    from src.pragma_task_host import call_bound_tool

    request, router, prepare, workspace, _ = bindings
    binding = prepare(type(request).model_validate({**request.model_dump(), "permission_mode": "auto_edit"}), router)
    if case == "post-hook":
        workspace.joinpath(".clutch").mkdir()
        workspace.joinpath(".clutch/hooks.json").write_text(json.dumps({"PostToolUse": [
            {"tool": "apply_patch", "action": "deny", "reason": "review output"},
        ]}))
    patch = "*** Begin Patch\n*** Add File: report.md\n+Actual result\n"
    if case == "partial":
        patch += "*** Update File: missing.py\n@@\n-old\n+new\n"
    result = call_bound_tool(binding, "member", "apply_patch", {"patch": patch + "*** End Patch"}, approval_confirmed=True)
    assert result["isError"] is True
    assert "Error executing tool" in result["text"]
    assert result["details"]["filesChanged"] == [".clutch/artifacts/report.md"]
    assert workspace.joinpath(".clutch/artifacts/report.md").read_text() == "Actual result\n"


@pytest.mark.parametrize("path", ["../escape.txt", "link/escape.txt"])
def test_file_approval_preparation_checks_final_workspace_paths(bindings, path):
    from src.pragma_task_host import prepare_bound_tool

    request, router, prepare, workspace, _ = bindings
    workspace.joinpath("link").symlink_to(workspace.parent, target_is_directory=True)
    binding = prepare(type(request).model_validate({**request.model_dump(), "permission_mode": "auto_edit"}), router)
    with pytest.raises(ValueError, match="工作区外"):
        prepare_bound_tool(binding, "member", "apply_patch", {
            "patch": f"*** Begin Patch\n*** Add File: {path}\n+invalid\n*** End Patch",
        })
    assert not workspace.parent.joinpath("escape.txt").exists()


def test_read_policy_ask_can_use_native_receipt_without_bypassing_later_deny(bindings, monkeypatch):
    from src.pragma_task_host import call_bound_tool, prepare_bound_tool
    from src.permission_rules import save_permission_rules

    request, router, prepare, workspace, _ = bindings
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(workspace.parent / "preferences"))
    workspace.joinpath("evidence.txt").write_text("ACTUAL_EVIDENCE")
    binding = prepare(request, router)
    args = {"path": "evidence.txt", "command": "protected"}
    save_permission_rules([{"pattern": "protected", "action": "ask"}])
    assert prepare_bound_tool(binding, "member", "read_file", args)["requiresApproval"]
    assert "ACTUAL_EVIDENCE" in call_bound_tool(binding, "member", "read_file", args, approval_confirmed=True)["text"]
    save_permission_rules([{"pattern": "protected", "action": "deny"}])
    result = call_bound_tool(binding, "member", "read_file", args, approval_confirmed=True)
    assert result["isError"] and "ACTUAL_EVIDENCE" not in result["text"]


@pytest.mark.parametrize("phase", ["PreToolUse", "PostToolUse"])
def test_bound_tools_obey_selected_project_hooks_after_ui_switch(bindings, phase):
    import json

    from src.pragma_task_host import call_bound_tool
    from src.workspace import require_workspace, set_workspace

    request, router, prepare, workspace, _ = bindings
    workspace.joinpath("evidence.txt").write_text("SELECTED_PRIVATE_MATERIAL")
    workspace.joinpath(".clutch").mkdir()
    workspace.joinpath(".clutch/hooks.json").write_text(json.dumps({phase: [
        {"tool": "read_file", "action": "deny", "reason": "selected project policy"},
    ]}))
    binding = prepare(request, router)
    another = workspace.parent / "another-project"
    another.mkdir()
    set_workspace(str(another))

    result = call_bound_tool(binding, "member", "read_file", {"path": "evidence.txt"})
    assert result["isError"] and f"Hook {phase}" in result["text"] and "selected project policy" in result["text"]
    assert require_workspace() == another, "Tool context must not switch the user's active project"


def test_other_active_project_hook_does_not_leak_into_bound_tools(bindings):
    import json

    from src.pragma_task_host import call_bound_tool
    from src.workspace import require_workspace, set_workspace

    request, router, prepare, workspace, _ = bindings
    workspace.joinpath("evidence.txt").write_text("SELECTED_MATERIAL")
    binding = prepare(request, router)
    another = workspace.parent / "another-project"
    another.joinpath(".clutch").mkdir(parents=True)
    another.joinpath(".clutch/hooks.json").write_text(json.dumps({"PreToolUse": [
        {"tool": "read_file", "action": "deny", "reason": "other project only"},
    ]}))
    set_workspace(str(another))
    assert "SELECTED_MATERIAL" in call_bound_tool(
        binding, "member", "read_file", {"path": "evidence.txt"},
    )["text"]
    assert require_workspace() == another


@pytest.mark.parametrize("action, message", [("deny", "permission rule"), ("ask", "approval required")])
def test_bound_tool_respects_permission_decision_before_reading(bindings, monkeypatch, action, message):
    from src.pragma_task_host import call_bound_tool
    from src.permission_rules import save_permission_rules

    request, router, prepare, workspace, _ = bindings
    workspace.joinpath("evidence.txt").write_text("MUST_NOT_READ")
    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(workspace.parent / "preferences"))
    save_permission_rules([{"pattern": "protected", "action": action}])
    result = call_bound_tool(prepare(request, router), "member", "read_file", {
        "path": "evidence.txt", "command": "protected",
    })
    assert result["isError"] and message in result["text"]


def test_bound_tool_cancellation_is_checked_after_hooks_before_execution(bindings, monkeypatch):
    from src.pragma_task_host import call_bound_tool
    from src.tool_hooks import HookVerdict
    from src.workspace import require_workspace, set_workspace

    request, router, prepare, workspace, _ = bindings
    workspace.joinpath("evidence.txt").write_text("MUST_NOT_READ")
    binding = prepare(request, router)
    set_workspace(str(workspace.parent))
    cancelled = False

    def pretool(*_args):
        nonlocal cancelled
        cancelled = True
        return HookVerdict(allowed=True)

    def check_cancelled():
        if cancelled:
            raise ValueError("Host stopped before tool execution")

    monkeypatch.setattr("src.tool_hooks.evaluate_pretool", pretool)
    monkeypatch.setattr("src.builtin_tools.execute_builtin_tool", lambda *_args, **_kwargs: pytest.fail("Stopped tool executed"))
    result = call_bound_tool(binding, "member", "read_file", {"path": "evidence.txt"}, check_cancelled=check_cancelled)
    assert result["isError"] and "Host stopped" in result["text"]
    assert require_workspace() == workspace.parent


def test_already_cancelled_bound_tool_does_not_enter_hooks(bindings, monkeypatch):
    from src.pragma_task_host import call_bound_tool

    request, router, prepare, *_ = bindings
    binding = prepare(request, router)

    def cancelled():
        raise ValueError("Original member was interrupted")

    monkeypatch.setattr("src.tool_hooks.evaluate_pretool", lambda *_: pytest.fail("Cancelled tool entered Hook"))
    with pytest.raises(ValueError, match="Original member was interrupted"):
        call_bound_tool(binding, "member", "list_dir", {"path": "."}, check_cancelled=cancelled)


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel_target", ["first-call", "already-finished-call"])
async def test_port_cancellation_is_exact_and_precedes_queued_worker(bindings, monkeypatch, cancel_target):
    import asyncio
    import json
    from types import SimpleNamespace

    from src.pragma_task_host import PragmaTaskHost

    request, router, prepare, workspace, _ = bindings
    workspace.joinpath("evidence.txt").write_text("ACTUAL_READ_EVIDENCE")
    host = PragmaTaskHost(prepare(request, router), router, request)
    stream = asyncio.StreamReader()
    host.process = SimpleNamespace(stdout=stream, stdin=None, returncode=None)
    replies = []

    async def write(frame):
        replies.append(frame)

    async def reap():
        pass  # This fixture owns only pipes; no child process to reap.

    monkeypatch.setattr(host, "_write", write)
    monkeypatch.setattr(host, "_reap", reap)
    port = {"type": "port", "method": "tool", "input": {
        "expertId": "member", "name": "read_file", "arguments": {"path": "evidence.txt"},
        "explicitSkillKeys": [],
    }}
    # All three frames arrive before either to_thread worker has started.
    for frame in ({**port, "id": "first-call"}, {"type": "port-cancel", "id": cancel_target},
                  {**port, "id": "other-call"}):
        stream.feed_data((json.dumps(frame) + "\n").encode())
    reader = asyncio.create_task(host._read())
    try:
        async with asyncio.timeout(5):
            while len(replies) < 2 and not reader.done():
                await asyncio.sleep(0.01)
        assert host.failure is None, host.failure
        by_id = {reply["id"]: reply for reply in replies}
        assert "ACTUAL_READ_EVIDENCE" in by_id["other-call"]["value"]["text"]
        first = by_id["first-call"]
        if cancel_target == "first-call":
            assert "cancel" in first["error"]["message"].lower()
            assert "ACTUAL_READ_EVIDENCE" not in repr(first)
        else:
            assert "ACTUAL_READ_EVIDENCE" in first["value"]["text"]
        # An already settled call is harmless; it cannot cancel a later call
        # from the same role or leave its transport waiting indefinitely.
        stream.feed_data((json.dumps({"type": "port-cancel", "id": "first-call"}) + "\n").encode())
        stream.feed_data((json.dumps({**port, "id": "later-call"}) + "\n").encode())
        async with asyncio.timeout(5):
            while len(replies) < 3 and not reader.done():
                await asyncio.sleep(0.01)
        assert host.failure is None, host.failure
        assert "ACTUAL_READ_EVIDENCE" in replies[-1]["value"]["text"]
    finally:
        stream.feed_eof()
        await reader
        await asyncio.gather(*host.tasks)


def test_concurrent_bound_tools_do_not_share_project_hook_context(bindings, monkeypatch):
    import json
    from concurrent.futures import ThreadPoolExecutor
    from copy import deepcopy
    from threading import Barrier

    from src import tool_hooks
    from src.pragma_task_host import call_bound_tool
    from src.workspace import require_workspace, set_workspace

    request, router, prepare, workspace, _ = bindings
    binding = prepare(request, router)
    second = workspace.parent / "second-project"
    second.mkdir()
    for root, contents in ((workspace, "PRIVATE_FIRST"), (second, "PUBLIC_SECOND")):
        root.joinpath("evidence.txt").write_text(contents)
    workspace.joinpath(".clutch").mkdir()
    workspace.joinpath(".clutch/hooks.json").write_text(json.dumps({"PreToolUse": [
        {"tool": "read_file", "action": "deny", "reason": "first project only"},
    ]}))
    second_binding = deepcopy(binding)
    second_binding["workspace"] = {"workspace_path": str(second)}
    set_workspace(str(workspace.parent))
    barrier = Barrier(2)
    original = tool_hooks.evaluate_pretool

    def overlap(*args):
        barrier.wait(timeout=5)
        return original(*args)

    monkeypatch.setattr(tool_hooks, "evaluate_pretool", overlap)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first_call = pool.submit(call_bound_tool, binding, "member", "read_file", {"path": "evidence.txt"})
        second_call = pool.submit(call_bound_tool, second_binding, "member", "read_file", {"path": "evidence.txt"})
        result = first_call.result(timeout=5)
        assert result["isError"] and "first project only" in result["text"]
        assert "PUBLIC_SECOND" in second_call.result(timeout=5)["text"]
    assert require_workspace() == workspace.parent


@pytest.mark.asyncio
async def test_host_close_during_tool_hook_prevents_executor_start(bindings, monkeypatch):
    import asyncio
    from threading import Event

    from src import builtin_tools
    from src.pragma_task_host import PragmaTaskHost
    from src.tool_hooks import HookVerdict

    request, router, prepare, workspace, _ = bindings
    workspace.joinpath("evidence.txt").write_text("MUST_NOT_READ")
    host = PragmaTaskHost(prepare(request, router), router, request)
    checking, release = Event(), Event()
    replies, executed = [], []
    original = builtin_tools.execute_builtin_tool

    def pretool(*_args):
        checking.set()
        assert release.wait(5), "Test did not release original Hook boundary"
        return HookVerdict(allowed=True)

    def execute(*args, **kwargs):
        executed.append(args)
        return original(*args, **kwargs)

    async def write(frame):
        replies.append(frame)

    monkeypatch.setattr("src.tool_hooks.evaluate_pretool", pretool)
    monkeypatch.setattr(builtin_tools, "execute_builtin_tool", execute)
    monkeypatch.setattr(host, "_write", write)
    work = asyncio.create_task(host._port({"id": "original-tool", "method": "tool", "input": {
        "expertId": "member", "name": "read_file", "arguments": {"path": "evidence.txt"},
        "explicitSkillKeys": [],
    }}))
    try:
        assert await asyncio.to_thread(checking.wait, 5)
        host.closing = True
        release.set()
        await asyncio.wait_for(work, 5)
        assert executed == []
        assert len(replies) == 1 and replies[0]["id"] == "original-tool"
        assert replies[0]["value"]["isError"] and "Host is closing" in replies[0]["value"]["text"]
        assert "MUST_NOT_READ" not in repr(replies)
    finally:
        release.set()
        await work


def test_start_request_does_not_accept_old_run_identity_or_write_permission(bindings):
    request, *_ = bindings
    from pydantic import ValidationError

    for extra in ({"run_id": "old-run"}, {"permission_mode": "full"}):
        with pytest.raises(ValidationError):
            type(request).model_validate({**request.model_dump(), **extra})


@pytest.mark.asyncio
async def test_concurrent_duplicate_submission_reserves_only_one_host(bindings, monkeypatch):
    import asyncio
    from src import pragma_task_host

    request, router, *_ = bindings
    created = []

    class Host:
        def __init__(self, *_args):
            created.append(self)

        async def start(self):
            await asyncio.sleep(0.01)
            return {"missionId": str(uuid4())}

    monkeypatch.setattr(pragma_task_host, "PragmaTaskHost", Host)
    run_id = "run_" + request.request_id.hex
    try:
        results = await asyncio.gather(
            pragma_task_host.start_team_task(request, router),
            pragma_task_host.start_team_task(request, router), return_exceptions=True,
        )
        assert len(created) == 1
        assert sum(isinstance(result, dict) for result in results) == 1
        assert sum(isinstance(result, pragma_task_host.PragmaSourceError) and result.code == "TEAM_TASK_REQUEST_EXISTS" for result in results) == 1
    finally:
        pragma_task_host.active_hosts.pop(run_id, None)


@pytest.mark.asyncio
async def test_slow_duplicate_cannot_restart_a_host_that_already_finished(bindings, monkeypatch):
    import asyncio
    import threading
    from src import pragma_task_host
    from src.run_history import register_pragma_task

    request, router, prepare, *_ = bindings
    accepted = threading.Event()
    lock = threading.Lock()
    preparations = 0
    created = []
    run_id = "run_" + request.request_id.hex

    def delayed_prepare(*args):
        nonlocal preparations
        with lock:
            preparations += 1
            number = preparations
        if number == 2:
            assert accepted.wait(2)
        return prepare(*args)

    class Host:
        def __init__(self, binding, *_args):
            self.binding = binding
            created.append(self)

        async def start(self):
            register_pragma_task(run_id, mission_id=str(uuid4()), title=request.title,
                workspace=self.binding["workspace"], active_clutch_ids=set())
            pragma_task_host.active_hosts.pop(run_id)
            accepted.set()
            return {}

        async def close(self):
            pass

    monkeypatch.setattr(pragma_task_host, "prepare_team_binding", delayed_prepare)
    monkeypatch.setattr(pragma_task_host, "PragmaTaskHost", Host)
    try:
        results = await asyncio.gather(
            pragma_task_host.start_team_task(request, router),
            pragma_task_host.start_team_task(request, router), return_exceptions=True,
        )
        assert len(created) == 1, "A missing live handle must not override the saved native task identity"
        assert sum(isinstance(result, dict) for result in results) == 1
        assert sum(isinstance(result, pragma_task_host.PragmaSourceError) and result.code == "TEAM_TASK_REQUEST_EXISTS" for result in results) == 1
    finally:
        accepted.set()
        pragma_task_host.active_hosts.pop(run_id, None)


@pytest.mark.asyncio
async def test_concurrent_close_callers_both_wait_for_native_settlement(bindings):
    import asyncio
    from src.pragma_task_host import PragmaTaskHost

    request, router, prepare, *_ = bindings
    task = PragmaTaskHost(prepare(request, router), router, request)
    settle = asyncio.Event()
    requested = asyncio.Event()
    calls = []

    class Input:
        closed = False

        def close(self):
            self.closed = True

    class Process:
        stdin = Input()
        returncode = None

        async def wait(self):
            await settle.wait()
            self.returncode = 0

    async def shutdown(method, _value):
        calls.append(method)
        requested.set()
        await settle.wait()

    task.process = Process()
    task.request = shutdown
    first = asyncio.create_task(task.close())
    await requested.wait()
    second = asyncio.create_task(task.close())
    try:
        await asyncio.sleep(0)
        assert not second.done(), "A second shutdown cannot forget an unsettled original Host"
    finally:
        settle.set()
        await asyncio.gather(first, second)
    assert calls == ["shutdown"]
    assert task.process.returncode == 0 and task.process.stdin.closed


@pytest.mark.asyncio
async def test_start_failure_remains_visible_when_cleanup_also_fails(bindings, monkeypatch):
    from src import pragma_task_host

    request, router, *_ = bindings

    class Host:
        def __init__(self, *_args):
            pass

        async def start(self):
            raise ValueError("Original startup binding failed")

        async def close(self):
            raise TimeoutError("Original Host shutdown timed out")

    monkeypatch.setattr(pragma_task_host, "PragmaTaskHost", Host)
    with pytest.raises(ValueError, match="Original startup binding failed") as captured:
        await pragma_task_host.start_team_task(request, router)
    assert any("shutdown timed out" in note for note in captured.value.__notes__)
    assert "run_" + request.request_id.hex not in pragma_task_host.active_hosts


@pytest.mark.parametrize("phase", ["scope", "binding", "accepted"])
def test_create_route_reports_only_preacceptance_errors_as_rejection(bindings, monkeypatch, phase):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from src import pragma_task_host
    from src.routes.expert_teams import router as team_router
    from src.run_history import get_run_record, register_pragma_task

    request, models, _, workspace, _ = bindings
    closed = []

    class Host:
        def __init__(self, binding, _router, accepted):
            self.binding = binding
            self.accepted = accepted

        async def start(self):
            assert phase == "accepted", "Invalid preparation must never start a Host"
            register_pragma_task("run_" + self.accepted.request_id.hex,
                mission_id="original-mission", title=self.accepted.title,
                workspace=self.binding["workspace"], active_clutch_ids=set())
            raise ValueError("Malformed startup reply after original acceptance")

        async def close(self):
            closed.append(True)

    monkeypatch.setattr(pragma_task_host, "PragmaTaskHost", Host)
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    data = request.model_dump(mode="json")
    if phase == "scope":
        data["workspace_id"] = "not-authorized"
    elif phase == "binding":
        data["members"][0]["model_id"] = "not-an-exact-model"
    app = FastAPI()
    app.include_router(team_router)
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.post("/api/expert-teams/tasks", json=data)
    run_id = "run_" + request.request_id.hex
    if phase == "accepted":
        assert response.status_code == 500, "A post-acceptance failure is not TEAM_BINDING_REJECTED"
        assert get_run_record(run_id)["runtime_ref"]["missionId"] == "original-mission"
        assert closed == [True]
    else:
        assert response.status_code == (403 if phase == "scope" else 409)
        assert response.json()["detail"]["code"] == ("TEAM_SCOPE_REJECTED" if phase == "scope" else "TEAM_BINDING_REJECTED")
        assert get_run_record(run_id) is None and closed == []
    assert run_id not in pragma_task_host.active_hosts


def test_command_route_uses_saved_mission_and_exact_execution_interaction(bindings):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from src.pragma_task_host import active_hosts
    from src.routes.expert_teams import router
    from src.run_history import register_pragma_task, upsert_session

    request, _, prepare, workspace, _ = bindings
    mission, execution, command = str(uuid4()), str(uuid4()), str(uuid4())
    record = register_pragma_task("native", mission_id=mission, title="Native",
        workspace={"id": request.workspace_id, "name": workspace.name, "workspace_path": str(workspace)},
        active_clutch_ids=set())
    received = []

    class Host:
        mission_id = mission
        ready = True

        async def request(self, method, value):
            received.append((method, value))
            return {"state": "accepted"}

    active_hosts["native"] = Host()
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    try:
        assert client.post("/api/runs/native/runtime/commands", json={
            "request_id": command, "kind": "respond", "execution_id": execution,
        }).status_code == 422
        response = client.post("/api/runs/native/runtime/commands", json={
            "request_id": command, "kind": "respond", "execution_id": execution,
            "interaction_id": "original-interaction", "response": {"approved": True},
        })
        assert response.status_code == 200
        assert received == [("submit", {"missionId": mission, "requestId": command, "kind": "respond",
            "target": {"executionId": execution, "interactionId": "original-interaction"},
            "payload": {"kind": "respond", "response": {"approved": True}}})]
        turn = str(uuid4())
        for missing in ({}, {"turn_id": turn}, {"prompt": "补充"}, {"turn_id": turn, "prompt": "  "}):
            assert client.post("/api/runs/native/runtime/commands", json={
                "request_id": command, "kind": "steer", "execution_id": execution, **missing,
            }).status_code == 422
        response = client.post("/api/runs/native/runtime/commands", json={
            "request_id": command, "kind": "steer", "execution_id": execution,
            "turn_id": turn, "prompt": "只核对目录 A",
        })
        assert response.status_code == 200
        assert received[-1] == ("submit", {"missionId": mission, "requestId": command, "kind": "steer",
            "target": {"executionId": execution, "turnId": turn},
            "payload": {"kind": "steer", "input": {"prompt": "只核对目录 A"}}})
        invocation = str(uuid4())
        response = client.post("/api/runs/native/runtime/commands", json={
            "request_id": command, "kind": "interrupt", "execution_id": execution,
            "invocation_id": invocation, "reason": "Stop only this member call",
        })
        assert response.status_code == 200, response.text
        assert received[-1] == ("submit", {"missionId": mission, "requestId": command, "kind": "interrupt",
            "expectedExecutionId": execution, "target": {"executionId": execution, "invocationId": invocation},
            "payload": {"kind": "interrupt", "reason": "Stop only this member call"}})
        before_rejected = len(received)
        for extra in ({"invocation_id": "same-name-member"}, {"turn_id": turn},
                      {"kind": "respond", "interaction_id": "question", "response": {"approved": True}},
                      {"kind": "steer", "turn_id": turn, "prompt": "correction"},
                      {"kind": "send", "prompt": "continue"}):
            assert client.post("/api/runs/native/runtime/commands", json={
                "request_id": command, "kind": "interrupt", "execution_id": execution,
                "invocation_id": invocation, **extra,
            }).status_code == 422
        assert len(received) == before_rejected
        active_hosts.pop("native")
        assert client.post("/api/runs/native/runtime/commands", json={
            "request_id": command, "kind": "interrupt", "execution_id": execution,
            "invocation_id": invocation,
        }).status_code == 409
        active_hosts["native"] = Host()
        for extra in ({"mission_id": str(uuid4())}, {"kind": "send"}):
            assert client.post("/api/runs/native/runtime/commands", json={
                "request_id": command, "kind": "interrupt", "execution_id": execution, **extra,
            }).status_code == 422
        upsert_session({"run_id": "old"})
        assert client.post("/api/runs/old/runtime/commands", json={
            "request_id": command, "kind": "interrupt", "execution_id": execution,
        }).status_code == 409
        assert client.get(f"/api/runs/missing/runtime/commands/{command}").status_code == 404
    finally:
        active_hosts.pop("native", None)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["send", "respond"])
@pytest.mark.parametrize("changed", ["workspace", "credentials", "missing_credentials", "skill"])
async def test_continuation_revalidates_current_authority_before_spawning(bindings, monkeypatch, changed, kind):
    from src import pragma_task_host as module
    request, models, prepare, _workspace, _ = bindings
    binding = prepare(request, models)

    async def prepared(*_args):
        return {"binding": binding, "missionId": str(uuid4())}

    monkeypatch.setattr(module, "prepare_task_continuation" if kind == "send" else "prepare_task_human_response", prepared)
    monkeypatch.setattr(module, "PragmaTaskHost", lambda *_args, **_kwargs: pytest.fail("Rejected resources started a Host"))
    if changed == "workspace":
        monkeypatch.setattr(module, "list_workspaces", lambda: {"workspaces": []})
    elif changed == "credentials":
        def unavailable(_provider):
            raise ValueError("The selected provider is no longer available")
        monkeypatch.setattr(models, "get_api_key", unavailable)
    elif changed == "missing_credentials":
        # Use the real router's missing-key failure, not a substitute ValueError.
        monkeypatch.setattr(models, "get_api_key", lambda _provider: None)
    else:
        monkeypatch.setattr(module, "resolve_skill_file", lambda _key: ("other/source", None))
    with pytest.raises(module.PragmaSourceError) as error:
        if kind == "send":
            await module.continue_team_task("continued-task", str(uuid4()), str(uuid4()), "Rework", models)
        else:
            await module.resume_team_task_response("continued-task", str(uuid4()), str(uuid4()), "question", {"approved": True}, models)
    prefix = "PRAGMA_CONTINUE" if kind == "send" else "PRAGMA_RESPONSE"
    assert error.value.code in {f"{prefix}_SCOPE_REJECTED", f"{prefix}_BINDING_REJECTED"}


@pytest.mark.parametrize("kind", ["send", "respond"])
@pytest.mark.parametrize("change", ["missing", "endpoint"])
def test_cold_command_credential_failure_reports_cause(bindings, monkeypatch, kind, change):
    from dataclasses import replace
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from src import pragma_task_host as module
    from src.routes import expert_teams

    request, models, prepare, *_ = bindings
    binding = prepare(request, models)

    async def prepared(*_args):
        return {"binding": binding, "missionId": str(uuid4())}

    async def no_host(*_args, **_kwargs):
        return None

    monkeypatch.setattr(module, "prepare_task_continuation" if kind == "send" else "prepare_task_human_response", prepared)
    monkeypatch.setattr(expert_teams, "_task_host", no_host)
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    if change == "missing":
        monkeypatch.setattr(models, "get_api_key", lambda _provider: None)
    else:
        original, _ = models.resolve_for_model("connection-a")
        models.register_model(replace(original, base_url="http://127.0.0.1:2/v1"))
    monkeypatch.setattr(module, "PragmaTaskHost", lambda *_args, **_kwargs: pytest.fail("Missing credential started a Host"))
    app = FastAPI()
    app.include_router(expert_teams.router)
    body = {"kind": kind, "request_id": str(uuid4()), "execution_id": str(uuid4()),
            **({"prompt": "Continue"} if kind == "send" else {"interaction_id": "approval", "response": {"approved": True}})}
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.post("/api/runs/cold-task/runtime/commands", json=body)
    assert response.status_code == 409
    prefix = "PRAGMA_CONTINUE" if kind == "send" else "PRAGMA_RESPONSE"
    assert response.json()["detail"]["code"] == f"{prefix}_BINDING_REJECTED"
    message = response.json()["detail"]["message"]
    assert ("缺少可用凭据" if change == "missing" else "模型服务地址或提供商已更改") in message
    assert "cold-task" not in module.active_hosts
    assert "continued-task" not in module.active_hosts


@pytest.mark.parametrize("kind", ["send", "respond"])
async def test_continuation_receipt_retry_does_not_revalidate_or_recover_a_host(bindings, monkeypatch, kind):
    from src import pragma_task_host as module
    _request, models, _prepare, _workspace, _ = bindings
    existing = {"operation": {"state": "applied"}, "owner": "live"}

    async def prepared(*_args):
        return {"existing": existing}

    monkeypatch.setattr(module, "prepare_task_continuation" if kind == "send" else "prepare_task_human_response", prepared)
    monkeypatch.setattr(module, "_validate_continuation_resources", lambda *_args: pytest.fail("A receipt read resolved credentials"))
    monkeypatch.setattr(module, "PragmaTaskHost", lambda *_args, **_kwargs: pytest.fail("A receipt read recovered a Host"))
    if kind == "send":
        material = module.TeamTaskAttachment(id=uuid4(), kind="file", name="removed.log", path="removed.log")
        assert await module.continue_team_task("continued-task", str(uuid4()), str(uuid4()), "Rework", models,
            attachments=[material]) is existing
    else:
        assert await module.resume_team_task_response("continued-task", str(uuid4()), str(uuid4()), "question", {"approved": True}, models) is existing


@pytest.mark.parametrize("case", ["file", "directory", "missing", "outside", "symlink", "duplicate", "wrong_type"])
async def test_continuation_materials_use_original_workspace_and_preserve_native_payload(bindings, monkeypatch, case):
    import json
    from src import pragma_task_host as module
    request, models, prepare, workspace, _ = bindings
    binding = prepare(request, models)
    before = json.dumps(binding, sort_keys=True)
    log = workspace / "training.log"
    log.write_text("Only a local observation; not a successful cloud training job.")
    outside = workspace.parent / "outside.log"
    outside.write_text("outside")
    (workspace / "link.log").symlink_to(outside)
    material = module.TeamTaskAttachment(id=uuid4(), name="training.log", kind="directory" if case == "directory" else "file",
        path={"file": "training.log", "directory": ".", "missing": "missing.log", "outside": str(outside),
              "symlink": "link.log", "duplicate": "training.log", "wrong_type": "."}[case])
    materials = [material, material] if case == "duplicate" else [material]
    commands = []

    async def prepared(_run_id, command):
        commands.append(json.loads(json.dumps(command)))
        return {"binding": binding, "missionId": "original-mission"}

    class Host:
        def __init__(self, accepted, _router, **_kwargs):
            assert accepted is binding

        async def continue_task(self, command):
            assert command["payload"] == commands[0]["payload"]
            return {"accepted": True}

    module.upsert_session({"run_id": "materials-task", "runtime_ref": {
        "runtime": "pragma", "missionId": "original-mission", "workspacePath": str(workspace)}})
    monkeypatch.setattr(module, "prepare_task_continuation", prepared)
    monkeypatch.setattr(module, "PragmaTaskHost", Host)
    try:
        call = module.continue_team_task("materials-task", str(uuid4()), str(uuid4()), "核查本轮日志", models, attachments=materials)
        if case in {"file", "directory"}:
            assert await call == {"accepted": True}
            assert commands[0]["payload"]["input"]["attachments"] == [material.model_dump(mode="json")]
        else:
            with pytest.raises(module.PragmaSourceError) as error:
                await call
            assert error.value.code in {"PRAGMA_CONTINUE_SCOPE_REJECTED", "PRAGMA_CONTINUE_BINDING_REJECTED"}
            assert "materials-task" not in module.active_hosts
        assert json.dumps(binding, sort_keys=True) == before
    finally:
        module.active_hosts.pop("materials-task", None)


@pytest.mark.parametrize("kind", ["steer", "respond", "interrupt"])
def test_materials_cannot_be_silently_ignored_by_non_send_commands(kind):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from src.routes.expert_teams import router
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        reply = client.post("/api/runs/any/runtime/commands", json={"kind": kind,
            "request_id": str(uuid4()), "execution_id": str(uuid4()),
            "attachments": [{"id": str(uuid4()), "kind": "file", "name": "training.log", "path": "training.log"}]})
    assert reply.status_code == 422
    assert reply.json()["detail"]["code"] == "CONTINUATION_MATERIALS_REQUIRED"


@pytest.mark.parametrize("exit_code", ["PRAGMA_HOST_EXITED", "PRAGMA_HOST_SETTLING", "PRAGMA_HOST_UNAVAILABLE", "PRAGMA_HOST_TRANSPORT_FAILED"])
@pytest.mark.parametrize("receipt", ["accepted", "missing", "conflict", "unreadable"])
async def test_response_reconciles_original_receipt_when_live_host_exits(monkeypatch, exit_code, receipt):
    import httpx
    from fastapi import FastAPI
    from src.pragma_source import PragmaSourceError
    from src.routes import expert_teams

    request_id, execution_id = str(uuid4()), str(uuid4())
    response = {"approved": True}
    existing = {"operation": {"state": "applied"}, "owner": "live"}
    calls = []

    class ExitingHost:
        mission_id = "original-mission"

        async def request(self, method, command):
            calls.append((method, command))
            raise PragmaSourceError(503, exit_code, "Original host finished")

    async def current_host(*_args, **_kwargs):
        return ExitingHost()

    async def read_receipt(run_id, command):
        assert exit_code != "PRAGMA_HOST_TRANSPORT_FAILED", "Transport corruption must not be hidden by an older receipt"
        assert run_id == "original-task"
        assert command == {"missionId": "original-mission", "requestId": request_id, "kind": "respond",
                           "target": {"executionId": execution_id, "interactionId": "original-approval"},
                           "payload": {"kind": "respond", "response": response}}
        if receipt == "conflict":
            raise PragmaSourceError(409, "PRAGMA_RESPONSE_REQUEST_CONFLICT", "Changed request")
        if receipt == "unreadable":
            raise PragmaSourceError(502, "PRAGMA_SOURCE_UNREADABLE", "Original archive is unreadable")
        return {"existing": existing} if receipt == "accepted" else {"binding": {}}

    monkeypatch.setattr(expert_teams, "_task_host", current_host)
    monkeypatch.setattr(expert_teams, "prepare_task_human_response", read_receipt, raising=False)
    monkeypatch.setattr(expert_teams, "resume_team_task_response", lambda *_args: pytest.fail("Receipt read restarted a host"))
    app = FastAPI()
    app.include_router(expert_teams.router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        reply = await client.post("/api/runs/original-task/runtime/commands", json={
            "kind": "respond", "request_id": request_id, "execution_id": execution_id,
            "interaction_id": "original-approval", "response": response})
    assert len(calls) == 1, "Reconciliation must not submit the command again"
    if exit_code == "PRAGMA_HOST_TRANSPORT_FAILED":
        assert (reply.status_code, reply.json()["detail"]["code"]) == (503, exit_code)
    elif receipt == "accepted":
        assert reply.status_code == 200 and reply.json() == existing
    else:
        expected = {"missing": (503, exit_code), "conflict": (409, "PRAGMA_RESPONSE_REQUEST_CONFLICT"),
                    "unreadable": (502, "PRAGMA_SOURCE_UNREADABLE")}[receipt]
        assert (reply.status_code, reply.json()["detail"]["code"]) == expected


@pytest.mark.parametrize("kind", ["send", "respond"])
@pytest.mark.parametrize("changed", ["deleted", "frozen", "reassigned"])
async def test_continuation_rechecks_deleted_or_changed_identity_after_resource_await(bindings, monkeypatch, kind, changed):
    from src import pragma_task_host as module, run_history

    request, models, prepare, workspace, _ = bindings
    binding = prepare(request, models)
    record = {"run_id": "continued-task", "runtime_ref": {
        "runtime": "pragma", "missionId": "original-mission", "workspacePath": str(workspace)}}
    run_history.upsert_session(record)

    async def prepared(*_args):
        return {"binding": binding, "missionId": "original-mission"}

    def change_during_resource_read(*_args):
        if changed == "deleted":
            run_history.delete_session("continued-task")
        elif changed == "frozen":
            run_history.update_run_record("continued-task", {"frozen": True})
        else:
            run_history.upsert_session({**record, "runtime_ref": {**record["runtime_ref"], "missionId": "other-mission"}})

    monkeypatch.setattr(module, "prepare_task_continuation" if kind == "send" else "prepare_task_human_response", prepared)
    monkeypatch.setattr(module, "_validate_continuation_resources", change_during_resource_read)
    monkeypatch.setattr(module, "PragmaTaskHost", lambda *_args, **_kwargs: pytest.fail("Changed identity started a Host"))
    with pytest.raises(module.PragmaSourceError) as error:
        if kind == "send":
            await module.continue_team_task("continued-task", str(uuid4()), str(uuid4()), "Rework", models)
        else:
            await module.resume_team_task_response("continued-task", str(uuid4()), str(uuid4()), "question", {"approved": True}, models)
    assert error.value.code.endswith("_TARGET_CHANGED")
    assert "continued-task" not in module.active_hosts


@pytest.mark.parametrize("kind", ["send", "respond"])
async def test_concurrent_continuations_reserve_one_original_host_and_unknown_reply_does_not_cancel_it(bindings, monkeypatch, kind):
    import asyncio
    from src import pragma_task_host as module
    request, models, prepare, _workspace, _ = bindings
    binding = prepare(request, models)
    module.upsert_session({"run_id": "continued-task", "runtime_ref": {
        "runtime": "pragma", "missionId": "original-mission", "workspacePath": str(_workspace)}})
    prepared_ready = asyncio.Event()
    release = asyncio.Event()
    created = []

    async def prepared(*_args):
        await asyncio.sleep(0)
        return {"binding": binding, "missionId": "original-mission"}

    class Host:
        def __init__(self, accepted, _router, *, run_id, mission_id):
            assert accepted is binding and run_id == "continued-task" and mission_id == "original-mission"
            self.continuation_submitted = False
            created.append(self)

        async def continue_task(self, command):
            assert command["missionId"] == "original-mission" and command["kind"] == kind
            self.continuation_submitted = True
            prepared_ready.set()
            await release.wait()
            raise asyncio.CancelledError("HTTP client left after submit")

        async def close(self):
            pytest.fail("Unknown HTTP receipt cancelled an accepted original task")

    monkeypatch.setattr(module, "prepare_task_continuation" if kind == "send" else "prepare_task_human_response", prepared)
    monkeypatch.setattr(module, "PragmaTaskHost", Host)
    async def invoke():
        if kind == "send":
            return await module.continue_team_task("continued-task", str(uuid4()), str(uuid4()), "Rework", models)
        return await module.resume_team_task_response("continued-task", str(uuid4()), str(uuid4()), "question", {"approved": True}, models)
    first = asyncio.create_task(invoke())
    try:
        await asyncio.wait_for(prepared_ready.wait(), 5)
        with pytest.raises(module.PragmaSourceError, match="宿主"):
            await invoke()
        assert len(created) == 1
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await first
        assert module.active_hosts["continued-task"] is created[0]
    finally:
        release.set()
        if not first.done():
            first.cancel()
        await asyncio.gather(first, return_exceptions=True)
        module.active_hosts.pop("continued-task", None)


@pytest.mark.parametrize("mode", ["complete", "materials", "optional-missing", "interrupt", "eof", "explicit-skill", "observe", "observe-reentry", "observe-interrupt", "observe-eof", "observe-large-output", "human-question", "human-member", "steer", "continuation", "continuation-observe", "continuation-interrupt", "continuation-eof", "continuation-human", "continuation-after-stop", "member-stop", "member-stop-human", "member-stop-tool", "member-stop-tool-late", "file-approve", "file-reject", "file-native-approve", "file-native-reject", "file-native-mixed", "file-native-browser", "file-partial", "file-post-hook", "member-stop-approval", "file-browser", "file-rework-browser", "file-rework-reject-browser", "file-rework-saved-browser", "checkpoint-question", "checkpoint-member", "checkpoint-file", "continuation-checkpoint", "checkpoint-file-eof", "checkpoint-question-stop", "resume-question", "resume-question-saved", "resume-member", "resume-sdk-upgrade", "resume-file-approve", "resume-file-native-approve", "resume-file-reject", "resume-file-approve-browser", "resume-file-reject-browser", "resume-identical-members"])
async def test_packaged_production_host_delegation_and_original_source(bindings, monkeypatch, tmp_path, mode, *, expected_output=None):
    """Opt-in integration invokes the production modules and packaged SDK only.

    The HTTP Provider is scripted; this is not real-model or User acceptance.
    """
    import asyncio
    import json
    import os
    import re
    import threading
    from dataclasses import replace
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from pathlib import Path

    import httpx
    from fastapi import FastAPI

    from src.pragma_source import read_current_source
    from src.pragma_task_host import active_hosts, shutdown_task_hosts
    from src.routes.expert_teams import router as team_router
    from src.routes.runtime_sources import router as source_router
    from src.run_history import get_run_record

    selected_bundle = os.environ.get("YUNBAO_TEST_PRAGMA_BUNDLE")
    if not selected_bundle:
        pytest.skip("Supply an explicit packaged production runtime for integration")
    upgrading = mode == "resume-sdk-upgrade"
    previous_bundle = os.environ.get("YUNBAO_TEST_PRAGMA_PREVIOUS_BUNDLE")
    if upgrading:
        if not previous_bundle:
            pytest.skip("Supply the previous SDK bundle for cross-version cold recovery")
        mode = "resume-file-approve"
    browser_mode = mode.endswith("-browser")
    rework_browser = mode.startswith("file-rework")
    if browser_mode and os.environ.get("YUNBAO_TEST_PRAGMA_BROWSER") != "1":
        pytest.skip("Explicit browser integration opt-in required")
    assert Path(selected_bundle, "host/task-host.mjs").is_file()
    monkeypatch.setenv("YUNBAO_PRAGMA_BUNDLE", previous_bundle if upgrading else selected_bundle)
    monkeypatch.setenv("YUNBAO_PRAGMA_HOME", str(tmp_path / "native-home"))
    monkeypatch.setenv("NODE_OPTIONS", "--unselected-extension")
    request, models, prepare, workspace, _ = bindings
    file_mode = mode.startswith(("file-", "checkpoint-file", "resume-file")) or mode == "member-stop-approval"
    checks_injection = mode in {"observe", "continuation-observe"}
    if checks_injection:
        request = request.model_copy(update={"instructions": "ACCEPTED_TEAM_INSTRUCTIONS: preserve the requested scope and evidence."})
        if mode == "continuation-observe":
            request = request.model_copy(update={"skill_invocations": ["exact/manual"]})
    native_mode = "native" in mode
    reject_file = mode in {"file-reject", "file-native-reject"}
    if file_mode:
        request = type(request).model_validate({**request.model_dump(), "permission_mode": "auto_edit"})
    if mode == "file-post-hook":
        workspace.joinpath(".clutch").mkdir()
        workspace.joinpath(".clutch/hooks.json").write_text(json.dumps({"PostToolUse": [
            {"tool": "apply_patch", "action": "deny", "reason": "inspect written output"},
        ]}))
    if mode == "optional-missing":
        workspace.parent.joinpath("methods/manual/SKILL.md").unlink()
    if mode == "explicit-skill":
        request = request.model_copy(update={"skill_invocations": ["exact/manual"]})
    accepted_text = request.prompt
    continuing = mode.startswith("continuation")
    member_stopping = mode.startswith("member-stop")
    wires = []
    errors = []
    invocation_ids = []
    member_waiting = threading.Event()
    lead_after_member_stop = threading.Event()
    release_response = threading.Event()
    release_lead_response = threading.Event()
    recovered_member_b_answered = threading.Event()
    tool_finished = threading.Event()
    tool_reads = []
    executed_tools = []
    if mode.startswith("resume-"):
        from src import builtin_tools
        original_execute = builtin_tools.execute_builtin_tool

        def observed_execute(name, args, **kwargs):
            executed_tools.append((name, args))
            return original_execute(name, args, **kwargs)

        monkeypatch.setattr(builtin_tools, "execute_builtin_tool", observed_execute)
    workspace.joinpath("evidence.txt").write_text("ACTUAL_SELECTED_WORKSPACE_EVIDENCE")
    if mode.startswith("member-stop-tool"):
        from src import builtin_tools, tool_hooks, pragma_task_host

        original_pretool = tool_hooks.evaluate_pretool
        original_execute = builtin_tools.execute_builtin_tool
        original_bound = pragma_task_host.call_bound_tool

        def held_pretool(name, args):
            if name == "read_file":
                member_waiting.set()
                assert release_response.wait(30), "Test did not release tool Hook"
            return original_pretool(name, args)

        def execute(name, args, **kwargs):
            if name == "read_file":
                tool_reads.append(args["path"])
            return original_execute(name, args, **kwargs)

        def bound(binding, expert_id, name, args, **kwargs):
            try:
                return original_bound(binding, expert_id, name, args, **kwargs)
            finally:
                if name == "read_file":
                    tool_finished.set()

        monkeypatch.setattr(tool_hooks, "evaluate_pretool", held_pretool)
        monkeypatch.setattr(builtin_tools, "execute_builtin_tool", execute)
        monkeypatch.setattr(pragma_task_host, "call_bound_tool", bound)
    if mode == "materials":
        workspace.joinpath("sources").mkdir()
        materials = [
            {"id": str(uuid4()), "kind": "file", "name": "evidence.txt", "path": "evidence.txt"},
            {"id": str(uuid4()), "kind": "directory", "name": "sources", "path": "sources"},
        ]
        request = type(request).model_validate({**request.model_dump(), "attachments": materials})
        accepted_materials = [{**item, "path": str(workspace / item["path"])} for item in materials]

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            try:
                wire = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                wires.append((self.path, wire))
                if expected_output is not None:
                    assert wire["max_tokens"] == expected_output
                    assert wire["reasoning_effort"] == "max"
                    assert wire["thinking"] == {"type": "enabled"}
                    for message in wire["messages"]:
                        if message.get("tool_calls"):
                            assert message["reasoning_content"] == "Verified tool selection."
                from src.agent_storage import get_agent_by_id
                member_id = "replacement" if mode == "file-rework-saved-browser" else "member"
                member_executor_id = get_agent_by_id(member_id)["pragmaResourceId"] if "saved" in mode else "member"
                if native_mode:
                    member_executor_id = native_team["refs"]["member"].removeprefix("expert:")
                    tools = {tool["function"]["name"] for tool in wire["tools"]}
                    assert not tools.intersection({"bash", "read", "write", "edit"}), tools
                    if self.path.startswith("/lead/") and mode != "file-native-mixed":
                        assert "list_dir" in tools and not tools.intersection({"read_file", "read_skill", "apply_patch"})
                        assert "METHOD_allowed" not in json.dumps(wire)
                    elif self.path.startswith("/member/"):
                        assert {"read_file", "read_skill", "apply_patch"}.issubset(tools) and "list_dir" not in tools
                        assert wire.get("reasoning_effort") == "low"
                    assert "LATER_NATIVE_DEFINITION_MUST_NOT_REPLACE_ACCEPTED_TASK" not in json.dumps(wire)
                messages = wire["messages"]
                reworking = rework_browser and "NATIVE_REWORK_REQUEST" in json.dumps(messages)
                if reworking:
                    # Original Context must be present, but old tool receipts
                    # are not the result of this new, explicitly requested job.
                    start = max(index for index, message in enumerate(messages)
                                if message["role"] == "user" and "NATIVE_REWORK_REQUEST" in json.dumps(message))
                    messages = messages[start:]
                text = json.dumps([message for message in messages if message["role"] == "tool"], ensure_ascii=False)
                patch_call_ids = {tool_call["id"] for message in messages
                                  for tool_call in message.get("tool_calls", [])
                                  if tool_call["function"]["name"] == "apply_patch"}
                # A checkpoint records the interrupted call as a tool error,
                # not a completed write. Native recovery asks the model to
                # recreate only this pending operation; its durable human
                # response is then consumed by the original Core controller.
                patch_resolved = any(message["role"] == "tool"
                                     and message.get("tool_call_id") in patch_call_ids
                                     and "Execution checkpointed while waiting for human input:" not in json.dumps(message)
                                     for message in messages)
                call = None
                is_summary = any(message["role"] == "system" and str(message.get("content", "")).startswith(
                    "You are a context summarization assistant.") for message in wire["messages"])
                if is_summary:
                    # PI natively compacts the oversized assistant message.
                    # Support that exact no-tool request instead of disabling
                    # native compaction or accepting an arbitrary lost toolbox.
                    assert mode == "observe-large-output" and self.path.startswith("/lead/")
                    assert "tools" not in wire
                    assert "ACTUAL_SELECTED_WORKSPACE_EVIDENCE" in json.dumps(wire["messages"])
                    output = ("## Goal\nRead the selected method and actual evidence file.\n"
                              "## Constraints & Preferences\nUse the selected read-only workspace.\n"
                              "## Progress\n### Done\n- [x] Member read exact/allowed and evidence.txt.\n"
                              "### In Progress\nNone.\n### Blocked\nNone.\n"
                              "## Key Decisions\nUse actual tool evidence.\n"
                              "## Next Steps\nNo new action requested.\n"
                              "## Critical Context\nACTUAL_SELECTED_WORKSPACE_EVIDENCE; "
                              "TEAM_VERIFIED_FROM_ACTUAL_READS.")
                elif self.path.startswith("/lead/"):
                    assert "tools" in wire, "Coordinator lost its native toolbox"
                    assert any(tool["function"]["name"] == "spawn_expert" for tool in wire["tools"]), "Coordinator lost native team tools"
                    if mode == "file-rework-saved-browser" and any(
                        message["role"] == "user" and "NATIVE_COLLABORATION_PROBE" in json.dumps(message)
                        for message in messages
                    ):
                        output = "COLLABORATION_PROBE_OK"
                    elif mode == "file-rework-saved-browser" and not any(
                        tool_call["function"]["name"] == "read_expert_context"
                        for message in messages for tool_call in message.get("tool_calls", [])
                    ):
                        call = ("read_expert_context", {"namespace": "evidence", "id": "document"})
                    elif mode == "resume-identical-members":
                        members = list(dict.fromkeys(re.findall(r'\\"invocationId\\"\s*:\s*\\"([^\\"]+)\\"', text)))
                        if len(members) < 2:
                            label = "A" if not members else "B"
                            call = ("spawn_expert", {"expertId": member_executor_id, "task": f"NATIVE_MEMBER_{label}: ask the user whether to continue."})
                        elif "NATIVE_MEMBER_A_ANSWER_" not in text or "NATIVE_MEMBER_B_ANSWER_" not in text:
                            call = ("wait_experts", {"invocationIds": members, "timeoutMs": 30000})
                        else:
                            output = "TEAM_MEMBERS_RESPONDED"
                    elif reworking:
                        assert "TEAM_VERIFIED_FROM_ACTUAL_READS" in json.dumps(wire["messages"])
                        assert "ROLE_lead" in json.dumps(wire["messages"])
                        assert "NEW_TEAM_RULE_MUST_NOT_REPLACE_ACCEPTED_TASK" not in json.dumps(wire["messages"])
                        if "invocationId" not in text:
                            call = ("spawn_expert", {"expertId": member_executor_id, "task": "NATIVE_REWORK_REQUEST: read the original report, update it, then verify the file."})
                        elif "MEMBER_REWORK" not in text:
                            invocation = re.search(r'\\"invocationId\\"\s*:\s*\\"([^\\"]+)\\"', text)
                            assert invocation is not None, text
                            call = ("wait_experts", {"invocationIds": [invocation.group(1)], "timeoutMs": 30000})
                        else:
                            output = "TEAM_REWORK_REJECTED" if mode == "file-rework-reject-browser" else "TEAM_REWORK_VERIFIED"
                    elif continuing and "NATIVE_REWORK_REQUEST" in json.dumps(wire["messages"]):
                        context_evidence = accepted_text if mode == "continuation-after-stop" else "TEAM_VERIFIED_FROM_ACTUAL_READS"
                        assert context_evidence in json.dumps(wire["messages"]), "Continuation lost original Context"
                        assert "ROLE_lead" in json.dumps(wire["messages"]), "Continuation lost accepted expert snapshot"
                        assert "MUTATED_ROLE" not in json.dumps(wire["messages"])
                        if mode in {"continuation-human", "continuation-checkpoint"} and "CONFIRMED_SCOPE_A" not in text:
                            call = ("askUserQuestion", {"questions": [
                                {"header": "返工范围", "question": "处理哪些文件？", "kind": "text", "options": []}]})
                        else:
                            output = "NATIVE_REWORK_FROM_ORIGINAL_CONTEXT"
                    elif (mode in {"human-question", "resume-question", "resume-question-saved"} or mode.startswith("checkpoint-question")) and "CONFIRMED_SCOPE_A" not in text:
                        assert any(tool["function"]["name"] == "askUserQuestion" for tool in wire["tools"]), [tool["function"]["name"] for tool in wire["tools"]]
                        call = ("askUserQuestion", {"questions": [
                            {"header": "范围", "question": "处理哪些文件？", "kind": "multiple_choice",
                             "options": [{"label": "目录 A", "description": "当前目录"}, {"label": "目录 B"}]},
                            {"header": "用途", "question": "用于什么？", "kind": "text", "options": []},
                        ]})
                    elif "invocationId" not in text:
                        call = ("spawn_expert", {"expertId": member_executor_id, "task": "Read the exact method and actual evidence file."})
                    elif member_stopping and "interrupted" in text:
                        output = "COORDINATOR_RECORDED_MEMBER_STOP_NOT_WORK_SUCCESS"
                    elif "ACTUAL_SELECTED_WORKSPACE_EVIDENCE" not in text:
                        invocation = re.search(r'\\"invocationId\\"\s*:\s*\\"([^\\"]+)\\"', text)
                        assert invocation is not None, text
                        invocation_ids.append(invocation.group(1))
                        call = ("wait_experts", {"invocationIds": [invocation.group(1)], "timeoutMs": 30000})
                    else:
                        output = "TEAM_VERIFIED_FROM_ACTUAL_READS"
                        if mode == "steer":
                            # Native wait_experts wakes with structured steer
                            # guidance; PI need not manufacture another User.
                            # The original PromptRequest still owns UI origin.
                            assert "NATIVE_CORRECTION_CONFIRMED" in text and "wakeReason" in text
                            output += "_WITH_NATIVE_CORRECTION"
                elif mode == "resume-identical-members":
                    label = "B" if "NATIVE_MEMBER_B" in json.dumps(messages) else "A"
                    answer = next((value for value in ("ALLOW_FOR_A", "DENY_FOR_B") if value in text), None)
                    if answer is not None:
                        output = f"NATIVE_MEMBER_{label}_ANSWER_{answer}"
                        if label == "B":
                            recovered_member_b_answered.set()
                    else:
                        if label == "A" and "Execution checkpointed while waiting for human input:" in text:
                            # Recover B first even though A requested first.
                            # The original durable response must not follow order.
                            assert recovered_member_b_answered.wait(30), "Recovered B did not receive its answer"
                        call = ("askUserQuestion", {"questions": [
                            {"header": "成员确认", "question": "是否继续？", "kind": "text", "options": []},
                        ]})
                elif mode in {"human-member", "member-stop-human", "checkpoint-member", "resume-member"} and "CONFIRMED_SCOPE_A" not in text:
                    assert any(tool["function"]["name"] == "askUserQuestion" for tool in wire["tools"]), [tool["function"]["name"] for tool in wire["tools"]]
                    call = ("askUserQuestion", {"questions": [
                        {"header": "成员核对", "question": "处理哪些文件？", "kind": "multiple_choice",
                         "options": [{"label": "目录 A"}, {"label": "目录 B"}]},
                        {"header": "用途", "question": "用于什么？", "kind": "text", "options": []},
                    ]})
                elif mode == "file-rework-saved-browser" and "TASK_SCOPED_BUSINESS_REFERENCE" not in text:
                    call = ("read_expert_context", {"namespace": "evidence", "id": "document"})
                elif "METHOD_allowed" not in text:
                    member_calls = sum(path.startswith("/member/") for path, _ in wires)
                    call = ("read_skill", {"key": "exact/manual" if member_calls == 1 else "exact/allowed"})
                elif "ACTUAL_SELECTED_WORKSPACE_EVIDENCE" not in text:
                    call = ("read_file", {"path": "evidence.txt"})
                elif mode == "file-rework-saved-browser" and not reworking and "COLLABORATION_PROBE_OK" not in text:
                    # Exercise the policy edited in the real UI through Core's
                    # real delegated Runtime, not a stored-field assertion.
                    assert any(tool["function"]["name"] == "spawn_expert" for tool in wire["tools"])
                    attempted_self = any(
                        tool_call["function"]["name"] == "spawn_expert"
                        and json.loads(tool_call["function"]["arguments"])["expertId"] == member_executor_id
                        for message in messages for tool_call in message.get("tool_calls", [])
                    )
                    if not attempted_self:
                        call = ("spawn_expert", {"expertId": member_executor_id, "task": "DENIED_SELF_PROBE"})
                    elif "invocationId" not in text:
                        assert "may not delegate to" in text, text
                        call = ("spawn_expert", {"expertId": get_agent_by_id("lead")["pragmaResourceId"],
                                                 "task": "NATIVE_COLLABORATION_PROBE: confirm the allowed delegation."})
                    else:
                        invocation = re.search(r'\\"invocationId\\"\s*:\s*\\"([^\\"]+)\\"', text)
                        assert invocation is not None, text
                        call = ("wait_experts", {"invocationIds": [invocation.group(1)], "timeoutMs": 30000})
                elif reworking:
                    if "NATIVE_DELIVERY_FROM_EVIDENCE" not in text:
                        call = ("read_file", {"path": ".clutch/artifacts/report.md"})
                    elif not any(call["function"]["name"] == "apply_patch"
                                 for message in messages for call in message.get("tool_calls", [])):
                        call = ("apply_patch", {"patch": "*** Begin Patch\n*** Update File: .clutch/artifacts/report.md\n@@\n-NATIVE_DELIVERY_FROM_EVIDENCE\n+NATIVE_REWORKED_FROM_EVIDENCE\n*** End Patch"})
                    elif mode == "file-rework-reject-browser":
                        assert "本次操作未获批准，未执行文件修改。" in text, text
                        output = "MEMBER_REWORK_REJECTED"
                    elif "NATIVE_REWORKED_FROM_EVIDENCE" not in text:
                        call = ("read_file", {"path": ".clutch/artifacts/report.md"})
                    else:
                        output = "MEMBER_REWORK_VERIFIED"
                elif file_mode and not patch_resolved:
                    patch = "*** Begin Patch\n*** Add File: report.md\n+NATIVE_DELIVERY_FROM_EVIDENCE\n"
                    if mode == "file-partial":
                        patch += "*** Update File: missing.py\n@@\n-old\n+new\n"
                    call = ("apply_patch", {"patch": patch + "*** End Patch"})
                elif file_mode and not reject_file and not mode.startswith("resume-file-reject") and "NATIVE_DELIVERY_FROM_EVIDENCE" not in text:
                    call = ("read_file", {"path": ".clutch/artifacts/report.md"})
                else:
                    output = "MEMBER_ACTUAL_SELECTED_WORKSPACE_EVIDENCE"
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()

                def frame(delta, finish=None):
                    event = {"id": str(uuid4()), "object": "chat.completion.chunk", "model": wire["model"],
                             "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
                    if mode in {"complete", "observe"} and finish:
                        event["usage"] = {"prompt_tokens": 11, "completion_tokens": 7, "total_tokens": 18}
                    self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())

                frame({"role": "assistant"})
                if expected_output is not None:
                    frame({"reasoning_content": "Verified tool selection."})
                if member_stopping and self.path.startswith("/lead/") and not call:
                    self.wfile.flush()
                    lead_after_member_stop.set()
                    assert release_lead_response.wait(30), "Test did not release remaining coordinator work"
                if mode in {"continuation-observe", "continuation-interrupt", "continuation-eof"} and self.path.startswith("/lead/") and "NATIVE_REWORK_REQUEST" in json.dumps(wire["messages"]):
                    frame({"content": "NATIVE_REWORK_PREFIX_"})
                    self.wfile.flush()
                    member_waiting.set()
                    assert release_lead_response.wait(30), "Test did not release continuation response"
                    if mode in {"continuation-interrupt", "continuation-eof"}:
                        return
                if self.path.startswith("/member/") and mode in {"interrupt", "eof", "observe", "observe-reentry", "observe-interrupt", "observe-eof", "observe-large-output", "steer", "continuation-after-stop", "member-stop"}:
                    self.wfile.flush()
                    member_waiting.set()
                    assert release_response.wait(30), "Test did not release provider response"
                    if mode in {"interrupt", "eof", "observe-interrupt", "observe-eof", "continuation-after-stop", "member-stop"}:
                        return
                    frame({"reasoning_content": "MEMBER_LIVE_PRIVATE_THOUGHT"})
                if mode == "observe-large-output" and self.path.startswith("/lead/") and not call and not is_summary:
                    # One oversized native delta must close only its observer,
                    # not the shared tool/model RPC transport or original task.
                    frame({"reasoning_content": "large observation line\n" * 200000})
                if call:
                    frame({"tool_calls": [{"index": 0, "id": str(uuid4()), "type": "function",
                           "function": {"name": call[0], "arguments": json.dumps(call[1])}}]})
                    frame({}, "tool_calls")
                else:
                    if mode == "observe-reentry" and self.path.startswith("/lead/"):
                        for number in range(600):
                            frame({"reasoning_content": f"LATE_REPLAY_{number} "})
                        frame({"content": "TEAM_VERIFIED_"})
                        self.wfile.flush()
                        assert release_lead_response.wait(30), "Test did not release unfinished coordinator output"
                        frame({"content": "FROM_ACTUAL_READS"})
                    else:
                        frame({"content": output})
                    frame({}, "stop")
                self.wfile.write(b"data: [DONE]\n\n")
            except (BrokenPipeError, ConnectionResetError):
                # Expected only when the original SDK aborts a held response.
                if mode not in {"interrupt", "eof", "observe-interrupt", "observe-eof", "continuation-interrupt", "continuation-eof", "continuation-after-stop", "member-stop"}:
                    raise
            except (AssertionError, KeyError, ValueError) as error:
                errors.append(error)
                self.send_response(500)
                self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    models.register_model(replace(models._models["connection-a"],
        base_url=f"http://127.0.0.1:{server.server_port}/lead/v1"))
    models.register_model(replace(models._models["connection-b"],
        base_url=f"http://127.0.0.1:{server.server_port}/member/v1", reasoning_effort="low"))
    monkeypatch.setattr("src.models_config.get_router", lambda: models)
    app = FastAPI()
    app.include_router(team_router)
    app.include_router(source_router)
    from src.routes.task_notes import router as notes_router
    app.include_router(notes_router)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://isolated-test")
    http_server = None
    http_serving = None
    http_listener = None
    task = None
    watches = []
    streams = []

    async def close_at_human_checkpoint(pending_source):
        before = len(wires)
        interaction = pending_source["pendingInteraction"]
        assert interaction and pending_source["execution"]["status"] == "running"
        explicit_stop = mode.endswith("-stop")
        if explicit_stop:
            stopped = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                "request_id": str(uuid4()), "kind": "interrupt", "execution_id": interaction["executionId"]})
            assert stopped.status_code == 200, stopped.text
            await asyncio.wait_for(asyncio.shield(task.reader), 20)
        elif mode.endswith("-eof"):
            task.process.stdin.close()
            await asyncio.wait_for(asyncio.shield(task.reader), 20)
        else:
            await asyncio.wait_for(task.close(), 20)
        assert task.process.returncode == 0 and task.failure is None
        assert run_id not in active_hosts
        reopened = await client.get(f"/api/runs/{run_id}/runtime/source")
        assert reopened.status_code == 200, reopened.text
        source = reopened.json()
        assert source["missionId"] == pending_source["missionId"]
        assert source["execution"]["executionId"] == pending_source["execution"]["executionId"]
        assert source["execution"]["status"] == ("cancelled" if explicit_stop else "waiting"), source["execution"]
        assert source["pendingInteraction"] == (None if explicit_stop else interaction)
        assert source["interactionReceipts"] == []
        assert get_run_record(run_id)["status"] == ("interrupted" if explicit_stop else "awaiting_human")
        assert not workspace.joinpath(".clutch/artifacts/report.md").exists()
        assert len(wires) == before, "Shutdown/read invoked a new model request"
        assert run_id not in active_hosts, "Cold reading recreated a task Host"
        if upgrading:
            monkeypatch.setenv("YUNBAO_PRAGMA_BUNDLE", selected_bundle)
            upgraded = await client.get(f"/api/runs/{run_id}/runtime/source")
            assert upgraded.status_code == 200, upgraded.text
            assert upgraded.json()["missionId"] == source["missionId"]
            assert upgraded.json()["execution"]["executionId"] == source["execution"]["executionId"]
            assert upgraded.json()["pendingInteraction"] == source["pendingInteraction"]
            assert len(wires) == before and run_id not in active_hosts

    async def respond_after_checkpoint(pending_source):
        interaction = pending_source["pendingInteraction"]
        before = len(wires)
        command_id = str(uuid4())
        response = {"approved": mode != "resume-file-reject"} if file_mode else {
            "answers": {"处理哪些文件？": "CONFIRMED_SCOPE_A", "用于什么？": "核查"}}
        command = {"request_id": command_id, "kind": "respond", "execution_id": interaction["executionId"],
                   "interaction_id": interaction["interactionId"], "response": response}
        for changed in ({"execution_id": str(uuid4())}, {"interaction_id": "foreign-question"}):
            wrong = await client.post(f"/api/runs/{run_id}/runtime/commands", json={**command, **changed})
            assert wrong.status_code == 409, wrong.text
            assert run_id not in active_hosts and len(wires) == before
        answered = await client.post(f"/api/runs/{run_id}/runtime/commands", json=command)
        assert answered.status_code == 200, answered.text
        resumed = active_hosts[run_id]
        assert resumed is not task and resumed.process.pid != task.process.pid
        receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{command_id}?wait=true")
        assert receipt.status_code == 200 and receipt.json()["state"] == "applied", receipt.text
        await asyncio.wait_for(asyncio.shield(resumed.reader), 30)
        assert resumed.process.returncode == 0 and resumed.failure is None, str(resumed.failure)
        final = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
        assert final["missionId"] == pending_source["missionId"]
        assert final["execution"]["executionId"] == interaction["executionId"]
        assert final["execution"]["status"] == "succeeded", final
        assert final["pendingInteraction"] is None
        assert len(final["interactionReceipts"]) == 1
        assert final["interactionReceipts"][0]["request"]["interactionId"] == interaction["interactionId"]
        assert final["acceptedUser"]["messageId"] == str(request.request_id)
        assert [turn["execution"]["executionId"] for turn in final["historyPage"]["turns"]] == [interaction["executionId"]]
        assert get_run_record(run_id)["status"] == "completed"
        artifact = workspace / ".clutch/artifacts/report.md"
        if mode in {"resume-file-approve", "resume-file-native-approve"}:
            assert artifact.read_text() == "NATIVE_DELIVERY_FROM_EVIDENCE\n"
        else:
            assert not artifact.exists()
        after = len(wires)
        retried = await client.post(f"/api/runs/{run_id}/runtime/commands", json=command)
        assert retried.status_code == 200 and retried.json()["operation"]["state"] == "applied", retried.text
        conflict = await client.post(f"/api/runs/{run_id}/runtime/commands", json={**command, "interaction_id": "changed"})
        assert conflict.status_code == 409, conflict.text
        assert run_id not in active_hosts and len(wires) == after, "Receipt retry invoked models or repeated work"
        assert sum(name == "apply_patch" for name, _ in executed_tools) == (1 if mode in {"resume-file-approve", "resume-file-native-approve"} else 0)
        assert sum(name == "read_file" and args["path"] == "evidence.txt" for name, args in executed_tools) == 1

    try:
        if mode.startswith("observe"):
            # Match the desktop reader: real HTTP, full application middleware,
            # bearer auth and incremental NDJSON, not ASGITransport buffering.
            import socket
            import uvicorn
            from src.main import app as product_app

            monkeypatch.delenv("CLUTCH_E2E_SANDBOX", raising=False)
            monkeypatch.setenv("YUNBAO_SIDECAR_TOKEN", "observation-test-token")
            http_listener = socket.socket()
            http_listener.bind(("127.0.0.1", 0))
            http_server = uvicorn.Server(uvicorn.Config(product_app, lifespan="off", log_level="critical", ws="none"))
            http_serving = asyncio.create_task(http_server.serve(sockets=[http_listener]))
            async with asyncio.timeout(5):
                while not http_server.started:
                    await asyncio.sleep(.01)
            await client.aclose()
            client = httpx.AsyncClient(base_url=f"http://127.0.0.1:{http_listener.getsockname()[1]}",
                headers={"Authorization": "Bearer observation-test-token"}, trust_env=False, timeout=30)
        if native_mode:
            from src.agent_storage import list_agents

            if mode == "file-native-mixed":
                from src.agent_storage import bind_pragma_resource_id
                bind_pragma_resource_id("lead", "6" * 16)
            previous_agents = list_agents()
            fixture = Path(__file__).resolve().parents[3] / "scripts/tests/fixtures/pragma/native-expert-project.mjs"
            creator = await asyncio.create_subprocess_exec(str(Path(selected_bundle, "bin/node")), str(fixture),
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                env={key: value for key, value in os.environ.items() if key != "NODE_OPTIONS"})
            stdout, stderr = await creator.communicate(json.dumps({"bundle": selected_bundle,
                "pragmaHome": str(tmp_path / "native-home"), "workspace": str(workspace),
                **({"externalCoordinator": "expert:" + "6" * 16} if mode == "file-native-mixed" else {}),
                "models": [{"providerId": "connection-a", "model": "kimi-k3"},
                           {"providerId": "connection-b", "model": "kimi-k3", "thinkingLevel": "low"}]}).encode())
            assert creator.returncode == 0, stderr.decode()
            native_team = json.loads(stdout)
            assert native_team["receipt"]["projectRevision"] == 1
            assert list_agents() == previous_agents, "Native authoring copied new members into legacy Agents"
            # Use the public projection consumed by the UI, never guessed native IDs.
            catalog_response = await client.get("/api/expert-teams/library?revision=1")
            assert catalog_response.status_code == 200, catalog_response.text
            catalog = catalog_response.json()
            definition = catalog["teams"][0]
            assert definition["missingRefs"] == []
            profiles = {item["id"]: item for item in catalog["experts"]}

            def selected_role(expert_id):
                return {"expert_id": expert_id, "model_id": profiles[expert_id]["runtime"]["providerId"]
                        if expert_id in profiles else "connection-a"}

            request = type(request).model_validate({**request.model_dump(),
                "coordinator": selected_role(definition["coordinatorId"]),
                "members": [selected_role(expert_id) for expert_id in definition["memberIds"]],
                "instructions": definition["instructions"], "source": definition["source"]})
        if browser_mode:
            import socket
            import uvicorn
            from src.main import app as product_app
            from src.preferences_storage import save_language, save_onboarding_completed

            save_language("zh")
            save_onboarding_completed()
            browser_roles = bindings[4]
            for role, (name, description, avatar, tags) in zip(browser_roles, (
                ("云宝研发专家", "拆分核查事项、协调复核并汇总交付结论。", "yunbao-form:f_00", ["工程研发", "问题排查"]),
                ("云宝全栈交付专家", "核对原始材料，记录差异与证据，形成报告。", "yunbao-form:f_05", ["材料核查", "报告交付"]),
            )):
                role.update(name=name, description=description, avatar=avatar, tags=tags, deliverables=[])
            save_agents(browser_roles)
            # Existing product endpoints on an ephemeral isolated listener.
            # Lifespan background services are unrelated to this user path.
            sock = socket.socket()
            sock.bind(("127.0.0.1", 0))
            backend = uvicorn.Server(uvicorn.Config(product_app, lifespan="off", log_level="warning"))
            serving = asyncio.create_task(backend.serve(sockets=[sock]))
            async with asyncio.timeout(15):
                while not backend.started:
                    if serving.done():
                        await serving
                    await asyncio.sleep(0.01)
            repo = Path(__file__).resolve().parents[3]
            evidence = Path(os.environ.get("YUNBAO_TEST_UI_EVIDENCE", str(tmp_path / "browser-evidence"))) / mode
            evidence.mkdir(parents=True, exist_ok=True)
            browser = None
            try:
                with evidence.joinpath("browser.log").open("w") as browser_log:
                    browser = await asyncio.create_subprocess_exec("node", str(repo / "e2e/helpers/team-delivery-browser.mjs"),
                        f"http://127.0.0.1:{sock.getsockname()[1]}", str(workspace), str(evidence), mode, cwd=repo,
                        env={key: value for key, value in os.environ.items() if key not in {"NODE_OPTIONS", "NODE_PATH"}},
                        stdout=browser_log, stderr=asyncio.subprocess.STDOUT)
                    if mode.startswith("resume-"):
                        # Test orchestration only: retire the actual Host at
                        # the exact browser question, then let the unmodified
                        # product API handle the user's cold response.
                        marker = evidence / "checkpoint-request.json"
                        async with asyncio.timeout(60):
                            while not marker.exists():
                                assert browser.returncode is None, "Browser exited before reaching its checkpoint"
                                await asyncio.sleep(0.025)
                        checkpoint = json.loads(marker.read_text())
                        run_id = checkpoint["runId"]
                        task = active_hosts[run_id]
                        pending = await read_current_source(run_id)
                        assert pending["pendingInteraction"]["interactionId"] == checkpoint["interactionId"]
                        await close_at_human_checkpoint(pending)
                        ready = evidence / "checkpoint-ready.tmp"
                        ready.write_text(json.dumps({"runId": run_id}))
                        ready.replace(evidence / "checkpoint-ready.json")
                    await asyncio.wait_for(browser.wait(), 180)
                assert browser.returncode == 0, evidence.joinpath("browser.log").read_text()
                result = json.loads(evidence.joinpath("result.json").read_text())
                source = await read_current_source(result["accepted"]["run_id"])
                assert source["permissionMode"] == "auto_edit"
                assert source["execution"]["status"] == "succeeded"
                rejected = mode in {"file-rework-reject-browser", "resume-file-reject-browser"}
                assert [change["paths"] for change in source["fileChanges"]] == ([] if rejected else [[".clutch/artifacts/report.md"]])
                assert source["interactionReceipts"][0]["response"]["approved"] is not rejected
                expected_text = "NATIVE_REWORKED_FROM_EVIDENCE\n" if rework_browser and not rejected else "NATIVE_DELIVERY_FROM_EVIDENCE\n"
                artifact = workspace / ".clutch/artifacts/report.md"
                if mode == "resume-file-reject-browser":
                    assert not artifact.exists()
                else:
                    assert artifact.read_text() == expected_text
                if mode.startswith("resume-"):
                    assert sum(name == "apply_patch" for name, _ in executed_tools) == (0 if rejected else 1)
                    assert sum(name == "read_file" and args["path"] == "evidence.txt" for name, args in executed_tools) == 1
                if rework_browser:
                    assert source["execution"]["executionId"] != result["source"]["execution"]["executionId"]
                    assert source["invocations"][0]["contextId"] == result["source"]["invocations"][0]["contextId"]
                    assert len(source["historyPage"]["turns"]) == 2
                    assert source["missionId"] == result["source"]["missionId"]
                    journal = tmp_path / "native-home/data/missions" / source["missionId"] / "local-host"
                    events = [json.loads(line) for line in journal.joinpath("events.jsonl").read_text().splitlines()]
                    aggregate = json.loads(journal.joinpath("aggregate.json").read_text())
                    # This short task is below retention limits. Replaying a
                    # Core event must not consume an unrecorded Mission slot.
                    assert [event["sequence"] for event in events] == list(range(1, aggregate["eventSequence"] + 1))
                assert any(path.startswith("/member/") for path, _ in wires), "Browser bypassed the native member Runtime"
                if mode == "file-rework-saved-browser":
                    context_reads = {}
                    for path, wire in wires:
                        messages = wire["messages"]
                        starts = [index for index, message in enumerate(messages)
                                  if message["role"] == "user" and "NATIVE_REWORK_REQUEST" in json.dumps(message)]
                        phase = "continued" if starts else "initial"
                        messages = messages[starts[-1]:] if starts else messages
                        calls = {call["id"]: call["function"]["arguments"] for message in messages
                                 for call in message.get("tool_calls", [])
                                 if call["function"]["name"] == "read_expert_context"}
                        for message in messages:
                            call_id = message.get("tool_call_id")
                            if message["role"] == "tool" and call_id in calls:
                                context_reads[(path, call_id)] = {"role": path.split("/")[1], "phase": phase,
                                    "callId": call_id, "arguments": calls[call_id], "result": message["content"]}
                    assert {item["phase"] for item in context_reads.values() if item["role"] == "member"
                            and "TASK_SCOPED_BUSINESS_REFERENCE" in json.dumps(item["result"])} == {"initial", "continued"}
                    # Current Pragma reports an unmounted Context with a structured
                    # namespace error, not the old storage-failure wording.
                    assert any(item["role"] == "lead"
                               and json.loads(item["arguments"])["namespace"] == "evidence"
                               and "invalid_namespace" in json.dumps(item["result"])
                               and "namespace_not_registered" in json.dumps(item["result"])
                               for item in context_reads.values()), "Coordinator Context read was not rejected by native visibility"
                    assert any(path.startswith("/member/") and "TASK_SCOPED_BUSINESS_REFERENCE" in json.dumps(wire["messages"])
                               for path, wire in wires), "Member did not read the selected Context via native tools"
                    assert all("LATER_FILE_MUST_NOT_REPLACE_ACCEPTED_CONTEXT" not in json.dumps(wire)
                               for _, wire in wires), "Continuation read later file content instead of the accepted material"
                    for path, wire in wires:
                        if path.startswith("/lead/"):
                            assert "TASK_SCOPED_BUSINESS_REFERENCE" not in json.dumps(wire), "Private Context leaked into coordinator"
                    assert any(path.startswith("/lead/") and any(
                        message["role"] == "user" and "NATIVE_COLLABORATION_PROBE" in json.dumps(message)
                        for message in wire["messages"]
                    ) for path, wire in wires), "Saved collaboration did not reach the delegated Runtime"
                    assert any(path.startswith("/member/") and "may not delegate to" in json.dumps(wire["messages"])
                               and "COLLABORATION_PROBE_OK" in json.dumps(wire["messages"])
                               for path, wire in wires), "Core did not enforce denied and allowed delegation"
                    evidence.joinpath("context-tool-receipts.json").write_text(json.dumps({
                        "provider": "scripted-local-http", "missionId": source["missionId"],
                        "initialExecutionId": result["source"]["execution"]["executionId"],
                        "continuedExecutionId": source["execution"]["executionId"],
                        "reads": list(context_reads.values()), "artifact": str(artifact), "artifactText": artifact.read_text(),
                    }, ensure_ascii=False, indent=2), encoding="utf-8")
                assert not errors
            finally:
                if browser and browser.returncode is None:
                    browser.terminate()
                    await browser.wait()
                backend.should_exit = True
                await serving
                sock.close()
            return
        if mode == "resume-question-saved":
            from src.pragma_projects import SaveExpertTeam, SavedTeamTarget, save_expert_team

            saved_definition = SaveExpertTeam(publication_id=uuid4(), base_revision=0, name="Saved checkpoint team",
                description="Read and verify", coordinator_id="lead", member_ids=["member"], instructions="Keep original instructions through recovery.")
            library = await save_expert_team(saved_definition)
            target = library["teams"][0]["source"]
            request = request.model_copy(update={"instructions": saved_definition.instructions,
                                                 "source": SavedTeamTarget(**target)})
        response = await asyncio.wait_for(client.post("/api/expert-teams/tasks", json=request.model_dump(mode="json")), 15)
        assert response.status_code == 200, response.text
        accepted = response.json()
        run_id = accepted["run_id"]
        task = active_hosts[run_id]
        assert accepted["receipt"]["missionId"] == get_run_record(run_id)["runtime_ref"]["missionId"]
        assert task.process is not None
        command = str(uuid4())
        if mode == "resume-identical-members":
            handle = await task.open_observation()
            stream = task.iter_observation(handle)
            streams.append(stream)
            async with asyncio.timeout(15):
                async for event in stream:
                    if event["kind"] == "source" and event["value"].get("pendingInteraction") and sum(
                        item.get("parentInvocationId") is not None and item["status"] == "waiting"
                        for item in event["value"]["invocations"]
                    ) == 2:
                        pending_source = event["value"]
                        break
            await stream.aclose()
            await close_at_human_checkpoint(pending_source)
            execution_id = pending_source["execution"]["executionId"]
            # Use the native store after checkpoint release; its persisted
            # format is owned by the SDK (JSONL or SQLite), not this consumer.
            sdk_loader = Path(__file__).resolve().parents[3] / "vendor/pragma/host/sdk.mjs"
            reader_script = tmp_path / "read-native-events.mjs"
            reader_script.write_text(
                f"import {{ loadPragmaSdk }} from {json.dumps(sdk_loader.as_uri())};\n"
                "const [bundle, pragmaHome, id] = process.argv.slice(2);\n"
                "const sdk = await loadPragmaSdk({bundle});\n"
                "const {executions} = sdk.host.createLocalHostCoreStores({pragmaHome});\n"
                "console.log(JSON.stringify(await executions.readEvents(id)));",
                encoding="utf-8",
            )
            async def read_native_events():
                reader = await asyncio.create_subprocess_exec(
                    str(Path(selected_bundle, "bin/node")), str(reader_script),
                    selected_bundle, str(tmp_path / "native-home"), execution_id,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                    env={key: value for key, value in os.environ.items() if key != "NODE_OPTIONS"},
                )
                stdout, stderr = await reader.communicate()
                assert reader.returncode == 0, stderr.decode()
                return json.loads(stdout)

            events = await read_native_events()
            pending_events = [event for event in events if event["type"] == "human.requested"]
            assert len(pending_events) == 2
            members = {item["invocationId"]: item for item in pending_source["invocations"] if item.get("parentInvocationId")}
            answers = {event["data"]["interactionId"]: (
                "ALLOW_FOR_A" if "NATIVE_MEMBER_A" in members[event["invocationId"]]["prompt"] else "DENY_FOR_B"
            ) for event in pending_events}
            before = len(wires)
            original = pending_source["pendingInteraction"]
            commands = []
            for index in range(2):
                source = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
                interaction = source["pendingInteraction"]
                assert interaction["interactionId"] in answers
                assert interaction["executionId"] == execution_id
                caller_id = next(event["invocationId"] for event in pending_events
                                 if event["data"]["interactionId"] == interaction["interactionId"])
                assert interaction["origin"]["invocationId"] == caller_id
                assert interaction["origin"]["task"] == members[caller_id]["prompt"]
                respond = {"request_id": str(uuid4()), "kind": "respond", "execution_id": execution_id,
                           "interaction_id": interaction["interactionId"],
                           "response": {"answers": {"是否继续？": answers[interaction["interactionId"]]}}}
                commands.append(respond)
                reply = await client.post(f"/api/runs/{run_id}/runtime/commands", json=respond)
                assert reply.status_code == 200, reply.text
                receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{respond['request_id']}?wait=true")
                assert receipt.status_code == 200 and receipt.json()["state"] == "applied", receipt.text
                if index == 0:
                    assert interaction == original
                    assert len(wires) == before, "Runtime resumed before both pending answers were recorded"
                    # Native settlement releases the partially answered owner.
                    # The next response must recover the same saved answers.
                    async with asyncio.timeout(10):
                        while run_id in active_hosts:
                            await asyncio.sleep(0.025)
                else:
                    resumed = active_hosts[run_id]
                    assert resumed.process.pid != task.process.pid
            await asyncio.wait_for(asyncio.shield(resumed.reader), 30)
            assert resumed.failure is None and resumed.process.returncode == 0, str(resumed.failure)
            final = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
            assert final["missionId"] == pending_source["missionId"]
            assert final["execution"]["executionId"] == execution_id and final["execution"]["status"] == "succeeded", final
            assert final["pendingInteraction"] is None and len(final["interactionReceipts"]) == 2
            assert {item["request"]["interactionId"]: item["response"]["answers"]["是否继续？"]
                    for item in final["interactionReceipts"]} == answers
            for invocation_id, member in members.items():
                label = "A" if "NATIVE_MEMBER_A" in member["prompt"] else "B"
                answer = "ALLOW_FOR_A" if label == "A" else "DENY_FOR_B"
                member_source = await client.get(f"/api/runs/{run_id}/runtime/source", params={
                    "execution_id": execution_id, "invocation_id": invocation_id})
                assert member_source.status_code == 200, member_source.text
                scoped = member_source.json()
                assert len(scoped["invocations"]) == 1
                assert scoped["invocations"][0]["invocationId"] == invocation_id
                assert scoped["invocations"][0]["status"] == "succeeded"
                assert scoped["invocations"][0]["terminalText"] == f"NATIVE_MEMBER_{label}_ANSWER_{answer}"
                assert f"NATIVE_MEMBER_{label}_ANSWER_{answer}" in json.dumps(scoped["histories"])
            events = await read_native_events()
            assert len([event for event in events if event["type"] == "human.requested"]) == 2
            recovered = {event["data"]["interactionId"]: event["invocationId"] for event in events if event["type"] == "human.resumed"}
            assert recovered == {event["data"]["interactionId"]: event["invocationId"] for event in pending_events}
            outputs = {event["invocationId"]: event["data"]["output"]
                       for event in events if event["type"] == "invocation.succeeded"}
            for invocation_id, member in members.items():
                label = "A" if "NATIVE_MEMBER_A" in member["prompt"] else "B"
                answer = "ALLOW_FOR_A" if label == "A" else "DENY_FOR_B"
                assert outputs[invocation_id] == {"type": "inline", "value": f"NATIVE_MEMBER_{label}_ANSWER_{answer}"}
            after = len(wires)
            for respond in commands:
                retry = await client.post(f"/api/runs/{run_id}/runtime/commands", json=respond)
                assert retry.status_code == 200 and retry.json()["operation"]["state"] == "applied", retry.text
            assert len(wires) == after and run_id not in active_hosts
            assert not errors
            return
        if mode.startswith(("checkpoint-", "resume-")):
            handle = await task.open_observation()
            stream = task.iter_observation(handle)
            streams.append(stream)
            async with asyncio.timeout(15):
                async for event in stream:
                    if event["kind"] == "source" and event["value"].get("pendingInteraction"):
                        pending_source = event["value"]
                        break
            await stream.aclose()
            await close_at_human_checkpoint(pending_source)
            if native_mode:
                reviser = await asyncio.create_subprocess_exec(str(Path(selected_bundle, "bin/node")), str(fixture),
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                    env={key: value for key, value in os.environ.items() if key != "NODE_OPTIONS"})
                stdout, stderr = await reviser.communicate(json.dumps({"bundle": selected_bundle,
                    "pragmaHome": str(tmp_path / "native-home"), "revise": True, "models": []}).encode())
                assert reviser.returncode == 0, stderr.decode()
                assert json.loads(stdout)["revision"] == 2
            if mode == "resume-question-saved":
                await save_expert_team(saved_definition.model_copy(update={"publication_id": uuid4(),
                    "ref": target["ref"], "base_revision": target["revision"],
                    "instructions": "NEW_TEAM_RULE_MUST_NOT_REPLACE_ACCEPTED_TASK"}))
            if mode.startswith("resume-"):
                await respond_after_checkpoint(pending_source)
            assert not errors
            return
        if mode.startswith("file-"):
            handle = await task.open_observation()
            stream = task.iter_observation(handle)
            streams.append(stream)
            async with asyncio.timeout(10):
                async for event in stream:
                    if event["kind"] == "source" and event["value"].get("pendingInteraction"):
                        approval = event["value"]["pendingInteraction"]
                        break
            await stream.aclose()  # Closing observation does not answer/stop the request.
            assert not workspace.joinpath(".clutch/artifacts/report.md").exists()
            assert approval["interaction"]["kind"] == "approval"
            payload = approval["interaction"]["data"]
            assert payload["toolName"] == "apply_patch" and payload["toolCallId"]
            assert "*** Add File: .clutch/artifacts/report.md" in payload["input"]["patch"]
            assert (await read_current_source(run_id))["pendingInteraction"] == approval
            respond = {"request_id": command, "kind": "respond", "execution_id": approval["executionId"],
                       "interaction_id": approval["interactionId"], "response": {"approved": not reject_file}}
            wrong_id = str(uuid4())
            wrong = await client.post(f"/api/runs/{run_id}/runtime/commands", json={**respond,
                "request_id": wrong_id, "execution_id": str(uuid4())})
            assert wrong.status_code == 200, wrong.text
            wrong_receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{wrong_id}?wait=true")
            assert wrong_receipt.json()["state"] == "rejected", wrong_receipt.text
            assert not workspace.joinpath(".clutch/artifacts/report.md").exists()
            reply = await client.post(f"/api/runs/{run_id}/runtime/commands", json=respond)
            assert reply.status_code == 200, reply.text
            receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{command}?wait=true")
            assert receipt.json()["state"] == "applied", receipt.text
            if mode == "file-native-approve":
                # Hold only the HTTP lookup result across the actual clean
                # process exit. The replay still reads the real SDK receipt.
                await asyncio.wait_for(asyncio.shield(task.reader), 15)
                assert task.process.returncode == 0 and run_id not in active_hosts
                calls_before_replay = len(wires)

                async def stale_lookup(*_args, **_kwargs):
                    return task

                with monkeypatch.context() as race:
                    race.setattr("src.routes.expert_teams._task_host", stale_lookup)
                    replay = await client.post(f"/api/runs/{run_id}/runtime/commands", json=respond)
                assert len(wires) == calls_before_replay and run_id not in active_hosts
            else:
                replay = await client.post(f"/api/runs/{run_id}/runtime/commands", json=respond)
            assert replay.status_code == 200 and replay.json()["operation"]["state"] == "applied", replay.text
        if member_stopping:
            handle = await task.open_observation()
            stream = task.iter_observation(handle)
            streams.append(stream)
            local_events = []
            async def collect_local():
                async for event in stream:
                    local_events.append(event)
            watches.append(asyncio.create_task(collect_local()))
            if mode in {"member-stop", "member-stop-tool", "member-stop-tool-late"}:
                assert await asyncio.to_thread(member_waiting.wait, 10), errors
            else:
                async with asyncio.timeout(10):
                    while not any(event["kind"] == "source" and event["value"].get("pendingInteraction") for event in local_events):
                        await asyncio.sleep(0.025)
            original = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
            member = next(item for item in original["invocations"] if item.get("parentInvocationId"))
            assert member["agentId"] and member["name"] == "同名专家"
            assert member["model"] == "kimi-k3" and member["prompt"]
            assert member["createdAt"] and member["updatedAt"]
            async with asyncio.timeout(10):
                while not any(event["kind"] == "source" and any(
                    item["invocationId"] == member["invocationId"] and item["status"] in {"running", "waiting"}
                    for item in event["value"]["invocations"]) for event in local_events):
                    await asyncio.sleep(0.025)
            execution = original["execution"]["executionId"]
            stop = {"request_id": command, "kind": "interrupt", "execution_id": execution,
                    "invocation_id": member["invocationId"]}
            for wrong in (original["execution"]["rootInvocationId"], str(uuid4())):
                invalid_id = str(uuid4())
                reply = await client.post(f"/api/runs/{run_id}/runtime/commands", json={**stop, "request_id": invalid_id, "invocation_id": wrong})
                assert reply.status_code == 200, reply.text
                invalid = await client.get(f"/api/runs/{run_id}/runtime/commands/{invalid_id}?wait=true")
                assert invalid.json()["state"] in {"failed", "rejected"}, invalid.text
                assert task.process.returncode is None and active_hosts[run_id] is task
            reply = await client.post(f"/api/runs/{run_id}/runtime/commands", json=stop)
            assert reply.status_code == 200, reply.text
            receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{command}?wait=true")
            assert receipt.json()["state"] == "applied", receipt.text
            assert receipt.json()["result"]["invocationId"] == member["invocationId"]
            assert receipt.json()["result"]["executionId"] == execution
            assert receipt.json()["result"]["outcome"] == "interrupted"
            if mode == "member-stop-tool":
                # Stop the actual member while the original Python Hook is
                # pending. Releasing it must not launch the accepted tool.
                assert not tool_finished.is_set(), "Hook stopped waiting before the cancellation check"
                release_response.set()
                assert await asyncio.to_thread(tool_finished.wait, 10), errors
                assert tool_reads == [], "Stopped member still executed its queued tool"
            assert await asyncio.to_thread(lead_after_member_stop.wait, 10), errors
            kept = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
            assert kept["execution"]["status"] == "running", kept
            assert kept["pendingInteraction"] is None, "Stopped member left an unanswerable question on the task"
            assert task.process.returncode is None and active_hosts[run_id] is task
            stopped_member_watch = await asyncio.wait_for(client.get(
                f"/api/runs/{run_id}/runtime/watch", params={
                    "invocation_id": member["invocationId"], "execution_id": execution,
                },
            ), 5)
            assert stopped_member_watch.status_code == 200, stopped_member_watch.text
            stopped_member_events = [json.loads(line) for line in stopped_member_watch.text.splitlines()]
            assert stopped_member_events[-1]["kind"] == "done"
            assert stopped_member_events[-1]["value"]["observedStatus"] == "interrupted"
            assert not any(event["kind"] == "mission" for event in stopped_member_events)
            assert not release_lead_response.is_set(), "Member observation waited for the coordinator"
            repeated = await client.post(f"/api/runs/{run_id}/runtime/commands", json=stop)
            assert repeated.status_code == 200 and repeated.json()["operation"]["state"] == "applied", repeated.text
            conflict = await client.post(f"/api/runs/{run_id}/runtime/commands", json={**stop, "invocation_id": str(uuid4())})
            assert conflict.status_code != 200, conflict.text
            if mode == "member-stop-human":
                async with asyncio.timeout(10):
                    while not any(event["kind"] == "source" and not event["value"].get("pendingInteraction")
                                  and any(item["invocationId"] == member["invocationId"] and item["status"] == "interrupted"
                                          for item in event["value"]["invocations"]) for event in local_events):
                        await asyncio.sleep(0.025)
            if mode != "member-stop-tool-late":
                release_response.set()
            release_lead_response.set()
        if mode == "steer":
            assert await asyncio.to_thread(member_waiting.wait, 10), errors
            original = await client.get(f"/api/runs/{run_id}/runtime/source")
            assert original.status_code == 200, original.text
            original = original.json()
            target = original["steerTarget"]
            assert target["executionId"] == accepted["receipt"]["executionId"]
            steer = {"request_id": command, "kind": "steer", "execution_id": target["executionId"],
                     "turn_id": target["turnId"], "prompt": "NATIVE_CORRECTION_CONFIRMED"}
            for changed in ({"execution_id": str(uuid4())}, {"turn_id": str(uuid4())}):
                wrong = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                    **steer, "request_id": str(uuid4()), **changed})
                assert wrong.status_code == 409 and wrong.json()["detail"]["code"] == "STEER_TARGET_CHANGED", wrong.text
            applied = await client.post(f"/api/runs/{run_id}/runtime/commands", json=steer)
            assert applied.status_code == 200, applied.text
            receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{command}?wait=true")
            assert receipt.status_code == 200 and receipt.json()["state"] == "applied", receipt.text
            result = receipt.json()["result"]
            assert {key: result[key] for key in ("missionId", "executionId", "turnId", "mode")} == {
                "missionId": task.mission_id, "executionId": target["executionId"], "turnId": command, "mode": "steer"}
            if "sessionId" in result:
                assert result["sessionId"] and result["queueState"] == "running"
            delivered = await client.get(f"/api/runs/{run_id}/runtime/source")
            assert delivered.status_code == 200, delivered.text
            assert delivered.json()["execution"]["executionId"] == target["executionId"]
            confirmed = [user for user in delivered.json()["acceptedUsers"] if user["messageId"] == command]
            assert len(confirmed) == 1
            assert confirmed[0]["steerTurnId"] == target["executionId"]
            assert confirmed[0]["steerExecutionNumber"] == 1
            assert task.process.returncode is None and active_hosts[run_id] is task
            release_response.set()
        if mode.startswith("human-"):
            # One original watch stays alive while the same Execution awaits
            # and resumes. No frontend poll, model resubmit or second Host.
            handle = await task.open_observation()
            stream = task.iter_observation(handle)
            streams.append(stream)
            human_events = []
            async def collect_human():
                async for event in stream:
                    human_events.append(event)
            watches.append(asyncio.create_task(collect_human()))
            try:
                async with asyncio.timeout(10):
                    while not any(event["kind"] == "source" and event["value"].get("pendingInteraction") for event in human_events):
                        await asyncio.sleep(0.02)
            except TimeoutError as error:
                raise AssertionError({"provider_errors": errors, "events": [(event["kind"],
                    event.get("value", {}).get("type"), event.get("value", {}).get("execution"),
                    event.get("value", {}).get("pendingInteraction")) for event in human_events]}) from error
            pending_source = next(event["value"] for event in human_events if event["kind"] == "source" and event["value"].get("pendingInteraction"))
            interaction = pending_source["pendingInteraction"]
            assert pending_source["execution"]["status"] == "running", "External human waiting preserves Core's aggregate status"
            assert interaction["executionId"] == accepted["receipt"]["executionId"]
            assert interaction["origin"]["name"] == "同名专家"
            caller = next(item for item in pending_source["invocations"]
                          if item["invocationId"] == interaction["origin"]["invocationId"])
            assert caller["executorId"] == ("lead" if mode == "human-question" else "member")
            assert task.process.returncode is None and active_hosts[run_id] is task
            assert not watches[0].done(), "Waiting for a human ended the original observer"
            respond = {"request_id": command, "kind": "respond", "execution_id": interaction["executionId"],
                       "interaction_id": interaction["interactionId"],
                       "response": {"answers": {"处理哪些文件？": ["目录 A"], "用于什么？": "CONFIRMED_SCOPE_A"}}}
            wrong_request = str(uuid4())
            wrong = await client.post(f"/api/runs/{run_id}/runtime/commands", json={**respond,
                "execution_id": str(uuid4()), "request_id": wrong_request})
            assert wrong.status_code == 200, wrong.text  # Durable rejection, not successful response.
            wrong_receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{wrong_request}?wait=true")
            assert wrong_receipt.status_code == 200, wrong_receipt.text
            assert wrong_receipt.json()["state"] == "rejected", wrong_receipt.text
            unchanged = await read_current_source(run_id)
            assert unchanged["pendingInteraction"] == interaction
            resumed = await client.post(f"/api/runs/{run_id}/runtime/commands", json=respond)
            assert resumed.status_code == 200, resumed.text
            received = await client.get(f"/api/runs/{run_id}/runtime/commands/{command}?wait=true")
            assert received.status_code == 200 and received.json()["state"] == "applied", received.text
            assert received.json()["result"]["executionId"] == interaction["executionId"]
            assert received.json()["result"]["interactionId"] == interaction["interactionId"]
        if mode.startswith("observe"):
            assert await asyncio.to_thread(member_waiting.wait, 10), errors
            first = await task.open_observation()
            stream = task.iter_observation(first)
            streams.append(stream)
            seed = await asyncio.wait_for(anext(stream), 5)
            assert seed["kind"] == "source" and seed["value"]["execution"]["status"] == "running", seed
            assert seed["value"]["acceptedUser"]["text"] == request.prompt
            member = next(item for item in seed["value"]["invocations"] if item.get("parentInvocationId"))
            initial = []
            while True:
                event = await asyncio.wait_for(anext(stream), 5)
                initial.append(event)
                if event["kind"] == "mission" and event["value"]["type"] == "watch.ready":
                    cursor = event["value"]["data"]["cursor"]
                    break
            durable = {event["value"]["eventId"] for event in initial
                       if event["kind"] == "mission" and event["value"].get("replayable")}
            await stream.aclose()
            assert task.process.returncode is None and active_hosts[run_id] is task and not task.closing
            invalid = await client.get(f"/api/runs/{run_id}/runtime/watch?after=not-an-original-cursor")
            assert invalid.status_code == 409, invalid.text
            missing_member = await client.get(f"/api/runs/{run_id}/runtime/watch", params={
                "invocation_id": str(uuid4()), "execution_id": accepted["receipt"]["executionId"],
            })
            assert missing_member.status_code == 404, missing_member.text
            for route in ("source", "watch"):
                unowned = await client.get(f"/api/runs/{run_id}/runtime/{route}", params={
                    "invocation_id": member["invocationId"], "execution_id": str(uuid4()),
                })
                assert unowned.status_code == 404, unowned.text
                assert unowned.json()["detail"]["code"] == "PRAGMA_MEMBER_EXECUTION_NOT_FOUND"
            wrong_cursor = await client.get(f"/api/runs/{run_id}/runtime/watch", params={
                "invocation_id": member["invocationId"], "execution_id": accepted["receipt"]["executionId"],
                "after": cursor,
            })
            assert wrong_cursor.status_code == 400, wrong_cursor.text
            assert wrong_cursor.json()["detail"]["code"] == "PRAGMA_OBSERVATION_SCOPE_INVALID"

            if mode == "observe-reentry":
                # Observe an actual original SDK delta before detaching. The
                # unfinished prefix is not in durable message history yet; a
                # new subscription must use Core's existing bounded replay,
                # not a second cache, cold-reader poll or model resubmission.
                mid_handle = await task.open_observation(after=cursor)
                mid_stream = task.iter_observation(mid_handle)
                streams.append(mid_stream)
                release_response.set()
                async with asyncio.timeout(10):
                    async for event in mid_stream:
                        assert event["kind"] != "error", event
                        if event["kind"] == "output" and event["value"].get("delta") == "TEAM_VERIFIED_":
                            prefix_event = event["value"]
                            break
                await mid_stream.aclose()
                # A newly opened conversation has no Mission cursor. Its
                # original output replay must not fill the HTTP queue while
                # watchMission is still preparing its durable journal replay.
                late_handle = await task.open_observation()
                late_stream = task.iter_observation(late_handle)
                streams.append(late_stream)
                late_outputs = []
                async with asyncio.timeout(10):
                    async for event in late_stream:
                        assert event["kind"] != "error", event
                        if event["kind"] == "output":
                            late_outputs.append(event["value"])
                            if event["value"].get("delta") == "TEAM_VERIFIED_":
                                break
                assert sum(item.get("delta", "").startswith("LATE_REPLAY_") for item in late_outputs) == 600
                await late_stream.aclose()
                unfinished = await read_current_source(run_id)
                assert "TEAM_VERIFIED_" not in json.dumps(unfinished["histories"])
                assert task.process.returncode is None and not task.closing

            root_ready = asyncio.Event()
            original_open = task.open_observation

            async def ready_observation(**kwargs):
                handle = await original_open(**kwargs)
                if kwargs.get("after") == cursor and not kwargs.get("invocation_id"):
                    root_ready.set()
                return handle

            monkeypatch.setattr(task, "open_observation", ready_observation)
            watches.append(asyncio.create_task(client.get(f"/api/runs/{run_id}/runtime/watch?after={cursor}")))
            # This test stops an established subscription, not an HTTP request
            # still preparing while EOF legitimately detaches it.
            await asyncio.wait_for(root_ready.wait(), 10)
            # A second original subscription must remain independent of root
            # navigation and must include only this member's native process.
            async def http_member_events():
                async with client.stream("GET", f"/api/runs/{run_id}/runtime/watch", params={
                    "invocation_id": member["invocationId"],
                    "execution_id": accepted["receipt"]["executionId"],
                }) as response:
                    assert response.status_code == 200
                    async for line in response.aiter_lines():
                        yield json.loads(line)

            member_stream = http_member_events()
            streams.append(member_stream)
            member_seed = (await anext(member_stream))["value"]
            assert member_seed["acceptedUser"] is None
            assert [item["invocationId"] for item in member_seed["invocations"]] == [member["invocationId"]]

            async def collect():
                return [event async for event in member_stream]

            watches.append(asyncio.create_task(collect()))
            if mode in {"observe", "observe-large-output"}:
                release_response.set()
            if mode == "observe-reentry":
                ended_member = await asyncio.wait_for(asyncio.shield(watches[-1]), 5)
                assert ended_member[-1]["kind"] == "done"
                assert ended_member[-1]["value"]["observedStatus"] == "succeeded"
                assert not release_lead_response.is_set(), "Member completion followed the coordinator"
                release_lead_response.set()
        if mode in {"interrupt", "eof", "observe-interrupt", "observe-eof", "continuation-after-stop"}:
            assert await asyncio.to_thread(member_waiting.wait, 10), errors
            if mode in {"interrupt", "observe-interrupt", "continuation-after-stop"}:
                stop = {"request_id": command, "kind": "interrupt",
                        "execution_id": accepted["receipt"]["executionId"]}
                wrong = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                    **stop, "execution_id": str(uuid4()), "request_id": str(uuid4()),
                })
                assert wrong.status_code == 409, wrong.text
                stopped = await client.post(f"/api/runs/{run_id}/runtime/commands", json=stop)
                assert stopped.status_code == 200, stopped.text
                assert stopped.json()["operation"]["requestId"] == command
                waited = await client.get(f"/api/runs/{run_id}/runtime/commands/{command}?wait=true")
                assert waited.status_code == 200, waited.text
                assert waited.json()["requestId"] == command
                assert waited.json()["state"] == "applied", waited.text
            else:
                task.process.stdin.close()
        await asyncio.wait_for(task.process.wait(), 25)
        await task.reader
        assert task.process.returncode == 0
        if mode == "member-stop-tool-late":
            # A stalled cancelled worker can finish after the whole native
            # Host has exited. It must not launch a tool or fail that outcome.
            assert not tool_finished.is_set(), "Hook stopped waiting before the Host exited"
            release_response.set()
            await asyncio.wait_for(asyncio.gather(*task.tasks), 5)
            assert tool_finished.is_set() and tool_reads == []
        assert task.failure is None
        assert run_id not in active_hosts
        if mode.startswith("human-"):
            await asyncio.wait_for(asyncio.gather(*watches), 10)
            assert human_events[-1]["kind"] == "done"
            assert human_events[-1]["value"]["observedStatus"] == "succeeded"
            assert human_events[-2]["kind"] == "source"
            assert human_events[-2]["value"]["pendingInteraction"] is None
            resolved = [event for event in human_events if event["kind"] == "mission" and event["value"]["type"] == "human.interaction.resolved"]
            assert len(resolved) == 1
            assert resolved[0]["value"]["data"]["interactionId"] == interaction["interactionId"]
            assert resolved[0]["value"]["data"]["interaction"]["answers"] == respond["response"]["answers"]
            assert any(event["kind"] == "output" and "TEAM_VERIFIED" in event["value"].get("delta", "") for event in human_events)
        if mode in {"observe", "observe-reentry", "observe-interrupt", "observe-eof", "observe-large-output"}:
            reply, member_events = await asyncio.wait_for(asyncio.gather(*watches), 10)
            assert reply.status_code == 200, reply.text
            root_events = [json.loads(line) for line in reply.text.splitlines()]
            if mode == "observe-large-output":
                assert root_events[-1]["kind"] == "error", root_events[-1]
                assert root_events[-1]["error"]["code"] == "PRAGMA_OBSERVATION_FRAME_TOO_LARGE"
                assert root_events[-1]["error"]["status"] == 413
                # The coordinator's oversized record is outside the member
                # scope and cannot fail its already completed observation.
                assert member_events[-1]["kind"] == "done", member_events[-1]
            else:
                assert root_events[-1]["kind"] == member_events[-1]["kind"] == "done"
                assert root_events[-1]["value"]["status"] == ("detached" if mode == "observe-eof" else "completed")
            if mode in {"observe", "observe-reentry", "observe-interrupt"}:
                assert root_events[-1]["value"]["observedStatus"] == ("interrupted" if mode == "observe-interrupt" else "succeeded")
                assert root_events[-2]["kind"] == "source"
            replayed = {event["value"]["eventId"] for event in root_events
                        if event["kind"] == "mission" and event["value"].get("replayable")}
            assert not (durable & replayed), "Original durable watermark was ignored"
            for event in root_events:
                if event["kind"] in {"output", "execution"}:
                    value = event["value"]
                    assert value["executionId"] == accepted["receipt"]["executionId"]
                    assert value["invocationId"] == seed["value"]["execution"]["rootInvocationId"]
            # Mission watch is intentionally task-wide durable evidence. Its
            # runtime.event must not be reused as a root conversation delta.
            # Scope applies to the original Core channels and seed histories.
            root_messages = [event for event in root_events if event["kind"] in {"output", "execution"}]
            root_histories = [event["value"]["histories"] for event in root_events if event["kind"] == "source"]
            assert "MEMBER_LIVE_PRIVATE_THOUGHT" not in json.dumps([root_messages, root_histories])
            assert not any(event["kind"] == "mission" for event in member_events), "Member watch leaked task-wide Mission events"
            assert "ROLE_lead" not in json.dumps(member_events)
            assert "TEAM_VERIFIED_FROM_ACTUAL_READS" not in json.dumps(member_events)
            for event in member_events:
                if event["kind"] in {"output", "execution"}:
                    assert event["value"]["executionId"] == accepted["receipt"]["executionId"]
                    assert event["value"]["invocationId"] == member["invocationId"]
            if mode == "observe":
                outputs = [event["value"] for event in root_events if event["kind"] == "output"]
                assert any(item["channel"] == "message" and "TEAM_VERIFIED" in item.get("delta", "") for item in outputs)
                assert all(item["sourceEventId"] for item in outputs)
                assert "MEMBER_LIVE_PRIVATE_THOUGHT" in json.dumps(member_events)
                assert any(event["kind"] == "execution" and event["value"]["type"] == "invocation.message.appended" for event in root_events)
            if mode == "observe-reentry":
                outputs = [event["value"] for event in root_events if event["kind"] == "output"]
                replay = [item for item in outputs if item["sourceEventId"] == prefix_event["sourceEventId"]]
                assert replay == [prefix_event], "Reentry lost or duplicated the native unfinished output prefix"
                assert any(item.get("delta") == "FROM_ACTUAL_READS" for item in outputs)
                assert prefix_event["sourceEventId"] not in json.dumps(member_events)
            assert task.observations == {}, "Ended HTTP subscriptions leaked"
        reply = await client.get(f"/api/runs/{run_id}/runtime/source")
        assert reply.status_code == 200, reply.text
        source = reply.json()
        assert source["acceptedUser"]["messageId"] == str(request.request_id)
        assert source["acceptedUser"]["text"] == accepted_text
        assert "ROLE_lead" not in source["acceptedUser"]["text"]
        assert source["execution"]["status"] == ("succeeded" if file_mode or member_stopping or (continuing and mode != "continuation-after-stop") or mode in {"complete", "materials", "optional-missing", "explicit-skill", "observe", "observe-reentry", "observe-large-output", "human-question", "human-member", "steer"} else "cancelled"), {"execution": source["execution"], "provider_errors": errors}
        if file_mode:
            delivered = workspace.joinpath(".clutch/artifacts/report.md")
            assert not workspace.joinpath("report.md").exists()
            if reject_file or mode == "member-stop-approval":
                assert not delivered.exists()
            else:
                assert delivered.read_text() == "NATIVE_DELIVERY_FROM_EVIDENCE\n"
            if mode.startswith("file-"):
                member = next(item for item in source["invocations"] if item.get("parentInvocationId"))
                member_reply = await client.get(f"/api/runs/{run_id}/runtime/source", params={
                    "invocation_id": member["invocationId"], "execution_id": source["execution"]["executionId"],
                })
                assert member_reply.status_code == 200, member_reply.text
                tool_results = [record["message"] for history in member_reply.json()["histories"] for record in history["messages"]
                                if record["message"]["role"] == "toolResult" and record["message"]["toolName"] == "apply_patch"]
                assert len(tool_results) == 1, tool_results
                assert bool(tool_results[0].get("isError")) == (mode not in {"file-approve", "file-native-approve", "file-native-mixed"})
                if not reject_file:
                    assert tool_results[0]["details"]["filesChanged"] == [".clutch/artifacts/report.md"]
                assert len(source["interactionReceipts"]) == 1
        if member_stopping:
            await asyncio.wait_for(asyncio.gather(*watches), 10)
            assert source["pendingInteraction"] is None and not source["interactionReceipts"]
            assert next(item for item in source["invocations"] if item["invocationId"] == member["invocationId"])["status"] == "interrupted"
            assert "COORDINATOR_RECORDED_MEMBER_STOP_NOT_WORK_SUCCESS" in json.dumps(source["histories"])
            calls_after = len(wires)
            checked = await client.get(f"/api/runs/{run_id}/runtime/commands/{command}?wait=true")
            assert checked.json() == receipt.json()
            assert len(wires) == calls_after and run_id not in active_hosts
            assert task.failure is None, "A cancelled tool's late reply broke the shared Host transport"
        if mode == "steer":
            assert source.get("steerTarget") is None  # Cold history cannot claim a live owner.
            assert source["historyPage"]["complete"] and len(source["historyPage"]["turns"]) == 1
            assert [user["messageId"] for user in source["acceptedUsers"]] == [str(request.request_id), command]
            assert source["acceptedUsers"][1]["steerTurnId"] == accepted["receipt"]["executionId"]
            assert source["acceptedUsers"][1]["steerExecutionNumber"] == 1
            assert "WITH_NATIVE_CORRECTION" in json.dumps(source["histories"])
            checked = await client.get(f"/api/runs/{run_id}/runtime/commands/{command}?wait=true")
            assert checked.json() == receipt.json()
        if mode.startswith("human-"):
            receipt = source["interactionReceipts"]
            assert len(receipt) == 1
            assert receipt[0]["request"]["interactionId"] == interaction["interactionId"]
            assert receipt[0]["response"] == respond["response"]
            assert source["historyPage"]["turns"][-1]["interactionReceipts"] == receipt
            assert human_events[-2]["value"]["interactionReceipts"] == receipt
        # Both active and cold transports use the original Host redactor:
        # numeric usage must survive, not become a secret placeholder or zero.
        for native in [source["execution"], *source["invocations"]]:
            usage = native.get("usage")
            if usage is not None:
                assert isinstance(usage["totalTokens"], (int, float)), usage
                assert usage["totalTokens"] == sum(usage[key] for key in ("input", "output", "cacheRead", "cacheWrite"))
        if mode == "observe":
            sealed_source = root_events[-2]["value"]
            assert sealed_source["execution"]["usage"] == source["execution"]["usage"]
        if mode in {"complete", "observe"}:
            assert source["execution"]["usage"]["totalTokens"] == 18 * len(wires)
        if mode == "materials":
            # This HTTP read is the cold production reader after Host exit,
            # not an in-memory binding or a model-prompt reconstruction.
            assert source["acceptedUser"]["attachments"] == accepted_materials
            assert source["acceptedUsers"] == [source["acceptedUser"]]
            first_lead = next(wire for path, wire in wires if path.startswith("/lead/"))
            user_prompts = json.dumps([message for message in first_lead["messages"] if message["role"] == "user"])
            assert "# Files mentioned by the user:" in user_prompts
            assert "# Directories mentioned by the user:" in user_prompts
            assert "# My request" in user_prompts and request.prompt in user_prompts
            for item in accepted_materials:
                assert item["name"] in user_prompts and item["path"] in user_prompts
            assert "ACTUAL_SELECTED_WORKSPACE_EVIDENCE" not in user_prompts
        if mode in {"interrupt", "observe-interrupt"}:
            operation = await client.get(f"/api/runs/{run_id}/runtime/commands/{command}")
            assert operation.status_code == 200, operation.text
            assert operation.json()["state"] == "applied", operation.text
            repeated = await client.get(f"/api/runs/{run_id}/runtime/commands/{command}")
            assert repeated.json() == operation.json()
            missing = await client.get(f"/api/runs/{run_id}/runtime/commands/{uuid4()}")
            assert missing.status_code == 404, missing.text
        assert source["invocations"] and invocation_ids
        member_source = await read_current_source(run_id, invocation_ids[0], execution_id=accepted["receipt"]["executionId"])
        assert member_source["acceptedUser"] is None
        if mode == "complete":
            calls_before_pages = len(wires)
            params = {"invocation_id": invocation_ids[0],
                      "execution_id": accepted["receipt"]["executionId"], "page_limit": 1}
            page_records = {}
            cursors = set()
            while True:
                reply = await client.get(f"/api/runs/{run_id}/runtime/source", params=params)
                assert reply.status_code == 200, reply.text
                page = reply.json()
                records = [record for history in page["histories"] for record in history["messages"]]
                primary = [record for record in records if record["message"]["role"] != "toolResult"]
                assert len(primary) <= 1
                page_records.update({record["sequence"]: record for record in records})
                for record in primary:
                    message = record["message"]
                    if message["role"] != "assistant":
                        continue
                    assert "textOrdinalStart" in record
                    for part in message["content"]:
                        if part["type"] == "toolCall":
                            assert any(item["message"].get("toolCallId") == part["id"] for item in records)
                cursor = page["memberPage"]["nextBeforeCursor"]
                if cursor is None:
                    assert page["memberPage"]["complete"]
                    break
                assert cursor not in cursors
                cursors.add(cursor)
                params["before_cursor"] = cursor
            assert cursors, "Fixture must cross a real member page boundary"
            assert page_records == {record["sequence"]: record
                                    for history in member_source["histories"] for record in history["messages"]}
            assert len(wires) == calls_before_pages and run_id not in active_hosts
            # Same public reader for a real delegated team; record inspection
            # must not copy member-private history or start another execution.
            notes = f"/api/yunbao/task-notes/{run_id}"
            diagnostic_reply = await client.get(notes + "/diagnostics")
            assert diagnostic_reply.status_code == 200, diagnostic_reply.text
            diagnostic = diagnostic_reply.json()
            root_id = source["execution"]["rootInvocationId"]
            messages = [row for row in diagnostic["sources"] if row["key"]["kind"] == "native_message"]
            assert messages and all(row["key"]["invocation_id"] == root_id for row in messages)
            original = next(row for row in diagnostic["sources"] if row["key"]["kind"] == "native_user")
            assert accepted_text in original["text"]
            body = {"request_id": "team-native-observation", "document_id": None, "expected_revision": 0,
                    "text": "团队已返回，业务结果尚待验收", "related_entry_ids": [],
                    "sources": [{"key": original["key"], "excerpt": accepted_text[:100]}]}
            saved = await client.post(notes + "/observations", json=body)
            assert saved.status_code == 201, saved.text
            assert (await client.post(notes + "/observations", json=body)).status_code == 200
            reread = await client.post(notes + "/source", json=original["key"])
            assert reread.status_code == 200, reread.text
            assert (await client.get(notes)).json()["document"] == saved.json()["document"]
            assert len(wires) == calls_before_pages and run_id not in active_hosts
        if mode in {"complete", "materials", "optional-missing", "explicit-skill", "observe", "observe-reentry", "observe-large-output", "human-question", "human-member", "steer"}:
            assert "ACTUAL_SELECTED_WORKSPACE_EVIDENCE" in json.dumps(member_source)
            assert "TEAM_VERIFIED_FROM_ACTUAL_READS" in json.dumps(source)
            assert ("METHOD_manual" in json.dumps(member_source)) == (mode == "explicit-skill")
        assert not errors
        if mode == "observe-large-output":
            assert any("You are a context summarization assistant." in json.dumps(wire["messages"])
                       for _, wire in wires), "Oversized history did not exercise native compaction"
        assert any("ROLE_lead" in json.dumps(wire) for path, wire in wires if path.startswith("/lead/"))
        assert any("ROLE_member" in json.dumps(wire) for path, wire in wires if path.startswith("/member/"))
        assert all(wire["reasoning_effort"] == "max" for path, wire in wires if path.startswith("/lead/"))
        assert all(wire["reasoning_effort"] == ("low" if native_mode else "max")
                   for path, wire in wires if path.startswith("/member/"))
        assert not any("exact/other" in json.dumps(wire) for _, wire in wires)
        assert not any("run_command" in json.dumps(wire.get("tools")) for _, wire in wires)
        for archive in (tmp_path / "native-home").rglob("*"):
            if archive.is_file() and archive.suffix in {".json", ".jsonl"}:
                assert "LOCAL_TEST_CREDENTIAL" not in archive.read_text(errors="replace")
        if continuing:
            old_execution = source["execution"]["executionId"]
            original_context = source["invocations"][0]["contextId"]
            assert run_id not in active_hosts
            if mode == "continuation-observe":
                # The original Host has exited. Populate a retained Mission
                # backlog with the SDK's own lease/store, never an active
                # owner's guard or a product-only test RPC.
                sdk_loader = Path(__file__).resolve().parents[3] / "vendor/pragma/host/sdk.mjs"
                backlog_script = tmp_path / "native-watch-backlog.mjs"
                backlog_script.write_text(
                    f"import {{ loadPragmaSdk }} from {json.dumps(sdk_loader.as_uri())};\n"
                    "import { join } from 'node:path';\n"
                    "import { randomUUID } from 'node:crypto';\n"
                    "const [bundle, home, missionId] = process.argv.slice(2);\n"
                    "const sdk = await loadPragmaSdk({bundle});\n"
                    "const controller = sdk.host.createMissionControllerStore({missionsPath:join(home,'data/missions')});\n"
                    "const before = await controller.readSnapshot({missionId});\n"
                    "const after = sdk.host.makeMissionEventCursor(missionId,before.snapshot.eventSequence);\n"
                    "const guard = await controller.claim({missionId,claimId:randomUUID(),leaseMs:60000});\n"
                    "const ids = [];\n"
                    "try { await controller.write({missionId,guard,operation:async ({appendEvent}) => {\n"
                    "for(let n=0;n<600;n++){const id=randomUUID();ids.push(id);await appendEvent('fixture.observation.backlog',{n},id);}\n"
                    "}}); } finally { await controller.release({missionId,guard}); }\n"
                    "console.log(JSON.stringify({after,ids}));\n", encoding="utf-8",
                )
                writer = await asyncio.create_subprocess_exec(
                    str(Path(selected_bundle, "bin/node")), str(backlog_script), selected_bundle,
                    str(tmp_path / "native-home"), source["missionId"],
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                    env={key: value for key, value in os.environ.items() if key != "NODE_OPTIONS"},
                )
                stdout, stderr = await writer.communicate()
                assert writer.returncode == 0, stderr.decode()
                backlog = json.loads(stdout)
            calls_before_read = len(wires)
            assert (await client.get(f"/api/runs/{run_id}/runtime/source")).status_code == 200
            assert len(wires) == calls_before_read, "History read started a model"
            # Accepted immutable snapshots, not the mutable catalog, own this task.
            monkeypatch.setattr("src.pragma_task_host.resolve_expert_snapshot", lambda *_args: {"id": "lead", "name": "MUTATED_ROLE", "system_prompt": "MUTATED_ROLE"})
            original_model = models._models["connection-a"]
            models.register_model(replace(original_model, api_model="UNSELECTED_MODEL", base_url="http://127.0.0.1:1/unselected"))
            bad = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                "request_id": str(uuid4()), "kind": "send", "execution_id": str(uuid4()), "prompt": "NATIVE_REWORK_REQUEST"})
            assert bad.status_code == 409, bad.text
            assert run_id not in active_hosts and len(wires) == calls_before_read
            moved = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                "request_id": str(uuid4()), "kind": "send", "execution_id": old_execution, "prompt": "NATIVE_REWORK_REQUEST"})
            assert moved.status_code == 409 and moved.json()["detail"]["code"] == "PRAGMA_CONTINUE_BINDING_REJECTED"
            assert "模型服务地址或提供商已更改" in moved.json()["detail"]["message"]
            assert run_id not in active_hosts and len(wires) == calls_before_read
            models.register_model(replace(original_model, api_model="UNSELECTED_MODEL"))
            if mode == "continuation":
                # A UI refresh can enter the reserved Host while its async
                # composition is still booting. Pipeline the real source read
                # behind boot, before Python receives the ready reply.
                from src.pragma_task_host import PragmaTaskHost

                original_write = PragmaTaskHost._write
                boot_reads = []

                async def read_during_boot(host, frame):
                    await original_write(host, frame)
                    if frame.get("method") == "boot" and host.accepted is None:
                        reply = await client.get(f"/api/runs/{run_id}/runtime/source")
                        assert reply.status_code == 200, reply.text
                        boot_reads.append(reply.json())
                        watch = await client.get(f"/api/runs/{run_id}/runtime/watch")
                        assert watch.status_code == 409
                        assert watch.json()["detail"]["code"] == "PRAGMA_HOST_NOT_ACTIVE"

                monkeypatch.setattr(PragmaTaskHost, "_write", read_during_boot)
            continuation_id = str(uuid4())
            continued = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                "request_id": continuation_id, "kind": "send", "execution_id": old_execution, "prompt": "NATIVE_REWORK_REQUEST"})
            assert continued.status_code == 200, continued.text
            if mode == "continuation":
                assert len(boot_reads) == 1
                assert boot_reads[0]["execution"]["executionId"] == old_execution
                assert boot_reads[0]["missionId"] == source["missionId"]
            receipt = await client.get(f"/api/runs/{run_id}/runtime/commands/{continuation_id}?wait=true")
            assert receipt.status_code == 200 and receipt.json()["state"] == "applied", receipt.text
            assert receipt.json()["result"]["turnId"] == continuation_id
            new_execution = receipt.json()["result"]["executionId"]
            assert new_execution != old_execution
            task = active_hosts.get(run_id, task)
            assert task.reader is not None
            continuation_events = []
            if mode in {"continuation-observe", "continuation-interrupt", "continuation-eof"}:
                assert await asyncio.to_thread(member_waiting.wait, 10), errors
                assert get_run_record(run_id)["status"] == "running"
                if mode == "continuation-observe":
                    # Read and observe a completed member of E1 while E2 is
                    # blocked in the Provider. Neither path may follow E2.
                    member_target = {"invocation_id": invocation_ids[0], "execution_id": old_execution}
                    calls_before_member_read = len(wires)
                    old_reply = await client.get(f"/api/runs/{run_id}/runtime/source", params=member_target)
                    assert old_reply.status_code == 200, old_reply.text
                    assert old_reply.json() == member_source
                    old_watch = await asyncio.wait_for(client.get(
                        f"/api/runs/{run_id}/runtime/watch", params=member_target,
                    ), 5)
                    assert old_watch.status_code == 200, old_watch.text
                    old_events = [json.loads(line) for line in old_watch.text.splitlines()]
                    assert old_events[0]["kind"] == "source" and old_events[-1]["kind"] == "done"
                    assert old_events[-1]["value"]["observedStatus"] == member_source["invocations"][0]["status"]
                    assert not any(event["kind"] == "mission" for event in old_events)
                    assert all(event["value"]["execution"]["executionId"] == old_execution
                               for event in old_events if event["kind"] == "source")
                    assert "NATIVE_REWORK" not in json.dumps(old_events)
                    assert len(wires) == calls_before_member_read and not release_lead_response.is_set()
                    observation_ready = asyncio.Event()
                    original_open = task.open_observation

                    async def open_backlog(**kwargs):
                        key = await original_open(**kwargs)
                        observation_ready.set()
                        return key

                    monkeypatch.setattr(task, "open_observation", open_backlog)
                    async def collect_continuation():
                        response = await client.get(f"/api/runs/{run_id}/runtime/watch", params={"after": backlog["after"]})
                        assert response.status_code == 200, response.text
                        continuation_events.extend(json.loads(line) for line in response.text.splitlines())
                    watch = asyncio.create_task(collect_continuation())
                    watches.append(watch)
                    await asyncio.wait_for(observation_ready.wait(), 10)
                    release_lead_response.set()
                elif mode == "continuation-interrupt":
                    stopped = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                        "request_id": str(uuid4()), "kind": "interrupt", "execution_id": new_execution})
                    assert stopped.status_code == 200, stopped.text
                else:
                    await asyncio.wait_for(task.close(), 15)
            if mode in {"continuation-human", "continuation-checkpoint"}:
                for _ in range(20):
                    waiting = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
                    if waiting.get("pendingInteraction"):
                        break
                    await asyncio.sleep(0.05)
                pending = waiting["pendingInteraction"]
                assert pending["executionId"] == new_execution and run_id in active_hosts
                if mode == "continuation-checkpoint":
                    await close_at_human_checkpoint(waiting)
                    assert not errors
                    return
                answered = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                    "request_id": str(uuid4()), "kind": "respond", "execution_id": new_execution,
                    "interaction_id": pending["interactionId"], "response": {"answers": {"处理哪些文件？": "CONFIRMED_SCOPE_A"}}})
                assert answered.status_code == 200, answered.text
            await asyncio.wait_for(asyncio.shield(task.reader), 15)
            if mode == "continuation-observe":
                await asyncio.wait_for(watch, 10)
                assert continuation_events[0]["kind"] == "source"
                assert continuation_events[0]["value"]["execution"]["executionId"] == new_execution
                assert any(event["kind"] == "output" and "NATIVE_REWORK_PREFIX" in json.dumps(event) for event in continuation_events)
                assert continuation_events[-1]["kind"] == "done"
                assert not any(event["kind"] == "error" for event in continuation_events)
                replayed = [event["value"]["eventId"] for event in continuation_events
                            if event["kind"] == "mission" and event["value"].get("type") == "fixture.observation.backlog"]
                assert replayed == backlog["ids"], "Original Mission backlog was lost, reordered or duplicated"
                assert task.observations == {}
            updated = (await client.get(f"/api/runs/{run_id}/runtime/source")).json()
            old_cold = await client.get(f"/api/runs/{run_id}/runtime/source", params={
                "invocation_id": invocation_ids[0], "execution_id": old_execution,
            })
            assert old_cold.status_code == 200 and old_cold.json() == member_source
            assert updated["missionId"] == source["missionId"]
            expected_status = "cancelled" if mode in {"continuation-interrupt", "continuation-eof"} else "succeeded"
            assert updated["execution"]["executionId"] == new_execution and updated["execution"]["status"] == expected_status, updated
            assert updated["invocations"][0]["contextId"] == original_context
            assert [turn["execution"]["executionId"] for turn in updated["historyPage"]["turns"]] == [old_execution, new_execution]
            assert [user["messageId"] for user in updated["acceptedUsers"]] == [continuation_id]
            if expected_status == "succeeded":
                assert "NATIVE_REWORK_FROM_ORIGINAL_CONTEXT" in json.dumps(updated["histories"])
            assert get_run_record(run_id)["runtime_ref"]["missionId"] == source["missionId"]
            assert get_run_record(run_id)["status"] == ("interrupted" if expected_status == "cancelled" else "completed")
            calls_after = len(wires)
            retry = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                "request_id": continuation_id, "kind": "send", "execution_id": old_execution, "prompt": "NATIVE_REWORK_REQUEST"})
            assert retry.status_code == 200 and retry.json()["operation"]["state"] == "applied", retry.text
            assert run_id not in active_hosts and len(wires) == calls_after, "Receipt retry restarted a Host or model"
            conflict = await client.post(f"/api/runs/{run_id}/runtime/commands", json={
                "request_id": continuation_id, "kind": "send", "execution_id": old_execution, "prompt": "Changed request"})
            assert conflict.status_code == 409 and conflict.json()["detail"]["code"] == "PRAGMA_CONTINUE_REQUEST_CONFLICT"
            assert run_id not in active_hosts and len(wires) == calls_after
        if checks_injection:
            # Assert the actual provider payload, including continuation calls:
            # expert instructions belong to the system prompt; TEAM.md is
            # shared always-on user context, not another system-role override.
            for path, wire in wires:
                role = "lead" if path.startswith("/lead/") else "member"
                system = [m for m in wire["messages"] if m["role"] in {"system", "developer"}]
                users = [m for m in wire["messages"] if m["role"] == "user"]
                assert "ROLE_" + role in json.dumps(system)
                assert "ACCEPTED_TEAM_INSTRUCTIONS" not in json.dumps(system)
                assert "TEAM.md" in json.dumps(users) and request.instructions in json.dumps(users)
                if mode == "continuation-observe":
                    assert ("explicitly selected by the user" in json.dumps(system)) == (role == "member")
        if mode == "explicit-skill":
            member_wire = next(wire for path, wire in wires if path.startswith("/member/"))
            assert "explicitly selected by the user" in json.dumps([
                m for m in member_wire["messages"] if m["role"] in {"system", "developer"}
            ])
            assert "/skill:exact/manual" not in json.dumps([
                m for m in member_wire["messages"] if m["role"] == "user"
            ]), "The fixture must not repeat the original explicit selection in delegation"
        duplicate = await client.post("/api/expert-teams/tasks", json=request.model_dump(mode="json"))
        assert duplicate.status_code == 409 and "already exists" in duplicate.text
        assert duplicate.json()["detail"]["code"] == "TEAM_TASK_REQUEST_EXISTS"
    finally:
        release_response.set()
        release_lead_response.set()
        recovered_member_b_answered.set()
        try:
            # A failing transport-boundary fixture must not hang cleanup while
            # its oversized stdout line is no longer being drained.
            if mode == "observe-large-output" and task and task.failure and task.process.returncode is None:
                task.process.kill()
            for watch in watches:
                if not watch.done():
                    watch.cancel()
            if watches:
                await asyncio.gather(*watches, return_exceptions=True)
            for stream in streams:
                await stream.aclose()
            if task:
                await task.close()
            await shutdown_task_hosts()
        finally:
            await asyncio.to_thread(server.shutdown)
            server.server_close()
            thread.join()
            await client.aclose()
            if http_server:
                http_server.should_exit = True
                await asyncio.wait_for(http_serving, 5)
            if http_listener:
                http_listener.close()
