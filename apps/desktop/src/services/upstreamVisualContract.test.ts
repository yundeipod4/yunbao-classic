import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { THEME_PRESETS } from './themePresets';

const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const chatTokensCss = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
const sidebarSource = readFileSync(new URL('../sidebar.tsx', import.meta.url), 'utf8');
const rightPanelSource = readFileSync(new URL('../components/RightPanel.tsx', import.meta.url), 'utf8');
const chatFeedSource = readFileSync(new URL('../components/ChatFeed.tsx', import.meta.url), 'utf8');
const chatInputSource = readFileSync(
  new URL('../components/ChatInputBar.tsx', import.meta.url),
  'utf8',
);
const featurePanelSource = readFileSync(
  new URL('../components/YunbaoFeaturePanel.tsx', import.meta.url),
  'utf8',
);
const handoffSource = readFileSync(new URL('../components/HandoffCard.tsx', import.meta.url), 'utf8');
const scratchSource = readFileSync(
  new URL('../components/ScratchDiscussionPanel.tsx', import.meta.url),
  'utf8',
);
const notesSource = readFileSync(new URL('../components/NotesMode.tsx', import.meta.url), 'utf8');
const workingIndicatorSource = readFileSync(
  new URL('../components/chat/WorkingIndicator.tsx', import.meta.url),
  'utf8',
);
const queuedPromptSource = readFileSync(
  new URL('../components/chat/QueuedPromptStack.tsx', import.meta.url),
  'utf8',
);
const annotationAffordanceSource = readFileSync(
  new URL('../components/chat/AnnotationAffordances.tsx', import.meta.url),
  'utf8',
);

