import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { SessionRecord } from '../services/runApi';
import { LanguageProvider } from './LanguageContext';
import { RightPanel } from './RightPanel';

vi.stubGlobal('localStorage', {
  getItem: () => 'zh',
  setItem: () => undefined,
});

const sessions: SessionRecord[] = [
  {
    run_id: 'root-run',
    workflow_id: '',
    status: 'idle',
    started_at: '2026-08-29T00:00:00Z',
    title: '任务起点',
    segment: 1,
  },
  {
    run_id: 'branch-run',
    workflow_id: '',
    status: 'idle',
    started_at: '2026-08-29T00:10:00Z',
    title: '结构契约分支',
    segment: 2,
    handoff_from: 'root-run',
    branch_of: 'root-run',
    handoff_summary: '右侧详情轨迁移。',
  },
];

describe('workspace handoff detail', () => {
  it('renders lineage in the one right-side detail host with an explicit session switch', () => {
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <RightPanel
          runStatus="idle"
          commandLogs={[]}
          isOpen
          onHide={vi.fn()}
          detail={{ kind: 'handoff', inspectedRunId: 'branch-run' }}
          handoff={{
            sessions,
            currentRunId: 'root-run',
            onInspect: vi.fn(),
            onSwitchSession: vi.fn(),
            onStartHandoff: vi.fn(),
            onFreeze: vi.fn(),
            onDetach: vi.fn(),
            onDelete: vi.fn(),
          }}
          onCloseDetail={vi.fn()}
        />
      </LanguageProvider>,
    );

    expect(html).toContain('data-workspace-detail="handoff"');
    expect(html).toContain('data-surface-owner="g2-panel-header"');
    expect(html).toContain('结构契约分支');
    expect(html).toContain('切换到此会话');
    expect(html).not.toContain('g2-handoff-popover-host');
  });

  it.each([
    { kind: 'handoff', inspectedRunId: 'branch-run' } as const,
    { kind: 'sideChat', runId: 'root-run' } as const,
    { kind: 'diff' } as const,
  ])('fails closed for a pending $kind controller instead of flashing Workspace', (detail) => {
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <RightPanel
          runStatus="idle"
          commandLogs={[]}
          isOpen
          onHide={vi.fn()}
          detail={detail}
          onCloseDetail={vi.fn()}
        />
      </LanguageProvider>,
    );

    expect(html).toContain(`data-workspace-detail-pending="${detail.kind}"`);
    expect(html).not.toContain('g2-workspace-panel__tabs');
  });
});
