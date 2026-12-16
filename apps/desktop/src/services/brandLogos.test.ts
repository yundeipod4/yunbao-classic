import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { resolveBrandLogoSrc, resolveToolBrandLogo, yunbaoMarkUrl } from './brandLogos';

describe('brandLogos', () => {
  it('resolves only tools with explicit brand assets', () => {
    expect(resolveToolBrandLogo('claude-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('codex-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('opencode-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('mimo-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('codebuddy-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('cursor-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('rivet-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('zcode-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('qoder-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('comate-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('copilot-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('trae-cli')).toBeTruthy();
    expect(resolveToolBrandLogo('gemini-cli')).toBeUndefined();
  });

  it('maps the legacy clutch runtime id to the Yunbao product mark', () => {
    expect(resolveBrandLogoSrc({ agentType: 'clutch' })).toBe(yunbaoMarkUrl);
    expect(resolveBrandLogoSrc({ agent: { agentType: 'clutch' } })).toBe(yunbaoMarkUrl);
  });

  it('distinguishes separate tools while keeping aliases for the same tool identical', () => {
    expect(resolveToolBrandLogo('devin-cli')).not.toBe(resolveToolBrandLogo('rivet-cli'));
    expect(resolveToolBrandLogo('rivet-cli')).toBe(resolveToolBrandLogo('t9-cli'));
    expect(resolveToolBrandLogo('constructor')).toBeUndefined();
    expect(resolveToolBrandLogo('__proto__')).toBeUndefined();
  });

  it('does not retain Clutch presentation assets behind the Yunbao resolver', () => {
    const brandDirectory = new URL('../assets/brand/', import.meta.url);
    const brandIndex = readFileSync(new URL('../assets/brand/index.ts', import.meta.url), 'utf8');

    expect(readdirSync(brandDirectory).filter((name) => name.startsWith('clutch-'))).toEqual([]);
    expect(brandIndex).not.toContain('clutchMarkUrl');
    expect(brandIndex).not.toContain('clutch-wordmark.svg');
    expect(brandIndex).not.toContain('export const BRAND');
  });

  it('resolves cli agent types with assets', () => {
    expect(resolveBrandLogoSrc({ agentType: 'claude-cli' })).toBeTruthy();
    expect(resolveBrandLogoSrc({ agentType: 'ollama-cli' })).toBeTruthy();
    expect(resolveBrandLogoSrc({ agentType: 'rivet-cli' })).toBeTruthy();
    expect(resolveBrandLogoSrc({ runtimeEngine: 'Baidu Comate' })).toBeTruthy();
    expect(resolveBrandLogoSrc({ runtimeEngine: 'GitHub Copilot CLI' })).toBeTruthy();
    expect(resolveBrandLogoSrc({ runtimeEngine: 'trae-agent' })).toBeTruthy();
  });

  it('does not treat a generic agent label as Cursor', () => {
    expect(resolveBrandLogoSrc({ runtimeEngine: 'Agent' })).toBeUndefined();
  });
});
