import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  chatRailActiveIndexFromAnchors,
  chatRailOccludedByWideContent,
  chatRailFrameGutterGeometry,
  cleanChatRailPreview,
  isChatRailScrollbarPointer,
} from './ChatMessageRail';

describe('ChatMessageRail fixed-G2 contract', () => {
  it('keeps readable user-query text and removes markdown chrome', () => {
    expect(cleanChatRailPreview(
      '<!-- internal -->\n[file: /tmp/spec.md]\n## 结论\n- **保留** [设计规范](https://example.com)',
    )).toBe('结论 保留 设计规范');
  });

  it('anchors the outline 14px outside the reading-frame right edge', () => {
    expect(chatRailFrameGutterGeometry({
      canvasRight: 1_400,
      frameRight: 1_000,
    })).toEqual({
      railLeft: 1_014,
      fits: true,
    });
    expect(chatRailFrameGutterGeometry({
      canvasRight: 980,
      frameRight: 880,
    })).toEqual({
      railLeft: 894,
      fits: false,
    });
  });

  it('tracks the last user query at or above the viewport middle and pins latest at bottom', () => {
    expect(chatRailActiveIndexFromAnchors({
      scrollTop: 650,
      scrollHeight: 1_600,
      clientHeight: 500,
      anchorOffsets: [0, 100, 1_000, 1_100],
    })).toBe(1);
    expect(chatRailActiveIndexFromAnchors({
      scrollTop: 1_040,
      scrollHeight: 1_600,
      clientHeight: 500,
      anchorOffsets: [0, 100, 1_000, 1_100],
    })).toBe(3);
  });

  it('detects only a real scrollbar pointer gesture', () => {
    expect(isChatRailScrollbarPointer({
      clientX: 640,
      containerLeft: 100,
      containerRight: 900,
      clientWidth: 784,
      offsetWidth: 800,
    })).toBe(false);
    expect(isChatRailScrollbarPointer({
      clientX: 892,
      containerLeft: 100,
      containerRight: 900,
      clientWidth: 784,
      offsetWidth: 800,
    })).toBe(true);
  });

  it('hides only while a wide G2 table geometrically covers the rail', () => {
    const rail = { left: 1_014, right: 1_017, top: 160, bottom: 640 };
    expect(chatRailOccludedByWideContent(rail, [
      { left: 370, right: 1_100, top: 280, bottom: 420 },
    ])).toBe(true);
    expect(chatRailOccludedByWideContent(rail, [
      { left: 370, right: 1_000, top: 280, bottom: 420 },
      { left: 370, right: 1_100, top: 680, bottom: 820 },
    ])).toBe(false);
  });

  it('uses one user-query outline instead of the old all-message wave and preview card', () => {
    const rail = readFileSync(new URL('./ChatMessageRail.tsx', import.meta.url), 'utf8');
    const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(feed).toContain("chatFeedProjection.messagePresentationById[message.messageId]?.turnRole === 'user'");
    expect(feed).not.toContain(".filter((message) => message.agent === 'User')");
    expect(feed).toContain('chatFeedProjection.messagePresentationById[message.messageId]?.content.displayText');
    expect(feed).not.toContain('splitScratchDiscussionContext');
    expect(rail).toContain('chat-message-rail__label');
    expect(rail).toContain('frameRight: readingFrameRect.right');
    expect(rail).toContain("readingFrame.closest<HTMLElement>('.g2-chat-feed-host')");
    expect(rail).toContain('left: gutter.railLeft - hostRect.left');
    expect(rail).not.toContain('chatRailViewportGeometry');
    expect(rail).not.toContain('centerY: viewport.centerY');
    expect(rail).not.toContain('chat-message-rail__node');
    expect(rail).not.toContain('yunbao-hover-card');
    expect(rail).not.toContain('pointerPosition');
    expect(rail).toContain('className={`chat-message-rail ${');
    expect(rail).toContain("querySelectorAll<HTMLElement>('.table-node-wrapper')");
    expect(rail).toContain("geometry.occluded || !geometry.fits ? 'is-clipped' : ''");
    expect(rail).toContain('aria-hidden={geometry.occluded || !geometry.fits || undefined}');
    expect(rail).not.toContain('chat-message-rail fixed z-[18]');
    expect(css).toMatch(/\.chat-message-rail\s*\{[^}]*position:\s*absolute[^}]*top:\s*50%[^}]*z-index:\s*var\(--yunbao-g2-z-sticky\)[^}]*max-height:\s*calc\(100vh - 200px\)/s);
    expect(css).toMatch(/\.chat-message-rail\s*\{[^}]*transition:\s*opacity var\(--yunbao-motion-control\) var\(--yunbao-ease-out\)/s);
    expect(css).toMatch(/\.chat-message-rail__bar\s*\{[^}]*opacity var\(--yunbao-motion-fast\) var\(--yunbao-ease-out\),[^}]*height var\(--yunbao-motion-fast\) var\(--yunbao-ease-out\)/s);
    expect(css).toMatch(/\.chat-message-rail__label\s*\{[^}]*max-width 220ms var\(--yunbao-ease-out\),[^}]*opacity var\(--yunbao-motion-fast\) var\(--yunbao-ease-out\),[^}]*color var\(--yunbao-motion-fast\) var\(--yunbao-ease-out\)/s);
  });
});
