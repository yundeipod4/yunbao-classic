import { describe, expect, it } from 'vitest';
import { readStartupSelection, resolveStartupSelection, writeStartupSelection } from './startupSessionSelection';

describe('startup session selection', () => {
  it('only restores an existing ordinary unarchived session', () => {
    const saved = { kind: 'session' as const, runId: 'a' };
    expect(resolveStartupSelection(saved, [{ run_id: 'a' }])).toEqual(saved);
    for (const records of [[], [{ run_id: 'a', archived: true }], [{ run_id: 'a', is_notes: true }],
      [{ run_id: 'a', conversation_scope: 'note_companion' }]]) {
      expect(resolveStartupSelection(saved, records)).toEqual({ kind: 'new' });
    }
    expect(resolveStartupSelection({ kind: 'new' }, [{ run_id: 'a' }])).toEqual({ kind: 'new' });
  });

  it('stores selection only, never an old composer draft', () => {
    let value: string | null = null;
    const storage = { getItem: () => value, setItem: (_key: string, next: string) => { value = next; } };
    expect(readStartupSelection(storage)).toBeNull();
    writeStartupSelection(storage, { kind: 'session', runId: 'a' });
    expect(readStartupSelection(storage)).toEqual({ kind: 'session', runId: 'a' });
    writeStartupSelection(storage, { kind: 'new' });
    expect(readStartupSelection(storage)).toEqual({ kind: 'new' });
    writeStartupSelection(storage, { kind: 'new', runId: 'unsent-research' });
    expect(resolveStartupSelection(readStartupSelection(storage), [])).toEqual({ kind: 'new', runId: 'unsent-research' });
    for (const malformed of ['{', 'null', '{"kind":"session"}', '{"kind":"session","runId":5}']) {
      value = malformed;
      expect(readStartupSelection(storage)).toBeNull();
    }
  });

  it('surfaces unavailable storage rather than reporting a saved choice', () => {
    const storage = { getItem: () => { throw new Error('unavailable'); }, setItem: () => { throw new Error('unavailable'); } };
    expect(() => readStartupSelection(storage)).toThrow('unavailable');
    expect(() => writeStartupSelection(storage, { kind: 'new' })).toThrow('unavailable');
  });
});
