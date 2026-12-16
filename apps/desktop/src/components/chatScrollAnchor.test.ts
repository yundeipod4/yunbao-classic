import { describe, expect, it } from 'vitest';
import {
  captureVisibleMessageAnchor,
  chatMessageAnchorId,
  isScrollNearBottom,
  scrollDeltaForAnchor,
} from './chatScrollAnchor';

describe('chat scroll anchor', () => {
  it('captures the first message visible at the viewport edge', () => {
    expect(
      captureVisibleMessageAnchor(
        [
          { messageId: 'before', top: 30, bottom: 96 },
          { messageId: 'visible', top: 96, bottom: 228 },
        ],
        100,
      ),
    ).toEqual({ messageId: 'visible', offsetFromTop: -4 });
  });

  it('returns the correction needed after width-driven reflow', () => {
    const anchor = { messageId: 'visible', offsetFromTop: 18 };
    expect(scrollDeltaForAnchor(182, 100, anchor)).toBe(64);
  });

  it('decides bottom stickiness from current geometry, not an async observer', () => {
    expect(isScrollNearBottom({ scrollTop: 880, scrollHeight: 1_000, clientHeight: 100 })).toBe(true);
    expect(isScrollNearBottom({ scrollTop: 779, scrollHeight: 1_000, clientHeight: 100 })).toBe(false);
  });

  it('treats image and card reflow as geometry only, leaving follow ownership unchanged', () => {
    const browsing = { scrollTop: 360, scrollHeight: 1_800, clientHeight: 700 };
    const following = { scrollTop: 1_100, scrollHeight: 1_800, clientHeight: 700 };

    expect(isScrollNearBottom(browsing)).toBe(false);
    expect(isScrollNearBottom(following)).toBe(true);
  });

  it('keeps the assistant turn anchor stable while a live row becomes sealed', () => {
    const turnId = 'turn:assistant:user-message-1';

    expect(chatMessageAnchorId(turnId, null, true)).toBe(turnId);
    expect(chatMessageAnchorId(turnId, 'sealed-message-9', true)).toBe(turnId);
    expect(chatMessageAnchorId('turn:user:user-message-1', 'user-message-1', false))
      .toBe('user-message-1');
  });
});
