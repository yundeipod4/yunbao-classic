import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

describe('fixed G2 agent detail ownership', () => {
  it('routes tool and Dock opens through the canonical ChatFeed projection', () => {
    const feed = source('../ChatFeed.tsx');

    expect(feed).toContain('agentDetailTargetForProjection(chatFeedProjection');
    expect(feed).toContain('onOpenAgentDetail?: (target: AgentDetailTarget) => void;');
    expect(feed).toContain('onAgentDetailChange?.(projectedAgentDetail)');
    expect(feed).toContain(
      'resolveAgentSubtaskId(\n      chatFeedProjection.subtaskDetailCards,',
    );
    expect(feed).toContain(
      'chatFeedProjection.subtaskDetailCards.filter(',
    );
    expect(feed).not.toContain(
      'resolveAgentSubtaskId(\n      chatFeedProjection.dock.subtasks,',
    );
    expect(feed).not.toContain('setAgentDetailRequest');
    expect(feed).not.toContain('agentDetailRequest={');
  });

  it('keeps the Dock as an entry point and the shared RightPanel as the only detail host', () => {
    const dock = source('./ChatDock.tsx');
    const rightPanel = source('../RightPanel.tsx');
    const app = source('../../App.tsx');

    expect(dock).toContain('onOpenSubtaskDetail');
    expect(dock).not.toContain('<AgentDetailPanel');
    expect(rightPanel).toContain("detail.kind === 'agent'");
    expect(rightPanel).toContain('<AgentDetailPanel');
    expect(app).toContain("workspaceDetail?.kind === 'agent'");
    expect(app).toContain('onOpenAgentDetail={handleOpenAgentDetail}');
  });

  it('ports the G2 panel header and reactive progress body instead of a nested Dock definition list', () => {
    const panel = source('./AgentDetailPanel.tsx');

    expect(panel).toContain('<PanelHeader');
    expect(panel).toContain('<Badge');
    expect(panel).toContain('className="ap"');
    expect(panel).toContain('className="ap-body"');
    expect(panel).toContain('ap-progress');
    expect(panel).not.toContain('g2-agent-detail-list');
    expect(panel).not.toContain('onOpenSideChat');
  });
});
