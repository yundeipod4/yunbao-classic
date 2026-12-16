"""Produce real Runner snapshots for browser replay, without model or user data."""

import asyncio
import copy
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile


async def produce():
    from src.chat_runner import ChatExecutionResult, ChatTurnRequest

    spec = importlib.util.spec_from_file_location(
        "runner_test_fixture", orchestrator / "tests/test_chat_runner.py"
    )
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    cases = []
    for ending in ("completed", "failed", "cancelled"):
        frames = []
        started = asyncio.Event()

        async def execute(_request, _state, events):
            await events.emit("chat_delivery_phase", "executing")
            await events.emit("chat_steer_available", True)
            await events.reasoning("真实思考内容")
            frames.append(copy.deepcopy(states["run"]))
            runner._queue.enqueue("run", text="补充原要求", client_message_id="followup")
            offered = runner._queue.steer_into_active(
                "run", text="", client_message_id="offer-followup", consumer=lambda _item: True,
            )
            assert offered.status == "accepted"
            frames.append(copy.deepcopy(states["run"]))
            assert await events.injected("补充原要求", "followup", require_queued=True)
            frames.append(copy.deepcopy(states["run"]))
            await events.tool_step({
                "id": "read-file", "tool": "Read", "kind": "read",
                "status": "completed", "arguments": {"file_path": "result.md"},
            })
            frames.append(copy.deepcopy(states["run"]))
            await events.assistant_delta("真实部分回答")
            frames.append(copy.deepcopy(states["run"]))
            await events.emit("chat_steer_available", False)
            await events.emit("chat_delivery_phase", "settling")
            frames.append(copy.deepcopy(states["run"]))
            started.set()
            if ending == "failed":
                raise RuntimeError("provider disconnected")
            if ending == "cancelled":
                await asyncio.Event().wait()
            return ChatExecutionResult(reply_text="真实部分回答", agent_label="云宝")

        runner, states, _hooks = fixture._runner(execute, workspace_path=str(sandbox))
        transport = fixture._Transport()
        task = asyncio.create_task(runner.run_turn(
            ChatTurnRequest(run_id="run", text="fixture", client_message_id="source-turn"),
            transport,
        ))
        await asyncio.wait_for(started.wait(), timeout=2)
        final = (
            await runner.stop("run", transport)
            if ending == "cancelled" else await task
        )
        await task
        cases.append({"ending": ending, "frames": frames, "final": final})
    return cases


