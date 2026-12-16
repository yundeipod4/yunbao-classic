import { describe, expect, it } from 'vitest';
import { reconnectDelayMs, webSocketIsStale } from './webSocketReconnect';

describe('webSocketReconnect', () => {
  it('uses the Yunbao local-sidecar exponential backoff with bounded jitter', () => {
    expect(reconnectDelayMs(0, () => 0)).toBe(500);
    expect(reconnectDelayMs(1, () => 0)).toBe(1_000);
    expect(reconnectDelayMs(20, () => 0)).toBe(10_000);
    expect(reconnectDelayMs(20, () => 0.999)).toBe(10_249);
  });

  it('detects a half-open socket after two heartbeats with a 30s floor', () => {
    expect(webSocketIsStale(1_000, 30_999, 5_000)).toBe(false);
    expect(webSocketIsStale(1_000, 31_001, 5_000)).toBe(true);
    expect(webSocketIsStale(1_000, 60_999, 30_000)).toBe(false);
    expect(webSocketIsStale(1_000, 61_001, 30_000)).toBe(true);
  });
});
