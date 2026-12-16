"""Persistence and fail-soft Yunbao product bridges used by the chat runner.

The Runner owns state transitions and requires persistence to succeed before
acknowledging them. Product projections are separate fail-soft side effects.
"""

from __future__ import annotations

import uuid
import logging
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

State = dict[str, Any]
PersistState = Callable[[str, State], Any]
TouchSession = Callable[..., Any]
RunCallback = Callable[[str], Any]
MemoryCallback = Callable[[list[str]], Any]
ActivityCallback = Callable[..., Any]
ScopeResolver = Callable[[str], str]


def _task_scope(_run_id: str) -> str:
    return "task"


@dataclass(slots=True)
class YunbaoChatHooks:
    """Yunbao-specific projections around a runner-owned lifecycle."""

    persist_state: PersistState | None = None
    persist_stream_state: PersistState | None = None
    touch_session: TouchSession | None = None
    invalidate_graph: RunCallback | None = None
    update_long_term_memory: MemoryCallback | None = None
    bridge_activity: ActivityCallback | None = None
    conversation_scope: ScopeResolver = _task_scope

    @staticmethod
    def _soft_call(callback: Callable[..., Any] | None, *args: Any, **kwargs: Any) -> None:
        if callback is None:
            return
        try:
            callback(*args, **kwargs)
        except Exception:
            return

    def is_notes(self, run_id: str) -> bool:
        try:
            return self.conversation_scope(run_id) == "note_companion"
        except Exception:
            return False

    def commit(
        self,
        run_id: str,
        state: State,
        *,
        title: str | None = None,
        accepted_user: State | None = None,
    ) -> None:
        """Persist a Runner transition, then update optional product projections."""

        if self.persist_state is not None:
            self.persist_state(run_id, state)
            if accepted_user is not None:
                self.link_accepted_materials(run_id, accepted_user)
        fields: dict[str, Any] = {"status": str(state.get("status") or "idle")}
        if title is not None:
            fields["title"] = title
        self._soft_call(self.touch_session, run_id, **fields)
        if not self.is_notes(run_id):
            self._soft_call(self.invalidate_graph, run_id)

    def link_accepted_materials(self, run_id: str, user: State) -> None:
        """Post-persistence product pointer; failures cannot undo a real send."""
        if self.is_notes(run_id) or not user.get("task_note_materials"):
            return
        from src.task_notes import TaskNoteError
        from src.task_notes_service import link_note_experiences
        try:
            link_note_experiences(run_id, user)
        except (TaskNoteError, OSError, ValueError) as exc:
            logging.getLogger(__name__).warning("Task record source linkage pending for %s/%s: %s", run_id, user.get("id"), exc)

    def commit_stream(self, run_id: str, state: State) -> None:
        """Checkpoint a live draft without replaying completed-state projections."""

        if self.persist_stream_state is not None:
            self.persist_stream_state(run_id, state)

    def start_activity(
        self, *, run_id: str, turn_id: str, model: str | None, engine: str | None,
        progress: State | None = None,
    ) -> None:
        self._soft_call(
            self.bridge_activity,
            run_id=run_id,
            turn_id=turn_id,
            outcome="running",
            model=model,
            engine=engine,
            running=True,
            **({"progress": progress} if progress else {}),
        )

    def progress_activity(
        self, *, run_id: str, turn_id: str, model: str | None, engine: str | None, progress: State,
    ) -> None:
        self.start_activity(run_id=run_id, turn_id=turn_id, model=model, engine=engine, progress=progress)

    def finish_activity(
        self,
        *,
        run_id: str,
        turn_id: str,
        outcome: str,
        model: str | None,
        engine: str | None,
        other_running: bool = False,
        summary: str | None = None,
    ) -> None:
        self._soft_call(
            self.bridge_activity,
            run_id=run_id,
            turn_id=turn_id,
            outcome=outcome,
            model=model,
            engine=engine,
            running=False,
            other_running=other_running,
            summary=summary,
        )

    def finish(self, run_id: str, *, messages: list[State]) -> None:
        """Run post-commit product updates that are legal for the session scope."""

        if self.is_notes(run_id):
            return
        from src.memory_evidence import long_term_memory_evidence

        recent = long_term_memory_evidence(messages)
        if recent:
            self._soft_call(self.update_long_term_memory, recent)

    @staticmethod
    def injected_user_message(
        text: str,
        *,
        client_message_id: str | None = None,
    ) -> State:
        return {
            "id": (client_message_id or "").strip()
            or f"user_{uuid.uuid4().hex[:8]}",
            "agent": "User",
            "text": text,
        }
