import { describe, expect, it } from 'vitest';
import { buildAgentRuntimeCapabilitySummary } from './agentRuntimeCapabilities';

describe('Agent runtime capability summary', () => {
  it('projects actual prompt layers and global safety/runtime state', () => {
    expect(buildAgentRuntimeCapabilitySummary({
      promptLayers: [
        { name: 'long_term_memory', injected: true, chars: 120 },
        { name: 'project_memory', injected: true, chars: 80 },
        { name: 'mcp_resources', injected: false, chars: 0 },
      ],
      strictSandbox: true,
      allowNetwork: false,
      crossSessionMemory: true,
      capabilityPacks: [
        { component_counts: { skills: 2, hooks: 3, mcp: 1 } },
      ],
      pinnedResourceCount: 2,
    })).toEqual({
      injectedMemoryLayers: ['long_term_memory', 'project_memory'],
      strictSandbox: true,
      allowNetwork: false,
      crossSessionMemory: true,
      capabilityPackCount: 1,
      capabilityPackHookCount: 3,
      pinnedResourceCount: 2,
    });
  });
});
