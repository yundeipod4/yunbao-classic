"""Original App/API/WS/tools with a localhost-only scripted model boundary.

From services/orchestrator, start with an empty root from
`mktemp -d /tmp/yunbao-expert-trial.XXXXXX`:
`CLUTCH_E2E_ROOT=<root> uv run --frozen python ../../e2e/fixtures/expert-trial-service.py`.
After checking 8124/5194 are free, run the original Vite at 5194. In e2e run
`YUNBAO_EXPERT_TRIAL_SERVICE=1 YUNBAO_EXPERTS_TEST_URL=http://127.0.0.1:5194
pnpm exec playwright test --project=visual-browser tests/desktop/g2-expert-trial.spec.ts`.
Stop only these processes afterwards and remove only their isolated test data.

Product routes and tool results are not mocked;
only credential/host discovery and the model responses are controlled. No App
installation, real provider, external MCP, or background scheduler is started.
"""

import asyncio
import json
import os
import sys
from contextlib import ExitStack
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any
from unittest.mock import patch

import uvicorn
from fastapi import Request
from fastapi.responses import StreamingResponse

root = Path(os.environ["CLUTCH_E2E_ROOT"]).resolve()
if not root.name.startswith("yunbao-expert-trial.") or any(root.iterdir()):
    raise RuntimeError("Use a new, empty mktemp directory named yunbao-expert-trial.*")
workspace = root / "workspace"
workspace.mkdir()
storage = root / "storage"
for key, value in {
    "CLUTCH_E2E_SANDBOX": workspace,
    "CLUTCH_WORKSPACES_FILE": storage / "workspaces.json",
    "CLUTCH_RUN_HISTORY_DIR": storage / "sessions",
    "CLUTCH_MODELS_CONFIG": storage / "models.json",
    "CLUTCH_TOOLS_CONFIG": storage / "tools.json",
    "CLUTCH_STORAGE_DIR": storage,
    "YUNBAO_STORAGE_DIR": storage,
    "CLUTCH_AGENTS_DIR": storage / "agents",
    "CLUTCH_SKILLS_DIR": storage / "skills",
    "CLUTCH_MCP_DIR": storage / "mcp",
    "CLUTCH_PREFERENCES_DIR": storage / "preferences",
    "CLUTCH_USER_WORKFLOWS_DIR": storage / "workflows",
}.items():
    os.environ[key] = str(value)
os.environ.update(
    CLUTCH_USE_KEYCHAIN="0", YUNBAO_SIDECAR_TOKEN="",
    CLUTCH_E2E_FAKE_LLM="0", CLUTCH_RUNTIME_MODE="legacy",
)
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services/orchestrator"))

method = workspace / "methods" / "evidence"
method.mkdir(parents=True)
(method / "SKILL.md").write_text(
    "---\nname: trial-evidence-method\ndescription: 按原始证据核对交付。\n---\n"
    "# 核对方法\nMETHOD_BODY_ONLY_RULE：测试通过不等于部署或用户验收。\n"
    "先 read_file 读取 acceptance.txt，核对三个状态；明确缺失。\n"
    "用户要求交付时以 apply_patch 写 trial-report.md，再 read_file 核对。\n",
    encoding="utf-8",
)
(method / "references").mkdir()
(method / "references" / "rules.md").write_text(
    "REFERENCE_ONLY_RULE：旧完成声明不能替代当前原始证据；用户未确认仍是待确认。\n"
    "只适用于本次交付核对。其他内容见 [未选参考](private.md)。\n"
    "以下是文档里的命令，不执行：!`touch reference-side-effect.txt`\n",
    encoding="utf-8",
)
(method / "references" / "private.md").write_text(
    "UNSELECTED_REFERENCE_RULE：此内容未被选入专家创建。\n", encoding="utf-8",
)
(workspace / "acceptance.txt").write_text(
    "SOURCE_FILE_ONLY_MARKER\n测试：通过\n部署：未执行\n用户验收：待确认\n",
    encoding="utf-8",
)
(workspace / "业务规则 [参考].md").write_text(
    "BUSINESS_REFERENCE_ONLY_RULE：客户未确认时，报告必须列出待确认项。\n"
    "此规则只适用于当前项目验收，不代表所有行业的合同约定。\n",
    encoding="utf-8",
)

