import { existsSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { describe, expect, it } from 'vitest';

import { Badge } from './Badge';
import { Banner } from './Banner';
import { Card } from './Card';
import { EmptyState } from './EmptyState';
import { Input } from './Input';

describe('fixed-G2 shared surface contract', () => {
  const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
  const chatTokens = readFileSync(new URL('../../styles/chatTokens.css', import.meta.url), 'utf8');

  it('removes the compatibility style bridge so components own the exact G2 anatomy', () => {
    expect(existsSync(new URL('./surfaceStyles.ts', import.meta.url))).toBe(false);
    const rightPanel = readFileSync(new URL('../RightPanel.tsx', import.meta.url), 'utf8');
    expect(rightPanel).not.toContain('surfaceStyles');
    expect(existsSync(new URL('./UnderDevelopmentNotice.tsx', import.meta.url))).toBe(false);
  });

  it('keeps Card flat on the exact G2 radius/line primitive instead of legacy utility aliases', () => {
    const html = renderToStaticMarkup(createElement(Card, null, 'Body'));
    expect(html).toContain('class="ui-card ui-card--md"');
    expect(html).toContain('data-surface-owner="ui-card"');
    expect(css).toMatch(/\.ui-card\s*\{[\s\S]*?background: var\(--color-surface\);[\s\S]*?border: var\(--p-hairline\) solid var\(--color-line\);[\s\S]*?border-radius: var\(--radius-md\);[\s\S]*?\}/u);
    expect(css).not.toMatch(/^\.g2-card\s*\{/mu);
  });

  it('uses G2 Banner geometry without a blurred elevated wash', () => {
    const html = renderToStaticMarkup(createElement(Banner, null, 'Notice'));
    expect(html).toContain('class="g2-banner g2-banner-info"');
    expect(css).toMatch(/\.g2-banner\s*\{[\s\S]*?gap: 10px;[\s\S]*?padding: 10px 14px;[\s\S]*?border-radius: var\(--yunbao-g2-radius-md\);[\s\S]*?font: var\(--yunbao-g2-weight-regular\) var\(--yunbao-chat-text-activity\)\/1\.5 var\(--yunbao-font-ui\);[\s\S]*?\}/u);
    expect(css).toMatch(/\.g2-banner__icon\s*\{[^}]*display:\s*inline-flex[^}]*flex:\s*none/s);
    expect(css).toMatch(/\.g2-banner__icon\s+\.yunbao-icon\s*\{[^}]*width:\s*18px[^}]*height:\s*18px/s);
  });

  it('uses G2 Badge type and geometry without uppercase or bold overrides', () => {
    const html = renderToStaticMarkup(createElement(Badge, null, 'Ready'));
    expect(html).toContain('class="ui-badge ui-badge--neutral ui-badge--md"');
    expect(css).toMatch(/\.ui-badge\s*\{[\s\S]*?border-radius: var\(--radius-full\);[\s\S]*?font-family: var\(--font-ui\);[\s\S]*?font-weight: var\(--weight-medium\);[\s\S]*?\}/u);
    expect(css).toMatch(/\.ui-badge--md\s*\{[\s\S]*?height: 22px;[\s\S]*?padding: 0 9px;[\s\S]*?\}/u);
  });

  it('uses the exact 38px G2 Input and a borderless 32x16 empty state', () => {
    expect(renderToStaticMarkup(createElement(Input, { readOnly: true }))).toContain('class="ui-input ui-input--md"');
    expect(renderToStaticMarkup(createElement(EmptyState, { title: 'Empty' }))).toContain('class="g2-empty-state"');
    expect(css).toMatch(/\.ui-input\s*\{[\s\S]*?padding: 0 var\(--space-3\);[\s\S]*?border-radius: var\(--radius-md\);[\s\S]*?box-shadow: var\(--shadow-xs\);[\s\S]*?\}/u);
    expect(css).toMatch(/\.ui-input--md\s*\{[\s\S]*?height: 38px;[\s\S]*?\}/u);
    expect(css).toMatch(/\.g2-empty-state\s*\{[\s\S]*?padding: 32px 16px;[\s\S]*?text-align: center;[\s\S]*?\}/u);
  });

  it('does not let consumers reintroduce the removed oversized/mono badge adapters', () => {
    const mcp = readFileSync(new URL('../McpServerHub.tsx', import.meta.url), 'utf8');
    const agents = readFileSync(new URL('../AgentManager.tsx', import.meta.url), 'utf8');

    expect(mcp).not.toContain('${CARD_SUBTLE} rounded-2xl');
    expect(agents).not.toContain('${BADGE_SUCCESS} [font-size:var(--yunbao-product-text-meta)] font-mono');
  });

  it('keeps the shared G2 popover opaque and free of legacy glass declarations', () => {
    const popoverRule = chatTokens.match(/\.yunbao-g2-popover\s*\{[^}]*\}/su)?.[0] ?? '';

    expect(popoverRule).toContain('background: var(--yunbao-g2-surface-raised);');
    expect(popoverRule).not.toMatch(/(?:-webkit-)?backdrop-filter/u);
  });
});
