import { describe, expect, it } from 'vitest';

import type { SubtaskCard } from '../../types';
import { agentDetailTargetForProjection } from './agentDetail';

function projection(subtasks: SubtaskCard[]): Parameters<typeof agentDetailTargetForProjection>[0] {
  return {
    subtaskDetailCards: subtasks,
  };
}

describe('fixed G2 agent detail projection', () => {
  it('returns the current canonical Dock card for a live target', () => {
    const card: SubtaskCard = {
      id: 'subtask-1',
      type: 'explore',
      title: 'Audit the renderer',
      currentStep: 'Reading G2 source',
      status: 'running',
    };

    expect(agentDetailTargetForProjection(projection([card]), card.id)).toEqual({
      subtaskId: card.id,
      card,
    });
  });

  it('closes a missing or cleared target instead of reading runtime state directly', () => {
    expect(agentDetailTargetForProjection(projection([]), 'missing')).toBeNull();
    expect(agentDetailTargetForProjection(projection([]), null)).toBeNull();
  });

  it('retains a completed card after it leaves the live Dock tray', () => {
    const card: SubtaskCard = {
      id: 'subtask-complete',
      type: 'implement',
      title: 'Finish renderer',
      summary: 'Renderer complete',
      status: 'done',
    };

    expect(agentDetailTargetForProjection(projection([card]), card.id)?.card.status).toBe('done');
  });
});
