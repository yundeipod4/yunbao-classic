import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const providerMark = readFileSync(new URL('./ProviderMark.tsx', import.meta.url), 'utf8');

const consumers = [
  '../AdditionalCliAgents.tsx',
  '../AgentCapabilityTabs.tsx',
  '../AgentManager.tsx',
  '../AiToolIcon.tsx',
  '../ChatInputBar.tsx',
  '../RightPanel.tsx',
  '../WorkflowOrchestration.tsx',
].map((path) => ({ path, source: readFileSync(new URL(path, import.meta.url), 'utf8') }));

describe('fixed-G2 provider mark owner', () => {
  it('owns provider imagery, fallback and size roles in one component', () => {
    expect(providerMark).toContain('data-ui-owner="g2-provider-mark"');
    expect(providerMark).toContain("export type ProviderMarkSize = 'sm' | 'md' | 'lg' | 'card' | 'hero'");
    expect(providerMark).toContain('g2-provider-mark__image');
    expect(providerMark).toContain('<YunbaoIcon');
    expect(providerMark).not.toContain('clutchMarkUrl');
  });

  it('does not let product consumers hand-size provider img elements', () => {
    for (const { path, source } of consumers) {
      expect(source, path).not.toMatch(
        /<img[^>]+className="[^"]*(?:w-(?:3|3\.5|4|5)|h-(?:3|3\.5|4|5)|w-\[(?:14|16|20)px\]|h-\[(?:14|16|20)px\])/u,
      );
    }
  });

  it('routes every provider-aware consumer through ProviderMark', () => {
    for (const { path, source } of consumers) {
      expect(source, path).toContain('ProviderMark');
    }
  });
});
