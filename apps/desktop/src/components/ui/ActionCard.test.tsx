import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ActionCard } from './ActionCard';

describe('fixed G2 ActionCard', () => {
  it('owns the shared leading, title, hint and chevron anatomy', () => {
    const html = renderToStaticMarkup(
      <ActionCard leading={<span>图标</span>} hint="说明" selected>
        主题
      </ActionCard>,
    );

    expect(html).toContain('data-surface-owner="g2-action-card"');
    expect(html).toContain('class="g2-action-card is-selected"');
    expect(html).toContain('class="g2-action-card__leading"');
    expect(html).toContain('class="g2-action-card__title"');
    expect(html).toContain('class="g2-action-card__hint"');
    expect(html).toContain('g2-action-card__chevron');
  });

  it('ports the exact G2 surface and content-driven geometry', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const rule = css.match(/\.g2-action-card\s*\{[^}]*\}/su)?.[0] ?? '';

    expect(rule).toContain('padding: 16px;');
    expect(rule).toContain('border: 1px solid var(--yunbao-g2-line);');
    expect(rule).toContain('border-radius: var(--yunbao-g2-radius-lg);');
    expect(rule).not.toMatch(/height:\s*152px|box-shadow/u);
    expect(css).toMatch(/\.g2-action-card__title\s*\{[^}]*display:\s*block;[^}]*font:\s*var\(--yunbao-g2-weight-medium\) var\(--yunbao-product-text-heading\)\/1\.6 var\(--yunbao-font-ui\)/su);
    expect(css).toMatch(/\.g2-action-card__title \.ui-badge\s*\{[^}]*margin-left:\s*8px;[^}]*vertical-align:\s*middle;/su);
    expect(css).toMatch(/\.g2-action-card__hint\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-product-text-code\)\/var\(--yunbao-g2-leading-normal\) var\(--yunbao-font-ui\)/su);
  });

  it('does not let ThemeManager restore the retired palette-card owner', () => {
    const theme = readFileSync(new URL('../ThemeManager.tsx', import.meta.url), 'utf8');

    expect(theme).toContain('<Field');
    expect(theme).toContain('<SegmentedControl');
    expect(theme).not.toContain('<ActionCard');
    expect(theme).not.toContain('<Banner');
    expect(theme).not.toContain('h-[152px]');
    expect(theme).not.toContain('rounded-2xl');
  });
});
