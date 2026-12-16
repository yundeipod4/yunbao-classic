import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

describe('fixed G2 repository diff ownership', () => {
  it('adapts Clutch workspace APIs to G2 git-status and file-diff semantics', () => {
    const api = source('../../services/workspaceApi.ts');

    expect(api).toContain('export async function fetchWorkspaceChanges');
    expect(api).toContain('/api/workspace/changes');
    expect(api).toContain('export async function fetchWorkspaceDiff');
    expect(api).toContain('/api/workspace/diff');
    expect(api).toContain('run_id=');
  });

  it('keeps async repository detail state in one App-level controller', () => {
    const controller = source('./useRepositoryDiffController.ts');
    const app = source('../../App.tsx');
    const detail = source('../workspaceDetail.ts');

    expect(controller).toContain('fetchWorkspaceChanges');
    expect(controller).toContain('fetchWorkspaceDiff');
    expect(controller).toContain('requestSequenceRef');
    expect(app).toContain("openWorkspaceDetail({ kind: 'diff' });");
    expect(app).toContain('onOpenDiff={handleOpenRepositoryDiff}');
    expect(app).not.toContain('const [uncommitted, setUncommitted]');
    expect(detail).toContain("| { kind: 'diff' }");
  });

  it('removes the old RightPanel selected-file and single-gutter diff owner', () => {
    const rightPanel = source('../RightPanel.tsx');

    expect(rightPanel).toContain('{taskNotesDetail ? null : detail && !workspaceTab ? (');
    expect(rightPanel).toContain("detail.kind === 'diff'");
    expect(rightPanel).toContain('<RepositoryDiffPanel');
    expect(rightPanel).not.toContain('selectedFile');
    expect(rightPanel).not.toContain('getActiveFileDiff');
    expect(rightPanel).not.toContain('g2-workspace-panel__diff-line');
  });

  it('ports fixed G2 DiffView anatomy and reuses the shared DiffLines owner', () => {
    const panel = source('./RepositoryDiffPanel.tsx');
    const css = source('../../index.css');

    expect(panel).toContain('className="changes-pane"');
    expect(panel).toContain('className="dv-change-count"');
    expect(panel).toContain('className="ch-head"');
    expect(panel).toContain('className="ch-list"');
    expect(panel).toContain('className="ch-row"');
    expect(panel).toContain('className="dv-lines-wrap"');
    expect(panel).toContain('<DiffLines');
    expect(panel).toContain('<SegmentedControl');
    expect(panel).toContain('<PanelHeader');
    expect(css).toMatch(/\.changes-pane \.ch-head\s*\{[^}]*padding:\s*8px 12px[^}]*border-bottom:\s*\.5px solid var\(--yunbao-g2-line\)[^}]*font-size:\s*var\(--yunbao-product-text-control\)[^}]*font-family:\s*var\(--yunbao-font-ui\)/su);
    expect(css).toMatch(/\.changes-pane \.ch-row\s*\{[^}]*gap:\s*6px[^}]*padding:\s*3px 8px[^}]*font-size:\s*var\(--yunbao-product-text-meta\)[^}]*font-family:\s*var\(--yunbao-font-ui\)/su);
    expect(css).toMatch(/\.changes-pane \.fpath\s*\{[^}]*font-size:\s*var\(--yunbao-product-text-meta\)[^}]*font-weight:\s*var\(--yunbao-g2-weight-caption\)/su);
    expect(css).toMatch(/\.changes-pane \.badge\.modified\s*\{[^}]*background:\s*var\(--yunbao-chat-state-warning-soft\)[^}]*color:\s*var\(--yunbao-chat-state-warning\)/su);
    expect(css).toMatch(/\.changes-pane \.badge\.deleted\s*\{[^}]*background:\s*var\(--yunbao-chat-state-danger-soft\)[^}]*color:\s*var\(--yunbao-chat-state-danger\)/su);
    expect(css).toMatch(/\.changes-pane \.badge\.renamed\s*\{[^}]*background:\s*var\(--yunbao-chat-state-done-soft\)[^}]*color:\s*var\(--yunbao-chat-state-done\)/su);
    expect(css).toMatch(/\.changes-pane \.badge\.conflicted\s*\{[^}]*font-size:\s*max\(9px, calc\(var\(--ui-font-size\) - 5px\)\)/su);
    expect(css).toMatch(/\.changes-pane \.tree-row::before\s*\{[^}]*repeating-linear-gradient\(to right, var\(--yunbao-g2-line\)/su);
    expect(css).toMatch(/\.changes-pane\s*\{[^}]*font-family:\s*var\(--yunbao-font-mono\)/su);
    expect(css).toMatch(/\.changes-pane \.br-name\s*\{[^}]*color:\s*var\(--yunbao-g2-text\)/su);
    expect(css).toMatch(/\.changes-pane \.empty-head\s*\{[^}]*font-size:\s*var\(--yunbao-product-text-control\)/su);
    const desktopRow = css.match(/\.changes-pane \.ch-row\s*\{([^}]*)\}/u)?.[1] ?? '';
    expect(desktopRow).toMatch(/width:\s*100%/u);
    expect(desktopRow).not.toMatch(/\bmargin:/u);
    expect(desktopRow).not.toMatch(/border-radius:/u);
    expect(css).toMatch(/\.changes-pane \.badge\s*\{[^}]*border-radius:\s*var\(--yunbao-g2-radius-xs\)/su);
    expect(css).toMatch(/\.changes-pane \.empty-state\s*\{[^}]*min-height:\s*0[^}]*flex-direction:\s*column[^}]*gap:\s*8px[^}]*user-select:\s*none/su);
    expect(css).toMatch(/\.changes-pane \.dv-lines-wrap\s*\{[^}]*padding-bottom:\s*var\(--pfc-host-h, 0px\)/su);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.changes-pane \.ch-row\s*\{[^}]*font-size:\s*var\(--yunbao-product-text-meta\)/u);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.changes-pane \.badge\s*\{[^}]*border-radius:\s*var\(--yunbao-g2-radius-sm\)/u);
  });
});
