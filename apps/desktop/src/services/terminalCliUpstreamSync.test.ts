import { describe, expect, it } from 'vitest';

import { ADDITIONAL_ROUTED_CLI_TABS } from './agentCapabilityTiers';
import { agentTypeFromAgent, agentTypeLabel } from './agentTypes';
import { CLI_INSTALL_GUIDES, RECOMMENDED_CLI_IDS } from './cliInstallGuides';
import { CLI_DISPLAY, resolveAgentTypeFromDispatchTarget } from './commandDispatchUtils';

describe('Clutch v1.3 terminal CLI synchronization', () => {
  const expected = {
    'zcode-cli': 'ZCode',
    'qoder-cli': 'Qoder',
    'comate-cli': 'Baidu Comate',
    'devin-cli': 'Devin',
    'copilot-cli': 'GitHub Copilot',
    'trae-cli': 'Trae',
    'grok-cli': 'Grok',
  } as const;

  it('normalizes persisted aliases and exposes consistent labels', () => {
    expect(agentTypeFromAgent({ agentType: undefined, aiEngine: 'Z.AI ZCode CLI' })).toBe('zcode-cli');
    expect(agentTypeFromAgent({ agentType: undefined, aiEngine: 'qodercli' })).toBe('qoder-cli');
    expect(agentTypeFromAgent({ agentType: undefined, aiEngine: 'Baidu Comate' })).toBe('comate-cli');
    expect(agentTypeFromAgent({ agentType: undefined, aiEngine: 'GitHub Copilot CLI' })).toBe('copilot-cli');
    expect(agentTypeFromAgent({ agentType: undefined, aiEngine: 'trae-agent' })).toBe('trae-cli');
    expect(agentTypeLabel('devin-cli')).toBe('Devin CLI');
  });

  it('keeps Terminal Orchestra dispatch labels connected to agent types', () => {
    for (const [agentType, display] of Object.entries(expected)) {
      expect(CLI_DISPLAY[agentType]).toBe(display);
      expect(resolveAgentTypeFromDispatchTarget(display)).toBe(agentType);
    }
  });

  it('provides install guidance for every synchronized upstream CLI', () => {
    for (const agentType of Object.keys(expected).filter((item) => item !== 'grok-cli')) {
      expect(CLI_INSTALL_GUIDES[agentType]?.cmd).toBeTruthy();
      expect(RECOMMENDED_CLI_IDS).toContain(agentType);
    }
  });

  it('keeps every terminal runtime visible in capability settings', () => {
    const nativeSettingsTypes = new Set(['claude-cli', 'opencode-cli', 'mimo-cli']);
    const terminalRuntimeTypes = Object.keys(CLI_DISPLAY)
      .filter((agentType) => !nativeSettingsTypes.has(agentType))
      .sort();
    const capabilityTypes = ADDITIONAL_ROUTED_CLI_TABS
      .map((item) => item.agentType)
      .sort();

    expect(capabilityTypes).toEqual(terminalRuntimeTypes);
    for (const item of ADDITIONAL_ROUTED_CLI_TABS) {
      expect(CLI_DISPLAY[item.agentType]).toBeTruthy();
    }
  });
});
