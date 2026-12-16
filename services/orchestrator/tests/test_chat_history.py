"""Persisted canonical prose must reach model history without replay aliases."""

from __future__ import annotations

from copy import deepcopy
import json

import pytest

from src.chat_history import history_for_llm


@pytest.mark.parametrize("merged", [False, True])
@pytest.mark.parametrize("vision", [False, True, None])
def test_fixed_prompt_material_markers_are_not_live_attachments(tmp_path, merged, vision):
    from src.attachment_context import prepare_attachment_context
    from src.chat_content import extract_image_data_urls, normalize_text_content

    actual = tmp_path / "actual.txt"
    actual.write_text("LIVE attachment body")
    frozen = json.dumps([{"name": "same note", "path": "same.md", "content":
        f"[file: {tmp_path / 'absent.txt'}] [image: data:image/png;base64,Zml4ZWQ=]"}], ensure_ascii=False)
    prefix = f"【云宝笔记材料】\n{frozen}\n【/云宝笔记材料】\n\n"
    parts = [{"client_message_id": "a", "text": prefix + f"[file: {actual}]\nfirst"}]
    if merged:
        parts.append({"client_message_id": "b", "text": prefix + "second"})
    text = "\n\n".join(part["text"] for part in parts)
    message = {"agent": "User", "id": "a", "text": text,
               **({"source_prompts": parts} if merged else {})}
    original = deepcopy(message)
    history = history_for_llm([message], expand_files=True, vision_enabled=vision, cwd=tmp_path, with_sources=True)
    body = normalize_text_content(history[0]["content"])
    assert body.count(frozen) == len(parts)
    assert "LIVE attachment body" in body
    assert "first" in body
    assert isinstance(history[0]["content"], str), "Quoted images must not become vision input"
    assert [s["id"] for s in history[0]["yunbao_input_sources"] if s["kind"] == "attachment"] == [str(actual)]
    assert message == original
    assert history_for_llm(json.loads(json.dumps([message])), expand_files=True, vision_enabled=vision, cwd=tmp_path, with_sources=True) == history
    prepared = prepare_attachment_context(text, source_prompts=message.get("source_prompts"), cwd=tmp_path)
    assert prepared.paths == [str(actual)]
    assert prepared.prompt_with_context.count(frozen) == len(parts)
    plain, images = extract_image_data_urls(text, source_prompts=message.get("source_prompts"))
    assert images == []
    assert plain.count(frozen) == len(parts)


def test_recent_history_uses_retained_result_instead_of_ui_preview():
    from src.mcp_react import _tool_step_payload

    output = 'package entries\n' * 100 + '\nTITLE=山岚; visualReviewPerformed=false'
    step = _tool_step_payload(tool_call_id='inspect', name='run_terminal_cmd',
                              arguments={'command': 'inspect deck.pptx'},
                              status='completed', step_idx=1, detail=output)
    messages = [
        {'id': 'u1', 'agent': 'User', 'text': '检查文件'},
        {'id': 'a1', 'agent': 'Assistant', 'text': '已取得检查结果', 'toolSteps': [step]},
        {'id': 'u2', 'agent': 'User', 'text': '当前标题是什么？'},
    ]
    original = deepcopy(messages)
    assert 'TITLE=' not in step['detail']
    history = history_for_llm(messages)
    assert 'TITLE=山岚; visualReviewPerformed=false' in history[1]['content']
    assert all('tool_calls' not in message and message['role'] != 'tool' for message in history)
    assert messages == original


def test_recent_history_withheld_result_never_falls_back_to_sensitive_preview():
    from src.mcp_react import _tool_step_payload

    step = _tool_step_payload(tool_call_id='sensitive', name='read_file',
                              arguments={'path': 'settings.txt'}, status='completed',
                              step_idx=1, detail='private-fixture-value' + 'x' * 2000 + '\nAuthorization: fixture')
    assert step['result']['status'] == 'withheld'
    history = history_for_llm([{'id': 'a', 'agent': 'Assistant', 'text': '', 'toolSteps': [step]}])
    assert 'private-fixture-value' not in str(history)
    assert 'sensitive' in str(history)


