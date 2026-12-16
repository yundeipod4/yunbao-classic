import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ForegroundShellAction } from '../toolRenderers/ForegroundShellAction';
import { G2_LIVE_DIST_CSS, g2LiveCssDeclarations } from '../../testSupport/g2LiveDistTestReference';
import { resolveWorkPillCollapse, WorkPill, WorkPillRail } from './WorkPill';

describe('2.3.1 per-pill contraction', () => {
  const pills = [
    { key: 'goal', priority: Number.MAX_SAFE_INTEGER, expandedWidth: 120, collapsedWidth: 40 },
    { key: 'plan', priority: 0, expandedWidth: 100, collapsedWidth: 40 },
    { key: 'todos', priority: Number.MAX_SAFE_INTEGER, expandedWidth: 150, collapsedWidth: 40 },
  ];
  it('keeps text when it fits even in a pane narrower than 640px', () => {
    expect(resolveWorkPillCollapse({ pills, availableWidth: 400, gap: 4,
      dockWidth: 464, collapsed: [], collapsedAt: {} }).collapsed).toEqual([]);
  });
  it('collapses the least important item first and only one per measured pass', () => {
    const first = resolveWorkPillCollapse({ pills, availableWidth: 300, gap: 4,
      dockWidth: 364, collapsed: [], collapsedAt: {} });
    expect(first.collapsed).toEqual(['plan']);
    const second = resolveWorkPillCollapse({ pills, availableWidth: 300, gap: 4,
      dockWidth: 364, ...first });
    expect(second.collapsed).toEqual(['plan', 'todos']);
  });
  it('retains contraction through the 48px expansion margin and drops removed items', () => {
    const prior = { collapsed: ['plan', 'removed'], collapsedAt: { plan: 364, removed: 364 } };
    expect(resolveWorkPillCollapse({ pills, availableWidth: 348, gap: 4,
      dockWidth: 412, ...prior }).collapsed).toEqual(['plan']);
    expect(resolveWorkPillCollapse({ pills, availableWidth: 400, gap: 4,
      dockWidth: 464, ...prior }).collapsed).toEqual([]);
  });
});

