"""Persisted per-run FIFO for messages submitted while plain chat is busy."""

from __future__ import annotations

import uuid
import time
from collections.abc import Callable
from copy import deepcopy
from dataclasses import asdict, dataclass, field, replace
from typing import Any, Literal

from src.state import release_steer_inputs
from src.task_notes import normalize_task_note_materials

State = dict[str, Any]


@dataclass(frozen=True, slots=True)
class QueuedChatMessage:
    text: str
    client_message_id: str
    agent_id: str | None = None
    model_id: str | None = None
    model_snapshot: State | None = None
    scenario: str | None = None
    continue_from: str | None = None
    handoff_summary: str | None = None
    goal_objective: str | None = None
    task_note_materials: list[State] = field(default_factory=list)
    steer: bool = False
    submitted_at: int | None = None
    source_client_message_ids: list[str] = field(default_factory=list)
    source_prompts: list[State] = field(default_factory=list)
    # A live offer combines inputs for one turn. Until its User receipt, keep
    # each input's accepted next-turn configuration for stop, rejection and reload.
    return_inputs: list[State] = field(default_factory=list)
    expert_snapshot: State | None = None
    skill_invocations: tuple[str, ...] = ()
    persist_user: bool = True

    def __post_init__(self) -> None:
        # Only the FIFO merger creates these boundaries. text is the legacy
        # model transport derived from them, never a separately edited value.
        if self.source_prompts:
            object.__setattr__(self, "text", "\n\n".join(part["text"] for part in self.source_prompts))

    def owns_message_id(self, message_id: str) -> bool:
        return (
            message_id == self.client_message_id
            or message_id in self.source_client_message_ids
        )

    @property
    def can_offer(self) -> bool:
        """Only a normal queued prompt can acquire a fresh delivery lease."""
        return self.persist_user and not self.steer and self.submitted_at is None

    @classmethod
    def from_dict(cls, value: State) -> "QueuedChatMessage":
        return cls(
            text=str(value.get("text") or ""),
            client_message_id=str(value.get("client_message_id") or ""),
            agent_id=str(value.get("agent_id") or "") or None,
            expert_snapshot=deepcopy(value.get("expert_snapshot")),
            skill_invocations=tuple(value.get("skill_invocations") or ()),
            persist_user=value.get("persist_user") is not False,
            model_id=str(value.get("model_id") or "") or None,
            model_snapshot=deepcopy(value.get("model_snapshot")),
            scenario=str(value.get("scenario") or "") or None,
            continue_from=str(value.get("continue_from") or "") or None,
            handoff_summary=str(value.get("handoff_summary") or "") or None,
            goal_objective=str(value.get("goal_objective") or "") or None,
            task_note_materials=normalize_task_note_materials(
                value.get("task_note_materials")
            ),
            steer=value.get("steer") is True,
            submitted_at=value.get("submitted_at"),
            source_client_message_ids=list(
                value.get("source_client_message_ids") or []
            ),
            source_prompts=deepcopy(value.get("source_prompts") or []),
            return_inputs=deepcopy(value.get("return_inputs") or []),
        )


@dataclass(frozen=True, slots=True)
class SteerOutcome:
    """A delivery offer is distinct from its eventual User receipt."""

    status: Literal["accepted", "queued", "already_requested", "consumed", "not_accepted"]
    item: QueuedChatMessage | None = None
    reason: Literal["no_new_input", "not_running", "target_changed"] | None = None
    received_turn_id: str | None = None
    queue_changed: bool = False

    @property
    def accepted(self) -> bool:
        return self.status != "not_accepted"