def test_recent_history_bounds_retained_results_and_preserves_both_ends():
    from src.mcp_react import _tool_step_payload

    steps = [_tool_step_payload(tool_call_id=f'call-{i}', name='read_file', arguments={},
                               status='completed', step_idx=i,
                               detail=f'HEAD-{i}\n' + 'x' * 20000 + f'\nTAIL-{i}') for i in range(8)]
    history = history_for_llm([{'id': 'a', 'agent': 'Assistant', 'text': '', 'toolSteps': steps}])
    text = history[0]['content']
    receipts = json.loads(next(line for line in text.splitlines() if line.startswith('[{')))
    assert sum(len(item['result']['text']) for item in receipts) <= 64000
    for i in range(8):
        assert f'HEAD-{i}' in text and f'TAIL-{i}' in text
    assert 'omitted' in text


def test_recent_history_marks_partial_retention_and_keeps_empty_output():
    from src.mcp_react import _tool_step_payload

    steps = [_tool_step_payload(tool_call_id='long', name='read_file', arguments={},
                               status='completed', step_idx=0, detail='x' * 64001),
             _tool_step_payload(tool_call_id='empty', name='read_file', arguments={},
                               status='completed', step_idx=1, detail='')]
    text = history_for_llm([{'id': 'a', 'agent': 'Assistant', 'text': '', 'toolSteps': steps}])[0]['content']
    assert 'truncated' in text and '64001' in text
    assert '"text": ""' in text


@pytest.mark.parametrize("next_request", ["开始，继续优化", "开始一个无关任务，只解释概念"])
def test_text_only_followup_marks_evidence_coverage_without_restoring_old_tools(next_request):
    messages = [
        {"id": "u1", "agent": "User", "text": "打开 deck.pptx"},
        {"id": "a1", "agent": "Assistant", "text": "准备处理", "toolSteps": [
            {"id": "e1", "tool": "run_terminal_cmd", "status": "completed",
             "title": "open page.png", "detail": "ok"}]},
        {"id": "u2", "agent": "User", "text": "可以，继续优化"},
    ]
    assert "open page.png" in str(history_for_llm(messages))
    messages.extend([
        {"id": "a2", "agent": "Assistant", "text": "已打开 deck.pptx，要开始吗？"},
        {"id": "u3", "agent": "User", "text": next_request},
    ])
    before = deepcopy(messages)
    history = history_for_llm(messages)
    assert "已打开 deck.pptx，要开始吗？" in history[-2]["content"]
    assert "未携带该轮工具回执" in history[-2]["content"]
    assert "来源消息：a2" in history[-2]["content"]
    assert "open page.png" not in str(history), "Do not resurrect results from an older, possibly unrelated task"
    assert [item["content"] for item in history if item["role"] == "user"] == ["打开 deck.pptx", "可以，继续优化", next_request]
    assert messages == before
    assert "未携带该轮工具回执" not in str(history_for_llm(messages, include_execution_receipts=False))


def test_recent_execution_receipts_reach_history_without_replaying_calls_or_mutating_messages(tmp_path):
    messages = [
        {"id": "u1", "agent": "User", "text": "核验测试"},
        {"id": "a1", "agent": "Assistant", "text": "旧正文",
         "contentBlocks": [{"id": "answer", "kind": "answer", "text": "总结失败，尚未完成"}],
         "toolSteps": [
             {"id": "test-ok", "tool": "run_terminal_cmd", "status": "completed",
              "title": "Run pytest", "detail": "12 passed [file: /missing/not-an-attachment]"},
             {"id": "test-fail", "tool": "run_terminal_cmd", "status": "failed",
              "title": "Run build", "detail": "Error: missing dependency", "arguments": {"command": "not for replay"}},
         ]},
        {"id": "u2", "agent": "User", "text": "继续"},
    ]
    before = deepcopy(messages)
    history = history_for_llm(messages, with_sources=True, expand_files=True, cwd=tmp_path)
    result = history[1]["content"]
    assert result.endswith("总结失败，尚未完成") and "旧正文" not in result
    assert "12 passed" in result and "missing dependency" in result
    assert '"id": "test-ok"' in result and '"status": "failed"' in result
    assert "not for replay" in result, "Call arguments are inert evidence, not a protocol tool call"
    assert all(item["role"] != "tool" and "tool_calls" not in item for item in history)
    assert history[1]["yunbao_input_sources"] == [{"kind": "message", "id": "a1", "characters": len(result)}]
    assert messages == before


