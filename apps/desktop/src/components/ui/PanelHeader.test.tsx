import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PanelHeader } from './PanelHeader';

describe('fixed G2 PanelHeader contract', () => {
  it('owns the 48px G2 UI header, title tooltip, subtitle and 26px close action', () => {
    const html = renderToStaticMarkup(
      <PanelHeader
        title="侧聊"
        titleTooltip="侧聊完整标题"
        subtitle="临时讨论"
        wrap
        closeLabel="关闭"
        onClose={() => undefined}
      />,
    );

    expect(html).toContain('data-surface-owner="g2-panel-header"');
    expect(html).toContain('class="g2-panel-header');
    expect(html).toContain('g2-panel-header is-wrap');
    expect(html).toContain('class="g2-panel-header__title"');
    expect(html).toContain('class="g2-tooltip-trigger"');
    expect(html).toContain('class="g2-panel-header__subtitle"');
    expect(html).toContain('data-icon-button-size="sm"');
    expect(html).toContain('aria-label="关闭"');

    const source = readFileSync(new URL('./PanelHeader.tsx', import.meta.url), 'utf8');
    expect(source).toContain('<G2Tooltip content={titleTooltip}>');
  });

  it('keeps the exact active direct-dist geometry and UI type metrics', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\.g2-panel-header\s*\{[^}]*height:\s*var\(--panel-head-h, 48px\);/su);
    expect(css).toMatch(/\.g2-panel-header\s*\{[^}]*padding:\s*0 11px 0 12px;[^}]*border-bottom:\s*\.5px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.g2-panel-header__title\s*\{[^}]*flex:\s*0 1 auto;[^}]*font:\s*var\(--yunbao-g2-weight-semibold\) var\(--yunbao-product-text-control\) var\(--yunbao-font-ui\);/su);
    expect(css).toMatch(/\.g2-panel-header__subtitle\s*\{[^}]*flex:\s*1 1 0%;[^}]*font:\s*var\(--yunbao-product-text-meta\) var\(--yunbao-font-ui\);/su);
  });
});
