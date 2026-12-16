import { describe, expect, it } from 'vitest';

import {
  accumulateFastDownGesture,
  resolveChatDownstreamCue,
  shouldShowFastDownScrollHint,
  transitionChatFollowState,
} from './chatScrollHint';
import { canonicalSnapshotForMessages } from '../testSupport/canonicalProjectionFixtures';
import { projectCanonicalTimelineContentRevision } from './chatFeedProjection';

describe('shouldShowFastDownScrollHint', () => {
  it('shows the cue when a fast downward gesture still has substantial content below', () => {
    expect(shouldShowFastDownScrollHint({
      deltaPx: 480,
      elapsedMs: 120,
      remainingPx: 1600,
      viewportHeight: 700,
    })).toBe(true);
    expect(shouldShowFastDownScrollHint({
      deltaPx: 360,
      elapsedMs: 120,
      remainingPx: 420,
      viewportHeight: 700,
    })).toBe(true);
  });

  it('stays quiet for normal reading speed and close-to-bottom scrolling', () => {
    expect(shouldShowFastDownScrollHint({
      deltaPx: 72,
      elapsedMs: 20,
      remainingPx: 1600,
      viewportHeight: 700,
    })).toBe(false);
    expect(shouldShowFastDownScrollHint({
      deltaPx: 80,
      elapsedMs: 160,
      remainingPx: 1600,
      viewportHeight: 700,
    })).toBe(false);
    expect(shouldShowFastDownScrollHint({
      deltaPx: 480,
      elapsedMs: 120,
      remainingPx: 280,
      viewportHeight: 700,
    })).toBe(false);
  });

  it('accumulates the small events emitted by a Mac trackpad gesture', () => {
    let gesture = accumulateFastDownGesture(null, 100, 0);
    gesture = accumulateFastDownGesture(gesture.state, 142, 18);
    gesture = accumulateFastDownGesture(gesture.state, 188, 36);
    gesture = accumulateFastDownGesture(gesture.state, 236, 54);

    expect(gesture.deltaPx).toBe(136);
    expect(shouldShowFastDownScrollHint({
      deltaPx: gesture.deltaPx,
      elapsedMs: gesture.elapsedMs,
      remainingPx: 1800,
      viewportHeight: 700,
    })).toBe(true);
  });

  it('keeps following only until the user deliberately leaves the latest messages', () => {
    const initial = { following: true, hasNewBelow: false, lastScrollTop: 800 };
    const browsing = transitionChatFollowState(initial, {
      type: 'user-scroll',
      scrollTop: 540,
      nearBottom: false,
    });
    const appended = transitionChatFollowState(browsing.state, { type: 'content-appended' });

    expect(browsing).toEqual({
      state: { following: false, hasNewBelow: false, lastScrollTop: 540 },
      shouldFollow: false,
    });
    expect(appended).toEqual({
      state: { following: false, hasNewBelow: true, lastScrollTop: 540 },
      shouldFollow: false,
    });
  });

  it('follows appended content at the bottom and clears the cue after jumping latest', () => {
    expect(transitionChatFollowState(
      { following: true, hasNewBelow: false, lastScrollTop: 800 },
      { type: 'content-appended' },
    )).toEqual({
      state: { following: true, hasNewBelow: false, lastScrollTop: 800 },
      shouldFollow: true,
    });
    expect(transitionChatFollowState(
      { following: false, hasNewBelow: true, lastScrollTop: 540 },
      { type: 'jump-latest' },
    )).toEqual({
      state: { following: true, hasNewBelow: false, lastScrollTop: 540 },
      shouldFollow: true,
    });
  });

  it.each([24, 0.5])('lets a %s px upward gesture leave follow before escaping the bottom margin', (delta) => {
    const browsing = transitionChatFollowState(
      { following: true, hasNewBelow: false, lastScrollTop: 800 },
      { type: 'user-scroll', scrollTop: 800 - delta, nearBottom: true },
    );
    expect(browsing.state.following).toBe(false);
    expect(transitionChatFollowState(browsing.state, { type: 'content-appended' })).toEqual({
      state: { following: false, hasNewBelow: true, lastScrollTop: 800 - delta },
      shouldFollow: false,
    });
    expect(transitionChatFollowState(browsing.state, {
      type: 'user-scroll', scrollTop: 800, nearBottom: true,
    }).state.following).toBe(true);
  });

  it('resolves one downstream cue with new content taking precedence', () => {
    expect(resolveChatDownstreamCue({ hasNewBelow: true, showFastDownScrollHint: true })).toBe('latest');
    expect(resolveChatDownstreamCue({ hasNewBelow: false, showFastDownScrollHint: true })).toBe('browse');
    expect(resolveChatDownstreamCue({ hasNewBelow: false, showFastDownScrollHint: false })).toBeNull();
  });

  it('leaves follow mode when the user jumps to an older rail message', () => {
    expect(transitionChatFollowState(
      { following: true, hasNewBelow: false, lastScrollTop: 900 },
      { type: 'browse-history' },
    )).toEqual({
      state: { following: false, hasNewBelow: false, lastScrollTop: 900 },
      shouldFollow: false,
    });
  });

  it('changes the follow signature when structured content changes without new prose', () => {
    const base = canonicalSnapshotForMessages([{
      id: 'assistant-1',
      agent: '云宝助手',
      text: '正在检查',
      toolSteps: [{
        id: 'tool-1',
        kind: 'read',
        tool: 'Read',
        title: 'Read',
        status: 'running',
        detail: '',
      }],
      todoList: [{ id: 'todo-1', status: 'in_progress', content: '检查消息流' }],
    }], 'running');
    const completed = canonicalSnapshotForMessages([{
      id: 'assistant-1',
      agent: '云宝助手',
      text: '正在检查',
      toolSteps: [{
        id: 'tool-1',
        kind: 'read',
        tool: 'Read',
        title: 'Read',
        status: 'completed',
        detail: 'ok',
      }],
      todoList: [{ id: 'todo-1', status: 'in_progress', content: '检查消息流' }],
    }]);

    expect(projectCanonicalTimelineContentRevision(base.turns))
      .not.toBe(projectCanonicalTimelineContentRevision(completed.turns));
  });
});
