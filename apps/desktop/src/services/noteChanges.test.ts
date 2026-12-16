import { afterEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ emit: vi.fn(async () => {}), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/event', () => native);

import { NOTE_CHANGED_EVENT, publishNoteChange, subscribeNoteChanges } from './noteChanges';

describe('cross-window note changes', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it('notifies the local apply once and broadcasts invalidation without navigation or content', async () => {
    vi.stubGlobal('window', new EventTarget());
    const detach = vi.fn();
    let receive!: (event: { payload: object }) => void;
    native.listen.mockImplementation(async (_name, listener) => { receive = listener; return detach; });
    const changed = vi.fn();
    const unsubscribe = subscribeNoteChanges(changed);
    publishNoteChange({ path: 'A.md', reveal: true }, true);
    expect(changed).toHaveBeenCalledExactlyOnceWith({ path: 'A.md', reveal: true });
    const [name, payload] = native.emit.mock.calls[0] as unknown as [string, { source: string }];
    expect(name).toBe(NOTE_CHANGED_EVENT);
    expect(payload).toEqual({ path: 'A.md', reveal: false, source: expect.any(String) });
    receive({ payload });
    expect(changed).toHaveBeenCalledTimes(1);
    receive({ payload: { path: 'B.md', previousPath: 'A.md', source: 'other-window' } });
    expect(changed).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    unsubscribe();
    expect(detach).toHaveBeenCalledOnce();
    receive({ payload: { path: 'C.md', source: 'other-window' } });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('detaches a native subscription that finishes after unmount', async () => {
    vi.stubGlobal('window', new EventTarget());
    let finish!: (detach: () => void) => void;
    native.listen.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const unsubscribe = subscribeNoteChanges(vi.fn());
    unsubscribe();
    const detach = vi.fn();
    finish(detach);
    await Promise.resolve();
    expect(detach).toHaveBeenCalledOnce();
  });
});
