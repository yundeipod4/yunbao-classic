import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sidecarUrl', () => ({
  sidecarFetch: vi.fn(),
  sidecarHttpUrl: (path: string) => path,
}));

import { sidecarFetch } from './sidecarUrl';
import {
  discardSessionWorktree,
  enableSessionWorktree,
  mergeSessionWorktree,
} from './worktreeApi';

describe('worktree API', () => {
  beforeEach(() => vi.mocked(sidecarFetch).mockReset());

  it('scopes every mutation to the run and confirms destructive actions', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ state: { run_id: 'run-1' } }),
    } as Response);

    await enableSessionWorktree('run-1');
    await mergeSessionWorktree('run-1', 'wt_safe');
    await discardSessionWorktree('run-1', 'wt_safe');

    expect(sidecarFetch).toHaveBeenNthCalledWith(
      1,
      '/api/worktree/enable',
      expect.objectContaining({ body: JSON.stringify({ run_id: 'run-1' }) }),
    );
    expect(sidecarFetch).toHaveBeenNthCalledWith(
      2,
      '/api/worktree/wt_safe/merge',
      expect.objectContaining({
        body: JSON.stringify({ run_id: 'run-1', confirm: true }),
      }),
    );
    expect(sidecarFetch).toHaveBeenNthCalledWith(
      3,
      '/api/worktree/wt_safe/discard',
      expect.objectContaining({
        body: JSON.stringify({ run_id: 'run-1', confirm: true }),
      }),
    );
  });

  it('surfaces the backend safety reason', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ detail: '主工作区有未提交改动' }),
    } as Response);

    await expect(enableSessionWorktree('run-1')).rejects.toThrow(
      '主工作区有未提交改动',
    );
  });
});
