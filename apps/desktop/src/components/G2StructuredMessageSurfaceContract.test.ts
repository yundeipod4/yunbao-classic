import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./ChatMessageStructuredContent.tsx', import.meta.url), 'utf8');
const diffSummarySource = readFileSync(new URL('./DiffSummaryCardView.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

describe('fixed G2 sealed structured-message surface', () => {
  it('uses one semantic owner for ordered blocks, notices and direct G2 tools', () => {
    expect(source).toContain('g2-structured-content');
    expect(source).toContain('g2-structured-unit');
    expect(source).toContain('<NotificationCard');
    expect(source).not.toContain('g2-structured-tool-list');
    expect(diffSummarySource).not.toContain('g2-structured-tool-list');
    expect(source).toContain('g2-structured-text');
    expect(source).toContain('g2-structured-unknown');
    expect(source).not.toContain('g2-structured-notice');
    expect(source).not.toMatch(/className="(?:contents|space-y-|\[margin-bottom:|\[font-size:|text-on-surface|border-l|pl-)/u);
  });

  it('does not give standalone G2 media a second disclosure owner', () => {
    expect(source).not.toContain('openMediaToolId');
    expect(source).not.toContain('setOpenMediaToolId');
    expect(source).not.toContain('useState');
  });

  it('keeps block rhythm at the G2 owner without a legacy list shell', () => {
    expect(css).toMatch(/\.g2-structured-content\s*\{[^}]*display:\s*contents/su);
    expect(css).toMatch(/\.g2-structured-unit\s*\{\s*display:\s*contents;\s*\}/su);
    expect(css).not.toContain('.g2-structured-tool-list');
    expect(css).not.toContain('.g2-structured-notice');
    expect(css).toMatch(/\.g2-notification-card\s*,\s*\.g2-notification-group\s*\{[^}]*border:\s*0\.5px solid var\(--yunbao-g2-line\)[^}]*border-radius:\s*var\(--yunbao-g2-radius-lg\)[^}]*box-shadow:\s*var\(--yunbao-g2-shadow-xs\)/su);
  });
});
