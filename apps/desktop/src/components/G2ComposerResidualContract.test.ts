import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

describe('composer extension surfaces use fixed-G2 owners', () => {
  const source = readFileSync(new URL('./ChatInputBar.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

  it('routes knowledge search and inline shell state through shared primitives', () => {
    expect(source).toContain('<ComposerPickerMenu');
    expect(source).toContain('<Banner variant="warning"');
    expect(source).toContain('className="g2-composer-pool-notice"');
    expect(source).toContain('variant="info"');
    expect(source).toContain('<IconButton');
    expect(source).toContain('<Button');
    expect(source).not.toContain('BTN_ICON_SM');
    expect(source).not.toContain('uppercase tracking-wide');
  });

  it('uses compact semantic context chips instead of local bold long bars', () => {
    expect(source).toContain('g2-composer-context-chip');
    expect(source).toContain('g2-composer-workflow-chip');
    expect(source).not.toContain('yunbao-product-meta font-bold');
    expect(css).toMatch(/\.g2-composer-context-chip\s*\{[^}]*max-width:\s*220px[^}]*border-radius:\s*var\(--yunbao-g2-radius-full\)/s);
    expect(css).toMatch(/\.g2-composer-workflow-chip\s*\{[^}]*border-color:\s*var\(--yunbao-g2-accent-border\)[^}]*background:\s*var\(--yunbao-g2-accent-soft\)/s);
  });
});
