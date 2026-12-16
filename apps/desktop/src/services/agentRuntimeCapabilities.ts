import type { CapabilityPackRecord } from './capabilityPackApi';
import type { PromptAssemblyLayerSummary } from './agentApi';

export type PreferenceStatus = boolean | 'loading' | 'unavailable' | 'saving';

export interface AgentPreferences {
  strictSandbox: PreferenceStatus;
  allowNetwork: PreferenceStatus;
  crossSessionMemory: PreferenceStatus;
}

export interface AgentRuntimeCapabilitySummary extends AgentPreferences {
  injectedMemoryLayers: string[];
  capabilityPackCount: number;
  capabilityPackHookCount: number;
  pinnedResourceCount: number;
}

export function buildAgentRuntimeCapabilitySummary(input: AgentPreferences & {
  promptLayers: PromptAssemblyLayerSummary[];
  capabilityPacks: Array<
    Pick<CapabilityPackRecord, 'component_counts'>
  >;
  pinnedResourceCount: number;
}): AgentRuntimeCapabilitySummary {
  return {
    injectedMemoryLayers: input.promptLayers
      .filter(
        (layer) =>
          layer.injected &&
          (layer.name.includes('memory') || layer.name === 'conversation_history'),
      )
      .map((layer) => layer.name),
    strictSandbox: input.strictSandbox,
    allowNetwork: input.allowNetwork,
    crossSessionMemory: input.crossSessionMemory,
    capabilityPackCount: input.capabilityPacks.length,
    capabilityPackHookCount: input.capabilityPacks.reduce(
      (total, pack) => total + (pack.component_counts?.hooks ?? 0),
      0,
    ),
    pinnedResourceCount: Math.max(0, input.pinnedResourceCount),
  };
}
