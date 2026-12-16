import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { initialArtifactRevisionState } from '../services/artifactRevision';
import { ArtifactRevisionPanel } from './ArtifactRevisionPanel';

const handlers = {
  onDraftChange: vi.fn(),
  onCancel: vi.fn(),
  onSubmit: vi.fn(),
};

describe('ArtifactRevisionPanel', () => {
  it('renders a focused natural-language editor with a disabled empty submit', () => {
    const html = renderToStaticMarkup(createElement(ArtifactRevisionPanel, {
      ...handlers,
      state: {
        ...initialArtifactRevisionState,
        phase: 'editing',
        panelOpen: true,
      },
    }));

    expect(html).toContain('想怎样修改这个网页？');
    expect(html).toContain('生成新网页');
    expect(html).toContain('disabled');
    expect(html).toContain('把配色改为冷灰蓝');
    expect(html).toContain('artifact-revision-panel yunbao-g2-popover');
    expect(html).toContain('yunbao-g2-textarea');
    expect(html).toContain('ui-button--secondary');
    expect(html).toContain('ui-button--primary');
  });

  it('shows compact character progress without replacing it with the editor', () => {
    const html = renderToStaticMarkup(createElement(ArtifactRevisionPanel, {
      ...handlers,
      state: {
        ...initialArtifactRevisionState,
        phase: 'generating',
        chars: 437,
        draft: '调整配色',
      },
    }));

    expect(html).toContain('正在生成新网页 · 已生成 437 字');
    expect(html).not.toContain('<textarea');
  });

  it('restores the draft and retry action after a failure', () => {
    const html = renderToStaticMarkup(createElement(ArtifactRevisionPanel, {
      ...handlers,
      state: {
        ...initialArtifactRevisionState,
        phase: 'error',
        panelOpen: true,
        draft: '调整配色',
        error: '原网页已不存在，无法继续修改',
      },
    }));

    expect(html).toContain('调整配色');
    expect(html).toContain('原网页已不存在，无法继续修改');
    expect(html).toContain('重新生成');
  });
});
