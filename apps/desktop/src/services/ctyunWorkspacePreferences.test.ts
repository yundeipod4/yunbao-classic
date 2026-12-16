import { describe, expect, it, vi } from 'vitest';

import {
  loadCtyunWorkspacePreferences,
  saveCtyunWorkspacePreferences,
  type CtyunPreferenceStorage,
} from './ctyunWorkspacePreferences';

function memoryStorage(seed: Record<string, string> = {}): CtyunPreferenceStorage {
  const values = new Map(Object.entries(seed));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

describe('Tianyi Cloud workspace preference boundary', () => {
  it('normalizes the legacy scenario while preserving credential compatibility values', () => {
    const storage = memoryStorage({
      ctyun_scenario: 'missing-scenario',
      ctyun_ak: 'legacy-ak',
      ctyun_sk: 'legacy-sk',
    });

    expect(loadCtyunWorkspacePreferences(storage)).toEqual({
      scenarioId: 'general',
      accessKey: 'legacy-ak',
      secretKey: 'legacy-sk',
    });
  });

  it('keeps local compatibility writes behind the service and requires backend credential success', async () => {
    const storage = memoryStorage();
    const persistCredentials = vi.fn().mockResolvedValue(true);

    await expect(saveCtyunWorkspacePreferences({
      scenarioId: 'research',
      accessKey: '  ak  ',
      secretKey: '  sk  ',
    }, { storage, persistCredentials })).resolves.toEqual({
      scenarioId: 'research',
      accessKey: 'ak',
      secretKey: 'sk',
    });
    expect(loadCtyunWorkspacePreferences(storage)).toEqual({
      scenarioId: 'research',
      accessKey: 'ak',
      secretKey: 'sk',
    });
    expect(persistCredentials).toHaveBeenCalledWith('ak', 'sk');

    await expect(saveCtyunWorkspacePreferences({
      scenarioId: 'ops',
      accessKey: 'ak',
      secretKey: 'sk',
    }, {
      storage,
      persistCredentials: vi.fn().mockResolvedValue(false),
    })).rejects.toThrow('天翼云凭据保存失败');
  });
});