describe('frozen Yunbao G2-derived visual baseline', () => {
  it('uses the fixed-G2 light, dark and system appearance contract with no legacy palette owner', () => {
    expect(THEME_PRESETS.map((theme) => theme.id)).toEqual(['light', 'dark', 'system']);
    expect(THEME_PRESETS.map((theme) => theme.name)).toEqual(['Light', 'Dark', 'System']);
    expect(appSource).toContain('applyDocumentAppearance(document.documentElement');
    expect(appSource).not.toContain('themeVars');
    expect(appSource).not.toContain('style={themeVars');
    expect(chatTokensCss).toContain('html[data-color-scheme="dark"]');
    expect(chatTokensCss).toContain('--yunbao-g2-surface-raised: #292929;');
    expect(chatTokensCss).toContain('--yunbao-g2-sidebar-bg: #0d0d0d;');
    expect(chatTokensCss).toContain('--yunbao-g2-star: #facc15;');
    expect(chatTokensCss).toContain('html[data-color-scheme="system"]');
    expect(chatTokensCss).toContain('@media (prefers-color-scheme: dark)');
  });

  it('owns the message UI contract locally instead of tracking Clutch UI', () => {
    expect(indexCss).toContain('@import "./styles/chatTokens.css";');
    expect(chatTokensCss).toContain('active Web Dist');
    expect(chatTokensCss).toContain('--yunbao-chat-surface-user:');
    expect(chatTokensCss).toContain('--yunbao-chat-line:');
    expect(chatTokensCss).toContain('--yunbao-chat-state-running:');
    expect(chatTokensCss).not.toContain('Clutch v1.3');
  });

  it('keeps the G2 display aliases on the fixed G2 accent instead of theme primary', () => {
    expect(indexCss).toContain('--color-primary: var(--yunbao-g2-accent);');
    expect(indexCss).toContain('--color-background: var(--yunbao-g2-bg);');
    expect(indexCss).not.toContain('--yunbao-blue-accent:');
    expect(indexCss).not.toContain('--yunbao-blue-surface:');
    expect(chatTokensCss).toContain('--yunbao-g2-sidebar-bg: #f9fbfc;');
    expect(sidebarSource).toContain('yunbao-g2-sidebar-shell');
    expect(sidebarSource).not.toContain('bg-[var(--yunbao-blue-surface)]');
  });

  it('uses exact G2 blue for actions and annotations while keeping message selection coral', () => {
    const selectionRules = indexCss.slice(
      indexCss.indexOf('[data-message-content].is-message-unselected'),
      indexCss.indexOf('@keyframes yunbao-annotation-pulse'),
    );
    const annotationPulse = indexCss.slice(
      indexCss.indexOf('@keyframes yunbao-annotation-pulse'),
      indexCss.indexOf('@keyframes yunbao-current-node-pulse'),
    );
    const selectionIndicator = selectionRules.match(
      /\[data-message-content\]\.is-message-selected::after\s*\{[^}]*\}/s,
    )?.[0] ?? '';

    expect(chatTokensCss).toContain('--yunbao-annotation-accent: #1783ff;');
    expect(chatTokensCss).toContain('--yunbao-g2-accent-hover: #167ff7;');
    expect(indexCss).not.toContain('--yunbao-action-fill:');
    expect(selectionIndicator).toContain('background: var(--yunbao-coral);');
    expect(selectionIndicator).toContain('var(--yunbao-coral-soft)');
    expect(selectionIndicator).not.toMatch(/inset:|border:\s*1px/u);
    expect(annotationPulse).toContain('var(--yunbao-annotation-accent-border)');
    expect(annotationPulse).toContain(
      'color-mix(in srgb, var(--yunbao-annotation-accent) 56%, transparent)',
    );
    expect(annotationPulse).not.toContain('rgba(23, 131, 255');
    expect(annotationPulse).not.toContain('240, 111, 95');
    expect(annotationAffordanceSource).toContain('g2-annotation-marker');
    expect(annotationAffordanceSource).toContain('variant="inverted"');
    expect(indexCss).toMatch(
      /\.g2-annotation-marker\s*\{[^}]*background:\s*var\(--yunbao-annotation-accent\)/s,
    );
    expect(indexCss).not.toContain('.ui-icon-button.g2-annotation-quick-editor__submit');
  });

  it('freezes one Kimi-derived frame and narrow-window contract for Timeline and Dock', () => {
    expect(indexCss).toContain('--yunbao-chat-frame-max: 760px;');
    expect(indexCss).toContain('.g2-chat-frame');
    expect(indexCss).not.toContain('.yunbao-chat-frame');
    expect(indexCss).toContain('max-width: var(--yunbao-chat-frame-max);');
    expect(indexCss).toContain('.dock-workbar');
    expect(indexCss).not.toContain('.yunbao-chat-dock-rail');
    expect(indexCss).toMatch(/\.yunbao-chat-breadcrumb\s*\{[^}]*max-width:\s*46%/s);
    expect(indexCss).not.toContain('max-width: min(62vw, 520px)');
    expect(indexCss).toContain('@media (max-width: 640px)');
    expect(indexCss).not.toContain('.yunbao-chat-header .ui-icon-button');
    expect(indexCss).toMatch(/\.ui-icon-button--md\s*\{[^}]*width:\s*32px[^}]*height:\s*32px/s);
    expect(indexCss).toContain('.g2-model-pill');
    expect(indexCss).toContain('.g2-model-dropdown');
    expect(indexCss).not.toContain('.yunbao-chat-header-label');
    expect(indexCss).not.toContain('.yunbao-chat-header-tool');
    expect(indexCss).not.toContain('.yunbao-app-footer');
  });

  it('projects persistent panel preferences through one responsive layout owner', () => {
    expect(appSource).toContain('deriveWorkbenchChromeLayout({');
    expect(appSource).toContain('className="g2-workbench-grid"');
    expect(appSource).toContain('WORKBENCH_SIDEBAR_WIDTH_STORAGE_KEY');
    expect(appSource).toContain('WORKBENCH_DETAIL_WIDTH_STORAGE_KEY');
    expect(appSource.match(/<ResizeHandle/gu)).toHaveLength(2);
    expect(appSource).not.toContain('sidebarOpen={layoutSidebarOpen}');
    expect(appSource).not.toContain('rightPanelOpen={dock === \'absolute\' ? true : layoutRightPanelOpen}');
    expect(appSource).toContain('className="g2-sidebar-toggle-btn"');
    expect(appSource).not.toContain('className="g2-new-chat-btn"');
    expect(appSource).not.toContain('data-testid="collapsed-sidebar-new-chat"');
    expect(appSource).toMatch(/sidebarToggleAvailable[\s\S]*?&& \(hostOs === 'macos' \|\| !layoutSidebarOpen\) \? \([\s\S]*?className="g2-sidebar-toggle-btn"/u);
    expect(sidebarSource).toContain('className="yunbao-g2-sidebar-collapse"');
    expect(sidebarSource).toContain("name='panel_left_close'");
    expect(sidebarSource).not.toContain('SidebarToggleWindows');
    expect(appSource).not.toContain('<ChromeEdgeToggle');
    expect(sidebarSource).toContain(': 0,');
    expect(sidebarSource).not.toContain('SidebarCollapsedRail');
    expect(sidebarSource).not.toContain('suppressCollapsedRail');
    expect(rightPanelSource).not.toContain('ChromeEdgeToggle');
    expect(indexCss).toMatch(/\.g2-sidebar-toggle-btn\s*\{[^}]*top:\s*11px[^}]*left:\s*16px/su);
    expect(indexCss).toMatch(/\[data-platform='macos'\] \.g2-sidebar-toggle-btn\s*\{[^}]*left:\s*72px/su);
    expect(indexCss).not.toContain('.g2-new-chat-btn');
    expect(indexCss).not.toContain('.g2-windows-sidebar-toggle');
  });

  it('uses one live-only Yunbao working identity and no sealed avatar', () => {
    expect(workingIndicatorSource).toContain('className="wi-face"');
    expect(workingIndicatorSource).not.toContain('YunbaoMascot');
    expect(workingIndicatorSource).toContain("if (state === 'sealed') return null");
    expect(workingIndicatorSource).not.toContain('request-pending-orb');
    expect(appSource).not.toContain('yunbao-ambient-glow');
    expect(indexCss).not.toContain('.yunbao-ambient-glow');
    expect(indexCss).not.toContain('@keyframes yunbao-ambient-glow');
  });

  it('keeps annotation controls on the semantic light popover surface', () => {
    expect(chatFeedSource).toContain('<SelectionActionBubble');
    expect(chatFeedSource).toContain('<AnnotationQuickEditor');
    expect(annotationAffordanceSource).toContain('data-annotation-surface="selection-action-bubble"');
    expect(annotationAffordanceSource).toContain('className="sab"');
    expect(annotationAffordanceSource.match(/<AnnotationBubble\b/gu)).toHaveLength(2);
    expect(indexCss).toMatch(/\.sab\s*\{[^}]*position:\s*fixed/s);
    expect(indexCss).not.toContain('.g2-annotation-quick-editor');
    expect(annotationAffordanceSource).not.toContain('g2-annotation-selection-toolbar');
    expect(annotationAffordanceSource).not.toMatch(/bg-primary|bg-\[#|bg-black|text-white|bg-neutral-900/u);
  });

  it('keeps G2 accent actions on the fixed G2 on-accent text role', () => {
    for (const source of [chatFeedSource, scratchSource, featurePanelSource]) {
      expect(source).not.toMatch(
        /bg-\[var\(--yunbao-action-fill\)\][^"']*\btext-on-primary\b/u,
      );
    }
  });

  it('routes selectable chat and Dock states through the fixed G2 accent role', () => {
    const queueRules = chatTokensCss.slice(
      chatTokensCss.indexOf('.g2-queue-stack'),
      chatTokensCss.indexOf('.yunbao-chat-assistant-turn'),
    );
    const workflowChip = chatInputSource.match(
      /<div className="g2-composer-workflow-row">.*?<\/div>/s,
    )?.[0] ?? '';
    const workflowChipRules = indexCss.match(
      /\.g2-composer-workflow-chip\s*\{[^}]*\}/s,
    )?.[0] ?? '';

    expect(queuedPromptSource).toContain('data-queue-owner="g2-inline-queue"');
    expect(queueRules).toContain('background: var(--yunbao-g2-accent);');
    expect(workflowChip).toContain('g2-composer-workflow-chip');
    expect(workflowChipRules).toContain('border-color: var(--yunbao-g2-accent-border);');
    expect(workflowChipRules).toContain('background: var(--yunbao-g2-accent-soft);');
    expect(workflowChipRules).toContain('color: var(--yunbao-g2-accent-hover);');
    expect(scratchSource).toContain('className="sc-send"');
    expect(indexCss).toMatch(/\.sc-send\s*\{[^}]*background:\s*var\(--yunbao-g2-accent\)/s);
    for (const source of [queuedPromptSource, workflowChip, scratchSource]) {
      expect(source).not.toMatch(/(?:bg|border|ring|text)-primary(?:\b|\/)/u);
    }

    // Fixed G2 only turns explicit Question events into selectable options.
    // Ordinary numbered Markdown must never acquire a second inferred UI owner.
    expect(chatFeedSource).not.toContain('ChoiceCards');
    expect(chatFeedSource).not.toContain('splitChoiceBlocks');

    // Fixed Dist owns a neutral Composer edge. Selection blue remains for real
    // actions/annotations and must not be reintroduced as an input focus ring.
    expect(chatInputSource).toContain('className={`yunbao-composer-card');
    expect(chatInputSource).not.toContain('focus-within:border-[var(--yunbao-g2-accent-border)]');
  });

  it('routes handoff through the shared fixed G2 Dialog owner', () => {
    expect(handoffSource).toContain('<Dialog');
    expect(handoffSource).not.toContain('<FullscreenModalOverlay');
    expect(handoffSource).not.toContain('className="fixed inset-0');
    expect(handoffSource).not.toContain('yunbao-aurora');
  });

  it('keeps handoff editors neutral until a real G2-blue focus interaction', () => {
    const textareaRules = indexCss.slice(
      indexCss.indexOf('.yunbao-g2-textarea {'),
      indexCss.indexOf('.g2-secret-input'),
    );

    expect(handoffSource).toContain("from './ui/Textarea'");
    expect(handoffSource).toContain('<Textarea');
    expect(textareaRules).toContain('border: 1px solid var(--yunbao-g2-line-strong);');
    expect(textareaRules).toContain('border-color: var(--yunbao-g2-accent);');
    expect(textareaRules).toContain('box-shadow: var(--yunbao-g2-focus-ring);');
    expect(handoffSource).not.toContain('yunbao-focus-glow-once');
    expect(indexCss).not.toContain('@keyframes yunbao-focus-glow-once');
  });

  it('routes chat feature dialogs through the shared fixed G2 Dialog owner', () => {
    expect(chatFeedSource).toContain("import { Dialog } from './ui/Dialog'");
    expect(chatFeedSource.match(/<Dialog/g)?.length).toBeGreaterThanOrEqual(4);
    expect(chatFeedSource).not.toContain('<FullscreenModalOverlay');
    expect(chatFeedSource).not.toMatch(/className="fixed inset-0 z-\[(?:105|110|112)\]/u);
  });

  it('keeps side chat on the shared fixed-G2 detail surface contract', () => {
    expect(scratchSource).toContain('<PanelHeader');
    expect(scratchSource).not.toContain('<FloatingToolPanel');
    expect(scratchSource).not.toContain('className="sc-footer"');
    expect(scratchSource).toContain('className="sc-composer"');
    expect(scratchSource).toContain('new ResizeObserver(updateComposerHeight)');
    expect(scratchSource).toContain("paddingBottom: `${composerHeight}px`");
    expect(scratchSource).toContain('className="sc-input"');
    expect(scratchSource).toContain('className="sc-send"');
    expect(scratchSource).not.toMatch(/border-black|bg-\[rgba|focus-within:bg-white/u);
  });

  it('removes the retired multicolor shimmer and rotating card vocabulary', () => {
    const retiredEffects = /yunbao-(?:aurora|ai-shimmer|text-shimmer|note-card|pill-float|ready-pulse)/u;

    expect(indexCss).not.toMatch(retiredEffects);
    expect(notesSource).not.toMatch(retiredEffects);
    expect(handoffSource).not.toMatch(retiredEffects);
  });
});
