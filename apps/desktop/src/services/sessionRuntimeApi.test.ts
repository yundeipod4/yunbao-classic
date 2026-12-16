import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSessionRuntime } from './runApi';

vi.mock('./sidecarUrl', () => ({
  sidecarHttpUrl: (path: string) => path,
  sidecarFetch: (...args: unknown[]) => fetch(...args as Parameters<typeof fetch>),
}));
afterEach(() => vi.unstubAllGlobals());

describe('session Runtime identity read', () => {
  it.each([
    { run_id: 'old', runtime: 'clutch', runtime_ref: null },
    { run_id: 'new', runtime: 'pragma', runtime_ref: { runtime: 'pragma', missionId: 'native', workspacePath: '/original' } },
  ])('reads the saved source for $runtime without inferring from title or active workspace', async record => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(record)));
    vi.stubGlobal('fetch', fetcher);
    const signal = new AbortController().signal;
    expect(await fetchSessionRuntime(record.run_id, signal)).toEqual(record);
    expect(fetcher).toHaveBeenCalledWith(`/api/runs/${record.run_id}/runtime`, { signal });
  });

  it.each([404, 409])('does not route an unknown or rejected source to Clutch (HTTP %s)', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ detail: { message: '准确任务来源不可读' } }), { status },
    )));
    await expect(fetchSessionRuntime('unknown')).rejects.toThrow('准确任务来源不可读');
  });
});
