import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { chatMessagePresentation } from './chatMessagePresentation';
import { G2_LIVE_DIST_CSS } from '../testSupport/g2LiveDistTestReference';

describe('chat message visual presentation', () => {
  it('keeps backend agent identity out of the fixed-G2 main transcript', () => {
    const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');

    expect(feed).toContain("timelineMessagePresentation.turnRole === 'user'");
    expect(feed).toContain("turn.origin === 'user'");
    expect(feed).toContain("? 'g2-user-turn'");
    expect(feed).toContain(": 'g2-open-assistant-turn'");
    expect(feed).not.toContain('external-agent-turn');
    expect(feed).not.toContain('<AgentChatAvatar');
    expect(feed).not.toContain('shouldShowMessageHeader');
    expect(feed).not.toContain('isBuiltinAssistantAgent');
  });

  it('uses the reference footer selectors for completed assistant and user turns', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    expect(source).toContain("isUser ? 'u-meta' : 'a-msg-ft'");
    expect(source).toContain("isUser ? 'u-copy' : 'a-cpbtn'");
    expect(source).toContain('className="a-time"');
    expect(source).toContain('className="u-time msg-time"');
  });

  it('uses the exact active direct-dist neutral user bubble', () => {
    const css = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    expect(G2_LIVE_DIST_CSS).toMatch(/\.u-turn\[[^\]]+\]\{[^}]*align-items:flex-end[^}]*align-self:flex-start[^}]*width:100%/u);
    expect(G2_LIVE_DIST_CSS).toMatch(/\.u-bub\[[^\]]+\]\{[^}]*max-width:min\(640px,78%\)[^}]*border-radius:var\(--radius-lg\)[^}]*padding:10px 12px/u);
    expect(css).toMatch(/\.u-turn\s*\{[^}]*flex-direction:\s*column[^}]*align-items:\s*flex-end[^}]*align-self:\s*flex-start[^}]*width:\s*100%/s);
    expect(css).toContain('--yunbao-chat-surface-user: var(--yunbao-g2-user-bubble-bg);');
    expect(css).not.toContain('--yunbao-chat-surface-user-line:');
    expect(css).toMatch(/\.u-bub\s*\{[^}]*max-width:\s*var\(--p-bubble-max\)[^}]*border-radius:\s*var\(--radius-lg\)[^}]*padding:\s*10px 12px/s);
    expect(css).toMatch(/\.u-bub\s*\{[^}]*background:\s*var\(--color-user-bubble-bg\)/s);
    expect(css).not.toMatch(/\.u-bub\s*\{[^}]*width:\s*fit-content;/su);
    expect(css).toContain('--yunbao-g2-accent: #1783ff;');
    expect(feed).toContain("data-message-presentation={turn.origin === 'user'");
    expect(feed).toContain("data-message-role={isUser ? 'user' : 'assistant'}");
    expect(feed).not.toMatch(/isUser\s*\?\s*\(\s*<div className=\{`\$\{chatChrome\.messageAvatarClass\}/su);
  });

  it('uses an open assistant reading surface and scopes selection to that surface', () => {
    const presentation = chatMessagePresentation({
      isUser: false,
      selectionMode: true,
      selected: true,
    });

    expect(presentation.rowClassName).toBe('yunbao-chat-assistant-turn');
    expect(presentation.rowClassName).not.toContain('w-full');
    expect(presentation.rowClassName).not.toMatch(/glow|selected|animation/);
    expect(presentation.surfaceClassName).toContain('yunbao-chat-assistant-document');
    expect(presentation.surfaceClassName).toContain('is-message-selected');
    expect(presentation.surfaceClassName).not.toContain('bg-surface-container-low');
    expect(presentation.surfaceClassName).not.toContain('rounded-2xl');
    expect(presentation.surfaceClassName).not.toContain('border-outline-variant/30');
    expect(presentation.surfaceClassName).not.toContain('shadow-sm');
    expect(presentation.surfaceClassName).not.toContain('yunbao-select-glow');
    expect(presentation.surfaceClassName).not.toContain('legacy-assistant-document');
  });

  it('keeps multi-select compact and marks selection with one local coral light rail', () => {
    const feedSource = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const toolbarSource = readFileSync(new URL('./chat/MessageSelectionToolbar.tsx', import.meta.url), 'utf8');
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const selectionRules = indexCss.slice(
      indexCss.indexOf('[data-message-content].is-message-unselected'),
      indexCss.indexOf('@keyframes yunbao-annotation-pulse'),
    );
    const selectedRule = selectionRules.match(
      /\[data-message-content\]\.is-message-selected\s*\{[^}]*\}/s,
    )?.[0] ?? '';
    const selectionIndicatorRule = selectionRules.match(
      /\[data-message-content\]\.is-message-selected::after\s*\{[^}]*\}/s,
    )?.[0] ?? '';
    const userIndicatorRule = selectionRules.match(
      /\[data-message-content\]\.u-bub\.is-message-selected::after\s*\{[^}]*\}/s,
    )?.[0] ?? '';
    const selectionKeyframes = selectionRules.match(
      /@keyframes yunbao-message-selection-breathe\s*\{[\s\S]*?\n\}/u,
    )?.[0] ?? '';

    expect(feedSource).toContain('<MessageSelectionToolbar');
    expect(toolbarSource).toContain('data-message-selection-toolbar');
    expect(toolbarSource).toContain('data-surface-contract="message-selection"');
    expect(toolbarSource).not.toContain('chatChrome.chatFrameClass');
    expect(indexCss).toMatch(/\.g2-message-selection-toolbar\s*\{[^}]*display:\s*inline-flex[^}]*width:\s*max-content/su);
    expect(indexCss).not.toMatch(/\n\.is-message-(?:un)?selected\s*\{/u);
    expect(selectedRule).not.toMatch(/border|background|box-shadow|inset/u);
    expect(selectionIndicatorRule).toContain('width: 4px;');
    expect(selectionIndicatorRule).toContain('height: 24px;');
    expect(selectionIndicatorRule).toContain('top: 8px;');
    expect(selectionIndicatorRule).toContain('background: var(--yunbao-coral);');
    expect(selectionIndicatorRule).toContain('var(--yunbao-coral-soft)');
    expect(selectionIndicatorRule).toContain('animation: yunbao-message-selection-breathe');
    expect(selectionIndicatorRule).not.toMatch(/inset:|border:\s*1px/u);
    expect(userIndicatorRule).toContain('left: -12px;');
    expect(userIndicatorRule).not.toContain('right:');
    expect(userIndicatorRule).toContain('top: 50%;');
    expect(userIndicatorRule).toContain('transform: translateY(-50%);');
    expect(selectionKeyframes).not.toContain('transform:');
    expect(selectionRules).toContain('::selection');
    expect(selectionRules).not.toContain('0 0 0 1px');
  });

  it('does not reuse bubble padding for ordinary assistant documents', () => {
    const ordinary = chatMessagePresentation({
      isUser: false,
      selectionMode: false,
      selected: false,
    });
    const sameContentSurface = chatMessagePresentation({
      isUser: false,
      selectionMode: false,
      selected: false,
    });

    expect(sameContentSurface.surfaceClassName).toBe(ordinary.surfaceClassName);
    expect(sameContentSurface.surfaceClassName).not.toContain('px-4 py-3');
    expect(sameContentSurface.surfaceClassName).toBe('yunbao-chat-assistant-document');
    expect(sameContentSurface.surfaceClassName).not.toMatch(/p[xy]-/u);
    // Visible document bounds are compared with the actual 2.1.1 ChatPane
    // in g2-component-reference; no source assertion should preserve old padding.
  });

  it('uses the frozen G2-derived compact user message contract', () => {
    const presentation = chatMessagePresentation({
      isUser: true,
      selectionMode: true,
      selected: false,
    });

    expect(presentation.rowClassName).toBe('u-turn');
    expect(presentation.rowClassName).not.toContain('flex-row-reverse');
    expect(presentation.rowClassName).not.toContain('opacity-70');
    expect(presentation.surfaceClassName).toContain('u-bub');
    expect(presentation.surfaceClassName).not.toMatch(/p[xy]-/u);
    expect(presentation.surfaceClassName).not.toMatch(/bg-primary|border-outline|shadow-sm/u);
    expect(presentation.surfaceClassName).toContain('is-message-unselected');
    const css = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    expect(css).toContain('--p-bubble-max: min(640px, 78%);');
    expect(css).toMatch(/\.u-bub\s*\{[^}]*align-self:\s*flex-end;[^}]*max-width:\s*var\(--p-bubble-max\);/su);
    expect(css).not.toMatch(/\.u-bub\s*\{[^}]*width:\s*fit-content;/su);
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*?\.u-bub\s*\{[^}]*max-width:\s*min\(88%,\s*calc\(100vw\s*-\s*52px\)\);/u);
    expect(css).toMatch(/@media \(max-width: 640px\)[\s\S]*--content-font-size:\s*calc\(var\(--md-b1\) \+ 2px\)/u);
    expect(css).not.toContain('font-size: max(16px, var(--ui-font-size-xl));');
  });
});