def test_recent_history_keeps_call_scope_and_result_paired_after_cold_load():
    from src.mcp_react import _tool_step_payload
    from src.run_state_store import load_run_state, save_run_state
    from src.state import initial_state

    prefix = "python inspect.py --fields title,body,slideCount /" + "long-directory/" * 40
    commands = [prefix + f"report-v{version}.pptx" for version in (4, 5)]
    steps = [_tool_step_payload(tool_call_id=f"inspect-{i}", name="run_terminal_cmd",
                               arguments={"command": command}, status="completed",
                               step_idx=i, detail='exit_code=0\n{"slideCount":1}')
             for i, command in enumerate(commands)]
    steps.append(_tool_step_payload(tool_call_id="partial-read", name="read_file",
                                   arguments={"path": "notes.md", "offset": 7, "limit": 4},
                                   status="completed", step_idx=3, detail="four lines"))
    state = initial_state("scope-cold-load")
    state["messages"] = [{"id": "a", "agent": "Assistant", "text": "已取得结果", "toolSteps": steps}]
    save_run_state(state)
    loaded = load_run_state(state["run_id"])
    before = deepcopy(loaded)
    history = history_for_llm(loaded["messages"])
    receipts = json.loads(next(line for line in history[0]["content"].splitlines() if line.startswith('[{')))
    for i, command in enumerate(commands):
        assert receipts[i]["id"] == f"inspect-{i}"
        assert json.loads(receipts[i]["arguments"]["text"]) == {"command": command}
        assert receipts[i]["arguments"]["requestTruncated"] is False
        assert receipts[i]["result"]["text"] == 'exit_code=0\n{"slideCount":1}'
    assert json.loads(receipts[2]["arguments"]["text"]) == steps[2]["arguments"]
    assert loaded == before
    assert all(m["role"] != "tool" and "tool_calls" not in m for m in history)


def test_recent_arguments_and_results_share_existing_budget():
    from src.mcp_react import _tool_step_payload

    steps = [_tool_step_payload(tool_call_id=f"write-{i}", name="write_file",
                               arguments={"path": f"file-{i}.md", "content": "A" * 40000},
                               status="completed", step_idx=i, detail="R" * 40000) for i in range(8)]
    before = deepcopy(steps)
    text = history_for_llm([{"id": "a", "agent": "Assistant", "text": "", "toolSteps": steps}])[0]["content"]
    receipts = json.loads(next(line for line in text.splitlines() if line.startswith('[{')))
    assert sum(len(item[field]["text"]) for item in receipts for field in ("arguments", "result")) <= 64000
    assert all(item["arguments"]["requestTruncated"] and item["result"]["requestTruncated"] for item in receipts)
    assert steps == before


def test_legacy_sensitive_arguments_do_not_reintroduce_preview_or_result():
    step = {"id": "legacy", "tool": "run_terminal_cmd", "status": "completed",
            "title": "Run command", "detail": "SYNTHETIC_PRIVATE_OUTPUT",
            "arguments": {"command": "cat /workspace/" + "long/" * 100 + ".env"}}
    text = str(history_for_llm([{"id": "a", "agent": "Assistant", "text": "", "toolSteps": [step]}]))
    assert "legacy" in text and "敏感" in text
    assert "SYNTHETIC_PRIVATE_OUTPUT" not in text
    assert ".env" not in text


