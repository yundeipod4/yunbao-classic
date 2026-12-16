import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  resolveChatFrameGeometry,
  resolveDownstreamCueBottom,
} from '../components/chatFeedLayout';
import { deriveWorkbenchChromeLayout } from '../services/responsiveWorkbenchLayout';
import { PRODUCT_SURFACE_MANIFEST } from './productSurfaceManifest';

const VIEWPORTS = [480, 640, 980, 1_440] as const;

describe('responsive Yunbao UI contract', () => {
  it('requires every product domain to pass the four acceptance widths', () => {
    for (const surface of PRODUCT_SURFACE_MANIFEST) {
      expect(surface.responsive, surface.id).toEqual(['480', '640', '980', '1440']);
    }
  });

  it.each(VIEWPORTS)('keeps shell chrome and the shared message frame independent at %dpx', (viewportWidth) => {
    const chrome = deriveWorkbenchChromeLayout({
      viewportWidth,
      mobile: viewportWidth <= 640,
      preferredSidebarOpen: true,
      preferredRightPanelOpen: true,
    });
    const messageCanvasWidth = viewportWidth - chrome.sidebarWidth - chrome.rightPanelWidth;
    const frame = resolveChatFrameGeometry({ canvasWidth: messageCanvasWidth });

    expect(frame.frameLeft).toBeGreaterThanOrEqual(0);
    expect(frame.frameRight).toBeLessThanOrEqual(messageCanvasWidth);
    expect(frame.frameWidth).toBeLessThanOrEqual(760);
  });

  it('keeps one viewport-state owner with the live fixed-G2 mobile breakpoint as the narrow-shell authority', () => {
    const layout = readFileSync(
      new URL('../services/responsiveWorkbenchLayout.ts', import.meta.url),
      'utf8',
    );

    expect(layout).toContain('getCurrentWindow().onResized');
    expect(layout).toContain('document.documentElement.clientWidth');
    expect(layout).toContain("export const WORKBENCH_MOBILE_QUERY = '(max-width: 640px)'");
    expect(layout).not.toContain('899');
    expect(layout).toContain('window.matchMedia(WORKBENCH_MOBILE_QUERY)');
    expect(layout).toContain('const handleResize = () => {');
    expect(layout).toContain('const measuredState = readWorkbenchViewportState(mobileQuery)');
    expect(layout).not.toContain('requestAnimationFrame(updateViewportState)');
    expect(layout).toContain("mobileQuery.addEventListener('change', handleResize)");
    expect(layout).not.toContain("mobileQuery.addEventListener('change', scheduleViewportState)");
    expect(layout).toContain("visualViewport?.addEventListener('resize'");
    expect(layout).toContain('new ResizeObserver');
    expect(layout).toContain('observer.observe(document.documentElement)');
    expect(layout).not.toContain('scheduleWidth(physicalToLogicalViewportWidth(payload.width');
  });

  it('uses the fixed-G2 five-column shell instead of fixed panels plus ChatFeed padding', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const feed = readFileSync(new URL('../components/ChatFeed.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const tokenCss = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');

    expect(app).toContain('className="g2-workbench-grid"');
    expect(app.match(/<ResizeHandle\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(css).toMatch(/\.g2-workbench-grid\s*\{[^}]*grid-template-columns:\s*auto 0 minmax\(0, 1fr\) 0 auto/su);
    expect(tokenCss).toMatch(/\.yunbao-g2-sidebar-shell\s*\{[^}]*position:\s*relative/su);
    expect(css).toMatch(/\.g2-workspace-panel\s*\{[^}]*position:\s*relative/su);
    expect(feed).not.toContain('selectedSidebarWidth');
    expect(feed).not.toContain('rightSidebarWidth');
    expect(feed).not.toContain('resolveChatCanvasInsets');
  });

  it('keeps the fixed-G2 ChatHeader in the conversation column without overlay offsets', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const layout = readFileSync(new URL('../constants/layout.ts', import.meta.url), 'utf8');
    const feed = readFileSync(new URL('../components/ChatFeed.tsx', import.meta.url), 'utf8');
    const header = readFileSync(new URL('../components/Header.tsx', import.meta.url), 'utf8');
    const panel = readFileSync(new URL('../components/RightPanel.tsx', import.meta.url), 'utf8');

    expect(css).toMatch(
      /@media \(max-width: 640px\)\s*\{[\s\S]*?\.yunbao-chat-header\s*\{[^}]*display:\s*none/s,
    );
    expect(header).not.toContain(' fixed right-0 top-0');
    expect(header).not.toContain('style={{ left:');
    expect(layout).not.toContain('CHAT_HEADER_OFFSET_CSS');
    expect(layout).not.toContain('CONTENT_TOP_WITH_BANNER');
    expect(feed).not.toContain('CHAT_HEADER_OFFSET_CSS');
    expect(panel).not.toContain('CONTENT_TOP_WITH_BANNER');
  });

  it('ports the fixed-G2 mobile shell instead of leaving a headerless desktop shell at 480/640', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const mobileSettings = readFileSync(
      new URL('../components/mobile/G2MobileSettingsSheet.tsx', import.meta.url),
      'utf8',
    );
    const layout = readFileSync(
      new URL('../services/responsiveWorkbenchLayout.ts', import.meta.url),
      'utf8',
    );

    expect(app).toContain("from './components/mobile/G2MobileTopBar'");
    expect(app).toContain("from './components/mobile/G2MobileSwitcherSheet'");
    expect(app).toContain("from './components/mobile/G2MobileSettingsSheet'");
    expect(app).toContain('<G2MobileTopBar');
    expect(app).toContain('<G2MobileSwitcherSheet');
    expect(app).toContain('<G2MobileSettingsSheet');
    expect(app).toContain('!isNotesWindow && !mobile ? (');
    expect(app).toContain('data-mobile-shell={mobile || undefined}');

    expect(css).toMatch(
      /\.g2-mobile-topbar\s*\{[^}]*height:\s*calc\(50px \+ var\(--safe-top\)\)/s,
    );
    expect(css).toMatch(/\.g2-mobile-topbar\s*\{[^}]*gap:\s*10px/s);
    expect(css).toMatch(
      /\.g2-mobile-workspace-chip\s*\{[^}]*width:\s*28px[^}]*height:\s*28px/s,
    );
    expect(css).toMatch(
      /@media \(max-width: 640px\)\s*\{[\s\S]*?\.g2-workbench-grid\s*\{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\)/s,
    );
    expect(layout).toContain(
      "export const WORKBENCH_SIDEBAR_COLLAPSED_STORAGE_KEY = 'kimi-web.sidebar-collapsed'",
    );
    expect(mobileSettings).toContain('<span className="g2-mobile-settings-chevron">›</span>');
    expect(mobileSettings).not.toContain('<YunbaoIcon name="chevron_right"');
    expect(css).toMatch(
      /\.g2-mobile-settings-chevron\s*\{[^}]*font-size:\s*17px[^}]*line-height:\s*1/su,
    );
  });

  it('keeps the latest-message cue transparent and exactly 12px above the measured Dock', () => {
    for (const dockHeight of [160, 176, 196, 228, 320]) {
      expect(resolveDownstreamCueBottom(dockHeight)).toBe(dockHeight + 12);
    }

    const feed = readFileSync(new URL('../components/ChatFeed.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    expect(feed).toContain("'--g2-downstream-cue-bottom': `${dockGeometry.downstreamCueBottom}px`");
    expect(css).toMatch(/\.g2-downstream-cue-host\s*\{[^}]*bottom:\s*var\(--g2-downstream-cue-bottom\);/su);
    expect(feed).toContain('data-chat-dock-layout="absolute-overlay"');
    expect(feed).toContain("downstreamCue === 'latest' ? '跳到最新消息' : '继续浏览下方消息'");
  });

  it('projects narrow detail surfaces through the one full-width RightPanel owner', () => {
    const panel = readFileSync(new URL('../components/RightPanel.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(panel).toContain("compactDetail ? ' is-compact-detail' : ''");
    expect(css).toMatch(/\.g2-workspace-panel\.is-compact-detail\s*\{[^}]*inset:\s*0[^}]*width:\s*100%/s);
    expect(css).not.toContain('.g2-floating-panel-host');
  });

  it('provides narrow-window, overflow and reduced-motion fallbacks in the root contract', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const feed = readFileSync(new URL('../components/ChatFeed.tsx', import.meta.url), 'utf8');
    const header = readFileSync(new URL('../components/Header.tsx', import.meta.url), 'utf8');
    const context = readFileSync(
      new URL('../components/chat/ChatContextIndicator.tsx', import.meta.url),
      'utf8',
    );

    expect(css).toMatch(/\.yunbao-chat-breadcrumb\s*\{[^}]*max-width:\s*46%/s);
    expect(css).not.toContain('max-width: min(62vw, 520px)');
    expect(css).toContain('@media (max-width: 640px)');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('body {\n  overflow-x: hidden;');
    expect(css).toMatch(/\.g2-sidebar-toggle-btn\s*\{[^}]*-webkit-app-region:\s*no-drag;/s);
    expect(css).not.toContain('.yunbao-no-window-drag');
    expect(header).toContain('[data-no-window-drag], [data-header-menu]');
    expect(header).toContain('getCurrentWindow().startDragging()');
    expect(css).toContain('.yunbao-composer-toolbar-right');
    expect(css).toContain('.g2-composer-context-accessory');
    expect(css).not.toMatch(/\[data-composer-accessory='context'\][^{]*\{[^}]*height:/s);
    expect(css).toContain('min-width: 32px;');
    expect(css).not.toContain('max-width: 88px;');
    expect(feed).toContain('const composerContextIndicator = showEmptyState ? null : contextUsageIndicator;');
    expect(feed).toContain('contextIndicator={composerContextIndicator}');
    expect(feed).not.toContain('trailing={contextUsageIndicator}');
    expect(context).toContain('<ContextRing percentage={percentage} />');
    expect(context).not.toContain('context-copy');
  });

  it('ports the fixed-G2 980px and 560px Composer shedding rules without hiding ContextRing', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(css).toMatch(/@media \(max-width: 980px\)\s*\{[\s\S]*?\.g2-model-pill-name\s*\{[^}]*max-width:\s*130px/s);
    expect(css).toMatch(/@media \(max-width: 980px\)\s*\{[\s\S]*?\.g2-permission-pill\s*\{[^}]*max-width:\s*104px/s);
    expect(css).toMatch(/@container \(max-width: 559px\)\s*\{[\s\S]*?\.g2-permission-pill-label,[\s\S]*?\.g2-model-pill-name,[\s\S]*?\.g2-model-pill-thinking,[\s\S]*?\.g2-composer-scenario-label\s*\{[^}]*display:\s*none/s);
    expect(css).toMatch(/@media \(max-width: 640px\)\s*\{[\s\S]*?\.g2-composer-permission-control,[\s\S]*?\.g2-composer-scenario\s*\{[^}]*display:\s*none/s);
    expect(css).not.toMatch(/\.g2-composer-context-accessory\s*\{[^}]*display:\s*none/s);
  });

  it('switches Notes to one usable pane at 480/640 instead of clipping three columns', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const notes = readFileSync(new URL('../components/NotesMode.tsx', import.meta.url), 'utf8');

    expect(notes).toContain("const [mobilePane, setMobilePane] = useState<'list' | 'editor' | 'chat'>('editor');");
    expect(notes).toContain("data-mobile-pane={chatOpen && mobilePane === 'chat' ? 'chat' : selected ? mobilePane : 'list'}");
    expect(notes).toContain('className="notes-editor-shell');
    expect(notes).toContain('notes-chat-pane');
    expect(css).toContain(".notes-mode-shell[data-mobile-pane='list'] .notes-sidebar-shell");
    expect(css).toContain(".notes-mode-shell[data-mobile-pane='editor'] .notes-editor-shell");
    expect(css).toContain(".notes-mode-shell[data-mobile-pane='chat'] .notes-chat-pane");
    expect(css).toMatch(/\.notes-mode-shell\[data-mobile-pane='list'\] \.notes-sidebar-shell,[\s\S]*?\.notes-mode-shell\[data-mobile-pane='chat'\] \.notes-chat-pane\s*\{[^}]*width:\s*100%;/s);
    expect(css).not.toContain('width: 100% !important;');
  });

  it('gives the Museum storage header and body an explicit narrow-window owner', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const featurePanel = readFileSync(
      new URL('../components/YunbaoFeaturePanel.tsx', import.meta.url),
      'utf8',
    );

    expect(featurePanel).toContain("? 'is-museum'");
    expect(featurePanel).toContain('g2-museum-storage__header');
    expect(featurePanel).toContain('g2-museum-storage__heading');
    expect(featurePanel).toContain('g2-museum-storage__create');
    expect(css).toContain('.g2-feature-body.is-museum');
    expect(css).toContain('.g2-museum-storage__header');
    expect(css).toContain('flex-wrap: wrap;');
    expect(css).toContain('.g2-museum-storage__create');
    expect(css).toContain('white-space: nowrap;');
  });
});
