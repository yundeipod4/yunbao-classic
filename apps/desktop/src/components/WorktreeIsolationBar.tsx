import React from 'react';
import type { WorktreeIsolationState } from '../services/worktreeApi';
import { Button } from './ui/Button';
import { YunbaoIcon } from './ui/YunbaoIcon';

interface WorktreeIsolationBarProps {
  worktree: WorktreeIsolationState | null;
  language: 'zh' | 'en';
  busy?: boolean;
  onMerge: () => void;
  onDiscard: () => void;
}

export function WorktreeIsolationBar({
  worktree,
  language,
  busy = false,
  onMerge,
  onDiscard,
}: WorktreeIsolationBarProps) {
  if (!worktree?.enabled) return null;
  const zh = language === 'zh';

  return (
    <div
      data-testid="worktree-isolation-bar"
      className="g2-chat-frame-strip g2-worktree-isolation-bar"
    >
      <div className="g2-worktree-isolation-surface">
        <YunbaoIcon name="account_tree" className="g2-worktree-isolation-icon" />
        <div className="g2-worktree-isolation-copy">
          <div className="g2-worktree-isolation-title">
            {worktree.branch}
            {worktree.dirty ? ` · ${zh ? '有改动' : 'dirty'}` : ''}
          </div>
          <div className="g2-worktree-isolation-description">
            {zh ? 'Agent 正在隔离副本中编辑，主项目尚未改变' : 'Agent edits are isolated; the main workspace is unchanged'}
          </div>
        </div>
        <Button
          size="sm"
          data-testid="merge-worktree"
          disabled={busy}
          className="g2-worktree-isolation-action"
          onClick={onMerge}
        >
          {zh ? '合并' : 'Merge'}
        </Button>
        <Button
          variant="danger-soft"
          size="sm"
          data-testid="discard-worktree"
          disabled={busy}
          className="g2-worktree-isolation-action"
          onClick={onDiscard}
        >
          {zh ? '丢弃' : 'Discard'}
        </Button>
      </div>
    </div>
  );
}
