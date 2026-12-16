/** Persist only explicit navigation; App and composerDraft keep their ownership. */
export type StartupSelection = { kind: 'new'; runId?: string } | { kind: 'session'; runId: string };
const STORAGE_KEY = 'yunbao.startup-selection';
type Session = { run_id: string; archived?: boolean; is_notes?: boolean; conversation_scope?: string };

export function resolveStartupSelection(saved: StartupSelection | null, sessions: readonly Session[]): StartupSelection {
  if (saved?.kind === 'new') return saved;
  return saved?.kind === 'session' && sessions.some(session => session.run_id === saved.runId
    && !session.archived && !session.is_notes && session.conversation_scope !== 'note_companion')
    ? saved : { kind: 'new' };
}

export function readStartupSelection(storage: Pick<Storage, 'getItem'>): StartupSelection | null {
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (!value || typeof value !== 'object') return null;
  if ('kind' in value && value.kind === 'new') return { kind: 'new',
    ...('runId' in value && typeof value.runId === 'string' && value.runId.trim() ? { runId: value.runId } : {}),
  };
  if ('kind' in value && value.kind === 'session' && 'runId' in value
    && typeof value.runId === 'string' && value.runId.trim()) return { kind: 'session', runId: value.runId };
  return null;
}

export function writeStartupSelection(storage: Pick<Storage, 'setItem'>, selection: StartupSelection): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(selection));
}
