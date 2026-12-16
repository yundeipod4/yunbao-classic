"""A production follow-up links original evidence, not an artifact status store."""

from copy import deepcopy

import pytest

from src import task_notes_store as store
from src.task_notes import TaskNoteError, TaskNotesDocument
from test_task_note_experience_uses import apply, use_case
from test_task_notes_service import statement


def product_case(stages=("generated",)):
    document, source, material, candidate = use_case()
    material["use"]["purpose"] = "make"
    update = candidate["updates"][0]
    review = update["reviews"][0]
    use = review["experience_use"]
    use["purpose"] = "make"
    product = {"path": "tools/check.py", "generated_evidence_ids": [],
               "tested_evidence_ids": [], "loaded_evidence_ids": []}
    update["evidence"] = []
    output = {"generated": "已生成 tools/check.py", "tested": "tools/check.py：3 项测试通过",
              "loaded": "当前任务已从 tools/check.py 加载检查"}
    for stage in stages:
        source["messages"].append({"id": stage, "agent": "Assistant", "turnId": stage,
                                   "text": "加工进展", "toolSteps": [{"id": stage, "tool": "Bash",
                                   "status": "completed", "detail": output[stage]}]})
        refs = [{"key": {"kind": "tool", "run_id": "run-a", "turn_id": stage, "tool_id": stage},
                 "excerpt": output[stage]}]
        proof = {**statement(output[stage], sources=refs), "id": stage, "kind": "tool_result",
                 "scope": f"tools/check.py · {stage}", "outcome": "passed"}
        update["evidence"].append(proof)
        review["evidence_ids"].append(stage)
        review["sources"].extend(refs)
        product[f"{stage}_evidence_ids"].append(stage)
    use["action"] = statement("实际加工已有执行依据", sources=update["evidence"][0]["sources"])
    use["products"] = [product]
    return document, source, material, candidate


def test_generated_file_does_not_imply_test_loaded_or_effective():
    document, source, _, candidate = product_case()
    original = document.model_dump_json()
    result = apply(document, source, candidate)
    use = result.entries[0].reviews[-1].experience_use
    assert use.products[0].path == "tools/check.py"
    assert use.products[0].generated_evidence_ids == ["generated"]
    assert use.products[0].tested_evidence_ids == use.products[0].loaded_evidence_ids == []
    assert use.outcome == "unknown" and result.entries[0].reviews[-1].state == "needs_check"
    assert document.model_dump_json() == original
    assert TaskNotesDocument.model_validate_json(result.model_dump_json()) == result


def test_distinct_stage_excerpts_do_not_require_extra_tool_invocations():
    document, source, _, candidate = product_case(("generated", "tested", "loaded"))
    update = candidate["updates"][0]
    source["messages"] = [item for item in source["messages"] if item["id"] not in {"tested", "loaded"}]
    source["messages"][-1]["toolSteps"][0]["detail"] = "\n".join(proof["text"] for proof in update["evidence"])
    for proof in update["evidence"]:
        for ref in proof["sources"]:
            ref["key"].update(turn_id="generated", tool_id="generated")
    for ref in update["reviews"][0]["sources"]:
        if ref["key"]["kind"] == "tool":
            ref["key"].update(turn_id="generated", tool_id="generated")
    result = apply(document, source, candidate)
    assert result.entries[0].reviews[-1].experience_use.products[0].loaded_evidence_ids == ["loaded"]


def test_explicit_human_verification_can_confirm_generation():
    document, source, _, candidate = product_case()
    update = candidate["updates"][0]
    proof = update["evidence"][0]
    source["messages"][-1] = {"id": "generated", "agent": "User", "text": proof["text"]}
    proof["kind"] = "human_check"
    proof["sources"] = [{"key": {"kind": "message", "run_id": "run-a", "message_id": "generated"},
                         "excerpt": proof["text"]}]
    review = update["reviews"][0]
    review["sources"] = [review["sources"][0], *proof["sources"]]
    review["experience_use"]["action"] = statement("用户已核验生成文件", sources=proof["sources"])
    result = apply(document, source, candidate)
    assert result.entries[0].evidence[0].kind == "human_check"
    assert result.entries[0].reviews[-1].experience_use.products[0].tested_evidence_ids == []