describe('WorkPillRail', () => {
  it('retains the desktop height but applies the real 2.3.1 narrow background override', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    expect(G2_LIVE_DIST_CSS).toMatch(/@media\(max-width:640px\)\{\.dock-work-panel\.panel-subagent[^}]+height:auto/);
    expect(css).toMatch(/\.g2-dock-work-panel\.panel-subagent,[\s\S]*?\.g2-dock-work-panel\.panel-bash\s*\{\s*height:\s*min\(300px, 50vh\)/);
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)\s*\{\s*:root\s*\{[^}]*\}\s*\.g2-dock-work-panel\.panel-subagent,\s*\.g2-dock-work-panel\.panel-bash\s*\{\s*height:\s*auto/);
  });

  it('matches 2.3.1 subagent typography and colors the completed glyph instead of all status text', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    expect(g2LiveCssDeclarations('.sg-name', 'font-weight')).toEqual([{ value: 'var(--weight-medium)', important: false, conditions: [] }]);
    expect(g2LiveCssDeclarations('.sg-desc', 'line-height')).toEqual([{ value: 'var(--leading-caption)', important: false, conditions: [] }]);
    expect(g2LiveCssDeclarations('.sg-state', 'font-size')).toEqual([{ value: 'var(--text-xs)', important: false, conditions: [] }]);
    expect(css).toMatch(/\.g2-subagent-name\s*\{[^}]*font-size:\s*var\(--text-base\)[^}]*font-weight:\s*var\(--weight-medium\)[^}]*line-height:\s*inherit/);
    expect(css).toMatch(/\.g2-subagent-number\s*\{[^}]*font-size:\s*var\(--text-sm\)[^}]*line-height:\s*inherit/);
    expect(css).toMatch(/\.g2-subagent-summary\s*\{[^}]*font:\s*var\(--weight-regular\) var\(--text-sm\)\/var\(--leading-caption\)/);
    expect(css).toMatch(/\.g2-subagent-status\s*\{[^}]*font-size:\s*var\(--text-xs\)[^}]*font-weight:\s*var\(--weight-regular\)[^}]*line-height:\s*inherit/);
    expect(css).not.toMatch(/\.g2-subagent-status\.is-completed\s*\{[^}]*color:\s*var\(--yunbao-chat-state-success\)/);
    expect(css).toMatch(/\.g2-subagent-status\.is-completed > \.yunbao-icon\s*\{[^}]*color:\s*var\(--color-success\)[^}]*transform:\s*scale\(\.91\)/);
  });

  it('uses the real WorkPanelHead icon and title hierarchy rather than an iconless padded heading', () => {
    const source = readFileSync(new URL('./WorkPanelHead.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    expect(g2LiveCssDeclarations('.wp-head-tab', 'gap')).toEqual([{ value: 'var(--space-1-5)', important: false, conditions: [] }]);
    expect(source).toContain('<YunbaoIcon');
    expect(css).toMatch(/\.g2-dock-work-heading\s*\{[^}]*gap:\s*6px[^}]*padding:\s*0[^}]*font-size:\s*var\(--text-base\)[^}]*line-height:\s*round\(calc\(var\(--text-base\) \* 1\.42\), 1px\)/);
  });

  it('uses the fixed Dist dock-workbar without a second rail or scrolling-tab owner', () => {
    const html = renderToStaticMarkup(
      <WorkPillRail hasWork>
        <button type="button">当前进度 3/3</button>
      </WorkPillRail>,
    );

    expect(html).toContain('data-testid="chat-dock-accessory-rail"');
    expect(html).toContain('data-dock-accessory-layout="single-row"');
    expect(html).toContain('data-dock-rail-surface="transparent"');
    expect(html).toContain('class="dock-workbar"');
    expect(html).toContain('当前进度 3/3');
    expect(html).not.toContain('yunbao-chat-dock-rail');
    expect(html).not.toContain('yunbao-chat-dock-tabs');
    expect(html).not.toContain('yunbao-chat-dock-context');
  });

  it('ports the exact fixed Dist work-pill geometry, color and pointer overlay', () => {
    const html = renderToStaticMarkup(
      <WorkPill icon="terminal" label="后台命令" selected />,
    );
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(html).toContain('g2-pill is-active ui-pill');
    expect(html).not.toContain('g2-dock-work-pill');
    expect(html).not.toContain('yunbao-chat-dock-tab');
    expect(html).not.toContain('shadow-[var(--yunbao-shadow-control)]');
    expect(css).toMatch(/\.dock-workbar\s*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap[^}]*gap:\s*4px[^}]*padding:\s*4px calc\(var\(--dock-inline-right\) \+ 16px\) 0 calc\(var\(--dock-inline-left\) \+ 16px\)/s);
    expect(css).toMatch(/\.dock-workbar \.ui-pill\s*\{[^}]*padding:\s*4px 8px[^}]*background:\s*var\(--yunbao-g2-hover\)/s);
    expect(css).toMatch(/\.dock-workbar \.ui-pill > \.yunbao-icon\s*\{[^}]*width:\s*18px[^}]*height:\s*18px[^}]*color:\s*inherit/s);
    expect(css).toMatch(/\.dock-workbar \.ui-pill::after\s*\{[^}]*inset:\s*0[^}]*border-radius:\s*inherit[^}]*background:\s*var\(--yunbao-g2-hover\)[^}]*opacity:\s*0[^}]*transition:\s*opacity var\(--yunbao-g2-duration-base\) var\(--yunbao-ease-out\)/s);
    expect(css).toMatch(/\.dock-workbar \.ui-pill:hover:not\(:disabled\)::after,[\s\S]*\.dock-workbar \.ui-pill\.is-active::after\s*\{[^}]*opacity:\s*1/s);
    expect(css).not.toMatch(/\.dock-workbar \.ui-pill\.is-active\s*\{[^}]*var\(--yunbao-g2-accent/s);
  });

  it('uses measured per-item collapse instead of hiding all labels at 640px', () => {
    const source = readFileSync(new URL('./ChatDock.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(source).not.toContain('pillsCompact');
    expect(css).not.toContain('.g2-chat-dock.pills-compact');
    expect(css).toMatch(/\.dock-workbar \.ui-pill\.pill-collapsed > span\s*\{[^}]*display:\s*none/s);
    const html = renderToStaticMarkup(<WorkPill icon="checklist" label="当前进度"
      meta={<span className="dw-count">1/5</span>} aria-label="当前进度 1/5" className="pill-collapsed" />);
    expect(html).toContain('aria-label="当前进度 1/5"');
  });

  it('adapts the foreground-command action through the same Dock pill owner', () => {
    const dockHtml = renderToStaticMarkup(
      <WorkPillRail hasWork>
        <ForegroundShellAction
          command="pnpm test"
          label="移到后台"
          presentation="dock"
          onMoveToBackground={() => undefined}
        />
      </WorkPillRail>,
    );
    const inlineHtml = renderToStaticMarkup(
      <ForegroundShellAction
        command="pnpm test"
        label="移到后台"
        onMoveToBackground={() => undefined}
      />,
    );
    const dockSource = readFileSync(new URL('./ChatDock.tsx', import.meta.url), 'utf8');

    expect(dockHtml).toContain('g2-pill ui-pill g2-foreground-shell-action');
    expect(dockHtml).toContain('<span class="dw-label">移到后台</span>');
    expect(inlineHtml).not.toContain('ui-pill');
    expect(dockSource).toContain('presentation="dock"');
  });

  it('keeps details out of layout flow and restores the triggering tab focus', () => {
    const source = readFileSync(new URL('./ChatDock.tsx', import.meta.url), 'utf8');
    const head = readFileSync(new URL('./WorkPanelHead.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(source).toContain('data-dock-panel-layout="overlay"');
    expect(source).toContain('className={`g2-dock-work-panel panel-${activePanel');
    expect(source).toContain('className="g2-dock-work-body"');
    expect(source).not.toContain('pillsCompact');
    expect(head).toContain('className="g2-dock-work-head"');
    expect(source).toContain('tabButtonRefs.current[closingPanel]?.focus()');
    expect(source).toContain('window.requestAnimationFrame');
    expect(css).toContain('.dock-workbar');
    expect(css).toMatch(/\.g2-dock-work-panel\s*\{[^}]*left:\s*calc\(var\(--dock-inline-left\) \+ 4px\)[^}]*right:\s*calc\(var\(--dock-inline-right\) \+ 4px\)[^}]*bottom:\s*100%[^}]*max-height:\s*min\(300px, 50vh\)[^}]*margin-bottom:\s*0[^}]*border:\s*var\(--p-hairline\) solid var\(--color-line\)[^}]*border-radius:\s*var\(--yunbao-g2-radius-2xl\)[^}]*background:\s*var\(--color-dock-panel-bg\)[^}]*backdrop-filter:\s*var\(--yunbao-g2-menu-backdrop\)[^}]*box-shadow:\s*none/s);
    expect(g2LiveCssDeclarations('.dock-work-panel', 'border')).toEqual([{ value: 'var(--p-hairline) solid var(--color-line)', important: false, conditions: [] }]);
  });
});