async def serve():
    """Original HTTP/WS/Runner; only model and tool boundaries are controlled."""
    import socket
    import threading
    from contextlib import ExitStack
    from unittest.mock import patch

    import uvicorn

    with ExitStack() as imports:
        imports.enter_context(patch("src.credentials.claude_code.bootstrap_claude_credentials", return_value={}))
        imports.enter_context(patch("src.credentials.claude_code.bootstrap_cc_switch_credentials"))
        imports.enter_context(patch("src.credentials.credential_store.load_keys_into_router"))
        imports.enter_context(patch("src.adapters.ollama_adapter.get_ollama_models", return_value=[]))
        from src import main, mcp_react, models_config

    from src.llm.router import LLMProviderRouter, ModelSpec
    from src.preferences_storage import save_language, save_onboarding_completed, save_permission_mode
    from src.workspace import set_workspace

    set_workspace(str(sandbox))
    save_language("zh")
    save_permission_mode("full")
    save_onboarding_completed()
    controls = {}

    def model(*, messages, **kwargs):
        marker = next(m["content"] for m in reversed(messages)
                      if m["role"] == "user" and isinstance(m["content"], str)
                      and m["content"].startswith("E2E_FLOW "))
        control = controls.setdefault(marker, {"release": threading.Event(), "calls": 0,
                                               "started": False, "cancelled": False, "users": []})
        control["calls"] += 1
        control["users"] = [m["content"] for m in messages if m["role"] == "user"]
        if marker == "E2E_FLOW replay":
            control["requests"] = [copy.deepcopy(messages)]
            if callback := kwargs.get("on_text_delta"):
                callback("Cold history replay received.")
            return "Cold history replay received."
        if marker.startswith("E2E_FLOW integrated"):
            control.setdefault("requests", []).append(copy.deepcopy(messages))
            step = control["calls"]
            if step <= 3:
                text = ("F retained paragraph. " * 80 if step == 1 else f"G{step} retained answer.")
                if callback := kwargs.get("on_text_delta"):
                    callback(text)
                if step == 1:
                    from src.foreground_shell import get_foreground_context
                    control["waiting_step"] = 1
                    control["started"] = True
                    while not control["release"].wait(.05):
                        get_foreground_context()["check_cancelled"]()
                    return text
                return {"role": "assistant", "content": text, "tool_calls": [{
                    "id": f"integrated-shell-{step}", "type": "function", "function": {
                        "name": "clutch-tools__run_terminal_cmd",
                        "arguments": json.dumps({"command": marker}),
                    },
                }]}
            if marker.endswith("failed"):
                raise RuntimeError("Synthetic provider disconnected after two supplements")
        if ((control["calls"] == 1 and marker.endswith("last-step"))
                or (control["calls"] == 2 and marker.endswith("limit-tools"))):
            from src.foreground_shell import get_foreground_context
            control["started"] = True
            while not control["release"].wait(.05):
                get_foreground_context()["check_cancelled"]()
        elif control["calls"] == 1:
            return {"role": "assistant", "content": "", "tool_calls": [{
                "id": "controlled-shell", "type": "function", "function": {
                    "name": "clutch-tools__run_terminal_cmd",
                    "arguments": json.dumps({"command": marker}),
                },
            }]}
        callback = kwargs.get("on_text_delta")
        if callback:
            callback("隔离任务已收到补充。")
        return "隔离任务已收到补充。"

    def tool(*, func_name, func_args, check_cancelled, **kwargs):
        # The command is a marker, NEVER an executable shell command. This
        # barrier models a long external tool and observes original cancellation.
        assert func_name == "clutch-tools__run_terminal_cmd"
        control = controls[func_args["command"]]
        control["started"] = True
        if func_args["command"].startswith("E2E_FLOW integrated"):
            control["waiting_step"] = control["calls"]
            control["release"].clear()
        try:
            if func_args["command"].endswith("limit-tools"):
                control["started"] = False
                return json.dumps({"stdout": "controlled tool finished", "exit_code": 0})
            for _ in range(600):
                check_cancelled()
                if control["release"].wait(.05):
                    return json.dumps({"stdout": "controlled tool finished", "exit_code": 0})
            raise TimeoutError("Fixture tool was not released")
        except BaseException:
            control["cancelled"] = True
            raise

    def measured_model(**kwargs):
        from src.llm.context_usage import measure_model_request, measure_transport_attempt

        # Use the original measurement owner with explicit synthetic usage.
        # Failed requests carry no invented usage; no billing assertion is made.
        with measure_model_request("fixture", "execution-fixture"):
            with measure_transport_attempt("fixture") as attempt:
                result = model(**kwargs)
                attempt["usage"] = {"inputTokens": 7, "outputTokens": 3}
                return result

    router = LLMProviderRouter(_chat=measured_model)
    router.register_model(ModelSpec("execution-fixture", "Execution fixture", "custom", "fixture",
                                    "http://127.0.0.1/unused", capabilities=("text", "tools")))
    router.set_api_key("custom", "local-fixture-only")
    router.set_active_model("execution-fixture")
    models_config.get_router = lambda: router
    mcp_react._execute_tool_call = tool
    if "--last-iteration" in sys.argv:
        run_loop = mcp_react.run_mcp_react_loop
        mcp_react.run_mcp_react_loop = lambda **kwargs: run_loop(**kwargs, max_steps=1)

    @main.app.get("/__execution_fixture/control")
    async def inspect():
        return {marker: {key: value for key, value in control.items() if key != "release"}
                for marker, control in controls.items()}

    @main.app.post("/__execution_fixture/release")
    async def release(marker: str):
        controls[marker]["release"].set()
        return {"ok": True}

    @main.app.get("/__execution_fixture/cold")
    async def cold(run_id: str):
        from src.run_state_store import load_run_state
        from src.chat_history import history_for_llm

        state = load_run_state(run_id)
        return {"state": main._serialize_clutch_state(state),
                "retained_results": [step.get("result") for message in state["messages"]
                                     for step in message.get("toolSteps", [])],
                "history": history_for_llm(
            state["messages"], expand_files=True, cwd=sandbox, with_sources=True,
        )}

    @main.app.post("/__execution_fixture/reload")
    async def reload(run_id: str):
        from src.run_state_runtime import run_states

        state = run_states[run_id]
        assert state["status"] == "idle" and not state.get("pending_chat_queue")
        del run_states[run_id]
        return {"ok": True}

    @main.app.post("/__execution_fixture/files")
    async def seed_files(remove: bool = False, explicit: bool = False, locations: bool = False):
        # Only synthetic files and persisted messages; original HTTP file routes.
        from src.run_history import upsert_session
        from src.run_state_store import save_run_state
        from src.state import initial_state
        from src.workspace import add_workspace
        from src.preferences_storage import save_strict_sandbox

        if remove:
            (sandbox / "a/report.md").unlink()
            return {"ok": True}
        for folder in ("a", "b"):
            (sandbox / folder).mkdir()
            (sandbox / folder / "report.md").write_text(f"{folder} ORIGINAL FILE", encoding="utf-8")
        workspace = add_workspace(str(sandbox))
        save_strict_sandbox(True)
        (sandbox / "a/image.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="blue"/></svg>', encoding="utf-8")
        (sandbox / "a/图%20.svg").write_text((sandbox / "a/image.svg").read_text(encoding="utf-8"), encoding="utf-8")
        run_id = "path-proof"
        messages = []
        for index, (label, folders) in enumerate((
            ("Exact report", ["a"]), ("Ambiguous report", ["a", "b"]),
            ("No evidence report", []),
        )):
            turn = f"execution-{index}"
            messages.extend([
                {"id": f"user-{index}", "agent": "User", "text": f"File case {index}", "turnId": turn},
                {"id": f"answer-{index}", "agent": "云宝", "text": f"[{label}](report.md)",
                 "turnId": turn, "executionTurnId": turn,
                 "toolSteps": [{"id": f"read-{index}-{folder}", "tool": "Read", "kind": "read",
                                "status": "completed", "arguments": {"file_path": str(sandbox / folder / "report.md")}}
                               for folder in folders]},
            ])
        upsert_session({"run_id": run_id, "workspace_id": workspace["id"], "title": "File provenance", "open": True})
        messages[1]["diffSummary"] = {"title": "Original file changes", "files": [{"path": "a/report.md", "status": "M"}]}
        messages[-1]["text"] += "\n\n![Strict image](a/image.svg)"
        messages[-1]["text"] += "\n\n![Encoded image](a/%E5%9B%BE%2520.svg)"
        if explicit:
            (sandbox / "report.md").write_text("ROOT EXPLICIT FILE", encoding="utf-8")
            messages[1]["toolSteps"].append({"id": "relative-read", "tool": "Read", "kind": "read",
                                           "status": "completed", "arguments": {"file_path": "report.md"}})
            messages[1]["filesChanged"] = ["report.md"]
        if locations:
            for name in ("source.ts", "LICENSE", "report(1).md", "literal#L42", "literal:42", "file)"):
                (sandbox / name).write_text("\n".join(f"{name} LINE {n}" for n in range(1, 51)), encoding="utf-8")
            (sandbox / "links.md").write_text("[Preview line](source.ts#L24)\n\n[Preview literal](literal%23L42)", encoding="utf-8")
            messages[-1]["text"] = "\n\n".join([
                "[Colon location](source.ts:42)", "[Hash location](source.ts#L17)",
                "[Bare target](LICENSE)", "[Parentheses](report(1).md)",
                "[Literal hash](literal%23L42)", "[Literal colon](literal%3A42)",
                "[Literal closing](file%29)", "source.ts:23", "source.ts#L31", "@source.ts:19",
                "[Open link document](links.md)",
            ])
        save_run_state({**initial_state(run_id), "workspace_id": workspace["id"],
                        "workspace_path": str(sandbox), "messages": messages})
        return {"run_id": run_id, "workspace": str(sandbox), "cwd": workspace["workspace_path"]}

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    try:
        print(f"EXECUTION_FIXTURE_PORT={sock.getsockname()[1]}", flush=True)
        await uvicorn.Server(uvicorn.Config(main.app, lifespan="off", log_level="error")).serve(sockets=[sock])
    finally:
        for control in controls.values():
            control["release"].set()
        sock.close()


if __name__ == "__main__":
    orchestrator = Path(__file__).resolve().parents[2] / "services/orchestrator"
    sys.path.insert(0, str(orchestrator))
    with tempfile.TemporaryDirectory(prefix="yunbao-runner-replay-") as temporary:
        sandbox = Path(temporary)
        os.environ.update({
            "CLUTCH_STORAGE_DIR": temporary,
            "YUNBAO_STORAGE_DIR": temporary,
            "CLUTCH_RUN_HISTORY_DIR": temporary,
            "CLUTCH_USE_KEYCHAIN": "0",
            "YUNBAO_USE_KEYCHAIN": "0",
            "YUNBAO_SIDECAR_TOKEN": "",
            "CLUTCH_WORKSPACES_FILE": str(sandbox / "workspaces.json"),
            "CLUTCH_MODELS_CONFIG": str(sandbox / "models.json"),
            "CLUTCH_TOOLS_CONFIG": str(sandbox / "tools.json"),
            "CLUTCH_AGENTS_DIR": str(sandbox / "agents"),
            "CLUTCH_SKILLS_DIR": str(sandbox / "skills"),
        })
        if "--serve" in sys.argv:
            asyncio.run(serve())
        else:
            print(json.dumps(asyncio.run(produce()), ensure_ascii=False))