class BackendChatQueue:
    """Queue whose canonical snapshot lives in the persisted run state."""

    def __init__(
        self,
        *,
        load_state: Callable[[str], State],
        store_state: Callable[[str, State], None],
    ) -> None:
        self._load_state = load_state
        self._store_state = store_state

    def snapshot(self, run_id: str) -> list[QueuedChatMessage]:
        state = self._load_state(run_id)
        return [
            QueuedChatMessage.from_dict(item)
            for item in state.get("pending_chat_queue") or []
            if isinstance(item, dict) and str(item.get("client_message_id") or "")
        ]

    def _write(self, run_id: str, items: list[QueuedChatMessage]) -> None:
        state = dict(self._load_state(run_id))
        state["pending_chat_queue"] = queue_snapshot_payload(items)
        self._store_state(run_id, state)

    def _consumed_user(self, run_id: str, message_id: str | None) -> State | None:
        if not message_id:
            return None
        for message in reversed(self._load_state(run_id).get("messages") or []):
            if not isinstance(message, dict) or message.get("agent") != "User":
                continue
            if (message.get("id") == message_id
                    or message_id in (message.get("source_client_message_ids") or [])):
                return message
        return None

    def was_consumed(self, run_id: str, message_id: str | None) -> bool:
        return self._consumed_user(run_id, message_id) is not None

    def _consumed_receipt(self, run_id: str, message_id: str | None) -> SteerOutcome | None:
        message = self._consumed_user(run_id, message_id)
        if message is None:
            return None
        metadata = message.get("metadata")
        steer = metadata.get("steer") if isinstance(metadata, dict) else None
        turn_id = steer.get("turnId") if isinstance(steer, dict) else None
        return SteerOutcome("consumed", received_turn_id=turn_id)

    def release_steers(self, run_id: str) -> None:
        state = self._load_state(run_id)
        items = state.get("pending_chat_queue") or []
        if any(item.get("steer") for item in items):
            self._store_state(run_id, {**state, "pending_chat_queue": release_steer_inputs(items)})

    def enqueue(
        self,
        run_id: str,
        *,
        text: str,
        client_message_id: str | None = None,
        agent_id: str | None = None,
        expert_snapshot: State | None = None,
        skill_invocations: tuple[str, ...] = (),
        model_id: str | None = None,
        model_snapshot: State | None = None,
        scenario: str | None = None,
        continue_from: str | None = None,
        handoff_summary: str | None = None,
        goal_objective: str | None = None,
        task_note_materials: list[State] | None = None,
        steer: bool = False,
        source_client_message_ids: list[str] | None = None,
        source_prompts: list[State] | None = None,
        persist_user: bool = True,
        prepend: bool = False,
    ) -> QueuedChatMessage:
        item = QueuedChatMessage(
            text=text,
            client_message_id=(client_message_id or "").strip()
            or f"user_{uuid.uuid4().hex[:10]}",
            agent_id=agent_id,
            expert_snapshot=deepcopy(expert_snapshot),
            skill_invocations=skill_invocations,
            persist_user=persist_user,
            model_id=model_id,
            model_snapshot=deepcopy(model_snapshot),
            scenario=scenario,
            continue_from=continue_from,
            handoff_summary=handoff_summary,
            goal_objective=goal_objective,
            task_note_materials=normalize_task_note_materials(task_note_materials),
            steer=steer,
            source_client_message_ids=list(source_client_message_ids or []),
            source_prompts=deepcopy(source_prompts or []),
        )
        items = self.snapshot(run_id)
        for index, existing in enumerate(items):
            if existing.owns_message_id(item.client_message_id):
                if steer and not existing.steer:
                    existing = replace(existing, steer=True, expert_snapshot=deepcopy(expert_snapshot),
                                       return_inputs=queue_snapshot_payload([existing]))
                    items[index] = existing
                    self._write(run_id, items)
                return existing
        if persist_user and self.was_consumed(run_id, item.client_message_id):
            return item
        items.insert(0, item) if prepend else items.append(item)
        self._write(run_id, items)
        return item

    def _pool_receipt_id(self, run_id: str) -> str | None:
        state = self._load_state(run_id)
        if state.get("shell_session_status") == "queued_pool":
            receipt = (state.get("assistant_stream") or {}).get("turn_id")
            if any(item.client_message_id == receipt for item in self.snapshot(run_id)):
                return receipt
        return None

    def cancel(self, run_id: str, client_message_id: str) -> bool:
        if client_message_id == self._pool_receipt_id(run_id):
            return False  # Accepted admission is stopped through Runner.stop.
        items = self.snapshot(run_id)
        remaining = [
            item for item in items if item.client_message_id != client_message_id
        ]
        if len(remaining) == len(items):
            return False
        self._write(run_id, remaining)
        return True

    def reorder(self, run_id: str, client_message_ids: list[str]) -> bool:
        """Persist a complete stable-id permutation without dropping entries."""
        items = self.snapshot(run_id)
        ordered_ids = [value.strip() for value in client_message_ids if value.strip()]
        admitted = self._pool_receipt_id(run_id)
        movable = [item for item in items if not item.submitted_at and not item.steer
                   and item.client_message_id != admitted]
        current_ids = [item.client_message_id for item in movable]
        if (
            len(ordered_ids) != len(current_ids)
            or len(set(ordered_ids)) != len(ordered_ids)
            or set(ordered_ids) != set(current_ids)
        ):
            return False
        by_id = {item.client_message_id: item for item in items}
        reordered = iter(by_id[message_id] for message_id in ordered_ids)
        self._write(run_id, [next(reordered) if item in movable else item for item in items])
        return True

    def steer_into_active(
        self,
        run_id: str,
        *,
        text: str,
        client_message_id: str | None,
        consumer: Callable[[QueuedChatMessage], bool],
        task_note_materials: list[State] | None = None,
        expert_snapshot: State | None = None,
        skill_invocations: tuple[str, ...] = (),
        agent_id: str | None = None,
        model_id: str | None = None,
        model_snapshot: State | None = None,
    ) -> SteerOutcome:
        """Merge the persisted FIFO and live composer into one active-turn steer.

        Acceptance is not consumption. Persist the merged item before offering
        it to the loop; only its Runner receipt may remove it. Already offered
        items are not merged into a second delivery. Stable source IDs also
        acknowledge retries of prompts merged into this one User message.
        """
        current = self.snapshot(run_id)
        requested_id = (client_message_id or "").strip()
        existing = next(
            (item for item in current if item.owns_message_id(requested_id)), None,
        )
        if existing is None and (receipt := self._consumed_receipt(run_id, requested_id)):
            return receipt
        if existing is not None and not existing.can_offer:
            # Pool admission already accepted this identity. Retrying it cannot
            # merge later input or restart a parked request; Continue owns that.
            return SteerOutcome("already_requested" if existing.steer else "queued", existing)
        admitted = self._pool_receipt_id(run_id)
        queued = [item for item in current if not item.steer and not item.submitted_at
                  and item.client_message_id != admitted]
        live = text.strip()
        parts = [
            part for item in queued if item.text.strip()
            for part in (item.source_prompts or [
                {"client_message_id": item.client_message_id, "text": item.text.strip()},
            ])
        ]
        if not parts and not (live and existing is None):
            return SteerOutcome("not_accepted", reason="no_new_input")

        new_live = bool(live and existing is None)
        fresh = next((item for item in queued if item.persist_user), None)
        # A parked pool item already owns a User receipt, not execution. A new
        # input merged with it still needs its own receipt and retry identity.
        merged_id = ((requested_id or f"user_{uuid.uuid4().hex[:10]}") if new_live
                     else fresh.client_message_id if fresh is not None
                     else requested_id or queued[0].client_message_id)
        if new_live:
            parts.append({"client_message_id": merged_id, "text": live})
        source_ids = dict.fromkeys(
            source_id
            for item in queued
            for source_id in [item.client_message_id, *item.source_client_message_ids]
            if source_id != merged_id
        )
        # Empty-composer attempts still have their own retry identity.
        if requested_id and requested_id != merged_id:
            source_ids[requested_id] = None
        submitted_at = int(time.time() * 1000)
        base = queued[0] if queued else QueuedChatMessage(
            text="", client_message_id=merged_id, agent_id=agent_id, model_id=model_id,
        )
        merged = replace(
            base,
            model_id=model_id if model_snapshot is not None else base.model_id,
            model_snapshot=deepcopy(model_snapshot) if model_snapshot is not None else base.model_snapshot,
            expert_snapshot=deepcopy(expert_snapshot),
            source_prompts=deepcopy(parts),
            client_message_id=merged_id,
            steer=True,
            submitted_at=submitted_at,
            persist_user=new_live or fresh is not None,
            source_client_message_ids=list(source_ids),
            skill_invocations=tuple(dict.fromkeys([
                *(key for item in queued for key in item.skill_invocations),
                *(skill_invocations if existing is None else ()),
            ])),
            task_note_materials=normalize_task_note_materials(
                [
                    *(
                        material
                        for item in queued
                        for material in item.task_note_materials
                    ),
                    *(task_note_materials or []),
                ]
            ),
        )
        # Ordinary input with the same execution settings keeps Kimi's single
        # grouped User receipt on fallback. Role-bound or differently configured
        # queued work must instead return to its original execution.
        # A legacy item can lack a binding that another queued item captured.
        # Compare stored inputs to each other even if the live offer supplies a default.
        base_binding = (base.agent_id, base.model_id, base.model_snapshot)
        preserve_inputs = any(
            (item.agent_id, item.model_id, item.model_snapshot) != base_binding
            or item.expert_snapshot != merged.expert_snapshot
            or (item.expert_snapshot or {}).get("profileKind") == "expert"
            or (item.model_id is not None and item.model_id != merged.model_id)
            or (item.model_snapshot is not None and item.model_snapshot != merged.model_snapshot)
            or (item.agent_id is not None and item.agent_id != merged.agent_id)
            for item in queued
        )
        if new_live and queued and ((agent_id is not None and agent_id != merged.agent_id)
                                    or (model_id is not None and model_id != merged.model_id)):
            preserve_inputs = True
        if preserve_inputs:
            originals = [replace(item, submitted_at=submitted_at) for item in queued]
            if new_live:
                originals.append(QueuedChatMessage(
                    text=live, client_message_id=merged_id, agent_id=agent_id,
                    model_id=model_id, model_snapshot=model_snapshot, expert_snapshot=expert_snapshot,
                    skill_invocations=skill_invocations,
                    task_note_materials=normalize_task_note_materials(task_note_materials),
                    submitted_at=submitted_at,
                ))
            elif requested_id and not any(item.owns_message_id(requested_id) for item in originals):
                last = originals[-1]
                originals[-1] = replace(last, source_client_message_ids=[*last.source_client_message_ids, requested_id])
            merged = replace(merged, return_inputs=queue_snapshot_payload(originals))
        merged_ids = {item.client_message_id for item in queued}
        remaining = [
            item for item in current if item.client_message_id not in merged_ids
        ]
        # Offered items precede new FIFO items. Preserve their order and append
        # this single merge; there is no second pending injection payload store.
        self._write(run_id, [*remaining, merged])
        if not consumer(merged):
            # Kimi submits first, then steers. Missing the active boundary
            # changes scheduling, never acceptance or the stable input ID.
            originals = ([QueuedChatMessage.from_dict(entry) for entry in merged.return_inputs]
                         if merged.return_inputs else [replace(merged, steer=False)])
            items = self.snapshot(run_id)
            restored = [entry for item in items for entry in
                        (originals if item.client_message_id == merged_id else [item])]
            self._write(run_id, restored)
            receipt = next(item for item in originals if item.owns_message_id(requested_id or merged_id))
            return SteerOutcome("queued", receipt, queue_changed=True)
        return SteerOutcome("accepted", merged, queue_changed=True)

    def check_steer(self, run_id: str, client_message_id: str | None) -> SteerOutcome:
        """Inspect original durable receipt only; never offer other queued input."""
        item = next((item for item in self.snapshot(run_id)
                     if item.owns_message_id(client_message_id)), None)
        if item is not None:
            return SteerOutcome("already_requested" if item.steer else "queued", item)
        return self._consumed_receipt(run_id, client_message_id) or SteerOutcome(
            "not_accepted", reason="no_new_input",
        )

    def steer_queued(
        self, run_id: str, client_message_id: str,
        *, consumer: Callable[[QueuedChatMessage], bool],
    ) -> SteerOutcome:
        """Offer exactly one queue item, preserving identity and retry meaning."""
        item = next((item for item in self.snapshot(run_id)
                     if item.owns_message_id(client_message_id)), None)
        if item is None:
            return self._consumed_receipt(run_id, client_message_id) or SteerOutcome(
                "not_accepted", reason="no_new_input",
            )
        if not item.can_offer or item.client_message_id == self._pool_receipt_id(run_id):
            return SteerOutcome("already_requested" if item.steer else "queued", item)
        item = replace(item, submitted_at=int(time.time() * 1000))
        self._write(run_id, [item if queued.client_message_id == item.client_message_id else queued
                             for queued in self.snapshot(run_id)])
        if not consumer(item):
            return SteerOutcome("queued", item, queue_changed=True)
        return SteerOutcome("accepted", item, queue_changed=True)

    def on_stop(self, run_id: str, *, preserve: bool = True) -> None:
        if not preserve:
            self._write(run_id, [])
        else:
            self.release_steers(run_id)


