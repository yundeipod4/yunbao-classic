import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const header = readFileSync(new URL('./Header.tsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
const sidebar = readFileSync(new URL('../sidebar.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

describe('active direct-dist Header session menu', () => {
  it('keeps session actions in the header and product destinations in the panel', () => {
    expect(header).toContain('export interface HeaderSessionActions');
    for (const label of [
      '复制对话为 Markdown',
      '复制最后完整回复',
      '复制 Session ID',
      '置顶',
      '重命名',
      '分叉会话',
      '导出对话为 Markdown',
      '归档会话',
      '取消归档',
    ]) {
      expect(header).toContain(label);
    }
    expect(header).not.toContain('data-menu-section="yunbao-extensions"');
    expect(header).not.toContain('onToggleSidePanel');
    const launcher = readFileSync(new URL('./WorkspacePanelLauncher.tsx', import.meta.url), 'utf8');
    for (const id of ['side-chat', 'comments', 'task-notes', 'handoff']) {
      expect(launcher).toContain(`id: '${id}'`);
    }
    expect(header).toContain('<G2MenuItem');
    expect(header).toContain('<G2MenuSeparator');
  });

  it('adapts actions to the canonical App projection and keeps pinning visible in Sidebar', () => {
    expect(app).toContain('sessionActions={{');
    expect(app).toContain('chatFeedProjection.canonicalTurns');
    expect(app).toContain('handleForkSession()');
    expect(app).toContain('handleArchiveSession(sessionRunId, true)');
    expect(sidebar).toContain('pinnedSessionIds');
    expect(sidebar).toContain('is-pinned');
  });

  it('ports the Dist measured fixed menu placement', () => {
    expect(header).toContain('const headerMenuTriggerRef = useRef<HTMLButtonElement>(null);');
    expect(header).toContain('const headerMenuSurfaceRef = useRef<HTMLDivElement>(null);');
    expect(header).toContain('headerMenuSurfaceRef.current?.offsetWidth ?? 0');
    expect(header).toContain('headerMenuSurfaceRef.current?.offsetHeight ?? 0');
    expect(header).toContain("'--g2-header-menu-top'");
    expect(header).toContain("'--g2-header-menu-left'");
    expect(header).toContain("'--g2-header-menu-origin'");
    expect(header).not.toContain('transformOrigin: headerMenuPosition.transformOrigin');
    expect(css).toMatch(/\.yunbao-header-menu\s*\{[^}]*position:\s*fixed;[^}]*top:\s*var\(--g2-header-menu-top\);[^}]*left:\s*var\(--g2-header-menu-left\);/su);
    expect(css).toMatch(/\.yunbao-header-menu\s*\{[^}]*transform-origin:\s*var\(--g2-header-menu-origin\);/su);
    expect(css).not.toMatch(/\.yunbao-header-menu\s*\{[^}]*position:\s*absolute/su);
  });
});
