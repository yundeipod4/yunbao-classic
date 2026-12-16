import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

describe('fixed G2 compaction detail ownership', () => {
  it('renders compaction as a divider turn rather than an assistant bubble', () => {
    const feed = source('../ChatFeed.tsx');
    const divider = source('./CompactionDivider.tsx');
    const messagePresentation = source('../chatMessagePresentation.ts');

    expect(feed).toContain("turn.origin === 'compaction'");
    expect(feed).toContain('<CompactionDivider');
    expect(divider).toContain('role="separator"');
    expect(divider).toContain('className="compact-divider turn-anchor"');
    expect(divider).toContain('className="cd-line"');
    expect(divider).toContain('className="cd-view"');
    expect(messagePresentation).not.toContain('yunbao-chat-compaction-digest');
  });

  it('opens the same shared detail track from the canonical turn projection', () => {
    const feed = source('../ChatFeed.tsx');
    const app = source('../../App.tsx');
    const rightPanel = source('../RightPanel.tsx');

    expect(feed).toContain('compactionDetailTargetForProjection(chatFeedProjection');
    expect(feed).toContain('onOpenCompaction?: (target: CompactionDetailTarget) => void;');
    expect(app).toContain("workspaceDetail?.kind === 'compaction'");
    expect(app).toContain('onOpenCompaction={handleOpenCompactionDetail}');
    expect(rightPanel).toContain("detail.kind === 'compaction'");
    expect(rightPanel).toContain('subtitle={t(\'Summary\')}');
  });
});
