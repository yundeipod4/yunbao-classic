import { describe, expect, it } from 'vitest';

import type { ChatFeedStateProjection } from '../chatFeedProjection';
import { compactionDetailTargetForProjection } from './compactionDetail';

const projection = {
  timelineTurns: [
    {
      turnId: 'turn-compaction',
      ordinal: 1,
      origin: 'compaction',
      messages: [],
      messageIndices: [],
      blocks: [],
      copyText: 'Condensed task context',
      footerVisible: true,
    },
    {
      turnId: 'turn-assistant',
      ordinal: 2,
      origin: 'assistant',
      messages: [],
      messageIndices: [],
      blocks: [],
      copyText: 'Ordinary answer',
      footerVisible: true,
    },
  ],
} satisfies Pick<ChatFeedStateProjection, 'timelineTurns'>;

describe('compaction detail projection', () => {
  it('resolves only the canonical compaction turn summary', () => {
    expect(compactionDetailTargetForProjection(projection, 'turn-compaction')).toEqual({
      turnId: 'turn-compaction',
      text: 'Condensed task context',
    });
  });

  it('rejects missing, ordinary and empty-summary turns', () => {
    expect(compactionDetailTargetForProjection(projection, null)).toBeNull();
    expect(compactionDetailTargetForProjection(projection, 'turn-assistant')).toBeNull();
    expect(compactionDetailTargetForProjection({
      timelineTurns: [{ ...projection.timelineTurns[0], copyText: '   ' }],
    }, 'turn-compaction')).toBeNull();
  });
});
