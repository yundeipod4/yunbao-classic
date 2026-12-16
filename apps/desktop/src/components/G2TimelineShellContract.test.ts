import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
const contextRail = readFileSync(new URL('./chat/UserPromptContextRail.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

describe('fixed G2 Timeline shell', () => {
  it('keeps message rows, state labels and media on semantic G2 owners', () => {
    for (const className of [
      'g2-message-row',
      'g2-message-error',
      'g2-message-badge',
      'g2-message-media-stack',
      'g2-message-action-count',
    ]) expect(feed).toContain(className);
    expect(feed).not.toContain('g2-inline-diff-row');
    expect(css).not.toContain('.g2-inline-diff-row');
    expect(feed).not.toContain('g2-message-head');
    expect(css).not.toContain('.g2-message-head');
    expect(feed).not.toContain("className={`w-full flex ${isUser ? 'justify-end' : 'justify-start'}");
    expect(feed).not.toContain('rounded-[9px] border border-outline-variant/45');
    expect(css).toMatch(/\.g2-message-row\s*\{[^}]*display:\s*flex[^}]*width:\s*100%/su);
  });

  it('renders annotation, side-chat and note context through one compact rail', () => {
    expect(feed).toContain('<UserPromptContextRail');
    expect(contextRail).toContain('g2-user-context-rail');
    expect(contextRail).toContain('g2-user-context-pill');
    expect(contextRail).not.toMatch(/rounded-|border-outline|bg-surface|text-on-surface|\[font-size:/u);
    expect(css).toMatch(/\.g2-user-context-pill\s*\{[^}]*height:\s*24px[^}]*border:\s*\.5px solid var\(--yunbao-g2-line\)[^}]*font-size:\s*var\(--yunbao-product-text-meta\)/su);
  });

  it('keeps the latest-message host, bottom anchor and Dock shell at semantic owners', () => {
    expect(feed).toContain('g2-chat-bottom-anchor');
    expect(feed).toContain('g2-downstream-cue-host');
    expect(feed).toContain('g2-chat-dock-shell');
    expect(feed).toContain('g2-frozen-session-notice');
    expect(css).toMatch(/\.g2-downstream-cue-host\s*\{[^}]*pointer-events:\s*none[^}]*position:\s*absolute/su);
    expect(css).toMatch(/\.g2-chat-dock-shell\s*\{[^}]*display:\s*flex[^}]*z-index:\s*var\(--yunbao-g2-z-sticky\)/su);
  });
});
