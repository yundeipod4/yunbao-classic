import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '../types';
import { deleteAgent, fetchAgents, fetchPromptAssembly, generateAgentPrompt, previewAgentImport, previewAgentExamples, saveAgent } from './agentApi';
import { sidecarFetch } from './sidecarUrl';

vi.mock('./sidecarUrl', () => ({ SIDECAR_BASE: '', sidecarFetch: vi.fn() }));
const original = { id: 'role/a', name: 'Original', markdownDoc: 'Business', agentType: 'clutch', extra: { future: true } } as unknown as Agent;
const changed = { ...original, name: 'Edited' };

describe('canonical per-ID Agent writes', () => {
  beforeEach(() => vi.mocked(sidecarFetch).mockReset());

  it('reads the exact role preview with the caller cancellation signal and no write', async () => {
    const summary = { agent_id: original.id, permission_mode: 'read_only', layers: [], total_chars: 0, layer_count: 0 };
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify(summary)));
    const controller = new AbortController();
    expect(await fetchPromptAssembly(original.id, controller.signal)).toEqual(summary);
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/agents/role%2Fa/prompt-assembly', { signal: controller.signal });
  });

  it('reads bundled examples without saving, selecting or installing anything', async () => {
    const preview = { roles: [], skills: [] };
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify(preview)));
    const controller = new AbortController();
    expect(await previewAgentExamples(controller.signal)).toEqual(preview);
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/agents/examples', { signal: controller.signal });
  });

  it('keeps the exact effective GET as the editor base, including built-in fields', async () => {
    const builtin = { ...original, id: 'clutch-agent', name: '云宝助手', description: 'canonical server value' };
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify({ agents: [builtin, original] })));
    expect(await fetchAgents()).toEqual([builtin, original]);
  });

  it('sends only the target and its original record, preserving unknown fields', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify({ agent: changed })));
    expect(await saveAgent(changed, original)).toEqual(changed);
    const [url, init] = vi.mocked(sidecarFetch).mock.calls[0];
    expect(url).toBe('/api/agents/role%2Fa');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(init?.body as string)).toEqual({ agent: changed, previous: original });
  });

  it('reports conflict instead of retrying a write or discarding the manual base', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify({ detail: { message: '查看最新配置后合并' } }), { status: 409 }));
    await expect(saveAgent(changed, original)).rejects.toThrow('查看最新配置后合并');
    expect(sidecarFetch).toHaveBeenCalledOnce();
  });

  it('reconciles an unknown receipt by reading, never repeats or changes the ID', async () => {
    vi.mocked(sidecarFetch).mockRejectedValueOnce(new TypeError('network lost'));
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ agents: [{ ...changed, extra: { future: true } }] })));
    expect(await saveAgent(changed, original)).toEqual(changed);
    expect(vi.mocked(sidecarFetch).mock.calls[1][0]).toBe('/api/agents');
    expect(vi.mocked(sidecarFetch).mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  });

  it('does not claim success when an unknown receipt cannot be verified', async () => {
    vi.mocked(sidecarFetch).mockRejectedValueOnce(new TypeError('network lost'));
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ agents: [original] })));
    await expect(saveAgent(changed, original)).rejects.toThrow('回执不明');
  });

  it('deletes only the given ID after comparing its original record', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify({ status: 'deleted' })));
    await deleteAgent(original.id, original);
    const [url, init] = vi.mocked(sidecarFetch).mock.calls[0];
    expect(url).toBe('/api/agents/role%2Fa');
    expect(init?.method).toBe('DELETE');
    expect(JSON.parse(init?.body as string)).toEqual({ previous: original });
  });

  it('passes explicit generation source and the original abort signal', async () => {
    const controller = new AbortController();
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify({ prompt: 'Business role', source: 'template' })));
    const payload = { name: 'Expert', mode: 'expert' as const, generation: 'template' as const, purpose: 'Business judgement', skill_keys: ['exact/key'] };
    expect(await generateAgentPrompt(payload, controller.signal)).toEqual({ prompt: 'Business role', source: 'template' });
    const init = vi.mocked(sidecarFetch).mock.calls[0][1];
    expect(init?.signal).toBe(controller.signal);
    expect(JSON.parse(init?.body as string)).toEqual(payload);
  });

  it('shows the invalid revision field without echoing the submitted draft', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify({ detail: [{
      loc: ['body', 'current_draft', 'markdownDoc'], msg: 'String should have at most 32000 characters',
      input: 'PRIVATE_MANUAL_DRAFT',
    }] }), { status: 422 }));
    await expect(generateAgentPrompt({ mode: 'expert', purpose: '补充来源核对' }))
      .rejects.toThrow(/^current_draft.markdownDoc: String should have at most 32000 characters$/);
    expect(sidecarFetch).toHaveBeenCalledOnce();
  });

  it.each(['zh', 'en'] as const)('only reads the supplied package path in %s and can cancel a preview', async (language) => {
    const controller = new AbortController();
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify({ package_id: 'reference', roles: [] })));
    await previewAgentImport('/test/reference', controller.signal, language);
    const [url, init] = vi.mocked(sidecarFetch).mock.calls[0];
    expect(url).toBe('/api/agents/import-preview');
    expect(init?.signal).toBe(controller.signal);
    expect(JSON.parse(init?.body as string)).toEqual({ path: '/test/reference', language });
    expect(sidecarFetch).toHaveBeenCalledOnce();
  });
});
