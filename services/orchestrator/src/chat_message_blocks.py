"""Neutral semantic message blocks shared by every Runtime producer.

The backend owns event meaning, stable identity and lifecycle.  It never names
G2 components or decides whether a block appears in Timeline, ActivityRun,
ChatDock or the detail rail; that placement belongs to the presentation
projection.
"""

from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from typing import Any, Literal, TypedDict, cast

BlockLifecycle = Literal[
    "started",
    "delta",
    "awaiting",
    "sealed",
    "failed",
    "cancelled",
]
SemanticBlockKind = Literal[
    "text",
    "narration",
    "answer",
    "thinking",
    "tool",
    "skill",
    "notification",
    "interaction-receipt",
    "todo-receipt",
    "verification",
    "diff",
    "subtask",
    "background-job",
    "artifact-ref",
    "compaction",
    "error",
    "system",
]


class SemanticMessageBlock(TypedDict, total=False):
    id: str
    seq: int
    kind: SemanticBlockKind
    lifecycle: BlockLifecycle
    interaction: Literal["plan", "question"]
    text: str
    continues: bool
    toolStepId: str
    activation: dict[str, Any]
    items: list[dict[str, Any]]
    payload: Any


_LIFECYCLES: frozenset[str] = frozenset(
    {"started", "delta", "awaiting", "sealed", "failed", "cancelled"}
)
_LEGACY_UI_CARD_FIELDS: frozenset[str] = frozenset(
    {
        "planCard",
        "plan_card",
        "questionCard",
        "question_card",
        "todoList",
        "todo_list",
        "verificationReport",
        "verification_report",
        "diffSummary",
        "diff_summary",
        "subtaskCards",
        "subtask_cards",
        "bgJob",
        "bg_job",
    }
)


def _interaction_key(payload: Any) -> str:
    if not isinstance(payload, dict):
        return "interaction"
    if "questions" in payload or "question" in payload or "options" in payload:
        return "question"
    if "steps" in payload or "toolName" in payload or "toolCallId" in payload:
        return "plan"
    return "interaction"


def _entity_key(block: dict[str, Any]) -> str:
    kind = str(block.get("kind") or "")
    if kind == "interaction-receipt":
        explicit = str(block.get("interaction") or "")
        if explicit in {"plan", "question"}:
            return explicit
        return _interaction_key(block.get("payload"))
    return kind


def _normalize_existing_block(
    block: dict[str, Any],
    *,
    seq: int,
    lifecycle: BlockLifecycle,
) -> SemanticMessageBlock:
    normalized = deepcopy(block)
    normalized["id"] = str(normalized.get("id") or f"block:{seq}")
    normalized["seq"] = seq
    candidate_lifecycle = str(normalized.get("lifecycle") or lifecycle)
    normalized["lifecycle"] = (
        candidate_lifecycle if candidate_lifecycle in _LIFECYCLES else lifecycle
    )
    if str(normalized.get("kind") or "") == "interaction-receipt":
        interaction = str(normalized.get("interaction") or "")
        if interaction not in {"plan", "question"}:
            inferred = _interaction_key(normalized.get("payload"))
            if inferred in {"plan", "question"}:
                normalized["interaction"] = inferred
    return cast(SemanticMessageBlock, normalized)


def _entity_block(
    *,
    message_id: str,
    seq: int,
    suffix: str,
    kind: SemanticBlockKind,
    payload: Any,
    lifecycle: BlockLifecycle,
    interaction: Literal["plan", "question"] | None = None,
) -> SemanticMessageBlock:
    block: SemanticMessageBlock = {
        "id": f"block:{message_id}:{suffix}",
        "seq": seq,
        "kind": kind,
        "lifecycle": lifecycle,
        "payload": deepcopy(payload),
    }
    if interaction is not None:
        block["interaction"] = interaction
    return block


def build_semantic_payload_block(
    *,
    owner_id: str,
    seq: int,
    suffix: str,
    kind: SemanticBlockKind,
    payload: Any,
    lifecycle: BlockLifecycle,
    interaction: Literal["plan", "question"] | None = None,
) -> SemanticMessageBlock:
    """Build one typed Runtime entity without passing through a UI-card alias."""

    return _entity_block(
        message_id=owner_id,
        seq=seq,
        suffix=suffix,
        kind=kind,
        payload=payload,
        lifecycle=lifecycle,
        interaction=interaction,
    )


