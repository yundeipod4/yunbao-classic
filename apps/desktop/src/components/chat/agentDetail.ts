import type { SubtaskCard } from '../../types';
import type { ChatFeedStateProjection } from '../chatFeedProjection';

export type AgentDetailTarget = {
  subtaskId: string;
  card: SubtaskCard;
};

/** Resolve a reactive subagent detail only from the canonical chat projection. */
export function agentDetailTargetForProjection(
  projection: Pick<ChatFeedStateProjection, 'subtaskDetailCards'>,
  subtaskId: string | null | undefined,
): AgentDetailTarget | null {
  if (!subtaskId) return null;
  const card = projection.subtaskDetailCards.find((candidate) => candidate.id === subtaskId);
  return card ? { subtaskId, card } : null;
}
