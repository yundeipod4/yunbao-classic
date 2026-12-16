import type { ArtifactActivitySummary } from './yunbaoApi';

export type NotesBackgroundState = 'idle' | 'running' | 'completed' | 'error';

export interface NotesSessionActivity {
  status: string;
  startedAt?: string | null;
  endedAt?: string | null;
}

export interface NotesBackgroundInput {
  noteSessions: NotesSessionActivity[];
  artifact: ArtifactActivitySummary;
  lastOpenedAt: string | null;
  previous: NotesBackgroundState;
}

const ACTIVE_SESSION_STATUSES = new Set([
  'running',
  'refining',
  'awaiting_human',
]);
const ERROR_SESSION_STATUSES = new Set(['error', 'failed']);

function timestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function deriveNotesBackgroundState(
  input: NotesBackgroundInput,
): NotesBackgroundState {
  if (
    input.artifact.running > 0
    || input.noteSessions.some((session) => (
      ACTIVE_SESSION_STATUSES.has(session.status.toLowerCase())
    ))
  ) {
    return 'running';
  }

  const openedAt = timestamp(input.lastOpenedAt);
  let hasTerminalEvidence = false;
  let hasUnreadCompletion = false;
  let hasUnreadError = false;

  for (const session of input.noteSessions) {
    const endedAt = timestamp(session.endedAt);
    if (endedAt <= 0) continue;
    hasTerminalEvidence = true;
    if (endedAt <= openedAt) continue;
    if (ERROR_SESSION_STATUSES.has(session.status.toLowerCase())) {
      hasUnreadError = true;
    } else {
      hasUnreadCompletion = true;
    }
  }

  const artifactUpdatedAt = timestamp(input.artifact.latest_updated_at);
  if (
    artifactUpdatedAt > 0
    && (
      input.artifact.latest_status === 'done'
      || input.artifact.latest_status === 'error'
    )
  ) {
    hasTerminalEvidence = true;
    if (artifactUpdatedAt > openedAt) {
      if (input.artifact.latest_status === 'error') hasUnreadError = true;
      else hasUnreadCompletion = true;
    }
  }

  if (hasUnreadError) return 'error';
  if (hasUnreadCompletion) return 'completed';
  if (hasTerminalEvidence) return 'idle';
  return input.previous === 'error' || input.previous === 'completed'
    ? input.previous
    : 'idle';
}
