"""Example questions are presentation metadata, never accepted role instructions."""
import pytest

from src.agent_storage import get_agent_by_id, get_builtin_agent, resolve_expert_snapshot, save_agent
from test_pragma_task_host import bindings
from test_pragma_projects import native_project, create_native_fixture


def test_saved_questions_round_trip_and_copy_without_entering_role_snapshot(bindings):
    role = get_agent_by_id("member")
    questions = ["请先核对原始材料，列出证据缺口。", "怎样验证这份报告？"]
    saved = save_agent({**role, "examplePrompts": questions}, role)
    assert get_agent_by_id(role["id"])["examplePrompts"] == questions
    assert save_agent({**saved, "id": "copy"}, None)["examplePrompts"] == questions
    accepted = resolve_expert_snapshot(role["id"], execution_agent=get_builtin_agent())
    assert "examplePrompts" not in accepted
    assert accepted["markdownDoc"] == role["markdownDoc"]


@pytest.mark.parametrize("value", ["not-a-list", [12], ["   "], ["x" * 501], ["a"] * 4])
def test_invalid_questions_do_not_modify_saved_role(bindings, value):
    role = get_agent_by_id("member")
    with pytest.raises(ValueError):
        save_agent({**role, "examplePrompts": value}, role)
    assert get_agent_by_id(role["id"]) == role


def test_generated_questions_are_reviewable_and_bounded():
    from src.routes.agent_manager import _parse_expert_advice
    import json
    draft = {"name": "云宝核查专家", "description": "核查事实", "markdownDoc": "原角色",
             "skills": [], "skillUsage": {}, "tags": [], "examplePrompts": ["核对这份材料"]}
    assert _parse_expert_advice(json.dumps({"draft": draft}), set())["draft"]["examplePrompts"] == draft["examplePrompts"]
    with pytest.raises(ValueError):
        _parse_expert_advice(json.dumps({"draft": {**draft, "examplePrompts": [""]}}), set())


async def test_native_questions_round_trip_separate_from_instructions(native_project):
    from src.pragma_projects import team_library, project_expert_binding
    questions = ["核对原始资料，列出证据缺口。"]
    native = await create_native_fixture(native_project, example_prompts=questions)
    expert = (await team_library(native["snapshot"]))["experts"][0]
    assert expert["examplePrompts"] == questions
    role = project_expert_binding(native["snapshot"], expert["id"])["role"]
    assert "examplePrompts" not in role
    assert questions[0] not in role["markdownDoc"]


async def test_native_authoring_rejects_invalid_example_before_commit(native_project):
    with pytest.raises(AssertionError, match="invalid"):
        await create_native_fixture(native_project, example_prompts=[""])
