import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  persistActiveNoteBeforeTransition,
  setActiveNotesPersistenceGate,
} from './notesPersistenceGate';

afterEach(() => {
  setActiveNotesPersistenceGate(null);
});

describe('notesPersistenceGate', () => {
  it('allows transitions when notes mode is not mounted', async () => {
    await expect(persistActiveNoteBeforeTransition()).resolves.toBe(true);
  });

  it('forwards the active note persistence result', async () => {
    const gate = vi.fn(async () => false);
    setActiveNotesPersistenceGate(gate);

    await expect(persistActiveNoteBeforeTransition()).resolves.toBe(false);
    expect(gate).toHaveBeenCalledOnce();
  });

  it('does not let an old cleanup remove a newer gate', async () => {
    const firstCleanup = setActiveNotesPersistenceGate(async () => false);
    setActiveNotesPersistenceGate(async () => true);
    firstCleanup();

    await expect(persistActiveNoteBeforeTransition()).resolves.toBe(true);
  });
});
