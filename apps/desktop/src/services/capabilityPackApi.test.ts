import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sidecarUrl', () => ({
  sidecarFetch: vi.fn(),
  sidecarHttpUrl: (path: string) => path,
}));

import { sidecarFetch } from './sidecarUrl';
import { importCapabilityPack, uninstallCapabilityPack } from './capabilityPackApi';

const source = { path: '/test/reference', files: [], archive_size: null, archive_modified_ns: null };
const selection = { skillPaths: ['skills/review'], source };

describe('capability pack API', () => {
  beforeEach(() => vi.mocked(sidecarFetch).mockReset());

  it('sends explicit confirmation for import and uninstall', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'pack_a1b2c3d4', name: 'Demo' }),
    } as Response);

    await importCapabilityPack('/tmp/demo.zip');
    await uninstallCapabilityPack('pack_a1b2c3d4');

    expect(sidecarFetch).toHaveBeenNthCalledWith(
      1,
      '/api/capability-packs/import',
      expect.objectContaining({
        body: JSON.stringify({ path: '/tmp/demo.zip', confirm: true }),
      }),
    );
    expect(sidecarFetch).toHaveBeenNthCalledWith(
      2,
      '/api/capability-packs/uninstall',
      expect.objectContaining({
        body: JSON.stringify({ pack_id: 'pack_a1b2c3d4', confirm: true }),
      }),
    );
  });

  it('limits an expert import to explicit method paths and the reviewed source', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(new Response(JSON.stringify({ id: 'pack_one', skill_map: { 'skills/review': 'exact/review' } })));
    await importCapabilityPack('/test/reference', selection);
    const init = vi.mocked(sidecarFetch).mock.calls[0][1];
    expect(JSON.parse(init?.body as string)).toEqual({ path: '/test/reference', confirm: true, selected_skills: ['skills/review'], previous_source: source });
  });

  it('reconciles a lost selective receipt without replaying the install', async () => {
    const record = { id: 'pack_one', expert_selection: { source, skills: ['skills/review'] }, skill_map: { 'skills/review': 'exact/review' } };
    vi.mocked(sidecarFetch).mockRejectedValueOnce(new TypeError('lost receipt'));
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ packs: [record] })));
    expect(await importCapabilityPack('/test/reference', selection)).toEqual(record);
    expect(vi.mocked(sidecarFetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('does not claim a completed install when a lost receipt cannot be reconciled', async () => {
    vi.mocked(sidecarFetch).mockRejectedValueOnce(new TypeError('lost receipt'));
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ packs: [] })));
    await expect(importCapabilityPack('/test/reference', selection)).rejects.toThrow('回执不明');
  });

  it('reconciles a truncated successful receipt with the original registry', async () => {
    const record = { id: 'pack_one', expert_selection: { source, skills: ['skills/review'] }, skill_map: { 'skills/review': 'exact/review' } };
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response('{"id":'));
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ packs: [record] })));
    expect(await importCapabilityPack('/test/reference', selection)).toEqual(record);
    expect(vi.mocked(sidecarFetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
});
