import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';

import { describe, expect, it } from 'vitest';

import { Kbd } from './Kbd';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('current dist-web Kbd', () => {
  it('ports the exact transparent hairline 18px keycap owner', () => {
    const html = renderToStaticMarkup(<Kbd keys={['1']} />);

    expect(html).toContain('class="ui-kbd"');
    expect(html).toContain('class="ui-kbd__key"');
    expect(html).toContain('<kbd');
    expect(html).toContain('>1</kbd>');
    expect(css).toMatch(/\.ui-kbd__key\s*\{[^}]*min-width:\s*var\(--kbd-min-width\);[^}]*height:\s*var\(--kbd-height\);[^}]*padding:\s*0 var\(--kbd-padding-x\);[^}]*border:\s*var\(--p-hairline\) solid var\(--color-line\);[^}]*background:\s*transparent;/su);
    expect(css).not.toContain('border-bottom-width: 2px');
  });
});
