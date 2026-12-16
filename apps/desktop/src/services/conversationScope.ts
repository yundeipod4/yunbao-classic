import type { SessionRecord } from './runApi';

export type ConversationScope = 'task' | 'note_companion';

const LEGACY_NOTE_COMPANION_TITLE = /^(?:📝\s*)?笔记陪写(?:\s+\d+)?$/u;

export function isNoteCompanionSession(
  session: Pick<SessionRecord, 'conversation_scope' | 'is_notes' | 'title'>,
): boolean {
  if (session.conversation_scope === 'note_companion') return true;
  if (session.is_notes === true) return true;
  return LEGACY_NOTE_COMPANION_TITLE.test(String(session.title ?? '').trim());
}

export function taskConversationSessions(
  sessions: readonly SessionRecord[],
): SessionRecord[] {
  return sessions.filter((session) => !isNoteCompanionSession(session));
}

export function backgroundTaskConversations(
  sessions: readonly SessionRecord[],
  currentRunId: string,
): SessionRecord[] {
  return taskConversationSessions(sessions).filter((session) => (
    session.status === 'running'
    && !session.frozen
    && session.run_id !== currentRunId
  ));
}

export type ConversationSurface = 'main' | 'notes';

export function canOpenConversationFromSurface(
  surface: ConversationSurface,
  target: Pick<SessionRecord, 'run_id' | 'conversation_scope' | 'is_notes' | 'title'>,
  notesTabIds: readonly string[],
): boolean {
  if (surface === 'main') return !isNoteCompanionSession(target);
  return (
    isNoteCompanionSession(target)
    && notesTabIds.includes(target.run_id)
  );
}
