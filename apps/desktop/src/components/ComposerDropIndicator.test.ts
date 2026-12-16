import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ComposerDropIndicator } from './ComposerDropIndicator';

describe('ComposerDropIndicator', () => {
  it('renders one compact status instead of a full-width drop card', () => {
    const html = renderToStaticMarkup(createElement(ComposerDropIndicator, {
      label: '松开以添加附件',
    }));

    expect(html).toContain('role="status"');
    expect(html).toContain('composer-drop-indicator');
    expect(html).toContain('composer-drop-indicator__mark');
    expect(html).toContain('松开以添加附件');
    expect(html).not.toContain('w-full');
  });

  it('composes the fixed G2 status surface without the retired glass approximation', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const start = css.indexOf('.composer-surface--drop-active {');
    const end = css.indexOf('@keyframes composer-drop-indicator-in', start);
    const contract = css.slice(start, end);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(contract).toContain('border: 1px solid var(--yunbao-g2-line);');
    expect(contract).toContain('background: var(--yunbao-g2-surface-raised);');
    expect(contract).toContain('box-shadow: var(--yunbao-g2-shadow-sm);');
    expect(contract).toContain('font: var(--yunbao-g2-weight-regular) var(--yunbao-product-text-control)/1.45 var(--yunbao-font-ui);');
    expect(contract).not.toMatch(/rgba?\(|backdrop-filter|-webkit-backdrop-filter/u);
  });
});
