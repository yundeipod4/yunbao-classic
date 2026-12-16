const STALE_SOCKET_FLOOR_MS = 30_000;
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 10_000;
const RECONNECT_JITTER_MS = 250;

/** Local sidecar reconnect backoff: faster than remote Kimi daemon, same shape. */
export function reconnectDelayMs(
  attempts: number,
  random: () => number = Math.random,
): number {
  const safeAttempts = Math.max(0, Math.floor(attempts));
  const base = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** safeAttempts);
  const jitter = Math.floor(Math.min(0.999999, Math.max(0, random())) * RECONNECT_JITTER_MS);
  return base + jitter;
}

export function webSocketIsStale(
  lastActivityAt: number,
  now: number,
  heartbeatMs = 30_000,
): boolean {
  const threshold = Math.max(heartbeatMs * 2, STALE_SOCKET_FLOOR_MS);
  return lastActivityAt > 0 && now - lastActivityAt > threshold;
}