def build_semantic_message_blocks(
    *,
    message_id: str,
    content_blocks: list[dict[str, Any]] | tuple[dict[str, Any], ...] = (),
    compatibility_fields: dict[str, Any] | None = None,
    lifecycle: BlockLifecycle = "sealed",
) -> list[SemanticMessageBlock]:
    """Return one ordered semantic block sequence for a persisted message.

    ``compatibility_fields`` is an explicit migration boundary for historical
    ``*Card``/message aliases.  Their names never become canonical block kinds,
    and an already-present semantic entity always wins over its alias.
    """

    blocks = [
        _normalize_existing_block(dict(block), seq=index, lifecycle=lifecycle)
        for index, block in enumerate(content_blocks)
        if isinstance(block, dict)
    ]
    existing_keys = {_entity_key(cast(dict[str, Any], block)) for block in blocks}
    fields = compatibility_fields or {}
    candidates: list[tuple[str, str, SemanticBlockKind, Any]] = []

    plan = fields.get("planCard") or fields.get("plan_card")
    if isinstance(plan, dict):
        candidates.append(("plan", "plan", "interaction-receipt", plan))
    question = fields.get("questionCard") or fields.get("question_card")
    if isinstance(question, dict):
        candidates.append(("question", "question", "interaction-receipt", question))
    todos = fields.get("todoList") or fields.get("todo_list")
    if isinstance(todos, list) and todos:
        candidates.append(("todo-receipt", "todo", "todo-receipt", todos))
    verification = fields.get("verificationReport") or fields.get(
        "verification_report"
    )
    if isinstance(verification, dict):
        candidates.append(("verification", "verification", "verification", verification))
    diff = fields.get("diffSummary") or fields.get("diff_summary")
    if isinstance(diff, dict):
        candidates.append(("diff", "diff", "diff", diff))
    subtasks = fields.get("subtaskCards") or fields.get("subtask_cards")
    if isinstance(subtasks, list) and subtasks:
        candidates.append(("subtask", "subtasks", "subtask", subtasks))
    background_job = fields.get("bgJob") or fields.get("bg_job")
    if isinstance(background_job, dict):
        candidates.append(
            ("background-job", "background-job", "background-job", background_job)
        )
    paths = fields.get("filesChanged")
    if isinstance(paths, list) and paths:
        candidates.append(("artifact-ref", "artifacts", "artifact-ref", {"paths": paths}))

    for entity_key, suffix, kind, payload in candidates:
        if entity_key in existing_keys:
            continue
        blocks.append(
            _entity_block(
                message_id=message_id,
                seq=len(blocks),
                suffix=suffix,
                kind=kind,
                payload=payload,
                lifecycle=lifecycle,
                interaction=(
                    cast(Literal["plan", "question"], entity_key)
                    if kind == "interaction-receipt"
                    and entity_key in {"plan", "question"}
                    else None
                ),
            )
        )
        existing_keys.add(entity_key)
    return blocks


def attach_semantic_message_blocks(
    message: dict[str, Any],
    *,
    lifecycle: BlockLifecycle,
) -> dict[str, Any]:
    """Normalize one fully assembled message through the sole block owner.

    Runtime paths often merge lifecycle fields after constructing the base
    message.  Calling this only after that merge prevents those fields from
    replacing canonical ``seq``/``lifecycle`` metadata or changing live block
    identity at seal time.
    """

    content_blocks = [
        dict(item)
        for item in message.get("contentBlocks") or []
        if isinstance(item, dict)
    ]
    blocks = build_semantic_message_blocks(
        message_id=str(message.get("id") or "message"),
        content_blocks=content_blocks,
        compatibility_fields=message,
        lifecycle=lifecycle,
    )
    canonical = strip_message_compatibility_aliases(message)
    return {**canonical, **({"contentBlocks": blocks} if blocks else {})}


def strip_message_compatibility_aliases(
    message: Mapping[str, Any],
) -> dict[str, Any]:
    """Remove temporary UI-card aliases from canonical persisted state."""

    return {
        key: value
        for key, value in message.items()
        if key not in _LEGACY_UI_CARD_FIELDS
    }


