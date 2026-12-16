import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WorktreeIsolationBar } from './WorktreeIsolationBar';

describe('WorktreeIsolationBar', () => {
  it('states that edits are isolated and exposes explicit merge/discard gates', () => {
    const html = renderToStaticMarkup(
      <WorktreeIsolationBar
        worktree={{
          id: 'wt_safe',
          path: '/repo/.clutch/worktrees/wt_safe',
          branch: 'yunbao/wt_safe',
          enabled: true,
          dirty: true,
        }}
        language="zh"
        onMerge={vi.fn()}
        onDiscard={vi.fn()}
      />,
    );

    expect(html).toContain('Agent 正在隔离副本中编辑');
    expect(html).toContain('有改动');
    expect(html).toContain('data-testid="merge-worktree"');
    expect(html).toContain('data-testid="discard-worktree"');
  });
});
