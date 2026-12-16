import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const componentPath = path.resolve(__dirname, 'AgentManager.tsx');
const cssPath = path.resolve(__dirname, '../index.css');

function classNamePayloads(source: string): string {
  const payloads: string[] = [];
  const patterns = [
    /className\s*=\s*"([^"]*)"/gsu,
    /className\s*=\s*\{`([^`]*)`\}/gsu,
    /className\s*=\s*\{[^}]*?'([^']*)'[^}]*\}/gsu,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) payloads.push(match[1] ?? '');
  }
  return payloads.join(' ');
}

describe('Agent Manager fixed G2 presentation owner', () => {
  it('uses the shared G2 settings shell, fields and semantic Agent anatomy', () => {
    const source = fs.readFileSync(componentPath, 'utf8');

    expect(source).toContain('<SettingsPageShell>');
    expect(source).toContain('className="g2-agent-manager');
    expect(source).toContain('className={`g2-agent-detail-header');
    expect(source).toContain('className="g2-agent-list"');
    expect(source).toContain('className={`g2-agent-row');
    expect(source).toContain('className="g2-agent-editor-section"');
    expect(source).toContain("<Field label={expertMode ? '专家名称' : t('Agent Name')}>");
    expect(source).not.toContain('<Card className="g2-agent-editor-module');
    expect(source).not.toContain('Module 1');
  });

  it('keeps backend capability ids out of user-visible product language', () => {
    const source = fs.readFileSync(componentPath, 'utf8');

    expect(source).toContain("const BUILTIN_TOOLS_LABEL = '云宝内置工具';");
    expect(source).toContain('data-runtime-capability-id="clutch-tools"');
    expect(source).not.toContain('>clutch-tools<');
    expect(source).not.toContain('aria-label="clutch-tools"');
  });

  it('does not leave utility layout, legacy palette, or local type owners in reachable JSX', () => {
    const source = fs.readFileSync(componentPath, 'utf8');
    const classes = classNamePayloads(source);

    expect(classes).not.toMatch(
      /(?:^|\s)(?:group|hidden|absolute|relative|fixed|flex|grid|block|inline-flex|select-none|select-text|truncate|italic|tabular-nums|pointer-events-(?:none|auto)|cursor-[\w-]+|object-[\w-]+|overflow-[\w-]+|line-clamp-\d+|opacity-\d+|z-\d+|items-[\w-]+|justify-[\w-]+|flex-[\w-]+|shrink-\d+|grow|gap-[\d.]+|space-[xy]-[\d.]+|[mp][trblxy]?-[\d.]+|[wh]-(?:full|screen|\d+(?:\.\d+)?)|min-[wh]-[\w.]+|max-[wh]-[\w.]+|col-span-[\w-]+|grid-cols-[\w-]+|md:[\w:-]+|rounded(?:-[\w.]+)?|border(?:-[\w/.-]+)?|bg-[\w/.-]+|text-(?:left|center|right|on-[\w-]+)|transition-[\w-]+|group-hover:[\w:-]+)(?=\s|$)/u,
    );
    expect(classes).not.toMatch(
      /(?:^|\s)(?:yunbao-product-[\w-]+|g2-product-[\w-]+|g2-type-[\w-]+|g2-weight-[\w-]+|text-on-[\w-]+)(?=\s|$)/u,
    );
  });

  it('owns exact G2 row, chrome and responsive geometry in CSS', () => {
    const css = fs.readFileSync(cssPath, 'utf8');

    expect(css).toMatch(/\.g2-agent-detail-header\s*\{[^}]*height:\s*48px;[^}]*padding:\s*0 16px;[^}]*border-bottom:\s*1px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.g2-agent-list\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*2px;/su);
    expect(css).toMatch(/\.g2-agent-row\s*\{[^}]*padding:\s*10px 8px;[^}]*border-radius:\s*var\(--yunbao-g2-radius-md\);/su);
    expect(css).toMatch(/\.g2-agent-row\.is-active\s*\{[^}]*background:\s*var\(--yunbao-g2-accent-soft\);[^}]*inset 0 0 0 1px var\(--yunbao-g2-accent-border\)/su);
    expect(css).toMatch(/@media \(max-width:\s*980px\)[\s\S]*?\.g2-agent-detail-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(240px, 36vw\);/su);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.g2-agent-detail-layout\s*\{[^}]*display:\s*block;/su);
    expect(css).toMatch(/@media \(max-width:\s*480px\)[\s\S]*?\.g2-agent-detail-header\s*\{[^}]*padding:\s*0 12px;/su);
  });
});
