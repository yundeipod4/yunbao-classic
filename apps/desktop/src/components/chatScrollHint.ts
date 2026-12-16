export type FastDownScrollSample = {
  deltaPx: number;
  elapsedMs: number;
  remainingPx: number;
  viewportHeight: number;
};

export type FastDownGestureState = {
  startTop: number;
  startAt: number;
  lastTop: number;
  lastAt: number;
};

export type ChatFollowState = {
  following: boolean;
  hasNewBelow: boolean;
  lastScrollTop: number;
};

export type ChatFollowEvent =
  | { type: 'user-scroll'; scrollTop: number; nearBottom: boolean }
  | { type: 'browse-history' }
  | { type: 'content-appended' }
  | { type: 'jump-latest' };

export function transitionChatFollowState(
  state: ChatFollowState,
  event: ChatFollowEvent,
): { state: ChatFollowState; shouldFollow: boolean } {
  if (event.type === 'browse-history') {
    return {
      state: { ...state, following: false },
      shouldFollow: false,
    };
  }
  if (event.type === 'jump-latest') {
    return {
      state: { ...state, following: true, hasNewBelow: false },
      shouldFollow: true,
    };
  }
  if (event.type === 'content-appended') {
    return state.following
      ? { state: { ...state, hasNewBelow: false }, shouldFollow: true }
      : { state: { ...state, hasNewBelow: true }, shouldFollow: false };
  }

  // Upward reading intent wins even inside the 120px bottom margin. Otherwise
  // every small trackpad gesture is reclassified as following before it escapes.
  const movedUp = event.scrollTop < state.lastScrollTop;
  if (event.nearBottom && !movedUp) {
    return {
      state: {
        following: true,
        hasNewBelow: false,
        lastScrollTop: event.scrollTop,
      },
      shouldFollow: false,
    };
  }
  return {
    state: {
      following: movedUp ? false : state.following,
      hasNewBelow: state.hasNewBelow,
      lastScrollTop: event.scrollTop,
    },
    shouldFollow: false,
  };
}

export function resolveChatDownstreamCue({
  hasNewBelow,
  showFastDownScrollHint,
}: {
  hasNewBelow: boolean;
  showFastDownScrollHint: boolean;
}): 'latest' | 'browse' | null {
  if (hasNewBelow) return 'latest';
  if (showFastDownScrollHint) return 'browse';
  return null;
}

/**
 * Trackpad scrolling arrives as many small events. Accumulate one continuous
 * downward gesture instead of requiring a single oversized browser event.
 */
export function accumulateFastDownGesture(
  previous: FastDownGestureState | null,
  top: number,
  at: number,
): { state: FastDownGestureState; deltaPx: number; elapsedMs: number } {
  if (!previous) {
    const state = { startTop: top, startAt: at, lastTop: top, lastAt: at };
    return { state, deltaPx: 0, elapsedMs: 0 };
  }
  const gapMs = at - previous.lastAt;
  const reversed = top < previous.lastTop - 8;
  const interrupted = gapMs > 180 || gapMs < 0;
  const startTop = reversed || interrupted ? previous.lastTop : previous.startTop;
  const startAt = reversed || interrupted ? previous.lastAt : previous.startAt;
  const state = { startTop, startAt, lastTop: top, lastAt: at };
  return {
    state,
    deltaPx: Math.max(0, top - startTop),
    elapsedMs: Math.max(0, at - startAt),
  };
}

/**
 * Reveal a direction cue only for an intentional fast descent. The caller keeps
 * it visible while there is still substantial content below; slow reading and
 * the final viewport never receive a redundant prompt.
 */
export function shouldShowFastDownScrollHint({
  deltaPx,
  elapsedMs,
  remainingPx,
  viewportHeight,
}: FastDownScrollSample): boolean {
  // 触控板的一两个微小采样也可能有很高的瞬时速度；把它们当作快速浏览会让
  // 提示频繁闪现。必须是一次明确的向下位移，才展示这个方向引导。
  if (deltaPx < 120 || elapsedMs <= 0) return false;
  const velocityPxPerMs = deltaPx / elapsedMs;
  return velocityPxPerMs >= 1.2 && remainingPx > Math.max(viewportHeight * 0.55, 280);
}
