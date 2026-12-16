import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { SegmentedControl } from './SegmentedControl';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('2.1.1 dist-web SegmentedControl', () => {
  it('renders selection on the button without a separately measured indicator', () => {
    const html = renderToStaticMarkup(
      <SegmentedControl
        value="chat"
        size="xs"
        ariaLabel="Mode"
        options={[
          { id: 'chat', label: 'Chat' },
          { id: 'terminal', label: 'Terminal' },
        ]}
        onChange={vi.fn()}
      />,
    );

    expect(html).toContain('class="ui-seg ui-seg--xs"');
    expect(html).toContain('role="tablist"');
    expect(html).not.toContain('ui-seg__indicator');
    expect(html).toContain('role="tab" aria-selected="true"');
    expect(css).toMatch(/\.ui-seg\s*\{[^}]*position:\s*relative[^}]*border:\s*var\(--p-hairline\) solid var\(--color-line\)/su);
    expect(css).toMatch(/\.ui-seg--sm \.ui-seg__item\s*\{[^}]*height:\s*24px;[^}]*padding:\s*0 var\(--space-2\)/su);
    expect(css).toMatch(/\.ui-seg--xs \.ui-seg__item\s*\{[^}]*height:\s*20px;[^}]*padding:\s*0 var\(--space-2\)[^}]*font-size:\s*var\(--text-xs\)/su);
    const selectedRule = css.match(/\.ui-seg__item\.is-on\s*\{[^}]*\}/su)?.[0] ?? '';
    expect(selectedRule).toContain('background: var(--color-surface-raised)');
    expect(selectedRule).toContain('box-shadow: var(--shadow-sm)');
  });
  it('dims the whole disabled group while preserving the selected option', () => {
    const html = renderToStaticMarkup(<SegmentedControl value="overview" ariaLabel="阅读方式" disabled
      options={[{ id: 'overview', label: '总览' }, { id: 'direction', label: '走向' }]} onChange={vi.fn()} />);
    expect(html).toContain('ui-seg--disabled');
    expect(html.match(/disabled=""/gu)).toHaveLength(2);
    expect(html.match(/aria-selected="true"/gu)).toHaveLength(1);
    expect(css).toMatch(/\.ui-seg--disabled\s*\{[^}]*opacity:\s*0?\.5/su);
  });
});
