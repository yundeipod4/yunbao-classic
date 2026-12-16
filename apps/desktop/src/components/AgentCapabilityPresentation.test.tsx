import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AdditionalCliAgents } from './AdditionalCliAgents';
import { AgentNativeCapabilityHint } from './AgentNativeCapabilityHint';
import { LanguageProvider } from './LanguageContext';

vi.stubGlobal('localStorage', {
  getItem: () => 'en',
  setItem: () => undefined,
});

function renderWithLanguage(node: React.ReactNode): string {
  return renderToStaticMarkup(<LanguageProvider>{node}</LanguageProvider>);
}

describe('agent capability presentation', () => {
  it('presents additional routed CLIs as runner support, not a visible terminal mode', () => {
    const html = renderWithLanguage(<AdditionalCliAgents />);

    expect(html).toContain('Supported routed CLIs');
    expect(html).toContain('Routed command runtime');
    expect(html).not.toContain('Terminal mode');
    expect(html).toContain('Codex');
    expect(html).toContain('ZCode');
    expect(html).toContain('Qoder');
    expect(html).toContain('GitHub Copilot');
    expect(html).toContain('Trae');
    expect(html).not.toContain('Coming soon');
    expect(html).not.toContain('Under development');
  });

  it('does not claim native Skills discovery for a routed CLI agent', () => {
    const html = renderWithLanguage(
      <AgentNativeCapabilityHint agentType="codex-cli" kind="skills" />,
    );

    expect(html).toContain('routed command runtime');
    expect(html).toContain('Native Skills discovery is not available');
    expect(html).not.toContain('uses built-in CLI skills');
  });
});