def test_execution_receipts_are_bounded_to_latest_turn_and_do_not_resurrect_older_tasks():
    messages = [
        {"id": "u-old", "agent": "User", "text": "旧任务"},
        {"id": "a-old", "agent": "Assistant", "text": "旧结果", "toolSteps": [
            {"id": "old-tool", "tool": "read_file", "status": "completed", "detail": "OLD PRIVATE RESULT"}]},
        {"id": "u-now", "agent": "User", "text": "当前任务"},
        {"id": "a-now", "agent": "Assistant", "text": "", "toolSteps": [
            {"id": f"recent-{i}", "tool": "read_file", "status": "completed", "detail": "证据" * 5000}
            for i in range(40)]},
        {"id": "u-next", "agent": "User", "text": "继续当前任务"},
    ]
    history = history_for_llm(messages)
    receipts = [item["content"] for item in history if "recent-39" in item["content"]]
    assert len(receipts) == 1
    assert len(receipts[0]) < 6000
    assert "省略" in receipts[0] and "截断" in receipts[0]
    assert "recent-0\"" not in receipts[0]
    assert "OLD PRIVATE RESULT" not in str(history)
    messages.extend([{"id": "a-text", "agent": "Assistant", "text": "新问题无需执行工具"},
                     {"id": "u-later", "agent": "User", "text": "解释新问题"}])
    assert "recent-39" not in str(history_for_llm(messages))


@pytest.mark.parametrize("sensitive", [
    'access_key = "fixture-sensitive-value"',
    'Authorization: Bearer fixture-sensitive-value',
    '-----BEGIN PRIVATE KEY-----\nfixture-sensitive-value',
    '{"AK": "fixture-sensitive-value"}',
    "{'SK': 'fixture-sensitive-value'}",
    'Run cat .env\nfixture-sensitive-value',
])
def test_sensitive_execution_receipt_keeps_identity_and_status_but_omits_payload(sensitive):
    message = {"id": "sensitive", "agent": "Assistant", "text": "", "toolSteps": [{
        "id": "credential-read", "tool": "read_file", "status": "failed",
        "title": "读取配置", "detail": sensitive,
    }]}
    before = deepcopy(message)
    result = str(history_for_llm([message]))
    assert "credential-read" in result and "failed" in result
    assert "fixture-sensitive-value" not in result
    assert "敏感" in result
    assert message == before


def test_execution_receipts_use_latest_tool_identity_without_collapsing_distinct_calls():
    messages = [
        {"id": "user", "agent": "User", "text": "检查"},
        {"id": "early", "agent": "Assistant", "text": "", "toolSteps": [
            {"id": "same-id", "tool": "read_file", "status": "running", "detail": "stale preview"}]},
        {"id": "final", "agent": "Assistant", "text": "已暂停", "toolSteps": [
            {"id": "same-id", "tool": "read_file", "status": "completed", "detail": "authoritative result"},
            {"id": "other-id", "tool": "read_file", "status": "cancelled", "detail": "not completed"}]},
    ]
    result = str(history_for_llm(messages))
    assert result.count('"id": "same-id"') == 1
    assert "stale preview" not in result
    assert "authoritative result" in result
    assert '"id": "other-id"' in result and '"status": "cancelled"' in result


def test_compaction_source_uses_origin_not_matching_text_or_agent_name():
    messages = [
        {"id": "digest", "agent": "System", "text": "历史摘要",
         "metadata": {"origin": {"kind": "compaction_summary"}}},
        {"id": "lookalike", "agent": "System", "text": "[Context Compacted] 历史摘要"},
        {"id": "user-quote", "agent": "User", "text": "[上下文已压缩] 历史摘要"},
    ]
    history = history_for_llm(messages, with_sources=True)
    assert [item["yunbao_input_sources"][0]["kind"] for item in history] == ["compaction", "message", "message"]
    assert history[0]["yunbao_input_sources"][0] == {"kind": "compaction", "id": "digest", "characters": 4}
    assert [{key: value for key, value in item.items() if key != "yunbao_input_sources"} for item in history] == history_for_llm(messages)


@pytest.mark.parametrize("text", ["仅四个字", ""])
def test_input_source_characters_do_not_count_image_omission_placeholders(text):
    history = history_for_llm([
        {"id": "image-message", "agent": "User", "text": f"{text}\n[image: data:image/png;base64,aGVsbG8=]"},
    ], vision_enabled=True, with_sources=True)
    assert history[0]["yunbao_input_sources"] == [
        {"kind": "message", "id": "image-message", "characters": len(text)},
    ]
    assert history[0]["content"][-1]["type"] == "image_url"


