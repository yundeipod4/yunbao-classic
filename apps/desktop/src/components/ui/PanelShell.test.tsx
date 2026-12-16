import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PanelShell } from './PanelShell';

describe('fixed G2 panel shell', () => {
  it('owns the exact shared pt-shell anatomy and left hairline', () => {
    const html = renderToStaticMarkup(
      <PanelShell edge="left" className="feature-panel">内容</PanelShell>,
    );
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(html).toContain('data-surface-owner="g2-panel-shell"');
    expect(html).toContain('class="g2-panel-shell g2-panel-shell--edge-left feature-panel"');
    expect(css).toMatch(/\.g2-panel-shell\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*height:\s*100%;[^}]*box-sizing:\s*border-box;[^}]*position:\s*relative;/su);
    expect(css).toMatch(/\.g2-panel-shell--edge-left\s*\{[^}]*border-left:\s*\.5px solid var\(--yunbao-g2-line\);/su);
    expect(css).not.toContain('.yunbao-side-sheet-surface');
  });
});
