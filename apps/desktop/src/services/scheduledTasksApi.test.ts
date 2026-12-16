import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sidecarUrl', () => ({
  sidecarFetch: vi.fn(),
  sidecarHttpUrl: (path: string) => path,
}));

import { sidecarFetch } from './sidecarUrl';
import {
  createScheduledTask,
  setScheduledTaskEnabled,
} from './scheduledTasksApi';

describe('scheduled tasks API', () => {
  beforeEach(() => vi.mocked(sidecarFetch).mockReset());

  it('sends explicit confirmation when enabling a persisted task', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ task: { id: 'sched-1', enabled: true } }),
    } as Response);

    await setScheduledTaskEnabled('sched-1', true);

    expect(sidecarFetch).toHaveBeenCalledWith(
      '/api/scheduled-tasks/sched-1/enable',
      expect.objectContaining({ body: JSON.stringify({ confirm: true }) }),
    );
  });

  it('binds optional Agent turns to the current Agent and workspace', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ task: { id: 'sched-2' } }),
    } as Response);

    await createScheduledTask({
      prompt: 'run checks',
      interval_sec: 60,
      run_agent_turn: true,
      agent_id: 'agent-1',
      workspace_path: '/repo',
    });

    expect(sidecarFetch).toHaveBeenCalledWith(
      '/api/scheduled-tasks',
      expect.objectContaining({
        body: JSON.stringify({
          prompt: 'run checks',
          interval_sec: 60,
          run_agent_turn: true,
          agent_id: 'agent-1',
          workspace_path: '/repo',
        }),
      }),
    );
  });
});
