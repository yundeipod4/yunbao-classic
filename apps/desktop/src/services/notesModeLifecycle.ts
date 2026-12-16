export interface NotesReturnSession {
  run_id: string;
  workspace_id?: string;
  is_notes?: boolean;
  title?: string;
}

export interface ResolveNotesReturnRunInput {
  returnRunId: string | null;
  notesRunIds: readonly string[];
  sessions: readonly NotesReturnSession[];
  workspaceId: string | null;
  createDraftRunId: () => string;
}

export interface NotesCompanionClosePlan {
  remainingIds: string[];
  nextActiveId: string | null;
  needsReplacement: boolean;
}

export interface NotesCompanionResetPlan {
  nextIds: string[];
  nextActiveId: string;
}

export function planNotesCompanionClose(
  tabIds: readonly string[],
  closingId: string,
  activeId: string,
): NotesCompanionClosePlan {
  const closingIndex = tabIds.indexOf(closingId);
  const remainingIds = tabIds.filter((id) => id !== closingId);
  if (remainingIds.length === 0) {
    return {
      remainingIds,
      nextActiveId: null,
      needsReplacement: true,
    };
  }
  const nextActiveId = activeId === closingId
    ? remainingIds[Math.min(Math.max(0, closingIndex), remainingIds.length - 1)]
    : activeId;
  return {
    remainingIds,
    nextActiveId,
    needsReplacement: false,
  };
}

export function planNotesCompanionReset(
  tabIds: readonly string[],
  clearingId: string,
  replacementId: string,
): NotesCompanionResetPlan {
  const replacementIndex = tabIds.indexOf(clearingId);
  const nextIds = tabIds.filter((id) => id !== clearingId);
  nextIds.splice(
    replacementIndex < 0 ? nextIds.length : replacementIndex,
    0,
    replacementId,
  );
  return {
    nextIds,
    nextActiveId: replacementId,
  };
}

function isNotesCompanionSession(
  session: NotesReturnSession,
  notesRunIds: ReadonlySet<string>,
): boolean {
  return (
    session.is_notes === true
    || notesRunIds.has(session.run_id)
    || String(session.title ?? '').includes('笔记陪写')
  );
}

/**
 * The chat that opened Notes may still be a frontend-only draft. It is a valid
 * return target even though it does not exist in the persisted session list.
 * Only internal Notes companion runs must be rejected.
 */
export function resolveNotesReturnRun(
  input: ResolveNotesReturnRunInput,
): string {
  const notesRunIds = new Set(input.notesRunIds);
  if (input.returnRunId && !notesRunIds.has(input.returnRunId)) {
    const matching = input.sessions.find(
      (session) => session.run_id === input.returnRunId,
    );
    if (!matching || !isNotesCompanionSession(matching, notesRunIds)) {
      return input.returnRunId;
    }
  }

  const fallback = input.sessions.find((session) => {
    if (isNotesCompanionSession(session, notesRunIds)) return false;
    if (!input.workspaceId) return true;
    return session.workspace_id === input.workspaceId;
  });
  return fallback?.run_id ?? input.createDraftRunId();
}
