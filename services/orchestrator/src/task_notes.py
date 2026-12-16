"""Task-record product types and read-only source lookup, not Runtime state."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Annotated, Any, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    field_validator,
    model_serializer,
    model_validator,
)

TaskNoteId = Annotated[str, Field(min_length=1, max_length=128)]
TaskRunId = Annotated[
    str, Field(min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_-]+$")
]


class TaskNoteError(ValueError):
    def __init__(self, code: str, message: str, status: int = 422):
        super().__init__(message)
        self.status = status
        self.detail = {
            "code": code, "message": message, "message_zh": message,
            "retryable": status == 503,
        }


class TaskNoteModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MessageSourceKey(TaskNoteModel):
    kind: Literal["message"]
    run_id: TaskRunId
    message_id: TaskNoteId


class BlockSourceKey(TaskNoteModel):
    kind: Literal["block"]
    run_id: TaskRunId
    message_id: TaskNoteId
    block_id: TaskNoteId


class ToolSourceKey(TaskNoteModel):
    kind: Literal["tool"]
    run_id: TaskRunId
    turn_id: TaskNoteId
    tool_id: TaskNoteId


class InteractionSourceKey(TaskNoteModel):
    kind: Literal["interaction"]
    run_id: TaskRunId
    interaction_id: TaskNoteId


class NativeSourceScope(TaskNoteModel):
    run_id: TaskRunId
    mission_id: TaskNoteId
    execution_id: TaskNoteId


class NativeMessageSourceKey(NativeSourceScope):
    kind: Literal["native_message"]
    invocation_id: TaskNoteId
    context_id: TaskNoteId
    sequence: int = Field(ge=0, strict=True)


class NativeUserSourceKey(NativeSourceScope):
    kind: Literal["native_user"]
    message_id: TaskNoteId


class NativeInteractionSourceKey(NativeSourceScope):
    kind: Literal["native_interaction"]
    interaction_id: TaskNoteId
    sequence: int = Field(ge=0, strict=True)


class AnnotationSourceKey(TaskNoteModel):
    kind: Literal["annotation"]
    annotation_id: TaskNoteId


class EntrySourceKey(TaskNoteModel):
    kind: Literal["entry"]
    run_id: TaskRunId
    document_id: TaskNoteId
    entry_id: TaskNoteId


class ArtifactSourceKey(TaskNoteModel):
    kind: Literal["artifact"]
    artifact_id: TaskNoteId
    content_id: TaskNoteId


class FileSourceKey(TaskNoteModel):
    kind: Literal["file"]
    run_id: TaskRunId
    document_id: TaskNoteId
    request_id: TaskNoteId
    path: str = Field(min_length=1, max_length=2048)


TaskNoteSourceKey = Annotated[
    MessageSourceKey | BlockSourceKey | ToolSourceKey | InteractionSourceKey
    | AnnotationSourceKey | EntrySourceKey | ArtifactSourceKey | FileSourceKey
    | NativeMessageSourceKey | NativeUserSourceKey | NativeInteractionSourceKey,
    Field(discriminator="kind"),
]


class TaskNoteSourceRef(TaskNoteModel):
    key: TaskNoteSourceKey
    excerpt: str


class TaskNoteStatement(TaskNoteModel):
    text: str
    sources: list[TaskNoteSourceRef]
    basis: Literal["source", "inference", "manual"]


class TaskNoteRequirementRef(TaskNoteModel):
    entry_id: TaskNoteId
    requirement_id: TaskNoteId
    revision: int = Field(ge=1, strict=True)


class TaskNoteApplicability(TaskNoteModel):
    kind: Literal["task", "stage", "condition", "unknown"]
    detail: TaskNoteStatement | None = None

    @model_validator(mode="after")
    def local_scope_has_an_explanation(self) -> Self:
        if self.kind in {"stage", "condition"} and self.detail is None:
            raise ValueError("局部要求须保留适用阶段或条件及其依据")
        return self


class TaskNoteRequirement(TaskNoteStatement):
    state: Literal["proposed", "confirmed", "superseded"]
    id: TaskNoteId | None = None
    revision: int | None = Field(default=None, ge=1, strict=True)
    purpose: Literal["goal", "constraint", "acceptance"] | None = None
    applicability: TaskNoteApplicability | None = None
    replaces: TaskNoteRequirementRef | None = None
    change_reason: TaskNoteStatement | None = None

    @model_serializer(mode="wrap")
    def preserve_legacy_shape(self, handler):
        data = handler(self)
        for field in ("id", "revision", "purpose", "applicability", "replaces", "change_reason"):
            if getattr(self, field) is None:
                data.pop(field, None)
        return data

    @model_validator(mode="after")
    def identity_is_complete(self) -> Self:
        if (self.id is None) != (self.revision is None):
            raise ValueError("要求身份与修订须同时保存")
        return self


class TaskNoteAcceptance(TaskNoteStatement):
    requirement_refs: list[TaskNoteRequirementRef] = Field(min_length=1)
    goal_refs: list[TaskNoteRequirementRef] = Field(min_length=1)


class TaskNoteFeedback(TaskNoteStatement):
    intent: Literal[
        "accept_plan", "continue", "issue", "confirm_result", "correct", "stop",
        "unclear",
    ]


class TaskNoteAttempt(TaskNoteStatement):
    id: TaskNoteId
    result: str
    failure_reason: str | None
    evidence_ids: list[TaskNoteId]


class TaskNoteEvidence(TaskNoteStatement):
    id: TaskNoteId
    kind: Literal["user_report", "agent_claim", "tool_result", "human_check"]
    scope: str
    outcome: Literal["reported", "passed", "failed", "cancelled", "unknown"]

    @model_validator(mode="after")
    def claim_is_not_verification(self) -> Self:
        if self.kind == "agent_claim" and self.outcome != "reported":
            raise ValueError("Agent 声明只能标为 reported，不能冒充验证")
        return self


class TaskNoteNextStep(TaskNoteStatement):
    kind: Literal["execute", "human_decision"]


class TaskNoteEvolutionTarget(TaskNoteModel):
    node_id: TaskNoteId
    report_revision: int = Field(ge=1, strict=True)


class TaskNoteCheckRef(TaskNoteModel):
    request_id: TaskNoteId
    finding_id: TaskNoteId


class TaskNoteCorrectionContext(TaskNoteModel):
    target: TaskNoteEvolutionTarget | None
    check: TaskNoteCheckRef | None
    requirement_refs: list[TaskNoteRequirementRef]

    @model_validator(mode="after")
    def has_original_focus(self) -> Self:
        if self.target is None and self.check is None:
            raise ValueError("纠偏须关联原解释或检查发现")
        return self


class TaskNoteCorrectionReview(TaskNoteCorrectionContext):
    material_id: TaskNoteId
    message: MessageSourceKey
    response: TaskNoteStatement | None
    action: TaskNoteStatement | None


class TaskNoteReview(TaskNoteStatement):
    state: Literal["open", "needs_check", "resolved", "reopened"]
    evidence_ids: list[TaskNoteId]
    remaining_questions: list[TaskNoteStatement]
    next_steps: list[TaskNoteNextStep]
    requirement_ref: TaskNoteRequirementRef | None = None
    correction: TaskNoteCorrectionReview | None = None
    experience_use: TaskNoteExperienceReview | None = None

    @model_validator(mode="after")
    def one_material_intent(self) -> Self:
        if self.correction and self.experience_use:
            raise ValueError("纠偏和经验使用须分别回查，不能混为同一材料")
        use = self.experience_use
        if use and use.outcome == "effective" and (
            self.state != "resolved" or self.remaining_questions
            or self.requirement_ref is None or use.action is None or use.conditions is None
        ):
            raise ValueError("经验有效须有本次条件、实际行动及具体验收核对，剩余疑问不能冒充已有效")
        if use and use.outcome in {"failed", "not_applicable"} and self.state == "resolved":
            raise ValueError("失败或不适用不能核销本次任务问题")
        return self

    @model_serializer(mode="wrap")
    def preserve_legacy_shape(self, handler):
        data = handler(self)
        if self.requirement_ref is None:
            data.pop("requirement_ref", None)
        if self.correction is None:
            data.pop("correction", None)
        if self.experience_use is None:
            data.pop("experience_use", None)
        return data


class TaskNoteRelation(TaskNoteModel):
    kind: Literal["responds_to", "supersedes", "recurrence_of"]
    entry_id: TaskNoteId


class TaskNoteEntry(TaskNoteModel):
    id: TaskNoteId
    title: str
    task_context: TaskNoteStatement
    requirements: list[TaskNoteRequirement]
    feedback: list[TaskNoteFeedback]
    attempts: list[TaskNoteAttempt]
    evidence: list[TaskNoteEvidence]
    reviews: list[TaskNoteReview]
    relations: list[TaskNoteRelation]
    origin: Literal["machine", "manual"]
    created_revision: int = Field(ge=1, strict=True)
    updated_revision: int = Field(ge=1, strict=True)
    evolution_target: TaskNoteEvolutionTarget | None = None

    @model_serializer(mode="wrap")
    def preserve_legacy_material_shape(self, handler):
        data = handler(self)
        if self.evolution_target is None:
            data.pop("evolution_target", None)
        return data

    @model_validator(mode="after")
    def evidence_links_are_local(self) -> Self:
        if self.evolution_target is not None and self.origin != "manual":
            raise ValueError("只有人工观察可以更正节点解释")
        evidence = {item.id: item for item in self.evidence}
        if len(evidence) != len(self.evidence):
            raise ValueError("同事项的证据 ID 不能重复")
        if self.created_revision > self.updated_revision:
            raise ValueError("事项修订顺序无效")
        for item in [*self.attempts, *self.reviews]:
            if any(key not in evidence for key in item.evidence_ids):
                raise ValueError("事项引用了不存在的证据")
        for review in self.reviews:
            for product in review.experience_use.products if review.experience_use else []:
                stage_sources: set[str] = set()
                for ids in (product.generated_evidence_ids, product.tested_evidence_ids,
                            product.loaded_evidence_ids):
                    refs: set[str] = set()
                    for key in ids:
                        if key not in review.evidence_ids or key not in evidence:
                            raise ValueError("产物须引用本次回查的原事项证据")
                        proof = evidence[key]
                        if proof.kind not in {"tool_result", "human_check"} or not proof.sources:
                            raise ValueError("产物状态须有实际工具结果或人工核验，不能使用完成声明")
                        refs.update(ref.model_dump_json() for ref in proof.sources)
                    if refs & stage_sources:
                        raise ValueError("产物生成、测试、加载须分别有依据，不能复用同一摘录升级状态")
                    stage_sources.update(refs)
                if not any(product.path in ref.excerpt for key in product.generated_evidence_ids
                           for ref in evidence[key].sources):
                    raise ValueError("产物路径须能在原生成依据中核对，不能借推荐位置补造")
            if review.state != "resolved":
                continue
            checked = any(
                evidence[key].kind != "agent_claim"
                and evidence[key].outcome == "passed"
                for key in review.evidence_ids
            )
            if not checked or review.remaining_questions:
                raise ValueError("仍有待核验范围或仅有完成声明，不能核销事项")
        return self


class TaskNoteMessageRange(TaskNoteModel):
    first_message_id: TaskNoteId
    last_message_id: TaskNoteId


class TaskNoteInputSelection(TaskNoteModel):
    requested_range: TaskNoteMessageRange | None
    included_sources: list[TaskNoteSourceKey]
    omitted_source_count: int = Field(ge=0, strict=True)
    omitted_report_count: int = Field(ge=0, strict=True)


class TaskNoteCompactionEvent(TaskNoteModel):
    """A retained public boundary, not its hidden digest or a diagnosis."""
    key: MessageSourceKey
    time: str | None
    turn_id: TaskNoteId | None


class TaskNoteSourceRange(TaskNoteModel):
    captured_at: str
    first_message_id: TaskNoteId | None
    last_message_id: TaskNoteId | None
    coverage: Literal["retained_scope", "partial"]
    limitations: list[str]
    input_selection: TaskNoteInputSelection | None = None
    compactions: list[TaskNoteCompactionEvent] = Field(default_factory=list)

    @model_serializer(mode="wrap")
    def preserve_legacy_shape(self, handler):
        data = handler(self)
        if self.input_selection is None:
            data.pop("input_selection", None)
        if not self.compactions:
            data.pop("compactions", None)
        return data

    @model_validator(mode="after")
    def compaction_identities_are_unique(self) -> Self:
        if len({(event.key.run_id, event.key.message_id) for event in self.compactions}) != len(self.compactions):
            raise ValueError("同一来源范围不能重复计入同一压缩位置")
        return self


class TaskNoteRequestUsage(TaskNoteModel):
    format: Literal["openai", "anthropic", "openai_images"]
    inputTokens: int | None = Field(default=None, ge=0, strict=True)
    outputTokens: int | None = Field(default=None, ge=0, strict=True)
    cacheReadTokens: int | None = Field(default=None, ge=0, strict=True)
    cacheWriteTokens: int | None = Field(default=None, ge=0, strict=True)
    reasoningTokens: int | None = Field(default=None, ge=0, strict=True)
    inputTextTokens: int | None = Field(default=None, ge=0, strict=True)
    inputImageTokens: int | None = Field(default=None, ge=0, strict=True)
    outputTextTokens: int | None = Field(default=None, ge=0, strict=True)
    outputImageTokens: int | None = Field(default=None, ge=0, strict=True)


class TaskNoteProviderError(TaskNoteModel):
    """Normalized transport metadata, never a raw provider error body."""

    source: Literal["stream", "json", "http"]
    category: Literal["unknown", "quota", "authentication", "rate_limit", "unavailable", "invalid_request"]
    code: str | None = None
    type: str | None = None
    reportedStatus: int | None = Field(default=None, ge=400, le=599, strict=True)


class TaskNoteRequestAttempt(TaskNoteModel):
    number: int = Field(ge=1, strict=True)
    transport: Literal["stream", "json"]
    startedAt: str
    elapsedMs: float = Field(ge=0, allow_inf_nan=False)
    status: Literal["completed", "failed", "cancelled"]
    httpStatus: int | None = Field(default=None, ge=100, le=599, strict=True)
    errorType: str | None = None
    providerError: TaskNoteProviderError | None = None
    providerResponseIds: list[str] | None = None
    providerResponseHeaders: dict[str, str] | None = None
    failurePhase: Literal["connect", "response_headers", "stream_read", "json_read", "parse", "cancel", "unknown"] | None = None
    retryReason: Literal["stream_http_fallback", "stream_transport_fallback", "retryable_http_status", "pre_response_transport", "readonly_stream_interrupted", "readonly_empty_response"] | None = None
    usage: TaskNoteRequestUsage | None


class TaskNoteInputPart(TaskNoteModel):
    kind: Literal["system", "user", "assistant", "tool", "tool_calls", "tool_definitions", "other"]
    items: int = Field(ge=0, strict=True)
    characters: int = Field(ge=0, strict=True)
    estimatedTokens: int = Field(ge=0, strict=True)


class TaskNoteInputSource(TaskNoteModel):
    kind: Literal["message", "attachment", "task_record", "tool_result"]
    id: str = Field(min_length=1)
    characters: int = Field(ge=0, strict=True)
    messageIndex: int = Field(ge=0, strict=True)
    messageEstimatedTokens: int | None = Field(default=None, ge=0, strict=True)


class TaskNoteInputSources(TaskNoteModel):
    items: list[TaskNoteInputSource] = Field(max_length=128)
    omitted: int = Field(ge=0, strict=True)
    unattributedMessages: int = Field(ge=0, strict=True)


class TaskNoteInputComposition(TaskNoteModel):
    measurement: Literal["text_heuristic_v1"]
    parts: list[TaskNoteInputPart] = Field(max_length=7)
    unmeasuredBlocks: int = Field(ge=0, strict=True)
    sources: TaskNoteInputSources | None = None


class TaskNoteMeasuredRequest(TaskNoteModel):
    id: TaskNoteId
    sequence: int = Field(ge=1, strict=True)
    provider: str
    model: str
    purpose: Literal["task_record_update", "task_record_check"]
    status: Literal["completed", "failed", "cancelled"]
    attempts: list[TaskNoteRequestAttempt]
    inputComposition: TaskNoteInputComposition | None = None


class TaskNoteRequestMeasurements(TaskNoteModel):
    requests: list[TaskNoteMeasuredRequest] = Field(max_length=128)
    omitted: int = Field(ge=0, strict=True)
    incomplete: int = Field(ge=0, strict=True)


class TaskNoteUpdateMeasurement(TaskNoteModel):
    """Last saved update receipt, not evidence entries or a request ledger."""
    request_id: TaskNoteId
    document_id: TaskNoteId
    revision: int = Field(ge=1, strict=True)
    measured: TaskNoteRequestMeasurements


class TaskNoteEvolutionEvidenceRef(TaskNoteModel):
    entry_id: TaskNoteId
    evidence_id: TaskNoteId


class TaskNoteObservationResponse(TaskNoteModel):
    entry_id: TaskNoteId
    response: TaskNoteStatement


TaskNoteEvolutionNodeKind = Literal["goal", "stage", "turn", "branch", "compaction"]


class TaskNoteEvolutionPosition(TaskNoteModel):
    kind: TaskNoteEvolutionNodeKind
    origin_node_id: TaskNoteId | None
    after_node_id: TaskNoteId | None
    before_node_id: TaskNoteId | None

    @model_validator(mode="after")
    def position_has_one_relationship(self) -> Self:
        if self.kind == "branch":
            if self.origin_node_id is None or self.after_node_id is not None or self.before_node_id is not None:
                raise ValueError("支线须给分出点，不同时指定主线位置")
        elif self.origin_node_id is not None:
            raise ValueError("主线节点不另有分出点")
        return self


class TaskNoteEvolutionStructure(TaskNoteModel):
    previous: TaskNoteEvolutionPosition
    corrected: TaskNoteEvolutionPosition
    reason: TaskNoteStatement


class TaskNoteEvolutionReport(TaskNoteModel):
    """A saved interpretation, not a live task/engine status."""
    summary: TaskNoteStatement
    instruction: TaskNoteStatement | None
    choice: TaskNoteStatement | None
    result: TaskNoteStatement | None
    status: Literal["unknown", "running", "awaiting", "blocked", "verified", "deferred", "cancelled"]
    evidence_refs: list[TaskNoteEvolutionEvidenceRef]
    remaining_questions: list[TaskNoteStatement]
    return_to_node_id: TaskNoteId | None
    observation_responses: list[TaskNoteObservationResponse] = Field(default_factory=list)
    structure: TaskNoteEvolutionStructure | None = None

    @model_serializer(mode="wrap")
    def preserve_legacy_shape(self, handler):
        data = handler(self)
        if self.structure is None:
            data.pop("structure", None)
        return data


class TaskNoteEvolutionReportRevision(TaskNoteEvolutionReport):
    created_revision: int = Field(ge=1, strict=True)


class TaskNoteEvolutionNode(TaskNoteModel):
    id: TaskNoteId
    kind: TaskNoteEvolutionNodeKind
    title: str = Field(min_length=1)
    origin_node_id: TaskNoteId | None
    reports: list[TaskNoteEvolutionReportRevision] = Field(min_length=1)


class TaskNoteKeyDocument(TaskNoteModel):
    """A sourced historical document reference, not the current file or an acceptance result."""
    title: str = Field(min_length=1)
    location: str = Field(min_length=1, max_length=2048)
    purpose: TaskNoteStatement
    requirement_refs: list[TaskNoteRequirementRef] = Field(default_factory=list)
    decision_refs: list[TaskNoteEvolutionTarget] = Field(default_factory=list)
    version: TaskNoteStatement | None = None

    @model_validator(mode="after")
    def location_and_version_are_recorded(self) -> Self:
        if not self.title.strip() or not any(self.location in ref.excerpt for ref in self.purpose.sources):
            raise ValueError("关键文档的位置须能在用途的来源摘录中核对")
        if self.version is not None and (self.version.basis != "source" or not self.version.text.strip()
                or not any(self.version.text in ref.excerpt and self.location in ref.excerpt for ref in self.version.sources)):
            raise ValueError("文档版本须来自实际保留摘录，不能由归纳猜测")
        return self


class TaskNoteEvolutionSummary(TaskNoteModel):
    statement: TaskNoteStatement
    source_range: TaskNoteSourceRange
    created_revision: int = Field(ge=1, strict=True)
    acceptance: TaskNoteAcceptance | None = None
    documents: list[TaskNoteKeyDocument] = Field(default_factory=list)

    @model_serializer(mode="wrap")
    def preserve_legacy_shape(self, handler):
        data = handler(self)
        if self.acceptance is None:
            data.pop("acceptance", None)
        if not self.documents:
            data.pop("documents", None)
        return data


class TaskNoteEvolution(TaskNoteModel):
    summaries: list[TaskNoteEvolutionSummary] = Field(min_length=1)
    mainline: list[TaskNoteId] = Field(min_length=1)
    nodes: list[TaskNoteEvolutionNode] = Field(min_length=1)


def _evolution_structure_frames(evolution: TaskNoteEvolution) -> Iterator[
    tuple[int, list[str], dict[str, TaskNoteEvolutionNode], list[tuple[TaskNoteEvolutionNode, TaskNoteEvolutionReportRevision]]]
]:
    """Replay creations and atomic corrections; later nodes cannot invalidate old positions."""
    events: dict[int, list[tuple[TaskNoteEvolutionNode, TaskNoteEvolutionReportRevision]]] = {}
    for node in evolution.nodes:
        for report in node.reports:
            events.setdefault(report.created_revision, []).append((node, report))
    mainline: list[str] = []
    nodes: dict[str, TaskNoteEvolutionNode] = {}
    for revision, reports in sorted(events.items()):
        # A correction describes the saved position supplied before this update,
        # not a position changed by nodes created in the same atomic revision.
        prior_positions = {}
        for node, report in reports:
            if report.structure and node.id in nodes:
                index = mainline.index(node.id) if node.id in mainline else None
                prior_positions[node.id] = TaskNoteEvolutionPosition(
                    kind=nodes[node.id].kind, origin_node_id=nodes[node.id].origin_node_id,
                    after_node_id=mainline[index - 1] if index is not None and index > 0 else None,
                    before_node_id=mainline[index + 1] if index is not None and index + 1 < len(mainline) else None,
                )
        # New original mainline nodes retain their saved order around existing nodes.
        # The base list never changes a previously corrected node's kind or origin.
        for node, _ in reports:
            if node.id not in nodes:
                nodes[node.id] = node.model_copy()
                if node.kind != "branch":
                    following = evolution.mainline[evolution.mainline.index(node.id) + 1:]
                    anchor = next((item for item in following if item in mainline), None)
                    mainline.insert(mainline.index(anchor) if anchor else len(mainline), node.id)
        corrections = [(node.id, report.structure) for node, report in reports if report.structure]
        for node_id, correction in corrections:
            node = nodes[node_id]
            index = mainline.index(node_id) if node_id in mainline else None
            previous = TaskNoteEvolutionPosition(
                kind=node.kind, origin_node_id=node.origin_node_id,
                after_node_id=mainline[index - 1] if index is not None and index > 0 else None,
                before_node_id=mainline[index + 1] if index is not None and index + 1 < len(mainline) else None,
            )
            # Previously saved records may include same-revision creations in
            # `previous`; retain that exact historical form without migrating it.
            if (correction.previous not in (prior_positions.get(node_id), previous)
                    or correction.corrected == correction.previous):
                raise ValueError("归属更正须对应当时有效关系，不能恢复过期位置或无变化重复更正")
            if node.reports[0].created_revision == revision:
                raise ValueError("新增节点直接给正确关系，不同时制造一条历史更正")
        changed_ids = {node_id for node_id, _ in corrections}
        mainline = [node_id for node_id in mainline if node_id not in changed_ids]
        pending = []
        for node_id, correction in corrections:
            position = correction.corrected
            if node_id in {position.origin_node_id, position.after_node_id, position.before_node_id}:
                raise ValueError("归属更正不能指向自身")
            nodes[node_id] = nodes[node_id].model_copy(update={
                "kind": position.kind, "origin_node_id": position.origin_node_id,
            })
            if position.kind != "branch":
                pending.append((node_id, position))
        # Neighbour references can depend on another correction in this same revision.
        while pending:
            for node_id, position in pending:
                if (position.after_node_id is not None and position.after_node_id not in mainline
                        or position.before_node_id is not None and position.before_node_id not in mainline):
                    continue
                index = mainline.index(position.after_node_id) + 1 if position.after_node_id else 0
                before = mainline[index] if index < len(mainline) else None
                if before != position.before_node_id:
                    continue
                mainline.insert(index, node_id)
                pending.remove((node_id, position))
                break
            else:
                raise ValueError("更正后的主线位置缺失、不是相邻位置或形成循环")
        if not mainline or set(mainline) != {node_id for node_id, node in nodes.items() if node.kind != "branch"}:
            raise ValueError("有效主线须恰好包含所有非支线节点")
        if any(node.kind == "branch" and node.origin_node_id not in mainline for node in nodes.values()):
            raise ValueError("支线分出点须仍在主线；关联支线需同次明确更正，不能隐式搬动")
        if any(node.kind != "branch" and node.origin_node_id is not None for node in nodes.values()):
            raise ValueError("主线节点不另有分出点")
        yield revision, mainline, nodes, reports


def project_task_note_evolution(evolution: TaskNoteEvolution) -> TaskNoteEvolution:
    """Current reading projection only; stored original structure and reports stay intact."""
    if not any(report.structure for node in evolution.nodes for report in node.reports):
        return evolution
    for _, mainline, nodes, _ in _evolution_structure_frames(evolution):
        pass
    return evolution.model_copy(update={"mainline": mainline, "nodes": [nodes[node.id] for node in evolution.nodes]})


class TaskNoteCheckFindingContent(TaskNoteModel):
    """A sourced comparison, not a Runtime status or an execution instruction."""
    conclusion: TaskNoteStatement
    agreement: TaskNoteStatement
    change: TaskNoteStatement
    impact: TaskNoteStatement
    next_step: TaskNoteNextStep
    target: TaskNoteEvolutionTarget | None = None
    requirement_refs: list[TaskNoteRequirementRef] = Field(default_factory=list)

    @model_validator(mode="after")
    def interpretation_is_not_fact(self) -> Self:
        if self.conclusion.basis != "inference" or self.impact.basis != "inference":
            raise ValueError("检查结论及影响须标明分析判断，不能冒充执行事实")
        return self


class TaskNoteCheckFinding(TaskNoteCheckFindingContent):
    id: TaskNoteId


class TaskNoteDocumentSegment(TaskNoteModel):
    first_line: int = Field(ge=1, strict=True)
    last_line: int = Field(ge=1, strict=True)
    text: str = Field(min_length=1, max_length=8000)

    @model_validator(mode="after")
    def lines_match_actual_text(self) -> Self:
        if len(self.text.splitlines()) != self.last_line - self.first_line + 1:
            raise ValueError("文档读取片段须保留实际行范围")
        return self


class TaskNoteDocumentRead(TaskNoteModel):
    """Bounded check evidence; never a current-file alias or a version store."""
    key: FileSourceKey
    title: str
    captured_at: str
    status: Literal["read", "unavailable"]
    total_lines: int | None = Field(default=None, ge=0, strict=True)
    segments: list[TaskNoteDocumentSegment] = Field(max_length=6)
    limitations: list[str]

    @model_validator(mode="after")
    def captured_scope_is_consistent(self) -> Self:
        if self.status == "unavailable":
            if self.segments or self.total_lines is not None or not self.limitations:
                raise ValueError("未读文档须保留缺口，不能带已读正文或行数")
            return self
        if self.total_lines is None or sum(len(item.text) for item in self.segments) > 8000:
            raise ValueError("文档读取须保留实际总行数且选材有界")
        last = 0
        for item in self.segments:
            if item.first_line <= last or item.last_line > self.total_lines:
                raise ValueError("文档读取片段不能重叠或越过原文件范围")
            last = item.last_line
        if sum(item.last_line - item.first_line + 1 for item in self.segments) != self.total_lines and not self.limitations:
            raise ValueError("未选入的文档范围须保留说明")
        return self


class TaskNoteCheckReport(TaskNoteModel):
    request_id: TaskNoteId
    created_revision: int = Field(ge=1, strict=True)
    source_range: TaskNoteSourceRange
    range: TaskNoteMessageRange | None
    entry_ids: list[TaskNoteId] | None
    focus: TaskNoteEvolutionTarget | None
    findings: list[TaskNoteCheckFinding]
    unknowns: list[TaskNoteStatement]
    document_reads: list[TaskNoteDocumentRead] = Field(default_factory=list, max_length=3)

    @model_serializer(mode="wrap")
    def preserve_legacy_shape(self, handler):
        data = handler(self)
        if not self.document_reads:
            data.pop("document_reads", None)
        return data


class TaskNotesDocument(TaskNoteModel):
    id: TaskNoteId
    run_id: TaskRunId
    revision: int = Field(ge=0, strict=True)
    updated_at: str
    last_update_request_id: TaskNoteId | None
    source_range: TaskNoteSourceRange | None
    entries: list[TaskNoteEntry]
    evolution: TaskNoteEvolution | None = None
    checks: list[TaskNoteCheckReport] = Field(default_factory=list)
    experiences: list[TaskNoteSavedExperience] = Field(default_factory=list)

    @model_serializer(mode="wrap")
    def preserve_unchecked_shape(self, handler):
        data = handler(self)
        if not self.checks:
            data.pop("checks", None)
        if not self.experiences:
            data.pop("experiences", None)
        return data

    @model_validator(mode="after")
    def entries_are_consistent(self) -> Self:
        ids = {entry.id for entry in self.entries}
        if len(ids) != len(self.entries):
            raise ValueError("事项 ID 不能重复")
        for entry in self.entries:
            if entry.updated_revision > self.revision:
                raise ValueError("事项修订不能晚于文档")
            if any(link.entry_id not in ids for link in entry.relations):
                raise ValueError("事项关系指向不存在的事项")
        self._validate_requirements()
        if self.evolution is not None:
            self._validate_evolution()
        elif any(entry.evolution_target for entry in self.entries):
            raise ValueError("更正须关联已有任务走向")
        self._validate_checks()
        ranges = [self.source_range, *(check.source_range for check in self.checks)]
        if self.evolution:
            ranges.extend(summary.source_range for summary in self.evolution.summaries)
        if any(event.key.run_id != self.run_id for scope in ranges if scope for event in scope.compactions):
            raise ValueError("压缩位置须属于本记录的任务")
        self._validate_corrections()
        for entry in self.entries:
            for review in entry.reviews:
                if review.experience_use and review.experience_use.message.run_id != self.run_id:
                    raise ValueError("经验回查须引用本次任务的实际用户消息")
        seen = set()
        for experience in self.experiences:
            if experience.id in seen:
                raise ValueError("经验 ID 不能重复")
            seen.add(experience.id)
            previous = 0
            for revision in experience.revisions:
                ref = revision.experience.reference
                if revision.experience.content is None or not previous < revision.created_revision <= self.revision or ref is None or (
                    ref.run_id, ref.document_id, ref.experience_id, ref.revision
                ) != (self.run_id, self.id, experience.id, revision.created_revision):
                    raise ValueError("经验修订须沿本记录保存身份，不能偷换旧内容")
                previous = revision.created_revision
        return self

    def _validate_corrections(self) -> None:
        nodes = {node.id: node for node in self.evolution.nodes} if self.evolution else {}
        checks = {check.request_id: check for check in self.checks}
        for entry in self.entries:
            for review in entry.reviews:
                correction = review.correction
                if correction is None:
                    continue
                if correction.message.run_id != self.run_id:
                    raise ValueError("纠偏回查须引用本任务的实际用户消息")
                target = correction.target
                if target and (target.node_id not in nodes or not any(
                    report.created_revision == target.report_revision
                    for report in nodes[target.node_id].reports
                )):
                    raise ValueError("纠偏须保留存在的原解释修订")
                if correction.check:
                    check = checks.get(correction.check.request_id)
                    finding = next((item for item in check.findings if item.id == correction.check.finding_id), None) if check else None
                    if finding is None or finding.target != target or finding.requirement_refs != correction.requirement_refs:
                        raise ValueError("纠偏须关联原检查发现及其范围，不能偷换判断")
                if review.state == "resolved" and (
                    correction.action is None or review.requirement_ref is None
                    or review.requirement_ref not in correction.requirement_refs
                ):
                    raise ValueError("纠偏核销须有后续行动及该纠偏范围的具体验收核对")

    def _validate_checks(self) -> None:
        revisions = [check.created_revision for check in self.checks]
        if revisions != sorted(set(revisions)) or any(value > self.revision for value in revisions):
            raise ValueError("检查修订须递增且不晚于文档")
        if len({check.request_id for check in self.checks}) != len(self.checks):
            raise ValueError("同一请求不能重复保存检查")
        findings = [finding for check in self.checks for finding in check.findings]
        if len({finding.id for finding in findings}) != len(findings):
            raise ValueError("检查发现身份不能重复")
        entries = {entry.id: entry for entry in self.entries}
        nodes = {node.id: node for node in self.evolution.nodes} if self.evolution else {}
        for check in self.checks:
            if len({item.key.path for item in check.document_reads}) != len(check.document_reads) or any(
                (item.key.run_id, item.key.document_id, item.key.request_id) != (self.run_id, self.id, check.request_id)
                for item in check.document_reads
            ):
                raise ValueError("文档读取须固定本任务、记录、检查请求与唯一文件位置")
            if check.entry_ids is not None and not set(check.entry_ids) <= entries.keys():
                raise ValueError("检查所选事项不在记录中")
            for target in [check.focus, *(finding.target for finding in check.findings)]:
                if target is None:
                    continue
                node = nodes.get(target.node_id)
                if node is None or not any(
                    report.created_revision == target.report_revision < check.created_revision
                    for report in node.reports
                ):
                    raise ValueError("检查须关联当时已有的具体节点解释")
            for finding in check.findings:
                if check.focus is not None and finding.target is not None and finding.target != check.focus:
                    raise ValueError("局部检查不能关联其他节点")
                for ref in finding.requirement_refs:
                    entry = entries.get(ref.entry_id)
                    if (entry is None or check.entry_ids is not None and ref.entry_id not in check.entry_ids
                            or not any(item.id == ref.requirement_id and item.revision == ref.revision
                                       and ref.revision < check.created_revision for item in entry.requirements)):
                        raise ValueError("检查须引用当时范围内已有的具体要求修订")

    def _validate_requirements(self) -> None:
        requirements = {}
        current = {}
        for entry in self.entries:
            for item in entry.requirements:
                if item.id is None:
                    continue
                ref = (entry.id, item.id, item.revision)
                prior = current.get((entry.id, item.id))
                if (ref in requirements or item.revision > entry.updated_revision
                        or prior and (item.revision <= prior.revision or any(
                            getattr(item, field) != getattr(prior, field)
                            for field in ("text", "purpose", "applicability", "replaces")
                        ))):
                    raise ValueError("要求修订须递增；实质变化须建立新要求并保留旧正文")
                requirements[ref] = item
                current[(entry.id, item.id)] = item

        def resolve(ref: TaskNoteRequirementRef) -> TaskNoteRequirement:
            item = requirements.get((ref.entry_id, ref.requirement_id, ref.revision))
            if item is None:
                raise ValueError("要求引用指向不存在的具体修订")
            return item

        replacements = {}
        for ref, item in requirements.items():
            if item.replaces:
                prior = resolve(item.replaces)
                target = (item.replaces.entry_id, item.replaces.requirement_id)
                identity = ref[:2]
                if (identity == target or item.replaces.revision > item.revision
                        or prior.purpose != item.purpose or item.change_reason is None):
                    raise ValueError("替代须同用途、保留原因，不能自指或引用未来修订")
                if (prior.applicability and prior.applicability.kind == "task"
                        and (item.applicability is None or item.applicability.kind != "task")):
                    raise ValueError("局部或未知范围的要求不能替代整项任务约定")
                replacements[identity] = target
        for identity in replacements:
            seen = set()
            while identity in replacements:
                if identity in seen:
                    raise ValueError("要求替代关系不能形成循环")
                seen.add(identity)
                identity = replacements[identity]
        for entry in self.entries:
            evidence = {item.id: item for item in entry.evidence}
            for review in entry.reviews:
                if review.correction:
                    for ref in review.correction.requirement_refs:
                        resolve(ref)
                if review.requirement_ref:
                    requirement = resolve(review.requirement_ref)
                    if requirement.purpose != "acceptance":
                        raise ValueError("验收核对须指向具体验收要求，不是目标或方法")
                    if review.state == "resolved" and (
                        not any(source.key == original.key for source in review.sources
                                for original in requirement.sources)
                        or not any(source.key == proof.key for source in review.sources
                                   for key in review.evidence_ids if evidence[key].outcome == "passed"
                                   and evidence[key].kind in {"tool_result", "human_check"}
                                   for proof in evidence[key].sources)
                    ):
                        raise ValueError("核销须同时引用该验收约定与同范围实际通过证据")
        for summary in self.evolution.summaries if self.evolution else []:
            for document in summary.documents:
                refs = document.requirement_refs
                if len({(ref.entry_id, ref.requirement_id, ref.revision) for ref in refs}) != len(refs):
                    raise ValueError("关键文档不能重复引用同一要求修订")
                for ref in refs:
                    resolve(ref)
                    if ref.revision > summary.created_revision:
                        raise ValueError("关键文档不能引用未来要求修订")
            scope = summary.acceptance
            if not scope:
                continue
            for refs, purpose in [(scope.goal_refs, "goal"), (scope.requirement_refs, "acceptance")]:
                identities = [(ref.entry_id, ref.requirement_id, ref.revision) for ref in refs]
                if len(set(identities)) != len(identities):
                    raise ValueError("完整验收范围不能重复引用要求")
                if any(resolve(ref).purpose != purpose or resolve(ref).state != "confirmed"
                       or ref.revision > summary.created_revision for ref in refs):
                    raise ValueError("完整验收须引用当时已确认的目标与验收要求")

    def _validate_evolution(self) -> None:
        evolution = self.evolution
        nodes = {node.id: node for node in evolution.nodes}
        for summary in evolution.summaries:
            if len({document.location for document in summary.documents}) != len(summary.documents):
                raise ValueError("同次不能为相同文档位置保存多份解释")
            for document in summary.documents:
                refs = document.decision_refs
                if len({(ref.node_id, ref.report_revision) for ref in refs}) != len(refs):
                    raise ValueError("关键文档不能重复引用同一决定")
                for ref in refs:
                    node = nodes.get(ref.node_id)
                    if node is None or ref.report_revision > summary.created_revision or not any(
                        report.created_revision == ref.report_revision and report.choice is not None
                        for report in node.reports
                    ):
                        raise ValueError("关键文档须引用当时已记录的具体决定，不能猜测最新解释")
        observations = {entry.id: entry for entry in self.entries if entry.evolution_target}
        for entry in observations.values():
            target = entry.evolution_target
            node = nodes.get(target.node_id)
            if (entry.origin != "manual" or node is None or not any(
                report.created_revision == target.report_revision < entry.created_revision
                for report in node.reports
            )):
                raise ValueError("更正须关联原节点的已有解释，不能改写执行事实")
        mainline = evolution.mainline
        if len(nodes) != len(evolution.nodes) or len(set(mainline)) != len(mainline):
            raise ValueError("走向节点及主线身份不能重复")
        if set(mainline) != {node.id for node in evolution.nodes if node.kind != "branch"}:
            raise ValueError("主线必须恰好包含所有非支线节点")
        evidence = {(entry.id, item.id): item for entry in self.entries for item in entry.evidence}
        revisions = [item.created_revision for item in evolution.summaries]
        if revisions != sorted(set(revisions)) or revisions[-1] > self.revision:
            raise ValueError("总览修订顺序无效")
        for node in evolution.nodes:
            revisions = [report.created_revision for report in node.reports]
            if revisions != sorted(set(revisions)) or revisions[-1] > self.revision:
                raise ValueError("节点解释修订顺序无效")
            for report in node.reports:
                responses = report.observation_responses
                if len({item.entry_id for item in responses}) != len(responses):
                    raise ValueError("同一解释不能重复回应一条更正")
                for item in responses:
                    entry = observations.get(item.entry_id)
                    if (entry is None or entry.evolution_target.node_id != node.id
                            or entry.created_revision >= report.created_revision or not any(
                                ref.key.kind == "entry" and ref.key.run_id == self.run_id
                                and ref.key.document_id == self.id and ref.key.entry_id == entry.id
                                for ref in item.response.sources
                            )):
                        raise ValueError("整理回应必须指向本节点先前的人工更正及其来源")
                refs = [(ref.entry_id, ref.evidence_id) for ref in report.evidence_refs]
                if any(ref not in evidence for ref in refs):
                    raise ValueError("走向引用了不存在的事项证据")
                if report.status == "verified" and (
                    report.result is None or report.remaining_questions or not any(
                        evidence[ref].kind in {"tool_result", "human_check"}
                        and evidence[ref].outcome == "passed" for ref in refs
                    )
                ):
                    raise ValueError("有范围的核验必须有实际通过证据、结果且没有未核验疑问")
                if report.status == "verified" and not any(
                    item.key == source.key
                    for ref in refs if evidence[ref].kind in {"tool_result", "human_check"}
                    and evidence[ref].outcome == "passed"
                    for item in evidence[ref].sources for source in report.result.sources
                ):
                    raise ValueError("核验结果必须引用所关联的实际通过证据，不能借用无关成功")
        # Return links are historical: validate against that report's effective graph,
        # not today's corrected kind/origin or a later reordered mainline.
        for _, mainline, effective, reports in _evolution_structure_frames(evolution):
            positions = {node_id: index for index, node_id in enumerate(mainline)}
            for node, report in reports:
                target = report.return_to_node_id
                current = effective[node.id]
                if target is not None and (current.kind != "branch" or target not in positions
                        or positions[target] < positions[current.origin_node_id]):
                    raise ValueError("回归须指向当时分出位置或之后的主线，不表示已核验")


class TaskNoteCapturedSource(TaskNoteModel):
    key: TaskNoteSourceKey
    text: str
    # Whitelisted public evidence, not a raw Runtime snapshot.
    data: dict[str, Any]
    limitations: list[str]


class TaskNoteToolStatistics(TaskNoteModel):
    total: int
    completed: int
    failed: int
    cancelled: int
    awaiting: int
    running: int
    rejected: int
    unknown: int
    # failed / (completed + failed); None when no terminal outcomes exist.
    failure_rate: float | None


class TaskNoteDiagnosticAvailability(TaskNoteModel):
    tool_duration: Literal["unavailable", "partial"]
    request_usage: Literal["unavailable", "partial"]
    context_composition: Literal["unavailable", "partial"]
    skill_usage: Literal["explicit_only"]


class TaskNoteDiagnostics(TaskNoteModel):
    run_id: TaskRunId
    source_range: TaskNoteSourceRange
    sources: list[TaskNoteCapturedSource]
    tool_statistics: TaskNoteToolStatistics
    availability: TaskNoteDiagnosticAvailability


class TaskNoteUpdateRequest(TaskNoteModel):
    request_id: TaskNoteId
    document_id: TaskNoteId | None
    expected_revision: int = Field(ge=0, strict=True)
    range: TaskNoteMessageRange | None
    entry_ids: list[TaskNoteId] | None
    # Older saved receipts lack this field. New operations require an explicit
    # session choice; None is compatibility, never the global default model.
    model_id: str | None = Field(default=None, min_length=1, max_length=512)
    purpose: Literal["organize", "check"] = "organize"
    focus: TaskNoteEvolutionTarget | None = None

    @model_validator(mode="after")
    def focus_is_for_check(self) -> Self:
        if self.focus is not None and self.purpose != "check":
            raise ValueError("节点关注对象仅用于显式检查")
        return self

    @model_serializer(mode="wrap")
    def preserve_ordinary_shape(self, handler):
        data = handler(self)
        if self.purpose == "organize":
            data.pop("purpose", None)
        if self.focus is None:
            data.pop("focus", None)
        return data


class TaskNoteCancelRequest(TaskNoteModel):
    request_id: TaskNoteId


class TaskNoteObservationRequest(TaskNoteModel):
    request_id: TaskNoteId
    document_id: TaskNoteId | None
    expected_revision: int = Field(ge=0, strict=True)
    text: str = Field(min_length=1, max_length=40000)
    sources: list[TaskNoteSourceRef]
    related_entry_ids: list[TaskNoteId]
    evolution_target: TaskNoteEvolutionTarget | None = None

    @model_validator(mode="after")
    def observation_has_content(self) -> Self:
        if not self.text.strip():
            raise ValueError("观察内容不能为空")
        if len(self.text) + sum(len(ref.excerpt) for ref in self.sources) > 40000:
            raise ValueError("观察及摘录超过 40000 字符，请缩小内容范围")
        return self


class TaskNoteClearConfirmation(TaskNoteModel):
    document_id: TaskNoteId
    revision: int = Field(ge=0, strict=True)
    entry_count: int = Field(ge=0, strict=True)
    observation_count: int = Field(ge=0, strict=True)


class TaskNoteLiveSelectionSource(TaskNoteModel):
    kind: Literal["live"]
    run_id: TaskRunId
    document_id: TaskNoteId
    revision: int = Field(ge=0, strict=True)


class TaskNoteCollectionSource(TaskNoteModel):
    kind: Literal["collection"]
    artifact_id: TaskNoteId


TaskNoteSelectionSource = Annotated[
    TaskNoteLiveSelectionSource | TaskNoteCollectionSource,
    Field(discriminator="kind"),
]


class TaskNoteSelection(TaskNoteModel):
    selection_id: TaskNoteId
    source: TaskNoteSelectionSource
    selected_at: str
    entries: list[TaskNoteEntry]


class TaskNoteTraceSource(TaskNoteModel):
    kind: Literal["trace"]
    run_id: TaskRunId
    captured_at: str


class TaskNoteExperienceRecommendation(TaskNoteModel):
    carrier: Literal["document", "dialogue", "skill", "agents", "workflow", "script", "test", "hook", "schedule", "expert", "project_memory"]
    reason: str = Field(min_length=1, max_length=2000)
    location: str | None
    trigger: str | None
    requirements: list[str] = Field(max_length=8)
    verification: list[str] = Field(min_length=1, max_length=8)


class TaskNoteExperienceContent(TaskNoteModel):
    """One practical draft; human card and transport text are projections of it."""
    kind: Literal["checklist", "workflow", "script", "prompt", "expert_method", "decision", "rule", "test", "pitfall", "prerequisite", "periodic", "content", "project_memory"]
    title: str = Field(min_length=1, max_length=160)
    scenario: str = Field(min_length=1, max_length=2000)
    when_to_use: str = Field(
        min_length=1, max_length=2000,
        description="触发时机，多个时机可择一触发，用‘或’表达；不是必须同时发生的前提。",
    )
    body: str = Field(min_length=1, max_length=16000)
    applicable_when: list[str] = Field(
        min_length=1, max_length=8,
        description="共同必要前提，每项都须满足；择一触发的场景写在 when_to_use，不分拆成多项。",
    )
    not_applicable_when: list[str] = Field(
        max_length=8,
        description="排除整份经验的条件，任一成立即不适用；缺少某个替代时机不是排除条件，无则 []。",
    )
    failed_paths: list[str] = Field(max_length=8)
    result: TaskNoteStatement | None
    unknowns: list[str] = Field(max_length=8)
    recommendation: TaskNoteExperienceRecommendation

    @model_validator(mode="after")
    def concrete_draft(self) -> Self:
        if any(not text.strip() for text in [self.title, self.scenario, self.when_to_use, self.body,
                                             self.recommendation.reason, *self.applicable_when,
                                             *self.not_applicable_when, *self.failed_paths, *self.unknowns,
                                             *self.recommendation.requirements, *self.recommendation.verification]):
            raise ValueError("经验须有具体内容、适用条件和核对方式，不能保存占位项")
        if self.recommendation.carrier in {"hook", "schedule"} and not self.recommendation.trigger:
            raise ValueError("钩子或定时建议须说明实际触发前提，不表示已启用")
        return self


EXPERIENCE_KIND_LABELS = {
    "checklist": "检查清单", "workflow": "流程改进", "script": "脚本制作稿", "prompt": "提示词",
    "expert_method": "专家方法", "decision": "设计／决策", "rule": "规则差异", "test": "测试／验收",
    "pitfall": "避坑方法", "prerequisite": "前置经验", "periodic": "检查时机", "content": "实操总结",
    "project_memory": "项目记忆补充稿",
}
EXPERIENCE_CARRIER_LABELS = {
    "document": "文档／清单", "dialogue": "对话参考", "skill": "Skill 制作稿", "agents": "原规则文件差异",
    "workflow": "原工作流补充", "script": "项目脚本", "test": "测试用例", "hook": "钩子制作建议",
    "schedule": "定时检查建议", "expert": "已有专家的方法补充", "project_memory": "原项目记忆补充",
}


def task_note_experience_text(content: TaskNoteExperienceContent) -> str:
    """Canonical export/Composer body. Never maintain a competing free-text copy."""
    parts = [f"## {content.title}", f"{EXPERIENCE_KIND_LABELS[content.kind]} · 素材草稿，适用性待核对",
             f"### 什么时候用\n{content.when_to_use}\n\n{content.scenario}", f"### 具体内容\n{content.body}",
             "### 适用条件\n" + "\n".join(f"- {item}" for item in content.applicable_when)]
    for label, items in [("不适用", content.not_applicable_when), ("不要重复的路径", content.failed_paths)]:
        if items:
            parts.append(f"### {label}\n" + "\n".join(f"- {item}" for item in items))
    recommendation = content.recommendation
    parts.append(f"### 推荐用法\n{EXPERIENCE_CARRIER_LABELS[recommendation.carrier]}：{recommendation.reason}")
    if recommendation.location:
        parts.append(f"补充位置：{recommendation.location}")
    if recommendation.trigger:
        parts.append(f"使用时机：{recommendation.trigger}")
    if recommendation.requirements:
        parts.append("制作前提：\n" + "\n".join(f"- {item}" for item in recommendation.requirements))
    parts.append("怎样核对：\n" + "\n".join(f"- {item}" for item in recommendation.verification))
    parts.append(f"### 结果与边界\n{content.result.text if content.result else '未记录同范围结果，不能当作已验证方法。'}")
    if content.unknowns:
        parts.append("\n".join(f"- {item}" for item in content.unknowns))
    parts.append("保存的是可加工素材；不是规则生效、工具已安装或经验已有效。")
    return "\n\n".join(parts)


class TaskNoteExperienceReference(TaskNoteModel):
    run_id: TaskRunId
    document_id: TaskNoteId
    experience_id: TaskNoteId
    revision: int = Field(ge=1, strict=True)


class TaskNoteExperienceUsePointer(TaskNoteModel):
    message: MessageSourceKey
    material_id: TaskNoteId
    reference: TaskNoteExperienceReference | None = None

    @model_serializer(mode="wrap")
    def preserve_unreferenced_shape(self, handler):
        data = handler(self)
        if self.reference is None:
            data.pop("reference", None)
        return data


class TaskNoteExperienceUsesRequest(TaskNoteModel):
    reference: TaskNoteExperienceReference | None = None
    artifact_id: TaskNoteId | None = None

    @model_validator(mode="after")
    def one_origin(self) -> Self:
        if (self.reference is None) == (self.artifact_id is None):
            raise ValueError("请选择一份原经验或固定收藏")
        return self


class TaskNoteExperienceProduct(TaskNoteModel):
    """References into the original entry, not a product/status database."""

    path: str = Field(min_length=1, max_length=1024)
    generated_evidence_ids: list[TaskNoteId] = Field(min_length=1, max_length=8)
    tested_evidence_ids: list[TaskNoteId] = Field(default_factory=list, max_length=8)
    loaded_evidence_ids: list[TaskNoteId] = Field(default_factory=list, max_length=8)

    @field_validator("path")
    @classmethod
    def path_is_readable(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("产物须有可阅读的原路径")
        return value

    @model_validator(mode="after")
    def stages_have_separate_evidence(self) -> Self:
        keys = [*self.generated_evidence_ids, *self.tested_evidence_ids, *self.loaded_evidence_ids]
        if len(set(keys)) != len(keys):
            raise ValueError("产物生成、测试、加载不能重复引用同一证据升级状态")
        return self


class TaskNoteExperienceReview(TaskNoteModel):
    material_id: TaskNoteId
    message: MessageSourceKey
    context: Annotated[
        TaskNoteLiveSelectionSource | TaskNoteCollectionSource | TaskNoteTraceSource,
        Field(discriminator="kind"),
    ]
    reference: TaskNoteExperienceReference | None = None
    purpose: Literal["reference", "make"]
    title: str = Field(min_length=1, max_length=160)
    action: TaskNoteStatement | None
    conditions: TaskNoteStatement | None
    outcome: Literal["unknown", "effective", "not_applicable", "failed"]
    products: list[TaskNoteExperienceProduct] = Field(default_factory=list, max_length=6)

    @model_validator(mode="after")
    def products_belong_to_making(self) -> Self:
        if self.products and (self.purpose != "make" or self.action is None):
            raise ValueError("具体产物须来自本次制作用途的实际行动，不是参考建议")
        return self

    @model_serializer(mode="wrap")
    def preserve_unreferenced_shape(self, handler):
        data = handler(self)
        if self.reference is None:
            data.pop("reference", None)
        if not self.products:
            data.pop("products", None)
        return data


class TaskNoteExperience(TaskNoteModel):
    selection_id: TaskNoteId
    context: Annotated[
        TaskNoteLiveSelectionSource | TaskNoteCollectionSource | TaskNoteTraceSource,
        Field(discriminator="kind"),
    ]
    text: str
    sources: list[TaskNoteSourceRef]
    origin: Literal["user_selection"]
    correction: TaskNoteCorrectionContext | None = None
    content: TaskNoteExperienceContent | None = None
    reference: TaskNoteExperienceReference | None = None

    @model_validator(mode="after")
    def correction_has_live_origin(self) -> Self:
        if self.correction and (
            self.context.kind != "live"
            or self.correction.target and self.correction.target.report_revision > self.context.revision
            or any(ref.revision > self.context.revision for ref in self.correction.requirement_refs)
        ):
            raise ValueError("纠偏沿当前记录的固定修订；藏品或轨迹只能作为参考")
        if self.content is not None and (self.correction or self.text != task_note_experience_text(self.content)):
            raise ValueError("结构化经验与正文须同源；不能夹带纠偏意图或竞争正文")
        return self

    @model_serializer(mode="wrap")
    def preserve_reference_material(self, handler):
        data = handler(self)
        if self.correction is None:
            data.pop("correction", None)
        for field in ("content", "reference"):
            if getattr(self, field) is None:
                data.pop(field, None)
        return data


class TaskNoteExperienceRevision(TaskNoteModel):
    created_revision: int = Field(ge=1, strict=True)
    experience: TaskNoteExperience


class TaskNoteSavedExperience(TaskNoteModel):
    id: TaskNoteId
    revisions: list[TaskNoteExperienceRevision] = Field(min_length=1)


class TaskNoteExperienceExtractRequest(TaskNoteModel):
    request_id: TaskNoteId
    model_id: str = Field(min_length=1, max_length=512)
    document_id: TaskNoteId
    expected_revision: int = Field(ge=1, strict=True)
    experience: TaskNoteExperience
    instruction: str | None = Field(default=None, max_length=2000)
    purpose: Literal["extract"] = "extract"


class TaskNoteExperienceSaveRequest(TaskNoteModel):
    request_id: TaskNoteId
    document_id: TaskNoteId
    expected_revision: int = Field(ge=1, strict=True)
    experience: TaskNoteExperience
    experience_id: TaskNoteId | None = None


class TaskNoteExperienceCandidates(TaskNoteModel):
    candidates: list[TaskNoteExperience] = Field(max_length=3)
    reason: str | None


TaskNoteReview.model_rebuild()
TaskNotesDocument.model_rebuild()


class TaskNoteSelectionMaterial(TaskNoteModel):
    kind: Literal["task_note_selection"]
    selection: TaskNoteSelection


class TaskNoteExperienceUse(TaskNoteModel):
    purpose: Literal["reference", "make"]
    text: str = Field(min_length=1, max_length=2000)
    target_run_id: TaskRunId | None = None
    sources: list[TaskNoteSourceRef] | None = None

    @field_validator("text")
    @classmethod
    def nonblank_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("本次用法不能为空")
        return value

    @model_serializer(mode="wrap")
    def preserve_generic_use(self, handler):
        data = handler(self)
        if self.target_run_id is None:
            data.pop("target_run_id", None)
        if self.sources is None:
            data.pop("sources", None)
        return data


class TaskNoteExperienceMaterial(TaskNoteModel):
    kind: Literal["experience"]
    experience: TaskNoteExperience
    use: TaskNoteExperienceUse | None = None

    @model_validator(mode="after")
    def use_has_concrete_content(self) -> Self:
        if self.use and self.experience.content is None:
            raise ValueError("参考／制作用途只用于已提炼的具体经验")
        return self

    @model_serializer(mode="wrap")
    def preserve_legacy_material(self, handler):
        data = handler(self)
        if self.use is None:
            data.pop("use", None)
        return data


TaskNoteMaterial = Annotated[
    TaskNoteSelectionMaterial | TaskNoteExperienceMaterial,
    Field(discriminator="kind"),
]

_MATERIALS = TypeAdapter(list[TaskNoteMaterial])


def normalize_task_note_materials(value: Any) -> list[dict[str, Any]]:
    """Validate a user-chosen frozen payload at transport/persistence boundaries.

    No source lookups: a later source revision or deletion cannot rewrite what
    the user attached. Repeated IDs can only refer to identical frozen content.
    """
    if value is None:
        return []
    try:
        parsed = _MATERIALS.validate_python(value)
    except ValidationError as exc:
        raise TaskNoteError("INVALID_MATERIAL", "任务记录材料结构不正确") from exc
    unique: dict[str, dict[str, Any]] = {}
    count = 0
    characters = 0

    def body_size(item: Any) -> int:
        if isinstance(item, list):
            return sum(body_size(child) for child in item)
        if not isinstance(item, dict):
            return 0
        body_fields = {"title", "text", "excerpt", "result", "failure_reason"}
        return sum(
            len(child)
            if key in body_fields and isinstance(child, str)
            else body_size(child)
            for key, child in item.items()
        )

    for material in parsed:
        payload = material.model_dump(mode="json")
        content = payload[
            "selection" if material.kind == "task_note_selection" else "experience"
        ]
        selection_id = content["selection_id"]
        if selection_id in unique:
            if unique[selection_id] != payload:
                raise TaskNoteError(
                    "MATERIAL_CONFLICT", "同一选材 ID 的固定内容不一致，请重新选择"
                )
            continue
        if material.kind == "task_note_selection":
            entries = content["entries"]
            if not entries or len({entry["id"] for entry in entries}) != len(entries):
                raise TaskNoteError(
                    "INVALID_MATERIAL", "任务记录选材不能为空或包含重复事项"
                )
            count += len(entries)
        else:
            if not content["text"].strip():
                raise TaskNoteError("INVALID_MATERIAL", "任务记录经验不能为空")
            count += 1
        characters += body_size(payload)
        if count > 50:
            raise TaskNoteError("MATERIAL_TOO_LARGE", "任务记录一次最多选择 50 项")
        if characters > 40_000:
            raise TaskNoteError(
                "MATERIAL_TOO_LARGE", "任务记录正文及摘录总量不能超过 40,000 字符"
            )
        unique[selection_id] = payload
    return list(unique.values())


def task_note_material_markdown(content: dict[str, Any]) -> str:
    """Serialize fixed typed content for export/handoff; no source reads or UI projection."""
    labels = {
        "task_context": "当时任务", "requirements": "要求", "feedback": "反馈",
        "attempts": "尝试", "evidence": "证据", "reviews": "核验",
        "relations": "事项关联", "text": "正文", "sources": "来源",
        "basis": "依据", "result": "结果", "failure_reason": "失败原因",
        "evidence_ids": "证据 ID", "remaining_questions": "剩余疑问",
        "next_steps": "下一步", "source": "选材来源", "context": "来源上下文",
        "selected_at": "选材时间", "selection_id": "选材 ID", "entries": "事项",
        "title": "标题", "excerpt": "原始摘录", "key": "来源标识",
        "document": "完整记录快照", "evolution": "任务演变", "summaries": "总览历史",
        "mainline": "主线顺序", "nodes": "阶段与支线", "reports": "解释历史",
        "summary": "概述", "instruction": "用户指示", "choice": "助手选择",
        "origin_node_id": "分出阶段", "return_to_node_id": "回归阶段",
        "observation_responses": "更正回应", "source_range": "来源范围",
        "checks": "任务体检历史", "findings": "待核对发现", "unknowns": "仍缺信息",
        "conclusion": "检查判断", "agreement": "原约定", "change": "实际变化",
        "impact": "影响", "next_step": "建议下一步", "focus": "关注的原解释",
        "correction": "纠偏回查", "response": "助手回应", "action": "后续行动",
        "message": "实际用户消息", "material_id": "固定材料身份", "check": "原检查发现",
    }

    def lines(value: Any, depth: int = 0) -> list[str]:
        prefix = "  " * depth
        if isinstance(value, dict):
            result = []
            for key, child in value.items():
                label = labels.get(key, key)
                if isinstance(child, (dict, list)):
                    result.append(f"{prefix}- {label}:")
                    result.extend(lines(child, depth + 1))
                else:
                    text = "未记录" if child is None else str(child)
                    result.append(f"{prefix}- {label}: " + text.replace("\n", "\n" + prefix + "  "))
            return result
        result = []
        for child in value:
            if isinstance(child, (dict, list)):
                result.append(f"{prefix}-")
                result.extend(lines(child, depth + 1))
            else:
                result.append(f"{prefix}- {child}")
        return result

    return "\n".join(lines(content))


class TaskNoteSnapshotContent(TaskNoteModel):
    """Museum-only complete record; deliberately not a Composer material."""
    kind: Literal["task_note_snapshot"]
    document: TaskNotesDocument


class TaskNoteProject(TaskNoteModel):
    workspace_id: TaskNoteId
    name: str


class TaskNoteCollection(TaskNoteModel):
    id: TaskNoteId
    type: Literal["task-note"]
    title: str
    room: str
    created_at: str
    project: TaskNoteProject | None = None
    revises: TaskNoteId | None = None
    content: Annotated[
        TaskNoteSelectionMaterial | TaskNoteExperienceMaterial | TaskNoteSnapshotContent,
        Field(discriminator="kind"),
    ]

    @model_serializer(mode="wrap")
    def preserve_legacy_collection(self, handler):
        data = handler(self)
        if self.project is None:
            data.pop("project", None)
        if self.revises is None:
            data.pop("revises", None)
        return data

    def content_items(self) -> dict[str, TaskNoteModel]:
        content = self.content
        if content.kind == "experience":
            return {content.experience.selection_id: content.experience}
        if content.kind == "task_note_snapshot":
            return {content.document.id: content.document,
                    **{entry.id: entry for entry in content.document.entries}}
        return {entry.id: entry for entry in content.selection.entries}


class TaskNoteExperienceCompareRequest(TaskNoteModel):
    request_id: TaskNoteId
    model_id: str = Field(min_length=1, max_length=512)
    document_id: TaskNoteId | None
    expected_revision: int = Field(ge=0, strict=True)
    artifact_ids: list[TaskNoteId] = Field(min_length=1, max_length=3)
    # null explicitly selects the Museum's unassociated-project scope.
    workspace_id: TaskNoteId | None
    purpose: Literal["compare"] = "compare"

    @field_validator("artifact_ids")
    @classmethod
    def unique_cards(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("同一页经验不能重复")
        return value


class TaskNoteExperienceCondition(TaskNoteModel):
    field: Literal["applicable_when", "not_applicable_when", "requirements"]
    index: int = Field(ge=0, strict=True)
    state: Literal["met", "unmet", "unknown"]
    target: TaskNoteStatement | None
    suggestion: str | None = Field(max_length=500)


class TaskNoteExperienceComparison(TaskNoteModel):
    artifact_id: TaskNoteId
    fit: Literal["reference", "adapt", "not_applicable", "unknown"]
    reason: TaskNoteStatement | None
    step: str | None = Field(max_length=500)
    conditions: list[TaskNoteExperienceCondition] = Field(max_length=24)


class TaskNoteExperienceComparisons(TaskNoteModel):
    run_id: TaskRunId
    document_id: TaskNoteId | None
    revision: int = Field(ge=0, strict=True)
    source_range: TaskNoteSourceRange
    candidates: list[TaskNoteExperienceComparison] = Field(min_length=1, max_length=3)


class TaskNoteSelectedEntry(TaskNoteModel):
    entry_id: TaskNoteId
    revision: int = Field(ge=1, strict=True)


class TaskNoteCollectEntriesRequest(TaskNoteModel):
    request_id: TaskNoteId
    title: str
    room: str
    kind: Literal["entries"]
    run_id: TaskRunId
    document_id: TaskNoteId
    selected: list[TaskNoteSelectedEntry]


class TaskNoteCollectExperienceRequest(TaskNoteModel):
    request_id: TaskNoteId
    title: str
    room: str
    kind: Literal["experience"]
    experience: TaskNoteExperience
    revises: TaskNoteId | None = None

    @model_serializer(mode="wrap")
    def preserve_ordinary_request(self, handler):
        data = handler(self)
        if self.revises is None:
            data.pop("revises", None)
        return data


class TaskNoteCollectSnapshotRequest(TaskNoteModel):
    request_id: TaskNoteId
    title: str
    room: str
    kind: Literal["snapshot"]
    run_id: TaskRunId
    document_id: TaskNoteId
    revision: int = Field(ge=0, strict=True)


TaskNoteCollectRequest = Annotated[
    TaskNoteCollectEntriesRequest | TaskNoteCollectExperienceRequest | TaskNoteCollectSnapshotRequest,
    Field(discriminator="kind"),
]


class TaskNoteWatchLimits(TaskNoteModel):
    input_tokens: int = Field(gt=0, strict=True)
    output_tokens: int = Field(gt=0, strict=True)
    max_checks: Literal[4] = 4  # Existing wire name; shared organize/check attempts.


class TaskNoteWatchRequest(TaskNoteModel):
    enabled: bool = Field(strict=True)
    model_id: str | None = Field(default=None, min_length=1, max_length=512)
    limits: TaskNoteWatchLimits | None = None


class TaskNoteAttention(TaskNoteModel):
    """Ephemeral reading hint, not a task verdict or another saved record."""
    document_id: TaskNoteId
    request_id: TaskNoteId
    finding_ids: list[TaskNoteId]


class TaskNoteWatch(TaskNoteModel):
    enabled: bool
    model_id: str
    limits: TaskNoteWatchLimits
    remaining: int = Field(ge=0)
    reason: str | None = None


class TaskNoteOperation(TaskNoteModel):
    request_id: TaskNoteId
    started_at: str | None = None
    status: Literal["reading", "generating", "saving", "cancelling"]
    purpose: Literal["organize", "check", "extract", "compare"] = "organize"
    origin: Literal["manual", "automatic"] = "manual"

    @model_serializer(mode="wrap")
    def preserve_ordinary_shape(self, handler):
        data = handler(self)
        if self.started_at is None:
            data.pop("started_at", None)
        if self.purpose == "organize":
            data.pop("purpose", None)
        if self.origin == "manual":
            data.pop("origin", None)
        return data


def utc_now() -> str:
    return datetime.now(UTC).isoformat()


def check_note_version(
    current: TaskNotesDocument | None, document_id: str | None, revision: int,
) -> None:
    actual = (current.id, current.revision) if current else (None, 0)
    if actual != (document_id, revision):
        raise TaskNoteError("DOCUMENT_CHANGED", "任务记录已有变化，请重新核对", 409)
