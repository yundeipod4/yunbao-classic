import { describe, expect, it } from 'vitest';
import type { WorkspaceNote } from '../services/notesApi';
import { mergeNotesPreservingOrder } from './noteListState';

const note = (path: string, mtime: number): WorkspaceNote => ({
  path,
  name: path.replace(/\.md$/, ''),
  mtime,
  preview: '',
});

describe('mergeNotesPreservingOrder', () => {
  it('keeps the visible order when saving changes a note mtime', () => {
    const current = [note('a.md', 30), note('b.md', 20), note('c.md', 10)];
    const incoming = [note('c.md', 40), note('a.md', 30), note('b.md', 20)];

    expect(mergeNotesPreservingOrder(current, incoming).map((item) => item.path)).toEqual([
      'a.md',
      'b.md',
      'c.md',
    ]);
    expect(mergeNotesPreservingOrder(current, incoming)[2]?.mtime).toBe(40);
  });

  it('drops deleted notes and appends newly created notes', () => {
    const current = [note('a.md', 30), note('b.md', 20)];
    const incoming = [note('new.md', 40), note('b.md', 20)];

    expect(mergeNotesPreservingOrder(current, incoming).map((item) => item.path)).toEqual([
      'b.md',
      'new.md',
    ]);
  });
});
