import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

describe('fixed-G2 chat media presentation', () => {
  const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
  const markdown = readFileSync(new URL('./chatContentRender.tsx', import.meta.url), 'utf8');
  const video = readFileSync(new URL('./ChatBubbleVideo.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
  const tokens = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');

  it('keeps image, divider and quoted note source on semantic fixed-G2 owners', () => {
    expect(feed).toContain('className="g2-chat-media-image"');
    expect(markdown).toContain('className="g2-markdown-divider"');
    expect(feed).not.toContain('g2-note-document-divider');
    expect(feed).toContain('className="g2-note-document-source"');
    expect(feed).not.toContain('rounded-xl border border-outline-variant/30');
    expect(tokens).toContain('--yunbao-g2-media-alpha-canvas: conic-gradient(');
    expect(css).toMatch(/\.g2-chat-media-image\s*\{[^}]*border:\s*\.5px solid var\(--yunbao-g2-line\)[^}]*border-radius:\s*var\(--yunbao-g2-radius-md\)[^}]*background:\s*var\(--yunbao-g2-media-alpha-canvas\)/s);
  });

  it('uses the shared G2 button/icon system for video controls', () => {
    expect(video).toContain("from './ui/Button'");
    expect(video).not.toContain("from 'lucide-react'");
    expect(video).toContain('g2-chat-video');
    expect(video).toContain('<Button');
    expect(video).toContain('<YunbaoIcon name="play_arrow"');
    expect(video).not.toContain('backdrop-blur-sm');
  });
});