def test_independent_stages_survive_compression_without_rewriting_fixed_identity():
    document, source, material, candidate = product_case(("generated", "tested", "loaded"))
    result = apply(document, source, candidate)
    restored = TaskNotesDocument.model_validate_json(result.model_dump_json())
    use = restored.entries[0].reviews[-1].experience_use
    assert use.reference.model_dump() == material["experience"]["reference"]
    assert use.reference.revision == 7
    assert use.products[0].tested_evidence_ids == ["tested"]
    assert use.products[0].loaded_evidence_ids == ["loaded"]
    assert use.outcome == "unknown"  # Loading is not a scoped effectiveness check.
    store.save(document, None, 0)
    store.save(restored, document.id, document.revision)
    assert store.load(restored.run_id) == restored


@pytest.mark.parametrize("stage", ["generated", "tested", "loaded"])
@pytest.mark.parametrize("outcome", ["failed", "cancelled", "unknown"])
def test_unsuccessful_stage_remains_evidence_not_success(stage, outcome):
    stages = ("generated",) if stage == "generated" else ("generated", stage)
    document, source, _, candidate = product_case(stages)
    proof = next(item for item in candidate["updates"][0]["evidence"] if item["id"] == stage)
    proof["outcome"] = outcome
    if outcome != "unknown":
        source["messages"][-1]["toolSteps"][0]["status"] = outcome
    result = apply(document, source, candidate)
    assert next(item for item in result.entries[0].evidence if item.id == stage).outcome == outcome
    assert result.entries[0].reviews[-1].experience_use.outcome == "unknown"


@pytest.mark.parametrize("damage", ["claim", "old", "missing", "not_in_review", "reused",
                                    "cloned", "invented_path", "reference", "no_generation", "report"])
def test_invalid_product_evidence_is_not_saved(damage):
    document, source, material, candidate = product_case(("generated", "tested"))
    before = document.model_dump_json()
    update = candidate["updates"][0]
    review = update["reviews"][0]
    product = review["experience_use"]["products"][0]
    generated, tested = update["evidence"]
    if damage == "claim":
        tested.update(kind="agent_claim", outcome="reported", sources=statement("修好了", "m2")["sources"])
    elif damage == "old":
        old_message = source["messages"].pop()
        source["messages"].insert(0, old_message)
    elif damage == "missing":
        product["tested_evidence_ids"] = ["absent"]
    elif damage == "not_in_review":
        review["evidence_ids"].remove("tested")
    elif damage == "reused":
        product["tested_evidence_ids"] = ["generated"]
    elif damage == "cloned":
        tested["sources"] = deepcopy(generated["sources"])
    elif damage == "invented_path":
        product["path"] = "tools/invented.py"
    elif damage == "reference":
        material["use"]["purpose"] = review["experience_use"]["purpose"] = "reference"
    elif damage == "no_generation":
        product["generated_evidence_ids"] = []
    elif damage == "report":
        source["messages"][-1]["toolSteps"][0]["tool"] = "submit_verification_report"
    with pytest.raises(TaskNoteError):
        apply(document, source, candidate)
    assert document.model_dump_json() == before


def test_later_test_appends_a_review_without_upgrading_original_generation():
    document, source, _, candidate = product_case()
    generated = apply(document, source, candidate)
    prior = generated.entries[0].reviews[-1].model_dump_json()
    _, source, _, tested_candidate = product_case(("generated", "tested"))
    tested_candidate["updates"][0]["entry_id"] = generated.entries[0].id
    tested_candidate["updates"][0]["evidence"] = tested_candidate["updates"][0]["evidence"][1:]
    result = apply(generated, source, tested_candidate)
    assert result.entries[0].reviews[-2].model_dump_json() == prior
    assert result.entries[0].reviews[-1].experience_use.products[0].tested_evidence_ids == ["tested"]


def test_legacy_use_has_no_product_fields_in_persisted_shape():
    document, source, _, candidate = use_case()
    result = apply(document, source, candidate)
    use = result.entries[0].reviews[-1].experience_use
    assert use.products == []
    assert "products" not in use.model_dump()


