import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const panelPaths = [
  path.resolve(__dirname, 'OpenCodeModelsPanel.tsx'),
  path.resolve(__dirname, 'ClaudeCodeModelsPanel.tsx'),
  path.resolve(__dirname, 'AgentCliCapabilityPreview.tsx'),
] as const;
const manifestPath = path.resolve(__dirname, '../uiContract/productSurfaceManifest.ts');
const cssPath = path.resolve(__dirname, '../index.css');

function classes(source: string): string {
  return [...source.matchAll(/className\s*=\s*(?:"([^"]*)"|\{`([^`]*)`\})/gsu)]
    .map((match) => match[1] ?? match[2] ?? '')
    .join(' ');
}

describe('CLI settings panels fixed G2 list owner', () => {
  it('registers every reachable CLI settings surface in the executable manifest', () => {
    const manifest = fs.readFileSync(manifestPath, 'utf8');

    for (const owner of [
      'apps/desktop/src/components/OpenCodeModelsPanel.tsx',
      'apps/desktop/src/components/ClaudeCodeModelsPanel.tsx',
      'apps/desktop/src/components/AgentCliCapabilityPreview.tsx',
    ]) expect(manifest).toContain(owner);
  });

  it('uses one semantic flat settings-list anatomy and no Card wall', () => {
    const sources = panelPaths.map((file) => fs.readFileSync(file, 'utf8'));
    const combined = sources.join('\n');

    expect(combined).toContain('className="g2-cli-settings-panel"');
    expect(combined).toContain('className="g2-cli-settings-intro"');
    expect(combined).toContain('className="g2-cli-settings-actions"');
    expect(combined).toContain('className="g2-cli-settings-section"');
    expect(combined).toContain('className="g2-cli-settings-section__title"');
    expect(combined).toContain('className="g2-cli-settings-list"');
    expect(combined).toContain('g2-cli-settings-row');
    expect(combined).toContain('className="g2-cli-settings-row__main"');
    expect(combined).toContain('className="g2-cli-settings-row__title"');
    expect(combined).toContain('className="g2-cli-settings-row__code"');
    for (const source of sources) {
      expect(source).not.toContain("import { Card } from './ui/Card'");
      expect(source).not.toContain('<Card');
    }
  });

  it('removes utility and local type/palette owners from the three live panels', () => {
    const payload = panelPaths
      .map((file) => classes(fs.readFileSync(file, 'utf8')))
      .join(' ');

    expect(payload).not.toMatch(
      /(?:^|\s)(?:space-[xy]-[\d.]+|flex|grid|items-[\w-]+|justify-[\w-]+|gap-[\d.]+|min-w-0|max-w-[\w.]+|w-[\w.]+|h-[\w.]+|object-[\w-]+|break-all|truncate|line-clamp-\d+|italic|text-left|text-on-[\w/-]+|bg-[\w/.-]+|border(?:-[\w/.-]+)?|rounded(?:-[\w.]+)?|p[trblxy]?-[\d.]+|m[trblxy]?-[\d.]+|last:[\w:-]+)(?=\s|$)/u,
    );
    expect(payload).not.toMatch(
      /(?:^|\s)(?:yunbao-product-[\w-]+|g2-product-[\w-]+|g2-type-[\w-]+|g2-weight-[\w-]+)(?=\s|$)/u,
    );
  });

  it('owns the fixed G2 ProviderManager and ModelPicker row metrics in CSS', () => {
    const css = fs.readFileSync(cssPath, 'utf8');

    expect(css).toMatch(/\.g2-cli-settings-panel\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*16px;/su);
    expect(css).toMatch(/\.g2-cli-settings-section\s*\{[^}]*padding-top:\s*16px;[^}]*border-top:\s*1px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.g2-cli-settings-list\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*padding:\s*4px 0;/su);
    expect(css).toMatch(/\.g2-cli-settings-row\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto;[^}]*gap:\s*12px;[^}]*padding:\s*10px 8px;[^}]*border-bottom:\s*1px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.g2-cli-settings-row\.is-active\s*\{[^}]*background:\s*var\(--yunbao-g2-accent-soft\);[^}]*box-shadow:\s*inset 0 0 0 1px var\(--yunbao-g2-accent-border\);/su);
    expect(css).toMatch(/\.g2-cli-settings-row__title\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-medium\) var\(--yunbao-product-text-code\)\/1\.5 var\(--yunbao-font-ui\);/su);
    expect(css).toMatch(/\.g2-cli-settings-row__code\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-product-text-meta\)\/1\.5 var\(--yunbao-font-mono\);/su);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.g2-cli-settings-row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);/su);
    expect(css).toMatch(/@media \(max-width:\s*480px\)[\s\S]*?\.g2-cli-settings-panel\s*\{[^}]*gap:\s*12px;/su);
  });
});
