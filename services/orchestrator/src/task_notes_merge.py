"""Append-only record rules over authorized evidence; no model or storage owner.

Hosts classify their report-publication tools explicitly. Allocation and timestamps
retain the original behavior; conflict-safe persistence remains the host's job.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any, Literal
from uuid import uuid4

from pydantic import Field, ValidationError

from src.task_notes import (
    TaskNoteAttempt, TaskNoteEntry, TaskNoteError, TaskNoteEvidence,
    TaskNoteFeedback, TaskNoteId, TaskNoteModel, TaskNoteRelation,
    TaskNoteRequirement, TaskNoteReview, TaskNoteStatement, TaskNoteSourceRef,
    TaskNoteUpdateRequest, TaskNotesDocument, utc_now,
    TaskNoteEvolution, TaskNoteEvolutionNode, TaskNoteEvolutionReport,
    TaskNoteEvolutionReportRevision, TaskNoteEvolutionSummary,
    TaskNoteEvolutionNodeKind, check_note_version,
    TaskNoteAcceptance, TaskNoteApplicability, TaskNoteRequirementRef,
    TaskNoteKeyDocument, TaskNoteEvolutionTarget,
    TaskNoteCheckFindingContent, TaskNoteCheckFinding, TaskNoteCheckReport, TaskNoteNextStep,
)
from src.task_notes_evidence import (
    CapturedNoteSources, resolve_note_source, validate_note_references, source_tool_result,
)


class CandidateRequirementRef(TaskNoteModel):
    entry_id: TaskNoteId
    requirement_id: TaskNoteId
    # Omitted only for a candidate-local key; saved references always pin a revision.
    revision: int | None = Field(default=None, ge=1, strict=True)


class RequirementAddition(TaskNoteStatement):
    state: Literal["proposed", "confirmed", "superseded"]
    purpose: Literal["goal", "constraint", "acceptance"] | None = None
    applicability: TaskNoteApplicability | None = None
    replaces: CandidateRequirementRef | None = None
    change_reason: TaskNoteStatement | None = None
    key: TaskNoteId | None = None
    revises: TaskNoteRequirementRef | None = None
    legacy_index: int | None = Field(default=None, ge=0, strict=True)


class ReviewAddition(TaskNoteReview):
    requirement_ref: CandidateRequirementRef | None = None


class AcceptanceAddition(TaskNoteStatement):
    requirement_refs: list[CandidateRequirementRef] = Field(min_length=1)
    goal_refs: list[CandidateRequirementRef] = Field(min_length=1)


class EntryAdditions(TaskNoteModel):
    requirements: list[RequirementAddition] = Field(default_factory=list)
    feedback: list[TaskNoteFeedback] = Field(default_factory=list)
    attempts: list[TaskNoteAttempt] = Field(default_factory=list)
    evidence: list[TaskNoteEvidence] = Field(default_factory=list)
    reviews: list[ReviewAddition] = Field(default_factory=list)
    relations: list[TaskNoteRelation] = Field(default_factory=list)


class EntryUpdate(EntryAdditions):
    entry_id: TaskNoteId


class EntryCreate(EntryAdditions):
    key: TaskNoteId | None = None
    title: str = Field(min_length=1)
    task_context: TaskNoteStatement


class EvolutionNodeCreate(TaskNoteModel):
    # Candidate-local reference only; the saved ID is service-owned.
    key: TaskNoteId
    kind: TaskNoteEvolutionNodeKind
    title: str = Field(min_length=1)
    origin_node_id: TaskNoteId | None
    report: TaskNoteEvolutionReport


class EvolutionNodeUpdate(TaskNoteModel):
    node_id: TaskNoteId
    report: TaskNoteEvolutionReport


class CandidateDecisionRef(TaskNoteModel):
    node_id: TaskNoteId
    report_revision: int | None = Field(default=None, ge=1, strict=True)


class KeyDocumentAddition(TaskNoteKeyDocument):
    requirement_refs: list[CandidateRequirementRef] = Field(default_factory=list)
    decision_refs: list[CandidateDecisionRef] = Field(default_factory=list)


class EvolutionCandidate(TaskNoteModel):
    overview: TaskNoteStatement | None = None
    acceptance: AcceptanceAddition | None = None
    documents: list[KeyDocumentAddition] = Field(default_factory=list)
    mainline: list[TaskNoteId] | None = None
    creates: list[EvolutionNodeCreate] = Field(default_factory=list)
    updates: list[EvolutionNodeUpdate] = Field(default_factory=list)


class NoteCandidate(TaskNoteModel):
    # Internal model-output shape, not another public record or wire owner.
    updates: list[EntryUpdate]
    creates: list[EntryCreate]
    evolution: EvolutionCandidate | None = None


class CheckSourceRef(TaskNoteSourceRef):
    excerpt: str = Field(min_length=1, pattern=r"\S")


class CheckStatement(TaskNoteStatement):
    # Checks are wholly new machine assertions, unlike the append/preserve paths
    # that can carry unchanged earlier or manual statements.
    text: str = Field(min_length=1, pattern=r"\S")
    sources: list[CheckSourceRef] = Field(min_length=1)
    basis: Literal["source", "inference"]


class CheckNextStep(CheckStatement, TaskNoteNextStep):
    """Keep the original action choices with the generated-check source rules."""


class CheckInference(CheckStatement):
    # Match the saved finding's interpretation_is_not_fact constraint in JSON Schema.
    basis: Literal["inference"]


class CheckFindingAddition(TaskNoteCheckFindingContent):
    conclusion: CheckInference
    agreement: CheckStatement
    change: CheckStatement
    impact: CheckInference
    next_step: CheckNextStep


class CheckAdditions(TaskNoteModel):
    findings: list[CheckFindingAddition] = Field(max_length=8)
    unknowns: list[CheckStatement] = Field(max_length=3)


class NoteCheckCandidate(TaskNoteModel):
    # A check saves analysis only; record changes belong to organize requests.
    check: CheckAdditions


_APPEND_FIELDS = tuple(EntryAdditions.model_fields)


def _invalid(message: str) -> TaskNoteError:
    return TaskNoteError("INVALID_SUMMARY", message)


def _statements(value: Any) -> Iterator[TaskNoteStatement]:
    if isinstance(value, TaskNoteStatement):
        yield value
    if isinstance(value, TaskNoteModel):
        for field in type(value).model_fields:
            yield from _statements(getattr(value, field))
    elif isinstance(value, list):
        for item in value:
            yield from _statements(item)


def _validate_statements(
    value: TaskNoteModel, captured: CapturedNoteSources, *,
    preserved: list[TaskNoteStatement] | None = None,
) -> None:
    for item in _statements(value):
        if preserved and item in preserved:
            continue
        if not item.text.strip() or item.basis == "manual" or not item.sources:
            raise _invalid("机器归纳必须有正文及可核对来源，不能冒充人工记录")
        if any(not ref.excerpt.strip() for ref in item.sources):
            raise _invalid("机器归纳必须保留来源中的真实摘录")
        try:
            validate_note_references(item.sources, captured)
        except TaskNoteError as exc:
            raise _invalid("归纳包含范围外来源或不匹配的摘录，未保存") from exc


def _validate_additions(value: EntryAdditions, captured: CapturedNoteSources, *,
    previous: TaskNotesDocument | None,
    previous_entry: TaskNoteEntry | None,
    is_report_tool: Callable[[str], bool],
) -> None:
    for items in (value.attempts, value.evidence):
        if len({item.id for item in items}) != len(items):
            raise _invalid("同一事项中新增尝试或证据 ID 不能重复")
    _validate_statements(value, captured)
    proofs = [*(previous_entry.evidence if previous_entry else []), *value.evidence]
    positions = {item.key.model_dump_json(): index for index, item in enumerate(captured.sources)}
    for review in value.reviews:
        use = review.experience_use
        if use is None:
            continue
        source = resolve_note_source(use.message, captured)
        original = next((item for item in source.data.get("task_note_experience_uses", [])
                         if item["material_id"] == use.material_id), None) if source else None
        fixed = use.model_dump(mode="json", include={"material_id", "context", "reference", "purpose", "title"})
        if (source is None or source.data.get("agent") != "User" or original != fixed
                or not any(ref.key == use.message for ref in review.sources)):
            raise _invalid("经验回查须关联已接纳的原 User 消息和固定版本，不能借草稿、相邻消息或另一版经验")
        sent_position = positions[use.message.model_dump_json()]

        def after_sending(ref: TaskNoteSourceRef) -> bool:
            return positions.get(ref.key.model_dump_json(), -1) > sent_position

        if use.action is not None:
            observed = False
            for ref in use.action.sources:
                if not after_sending(ref):
                    continue
                action = resolve_note_source(ref.key, captured)
                tool = action.data if action.key.kind == "tool" else action.data.get("tool") if action.key.kind == "block" else None
                if tool and tool.get("status") in {"completed", "failed", "cancelled"} and not is_report_tool(tool.get("tool", "")):
                    observed = True
                if any(evidence.kind == "human_check" and evidence.outcome in {"passed", "failed"}
                       and ref in evidence.sources for evidence in proofs):
                    observed = True
            if not observed:
                raise _invalid("经验采用须有关联的发送后实际行动，助手计划／完成声明或旧行动不能算本次采用")
        for product in use.products:
            generation_position = max((positions.get(ref.key.model_dump_json(), sent_position)
                                       for proof in proofs if proof.id in product.generated_evidence_ids
                                       for ref in proof.sources), default=sent_position)
            for field in ("generated_evidence_ids", "tested_evidence_ids", "loaded_evidence_ids"):
                for key in getattr(product, field):
                    proof = next((item for item in proofs if item.id == key), None)
                    # Compression does not erase a validated stage, or permit
                    # promoting its evidence to another stage/material/version.
                    linked = any(
                        old.experience_use is not None
                        and old.experience_use.model_dump(mode="json", include=set(fixed)) == fixed
                        and any(saved.path == product.path and key in getattr(saved, field)
                                and (field == "generated_evidence_ids"
                                     or set(saved.generated_evidence_ids) == set(product.generated_evidence_ids))
                                for saved in old.experience_use.products)
                        for old in previous_entry.reviews
                    ) if previous_entry else False
                    if proof is None or not proof.sources or not (linked or all(
                            after_sending(ref) and (field == "generated_evidence_ids"
                                                   or positions[ref.key.model_dump_json()] >= generation_position)
                            for ref in proof.sources)):
                        raise _invalid("产物须关联原发送后的实际依据或本次同阶段已核对引用，旧测试不能冒充加工结果")
        if use.outcome != "unknown":
            expected = {"effective": {"passed"}, "failed": {"failed"},
                        "not_applicable": {"reported", "passed", "failed"}}[use.outcome]
            kinds = {"tool_result", "human_check"}
            if use.outcome == "not_applicable":
                kinds.add("user_report")
            if use.conditions is None or not any(
                evidence.id in review.evidence_ids and evidence.kind in kinds and evidence.outcome in expected
                and all(after_sending(ref) for ref in evidence.sources)
                and any(ref in review.sources and ref in use.conditions.sources for ref in evidence.sources)
                for evidence in proofs
            ):
                raise _invalid("经验结果须有本次条件及发送后的同范围事实，原经验成功或旧测试不能冒充本次结果")
            if use.outcome == "failed" and use.action is None:
                raise _invalid("使用失败须有本次实际行动，没有尝试不能判断方法失败")
    for review in value.reviews:
        correction = review.correction
        if correction is None:
            continue
        source = resolve_note_source(correction.message, captured)
        original = next((item for item in source.data.get("task_note_corrections", [])
                         if item["material_id"] == correction.material_id), None) if source else None
        context = original["context"] if original else None
        fixed = correction.model_dump(mode="json", include={"target", "check", "requirement_refs"})
        if (source is None or source.data.get("agent") != "User" or original is None
                or previous is None or context["run_id"] != previous.run_id
                or context["document_id"] != previous.id or context["revision"] > previous.revision
                or any(original[field] != fixed[field] for field in fixed)
                or not any(ref.key == correction.message for ref in review.sources)):
            raise _invalid("纠偏回查须关联已接纳的原 User 消息和固定材料，不能借草稿、相邻消息或别的记录")
        if correction.check:
            check = next((item for item in previous.checks if item.request_id == correction.check.request_id), None)
            if check is None or check.created_revision > context["revision"]:
                raise _invalid("纠偏材料的捕获修订须已包含原检查，不得借后来的发现冒充原依据")
        sent_position = positions[correction.message.model_dump_json()]
        if correction.response is not None:
            authors = []
            for ref in correction.response.sources:
                if positions[ref.key.model_dump_json()] <= sent_position:
                    raise _invalid("纠偏之前的助手原话不能当作后续回应")
                response = resolve_note_source(ref.key, captured)
                if response.key.kind == "block":
                    response = next((item for item in captured.sources if item.key.kind == "message"
                                     and item.key.message_id == response.key.message_id), response)
                authors.append(response.data.get("agent"))
            if not authors or any(not author or author in {"User", "System", "Supervisor", "Orchestrator"} for author in authors):
                raise _invalid("助手回应须有助手原话，不用用户纠偏或工具回执冒充回应")
        if correction.action is not None:
            observed = False
            for ref in correction.action.sources:
                if positions[ref.key.model_dump_json()] <= sent_position:
                    continue
                action = resolve_note_source(ref.key, captured)
                tool = action.data if action.key.kind == "tool" else action.data.get("tool") if action.key.kind == "block" else None
                if tool and tool.get("status") in {"completed", "failed", "cancelled"} and not is_report_tool(tool.get("tool", "")):
                    observed = True
                if any(evidence.kind == "human_check" and evidence.outcome == "passed"
                       and ref in evidence.sources for evidence in proofs):
                    observed = True
            if not observed:
                raise _invalid("后续行动须关联实际调用或人工核验，助手答应／完成声明不是行动证据")
        if review.state == "resolved" and not any(
            evidence.id in review.evidence_ids and evidence.outcome == "passed"
            and evidence.kind in {"tool_result", "human_check"}
            and any(ref in review.sources and positions.get(ref.key.model_dump_json(), -1) > sent_position
                    for ref in evidence.sources)
            for evidence in proofs
        ):
            raise _invalid("纠偏核销须有原发送之后的通过证据，纠偏前的旧测试只能保留为历史依据")
    for evidence in value.evidence:
        sources = [resolve_note_source(ref.key, captured) for ref in evidence.sources]
        if evidence.kind in {"human_check", "user_report"}:
            # A block's author is read from its existing message, never guessed
            # from completion wording or a fabricated UI role.
            authors = []
            for source in sources:
                if source.key.kind == "block":
                    source = next((candidate for candidate in captured.sources
                                   if candidate.key.kind == "message"
                                   and candidate.key.message_id == source.key.message_id), source)
                authors.append(source.data.get("agent"))
            if not authors or any(author != "User" for author in authors):
                raise _invalid("人工核验／用户报告必须引用用户原话，不能使用 Agent 声明")
        elif evidence.kind == "tool_result":
            tools = [source_tool_result(source) for source in sources]
            if any(not tool for tool in tools):
                raise _invalid("工具结果必须引用实际调用结果，不是普通消息或报告卡片")
            if any(is_report_tool(tool.get("tool", "")) for tool in tools):
                raise _invalid("发布验证报告仍是 Agent 声明，不是独立执行证据")
            expected = {"passed": "completed", "failed": "failed", "cancelled": "cancelled"}
            if evidence.outcome in expected and any(
                tool.get("status") != expected[evidence.outcome] for tool in tools
            ):
                raise _invalid("证据结论与工具的真实执行状态不一致")


def _selected_entries(
    previous: TaskNotesDocument | None, request: TaskNoteUpdateRequest,
) -> list[TaskNoteEntry]:
    entries = previous.entries if previous else []
    if request.entry_ids is None:
        return entries
    known = {entry.id for entry in entries}
    if not set(request.entry_ids) <= known:
        raise TaskNoteError("INVALID_INPUT", "所选事项不属于当前任务记录")
    return [entry for entry in entries if entry.id in request.entry_ids]


def validate_check_focus(previous: TaskNotesDocument | None, request: TaskNoteUpdateRequest) -> None:
    if request.focus is None:
        return
    if previous is None or previous.evolution is None or not any(
        node.id == request.focus.node_id and any(
            report.created_revision == request.focus.report_revision for report in node.reports
        ) for node in previous.evolution.nodes
    ):
        raise TaskNoteError("INVALID_INPUT", "检查关注的阶段或解释已不在当前记录中，请重新选择")


def _is_user_confirmation(ref: TaskNoteSourceRef, captured: CapturedNoteSources) -> bool:
    source = resolve_note_source(ref.key, captured)
    if source.key.kind == "block":
        source = next((item for item in captured.sources if item.key.kind == "message"
                       and item.key.message_id == source.key.message_id), source)
    return (source.data.get("agent") == "User"
            or source.key.kind == "entry" and source.data.get("origin") == "manual")


def _require_user_confirmation(value: TaskNoteStatement, captured: CapturedNoteSources) -> None:
    for ref in value.sources:
        if not _is_user_confirmation(ref, captured):
            raise _invalid("确认、取消、替代及完整验收范围须引用用户指示或人工核对，不是助手声明")


def _requirement_content(value: TaskNoteRequirement | RequirementAddition) -> dict[str, Any]:
    return {field: item.model_dump(mode="python") if isinstance(item, TaskNoteModel) else item
            for field in TaskNoteRequirement.model_fields if field not in {"id", "revision"}
            and (item := getattr(value, field)) is not None}


def _entry_content(value: TaskNoteEntry | EntryCreate) -> dict[str, Any]:
    raw = value.model_dump(mode="python")
    return {field: [_requirement_content(item) for item in value.requirements]
            if field == "requirements" else raw[field]
            for field in ("title", "task_context", *_APPEND_FIELDS)}


def place_captured_compactions(document: TaskNotesDocument, captured: CapturedNoteSources) -> TaskNotesDocument:
    """After semantic validation, place public events without changing saved stages or summaries."""
    graph = document.evolution
    events = captured.source_range.compactions
    selection = captured.source_range.input_selection
    if not graph or not events or (selection and selection.omitted_source_count):
        return document
    if any(report.structure for node in graph.nodes for report in node.reports):
        return document  # Explicit placement corrections own these anchors.
    messages = {source.key.message_id: source for source in captured.sources if source.key.kind == "message"}
    positions = {key: index for index, key in enumerate(messages)}

    def message_ids(statement: TaskNoteStatement) -> list[str]:
        return [ref.key.message_id for ref in statement.sources if ref.key.kind in {"message", "block"}]

    event_ids = {event.key.message_id for event in events}
    markers: dict[str, list[TaskNoteEvolutionNode]] = {}
    starts: dict[int, list[str]] = {}
    for node in graph.nodes:
        report = node.reports[0]
        if node.kind == "compaction":
            for key in event_ids.intersection(message_ids(report.summary)):
                markers.setdefault(key, []).append(node)
        elif node.kind == "stage" and report.instruction and node.id in graph.mainline:
            ids = message_ids(report.instruction)
            if ids and all(key in positions for key in ids):
                starts.setdefault(min(positions[key] for key in ids), []).append(node.id)

    mainline, nodes = graph.mainline.copy(), graph.nodes.copy()
    for event in events:
        key = event.key.message_id
        if key not in positions:
            continue
        anchors = starts.get(positions[key] + 1, [])
        if len(anchors) != 1:
            continue
        existing = markers.get(key, [])
        if existing:
            node = existing[0]
            if (len(existing) != 1 or node.reports[0].created_revision != document.revision
                    or node.id not in mainline or len(event_ids.intersection(message_ids(node.reports[0].summary))) != 1):
                continue
            mainline.remove(node.id)
        else:
            source = messages[key]
            summary = TaskNoteStatement(text="此处发生了上下文压缩。", basis="source",
                                        sources=[TaskNoteSourceRef(key=event.key, excerpt=source.text.splitlines()[0])])
            node = TaskNoteEvolutionNode(id=f"evolution-{uuid4().hex}", kind="compaction", title="上下文压缩",
                origin_node_id=None, reports=[TaskNoteEvolutionReportRevision(summary=summary, status="unknown",
                    instruction=None, choice=None, result=None, evidence_refs=[], remaining_questions=[],
                    return_to_node_id=None, created_revision=document.revision)])
            nodes.append(node)
        mainline.insert(mainline.index(anchors[0]), node.id)
    if mainline == graph.mainline:
        return document
    return document.model_copy(update={"evolution": graph.model_copy(update={"nodes": nodes, "mainline": mainline})})


def _merge_evolution(
    previous: TaskNoteEvolution | None, candidate: EvolutionCandidate | None,
    captured: CapturedNoteSources, request: TaskNoteUpdateRequest,
    entry_keys: dict[str, str],
    entries: list[TaskNoteEntry],
    resolve_requirement: Callable[[CandidateRequirementRef], TaskNoteRequirementRef],
) -> TaskNoteEvolution | None:
    if candidate is None:
        return previous
    if request.entry_ids is not None:
        raise _invalid("仅更新所选事项时不改写任务走向")
    if candidate.acceptance is not None and (candidate.overview is None or request.range is not None):
        raise _invalid("完整验收范围须随全任务概述保存，不能由局部更新确认")
    # Evidence limitations remain on every summary; they are not a user-selected subset.
    partial = request.range is not None
    if partial and previous:
        if candidate.overview is not None:
            raise _invalid("局部来源不能重写全任务概述；全貌调整需更新完整保留范围")
        if candidate.mainline is None and any(item.kind != "branch" for item in candidate.creates):
            raise _invalid("局部新增阶段须明确主线位置，保留已有节点的相对次序")
    revision = request.expected_revision + 1
    nodes = [node.model_copy(deep=True) for node in previous.nodes] if previous else []
    known = {node.id: node for node in nodes}
    keys = {node.id: node.id for node in nodes}
    for creation in candidate.creates:
        if creation.key in keys or not creation.title.strip():
            raise _invalid("新增走向键不能重复或冒用已有身份，标题不能为空")
        keys[creation.key] = f"evolution-{uuid4().hex}"

    def resolve_node(key: str | None) -> str | None:
        if key is None:
            return None
        if key not in keys:
            raise _invalid("走向关联指向不存在的节点")
        return keys[key]

    def report_value(value: TaskNoteEvolutionReport) -> dict[str, Any]:
        raw = value.model_dump(mode="python")
        raw["return_to_node_id"] = resolve_node(value.return_to_node_id)
        for ref in raw["evidence_refs"]:
            ref["entry_id"] = entry_keys.get(ref["entry_id"], ref["entry_id"])
        if value.structure is not None:
            if partial:
                raise _invalid("结构归属更正需更新完整保留范围；局部只保存有依据的解释")
            for position in ("previous", "corrected"):
                for field in ("origin_node_id", "after_node_id", "before_node_id"):
                    raw["structure"][position][field] = resolve_node(raw["structure"][position][field])
        return raw

    for creation in candidate.creates:
        if creation.report.structure is not None:
            raise _invalid("新增节点直接给正确关系，不制造原关系更正")
        _validate_statements(creation.report, captured)
        node = TaskNoteEvolutionNode(
            id=keys[creation.key], kind=creation.kind, title=creation.title,
            origin_node_id=resolve_node(creation.origin_node_id),
            reports=[TaskNoteEvolutionReportRevision(
                **report_value(creation.report), created_revision=revision,
            )],
        )
        if any(saved.kind == node.kind and saved.title == node.title
               and saved.origin_node_id == node.origin_node_id
               and saved.reports[-1].model_dump(exclude={"created_revision"})
               == node.reports[-1].model_dump(exclude={"created_revision"}) for saved in nodes):
            raise _invalid("同一走向已存在，应引用原节点；没有新依据不能重复新增")
        nodes.append(node)
    if len({item.node_id for item in candidate.updates}) != len(candidate.updates):
        raise _invalid("同一走向节点不能包含多份更新")
    for update in candidate.updates:
        if update.node_id not in known:
            raise _invalid("只能更新当前任务中已保存的走向节点")
        node = known[update.node_id]
        answered = {item.entry_id for report in node.reports for item in report.observation_responses}
        pending = {entry.id for entry in entries if entry.evolution_target
                   and entry.evolution_target.node_id == node.id and entry.id not in answered}
        if not pending.issubset({item.entry_id for item in update.report.observation_responses}):
            raise _invalid("更新该节点须明确回应尚未整合的用户更正，不能静默恢复旧解释")
        raw = report_value(update.report)
        if raw == node.reports[-1].model_dump(mode="python", exclude={"created_revision"}):
            continue
        preserved = list(_statements(node.reports[-1]))
        if not any(item not in preserved for item in _statements(update.report)):
            raise _invalid("改变走向判断须补充说明及来源，不能只改状态或删掉疑问")
        # Exact unchanged earlier assertions remain readable after compaction;
        # only new assertions need to resolve inside this update's capture.
        _validate_statements(update.report, captured, preserved=preserved)
        node.reports.append(TaskNoteEvolutionReportRevision(**raw, created_revision=revision))
    mainline = ([resolve_node(key) for key in candidate.mainline] if candidate.mainline is not None
                else [*previous.mainline] if previous else [])
    if candidate.mainline is None:
        mainline.extend(keys[item.key] for item in candidate.creates if item.kind != "branch")
    if previous and [key for key in mainline if key in previous.mainline] != previous.mainline:
        raise _invalid("已有主线位置不能删除或悄悄重排；更正须保留原解释")
    summaries = list(previous.summaries) if previous else []
    if candidate.documents and (candidate.overview is None or partial):
        raise _invalid("关键文档随全范围概述追加，不能脱离本次整理范围保存")
    if candidate.overview is not None:
        _validate_statements(candidate.overview, captured)
        acceptance = None
        if candidate.acceptance is not None:
            _validate_statements(candidate.acceptance, captured)
            _require_user_confirmation(candidate.acceptance, captured)
            acceptance = TaskNoteAcceptance(
                text=candidate.acceptance.text, basis=candidate.acceptance.basis,
                sources=candidate.acceptance.sources,
                requirement_refs=[resolve_requirement(ref) for ref in candidate.acceptance.requirement_refs],
                goal_refs=[resolve_requirement(ref) for ref in candidate.acceptance.goal_refs],
            )
        documents = []
        prior_documents = {item.location: item for summary in summaries for item in summary.documents}
        if len({item.location for item in candidate.documents}) != len(candidate.documents):
            raise _invalid("同次不能为相同文档位置保存多份解释")
        for item in candidate.documents:
            decisions = []
            for ref in item.decision_refs:
                local = any(creation.key == ref.node_id for creation in candidate.creates)
                if not local and ref.report_revision is None:
                    raise _invalid("已有决定引用须固定报告修订，不能猜测最新解释")
                if local and ref.report_revision is not None and ref.report_revision != revision:
                    raise _invalid("新决定的局部引用须与本次修订一致")
                decisions.append(TaskNoteEvolutionTarget(
                    node_id=resolve_node(ref.node_id), report_revision=revision if local else ref.report_revision,
                ))
            saved = TaskNoteKeyDocument(
                **item.model_dump(exclude={"requirement_refs", "decision_refs"}),
                requirement_refs=[resolve_requirement(ref) for ref in item.requirement_refs], decision_refs=decisions,
            )
            prior = prior_documents.get(saved.location)
            if prior == saved:
                continue
            preserved = list(_statements(prior)) if prior else []
            if prior and not any(statement not in preserved for statement in _statements(saved)):
                raise _invalid("改变关键文档关联须补说明与来源，不能只换要求或决定引用")
            _validate_statements(saved, captured, preserved=preserved)
            documents.append(saved)
        summaries.append(TaskNoteEvolutionSummary(
            statement=candidate.overview, source_range=captured.source_range,
            created_revision=revision, acceptance=acceptance, documents=documents,
        ))
    return TaskNoteEvolution(summaries=summaries, mainline=mainline, nodes=nodes)


def merge_note_update(
    previous: TaskNotesDocument | None, candidate: dict[str, Any],
    captured_sources: CapturedNoteSources, request: TaskNoteUpdateRequest, *,
    is_report_tool: Callable[[str], bool],
) -> TaskNotesDocument:
    """Validate append-only changes; omitted entries and manual entries survive."""
    check_note_version(previous, request.document_id, request.expected_revision)
    if previous and previous.run_id != captured_sources.run_id:
        raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "文档和来源不属于同一任务", 403)
    selected = {entry.id: entry for entry in _selected_entries(previous, request)}
    validate_check_focus(previous, request)
    try:
        check = NoteCheckCandidate.model_validate(candidate).check if request.purpose == "check" else None
        parsed = NoteCandidate(updates=[], creates=[]) if check is not None else NoteCandidate.model_validate(candidate)
        if request.entry_ids is not None and parsed.creates:
            raise _invalid("仅更新所选事项时不能新增无关事项")
        if len({update.entry_id for update in parsed.updates}) != len(parsed.updates):
            raise _invalid("同一事项不能包含多份更新操作")
        revision = request.expected_revision + 1
        entries = [entry.model_copy(deep=True) for entry in previous.entries] if previous else []
        entry_keys = {entry.id: entry.id for entry in entries}
        operations: list[tuple[str, TaskNoteEntry | None, EntryAdditions]] = []
        for update in parsed.updates:
            old = selected.get(update.entry_id)
            if old is None or old.origin == "manual":
                raise _invalid("不能更新未选事项或人工观察")
            operations.append((old.id, old, update))
        for creation in parsed.creates:
            if creation.key is not None and creation.key in entry_keys:
                raise _invalid("新增事项引用键不能重复或冒用已有身份")
            if not creation.title.strip():
                raise _invalid("事项标题不能为空")
            entry = next((entry for entry in entries if entry.origin == "machine"
                          and _entry_content(entry) == _entry_content(creation)), None)
            entry_id = entry.id if entry else f"entry-{uuid4().hex}"
            if any(key == entry_id or isinstance(operation, EntryCreate)
                   and _entry_content(operation) == _entry_content(creation)
                   for key, _, operation in operations):
                raise _invalid("同次不能重复创建同一事项或同时创建与修订，请只更新原事项")
            if entry is None:
                operations.append((entry_id, None, creation))
            if creation.key is not None:
                entry_keys[creation.key] = entry_id
            # A replay's local requirement keys resolve to the original saved identities.
            if entry is not None:
                operations.append((entry_id, entry, creation))

        requirement_keys: dict[tuple[str, str], TaskNoteRequirementRef] = {}
        plans: dict[str, list[tuple[RequirementAddition, TaskNoteRequirement, int | None]]] = {}
        for entry_id, old, operation in operations:
            saved = old.requirements if old else []
            planned = []
            identities = set()
            for item in operation.requirements:
                if item.revises is not None and item.legacy_index is not None:
                    raise _invalid("要求修订与旧档认领不能混为一个动作")
                prior = None
                legacy_index = item.legacy_index
                if item.revises is not None:
                    ref = item.revises
                    prior = next((value for value in reversed(saved) if value.id == ref.requirement_id), None)
                    if ref.entry_id != entry_id or prior is None or ref.revision != prior.revision:
                        raise _invalid("要求修订须引用本事项当前已保存的具体修订")
                    content = _requirement_content(item)
                    for field in ("purpose", "applicability", "replaces"):
                        if field not in content and field in _requirement_content(prior):
                            content[field] = _requirement_content(prior)[field]
                    if any(content.get(field) != _requirement_content(prior).get(field)
                           for field in ("text", "purpose", "applicability", "replaces")):
                        raise _invalid("实质改变要求须建立新身份并显式替代，不能改写旧正文或范围")
                    if item.state == "proposed" and prior.state != "proposed":
                        raise _invalid("新提议不能撤销已确认的要求，应另建提议")
                    identity = prior.id
                elif legacy_index is not None:
                    if (old is None or legacy_index >= len(saved) or saved[legacy_index].id is not None
                            or _requirement_content(item) != _requirement_content(saved[legacy_index])):
                        raise _invalid("旧档认领须精确指向无身份原要求，只补身份，不改变正文或范围")
                    prior = saved[legacy_index]
                    content = _requirement_content(prior)
                    identity = f"requirement-{uuid4().hex}"
                else:
                    content = _requirement_content(item)
                    prior = next((value for value in saved if _requirement_content(value) == content), None)
                    identity = prior.id if prior and prior.id else f"requirement-{uuid4().hex}"
                    if prior is not None and prior.id is None:
                        # Unaddressed legacy facts are readable, not silently assigned an identity.
                        identity = None
                if identity is not None and identity in identities:
                    raise _invalid("同次不能对同一要求追加多份修订")
                identities.add(identity)
                if item.key is not None:
                    key = (entry_id, item.key)
                    if key in requirement_keys or identity is None or any(value.id == item.key for value in saved):
                        raise _invalid("要求局部引用键重复，或引用未明确认领的旧档")
                    requirement_keys[key] = TaskNoteRequirementRef(
                        entry_id=entry_id, requirement_id=identity,
                        revision=prior.revision if prior and item.revises is None and legacy_index is None else revision,
                    )
                # Reference resolution follows allocation; no saved key can be fabricated by the model.
                content.pop("replaces", None)
                converted = TaskNoteRequirement(**content, id=identity,
                    revision=prior.revision if prior and item.revises is None and legacy_index is None else revision if identity else None)
                planned.append((item, converted, legacy_index))
            plans[entry_id] = planned

        def resolve_requirement(ref: CandidateRequirementRef) -> TaskNoteRequirementRef:
            entry_id = entry_keys.get(ref.entry_id, ref.entry_id)
            local = requirement_keys.get((entry_id, ref.requirement_id))
            if local is not None:
                if ref.revision is not None and ref.revision != local.revision:
                    raise _invalid("要求局部引用的修订不一致")
                return local
            if ref.revision is None:
                raise _invalid("已有要求引用须固定具体修订，不能猜测最新版本")
            return TaskNoteRequirementRef(entry_id=entry_id, requirement_id=ref.requirement_id, revision=ref.revision)

        by_id = {entry.id: index for index, entry in enumerate(entries)}
        for entry_id, old, operation in operations:
            changed = old.model_dump(mode="python") if old else {
                "id": entry_id, "title": operation.title, "task_context": operation.task_context.model_dump(),
                "origin": "machine", "created_revision": revision, "updated_revision": revision,
                **{field: [] for field in _APPEND_FIELDS},
            }
            for item, converted, legacy_index in plans[entry_id]:
                if item.replaces is not None:
                    converted.replaces = resolve_requirement(item.replaces)
                elif item.revises is not None:
                    converted.replaces = next(value.replaces for value in reversed(old.requirements)
                                              if value.id == item.revises.requirement_id)
                raw = converted.model_dump(mode="python")
                if raw in changed["requirements"]:
                    continue
                if legacy_index is not None:
                    changed["requirements"][legacy_index] = raw
                    continue
                preserved = [statement for requirement in old.requirements
                             if item.revises and requirement.id == item.revises.requirement_id
                             for statement in _statements(requirement)] if old else []
                _validate_statements(converted, captured_sources, preserved=preserved)
                if converted.state in {"confirmed", "superseded"} or converted.replaces:
                    _require_user_confirmation(converted, captured_sources)
                if converted.state == "superseded" or converted.replaces:
                    if converted.state == "superseded" and item.revises is None:
                        raise _invalid("取消须修订已有要求，不能用新身份代替撤回")
                    if converted.change_reason is None:
                        raise _invalid("取消或替代要求须保留原因和用户依据")
                    _require_user_confirmation(converted.change_reason, captured_sources)
                changed["requirements"].append(raw)
            additions = EntryAdditions(**{
                field: [item for item in getattr(operation, field)
                        if item.model_dump(mode="python") not in changed[field]]
                for field in _APPEND_FIELDS if field != "requirements"
            })
            _validate_additions(additions, captured_sources, previous=previous, previous_entry=old, is_report_tool=is_report_tool)
            if old is None:
                _validate_statements(operation.task_context, captured_sources)
            for field in _APPEND_FIELDS:
                if field == "requirements":
                    continue
                for item in getattr(additions, field):
                    if field in {"attempts", "evidence"} and any(saved["id"] == item.id for saved in changed[field]):
                        raise _invalid("已有尝试或证据 ID 不能被改写；新结果须保留旧记录")
                    raw = item.model_dump(mode="python")
                    if field == "reviews" and item.requirement_ref:
                        raw["requirement_ref"] = resolve_requirement(item.requirement_ref).model_dump()
                    if raw not in changed[field]:
                        changed[field].append(raw)
            if old is None or changed != old.model_dump(mode="python"):
                changed["updated_revision"] = revision
                entry = TaskNoteEntry.model_validate(changed)
                if old is None:
                    entries.append(entry)
                else:
                    entries[by_id[entry_id]] = entry
        evolution = _merge_evolution(
            previous.evolution if previous else None, parsed.evolution,
            captured_sources, request, entry_keys, entries, resolve_requirement,
        )
        checks = list(previous.checks) if previous else []
        if check is not None:
            _validate_statements(check, captured_sources)
            checks.append(TaskNoteCheckReport(
                request_id=request.request_id, created_revision=revision,
                source_range=captured_sources.source_range,
                range=request.range, entry_ids=request.entry_ids, focus=request.focus,
                findings=[TaskNoteCheckFinding(**finding.model_dump(mode="python"), id=f"finding-{uuid4().hex}")
                          for finding in check.findings],
                unknowns=[TaskNoteStatement(**item.model_dump(mode="python")) for item in check.unknowns],
                document_reads=captured_sources.document_reads,
            ))
        return TaskNotesDocument(
            id=previous.id if previous else (captured_sources.document_id or f"notes-{uuid4().hex}"),
            run_id=captured_sources.run_id, revision=revision, updated_at=utc_now(),
            last_update_request_id=request.request_id,
            source_range=captured_sources.source_range, entries=entries,
            evolution=evolution,
            checks=checks,
            experiences=previous.experiences if previous else [],
        )
    except ValidationError as exc:
        if request.purpose == "check":
            missing_verdicts = [error["loc"][2] + 1 for error in exc.errors()
                               if error["type"] == "model_type" and len(error["loc"]) == 4
                               and error["loc"][:2] == ("check", "findings")
                               and error["loc"][3] == "conclusion"]
            if missing_verdicts:
                positions = "、".join(str(index) for index in missing_verdicts)
                raise _invalid(f"第 {positions} 条检查结论缺少来源结构，原记录未修改；未自动重试") from exc
        raise _invalid("归纳格式或证据关联无效，原记录未修改") from exc
