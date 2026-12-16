import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_JS } from '../testSupport/g2LiveDistTestReference';

const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
const manager = readFileSync(new URL('./chat/AnnotationsManagerPanel.tsx', import.meta.url), 'utf8');
const rightPanel = readFileSync(new URL('./RightPanel.tsx', import.meta.url), 'utf8');
const workspaceDetail = readFileSync(new URL('./workspaceDetail.ts', import.meta.url), 'utf8');
const affordances = readFileSync(new URL('./chat/AnnotationAffordances.tsx', import.meta.url), 'utf8');
const selection = readFileSync(new URL('./chat/MessageSelectionToolbar.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

describe('G2 annotation and message-selection extensions', () => {
  it('shares text-selection actions across message roles without competing with multi-select', () => {
    expect(feed).toContain('onPointerUpCapture={selectMode ? undefined : captureSelection}');
    expect(feed).toContain('onContextMenuCapture={selectMode ? undefined : captureSelection}');
    expect(feed).not.toContain('isUser ? undefined : captureSelection');
  });

  it('keeps annotation manager behavior outside Timeline and on one semantic surface owner', () => {
    expect(feed).not.toContain("from './chat/AnnotationsManagerPanel'");
    expect(feed).not.toContain('<AnnotationsManagerPanel');
    expect(feed).not.toContain('annotationDetailHost');
    expect(feed).toContain('onAnnotationControllerChange');
    for (const className of [
      'g2-annotation-manager-body',
      'g2-annotation-retention',
      'g2-saved-annotation',
      'g2-saved-annotation-quote',
      'g2-saved-annotation-actions',
    ]) expect(manager).toContain(className);
    expect(manager).toContain('<PanelHeader');
    expect(manager).not.toContain('FloatingToolPanel');
    expect(workspaceDetail).toContain("{ kind: 'annotations' }");
    expect(workspaceDetail).toContain('WorkspaceAnnotationController');
    expect(rightPanel).toContain("from './chat/AnnotationsManagerPanel'");
    expect(rightPanel).toContain('<AnnotationsManagerPanel');
    expect(rightPanel).not.toContain('yunbao-workspace-annotation-detail-host');
    expect(app).toContain('onAnnotationControllerChange={setAnnotationController}');
    expect(app).toContain('annotations={annotationController}');
    expect(manager).toContain('<IconButton');
    expect(manager).toContain('<Button');
    expect(manager).not.toMatch(/yunbao-product-|text-on-surface|rounded-|px-|py-|mt-|mb-|\[font-size:/u);
  });

  it('uses the direct-dist SelectionActionBubble as the sole live text-selection owner', () => {
    expect(feed).toContain("from './chat/AnnotationAffordances'");
    for (const owner of [
      'G2AnnotationMarker',
      'SelectionActionBubble',
      'AnnotationQuickEditor',
    ]) expect(feed).toContain(`<${owner}`);
    expect(G2_LIVE_DIST_JS).toContain('__name:"SelectionActionBubble"');
    expect(G2_LIVE_DIST_JS).toContain('class:"sab"');
    expect(G2_LIVE_DIST_CSS).toMatch(
      /\.sab\[data-v-[^\]]+\]\{position:fixed;z-index:var\(--z-dropdown\);min-width:0;max-width:calc\(100vw - 2 \* var\(--p-mention-tip-vmargin\)\);max-height:calc\(100vh - 2 \* var\(--p-mention-tip-vmargin\)\);overflow-y:auto;-webkit-app-region:no-drag\}/u,
    );
    expect(G2_LIVE_DIST_CSS).toMatch(
      /\.sab-comment\[data-v-[^\]]+\]\{display:flex;flex-direction:column;align-items:stretch;flex-shrink:0;gap:var\(--space-2\);width:var\(--p-selection-bubble-w\);max-width:100%;padding:var\(--space-1\)\}/u,
    );
    expect(affordances).toContain('g2-annotation-marker');
    expect(affordances).toContain('export function SelectionActionBubble');
    expect(affordances).toContain("className=\"sab\"");
    expect(affordances).toContain('<G2Menu');
    expect(affordances).toContain('<G2MenuItem');
    expect(affordances).toContain('<textarea');
    expect(affordances).toContain('onAddToConversation');
    expect(affordances).toContain('添加到对话');
    expect(feed).toContain('targetRunId: sessionRunId');
    expect(feed).toContain('onAddToConversation={() => {');
    expect(affordances).toContain('window.visualViewport');
    expect(affordances).not.toContain('g2-annotation-selection-toolbar');
    expect(affordances).toContain('function AnnotationBubble');
    expect(affordances.match(/<AnnotationBubble\b/gu)).toHaveLength(2);
    expect(affordances).not.toContain('g2-annotation-quick-editor');
    expect(css).not.toContain('.g2-annotation-quick-editor');
    expect(feed).not.toContain('window.innerHeight - 52');
    expect(affordances).not.toMatch(/yunbao-product-|text-on-surface|rounded-|px-|py-|\[font-size:/u);
    expect(feed).not.toContain('<AnnotationSelectionToolbar');
    expect(css).toMatch(
      /\.sab\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*var\(--yunbao-g2-z-dropdown\);[^}]*max-width:\s*calc\(100vw - 2 \* var\(--p-mention-tip-vmargin\)\);[^}]*max-height:\s*calc\(100vh - 2 \* var\(--p-mention-tip-vmargin\)\);[^}]*overflow-y:\s*auto;/su,
    );
    expect(css).toMatch(
      /\.sab-comment\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*align-items:\s*stretch;[^}]*gap:\s*var\(--space-2\);[^}]*width:\s*var\(--p-selection-bubble-w\);[^}]*max-width:\s*100%;[^}]*padding:\s*var\(--space-1\);/su,
    );
    expect(css).toMatch(/\.g2-annotation-marker\s*\{[^}]*background:\s*var\(--yunbao-annotation-accent\)/su);
    expect(css).toMatch(/\.g2-saved-annotation-quote\s*\{[^}]*border-left:\s*2px solid var\(--yunbao-annotation-accent\)/su);
  });

  it('keeps multi-select compact and gives selected content one local coral light rail', () => {
    const selectionRules = css.slice(
      css.indexOf('[data-message-content].is-message-unselected'),
      css.indexOf('@keyframes yunbao-annotation-pulse'),
    );
    const selectionKeyframes = selectionRules.match(
      /@keyframes yunbao-message-selection-breathe\s*\{[\s\S]*?\n\}/u,
    )?.[0] ?? '';

    expect(feed).toContain("from './chat/MessageSelectionToolbar'");
    expect(feed).toContain('<MessageSelectionToolbar');
    expect(feed).not.toMatch(/!selectMode\s*&&\s*turn\.footerVisible/u);
    expect(feed).toContain("selectMode ? ' is-selection-reserved' : ''");
    expect(selection).toContain('g2-message-selection-host');
    expect(selection).toContain('g2-message-selection-toolbar');
    expect(selection).not.toContain('left: number');
    expect(selection).not.toContain('right: number');
    expect(selection).toContain("'--g2-message-selection-bottom': `${bottom}px`");
    expect(css).toMatch(
      /\.g2-message-selection-host\s*\{[^}]*bottom:\s*var\(--g2-message-selection-bottom\)/su,
    );
    expect(selection).toContain('<Button');
    expect(selection).toContain('<IconButton');
    expect(selection).not.toMatch(/max-w-\[|rounded-|px-|py-|\[font-size:|yunbao-product-/u);
    expect(css).toMatch(/\.g2-message-selection-toolbar\s*\{[^}]*display:\s*inline-flex[^}]*width:\s*max-content/su);
    expect(css).toMatch(/\[data-message-content\]\.is-message-selected\s*\{[^}]*position:\s*relative[^}]*isolation:\s*isolate/su);
    expect(css).not.toMatch(/\[data-message-content\]\.is-message-selected\s*\{[^}]*(?:border|background|box-shadow|inset):/su);
    expect(css).toMatch(/\[data-message-content\]\.is-message-selected::after\s*\{[^}]*top:\s*8px[^}]*left:\s*-12px[^}]*width:\s*4px[^}]*height:\s*24px[^}]*border:\s*0[^}]*background:\s*var\(--yunbao-coral\)[^}]*box-shadow:[^}]*var\(--yunbao-coral-soft\)/su);
    expect(css).toMatch(/\[data-message-content\]\.u-bub\.is-message-selected::after\s*\{[^}]*top:\s*50%[^}]*left:\s*-12px[^}]*transform:\s*translateY\(-50%\)/su);
    expect(css).not.toMatch(/\[data-message-content\]\.u-bub\.is-message-selected::after\s*\{[^}]*right:/su);
    expect(css).not.toMatch(/\[data-message-content\]\.is-message-selected::after\s*\{[^}]*(?:inset:\s*-2px|border:\s*1px)/su);
    expect(selectionKeyframes).toContain('@keyframes yunbao-message-selection-breathe');
    expect(selectionKeyframes).not.toContain('transform:');
    expect(css).toMatch(/\[data-message-content\]\.is-message-selected::after\s*\{[^}]*animation:\s*yunbao-message-selection-breathe/su);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\[data-message-content\]\.is-message-selected::after\s*\{[^}]*animation:\s*none/su);
    expect(css).not.toMatch(/\[data-message-content\]\.yunbao-chat-assistant-document\.is-message-selected\s*\{/u);
    expect(css).not.toMatch(/\n\.is-message-(?:un)?selected\s*\{/u);
    expect(css).toMatch(/\.u-meta\.is-selection-reserved,[\s\S]*?\.a-msg-ft\.is-selection-reserved\s*\{[^}]*visibility:\s*hidden;[^}]*pointer-events:\s*none;/u);
  });

  it('gives Dock-anchored transient surfaces one mutually-exclusive state owner', () => {
    expect(feed).toContain(
      "const [dockTransientSurface, setDockTransientSurface] = useState<ChatDockTransientSurface>('idle');",
    );
    expect(feed).toContain("const selectMode = dockTransientSurface === 'message-selection';");
    expect(feed).toContain("const composerAnnotationsOpen = dockTransientSurface === 'composer-annotations';");
    expect(feed).toContain("const composerScratchOpen = dockTransientSurface === 'composer-scratch';");
    expect(feed).not.toContain('useState(false);\n  const [selectedMsgIds');
    expect(feed).not.toContain('setComposerAnnotationsOpen');
    expect(feed).not.toContain('setComposerScratchOpen');
    expect(feed).not.toContain('setSelectMode');
  });
});