def test_verified_generation_can_be_reused_after_its_original_message_is_compressed():
    document, source, _, candidate = product_case()
    generated = apply(document, source, candidate)
    _, source, _, candidate = product_case(("generated", "tested"))
    update = candidate["updates"][0]
    update["entry_id"] = generated.entries[0].id
    update["evidence"] = update["evidence"][1:]
    review = update["reviews"][0]
    review["sources"] = [ref for ref in review["sources"] if ref["key"].get("tool_id") != "generated"]
    review["experience_use"]["action"] = statement("本次测试已有实际结果", sources=update["evidence"][0]["sources"])
    source["messages"] = [item for item in source["messages"] if item["id"] != "generated"]
    result = apply(generated, source, candidate)
    assert result.entries[0].reviews[-1].experience_use.products[0].generated_evidence_ids == ["generated"]
    assert result.entries[0].reviews[-1].experience_use.products[0].tested_evidence_ids == ["tested"]
    # Missing source does not authorize moving a checked generation into loading.
    product = review["experience_use"]["products"][0]
    product.update(generated_evidence_ids=["tested"], tested_evidence_ids=[], loaded_evidence_ids=["generated"])
    with pytest.raises(TaskNoteError):
        apply(generated, source, candidate)


@pytest.mark.parametrize("keep_original_sources", [True, False])
def test_rewritten_path_does_not_inherit_the_previous_generation_checks(keep_original_sources):
    document, source, _, candidate = product_case(("generated", "tested", "loaded"))
    saved = apply(document, source, candidate)
    update = candidate["updates"][0]
    update["entry_id"] = saved.entries[0].id
    output = "已重新生成 tools/check.py"
    refs = [{"key": {"kind": "tool", "run_id": "run-a", "turn_id": "regenerated", "tool_id": "regenerated"},
             "excerpt": output}]
    source["messages"].append({"id": "regenerated", "agent": "Assistant", "turnId": "regenerated",
                               "text": "修改后重新生成", "toolSteps": [{"id": "regenerated", "tool": "Bash",
                               "status": "completed", "detail": output}]})
    update["evidence"] = [{**statement(output, sources=refs), "id": "regenerated", "kind": "tool_result",
                            "scope": "tools/check.py 新生成", "outcome": "passed"}]
    review = update["reviews"][0]
    review["sources"] = [review["sources"][0], *refs]
    review["evidence_ids"] = ["regenerated", "tested", "loaded"]
    review["experience_use"]["action"] = statement("文件已重新生成", sources=refs)
    review["experience_use"]["products"][0]["generated_evidence_ids"] = ["regenerated"]
    if not keep_original_sources:
        source["messages"] = [item for item in source["messages"] if item["id"] not in {"generated", "tested", "loaded"}]
    with pytest.raises(TaskNoteError):
        apply(saved, source, candidate)
    # The same historical review and its proof remain available as history.
    assert saved.entries[0].reviews[-1].experience_use.products[0].tested_evidence_ids == ["tested"]
    output = "tools/check.py 重新生成后测试通过"
    refs = [{"key": {"kind": "tool", "run_id": "run-a", "turn_id": "retested", "tool_id": "retested"},
             "excerpt": output}]
    source["messages"].append({"id": "retested", "agent": "Assistant", "turnId": "retested",
                               "text": "新产物已核验", "toolSteps": [{"id": "retested", "tool": "Bash",
                               "status": "completed", "detail": output}]})
    update["evidence"].append({**statement(output, sources=refs), "id": "retested", "kind": "tool_result",
                               "scope": "tools/check.py 新生成后的测试", "outcome": "passed"})
    review["sources"].extend(refs)
    review["evidence_ids"] = ["regenerated", "retested"]
    review["experience_use"]["products"][0].update(tested_evidence_ids=["retested"], loaded_evidence_ids=[])
    result = apply(saved, source, candidate)
    assert result.entries[0].reviews[-1].experience_use.products[0].tested_evidence_ids == ["retested"]
    assert result.entries[0].reviews[-1].experience_use.outcome == "unknown"


def test_persisted_products_cannot_point_to_claims_or_unrelated_entry_evidence():
    document, source, _, candidate = product_case()
    saved = apply(document, source, candidate).model_dump()
    saved["entries"][0]["evidence"][0].update(kind="agent_claim", outcome="reported")
    with pytest.raises(ValueError, match="产物"):
        TaskNotesDocument.model_validate(saved)
