import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  BTN_BASE,
  BTN_DANGER_SM,
  BTN_GHOST,
  BTN_MD,
  BTN_PRIMARY,
  BTN_SECONDARY,
  BTN_SM,
} from './buttonStyles';

describe('current dist-web shared Button contract', () => {
  const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
  const buttonStylesSource = readFileSync(new URL('./buttonStyles.ts', import.meta.url), 'utf8');

  it('uses the exact direct Dist weight, motion and pressed state', () => {
    expect(BTN_BASE).toBe('ui-button');
    expect(css).toContain('font-weight: var(--weight-medium);');
    expect(css).toContain('background var(--duration-base) var(--ease-out)');
    expect(css).toContain('transform var(--duration-fast) var(--ease-out)');
    expect(css).toContain('.ui-button:not(:disabled):active');
    expect(css).toContain('transform: scale(0.98);');
    expect(css).toContain('.ui-button:disabled');
    expect(css).toContain('opacity: 0.5;');
    expect(BTN_BASE).not.toContain('font-semibold');
    expect(BTN_BASE).not.toContain('duration-[180ms]');
  });

  it('owns deterministic 30px and 36px geometry instead of content-driven padding', () => {
    expect(BTN_SM).toContain('ui-button--sm');
    expect(BTN_MD).toContain('ui-button--md');
    expect(css).toMatch(/\.ui-button--sm\s*\{[\s\S]*?height: 30px;[\s\S]*?padding: 0 var\(--space-3\);[\s\S]*?border-radius: var\(--radius-sm\);[\s\S]*?font-size: var\(--text-sm\);[\s\S]*?\}/u);
    expect(css).toMatch(/\.ui-button--md\s*\{[\s\S]*?height: 36px;[\s\S]*?padding: 0 var\(--space-4\);[\s\S]*?font-size: var\(--text-base\);[\s\S]*?\}/u);
  });

  it('maps primary, secondary and ghost directly to fixed G2 semantic tokens', () => {
    expect(BTN_PRIMARY).toContain('ui-button--primary');
    expect(BTN_SECONDARY).toContain('ui-button--secondary');
    expect(BTN_GHOST).toContain('ui-button--ghost');
    expect(css).toMatch(/\.ui-button--primary\s*\{[\s\S]*?border-color: var\(--color-accent\);[\s\S]*?background: var\(--color-accent\);[\s\S]*?box-shadow: var\(--shadow-xs\);[\s\S]*?\}/u);
    expect(css).toMatch(/\.ui-button--secondary\s*\{[\s\S]*?border-color: var\(--color-line-strong\);[\s\S]*?background: var\(--color-surface-raised\);[\s\S]*?color: var\(--color-text\);[\s\S]*?\}/u);
    expect(css).toContain('.ui-button--ghost {');
    expect(css).toContain('background: var(--color-surface-sunken);');
  });

  it('keeps danger on direct Dist geometry without adding an unsupported success variant', () => {
    expect(BTN_DANGER_SM).not.toContain('uppercase');
    expect(BTN_DANGER_SM).not.toContain('tracking-wide');
    expect(buttonStylesSource).not.toContain('BTN_SUCCESS');
  });

  it('leaves icon control ownership to IconButton without compatibility exports', () => {
    expect(buttonStylesSource).not.toContain('export const BTN_ICON');
    expect(buttonStylesSource).not.toContain('Compatibility constants');
    expect(css).not.toContain('.g2-button-icon-md');
    expect(css).not.toContain('.g2-button-icon-sm');
    expect(css).toContain('.ui-icon-button {');
    expect(css).toContain('.ui-icon-button--md {');
    expect(css).toContain('.ui-icon-button--sm {');
  });

  it('does not let product call sites override shared Button type or geometry', () => {
    const componentRoot = fileURLToPath(new URL('..', import.meta.url));
    const sources: Array<{ file: string; source: string }> = [];
    const visit = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = `${directory}/${entry.name}`;
        if (entry.isDirectory()) visit(path);
        else if (entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx')) {
          sources.push({
            file: path.slice(componentRoot.length + 1),
            source: readFileSync(path, 'utf8'),
          });
        }
      }
    };
    visit(componentRoot);
    const localOverride = /\$\{BTN_(?:PRIMARY|SECONDARY|GHOST|DANGER)(?:_SM)?\}[^`\n]*(?:\[font-size:|\byunbao-product-meta\b|\bfont-(?:bold|semibold)\b|(?:^|\s)!?(?:px|py)-\S+)/u;

    expect(sources
      .filter(({ source }) => localOverride.test(source))
      .map(({ file }) => file)).toEqual([]);
  });
});
