import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { TopBar } from './TopBar';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('fixed G2 TopBar', () => {
  it('owns the exact title and actions slot anatomy', () => {
    const html = renderToStaticMarkup(
      <TopBar actions={<button type="button">操作</button>}>标题</TopBar>,
    );

    expect(html).toContain('<header');
    expect(html).toContain('data-surface-owner="g2-topbar"');
    expect(html).toContain('class="g2-topbar__title"');
    expect(html).toContain('class="g2-topbar__actions"');
  });

  it('locks the exact fixed G2 topbar geometry without a card-like second variant', () => {
    expect(css).toMatch(/\.g2-topbar\s*\{[^}]*height:\s*calc\(50px \+ var\(--safe-top\)\);[^}]*padding:\s*var\(--safe-top\) max\(12px, var\(--safe-right\)\) 0 max\(12px, var\(--safe-left\)\);[^}]*border-bottom:\s*\.5px solid var\(--yunbao-g2-line\);[^}]*background:\s*var\(--yunbao-g2-topbar-bg-frost\);[^}]*backdrop-filter:\s*var\(--yunbao-g2-topbar-backdrop\);/su);
    expect(css).not.toContain('.g2-topbar--frost');
    expect(css).toMatch(/\.g2-topbar__title\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-medium\) var\(--yunbao-product-text-code\)\/var\(--yunbao-g2-leading-normal\) var\(--yunbao-font-ui\)/su);
  });
});
