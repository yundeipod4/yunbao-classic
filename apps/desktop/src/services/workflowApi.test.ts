import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sidecarUrl', () => ({
  SIDECAR_BASE: '',
  sidecarFetch: vi.fn(),
}));

import { sidecarFetch } from './sidecarUrl';
import { listWorkflowItems, loadWorkflowById } from './workflowApi';

function response(body: unknown): Response {
  return {
    ok: true,
    json: async () => body,
  } as Response;
}

describe('workflowApi catalog', () => {
  beforeEach(() => vi.mocked(sidecarFetch).mockReset());

  it('projects the same user override that the runtime resolves', async () => {
    vi.mocked(sidecarFetch).mockImplementation(async url => String(url).endsWith('/user')
      ? response({ workflow_ids: ['same-id'] })
      : response({ workflow: { id: 'same-id', name: String(url).includes('/user/') ? 'User override' : 'Old template' } }));
    await expect(loadWorkflowById('same-id')).resolves.toMatchObject({ name: 'User override' });
  });

  it('does not replace a broken user workflow with a working template', async () => {
    vi.mocked(sidecarFetch).mockImplementation(async url => String(url).endsWith('/user')
      ? response({ workflow_ids: ['same-id'] })
      : String(url).includes('/user/')
        ? new Response(JSON.stringify({ detail: 'User workflow unavailable' }), { status: 503 })
        : response({ workflow: { id: 'same-id', name: 'Old template' } }));
    await expect(loadWorkflowById('same-id')).rejects.toThrow('User workflow unavailable');
  });

  it('loads a built-in only when no user override exists', async () => {
    vi.mocked(sidecarFetch).mockImplementation(async url => String(url).endsWith('/user')
      ? response({ workflow_ids: [] })
      : response({ workflow: { id: 'template', name: 'Built-in' } }));
    await expect(loadWorkflowById('template')).resolves.toMatchObject({ name: 'Built-in' });
    expect(vi.mocked(sidecarFetch).mock.calls.map(([url]) => url)).toEqual(['/api/workflows/user', '/api/workflows/templates/template']);
  });

  it('does not turn a failed catalog read into a template selection', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify({ detail: { message: 'Catalog unavailable' } }), { status: 503 }));
    await expect(loadWorkflowById('template')).rejects.toThrow('Catalog unavailable');
    expect(sidecarFetch).toHaveBeenCalledTimes(1);
  });

  it('shows built-in templates while allowing a user workflow to override the same id', async () => {
    vi.mocked(sidecarFetch).mockImplementation(async (url) => {
      const path = String(url);
      if (path === '/api/workflows/templates') {
        return response({ workflow_ids: ['video-production', 'weather-to-vision'] });
      }
      if (path === '/api/workflows/user') {
        return response({ workflow_ids: ['video-production', 'my-flow'] });
      }
      if (path === '/api/workflows/user/video-production') {
        return response({ workflow: { id: 'video-production', name: 'My Video Flow', version: 1, nodes: [], edges: [] } });
      }
      if (path === '/api/workflows/user/my-flow') {
        return response({ workflow: { id: 'my-flow', name: 'My Flow', version: 1, nodes: [], edges: [] } });
      }
      if (path === '/api/workflows/templates/weather-to-vision') {
        return response({ workflow: { id: 'weather-to-vision', name: 'Weather Vision', version: 1, nodes: [], edges: [] } });
      }
      return response({});
    });

    await expect(listWorkflowItems()).resolves.toEqual([
      expect.objectContaining({ id: 'video-production', name: 'My Video Flow', source: 'user', readOnly: false }),
      expect.objectContaining({ id: 'my-flow', name: 'My Flow', source: 'user', readOnly: false }),
      expect.objectContaining({ id: 'weather-to-vision', name: 'Weather Vision', source: 'template', readOnly: true }),
    ]);
    expect(vi.mocked(sidecarFetch).mock.calls.map(([url]) => String(url))).not.toContain(
      '/api/workflows/templates/video-production',
    );
  });
});
