import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchAllowNetwork, fetchCrossSessionMemory, fetchPermissionRules, fetchStrictSandbox,
  saveAllowNetwork, saveCrossSessionMemory, savePermissionRules, saveStrictSandbox,
  normalizePermissionMode, PERMISSION_MODES,
} from './permissionApi';
import { sidecarFetch } from './sidecarUrl';

vi.mock('./sidecarUrl', () => ({ SIDECAR_BASE: '', sidecarFetch: vi.fn() }));
afterEach(() => vi.resetAllMocks());

describe('displayed preference values', () => {
  it('distinguishes false from an unconfirmed state for both wire formats', async () => {
    vi.mocked(sidecarFetch).mockImplementation(async () => Response.json({
      allow_network: 'false', strict_sandbox: true, enabled: 'false', cross_session_memory_enabled: 'true', entries: [],
    }));
    expect(await fetchAllowNetwork()).toBe(false);
    expect(await fetchStrictSandbox()).toBe(true);
    expect((await fetchCrossSessionMemory()).enabled).toBe(false);
    expect(await saveStrictSandbox(true)).toBe(true);
    expect(await saveAllowNetwork(false)).toBe(false);
    expect(await saveCrossSessionMemory(true)).toBe(true);
  });
  it('does not turn a missing or invalid read or write receipt into a preference', async () => {
    vi.mocked(sidecarFetch).mockImplementation(async () => Response.json({
      allow_network: 'error', strict_sandbox: null, entries: [],
    }));
    for (const read of [fetchAllowNetwork, fetchStrictSandbox, fetchCrossSessionMemory]) await expect(read()).rejects.toThrow();
    for (const save of [saveAllowNetwork, saveStrictSandbox, saveCrossSessionMemory]) await expect(save(true)).rejects.toThrow();
  });
});

describe('permission rule response boundary', () => {
  it.each([{}, { rules: null }, { rules: [{ pattern: '', action: 'deny' }] },
    { rules: [{ pattern: 'git', action: 'unknown' }] }])('rejects an invalid response instead of clearing rules: %j', async body => {
    vi.mocked(sidecarFetch).mockImplementation(async () => new Response(JSON.stringify(body)));
    await expect(fetchPermissionRules()).rejects.toThrow('permission-rules');
    await expect(savePermissionRules([{ pattern: 'git', action: 'deny' }])).rejects.toThrow('permission-rules');
  });
  it('preserves the exact ordered rules returned by the owner', async () => {
    const rules = [{ pattern: '^git push', action: 'deny' }, { pattern: '^git', action: 'allow' }];
    vi.mocked(sidecarFetch).mockImplementation(async () => new Response(JSON.stringify({ rules })));
    expect(await fetchPermissionRules()).toEqual(rules);
    expect(await savePermissionRules(rules as Awaited<ReturnType<typeof fetchPermissionRules>>)).toEqual(rules);
  });
});

const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');

describe('Clutch v1.3.0 permission modes', () => {
  it('uses Agent → Plan → Full → Ask and maps legacy Explore to Ask', () => {
    expect(PERMISSION_MODES.map((mode) => mode.id)).toEqual([
      'auto_edit',
      'plan',
      'full',
      'ask',
    ]);
    expect(normalizePermissionMode('explore')).toBe('ask');
    expect(normalizePermissionMode(undefined)).toBe('auto_edit');
    expect(PERMISSION_MODES.find((mode) => mode.id === 'full')?.description)
      .toContain('普通工具自主执行');
  });

  it('shows a permission mode only after the backend acknowledges it', () => {
    const start = appSource.indexOf('const handlePermissionModeChange');
    const end = appSource.indexOf('\n\n', start);
    const handler = appSource.slice(start, end);

    expect(handler).toContain('savePermissionMode(mode)');
    expect(handler).toContain('.then((savedMode) => setPermissionMode(savedMode))');
    expect(handler).not.toContain('setPermissionMode(mode);');
    expect(handler).not.toContain('.catch(() => {})');
  });
});
