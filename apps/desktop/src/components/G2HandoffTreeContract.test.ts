import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./HandoffDetailPanel.tsx', import.meta.url), 'utf8');
const projection = readFileSync(new URL('../services/handoffPresentation.ts', import.meta.url), 'utf8');
const headerSource = readFileSync(new URL('./Header.tsx', import.meta.url), 'utf8');
const sidebarSource = readFileSync(new URL('../sidebar.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

describe('fixed G2 handoff tree extension', () => {
  it('uses shared G2 panel, button, icon and status primitives', () => {
    expect(source).toContain('<PanelHeader');
    expect(source).toContain('<Card');
    expect(source.match(/<Button/gu)?.length ?? 0).toBeGreaterThanOrEqual(5);
    expect(source).toContain('<G2StatusDot');
    expect(source).not.toMatch(/rounded-\[|shadow-\[|bg-surface|text-on-surface|\[font-size:/u);
  });

  it('adapts lineage rows through the fixed G2 task-grid anatomy', () => {
    for (const className of [
      'g2-handoff-detail-panel',
      'g2-subagent-grid',
      'g2-subagent-card',
      'g2-subagent-open',
      'g2-subagent-content',
      'g2-subagent-top',
      'g2-subagent-number',
      'g2-subagent-name',
      'g2-subagent-summary',
      'g2-subagent-foot',
      'g2-handoff-detail',
      'g2-handoff-actions',
    ]) expect(source).toContain(className);
    expect(source).not.toContain('g2-handoff-tree');
    expect(source).not.toContain('g2-handoff-session-card');
    expect(css).toMatch(/\.g2-handoff-detail-panel\s*\{[^}]*width:\s*100%[^}]*height:\s*100%[^}]*background:\s*var\(--yunbao-g2-surface-raised\)/su);
    expect(headerSource).not.toContain('HandoffTreePopover');
    expect(headerSource).not.toContain('handoffPopoverOpen');
    expect(headerSource).not.toContain('data-handoff-tree-popover');
    const detailRule = css.match(/\.g2-handoff-detail\s*\{[^}]*\}/su)?.[0] ?? '';
    expect(detailRule).not.toMatch(/border:|border-radius:|background:/u);
  });

  it('keeps serialized lineage interpretation behind one presentation projection', () => {
    expect(source).toContain("from '../services/handoffPresentation'");
    expect(source).toContain('projectHandoffDetail(');
    expect(source).not.toMatch(/JSON\.parse|handoff_summary|flattenTaskSessionTree|Date\.parse/u);
    expect(projection).toContain('export function projectHandoffDetail');
    expect(projection).toContain('export function parseHandoffSummarySections');
    expect(projection).toContain('export function serializeHandoffSummarySections');
  });

  it('removes the old portal, floating geometry and bespoke shadow owner', () => {
    const panelRule = css.match(/\.g2-handoff-detail-panel\s*\{[^}]*\}/su)?.[0] ?? '';
    const handoffCss = css.slice(
      css.indexOf('.g2-handoff-detail-panel'),
      css.indexOf('.ui-dialog__overlay'),
    );
    expect(handoffCss).not.toMatch(/rgba\(|linear-gradient|color-mix|filter:\s*saturate/u);
    expect(panelRule).not.toMatch(/position:\s*fixed|box-shadow/u);
    expect(source).not.toContain('createPortal');
    expect(css).not.toContain('@keyframes handoff-rail-specular');
    expect(css).not.toContain('.handoff-rail-specular');
  });

  it('keeps branches and handoff segments directly visible as G2 session rows', () => {
    expect(sidebarSource).not.toMatch(/&&\s*!session\.(?:handoff_from|branch_of)/u);
    expect(sidebarSource).not.toMatch(/&&\s*!s\.(?:handoff_from|branch_of)/u);
    expect(sidebarSource).toContain('data-session-relation={sessionRelation || undefined}');
    expect(sidebarSource).toMatch(
      /session\.branch_of\s*\?\s*'branch'\s*:\s*session\.handoff_from\s*\?\s*'handoff'\s*:\s*null/u,
    );
  });
});
