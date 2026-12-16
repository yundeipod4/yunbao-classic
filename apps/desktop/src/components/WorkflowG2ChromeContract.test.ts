import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

describe('workflow chrome consumes fixed G2 panel primitives', () => {
  const source = readFileSync(new URL('./WorkflowOrchestration.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

  it('uses PanelHeader for the workspace and inspector instead of 58px/local headers', () => {
    expect(source.match(/<PanelHeader\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(source).toContain('className="g2-workflow-header"');
    expect(source).toContain('className="g2-workflow-inspector"');
    expect(source).not.toContain('h-[58px]');
    expect(source).not.toContain('w-[320px]');
  });

  it('keeps workflow chrome geometry in named CSS rather than JSX utility stacks', () => {
    expect(css).toMatch(/\.g2-workflow-inspector\s*\{[^}]*width:\s*min\(360px, 40vw\)[^}]*border-left:\s*1px solid var\(--yunbao-g2-line\)[^}]*background:\s*var\(--yunbao-g2-surface-raised\)/su);
    expect(css).toMatch(/\.g2-workflow-header \.g2-panel-header__subtitle\s*\{[^}]*flex:\s*1/su);
  });
});
