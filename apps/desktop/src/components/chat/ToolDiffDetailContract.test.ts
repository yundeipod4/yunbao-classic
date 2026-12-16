import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

describe('fixed G2 tool diff ownership', () => {
  it('indexes live and sealed tools once in projectChatFeedState', () => {
    const projection = source('../chatFeedProjection.ts');
    const detail = source('./toolDiffDetail.ts');

    expect(projection).toContain('toolDetailSteps: ToolStep[];');
    expect(projection).toContain('const { toolDetailSteps, toolDiffDetailById } = projectToolDetails([');
    expect(projection).not.toContain('sourceMessages.flatMap((message) => message.toolSteps ?? [])');
    expect(projection).toContain('toolDiffDetailById:');
    expect(detail).toContain("toolDiffDetailId(block.turnId, 'tool', block.payload.id)");
    expect(detail).not.toContain('ChatMessage');
    expect(detail).not.toContain('message.diffSummary');
    expect(detail).toContain('projection.toolDiffDetailById[toolId]');
    expect(detail).not.toContain('projection.toolDetailSteps.find');
    expect(detail).not.toContain('projection.canonicalMessages.find');
    expect(detail).toContain("kind: 'summary'");
  });

  it('routes Edit and Write rows by tool id instead of mounting an inline diff owner', () => {
    const renderer = source('../toolRenderers/ToolStepRenderer.tsx');
    const registry = source('../toolRenderers/toolRegistry.ts');
    const edit = source('../toolRenderers/EditTool.tsx');
    const activity = source('./ActivityRun.tsx');

    expect(renderer).toContain('onOpenToolDiff?: (toolId: string) => void;');
    expect(renderer).toContain("metadata.directOpen === 'diff' && onOpenToolDiff");
    expect(renderer).not.toContain("metadata.family === 'edit' || metadata.family === 'diff'");
    expect(registry).toContain("if (family === 'edit' || family === 'diff') return 'diff';");
    expect(renderer).not.toContain('DiffSummaryCardView');
    expect(activity).toContain('onOpenToolDiff?: (toolId: string) => void;');
    expect(edit).not.toContain('InlineFileDiffCard');
    expect(edit).not.toContain('g2-tool-inline-diff');
  });

  it('keeps tool id selection in App and reactive payload resolution in ChatFeed', () => {
    const feed = source('../ChatFeed.tsx');
    const app = source('../../App.tsx');
    const workspaceDetail = source('../workspaceDetail.ts');

    expect(feed).toContain('toolDiffToolId?: string | null;');
    expect(feed).toContain('toolDiffTargetForProjection(chatFeedProjection, toolDiffToolId)');
    expect(feed).toContain('onToolDiffDetailChange?.(projectedToolDiffDetail)');
    expect(app).toContain("workspaceDetail?.kind === 'toolDiff'");
    expect(app).toContain('onOpenToolDiff={handleOpenToolDiffDetail}');
    expect(workspaceDetail).toContain("| { kind: 'toolDiff'; runId: string; target: ToolDiffDetailTarget }");
    expect(source('../WorkspacePanelTabBar.tsx')).toContain(
      "case 'toolDiff': return JSON.stringify([detail.kind, detail.runId, detail.target.id]);",
    );
  });

  it('ports the exact G2 ToolDiffPanel and two-gutter DiffLines into the shared RightPanel', () => {
    const panel = source('./ToolDiffPanel.tsx');
    const summaryPanel = source('./DiffSummaryDetailPanel.tsx');
    const lines = source('./DiffLines.tsx');
    const rightPanel = source('../RightPanel.tsx');

    expect(panel).toContain('className="tdp"');
    expect(panel).toContain('<PanelHeader');
    expect(panel).toContain('className="tdp-body"');
    expect(panel).toContain('className="tdp-output"');
    expect(panel).toContain('className="tdp-empty"');
    expect(lines).toContain('className="diff-lines"');
    expect(lines).toContain('className="dl-gutter old"');
    expect(lines).toContain('className="dl-gutter new"');
    expect(rightPanel).toContain("detail.kind === 'toolDiff'");
    expect(rightPanel).toContain('<ToolDiffPanel');
    expect(rightPanel).toContain('<DiffSummaryDetailPanel');
    expect(summaryPanel).toContain('className="changes-pane"');
    expect(summaryPanel).toContain('<DiffLines');
  });
});
