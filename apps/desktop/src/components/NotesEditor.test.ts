import { describe, expect, it, vi } from 'vitest';

import { noteViewportTopOffset, resolveNoteViewportOffset } from './NotesEditor';

describe('noteViewportTopOffset', () => {
  it('uses the actual visible top rather than CodeMirror viewport overscan', () => {
    const lineBlockAtHeight = vi.fn(() => ({ from: 240 }));
    const offset = noteViewportTopOffset({
      documentTop: -80,
      scrollDOM: {
        getBoundingClientRect: () => ({ top: 40 }),
      },
      lineBlockAtHeight,
    } as never);

    expect(lineBlockAtHeight).toHaveBeenCalledWith(120);
    expect(offset).toBe(240);
  });

  it('clamps the measured height at the top of the document', () => {
    const lineBlockAtHeight = vi.fn(() => ({ from: 0 }));
    noteViewportTopOffset({
      documentTop: 60,
      scrollDOM: {
        getBoundingClientRect: () => ({ top: 40 }),
      },
      lineBlockAtHeight,
    } as never);

    expect(lineBlockAtHeight).toHaveBeenCalledWith(0);
  });
});

describe('resolveNoteViewportOffset', () => {
  it('keeps a document-map click and the active marker on the same source offset', () => {
    expect(resolveNoteViewportOffset(240, 960)).toBe(960);
  });

  it('returns to the actual viewport position after the navigation anchor is released', () => {
    expect(resolveNoteViewportOffset(240, null)).toBe(240);
  });
});
