import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const componentPath = path.resolve(__dirname, 'WorkflowOrchestration.tsx');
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

describe('Workflow Orchestration fixed G2 presentation owner', () => {
  it('preserves Yunbao workflow semantics through shared G2 primitives and one semantic anatomy', () => {
    const source = fs.readFileSync(componentPath, 'utf8');

    expect(source).toContain('className="g2-workflow-orchestration"');
    expect(source).toContain('className="g2-workflow-node__header"');
    expect(source).toContain('className="g2-workflow-inspector__body"');
    expect(source).toContain('className="g2-workflow-inspector__field"');
    expect(source).toContain('className="g2-workflow-list__header"');
    expect(source).toContain('className="g2-workflow-list__body"');
    expect(source).toContain('className={`g2-workflow-list__row');
    expect(source).toContain('className="g2-workflow-editor"');
    expect(source).toContain('className="g2-workflow-editor__toolbar"');
    expect(source).toContain('className="g2-workflow-canvas"');
    expect(source).toContain('<PanelHeader');
    expect(source).toContain('<G2Select');
    expect(source).toContain('<Dialog');
  });

  it('does not leave utility layout, legacy palette, or local typography owners in reachable JSX', () => {
    const source = fs.readFileSync(componentPath, 'utf8');
    const classes = classNamePayloads(source);

    expect(classes).not.toMatch(
      /(?:^|\s)(?:group|hidden|absolute|relative|fixed|flex|grid|block|inline-flex|truncate|italic|tabular-nums|pointer-events-(?:none|auto)|cursor-[\w-]+|object-[\w-]+|overflow-[\w-]+|line-clamp-\d+|opacity-\d+|z-\d+|items-[\w-]+|justify-[\w-]+|flex-[\w-]+|shrink-\d+|grow|gap-[\d.]+|space-[xy]-[\d.]+|[mp][trblxy]?-[\d.]+|[wh]-(?:full|screen|\d+(?:\.\d+)?)|min-[wh]-[\w.]+|max-[wh]-[\w.]+|col-span-[\w-]+|grid-cols-[\w-]+|md:[\w:-]+|rounded(?:-[\w.]+)?|border(?:-[\w/.-]+)?|bg-[\w/.-]+|text-(?:left|center|right|on-[\w-]+)|transition-[\w-]+|group-hover:[\w:-]+|hover:[\w:-]+)(?=\s|$)/u,
    );
    expect(classes).not.toMatch(
      /(?:^|\s)(?:yunbao-product-[\w-]+|g2-product-[\w-]+|g2-type-[\w-]+|g2-weight-[\w-]+|text-on-[\w/-]+)(?=\s|$)/u,
    );
    expect(source).not.toContain('var(--color-status-');
  });

  it('owns G2 list, editor, inspector, state and four-width behavior in semantic CSS', () => {
    const css = fs.readFileSync(cssPath, 'utf8');

    expect(css).toMatch(/\.g2-workflow-orchestration\s*\{[^}]*display:\s*flex;[^}]*height:\s*100%;[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden;/su);
    expect(css).toMatch(/\.g2-workflow-list__row\s*\{[^}]*min-height:\s*48px;[^}]*padding:\s*8px;[^}]*border:\s*1px solid var\(--yunbao-g2-line\);[^}]*border-radius:\s*var\(--yunbao-g2-radius-md\);/su);
    expect(css).toMatch(/\.g2-workflow-list__row\.is-active\s*\{[^}]*border-color:\s*var\(--yunbao-g2-accent-border\);[^}]*background:\s*var\(--yunbao-g2-accent-soft\);/su);
    expect(css).toMatch(/\.g2-workflow-editor__toolbar\s*\{[^}]*min-height:\s*48px;[^}]*padding:\s*8px 16px;[^}]*border-bottom:\s*1px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.g2-workflow-empty\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/su);
    expect(css).toMatch(/@media \(max-width:\s*980px\)[\s\S]*?\.g2-workflow-list\s*\{[^}]*width:\s*180px;/su);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.g2-workflow-list\s*\{[^}]*width:\s*48px;/su);
    expect(css).toMatch(/@media \(max-width:\s*480px\)[\s\S]*?\.g2-workflow-editor__toolbar\s*\{[^}]*padding:\s*8px 10px;/su);
  });
});
