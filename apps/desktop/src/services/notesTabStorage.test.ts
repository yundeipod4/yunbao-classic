import { describe, expect, it } from 'vitest';

import {
  GLOBAL_NOTES_TABS_KEY,
  NOTES_WINDOW_STATE_KEY,
  readGlobalNotesTabs,
  readNotesWindowState,
  writeGlobalNotesTabs,
  writeNotesWindowState,
  type NotesTabStorage,
} from './notesTabStorage';

class MemoryStorage implements NotesTabStorage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe('global Notes companion tab storage', () => {
  it('migrates per-workspace tab keys once into one product-level list', () => {
    const storage = new MemoryStorage();
    storage.setItem('yunbao.notesRuns.ws_b', JSON.stringify(['run_b', 'shared']));
    storage.setItem('yunbao.notesRunId.ws_a', 'run_a');

    expect(readGlobalNotesTabs(storage)).toEqual(['run_a', 'run_b', 'shared']);
    expect(JSON.parse(storage.getItem(GLOBAL_NOTES_TABS_KEY) ?? '[]')).toEqual([
      'run_a',
      'run_b',
      'shared',
    ]);

    storage.setItem('yunbao.notesRuns.ws_c', JSON.stringify(['late_run']));
    expect(readGlobalNotesTabs(storage)).toEqual(['run_a', 'run_b', 'shared']);
  });

  it('deduplicates the persisted global order', () => {
    const storage = new MemoryStorage();
    writeGlobalNotesTabs(storage, ['run_2', 'run_1', 'run_2']);

    expect(readGlobalNotesTabs(storage)).toEqual(['run_2', 'run_1']);
  });
});

describe('Notes child-window state', () => {
  it('falls back to an empty state for malformed JSON', () => {
    const storage = new MemoryStorage();
    storage.setItem(NOTES_WINDOW_STATE_KEY, '{broken');

    expect(readNotesWindowState(storage)).toEqual({
      runIds: [],
      activeRunId: null,
      activeNotePath: null,
    });
  });

  it('deduplicates run IDs and rejects an active run outside the list', () => {
    const storage = new MemoryStorage();
    storage.setItem(NOTES_WINDOW_STATE_KEY, JSON.stringify({
      runIds: ['run_2', 'run_1', 'run_2', '', 7],
      activeRunId: 'missing',
      activeNotePath: '目录/笔记.md',
    }));

    expect(readNotesWindowState(storage)).toEqual({
      runIds: ['run_2', 'run_1'],
      activeRunId: null,
      activeNotePath: '目录/笔记.md',
    });
  });

  it('persists explicit tab removal and the next active run', () => {
    const storage = new MemoryStorage();
    writeNotesWindowState(storage, {
      runIds: ['run_1', 'run_2'],
      activeRunId: 'run_2',
      activeNotePath: '旧.md',
    });
    writeNotesWindowState(storage, {
      runIds: ['run_1'],
      activeRunId: 'run_1',
      activeNotePath: '新.md',
    });

    expect(readNotesWindowState(storage)).toEqual({
      runIds: ['run_1'],
      activeRunId: 'run_1',
      activeNotePath: '新.md',
    });
  });
});