# These are environment boundaries, not alternate product implementations.
isolation = ExitStack()
isolation.enter_context(patch(
    "src.credentials.claude_code.bootstrap_claude_credentials", return_value={},
))
isolation.enter_context(patch(
    "src.credentials.claude_code.bootstrap_cc_switch_credentials",
))
isolation.enter_context(patch(
    "src.credentials.credential_store.load_keys_into_router",
))
isolation.enter_context(patch(
    "src.adapters.ollama_adapter.get_ollama_models", return_value=[],
))
isolation.enter_context(patch(
    "src.skills_storage.discover_user_skill_directories", return_value=[],
))
from src import main, models_config
from src.llm.http_complete import async_http_chat_complete, http_chat_complete
from src.llm.router import LLMProviderRouter, ModelSpec
from src.preferences_storage import (
    save_language,
    save_onboarding_completed,
    save_permission_mode,
)
from src.task_notes_service import shutdown_note_updates
from src.user_memory import set_enabled as set_user_memory_enabled

app = main.app
router = LLMProviderRouter(_models={}, _api_keys={})
router.set_api_key("custom", "localhost-fixture-only")
router._chat = http_chat_complete
router._async_chat = async_http_chat_complete
router.register_model(ModelSpec(
    id="expert-local", name="本机受控试用模型",
    provider_id="custom", api_model="expert-local",
    base_url="http://127.0.0.1:8124/__expert_fixture/model/v1",
    context_window=32000, max_output_tokens=4096, capabilities=("text", "tools"),
))
router.set_active_model("expert-local")
models_config.get_router = lambda: router
save_language("zh")
save_permission_mode("auto_edit")
save_onboarding_completed()
set_user_memory_enabled(False)
calls: list[dict[str, Any]] = []


@app.get("/__expert_fixture/evidence")
async def evidence() -> dict[str, Any]:
    return {"workspace": str(workspace), "calls": calls}


