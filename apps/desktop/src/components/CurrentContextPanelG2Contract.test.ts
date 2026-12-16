import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const indicator = readFileSync(new URL('./chat/ChatContextIndicator.tsx', import.meta.url), 'utf8');
const panel = readFileSync(new URL('./CurrentContextPanel.tsx', import.meta.url), 'utf8');
const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
const header = readFileSync(new URL('./Header.tsx', import.meta.url), 'utf8');
const rightPanel = readFileSync(new URL('./RightPanel.tsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

describe('fixed G2 context presentation', () => {
  it('keeps the ring read-only without a task and exposes the approved task-record action', () => {
    expect(indicator).toContain('role="img"');
    expect(indicator).toContain('tabIndex={0}');
    expect(indicator).toContain('<button');
    expect(indicator).toContain('onClick={onOpenTaskNotes}');
    expect(indicator).not.toContain('handoffAvailable');
  });

  it('projects Yunbao context inspection through the existing right-panel selector', () => {
    const launcher = readFileSync(new URL('./WorkspacePanelLauncher.tsx', import.meta.url), 'utf8');
    expect(header).not.toContain('onOpenCurrentContext');
    expect(launcher).toContain("id: 'task-notes'");
    expect(app).toContain('onOpenTaskNotes={taskNotesAvailable ? handleOpenTaskNotes : undefined}');
    expect(header).not.toContain('yunbao:open-current-context');
    expect(feed).toContain('getCurrentContextSnapshot(): CurrentConversationContextSnapshot;');
    expect(app).toContain("openWorkspaceDetail({ kind: 'taskNotes', runId: sessionRunId, view });");
    expect(launcher).toContain('action: onOpenTaskNotes');
  });

  it('uses the one G2 right-panel host instead of a Dialog or second overlay', () => {
    expect(panel).not.toContain("import { Dialog } from './ui/Dialog';");
    expect(panel).not.toContain('<Dialog');
    expect(rightPanel).toMatch(/detail\??\.kind === 'currentContext'/u);
    expect(rightPanel.match(/<TaskNotesDetail\b/gu)).toHaveLength(1);
    expect(rightPanel).toContain('key={recordRunId}');
    expect(rightPanel).toContain('hidden={!recordActive}');
    expect(rightPanel).toContain('active={recordActive}');
    expect(rightPanel).toContain('isOpen && Boolean(taskNotesDetail) && recordRunId === sessionRunId');
    expect(app).toContain('taskNotesRunId={taskNotesAvailable ? sessionRunId : undefined}');
    expect(panel).not.toContain('fixed inset-0');
    expect(panel).not.toContain('backdrop-blur');
    expect(panel).not.toContain('rounded-[');
    expect(panel).not.toContain('shadow-[');
    expect(feed).not.toContain('<CurrentContextPanel');

    expect(css).toMatch(/\.g2-current-context\s*\{[^}]*height:\s*100%;[^}]*overflow-y:\s*auto;/su);
    expect(css).toMatch(/\.g2-current-context-message\s*\{[^}]*border:\s*1px solid var\(--yunbao-g2-line\)[^}]*border-radius:\s*var\(--yunbao-g2-radius-lg\)/su);
  });
});
