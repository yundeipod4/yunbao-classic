import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Badge } from './Badge';

describe('current dist-web Badge', () => {
  it('owns the variant, size and optional status dot', () => {
    const html = renderToStaticMarkup(
      <Badge variant="warning" size="sm" dot>必须确认</Badge>,
    );

    expect(html).toContain('ui-badge--warning');
    expect(html).toContain('ui-badge--sm');
    expect(html).toContain('class="ui-badge__dot"');
    expect(html).toContain('data-badge-variant="warning"');
    expect(html).toContain('data-badge-size="sm"');
  });

  it('keeps the original 22px and 18px minima and scales text with user preferences', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\.ui-badge\s*\{[^}]*border:\s*1px solid transparent;/su);
    expect(css).toMatch(/\.ui-badge--md\s*\{[^}]*min-height:\s*22px[^}]*padding:\s*0 9px[^}]*font-size:\s*var\(--text-xs\)/su);
    expect(css).toMatch(/\.ui-badge--sm\s*\{[^}]*min-height:\s*18px[^}]*padding:\s*0 7px[^}]*font-size:\s*var\(--yunbao-product-text-micro\)/su);
    expect(css).toMatch(/\.ui-badge__dot\s*\{[^}]*width:\s*6px[^}]*height:\s*6px/su);
    expect(css).toMatch(/\.ui-badge--solid\s*\{[^}]*background:\s*var\(--color-text\);[^}]*color:\s*var\(--color-bg\);/su);
  });
});
