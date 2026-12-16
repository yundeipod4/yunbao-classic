import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { G2Spinner } from './G2Spinner';

const source = readFileSync(new URL('./G2Spinner.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
describe('current dist-web Spinner', () => {
  it('supports the official Todo xs ring without changing the existing sm size', () => {
    const html = renderToStaticMarkup(<G2Spinner size="sm" label="载入中" />);

    expect(source).toContain("'xs' | 'sm' | 'md' | 'lg'");
    expect(renderToStaticMarkup(<G2Spinner size="xs" />)).toContain('ui-spinner--xs');
    expect(html).toContain('class="ui-spinner ui-spinner--sm"');
    expect(html).toContain('aria-label="载入中"');
  });

  it('pins the exact current ring geometry', () => {
    expect(css).toMatch(/\.ui-spinner--sm\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;/su);
    expect(css).toMatch(/\.ui-spinner--md\s*\{[^}]*width:\s*18px;[^}]*height:\s*18px;/su);
    expect(css).toMatch(/\.ui-spinner--lg\s*\{[^}]*width:\s*28px;[^}]*height:\s*28px;/su);
    expect(css).toMatch(/\.ui-spinner__track\s*\{[^}]*stroke:\s*var\(--color-line\);[^}]*stroke-width:\s*2\.2;/su);
    expect(css).toMatch(/\.ui-spinner__arc\s*\{[^}]*stroke-dasharray:\s*56 56;[^}]*stroke-dashoffset:\s*38;/su);
  });
});
