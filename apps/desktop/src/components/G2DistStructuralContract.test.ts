import { readFileSync } from 'node:fs';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_JS } from '../testSupport/g2LiveDistTestReference';
import directDistPresentationAbi from '../uiContract/directDistPresentationAbi.generated.json';
import { DIRECT_DIST_ICON_SIZES, G2IconGlyph } from './ui/G2IconGlyph';

const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
const header = readFileSync(new URL('./Header.tsx', import.meta.url), 'utf8');
const rightPanel = readFileSync(new URL('./RightPanel.tsx', import.meta.url), 'utf8');
const tabBar = readFileSync(new URL('./WorkspacePanelTabBar.tsx', import.meta.url), 'utf8');
const launcher = readFileSync(new URL('./WorkspacePanelLauncher.tsx', import.meta.url), 'utf8');
const detailContract = readFileSync(new URL('./workspaceDetail.ts', import.meta.url), 'utf8');
const contextPanel = readFileSync(new URL('./CurrentContextPanel.tsx', import.meta.url), 'utf8');
const chatFeed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
const layoutConstants = readFileSync(new URL('../constants/layout.ts', import.meta.url), 'utf8');
const scratch = readFileSync(new URL('./ScratchDiscussionPanel.tsx', import.meta.url), 'utf8');
const sidebar = readFileSync(new URL('../sidebar.tsx', import.meta.url), 'utf8');
const brand = readFileSync(new URL('./ui/YunbaoBrandMark.tsx', import.meta.url), 'utf8');
const icons = readFileSync(new URL('./ui/G2IconGlyph.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const chatTokens = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');

describe('latest dist-web structural contract', () => {
  it('keeps the compiled ChatHeader order and one right-panel opener', () => {
    const chatHeaderStart = G2_LIVE_DIST_JS.indexOf('__name:"ChatHeader"');
    const viewTogglesStart = G2_LIVE_DIST_JS.indexOf('__name:"ViewToggles"');
    const distBreadcrumb = G2_LIVE_DIST_JS.indexOf('class:"ch-id"');
    const distOverflow = G2_LIVE_DIST_JS.indexOf('"ch-act-more"', chatHeaderStart);
    const distSpacer = G2_LIVE_DIST_JS.indexOf('class:"ch-spacer"');
    const distPanel = G2_LIVE_DIST_JS.indexOf('class:"ch-panel"', viewTogglesStart - 80);
    const breadcrumb = header.indexOf('className="yunbao-chat-breadcrumb"');
    const overflow = header.indexOf('className="yunbao-chat-header__menu-host"');
    const spacer = header.indexOf('className="yunbao-chat-header__spacer"');
    const panel = header.indexOf('data-testid="header-panel-trigger"');

    expect(distBreadcrumb).toBeGreaterThanOrEqual(0);
    expect(distOverflow).toBeGreaterThan(distBreadcrumb);
    expect(distSpacer).toBeGreaterThan(distOverflow);
    expect(distPanel).toBeGreaterThanOrEqual(0);
    expect(G2_LIVE_DIST_JS.slice(viewTogglesStart, chatHeaderStart)).toContain('name:"panel-expand-right"');
    expect(directDistPresentationAbi.css.rules).toContainEqual(expect.objectContaining({
      selector: '.chat-header',
      declarations: expect.objectContaining({
        gap: '14px',
        height: 'var(--panel-head-h, 48px)',
        padding: '0 16px',
      }),
    }));
    expect(breadcrumb).toBeGreaterThanOrEqual(0);
    expect(overflow).toBeGreaterThan(breadcrumb);
    expect(spacer).toBeGreaterThan(overflow);
    expect(panel).toBeGreaterThan(spacer);
    expect(header).toContain('panelOpen: boolean;');
    expect(header).toContain('onOpenPanel: () => void;');
    expect(header).toContain('<G2IconGlyph name="right-panel-expand" size={14}');
    expect(app).toContain('panelOpen={layoutRightPanelOpen}');
    expect(app).toContain('onOpenPanel={workspacePanel.showPanel}');
    expect(app).not.toMatch(/rightPanelBeforeDetailRef|workspaceDetailRef|setWorkspaceDetail|setRightPanelOpen/u);
    expect(rightPanel).not.toMatch(/detailExpanded|setDetailExpanded|setIsOpen/u);
  });

  it('uses one compiled PanelTabs track with a centered launcher for every product surface', () => {
    expect(G2_LIVE_DIST_JS).toContain('__name:"PanelTabBar"');
    expect(G2_LIVE_DIST_JS).toContain('__name:"PanelLauncher"');
    expect(G2_LIVE_DIST_CSS).toMatch(/\.panel-tab-bar\[[^\]]+\]\{[^}]*height:var\(--panel-head-h\)[^}]*padding:0 var\(--space-4\) 0 var\(--space-2\)/u);
    expect(G2_LIVE_DIST_CSS).toMatch(/\.pl\[[^\]]+\]\{[^}]*justify-content:center[^}]*gap:var\(--space-3\)[^}]*width:min\(var\(--panel-launcher-w\),100%\)/u);
    expect(rightPanel).toContain("import { WorkspacePanelLauncher } from './WorkspacePanelLauncher';");
    expect(rightPanel).not.toContain("import { PanelHeader } from './ui/PanelHeader';");
    expect(rightPanel).not.toContain("import { Tabs } from './ui/Tabs';");
    expect(rightPanel).toContain('<WorkspacePanelTabBar');
    expect(rightPanel).toContain('<WorkspacePanelLauncher');
    expect(tabBar).toContain('detail: WorkspaceDetailTarget | null;');
    expect(tabBar).toContain('detail ? detailPresentation(detail, t) : null');
    expect(css).toMatch(/\.g2-workspace-panel-launcher\s*\{[^}]*justify-content:\s*center;[^}]*gap:\s*12px;[^}]*height:\s*100%;[^}]*width:\s*min\(288px, 100%\);[^}]*margin-inline:\s*auto;/su);

    for (const kind of [
      "kind: 'overview'",
      "kind: 'files'",
      "kind: 'output'",
      "kind: 'diff'",
      "kind: 'sideChat'",
      "kind: 'annotations'",
      "kind: 'currentContext'",
      "kind: 'handoff'",
    ]) {
      expect(rightPanel + chatFeed + launcher + detailContract + app).toContain(kind);
    }
  });

  it('keeps SideChat on the compiled body-and-overlay-composer mechanism', () => {
    expect(G2_LIVE_DIST_JS).toContain('__name:"SideChatPanel"');
    expect(G2_LIVE_DIST_JS).toContain('new ResizeObserver');
    expect(G2_LIVE_DIST_JS).toContain('conversation.requesting');
    expect(G2_LIVE_DIST_CSS).toMatch(/\.sc\[[^\]]+\]\{[^}]*position:relative/u);
    expect(G2_LIVE_DIST_CSS).toMatch(/\.sc-composer\[[^\]]+\]\{[^}]*position:absolute[^}]*bottom:0/u);
    expect(scratch).toContain('new ResizeObserver(updateComposerHeight)');
    expect(scratch).toContain("paddingBottom: `${composerHeight}px`");
    expect(scratch).not.toContain('className="sc-footer"');
  });

  it('projects current context into the right panel instead of retaining a Dialog owner', () => {
    expect(contextPanel).not.toContain("import { Dialog } from './ui/Dialog';");
    expect(contextPanel).not.toContain('<Dialog');
    expect(chatFeed).toContain('getCurrentContextSnapshot(): CurrentConversationContextSnapshot;');
    expect(chatFeed).not.toContain('const [currentContextSnapshot, setCurrentContextSnapshot]');
    expect(chatFeed).not.toContain('<CurrentContextPanel');
    expect(rightPanel).toMatch(/detail\??\.kind === 'currentContext'/u);
  });

  it('keeps panel layout synchronous while scroll anchoring owns only a bounded settle window', () => {
    expect(css).not.toMatch(/\.g2-workspace-panel\s*\{[^}]*transition:\s*width/su);
    // The expert directory opts into the published reveal; task/history readers
    // keep their established geometry and anchoring behavior.
    expect(G2_LIVE_DIST_CSS).toMatch(/\.global-preview\.sliding\[[^\]]+\]\{transition:width var\(--duration-slow\) var\(--ease-in-out\)\}/u);
    expect(css).toMatch(/\.g2-workspace-panel:has\(\.g2-expert-definition\)\s*\{[^}]*transition:\s*width var\(--duration-slow\) var\(--yunbao-ease-standard\);/su);
    expect(layoutConstants).toContain('CHAT_LAYOUT_ANCHOR_SETTLE_MS');
    expect(layoutConstants).not.toContain('WORKBENCH_LAYOUT_TRANSITION_MS');
    expect(layoutConstants).not.toContain('width motion');
    expect(chatFeed).toContain('beginLayoutAnchorLock(CHAT_LAYOUT_ANCHOR_SETTLE_MS, true)');
  });

  it('keeps the compiled macOS sidebar toggle as the sole resident owner', () => {
    expect(app).toMatch(/hostOs === 'macos'\s*\|\|\s*!layoutSidebarOpen/u);
    expect(app).not.toContain('className="g2-new-chat-btn"');
    expect(app).not.toContain('data-testid="collapsed-sidebar-new-chat"');
    expect(sidebar).toMatch(/isWindows\s*&&\s*isOpenState\s*&&\s*edgeToggleVisible/u);
    expect(css).toMatch(/\[data-platform='macos'\] \.g2-sidebar-toggle-btn\s*\{[^}]*left:\s*72px;/su);
    expect(chatTokens).toMatch(/\.yunbao-g2-sidebar-shell\.is-macos \.yunbao-g2-sidebar-brand\s*\{[^}]*display:\s*none;/su);
  });

  it('uses CSS Working while retaining the independent Yunbao brand mascot', () => {
    expect(directDistPresentationAbi.javascript.workingIndicator).toMatchObject({
      component: 'WorkingIndicator', implementation: 'css-face', width: '24px', height: '16.125px',
    });
    expect(brand).toContain('export function YunbaoHomePeek()');
    expect(brand).toContain('<YunbaoBrandMark ');
    expect(brand).not.toContain('<canvas');
    expect(css).not.toMatch(/\.mascot-(?:host|canvas|fallback)/u);
  });

  it('uses the compiled 28px send glyph override and keeps the Yunbao voice extension subordinate', () => {
    expect(DIRECT_DIST_ICON_SIZES).toEqual({ small: 14, medium: 16, large: 20 });
    expect(G2_LIVE_DIST_JS).toContain('name:"send",size:"sm"');
    expect(G2_LIVE_DIST_CSS).toContain('--composer-send-icon-size: 28px');
    expect(G2_LIVE_DIST_CSS).toMatch(/\.send svg\[[^\]]+\]\{[^}]*width:var\(--composer-send-icon-size\);height:var\(--composer-send-icon-size\)/u);
    const sendContract = directDistPresentationAbi.javascript.iconRegistry.send;
    const sendMarkup = renderToStaticMarkup(createElement(G2IconGlyph, { name: 'send', size: 28 }));
    expect(sendMarkup).toContain('data-icon-glyph="arrow-up"');
    expect(sendMarkup).toContain('data-g2-icon-name="send"');
    expect(sendMarkup).toContain('width="28"');
    expect(sendContract).not.toHaveProperty('body');
    expect(directDistPresentationAbi.javascript.iconRegistry).toHaveProperty('right-panel-expand');
    expect(directDistPresentationAbi.javascript.iconRegistry).toHaveProperty('right-panel');
    expect(icons).toContain('directDistPresentationAbi.javascript.iconRegistry');
    expect(css).toMatch(/\.g2-composer-action\.is-send\s*>\s*\.yunbao-icon\s*\{[^}]*width:\s*28px;[^}]*height:\s*28px;/su);
    expect(css).toMatch(/\.g2-composer-action\.is-voice\s*>\s*\.yunbao-icon\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px;/su);
    expect(css).not.toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.g2-composer-action\s*\{[^}]*width:\s*36px;/u);
  });
});
