import { afterEach, describe, expect, it, vi } from 'vitest';

import { pollHealth } from './onboardingApi';
import { fetchPreferences } from './themeApi';
import { sidecarFetch } from './sidecarUrl';

vi.mock('./sidecarUrl', () => ({
  SIDECAR_BASE: 'http://test',
  sidecarHttpUrl: (path: string) => `http://test${path}`,
  sidecarFetch: vi.fn(),
}));
afterEach(() => vi.resetAllMocks());

describe('original startup preference read', () => {
  it('keeps actual first-use and completed preferences distinct', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ onboarding_completed: false })));
    expect((await fetchPreferences()).onboarding_completed).toBe(false);
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ onboarding_completed: 'true' })));
    expect((await fetchPreferences()).onboarding_completed).toBe(true);
  });

  it('does not turn HTTP and connection failures into a first-use result', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response('{}', { status: 503 }));
    await expect(fetchPreferences()).rejects.toThrow('preferences failed (503)');
    vi.mocked(sidecarFetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(fetchPreferences()).rejects.toThrow('Failed to fetch');
  });

  it('passes the Gate cancellation through the original authenticated reader', async () => {
    const controller = new AbortController();
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response('{}'));
    await fetchPreferences(controller.signal);
    expect(sidecarFetch).toHaveBeenCalledWith('http://test/api/preferences', { signal: controller.signal });
  });
});

describe('welcome readiness probe', () => {
  it('returns a visible failure on an unreachable service instead of leaving the welcome spinner stuck', async () => {
    vi.mocked(sidecarFetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(pollHealth()).resolves.toEqual({ ok: false, message: 'Failed to fetch' });
  });

  it('still distinguishes ready, HTTP failures and malformed health responses', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ok' }), { headers: { 'Content-Type': 'application/json' } }));
    expect(await pollHealth()).toEqual({ ok: true });
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response('{}', { status: 503 }));
    expect(await pollHealth()).toEqual({ ok: false, message: 'HTTP 503' });
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response('not-json', { headers: { 'Content-Type': 'application/json' } }));
    expect(await pollHealth()).toEqual({ ok: false, message: 'Invalid health response' });
  });
});
