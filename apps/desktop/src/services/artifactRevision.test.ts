import { describe, expect, it } from 'vitest';

import {
  initialArtifactRevisionState,
  reduceArtifactRevision,
  revisionProgressLabel,
  shouldRefreshMuseumForArtifactActivity,
  shouldPresentRevisionResult,
} from './artifactRevision';

describe('artifact revision state', () => {
  it('keeps the draft while a failed task returns to the editor', () => {
    const editing = reduceArtifactRevision(
      initialArtifactRevisionState,
      { type: 'open' },
    );
    const drafted = reduceArtifactRevision(
      editing,
      { type: 'draft_changed', draft: '改成冷灰蓝' },
    );
    const running = reduceArtifactRevision(drafted, { type: 'started' });
    const failed = reduceArtifactRevision(
      running,
      { type: 'failed', message: '生成失败' },
    );

    expect(failed.phase).toBe('error');
    expect(failed.panelOpen).toBe(true);
    expect(failed.draft).toBe('改成冷灰蓝');
    expect(failed.error).toBe('生成失败');
  });

  it('reports understanding before content and character progress after content', () => {
    expect(revisionProgressLabel(0)).toBe('正在理解修改意见…');
    expect(revisionProgressLabel(437)).toBe('正在生成新网页 · 已生成 437 字');
  });

  it('records the independent artifact while loading its preview', () => {
    const state = reduceArtifactRevision(
      { ...initialArtifactRevisionState, phase: 'generating' },
      {
        type: 'generated',
        artifact: {
          id: 'new',
          title: '原网页 · 修改版',
          created_at: '2026-07-30T12:00:00',
          mode: 'note',
          path: 'wsartifacts/new.html',
        },
      },
    );

    expect(state.phase).toBe('loading_result');
    expect(state.result?.id).toBe('new');
  });

  it('does not move progress backwards and reset clears preview state', () => {
    const progressed = reduceArtifactRevision(
      {
        ...initialArtifactRevisionState,
        phase: 'generating',
        chars: 500,
        draft: '保留这个意见',
      },
      { type: 'progress', chars: 300 },
    );

    expect(progressed.chars).toBe(500);
    expect(reduceArtifactRevision(progressed, { type: 'reset' }))
      .toEqual(initialArtifactRevisionState);
  });

  it('cancel closes the panel without starting a task', () => {
    const state = reduceArtifactRevision(
      {
        ...initialArtifactRevisionState,
        phase: 'editing',
        panelOpen: true,
        draft: '还没有提交',
      },
      { type: 'cancel' },
    );

    expect(state.phase).toBe('idle');
    expect(state.panelOpen).toBe(false);
    expect(state.draft).toBe('还没有提交');
  });

  it('only presents a completed result while its source preview remains open', () => {
    expect(shouldPresentRevisionResult(
      'wsartifacts/original.html',
      'wsartifacts/original.html',
    )).toBe(true);
    expect(shouldPresentRevisionResult(
      'wsartifacts/original.html',
      'wsartifacts/other.html',
    )).toBe(false);
    expect(shouldPresentRevisionResult(
      'wsartifacts/original.html',
      null,
    )).toBe(false);
  });

  it('refreshes the museum for a newly observed completed background task', () => {
    expect(shouldRefreshMuseumForArtifactActivity(
      null,
      {
        running: 0,
        latest_status: 'done',
        latest_updated_at: '2026-07-30T09:01:16.181247+00:00',
        latest_message: null,
      },
    )).toBe(true);
    expect(shouldRefreshMuseumForArtifactActivity(
      '2026-07-30T09:01:16.181247+00:00',
      {
        running: 0,
        latest_status: 'done',
        latest_updated_at: '2026-07-30T09:01:16.181247+00:00',
        latest_message: null,
      },
    )).toBe(false);
  });

  it('does not refresh the museum for running or failed background tasks', () => {
    expect(shouldRefreshMuseumForArtifactActivity(
      null,
      {
        running: 1,
        latest_status: 'generating',
        latest_updated_at: '2026-07-30T09:00:00+00:00',
        latest_message: null,
      },
    )).toBe(false);
    expect(shouldRefreshMuseumForArtifactActivity(
      null,
      {
        running: 0,
        latest_status: 'error',
        latest_updated_at: '2026-07-30T09:01:16.181247+00:00',
        latest_message: '生成失败',
      },
    )).toBe(false);
  });
});
