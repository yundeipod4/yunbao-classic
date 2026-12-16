import type { ChatFeedStateProjection } from '../chatFeedProjection';

export type CompactionDetailTarget = {
  turnId: string;
  text: string;
};

/** Resolve a compaction summary only from the canonical fixed-G2 turn projection. */
export function compactionDetailTargetForProjection(
  projection: Pick<ChatFeedStateProjection, 'timelineTurns'>,
  turnId: string | null | undefined,
): CompactionDetailTarget | null {
  if (!turnId) return null;
  const turn = projection.timelineTurns.find((candidate) => (
    candidate.turnId === turnId && candidate.origin === 'compaction'
  ));
  const text = turn?.copyText.trim() ?? '';
  return turn && text ? { turnId, text: turn.copyText } : null;
}
