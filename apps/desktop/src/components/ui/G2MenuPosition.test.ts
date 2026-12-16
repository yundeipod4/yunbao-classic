import * as menuContract from './G2Menu';

import { describe, expect, it } from 'vitest';

type PositionMenu = (
  anchor: { top: number; right: number; bottom: number; left: number },
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
) => { top: number; left: number };

describe('G2 anchored menu position', () => {
  it('keeps the viewport inset when a context click itself is inside the inset', () => {
    expect(menuContract.positionG2AnchoredMenu(
      { top: 998, right: 998, bottom: 998, left: 998 },
      { width: 180, height: 114 }, { width: 1000, height: 1000 },
    )).toEqual({ top: 878, left: 812 });
  });
  it('measures from the trigger and flips inside the viewport near the bottom-right edge', () => {
    const positionMenu = (menuContract as { positionG2AnchoredMenu?: PositionMenu })
      .positionG2AnchoredMenu;

    expect(positionMenu).toBeTypeOf('function');
    if (!positionMenu) return;

    expect(positionMenu(
      { top: 708, right: 1168, bottom: 740, left: 1136 },
      { width: 224, height: 212 },
      { width: 1200, height: 760 },
    )).toEqual({ top: 492, left: 944 });
  });

  it('keeps the G2 4px trigger gap and 8px viewport margin in ordinary space', () => {
    const positionMenu = (menuContract as { positionG2AnchoredMenu?: PositionMenu })
      .positionG2AnchoredMenu;

    expect(positionMenu).toBeTypeOf('function');
    if (!positionMenu) return;

    expect(positionMenu(
      { top: 120, right: 292, bottom: 152, left: 260 },
      { width: 224, height: 212 },
      { width: 1200, height: 760 },
    )).toEqual({ top: 156, left: 260 });
  });
});
