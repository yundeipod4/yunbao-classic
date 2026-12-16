import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Tabs } from './Tabs';

describe('fixed-G2 Tabs', () => {
  it('ports the fixed G2 underlined tab geometry and type', () => {
    const html = renderToStaticMarkup(
      <Tabs
        value="overview"
        ariaLabel="Workspace panel"
        options={[
          { id: 'overview', label: 'Overview' },
          { id: 'files', label: 'Files' },
        ]}
        onChange={() => undefined}
      />,
    );

    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(html).toContain('role="tablist"');
    expect(html).toContain('class="g2-tabs"');
    expect(html).toContain('class="g2-tabs-item is-on"');
    expect(css).toMatch(/\.g2-tabs\s*\{[\s\S]*?border-bottom: 1px solid var\(--yunbao-g2-line\);[\s\S]*?\}/u);
    expect(css).toMatch(/\.g2-tabs-item\s*\{[\s\S]*?padding: 8px 14px;[\s\S]*?border-bottom: 2px solid transparent;[\s\S]*?font: var\(--yunbao-g2-weight-medium\) var\(--yunbao-chat-text-activity\)\/1\.5 var\(--yunbao-font-ui\);[\s\S]*?\}/u);
    expect(css).toMatch(/\.g2-tabs-item\.is-on\s*\{[\s\S]*?border-bottom-color: var\(--yunbao-g2-accent\);[\s\S]*?color: var\(--yunbao-g2-accent\);[\s\S]*?\}/u);
    expect(html).not.toContain('h-11');
    expect(html).not.toContain('font-bold');
  });
});
