import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  filterG2ModelPickerOptions,
  formatG2ModelContext,
  G2ModelPicker,
  type G2ModelPickerOption,
} from './G2ModelPicker';

const models: G2ModelPickerOption[] = [
  {
    id: 'kimi-k3',
    label: 'kimi-k3',
    provider: 'Moonshot',
    contextWindow: 262_144,
    capabilities: ['thinking', 'tool_use'],
  },
  {
    id: 'glm-5.3',
    label: 'GLM 5.3',
    provider: '智谱',
    contextWindow: 1_024_000,
    capabilities: ['thinking'],
  },
];

describe('current dist-web ModelPicker', () => {
  it('filters Runtime-owned models by provider, label, and id without owning the catalog', () => {
    expect(filterG2ModelPickerOptions(models, 'glm', 'all').map((model) => model.id))
      .toEqual(['glm-5.3']);
    expect(filterG2ModelPickerOptions(models, '', 'Moonshot').map((model) => model.id))
      .toEqual(['kimi-k3']);
    expect(formatG2ModelContext(262_144)).toBe('256k');
    expect(formatG2ModelContext(1_048_576)).toBe('1M');
  });

  it('renders the direct Dist search, tabs, listbox, metadata, badges, star, and text hint anatomy', () => {
    const html = renderToStaticMarkup(
      <G2ModelPicker
        models={models}
        currentId="kimi-k3"
        starredIds={['glm-5.3']}
        onSelect={() => undefined}
        onToggleStar={() => undefined}
        onClose={() => undefined}
      />,
    );

    expect(html).toContain('data-dialog-purpose="model-picker"');
    expect(html).toContain('class="mp"');
    expect(html).toContain('class="search-wrap"');
    expect(html).toContain('class="tab-strip"');
    expect(html).toContain('role="listbox"');
    expect(html).toContain('class="model-name">kimi-k3');
    expect(html).toContain('class="model-id">kimi-k3');
    expect(html).toContain('class="model-provider">Moonshot');
    expect(html).toContain('class="model-ctx">256k ctx');
    expect(html).toContain('>thinking</span>');
    expect(html).toContain('>tool_use</span>');
    expect(html).toContain('data-starred="true"');
    expect(html).toContain('class="footer-hint"');
    expect(html).toContain('↑↓ 导航 · Enter 选择 · Esc 关闭');
    expect(html).not.toContain('g2-model-picker');
    expect(html).not.toContain('search-clear');
  });

  it('ports the exact current loaded Dist geometry through direct selectors', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\.mp\s*\{[^}]*gap:\s*var\(--space-2\)/s);
    expect(css).toMatch(/\.search-wrap\s*\{[^}]*padding-bottom:\s*var\(--space-1\)/s);
    expect(css).toMatch(/\.tab-strip\s*\{[^}]*gap:\s*var\(--space-1\)[^}]*overflow-x:\s*auto/s);
    const row = css.match(/\.model-row\s*\{[^}]*\}/s)?.[0] ?? '';
    expect(row).toMatch(/align-items:\s*center/u);
    expect(row).toMatch(/gap:\s*var\(--space-3\)/u);
    expect(row).toMatch(/padding:\s*var\(--space-2\) var\(--space-3\)/u);
    expect(row).toMatch(/border-radius:\s*var\(--radius-md\)/u);
    expect(css).toMatch(/\.model-row\.is-current\s*\{[^}]*background:\s*var\(--color-selected\)/s);
    expect(css).toMatch(/\.footer-hint\s*\{[^}]*padding-top:\s*var\(--space-2\)[^}]*border-top:\s*1px solid var\(--color-line\)/s);
    expect(css).not.toContain('.g2-model-picker');
  });
});
