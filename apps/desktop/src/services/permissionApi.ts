import { SIDECAR_BASE as BASE, sidecarFetch } from './sidecarUrl';

/** `explore` is retained only as a legacy API/persisted-data alias of Ask. */
export type PermissionMode = 'ask' | 'auto_edit' | 'plan' | 'full' | 'explore';

export type WorkflowPermissionMode = Exclude<PermissionMode, 'explore'> | 'unknown';

export function workflowPermissionLabel(mode: WorkflowPermissionMode): string {
  return mode === 'unknown' ? '本次 SOP 权限未记录'
    : '本次 SOP · ' + (PERMISSION_MODES.find(item => item.id === mode)!.label) + '（启动设置）';
}

export const PERMISSION_MODES: {
  id: Exclude<PermissionMode, 'explore'>;
  label: string;
  description: string;
  icon: string;
}[] = [
  {
    id: 'auto_edit',
    label: 'Agent',
    description: '可编辑文件并使用工具；高风险命令仍会询问。',
    icon: 'all_inclusive',
  },
  {
    id: 'plan',
    label: 'Plan',
    description: '只读规划，不修改文件或执行变更命令。',
    icon: 'checklist',
  },
  {
    id: 'full',
    label: 'Full',
    description: '普通工具自主执行；危险命令或显式规则仍会询问或阻断。',
    icon: 'warning',
  },
  {
    id: 'ask',
    label: 'Ask',
    description: '仅对话与读取/搜索，不写入文件或执行变更命令。',
    icon: 'chat_bubble',
  },
];

/** Normalize legacy Explore to Ask; new/unknown state defaults to Agent. */
export function normalizePermissionMode(mode: string | null | undefined): PermissionMode {
  const raw = (mode || 'auto_edit').trim().toLowerCase();
  if (raw === 'explore') return 'ask';
  if (raw === 'auto_edit' || raw === 'plan' || raw === 'full' || raw === 'ask') {
    return raw;
  }
  return 'auto_edit';
}

export async function fetchPermissionMode(): Promise<PermissionMode> {
  const response = await sidecarFetch(`${BASE}/api/preferences/permission-mode`);
  if (!response.ok) throw new Error(`permission-mode fetch failed (${response.status})`);
  const body = (await response.json()) as { permission_mode: string };
  return normalizePermissionMode(body.permission_mode);
}

export async function savePermissionMode(mode: PermissionMode): Promise<PermissionMode> {
  const toSave = normalizePermissionMode(mode);
  const response = await sidecarFetch(`${BASE}/api/preferences/permission-mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: toSave }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `permission-mode save failed (${response.status})`);
  }
  const saved = (await response.json()) as { permission_mode: string };
  return normalizePermissionMode(saved.permission_mode);
}

export interface PermissionRule {
  pattern: string;
  action: 'allow' | 'ask' | 'deny';
}

async function permissionRulesResponse(response: Response): Promise<PermissionRule[]> {
  const body = await response.json();
  if (!response.ok) {
    const detail = typeof body?.detail?.message === 'string' ? `: ${body.detail.message}` : '';
    throw new Error(`permission-rules request failed (${response.status})${detail}`);
  }
  if (!body || !Array.isArray(body.rules) || !body.rules.every((rule: unknown) => {
    if (!rule || typeof rule !== 'object') return false;
    const item = rule as Record<string, unknown>;
    return typeof item.pattern === 'string' && item.pattern.trim().length > 0
      && typeof item.action === 'string' && ['allow', 'ask', 'deny'].includes(item.action);
  })) throw new Error('permission-rules returned an invalid policy');
  return body.rules;
}

export async function fetchPermissionRules(): Promise<PermissionRule[]> {
  const response = await sidecarFetch(`${BASE}/api/preferences/permission-rules`);
  return permissionRulesResponse(response);
}

export async function savePermissionRules(rules: PermissionRule[]): Promise<PermissionRule[]> {
  const response = await sidecarFetch(`${BASE}/api/preferences/permission-rules`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rules }),
  });
  return permissionRulesResponse(response);
}

// Read endpoints return booleans. Saving returns the persisted "true"/"false" fields.
// Neither a missing field nor a truthy string is confirmation that the switch changed.
function preferenceValue(value: unknown, key: string): boolean {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw new Error(`Invalid preference receipt (${key})`);
}

export async function fetchStrictSandbox(): Promise<boolean> {
  const response = await sidecarFetch(`${BASE}/api/preferences/strict-sandbox`);
  if (!response.ok) throw new Error(`strict-sandbox fetch failed (${response.status})`);
  return preferenceValue((await response.json())?.strict_sandbox, 'strict_sandbox');
}

export async function saveStrictSandbox(enabled: boolean): Promise<boolean> {
  const response = await sidecarFetch(`${BASE}/api/preferences/strict-sandbox`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  if (!response.ok) throw new Error(`strict-sandbox save failed (${response.status})`);
  return preferenceValue((await response.json())?.strict_sandbox, 'strict_sandbox');
}

export async function fetchAllowNetwork(): Promise<boolean> {
  const response = await sidecarFetch(`${BASE}/api/preferences/allow-network`);
  if (!response.ok) throw new Error(`allow-network fetch failed (${response.status})`);
  return preferenceValue((await response.json())?.allow_network, 'allow_network');
}

export async function saveAllowNetwork(enabled: boolean): Promise<boolean> {
  const response = await sidecarFetch(`${BASE}/api/preferences/allow-network`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  if (!response.ok) throw new Error(`allow-network save failed (${response.status})`);
  return preferenceValue((await response.json())?.allow_network, 'allow_network');
}

export interface CrossSessionMemoryEntry {
  id: string;
  text: string;
  created_at?: number;
  source_run_id?: string;
}

export async function fetchCrossSessionMemory(): Promise<{
  enabled: boolean;
  entries: CrossSessionMemoryEntry[];
}> {
  const response = await sidecarFetch(`${BASE}/api/preferences/cross-session-memory`);
  if (!response.ok) throw new Error(`cross-session-memory fetch failed (${response.status})`);
  const body = await response.json();
  return { enabled: preferenceValue(body?.enabled, 'enabled'), entries: body.entries };
}

export async function saveCrossSessionMemory(enabled: boolean): Promise<boolean> {
  const response = await sidecarFetch(`${BASE}/api/preferences/cross-session-memory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  if (!response.ok) throw new Error(`cross-session-memory save failed (${response.status})`);
  return preferenceValue((await response.json())?.cross_session_memory_enabled, 'cross_session_memory_enabled');
}

export async function clearCrossSessionMemory(): Promise<number> {
  const response = await sidecarFetch(`${BASE}/api/preferences/cross-session-memory/clear`, {
    method: 'POST',
  });
  if (!response.ok) throw new Error(`cross-session-memory clear failed (${response.status})`);
  const body = (await response.json()) as { cleared?: number };
  return body.cleared ?? 0;
}
