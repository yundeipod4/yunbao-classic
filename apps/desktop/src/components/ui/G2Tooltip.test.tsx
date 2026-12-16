import { describe, expect, it } from 'vitest';

import { resolveG2TooltipPosition } from './G2Tooltip';

describe('fixed G2 Tooltip positioning contract', () => {
  it('flips a top tooltip below the trigger and clamps it to the 8px viewport margin', () => {
    expect(
      resolveG2TooltipPosition({
        placement: 'top',
        trigger: { top: 2, right: 36, bottom: 22, left: 12, width: 24, height: 20 },
        bubble: { width: 120, height: 42 },
        viewport: { width: 140, height: 100 },
      }),
    ).toEqual({ placement: 'bottom', top: 28, left: 8 });
  });

  it('keeps the fixed 6px gap when a right tooltip has room', () => {
    expect(
      resolveG2TooltipPosition({
        placement: 'right',
        trigger: { top: 40, right: 70, bottom: 60, left: 50, width: 20, height: 20 },
        bubble: { width: 40, height: 20 },
        viewport: { width: 160, height: 120 },
      }),
    ).toEqual({ placement: 'right', top: 40, left: 76 });
  });
});
