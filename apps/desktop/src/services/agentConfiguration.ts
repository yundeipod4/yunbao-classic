import type { AgentCapabilityTier } from './agentCapabilityTiers';

export function resolvePersistedAgentBindings(
  tier: AgentCapabilityTier | string,
  selectedSkills: string[],
  selectedMcpServerIds: string[],
): { skills: string[]; mcpServerIds: string[] } {
  if (tier !== 'full') return { skills: [], mcpServerIds: [] };
  return {
    skills: [...new Set(selectedSkills.map((item) => item.trim()).filter(Boolean))],
    mcpServerIds: [
      ...new Set(selectedMcpServerIds.map((item) => item.trim()).filter(Boolean)),
    ],
  };
}
