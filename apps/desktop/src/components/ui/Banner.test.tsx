import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Banner } from './Banner';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('fixed G2 Banner', () => {
  it('owns the exact inline notice anatomy and semantic icon', () => {
    const html = renderToStaticMarkup(
      <Banner variant="warning">Binary output is hidden</Banner>,
    );

    expect(html).toContain('class="g2-banner g2-banner-warning"');
    expect(html).toContain('data-surface-owner="g2-banner"');
    expect(html).toContain('class="g2-banner__icon"');
    expect(html).toContain('data-icon-source="lucide"');
    expect(html).toContain('class="g2-banner__text">Binary output is hidden</span>');
    expect(css).toMatch(/\.g2-banner\s*\{[^}]*border:\s*1px solid var\(--yunbao-g2-line\);/su);
  });
});