def message_prose_blocks(message: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """Read prose in source order without projecting or modifying the message.

    Consumers decide whether narration belongs in their context. Canonical
    prose, including an explicitly empty answer, supersedes legacy aliases.
    Legacy prose has no invented block identity; returned blocks are read-only.
    """

    blocks = [
        block
        for block in message.get("contentBlocks") or ()
        if isinstance(block, Mapping)
        and block.get("kind") in {"text", "answer", "narration"}
    ]
    if blocks:
        return blocks
    legacy = message.get("text") or message.get("content") or ""
    if isinstance(legacy, str) and legacy.strip():
        return [{"kind": "text", "text": legacy}]
    return []


def semantic_block_payload(
    message: Mapping[str, Any],
    *,
    kind: SemanticBlockKind,
) -> Any | None:
    """Read one semantic payload, preferring canonical blocks over aliases."""

    for raw in message.get("contentBlocks") or ():
        if not isinstance(raw, Mapping) or str(raw.get("kind") or "") != kind:
            continue
        return raw.get("payload")
    legacy_keys: dict[SemanticBlockKind, tuple[str, ...]] = {
        "todo-receipt": ("todoList", "todo_list"),
        "verification": ("verificationReport", "verification_report"),
        "diff": ("diffSummary", "diff_summary"),
        "subtask": ("subtaskCards", "subtask_cards"),
        "background-job": ("bgJob", "bg_job"),
    }
    for key in legacy_keys.get(kind, ()):
        if message.get(key) is not None:
            return message.get(key)
    return None


def interaction_receipt_payload(
    message: Mapping[str, Any],
    *,
    interaction: Literal["plan", "question"],
) -> dict[str, Any] | None:
    """Read a Plan/Question receipt with canonical-first restore semantics."""

    for raw in message.get("contentBlocks") or ():
        if not isinstance(raw, Mapping):
            continue
        if str(raw.get("kind") or "") != "interaction-receipt":
            continue
        payload = raw.get("payload")
        explicit = str(raw.get("interaction") or "")
        if (
            explicit == interaction
            or (not explicit and _interaction_key(payload) == interaction)
        ) and isinstance(payload, dict):
            return payload
    keys = (
        ("planCard", "plan_card")
        if interaction == "plan"
        else ("questionCard", "question_card")
    )
    for key in keys:
        payload = message.get(key)
        if isinstance(payload, dict):
            return payload
    return None


def message_has_semantic_evidence(message: Mapping[str, Any]) -> bool:
    """Return whether a message carries non-prose Runtime evidence."""

    for raw in message.get("contentBlocks") or ():
        if not isinstance(raw, Mapping):
            continue
        if str(raw.get("kind") or "") not in {
            "",
            "text",
            "narration",
            "answer",
            "thinking",
            "system",
        }:
            return True
    return any(
        (
            interaction_receipt_payload(message, interaction="plan") is not None,
            interaction_receipt_payload(message, interaction="question") is not None,
            semantic_block_payload(message, kind="todo-receipt") is not None,
            semantic_block_payload(message, kind="verification") is not None,
            semantic_block_payload(message, kind="diff") is not None,
            semantic_block_payload(message, kind="subtask") is not None,
            semantic_block_payload(message, kind="background-job") is not None,
        )
    )


def serialize_message_compatibility_aliases(
    message: Mapping[str, Any],
) -> dict[str, Any]:
    """Generate temporary legacy aliases at the outbound transport boundary."""

    serialized = deepcopy(dict(message))
    from src.tool_result import tool_step_for_transport

    if isinstance(serialized.get("toolSteps"), list):
        serialized["toolSteps"] = [tool_step_for_transport(step) for step in serialized["toolSteps"]]
    # Older normalize_plan_args stored Python dict reprs in steps. Repair only
    # the transport copy, retaining block identity, review state and comments.
    from src.builtin_tools import normalize_plan_step

    plan_payloads = [
        block.get("payload")
        for block in serialized.get("contentBlocks") or []
        if isinstance(block, dict)
        and block.get("kind") == "interaction-receipt"
        and _entity_key(block) == "plan"
    ]
    plan_payloads.extend(serialized.get(key) for key in ("planCard", "plan_card"))
    for payload in plan_payloads:
        if (
            isinstance(payload, dict)
            and payload.get("kind", "plan_review") == "plan_review"
            and isinstance(payload.get("steps"), list)
        ):
            payload["steps"] = [
                normalize_plan_step(step, restore_legacy=True)
                for step in payload["steps"]
            ]
    plan = interaction_receipt_payload(serialized, interaction="plan")
    question = interaction_receipt_payload(message, interaction="question")
    if plan is not None:
        serialized["planCard"] = deepcopy(plan)
    if question is not None:
        serialized["questionCard"] = deepcopy(question)
    for kind, key in (
        ("todo-receipt", "todoList"),
        ("verification", "verificationReport"),
        ("diff", "diffSummary"),
        ("subtask", "subtaskCards"),
        ("background-job", "bgJob"),
    ):
        payload = semantic_block_payload(
            message,
            kind=cast(SemanticBlockKind, kind),
        )
        if payload is not None:
            serialized[key] = deepcopy(payload)
    return serialized


def replace_interaction_receipt(
    content_blocks: list[dict[str, Any]],
    *,
    interaction: Literal["plan", "question"],
    payload: dict[str, Any],
    lifecycle: BlockLifecycle,
) -> list[dict[str, Any]]:
    """Update one canonical interaction receipt without changing its identity."""

    updated = [deepcopy(block) for block in content_blocks]
    for index, block in enumerate(updated):
        if str(block.get("kind") or "") != "interaction-receipt":
            continue
        explicit = str(block.get("interaction") or "")
        if explicit != interaction and (
            explicit or _interaction_key(block.get("payload")) != interaction
        ):
            continue
        updated[index] = {
            **block,
            "payload": deepcopy(payload),
            "lifecycle": lifecycle,
        }
        break
    return updated
