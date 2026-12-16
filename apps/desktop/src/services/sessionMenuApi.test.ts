import { afterEach, describe, expect, it, vi } from 'vitest';
import { archiveSession, forkSession, renameSession } from './runApi';

vi.mock('./sidecarUrl', () => ({ sidecarHttpUrl: (path: string) => path, sidecarFetch: (...args: unknown[]) => fetch(...args as Parameters<typeof fetch>) }));
afterEach(() => vi.unstubAllGlobals());

describe('session menu API failures', () => {
  it.each([
    ['归档', () => archiveSession('a', true)],
    ['重命名', () => renameSession('a', 'new')],
    ['分叉', () => forkSession('a')],
  ] as const)('%s preserves backend rejection instead of reporting false success', async (_, action) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: { message: '请先停止任务' } }), { status: 409 })));
    await expect(action()).rejects.toThrow('请先停止任务');
  });
});
