import type { SessionRecord } from './runApi';

/**
 * Orders asynchronous session-list refreshes. A later refresh may finish
 * before an older one, so only the most recently started request may commit
 * its snapshot to the sidebar.
 */
export function createSessionRefreshGate() {
  let latestRequest = 0;

  return {
    start(): number {
      latestRequest += 1;
      return latestRequest;
    },
    isCurrent(request: number): boolean {
      return request === latestRequest;
    },
  };
}

/**
 * The history response is JSON metadata. Compare the complete ordered snapshot,
 * not a UI-field allowlist: new fields and ordering must reach every consumer.
 * Identical polls retain the previous reference (and the sidebar's memoization).
 */
export function reconcileSessionSnapshot(
  previous: SessionRecord[],
  incoming: SessionRecord[],
): SessionRecord[] {
  return JSON.stringify(previous) === JSON.stringify(incoming) ? previous : incoming;
}
