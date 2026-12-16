import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sidecarUrl', () => ({
  SIDECAR_BASE: 'http://sidecar.test',
  sidecarAuthedHttpUrl: vi.fn(),
  sidecarFetch: vi.fn(),
}));

import { sidecarFetch } from './sidecarUrl';
import { reviseArtifact } from './yunbaoApi';

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(sidecarFetch).mockReset();
});

describe('reviseArtifact', () => {
  it('posts only the artifact path and feedback, then polls the shared job', async () => {
    vi.useFakeTimers();
    vi.mocked(sidecarFetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({
        job_id: 'revision-job',
        timeout_sec: 540,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: 'done',
        artifact: {
          id: 'new',
          title: '原网页 · 修改版',
          created_at: '2026-07-30T12:00:00',
          mode: 'note',
          path: 'wsartifacts/new.html',
        },
      }), { status: 200 }));

    const pending = reviseArtifact(
      'wsartifacts/original.html',
      '改成冷灰蓝',
    );
    await vi.advanceTimersByTimeAsync(2000);

    await expect(pending).resolves.toMatchObject({ id: 'new' });
    expect(sidecarFetch).toHaveBeenNthCalledWith(
      1,
      'http://sidecar.test/api/yunbao/artifact/revise',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          path: 'wsartifacts/original.html',
          feedback: '改成冷灰蓝',
        }),
      }),
    );
    expect(sidecarFetch).toHaveBeenNthCalledWith(
      2,
      'http://sidecar.test/api/yunbao/artifact/job?id=revision-job',
    );
  });
});
