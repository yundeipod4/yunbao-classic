import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

describe('fixed G2 side-chat detail ownership', () => {
  it('uses the fixed G2 panel body instead of a draggable portal', () => {
    const panel = source('../ScratchDiscussionPanel.tsx');

    expect(panel).toContain('<PanelHeader');
    expect(panel).toContain('className="sc"');
    expect(panel).toContain('className="sc-body"');
    expect(panel).toContain('className="sc-composer"');
    expect(panel).toContain('className="sc-input"');
    expect(panel).toContain('className="sc-send"');
    expect(panel).toContain('new ResizeObserver(updateComposerHeight)');
    expect(panel).not.toContain('className="sc-footer"');
    expect(panel).not.toContain('FloatingToolPanel');
  });

  it('keeps state at App level and mounts only through the shared detail host', () => {
    const app = source('../../App.tsx');
    const feed = source('../ChatFeed.tsx');
    const rightPanel = source('../RightPanel.tsx');

    expect(app).toContain('useScratchDiscussionController');
    expect(app).toContain("openWorkspaceDetail({ kind: 'sideChat'");
    expect(app).toContain('onOpenSideChat={handleOpenSideChat}');
    expect(rightPanel).toContain("detail.kind === 'sideChat'");
    expect(rightPanel).toContain('<ScratchDiscussionPanel');
    expect(feed).not.toContain('createPortal(\n        <ScratchDiscussionPanel');
    expect(feed).not.toContain('const [scratchOpen');
    expect(feed).not.toContain('const [scratchMessages');
  });
});