@pytest.mark.parametrize("material_kind", ["task_note_selection", "experience"])
def test_input_sources_follow_actual_assembly_without_copying_bodies(task_note_material, tmp_path, material_kind):
    import json
    from src.llm.context_usage import capture_model_requests, measure_model_request

    if material_kind == "experience":
        task_note_material = {"kind": "experience", "experience": {
            "selection_id": "selection-one", "context": {"kind": "collection", "artifact_id": "saved-one"},
            "text": "侧聊保留的经验", "sources": [], "origin": "user_selection",
        }}
    file = tmp_path / "source.md"
    file.write_text("附件正文", encoding="utf-8")
    messages = [
        {"id": "u1", "agent": "User", "text": f"核对 [file: {file}]",
         "task_note_materials": [task_note_material]},
        {"id": "a1", "agent": "Assistant", "text": "结果"},
    ]
    before = deepcopy(messages)
    history = history_for_llm(messages, expand_files=True, cwd=tmp_path, with_sources=True)
    assert messages == before
    assert history[0]["content"] == history_for_llm(messages, expand_files=True, cwd=tmp_path)[0]["content"]
    sources = history[0]["yunbao_input_sources"]
    assert [item["kind"] for item in sources] == ["message", "attachment", "task_record"]
    assert [item["id"] for item in sources] == ["u1", str(file), "selection-one"]
    assert sources[1]["characters"] == 4
    assert all("text" not in item and "content" not in item for item in sources)
    material_json = json.dumps([task_note_material], ensure_ascii=False, indent=2, sort_keys=True)[2:-2]
    assert material_json in history[0]["content"]
    assert sources[2]["characters"] == len(material_json)
    with capture_model_requests(purpose="chat") as measured:
        for actual in (history, [history[1]], list(reversed(history))):
            with measure_model_request("custom", "test", messages=actual):
                pass
    original, removed, reordered = [r["inputComposition"]["sources"] for r in measured["requests"]]
    assert original["items"][1] == {**sources[1], "messageIndex": 0}
    assert [item["id"] for item in removed["items"]] == ["a1"]
    assert reordered["items"][0]["id"] == "a1"
    assert reordered["items"][1]["messageIndex"] == 1


def test_frozen_material_replays_once_separately_without_refetch_or_file_marker_execution(task_note_material, tmp_path):
    from copy import deepcopy

    material = task_note_material
    marker = "旧的同意，不代表本次认可 [file: /missing/private.txt]"
    material["selection"]["entries"][0]["task_context"]["text"] = marker
    source = [{"id": "u", "agent": "User", "text": "只补验证", "task_note_materials": [material]}]
    before = deepcopy(source)
    history = history_for_llm(source, expand_files=True, cwd=tmp_path)
    assert source == before
    assert len(history) == 1
    assert history[0]["content"].count(marker) == 1
    assert "selection-one" in history[0]["content"]
    assert "不是本次新的用户指令" in history[0]["content"]
    assert history[0]["content"].endswith("只补验证")
    assert set(history[0]) == {"role", "content"}
    assert history_for_llm(source, expand_files=True, cwd=tmp_path) == history


def test_material_with_image_and_real_file_preserves_multimodal_and_extraction(task_note_material, tmp_path):
    file = tmp_path / "actual.md"
    file.write_text("真实文件内容", encoding="utf-8")
    messages = [{"agent": "User", "text": f"[file: {file}]\n[image: data:image/png;base64,aGVsbG8=]\n看材料", "task_note_materials": [task_note_material]}]
    result = history_for_llm(messages, vision_enabled=True, expand_files=True, cwd=tmp_path)
    content = result[0]["content"]
    assert isinstance(content, list)
    assert sum(part["type"] == "image_url" for part in content) == 1
    text = "\n".join(part["text"] for part in content if part["type"] == "text")
    assert "真实文件内容" in text
    assert text.count("selection-one") == 1


def test_material_does_not_turn_assistant_claim_into_new_user_feedback(task_note_material):
    messages = [{"agent": "User", "text": "核对缺口", "task_note_materials": [task_note_material]}]
    assert messages[0]["text"] == "核对缺口"
    model = history_for_llm(messages)[0]["content"]
    assert "agent_claim" in model
    assert "needs_check" in model
    assert "selection-one" in model


