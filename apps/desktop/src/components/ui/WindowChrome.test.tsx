import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { WindowChrome } from './WindowChrome';

describe('fixed G2 window chrome', () => {
  it('owns the shared G2 ChatHeader geometry for every full-width window row', () => {
    const html = renderToStaticMarkup(
      <WindowChrome className="feature-chrome"><span>标题</span></WindowChrome>,
    );
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(html).toContain('data-surface-owner="g2-window-chrome"');
    expect(html).toContain('class="yunbao-window-chrome feature-chrome"');
    expect(css).toMatch(/\.yunbao-window-chrome\s*\{[^}]*display:\s*flex;[^}]*min-width:\s*0;[^}]*flex:\s*none;[^}]*align-items:\s*center;[^}]*gap:\s*14px;[^}]*height:\s*var\(--yunbao-window-chrome-height\);[^}]*padding:\s*0 16px;[^}]*border-bottom:\s*\.5px solid var\(--yunbao-g2-line\);[^}]*background:\s*var\(--yunbao-g2-bg\);/su);
  });
});
