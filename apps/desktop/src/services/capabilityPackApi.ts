import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';
import type { AgentImportSource } from './agentApi';

export interface CapabilityPackRecord {
  id: string;
  name: string;
  description?: string;
  version?: string;
  path?: string;
  skills_mount?: string;
  hooks_path?: string;
  mcp_server_ids?: string[];
  component_counts?: { skills: number; hooks: number; mcp: number };
  skill_map?: Record<string, string>;
  expert_selection?: { source: AgentImportSource; skills: string[] };
}

async function responseError(response: Response, fallback: string): Promise<Error> {
  const body = (await response.json().catch(() => ({}))) as {
    detail?: { message?: string } | string;
  };
  const detail = typeof body.detail === 'string' ? body.detail : body.detail?.message;
  return new Error(detail ?? `${fallback} (${response.status})`);
}

export async function fetchCapabilityPacks(): Promise<CapabilityPackRecord[]> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/capability-packs'));
  if (!response.ok) throw await responseError(response, 'capability-packs fetch failed');
  const body = (await response.json()) as { packs?: CapabilityPackRecord[] };
  return body.packs ?? [];
}

export async function importCapabilityPack(path: string, selection?: { skillPaths: string[]; source: AgentImportSource }): Promise<CapabilityPackRecord> {
  const reconcileReceipt = async (error: unknown): Promise<CapabilityPackRecord> => {
    if (!selection) throw error;
    const records = await fetchCapabilityPacks();
    const existing = records.find(record => JSON.stringify(record.expert_selection?.source) === JSON.stringify(selection.source)
      && JSON.stringify(record.expert_selection?.skills) === JSON.stringify([...selection.skillPaths].sort()));
    if (existing) return existing;
    throw new Error(`资源安装回执不明：${String(error)}；没有重放写入，请核对能力包列表。`);
  };
  let response: Response;
  try {
    response = await sidecarFetch(sidecarHttpUrl('/api/capability-packs/import'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, confirm: true, ...(selection ? { selected_skills: selection.skillPaths, previous_source: selection.source } : {}) }),
    });
  } catch (error) {
    return reconcileReceipt(error);
  }
  if (!response.ok) throw await responseError(response, 'capability pack import failed');
  try {
    const record = await response.json() as CapabilityPackRecord;
    if (selection && (!record.id || selection.skillPaths.some(path => !record.skill_map?.[path]))) {
      throw new Error('安装回执缺少准确方法映射');
    }
    return record;
  } catch (error) {
    return reconcileReceipt(error);
  }
}

export async function uninstallCapabilityPack(packId: string): Promise<void> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/capability-packs/uninstall'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pack_id: packId, confirm: true }),
  });
  if (!response.ok) throw await responseError(response, 'capability pack uninstall failed');
}
