import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ResizeHandle } from './ResizeHandle';

describe('fixed G2 ResizeHandle', () => {
  it('owns the single separator DOM and state class', () => {
    const html = renderToStaticMarkup(<ResizeHandle ariaLabel="调整宽度" dragging />);

    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-orientation="vertical"');
    expect(html).toContain('class="g2-resize-handle is-dragging"');
    expect(html).toContain('class="g2-resize-handle__bar"');
  });

  it('keeps the 4px hit area from changing the panel layout', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const rule = css.match(/\.g2-resize-handle\s*\{[^}]*\}/su)?.[0] ?? '';

    expect(rule).toContain('width: 4px;');
    expect(rule).toContain('margin: 0 -2px;');
    expect(rule).toContain('cursor: col-resize;');
  });

  it('replaces both Notes-local handle geometries with the shared component', () => {
    const notes = readFileSync(new URL('../NotesMode.tsx', import.meta.url), 'utf8');

    expect(notes.match(/<ResizeHandle\b/gu)?.length ?? 0).toBe(2);
    expect(notes).not.toContain("'w-[9px]'");
    expect(notes).not.toContain('w-[10px]');
    expect(notes).not.toContain('w-[3px]');
  });
});
