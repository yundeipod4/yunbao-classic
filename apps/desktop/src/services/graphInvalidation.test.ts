import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  invalidateYunbaoGraph,
  subscribeYunbaoGraphInvalidation,
} from './graphInvalidation';

describe('Yunbao graph invalidation', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces rapid graph changes into one refresh notification', () => {
    vi.useFakeTimers();
    const listener = vi.fn();
    const unsubscribe = subscribeYunbaoGraphInvalidation(listener);

    invalidateYunbaoGraph();
    invalidateYunbaoGraph();
    invalidateYunbaoGraph();
    vi.advanceTimersByTime(119);
    expect(listener).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('stops notifying an unsubscribed cloud map', () => {
    vi.useFakeTimers();
    const listener = vi.fn();
    const unsubscribe = subscribeYunbaoGraphInvalidation(listener);
    unsubscribe();

    invalidateYunbaoGraph(0);
    vi.runAllTimers();

    expect(listener).not.toHaveBeenCalled();
  });
});