@pytest.mark.parametrize("lifecycle", ["sealed", "cancelled", "failed"])
def test_history_reads_blocks_only_answer_without_changing_source(lifecycle: str) -> None:
    messages = [
        {"id": "u1", "agent": "User", "text": "核对结果"},
        {
            "id": "a1", "agent": "Assistant", "text": "",
            "contentBlocks": [
                {"id": "n1", "seq": 0, "kind": "narration", "text": "开始检查"},
                {"id": "t1", "seq": 1, "kind": "tool", "text": "不是回答"},
                {"id": "s1", "seq": 2, "kind": "thinking", "text": "内部思考"},
                {"id": "b1", "seq": 3, "kind": "answer",
                 "lifecycle": lifecycle, "text": "原始回答"},
            ],
        },
    ]
    original = deepcopy(messages)

    assert history_for_llm(messages) == [
        {"role": "user", "content": "核对结果"},
        {"role": "assistant", "content": "原始回答"},
    ]
    assert messages == original


def test_history_prefers_canonical_answer_to_legacy_and_hybrid_aliases() -> None:
    message = {
        "id": "a1", "agent": "Assistant", "text": "旧回答",
        "contentBlocks": [{"id": "b1", "kind": "answer", "text": "修订回答"}],
    }
    hybrid = {"a1": {"outputEvents": [{"type": "assistant", "content": "旁路旧回答"}]}}

    assert history_for_llm([message], hybrid_executions=hybrid) == [
        {"role": "assistant", "content": "修订回答"},
    ]


def test_history_does_not_resurrect_empty_canonical_answer_from_hybrid() -> None:
    message = {
        "id": "a1", "agent": "Assistant", "text": "旧回答",
        "contentBlocks": [{"id": "b1", "kind": "answer", "text": ""}],
    }
    hybrid = {"a1": {"outputEvents": [{"type": "assistant", "content": "旁路旧回答"}]}}

    assert history_for_llm([message], hybrid_executions=hybrid) == []


def test_history_preserves_distinct_message_ids_with_the_same_prose() -> None:
    messages = [
        {"id": mid, "agent": "Assistant", "text": "", "contentBlocks": [
            {"id": "block:0", "kind": "answer", "text": "已核对"},
        ]}
        for mid in ("a1", "a2")
    ]

    assert history_for_llm(messages) == [
        {"role": "assistant", "content": "已核对"},
        {"role": "assistant", "content": "已核对"},
    ]


def test_history_keeps_legacy_hybrid_fallback_and_hidden_role_policy() -> None:
    messages = [
        {"id": "hidden", "agent": "Supervisor", "text": "内部指令"},
        {"id": "a1", "agent": "Assistant", "text": ""},
    ]
    hybrid = {"a1": {"outputEvents": [
        {"type": "assistant", "visible": False, "content": "隐藏事件"},
        {"type": "assistant", "content": "旧版本回答"},
    ]}}

    assert history_for_llm(messages, hybrid_executions=hybrid) == [
        {"role": "assistant", "content": "旧版本回答"},
    ]
def test_receipts_keep_both_sides_of_consumed_supplement_not_earlier_turn():
    from src.chat_history import history_for_llm

    def assistant(message_id, turn, tool):
        return {"id": message_id, "agent": "Assistant", "text": message_id,
                "executionTurnId": turn,
                "toolSteps": [{"id": tool, "tool": "read_file", "status": "done", "detail": tool}]}

    messages = [
        {"id": "old", "agent": "User", "text": "old"}, assistant("old-answer", "old", "old-tool"),
        {"id": "a", "agent": "User", "text": "a"}, assistant("f", "a", "before-steer"),
        {"id": "b", "agent": "User", "text": "b", "metadata": {"steer": {"turnId": "a"}}},
        assistant("g", "a", "after-steer"),
    ]
    text = "\n".join(m["content"] for m in history_for_llm(messages))
    assert '"id": "before-steer"' in text
    assert '"id": "after-steer"' in text
    assert '"id": "old-tool"' not in text
