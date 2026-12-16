import { describe, expect, it, vi } from 'vitest';

import {
  persistLatestNote,
  type NotePersistenceSnapshot,
} from './notePersistence';

const loaded = (
  content: string,
  dirty = true,
): NotePersistenceSnapshot => ({
  selectedPath: 'notes/a.md',
  loadedPath: 'notes/a.md',
  content,
  dirty,
});

describe('persistLatestNote', () => {
  it('stops a transition when the current loaded note cannot be saved', async () => {
    const result = await persistLatestNote({
      getSnapshot: () => loaded('important text'),
      write: async () => {
        throw new Error('disk unavailable');
      },
    });

    expect(result).toMatchObject({ ok: false, reason: 'write-failed' });
  });

  it('never writes when the loaded path does not match the selected path', async () => {
    const write = vi.fn(async () => {});

    await expect(persistLatestNote({
      getSnapshot: () => ({
        selectedPath: 'notes/b.md',
        loadedPath: 'notes/a.md',
        content: 'a contents',
        dirty: true,
      }),
      write,
    })).resolves.toEqual({ ok: false, reason: 'not-loaded' });

    expect(write).not.toHaveBeenCalled();
  });

  it('persists the newer edit when content changes during the first write', async () => {
    let snapshot = loaded('version one');
    const writes: string[] = [];

    const result = await persistLatestNote({
      getSnapshot: () => snapshot,
      write: async (_path, content) => {
        writes.push(content);
        if (content === 'version one') snapshot = loaded('version two');
      },
    });

    expect(result).toMatchObject({ ok: true });
    expect(writes).toEqual(['version one', 'version two']);
  });

  it('does not write a clean note', async () => {
    const write = vi.fn(async () => {});

    await expect(persistLatestNote({
      getSnapshot: () => loaded('already saved', false),
      write,
    })).resolves.toEqual({ ok: true, saved: null });

    expect(write).not.toHaveBeenCalled();
  });

  it('uses the saved identity when a write renames a note with a newer edit', async () => {
    let snapshot = loaded('version one');
    const writes: string[] = [];
    const result = await persistLatestNote({
      getSnapshot: () => snapshot,
      write: async (path, content) => {
        writes.push(path);
        snapshot = { ...snapshot, selectedPath: 'notes/title.md', loadedPath: 'notes/title.md',
          content: content === 'version one' ? 'version two' : content };
        return 'notes/title.md';
      },
    });
    expect(writes).toEqual(['notes/a.md', 'notes/title.md']);
    expect(result).toMatchObject({ ok: true, saved: {
      loadedPath: 'notes/title.md', content: 'version two',
    } });
  });

  it('does not repeat an already stable write solely because it renamed the note', async () => {
    let snapshot = loaded('same text');
    const write = vi.fn(async () => {
      snapshot = { ...snapshot, selectedPath: 'notes/title.md', loadedPath: 'notes/title.md' };
      return 'notes/title.md';
    });
    await expect(persistLatestNote({ getSnapshot: () => snapshot, write })).resolves.toMatchObject({
      ok: true, saved: { loadedPath: 'notes/title.md' },
    });
    expect(write).toHaveBeenCalledTimes(1);
  });
});
