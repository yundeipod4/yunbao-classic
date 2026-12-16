import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { isPromptTextOverflowing, PromptText } from './PromptText';

describe('2.1.1 prompt disclosure', () => {
  it('uses measured line height and ignores excess trailing blank lines', () => {
    expect(isPromptTextOverflowing('long', 211, 20, 10)).toBe(true);
    expect(isPromptTextOverflowing('short', 201, 20, 10)).toBe(false);
    expect(isPromptTextOverflowing('text\n\n\n', 240, 20, 10)).toBe(false);
    expect(isPromptTextOverflowing('queue', 81, 20, 3)).toBe(true);
    expect(isPromptTextOverflowing('text', 300, Number.NaN, 10)).toBe(false);
  });

  it('retains verbatim text, with queue editing separate from disclosure', () => {
    const text = '**原文**\n[file: a.pdf]\n末行';
    const normal = renderToStaticMarkup(<PromptText text={text} />);
    expect(normal).toContain(text);
    expect(normal).toContain('class="u-text"');
    expect(normal).not.toContain('<strong>');
    const queue = renderToStaticMarkup(<PromptText text={text} onEdit={() => {}} disabled />);
    expect(queue).toContain('q-body g2-queue-body');
    expect(queue).toContain('disabled=""');
  });

  it('wires both real consumers without changing the selection text stream', () => {
    const feed = readFileSync(new URL('../ChatFeed.tsx', import.meta.url), 'utf8');
    const queue = readFileSync(new URL('./QueuedPromptStack.tsx', import.meta.url), 'utf8');
    expect(feed).toContain('<PromptText');
    expect(queue).toContain('<PromptText');
    const source = readFileSync(new URL('./PromptText.tsx', import.meta.url), 'utf8');
    // Toggle labels must not enter annotationDom's text-node offsets.
    expect(source).toContain('aria-label={expanded ?');
    expect(source).toContain('observer.disconnect()');
  });
});
