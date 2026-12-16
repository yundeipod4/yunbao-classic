import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function source(path: string): string {
  const url = new URL(path, import.meta.url);
  return existsSync(url) ? readFileSync(url, 'utf8') : '';
}

describe('active direct-dist thinking detail ownership', () => {
  it('keeps ThinkingPanel as the shared compaction detail primitive', () => {
    const panel = source('./ThinkingPanel.tsx');

    expect(panel).toContain('export function ThinkingPanel');
    expect(panel).toContain('<PanelHeader');
    expect(panel).toContain('className="tp"');
    expect(panel).toContain('className="tp-body"');
    expect(panel).not.toMatch(/Dialog|Popover|Modal/u);
  });

  it('keeps ordinary thinking inside the direct-dist disclosure instead of a second detail route', () => {
    const structured = source('../ChatMessageStructuredContent.tsx');
    const activity = source('./ActivityRun.tsx');
    const thinking = source('./ThinkingBlock.tsx');
    const workingIdentity = source('../ChatFeedWorkingIdentity.tsx');
    const feed = source('../ChatFeed.tsx');

    expect(thinking).toContain('className="think-head"');
    expect(thinking).toContain('aria-expanded={open}');
    expect(structured).not.toContain('onOpenThinking');
    expect(activity).not.toContain('onOpenThinking');
    expect(workingIdentity).not.toContain('onOpenThinking');
    expect(workingIdentity).not.toContain('ThinkingBlock');
    expect(feed).not.toContain('thinkingDetailBlockId');
    expect(feed).not.toContain('onOpenThinking');
    expect(feed).not.toContain('thinkingDetailTargetForProjection(');
  });

  it('uses RightPanel as the one desktop detail host without a message-thinking occupant', () => {
    const app = source('../../App.tsx');
    const rightPanel = source('../RightPanel.tsx');
    const workspaceDetail = source('../workspaceDetail.ts');

    expect(app).toContain('const workspacePanel = useWorkspacePanelState(false);');
    expect(app).toContain('const workspaceDetail = workspacePanel.state.detail;');
    expect(app).not.toContain('const [workspaceDetail, setWorkspaceDetail]');
    expect(app).not.toContain("workspaceDetail?.kind === 'thinking'");
    expect(app).not.toContain('handleOpenThinkingDetail');
    expect(app).not.toContain('handleThinkingDetailChange');
    expect(app).toContain('const workspaceRightPanel = (');
    expect(app).toContain('detail={workspaceDetail}');
    expect(app).toContain('compactDetail={workspacePanel.state.compact}');
    expect(app).toContain('{workspaceDetail && isNotesWindow ? workspaceRightPanel : null}');
    expect(app).toContain('isOpen={compactWorkspaceDetail ? rightPanelOpen : layoutRightPanelOpen}');
    expect(app.match(/<RightPanel/g)).toHaveLength(1);
    expect(rightPanel).not.toContain("detail.kind === 'thinking'");
    expect(workspaceDetail).not.toContain("kind: 'thinking'");
    expect(rightPanel).toContain("detail.kind === 'compaction'");
    expect(rightPanel).toContain('<ThinkingPanel');
    expect(rightPanel).toContain('is-compact-detail');
  });
});
