import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./RightPanel.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

describe('RightPanel fixed-G2 presentation owner', () => {
  it('composes shared panel/navigation/control primitives without a nested Card wall', () => {
    expect(source).not.toContain("import { PanelHeader } from './ui/PanelHeader';");
    expect(source).not.toContain("import { Tabs } from './ui/Tabs';");
    expect(source).toContain("import { Button } from './ui/Button';");
    expect(source).toContain("import { EmptyState } from './ui/EmptyState';");
    expect(source).toContain("import { Badge, type BadgeVariant } from './ui/Badge';");
    expect(source).toContain("import { WorkspacePanelTabBar } from './WorkspacePanelTabBar';");
    expect(source).toContain("import { WorkspacePanelLauncher } from './WorkspacePanelLauncher';");
    expect(source).toContain("import { PanelShell } from './ui/PanelShell';");
    expect(source).not.toContain('<PanelHeader');
    expect(source).not.toContain('<Tabs');
    expect(source).toContain('<EmptyState');
    expect(source).toContain('<Badge');
    expect(source).toContain('<Button');
    expect(source).toContain('<WorkspacePanelTabBar');
    expect(source).toContain('<WorkspacePanelLauncher');
    expect(source).toContain('<PanelShell');
    expect(source).not.toContain("import { Card } from './ui/Card';");
    expect(source).not.toContain('<Card');
  });

  it('routes every detail through one fixed-G2 tab shell instead of nine close owners', () => {
    expect(source).toContain('className="g2-workspace-panel__detail-body"');
    expect(source).toContain('onCloseTab={() => onCloseDetail?.()}');
    expect(source).not.toContain('onClose={() => onCloseDetail?.()}');
    expect(css).toMatch(/\.g2-workspace-panel__detail-body\s*\{[^}]*flex:\s*1;[^}]*min-height:\s*0;/su);
    expect(css).toMatch(/\.g2-workspace-panel-tab-bar\s*\{[^}]*height:\s*var\(--panel-head-h\);[^}]*border-bottom:\s*\.5px solid var\(--yunbao-g2-line\);/su);
  });

  it('does not retain utility, local card or terminal-scroll owners', () => {
    expect(source).not.toContain("from './ui/buttonStyles'");
    expect(source).not.toContain('rightPanelUsesGridTabs');
    expect(source).not.toContain('useGridTabs');
    expect(source).not.toMatch(/rounded-(?:2xl|\[(?:17|22)px\])/u);
    expect(source).not.toMatch(/\bshadow-(?:xs|sm|md|\[[^\]]+\])/u);
    expect(source).not.toContain('tracking-widest');
    expect(source).not.toContain('font-extrabold');
    expect(source).not.toContain('bg-on-surface text-[var(--yunbao-chat-state-success)]');
    expect(source).not.toMatch(/className=(?:"|`)[^"`]*\b(?:overflow-hidden|m-0|p-0|truncate|min-w-0|flex-1|list-none|sidebar-scroll|terminal-scroll)\b/u);
  });

  it('ports StatusPanel and TasksPane as flat semantic rows', () => {
    expect(source).toContain('g2-workspace-panel');
    expect(source).toContain('g2-workspace-panel__status-rows');
    expect(source).toContain('g2-workspace-panel__status-row');
    expect(source).toContain('g2-workspace-panel__workflow-list');
    expect(source).toContain('g2-workspace-panel__workflow-step');
    expect(source).toContain('g2-workspace-panel__meter');
    expect(source).toContain('g2-workspace-panel__tree-row');
    expect(source).toContain("import { RepositoryDiffPanel } from './chat/RepositoryDiffPanel';");
    expect(source).toContain("import { DiffSummaryDetailPanel } from './chat/DiffSummaryDetailPanel';");
    expect(source).toContain("import { ToolDiffPanel } from './chat/ToolDiffPanel';");
    expect(source).toContain('g2-workspace-panel__command-output-line');
    expect(source).not.toMatch(/(?:bg|text|border|ring)-\[var\(/u);
    expect(source).not.toContain('font-[family-name:var(');

    expect(css).toMatch(/\.g2-workspace-panel__status-rows\s*\{[^}]*margin:\s*0;[^}]*padding:\s*0;/su);
    expect(css).toMatch(/\.g2-workspace-panel__status-row\s*\{[^}]*gap:\s*12px;[^}]*padding:\s*8px 0;/su);
    expect(css).toMatch(/\.g2-workspace-panel__workflow-list\s*\{[^}]*margin:\s*0;[^}]*padding:\s*0;[^}]*list-style:\s*none;/su);
    expect(css).toMatch(/\.g2-workspace-panel__workflow-step\s*\{[^}]*gap:\s*7px;[^}]*padding:\s*4px 0;/su);
  });

  it('keeps runtime measurements as CSS inputs and ports the 640px StatusPanel stack', () => {
    expect(source).toContain("'--g2-tree-depth'");
    expect(source).toContain("'--g2-meter-width'");
    expect(source).not.toContain('style={{ paddingLeft:');
    expect(source).not.toContain('style={{ width:');
    expect(css).toMatch(/\.g2-workspace-panel__tree-row\s*\{[^}]*padding-left:\s*calc\(var\(--g2-tree-depth, 0\) \* 12px \+ 8px\);/su);
    expect(css).toMatch(/\.g2-workspace-panel__tree-branch\s*\{\s*margin:\s*0;/su);
    expect(css).toMatch(/\.g2-workspace-panel__meter-(?:input|output)\s*\{[^}]*width:\s*var\(--g2-meter-width, 0%\);/su);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.g2-workspace-panel__status-row\s*\{[^}]*align-items:\s*flex-start;[^}]*min-height:\s*48px;[^}]*flex-direction:\s*column;/u);
  });

  it('keeps the product panel outside the message projection owner', () => {
    expect(source).toContain('data-surface-contract="workspace-panel"');
    expect(source).not.toMatch(/<ChatFeed|<ChatDock|assistant_stream|live_response/u);
    expect(css).toMatch(/\.g2-workspace-panel\s*\{[^}]*background:\s*var\(--yunbao-g2-bg\);/su);
  });
});
