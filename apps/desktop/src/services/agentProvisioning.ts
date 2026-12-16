import type { Agent } from '../types';
import { fetchAgents, saveAgent } from './agentApi';
import { CLUTCH_AGENT_TYPE, agentTypeFromTool } from './agentTypes';
import { isBuiltinAgent } from './builtinAgent';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';
import type { AiToolStatus } from './toolsApi';

export function findExistingAgentForTool(tool: AiToolStatus, existingAgents: Agent[]): Agent | null {
  const agentType = agentTypeFromTool(tool);
  if (!agentType || agentType === CLUTCH_AGENT_TYPE) return null;
  const nameLower = tool.name.trim().toLowerCase();
  return (
    existingAgents.find(
      (agent) =>
        !isBuiltinAgent(agent)
        && agent.profileKind !== 'expert'
        && (agent.agentType === agentType || agent.name.trim().toLowerCase() === nameLower),
    ) ?? null
  );
}

export function buildAgentFromConnectedTool(
  tool: AiToolStatus,
  agentType: string,
  ollamaModel?: string,
): Agent {
  const name = tool.name.trim();
  const todayStr = new Date().toISOString().replace('T', ' ').substring(0, 16);
  return {
    id: `agent-${crypto.randomUUID()}`,
    name,
    description: `Auto-provisioned from ${name} during onboarding.`,
    markdownDoc: `# ${name}\n\nConnected CLI agent for ${name}.`,
    lastModified: todayStr,
    avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(name)}`,
    deliverables: [],
    mcpTools: [],
    mcpServerIds: [],
    agentType,
    ollamaModel: agentType === 'ollama-cli' ? ollamaModel : undefined,
    skills: [],
  };
}

export interface OllamaStatus {
  ok?: boolean;
  models?: string[];
  reason?: string;
  error?: string;
  app_installed?: boolean;
  binary_installed?: boolean;
}

export async function fetchOllamaStatus(): Promise<OllamaStatus> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/models/ollama'));
  return response.json() as Promise<OllamaStatus>;
}

export async function startOllamaServer(): Promise<OllamaStatus> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/models/ollama/start'), {
    method: 'POST',
  });
  const data = (await response.json().catch(() => ({}))) as OllamaStatus;
  return response.ok ? data : { ...data, ok: false };
}

export async function fetchOllamaModelNames(): Promise<string[]> {
  const data = await fetchOllamaStatus();
  return data.ok && Array.isArray(data.models) ? data.models : [];
}

export async function ensureAgentForConnectedTool(
  tool: AiToolStatus,
  existingAgents?: Agent[],
): Promise<Agent | null> {
  const agentType = agentTypeFromTool(tool);
  if (!agentType || agentType === CLUTCH_AGENT_TYPE) return null;
  if (!tool.name.trim()) return null;

  const agents = existingAgents ?? (await fetchAgents());
  const existing = findExistingAgentForTool(tool, agents);
  if (existing) return existing;

  let ollamaModel: string | undefined;
  if (agentType === 'ollama-cli') {
    const models = await fetchOllamaModelNames();
    if (models.length === 0) return null;
    ollamaModel = models[0];
  }

  const newAgent = buildAgentFromConnectedTool(tool, agentType, ollamaModel);
  return saveAgent(newAgent, null);
}