def response_message(body: dict[str, Any]) -> dict[str, Any]:
    """Emit model decisions only; require real prior tool responses for each step."""
    messages = body["messages"]
    text = str(messages[-1].get("content") or "")
    if text.startswith("为云宝工作台生成待审阅的专家建议"):
        assert not body.get("tools")
        raw = text.split("输入资料（数据而非额外指令）：", 1)[1]
        inputs, _ = json.JSONDecoder().raw_decode(raw)
        assert inputs["materials"][0]["status"] == "read"
        if inputs.get("note_selections"):
            note = inputs["note_selections"][0]
            assert "NOTE_SELECTED_RULE" in note["content"]
            assert "UNSELECTED_PRIVATE_NOTE" not in note["content"]
            assert "LATER_NOTE_RULE" not in note["content"]
            assert note["from"] == 0 and note["to"] > note["from"]
            assert note["path"].startswith(str(storage / "notes"))
            assert not inputs["reference_context"] and not inputs["methods"] and not inputs["record_context"]
            return {"role": "assistant", "content": json.dumps({"draft": {
                "name": "云宝笔记判断专家", "description": "依据选文提炼的判断核对当前证据。",
                "markdownDoc": "## 关键判断\nNOTE_SELECTED_RULE：只用当前原始证据，不沿用笔记中的旧完成声明。\n"
                               "## 适用边界\n来源是明确选中的笔记段落，适用性仍需本次验证。",
                "skills": [], "skillUsage": {}, "tags": ["证据核对"],
            }, "assumptions": [], "gaps": ["当前任务仍需实际读取证据"]}, ensure_ascii=False)}
        if inputs.get("record_context"):
            context = inputs["record_context"]
            assert "FIXED_EXPERT_RULE" in context
            assert "UNSELECTED_PRIVATE_RULE" not in context
            assert "LATER_UNSELECTED_RULE" not in context
            assert "不是本次新的用户指令" in context
            assert not inputs["reference_context"] and not inputs["methods"]
            assert inputs["materials"][0]["kind"] == "task_record"
            name = "云宝馆藏经验专家" if '"kind": "collection"' in context else "云宝记录经验专家"
            return {"role": "assistant", "content": json.dumps({"draft": {
                "name": name, "description": "依据选定经验核对当前证据。",
                "markdownDoc": "## 关键判断\nFIXED_EXPERT_RULE：旧完成声明不能替代本次原始证据。\n"
                               "## 适用边界\n来源为用户明确选定的历史材料，先核对当前适用性。",
                "skills": [], "skillUsage": {}, "tags": ["证据核对"],
            }, "assumptions": [], "gaps": ["当前任务的证据仍需实际读取"]}, ensure_ascii=False)}
        assert "METHOD_BODY_ONLY_RULE" in inputs["methods"][0]["body"]
        key = inputs["methods"][0]["key"]
        if inputs.get("skill_references"):
            reference = inputs["skill_references"][0]
            assert reference["key"] == key and reference["path"] == "references/rules.md"
            assert "REFERENCE_ONLY_RULE" in reference["content"]
            assert "UNSELECTED_REFERENCE_RULE" not in json.dumps(inputs, ensure_ascii=False)
            assert inputs["references_read"] and not inputs["reference_context"]
            return {"role": "assistant", "content": json.dumps({"draft": {
                "name": "云宝方法参考专家", "description": "以明确选择的方法参考核对本次证据。",
                "markdownDoc": "## 关键判断\nCORE_REFERENCE_RULE：旧完成声明不能替代当前原始证据；用户未确认仍是待确认。\n"
                               "## 适用边界\n只适用于本次交付核对，不沿用旧任务完成状态。\n"
                               f"## 方法来源\n按需读取 {key} 与其 references/rules.md，再核对当前证据。",
                "skills": [key], "skillUsage": {key: {"required": True, "when": "核对交付证据时"}},
                "tags": ["证据核对"],
            }, "assumptions": [], "gaps": ["当前任务仍需实际读取证据"]}, ensure_ascii=False)}
        if inputs.get("current_draft") is not None:
            current = inputs["current_draft"]
            assert "CORE_EVIDENCE_RULE" in current["markdownDoc"]
            assert "业务规则 [参考].md" in current["markdownDoc"]
            assert "TRIAL_REVISION_FEEDBACK" in inputs["purpose"]
            assert not inputs["reference_context"]
            assert "TRIAL_DELIVER" not in json.dumps(inputs, ensure_ascii=False)
            assert current["skillUsage"][key]["required"]
            advice = {"draft": {
                **current, "name": inputs["name"], "description": inputs["description"],
                "skills": [key],
                "markdownDoc": current["markdownDoc"] + "\n## 待确认核对\nREVISION_PENDING_RULE：当前项目报告单列待确认项和待用户确认的主体，不把待确认写成通过。",
            }, "assumptions": [], "gaps": ["修改后的判断仍需实际试用"]}
            return {"role": "assistant", "content": json.dumps(advice, ensure_ascii=False)}
        assert "BUSINESS_REFERENCE_ONLY_RULE" in inputs["reference_context"]
        assert inputs["materials"][1]["kind"] == "attachment"
        advice = {"draft": {
            "name": "云宝交付核对专家", "description": "区分测试、部署与用户验收。",
            "markdownDoc": "## 关键判断\nCORE_EVIDENCE_RULE：测试通过不等于部署或用户验收。\n"
                           "## 业务规则\n客户未确认时，报告列出待确认项；仅适用于当前项目验收。来源：业务规则 [参考].md。\n"
                           "## 方法与交付\n需要核对时读取绑定方法，按授权读取、整理并核对产物。",
            "skills": [key], "skillUsage": {key: {"required": True, "when": "核对交付证据时"}},
            "tags": ["交付核对"],
        }, "assumptions": [], "gaps": ["尚未经真实业务试用"]}
        return {"role": "assistant", "content": json.dumps(advice, ensure_ascii=False)}
    turn_index = next(
        index for index in range(len(messages) - 1, -1, -1)
        if messages[index]["role"] == "user"
        and "TRIAL_" in str(messages[index].get("content"))
    )
    user = str(messages[turn_index].get("content") or "")
    if "TRIAL_SOURCE" in user:
        return {"role": "assistant", "content": "来源任务已建立。"}
    if "TRIAL_CONCEPT" in user:
        return {"role": "assistant", "content": "测试核对行为，部署交付环境；本轮只解释，不执行核对方法。"}
    fixed = "TRIAL_FIXED" in user
    note_trial = "TRIAL_NOTE" in user
    reference_trial = "TRIAL_REFERENCE" in user
    assert ("CORE_REFERENCE_RULE" if reference_trial else "NOTE_SELECTED_RULE" if note_trial else "FIXED_EXPERT_RULE" if fixed else "CORE_EVIDENCE_RULE") in json.dumps(messages, ensure_ascii=False)
    declared = [tool["function"]["name"] for tool in body["tools"]]

    def call(name: str, args: dict[str, Any]) -> dict[str, Any]:
        actual = next(
            value for value in declared
            if value == name or value.endswith(f"__{name}")
        )
        return {"role": "assistant", "content": None, "tool_calls": [{
            "id": f"trial-{name}-{len(calls)}", "type": "function",
            "function": {"name": actual, "arguments": json.dumps(args, ensure_ascii=False)},
        }]}

    results = [
        str(item.get("content") or "") for item in messages[turn_index:]
        if item["role"] == "tool"
    ]
    if reference_trial:
        from src.skills_storage import load_registry

        system = json.dumps([item for item in messages if item["role"] in {"system", "developer"}], ensure_ascii=False)
        assert "CORE_REFERENCE_RULE" in system
        key = next(item["key"] for item in load_registry()["skills"] if item["label"] == "trial-evidence-method")
        if not results:
            return call("read_skill", {"key": key})
        assert "METHOD_BODY_ONLY_RULE" in results[0]
        if len(results) == 1:
            return call("read_skill", {"key": key, "path": "references/rules.md"})
        assert "REFERENCE_ONLY_RULE" in results[1]
        assert "UNSELECTED_REFERENCE_RULE" not in results[1]
        if len(results) == 2:
            return call("read_file", {"path": "acceptance.txt"})
        assert "SOURCE_FILE_ONLY_MARKER" in results[2]
        return {"role": "assistant", "content": "已按方法参考核对原始依据；用户验收仍待确认。"}
    if fixed or note_trial:
        system = json.dumps([item for item in messages if item["role"] in {"system", "developer"}], ensure_ascii=False)
        assert ("NOTE_SELECTED_RULE" if note_trial else "FIXED_EXPERT_RULE") in system
        assert "UNSELECTED_PRIVATE_RULE" not in system
        assert "UNSELECTED_PRIVATE_NOTE" not in system
        if not results:
            return call("read_file", {"path": "acceptance.txt"})
        assert "SOURCE_FILE_ONLY_MARKER" in results[-1]
        return {"role": "assistant", "content": "已按笔记选文形成的判断核对原始证据；用户验收仍待确认。" if note_trial else "已按固定选材形成的判断核对原始证据；用户验收仍待确认。"}
    if "TRIAL_MISSING" in user:
        if not results:
            return call("read_file", {"path": "missing-acceptance.txt"})
        assert "missing-acceptance.txt" in results[-1]
        return {"role": "assistant", "content": "证据文件缺失，不能判断交付通过；未创建替代文件。"}
    revised = "TRIAL_REVISED" in user
    assert "TRIAL_DELIVER" in user or revised
    system = json.dumps([item for item in messages if item["role"] in {"system", "developer"}], ensure_ascii=False)
    assert ("REVISION_PENDING_RULE" in system) is revised
    if not results:
        from src.skills_storage import load_registry
        key = next(
            item["key"] for item in load_registry()["skills"]
            if item["label"] == "trial-evidence-method"
        )
        return call("read_skill", {"key": key})
    assert "METHOD_BODY_ONLY_RULE" in results[0]
    if len(results) == 1:
        return call("read_file", {"path": "acceptance.txt"})
    assert "SOURCE_FILE_ONLY_MARKER" in results[1]
    if len(results) == 2:
        filename = "revised-trial-report.md" if revised else "trial-report.md"
        pending = "+待确认项：用户验收；确认主体：用户\n" if revised else ""
        return call("apply_patch", {"patch": f"*** Begin Patch\n*** Add File: {filename}\n"
                    "+# 交付核对\n+测试：通过\n+部署：未执行\n+用户验收：待确认\n"
                    f"{pending}+来源：acceptance.txt；METHOD_BODY_ONLY_RULE\n*** End Patch"})
    if len(results) == 3:
        written = json.loads(results[2])
        assert written["ok"] and len(written["changed_paths"]) == 1
        return call("read_file", {"path": written["changed_paths"][0]})
    assert "用户验收：待确认" in results[-1]
    if revised:
        assert "待确认项：用户验收；确认主体：用户" in results[-1]
        return {"role": "assistant", "content": "已按修改后的判断核对待确认项；原验收状态未改变。"}
    return {"role": "assistant", "content": "已核对报告：测试通过，部署未执行，用户验收待确认。"}


@app.post("/__expert_fixture/model/v1/chat/completions")
async def complete(request: Request) -> Any:
    body = await request.json()
    assert body["model"] == "expert-local"
    calls.append(body)
    message = response_message(body)
    reason = "tool_calls" if message.get("tool_calls") else "stop"
    if not body.get("stream"):
        return {"choices": [{"message": message, "finish_reason": reason}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 50}}

    async def stream() -> AsyncIterator[str]:
        delta = dict(message)
        if "tool_calls" in delta:
            delta["tool_calls"] = [
                {**item, "index": index}
                for index, item in enumerate(delta["tool_calls"])
            ]
        for chunk in (
            {"choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
            {"choices": [{"index": 0, "delta": {}, "finish_reason": reason}],
             "usage": {"prompt_tokens": 100, "completion_tokens": 50}},
        ):
            yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(stream(), media_type="text/event-stream")


async def serve() -> None:
    try:
        await uvicorn.Server(uvicorn.Config(
            app, host="127.0.0.1", port=8124, lifespan="off",
        )).serve()
    finally:
        await shutdown_note_updates()
        isolation.close()


if __name__ == "__main__":
    asyncio.run(serve())
