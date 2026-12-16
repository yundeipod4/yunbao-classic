import type { Agent } from '../types';
import type { ExpertAuthoringDraft, ExpertNoteSelection, ExpertSkillReference, TaskNoteMaterial } from '@yunbao/workstation-shared-types';

import { SIDECAR_BASE as BASE, sidecarFetch } from './sidecarUrl';

export async function fetchAgents(): Promise<Agent[]> {
  const response = await sidecarFetch(`${BASE}/api/agents`);
  if (!response.ok) throw new Error(`agents fetch failed (${response.status})`);
  const body = (await response.json()) as { agents: Agent[] };
  // The API owns effective built-in/migration values. Do not rewrite the
  // original record used for optimistic conflict checking with display text.
  return body.agents;
}

async function agentWriteError(response: Response): Promise<Error> {
  const body = await response.json().catch(() => null) as { detail?: string | { message?: string } } | null;
  const detail = body?.detail;
  return new Error((typeof detail === 'string' ? detail : detail?.message) ?? `Agent 保存失败 (${response.status})`);
}

function sameAgentRecord(left: Agent, right: Agent): boolean {
  const canonical = (value: Agent) => JSON.stringify(value, (_key, child) =>
    child && typeof child === 'object' && !Array.isArray(child)
      ? Object.fromEntries(Object.entries(child).sort(([a], [b]) => a.localeCompare(b))) : child);
  return canonical(left) === canonical(right);
}

async function reconcileAgentSave(agent: Agent, cause: unknown): Promise<Agent> {
  let latest: Agent | undefined;
  try { latest = (await fetchAgents()).find(item => item.id === agent.id); }
  catch (readError) { throw new Error(`保存回执不明，读取最新配置也失败：${String(cause)}；${String(readError)}。编辑稿已保留。`); }
  if (latest && sameAgentRecord(latest, agent)) return latest;
  throw new Error(`保存回执不明：${String(cause)}。请查看最新配置后重试，编辑稿已保留。`);
}

export async function saveAgent(agent: Agent, previous: Agent | null): Promise<Agent> {
  let response: Response;
  try {
    response = await sidecarFetch(`${BASE}/api/agents/${encodeURIComponent(agent.id)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent, previous }),
    });
  } catch (error) { return reconcileAgentSave(agent, error); }
  if (!response.ok) throw await agentWriteError(response);
  try { return ((await response.json()) as { agent: Agent }).agent; }
  catch (error) { return reconcileAgentSave(agent, error); }
}

export async function deleteAgent(id: string, previous: Agent): Promise<void> {
  let response: Response;
  try {
    response = await sidecarFetch(`${BASE}/api/agents/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ previous }),
    });
  } catch (error) {
    // A lost receipt is reconciled by a read, never a blind destructive retry.
    if ((await fetchAgents()).some(item => item.id === id)) throw new Error(`删除回执不明：${String(error)}。原列表保留，请查看最新配置。`);
    return;
  }
  if (!response.ok) throw await agentWriteError(response);
}

