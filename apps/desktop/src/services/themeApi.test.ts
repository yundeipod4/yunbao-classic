import { afterEach, describe, expect, it, vi } from 'vitest';

import { THEME_PRESET_IDS, normalizeThemePresetId, fetchPreferences, saveExpertShortcut, saveWorkingMascotPreference } from './themeApi';
import { sidecarFetch } from './sidecarUrl';

vi.mock('./sidecarUrl', () => ({ SIDECAR_BASE: 'http://test', sidecarFetch: vi.fn() }));
afterEach(() => vi.resetAllMocks());

describe('working mascot preferences', () => {
  it('keeps the classic square for legacy preferences without changing the avatar', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ user_avatar: 'existing' })));
    const prefs = await fetchPreferences();
    expect(prefs.working_mascot).toEqual({ shape: 'square', palette: 'night' });
    expect(prefs.user_avatar).toBe('existing');
  });

  it('round-trips shape and palette through the original preferences API', async () => {
    const value = { shape: 'tuft', palette: 'milk' } as const;
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ working_mascot: value })));
    expect(await saveWorkingMascotPreference(value)).toEqual(value);
    expect(sidecarFetch).toHaveBeenCalledWith('http://test/api/preferences/working-mascot', expect.objectContaining({
      method: 'POST', body: JSON.stringify(value),
    }));
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ working_mascot: value })));
    expect((await fetchPreferences()).working_mascot).toEqual(value);
  });

  it('does not invent a saved selection for failure or an invalid response', async () => {
    const value = { shape: 'cloud', palette: 'coral' } as const;
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response('denied', { status: 500 }));
    await expect(saveWorkingMascotPreference(value)).rejects.toThrow('500');
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response('{}'));
    await expect(saveWorkingMascotPreference(value)).rejects.toThrow('缺少配置');
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ working_mascot: { shape: 'orb', palette: 'night' } })));
    await expect(fetchPreferences()).rejects.toThrow('配置读取失败');
  });
});

describe('expert shortcut preferences', () => {
  it('reads the same ordered preferences and leaves legacy preferences empty', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ active_theme_id: 'dark', expert_shortcut_ids: ['b', 'a'] })));
    expect((await fetchPreferences()).expert_shortcut_ids).toEqual(['b', 'a']);
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ active_theme_id: 'dark' })));
    expect((await fetchPreferences()).expert_shortcut_ids).toEqual([]);
  });

  it('sends only one explicit mutation and waits for the saved list', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(sidecarFetch).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const completed = vi.fn();
    const saving = saveExpertShortcut('expert-a', true).then(completed);
    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();
    expect(sidecarFetch).toHaveBeenCalledWith('http://test/api/preferences/expert-shortcuts', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ agent_id: 'expert-a', pinned: true }),
    }));
    finish(new Response(JSON.stringify({ expert_shortcut_ids: ['expert-b', 'expert-a'] })));
    await saving;
    expect(completed).toHaveBeenCalledWith(['expert-b', 'expert-a']);
  });

  it('keeps write and invalid-response failures visible instead of inventing success', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ detail: { message: 'read-only preferences' } }), { status: 500 }));
    await expect(saveExpertShortcut('expert-a', true)).rejects.toThrow('read-only preferences');
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response('{}'));
    await expect(saveExpertShortcut('expert-a', false)).rejects.toThrow('常用专家');
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ expert_shortcut_ids: 'expert-a' })));
    await expect(fetchPreferences()).rejects.toThrow('常用专家');
  });
});

describe('fixed G2 appearance preference translation', () => {
  it('exposes only the upstream light, dark and system choices', () => {
    expect(THEME_PRESET_IDS).toEqual(['light', 'dark', 'system']);
  });

  it('reads legacy light-palette ids without retaining them as UI owners', () => {
    expect(normalizeThemePresetId('pristine-light')).toBe('light');
    expect(normalizeThemePresetId('nordic-frost')).toBe('light');
    expect(normalizeThemePresetId('amber-warm')).toBe('light');
    expect(normalizeThemePresetId('dark')).toBe('dark');
    expect(normalizeThemePresetId('unknown')).toBe('system');
  });
});
