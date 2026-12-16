import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sidecarUrl', () => ({
  SIDECAR_BASE: '',
  sidecarFetch: vi.fn(),
}));

import { sidecarFetch } from './sidecarUrl';
import { testMcpServer } from './mcpApi';

describe('MCP Hub API', () => {
  beforeEach(() => vi.mocked(sidecarFetch).mockReset());

  it('probes one registered server through the runtime', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'docs',
        name: 'Docs',
        ok: true,
        toolsCount: 2,
        tools: [{ name: 'read_docs' }, { name: 'search_docs' }],
        error: null,
      }),
    } as Response);

    const result = await testMcpServer('docs');

    expect(result.toolsCount).toBe(2);
    expect(sidecarFetch).toHaveBeenCalledWith(
      '/api/mcp/servers/test',
      expect.objectContaining({ body: JSON.stringify({ id: 'docs' }) }),
    );
  });
});