def queue_snapshot_payload(items: list[QueuedChatMessage]) -> list[State]:
    """Serialize the canonical queue for Store and WebSocket projections."""
    payload = []
    for item in items:
        fields = asdict(item)
        if not item.return_inputs:
            fields.pop("return_inputs")
        if item.persist_user:
            fields.pop("persist_user")
        if item.model_snapshot is None:
            fields.pop("model_snapshot")
        if item.expert_snapshot is None:
            fields.pop("expert_snapshot")
        if not item.steer:
            fields.pop("steer")
        if item.submitted_at is None:
            fields.pop("submitted_at")
        if not item.source_client_message_ids:
            fields.pop("source_client_message_ids")
        if not item.source_prompts:
            fields.pop("source_prompts")
        if item.skill_invocations:
            fields["skill_invocations"] = list(item.skill_invocations)
        else:
            fields.pop("skill_invocations")
        payload.append(fields)
    return payload


def get_backend_chat_queue() -> BackendChatQueue:
    """Return the canonical queue projection backed by persisted run state."""
    from src.run_state_runtime import commit_run_state, get_or_create_run

    return BackendChatQueue(
        load_state=lambda run_id: dict(get_or_create_run(run_id)),
        store_state=lambda run_id, state: commit_run_state(run_id, state),
    )