export async function saveAgents(agents: Agent[], previousAgents?: Agent[]): Promise<void> {
  const response = await sidecarFetch(`${BASE}/api/agents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agents, previous_agents: previousAgents }),
  });
  if (!response.ok) throw await agentWriteError(response);
}

export interface GenerateAgentPromptResult {
  prompt: string;
  source: 'llm' | 'template';
  draft?: ExpertAuthoringDraft;
  assumptions?: string[];
  gaps?: string[];
  missing_skills?: string[];
  materials?: Array<{
    kind?: 'attachment' | 'task_record' | 'note_selection' | 'skill_reference';
    key: string;
    status: 'read' | 'truncated' | 'unavailable' | 'not_read';
    characters: number;
    path?: string;
    reason?: string;
  }>;
  references_read?: boolean;
}

export interface AgentImportSource {
  path: string;
  files: Array<{ path: string; size: number; modified_ns: string }>;
  archive_size: number | null;
  archive_modified_ns: string | null;
}

export interface AgentImportPreview {
  source_path: string;
  language?: 'zh' | 'en';
  package_id: string;
  version: string;
  license: string;
  source: AgentImportSource;
  roles: Array<{ path: string; name: string; description: string; markdownDoc: string;
    method_paths: string[]; unresolved_methods: string[]; unmapped_fields: string[];
    copy_allowed: boolean; existing_agent_id: string | null;
    display?: { profession?: string; displayName?: string; displayDescription?: string };
    defaults?: { avatar?: string; tags?: string[]; examplePrompts?: string[]; adaptationNotes?: string[] } }>;
  skills: Array<{ path: string; name: string; description: string; license: string;
    installable: boolean; key: string | null; registered: boolean }>;
  unmapped_fields: string[];
}

export async function previewAgentImport(path: string, signal?: AbortSignal, language: 'zh' | 'en' = 'zh'): Promise<AgentImportPreview> {
  const response = await sidecarFetch(`${BASE}/api/agents/import-preview`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, language }), signal,
  });
  if (!response.ok) throw await agentWriteError(response);
  return response.json() as Promise<AgentImportPreview>;
}

export async function previewAgentExamples(signal?: AbortSignal): Promise<AgentImportPreview> {
  const response = await sidecarFetch(`${BASE}/api/agents/examples`, { signal });
  if (!response.ok) throw await agentWriteError(response);
  return response.json() as Promise<AgentImportPreview>;
}

export interface ExpertSkillReferencePreview extends ExpertSkillReference {
  source: string;
  content: string;
  characters: number;
  truncated: boolean;
}

export async function previewExpertSkillReference(reference: ExpertSkillReference, signal?: AbortSignal): Promise<ExpertSkillReferencePreview> {
  const response = await sidecarFetch(`${BASE}/api/agents/skill-reference-preview`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reference), signal,
  });
  if (!response.ok) throw await agentWriteError(response);
  return response.json() as Promise<ExpertSkillReferencePreview>;
}

export async function generateAgentPrompt(payload: {
  name?: string;
  description?: string;
  mode?: 'execution' | 'expert';
  purpose?: string;
  skill_keys?: string[];
  reference_paths?: string[];
  task_note_materials?: TaskNoteMaterial[];
  note_selections?: ExpertNoteSelection[];
  skill_references?: ExpertSkillReference[];
  current_draft?: Pick<ExpertAuthoringDraft, 'markdownDoc' | 'skillUsage' | 'tags' | 'examplePrompts'>;
  generation?: 'llm' | 'template';
}, signal?: AbortSignal): Promise<GenerateAgentPromptResult> {
  const response = await sidecarFetch(`${BASE}/api/agents/generate-prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      detail?: string | { message?: string } | Array<{ loc: Array<string | number>; msg: string }>;
    };
    const detail = body.detail;
    const message = Array.isArray(detail)
      ? detail.map(issue => `${issue.loc.slice(1).join('.')}: ${issue.msg}`).join('; ')
      : typeof detail === 'string' ? detail : detail?.message;
    throw new Error(message || `生成建议失败（HTTP ${response.status}）`);
  }
  return response.json() as Promise<GenerateAgentPromptResult>;
}

export interface PromptAssemblyLayerSummary {
  name: string;
  chars: number;
  injected: boolean;
}

export interface PromptAssemblySummary {
  agent_id: string;
  permission_mode: string;
  layer_count: number;
  total_chars: number;
  layers: PromptAssemblyLayerSummary[];
}

export async function fetchPromptAssembly(
  agentId: string,
  signal?: AbortSignal,
): Promise<PromptAssemblySummary> {
  const id = encodeURIComponent(agentId.trim() || 'clutch-agent');
  const response = await sidecarFetch(`${BASE}/api/agents/${id}/prompt-assembly`, { signal });
  if (!response.ok) {
    throw new Error(`prompt assembly fetch failed (${response.status})`);
  }
  return response.json() as Promise<PromptAssemblySummary>;
}
