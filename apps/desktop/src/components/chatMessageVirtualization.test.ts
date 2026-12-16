import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS } from '../testSupport/g2LiveDistTestReference';

const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
const renderer = readFileSync(new URL('./chatContentRender.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');

describe('chat message stable rendering', () => {
  it('keeps virtualization inside the renderer and never blanks a whole timeline row', () => {
    expect(G2_LIVE_DIST_CSS).toMatch(
      /\.markdown-renderer\.stable-layout\[data-v-[^\]]+\]\{content-visibility:visible;contain-intrinsic-size:none\}/u,
    );
    expect(source).not.toContain('CHAT_MESSAGE_VIRTUALIZATION_STYLE');
    expect(source).not.toContain('shouldVirtualizeMessage');
    expect(renderer).toContain('chat-reading-content g2-chat-type-reading stable-layout');
    expect(css).toMatch(
      /\.chat-reading-content\.stable-layout\s*\{[^}]*contain:\s*layout;[^}]*content-visibility:\s*visible;[^}]*contain-intrinsic-size:\s*none;/su,
    );

    const messageMap = source.slice(
      source.indexOf('const renderTurn = useCallback('),
      source.indexOf('<SubmittedPromptStack', source.indexOf('{chatPresentationRows.map((row) => {')),
    );
    expect(messageMap.match(/data-scroll-anchor=\{chatMessageAnchorId\(/g)).toHaveLength(2);
    expect(messageMap.match(/data-message-anchor=\{msg\.messageId\}/g)).toHaveLength(1);
    expect(messageMap).not.toContain('contentVisibility');
    expect(messageMap).not.toContain('containIntrinsicSize');
  });

  it('restores the anchor once and lets the frame ResizeObserver own later reflow', () => {
    expect(source).toContain('const frame = requestAnimationFrame(restoreSessionPosition)');
    expect(source).not.toContain('settleShort');
    expect(source).not.toContain('settleLong');
    expect(source).not.toContain('settleHydrated');
    expect(source).toContain("querySelectorAll<HTMLElement>('[data-scroll-anchor]')");
    expect(source).toContain('observer.observe(frame);');
  });
});
