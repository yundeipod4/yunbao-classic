import { CTYUN_SCENARIOS, SCENARIO_STORAGE_KEY } from './ctyunScenarios';
import { saveCtyunCredentials } from './yunbaoApi';

const LEGACY_ACCESS_KEY = 'ctyun_ak';
const LEGACY_SECRET_KEY = 'ctyun_sk';

export interface CtyunPreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface CtyunWorkspacePreferences {
  scenarioId: string;
  accessKey: string;
  secretKey: string;
}

type SaveOptions = {
  storage?: CtyunPreferenceStorage | null;
  persistCredentials?: (accessKey: string, secretKey: string) => Promise<boolean>;
};

function browserStorage(): CtyunPreferenceStorage | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

function normalizedScenarioId(value: string | null): string {
  return CTYUN_SCENARIOS.some((scenario) => scenario.id === value) ? value! : 'general';
}

/**
 * The backend credential file is authoritative. These local values are only a
 * compatibility bridge for installations that historically prefilled AK/SK
 * from browser storage; visible settings never read that storage directly.
 */
export function loadCtyunWorkspacePreferences(
  storage: CtyunPreferenceStorage | null = browserStorage(),
): CtyunWorkspacePreferences {
  return {
    scenarioId: normalizedScenarioId(storage?.getItem(SCENARIO_STORAGE_KEY) ?? null),
    accessKey: storage?.getItem(LEGACY_ACCESS_KEY) ?? '',
    secretKey: storage?.getItem(LEGACY_SECRET_KEY) ?? '',
  };
}

export async function saveCtyunWorkspacePreferences(
  input: CtyunWorkspacePreferences,
  options: SaveOptions = {},
): Promise<CtyunWorkspacePreferences> {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const persistCredentials = options.persistCredentials ?? saveCtyunCredentials;
  const next = {
    scenarioId: normalizedScenarioId(input.scenarioId),
    accessKey: input.accessKey.trim(),
    secretKey: input.secretKey.trim(),
  };

  if (Boolean(next.accessKey) !== Boolean(next.secretKey)) {
    throw new Error('请同时填写 Access Key 和 Secret Key');
  }
  if (next.accessKey && !(await persistCredentials(next.accessKey, next.secretKey))) {
    throw new Error('天翼云凭据保存失败');
  }

  storage?.setItem(SCENARIO_STORAGE_KEY, next.scenarioId);
  storage?.setItem(LEGACY_ACCESS_KEY, next.accessKey);
  storage?.setItem(LEGACY_SECRET_KEY, next.secretKey);
  if (typeof globalThis.window !== 'undefined') {
    globalThis.window.dispatchEvent(new CustomEvent('ctyun:scenario-changed', {
      detail: next.scenarioId,
    }));
  }
  return next;
}
