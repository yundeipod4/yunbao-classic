import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { LanguageProvider } from './LanguageContext';
import { Sidebar } from '../sidebar';

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    get length() { return storage.size; },
    clear: () => storage.clear(),
    getItem: (key: string) => storage.get(key) ?? null,
    key: (index: number) => [...storage.keys()][index] ?? null,
    removeItem: (key: string) => storage.delete(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  } satisfies Storage,
});

function renderSidebar(): string {
  return renderToStaticMarkup(
    <LanguageProvider>
      <Sidebar
        currentView="chat"
        setView={() => undefined}
        folders={[]}
        setFolders={() => undefined}
        activeFlow=""
        setActiveFlow={() => undefined}
        onNewChat={() => undefined}
        isOpenState
        width={270}
      />
    </LanguageProvider>,
  );
}

describe('workstation shell UI contract', () => {
  it('routes the active sidebar directly through the semantic Yunbao icon owner', () => {
    const source = readFileSync(new URL('../sidebar.tsx', import.meta.url), 'utf8');

    expect(source).toContain("import { YunbaoIcon } from './components/ui/YunbaoIcon';");
    expect(source).not.toContain('LegacyIcon');
  });

  it('renders every primary product destination with the same navigation typography role', () => {
    const html = renderSidebar();
    const destinations = [
      'nav-new-chat',
      'nav-agents',
      'nav-workflows',
      'nav-museum',
      'nav-cloudmap',
      'nav-notes',
      'nav-experts',
    ];

    for (const testId of destinations) {
      const start = html.indexOf(`data-testid="${testId}"`);
      const end = html.indexOf('</button>', start);
      const button = html.slice(start, end);
      expect(start, `${testId} must render`).toBeGreaterThanOrEqual(0);
      expect(button, `${testId} must consume the shared primary navigation style`)
        .toContain('yunbao-g2-sidebar-nav-row');
      expect(button).toContain('class="yunbao-g2-sidebar-nav-label"');
    }
  });

  it('distinguishes expert roles from execution agents with existing navigation glyphs', () => {
    const html = renderSidebar();
    const icons = ['nav-agents', 'nav-experts'].map((id) => {
      const start = html.indexOf(`data-testid="${id}"`);
      const button = html.slice(start, html.indexOf('</button>', start));
      expect(button).toContain('data-icon-role="navigation"');
      expect(button).toContain('data-icon-source="lucide"');
      return button.match(/data-g2-icon-name="([^"]+)"/u)?.[1];
    });
    expect(icons).toEqual(['robot', 'user']);
  });

  it('routes runtime choices through the Composer instead of a second shell footer', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const composer = readFileSync(new URL('./ChatInputBar.tsx', import.meta.url), 'utf8');

    expect(app).not.toContain('yunbao-app-footer');
    expect(app).not.toContain('FooterMenu');
    expect(composer).toContain('<ComposerRuntimeControls contract={runtimeControls} />');
  });

  it('uses the fixed G2 breadcrumb plus one overflow owner instead of segmented top controls', () => {
    const source = readFileSync(new URL('./Header.tsx', import.meta.url), 'utf8');
    const layout = readFileSync(new URL('../constants/layout.ts', import.meta.url), 'utf8');
    const responsiveLayout = readFileSync(
      new URL('../services/responsiveWorkbenchLayout.ts', import.meta.url),
      'utf8',
    );
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(source).toContain('data-header-layout="g2-breadcrumb-overflow"');
    expect(source).toContain('data-testid="header-overflow-trigger"');
    expect(source).toContain("from './ui/WindowChrome'");
    expect(source).toContain('<WindowChrome');
    expect(source).toContain("from './ui/IconButton'");
    expect(source).toContain("from './ui/G2Menu'");
    expect(source).toContain('<G2Menu');
    expect(source).toContain('<G2MenuItem');
    expect(source).toContain('<G2MenuSeparator');
    expect(source).not.toContain('HEADER_MENU_ITEM_CLASS');
    expect(source).not.toContain('data-testid="workspace-view-toggle"');
    expect(source).not.toContain('yunbao-chat-header-tool');
    expect(layout).toContain('APP_HEADER_HEIGHT_PX = 48');
    expect(layout).not.toContain('SIDEBAR_EXPANDED_WIDTH_PX');
    expect(responsiveLayout).toContain('WORKBENCH_SIDEBAR_DEFAULT_PX = 270');
    expect(css).toContain('--yunbao-window-chrome-height: 48px');
    expect(css).toMatch(/\.yunbao-window-chrome\s*\{[^}]*border-bottom:\s*\.5px solid var\(--yunbao-g2-line\)/s);
    expect(css).toMatch(/\.yunbao-chat-header\s*\{[^}]*(?:position:\s*relative;)?[^}]*\}/s);
    expect(css.match(/\.yunbao-chat-header\s*\{[^}]*\}/s)?.[0] ?? '')
      .not.toMatch(/height:|padding:|border-bottom:|background:/u);
    expect(css).toMatch(/\.yunbao-chat-breadcrumb\s*\{[^}]*max-width:\s*46%/s);
    expect(css).not.toContain('max-width: min(62vw, 520px)');
    expect(css).not.toContain('.yunbao-chat-header .ui-icon-button {');
    expect(css).not.toContain('.yunbao-header-menu-item');
    expect(css).toMatch(/\.ui-icon-button--md\s*\{[^}]*width:\s*32px;[^}]*height:\s*32px;/s);
  });

  it('passes header controls through App props instead of a second window-event state bus', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const source = readFileSync(new URL('./Header.tsx', import.meta.url), 'utf8');
    const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const retiredEvents = [
      'yunbao:workspace-view-controls',
      'yunbao:set-workspace-view',
      'yunbao:side-panel-state',
      'yunbao:open-scratch-discussion',
      'yunbao:open-annotations',
      'yunbao:close-side-panels',
      'yunbao:open-current-context',
    ];

    for (const eventName of retiredEvents) {
      expect(app).not.toContain(eventName);
      expect(source).not.toContain(eventName);
      expect(feed).not.toContain(eventName);
    }
    expect(source).not.toContain('sidePanelMode');
    expect(source).not.toContain('onToggleSidePanel');
    expect(source).not.toContain('onOpenCurrentContext');
    expect(app).toContain('onOpenPanel={workspacePanel.showPanel}');
    expect(app).toContain('onOpenAnnotations={handleOpenAnnotations}');
    expect(app).toContain('onOpenTaskNotes={taskNotesAvailable ? handleOpenTaskNotes : undefined}');
    expect(source).not.toContain('WorkspaceViewControls');
    expect(feed).not.toContain('WorkspaceViewControls');
    expect(app).not.toContain('setWorkspaceViewControls');
  });

  it('keeps one fixed-G2 sidebar geometry and semantic style owner', () => {
    const source = readFileSync(new URL('../sidebar.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');

    expect(source).toContain('className={`yunbao-g2-sidebar-shell');
    expect(source).toContain('className="yunbao-g2-sidebar-content"');
    expect(source).toContain('className="yunbao-g2-sidebar-chrome"');
    expect(source).toContain('className="yunbao-g2-sidebar-brand"');
    expect(source).toContain('className="yunbao-g2-sidebar-chrome-tail"');
    expect(source).toContain('className="yunbao-g2-sidebar-collapse"');
    expect(source).toContain('className="yunbao-g2-sidebar-primary-nav"');
    expect(source).toContain('className="yunbao-g2-sidebar-section"');
    expect(source).toContain('<SidebarSearchDialog');
    expect(source).toContain('<SidebarViewMenu');
    expect(source).not.toContain('className="yunbao-g2-sidebar-filter"');
    expect(source).toContain('className="yunbao-g2-sidebar-scroll"');
    expect(source).toContain('className="yunbao-g2-sidebar-group-row"');
    expect(source).toContain('className="yunbao-g2-sidebar-session-title"');
    expect(source).not.toContain('bg-[var(--yunbao-g2-sidebar-bg)]');
    expect(source).not.toContain('rounded-lg border border-outline-variant/60 bg-surface-bright');

    expect(css).toMatch(/\.yunbao-g2-sidebar-shell\s*\{[^}]*--yunbao-sidebar-inset:\s*8px[^}]*--yunbao-sidebar-content-start:\s*16px[^}]*flex-direction:\s*row[^}]*justify-content:\s*flex-end/s);
    expect(css).toMatch(/\.yunbao-g2-sidebar-content\s*\{[^}]*flex-direction:\s*column[^}]*gap:\s*0[^}]*border-right:\s*\.5px solid var\(--yunbao-g2-line\)/s);
    expect(css).toMatch(/\.yunbao-g2-sidebar-chrome\s*\{[^}]*min-height:\s*50px[^}]*padding:\s*12px[^}]*justify-content:\s*space-between/s);
    expect(css).toMatch(/\.yunbao-g2-sidebar-nav-row,\s*\.yunbao-g2-sidebar-row\s*\{[^}]*padding:\s*8px[^}]*border:\s*0[^}]*border-radius:\s*var\(--yunbao-g2-radius-sm\)[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-nav-primary-size\)\/var\(--yunbao-g2-leading-tight\) var\(--yunbao-font-ui\)/s);
    expect(css).not.toContain('.yunbao-g2-sidebar-filter');
    expect(css).toMatch(/\.yunbao-g2-sidebar-group-row\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-nav-primary-size\)\/var\(--yunbao-g2-leading-tight\) var\(--yunbao-font-ui\)/s);
    // Resolved sidebar text roles are compared against the actual 2.1.1
    // WorkspaceGroup / SessionRow in g2-component-reference.spec.ts.
    expect(css).toMatch(/\.yunbao-g2-sidebar-session-title\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-session\) var\(--yunbao-nav-primary-size\)\/var\(--yunbao-g2-leading-tight\) var\(--yunbao-font-ui\)/s);
    expect(css).toMatch(/\.yunbao-g2-sidebar-session-time\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-timestamp\) var\(--yunbao-product-text-meta\)\/var\(--yunbao-g2-leading-tight\) var\(--yunbao-font-ui\)/s);
    expect(css).toMatch(/\.yunbao-g2-sidebar-settings-label\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-product-text-meta\)\/var\(--yunbao-g2-leading-tight\) var\(--yunbao-font-ui\)/s);
  });

  it('keeps shell entry, header chrome and sidebar popovers on named fixed-G2 owners', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const header = readFileSync(new URL('./Header.tsx', import.meta.url), 'utf8');
    const sidebar = readFileSync(new URL('../sidebar.tsx', import.meta.url), 'utf8');
    const appCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const sidebarCss = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');

    expect(app).toContain("from './components/ui/G2Spinner'");
    expect(app).toContain('className="g2-app-root"');
    expect(app).toContain("className={`g2-app-loading${branded ? ' g2-app-startup' : ''}`}");
    expect(app).toContain('className="g2-app-workflow-host"');
    expect(app).toContain('className="g2-app-chat-host"');
    expect(app).toContain('className="g2-app-error"');
    expect(app).not.toContain('className="h-screen');
    expect(app).not.toContain('className="relative h-screen');
    expect(app).not.toContain('className="relative flex min-h-0 min-w-0 flex-1');
    expect(app).not.toContain('className="flex flex-1 items-center justify-center');
    expect(app).not.toContain('className="relative flex-1 min-w-0 min-h-0');
    expect(app).not.toContain('animate-pulse');
    expect(app).not.toContain('g2-dialog__message select-text');
    expect(appCss).toMatch(/\.g2-app-root\s*\{[^}]*height:\s*100dvh[^}]*font-family:\s*var\(--yunbao-font-ui\)/s);
    expect(appCss).toMatch(/\.g2-app-loading,\s*\.g2-app-error\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*justify-content:\s*center/s);
    expect(appCss).toMatch(/\.g2-app-error\s*\{[^}]*text-align:\s*center/s);

    expect(header).toContain('className="yunbao-chat-header"');
    expect(header).not.toContain('yunbao-chat-header__drag-layer');
    expect(header).toContain('onPointerDown={startWindowDrag}');
    expect(header).toContain('className="yunbao-chat-header__spacer"');
    expect(header).toContain('className="yunbao-chat-header__menu-host"');
    expect(header).not.toContain('select-none');
    expect(header).not.toContain('absolute inset-0 z-0 cursor-default');
    expect(header).not.toContain('relative z-10');

    expect(sidebar).toContain('className="yunbao-g2-sidebar-submenu-host"');
    expect(sidebar).toContain('className="yunbao-g2-sidebar-submenu-trigger"');
    expect(sidebar).toContain('className="yunbao-g2-sidebar-submenu-label"');
    expect(sidebar).not.toContain('yunbao-g2-sidebar-scroll sidebar-scroll');
    expect(sidebar).not.toContain('group/submenu');
    expect(sidebar).not.toContain('group-hover/submenu');
    expect(sidebar).not.toContain('justify-between');
    expect(sidebar).not.toContain('text-on-surface-variant');
    expect(sidebar).toContain("import { createPortal } from 'react-dom'");
    expect(sidebar).toContain('{contextMenu ? createPortal(');
    expect(sidebar).toContain('document.body,');
    expect(sidebarCss).toMatch(/\.yunbao-g2-sidebar-context-menu\s*\{[^}]*position:\s*fixed/s);
    expect(sidebar).toContain('aria-expanded={submenuOpen}');
    expect(sidebar).toContain('{submenuOpen ? <G2Menu');
    expect(sidebar).toContain('positionG2AnchoredMenu(point,');
    expect(sidebarCss).not.toMatch(/\.yunbao-g2-sidebar-submenu-host:hover\s+\.yunbao-g2-sidebar-submenu/s);
  });
});
