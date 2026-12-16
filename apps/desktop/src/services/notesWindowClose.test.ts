import { describe, expect, it, vi } from 'vitest';

import { createNotesWindowCloseCoordinator } from './notesWindowClose';

describe('Notes window close coordinator', () => {
  it('saves, animates, and closes in order', async () => {
    const events: string[] = [];
    const coordinator = createNotesWindowCloseCoordinator({
      persist: async () => {
        events.push('persist');
        return true;
      },
      beginExitAnimation: () => events.push('animate'),
      waitForExitAnimation: async () => {
        events.push('wait');
      },
      destroyNativeWindow: async () => {
        events.push('destroy');
      },
    });

    await expect(coordinator.requestClose()).resolves.toBe('closed');
    expect(events).toEqual(['persist', 'animate', 'wait', 'destroy']);
    expect(coordinator.nativeCloseAllowed()).toBe(true);
  });

  it('keeps the window open when persistence fails', async () => {
    const beginExitAnimation = vi.fn();
    const destroyNativeWindow = vi.fn();
    const coordinator = createNotesWindowCloseCoordinator({
      persist: async () => false,
      beginExitAnimation,
      waitForExitAnimation: async () => undefined,
      destroyNativeWindow,
    });

    await expect(coordinator.requestClose()).resolves.toBe('save_failed');
    expect(beginExitAnimation).not.toHaveBeenCalled();
    expect(destroyNativeWindow).not.toHaveBeenCalled();
    expect(coordinator.nativeCloseAllowed()).toBe(false);
  });

  it('coalesces repeated native and in-page close requests', async () => {
    let finishPersistence: ((value: boolean) => void) | undefined;
    const persistence = new Promise<boolean>((resolve) => {
      finishPersistence = resolve;
    });
    const destroyNativeWindow = vi.fn(async () => undefined);
    const coordinator = createNotesWindowCloseCoordinator({
      persist: async () => persistence,
      beginExitAnimation: vi.fn(),
      waitForExitAnimation: async () => undefined,
      destroyNativeWindow,
    });

    const first = coordinator.requestClose();
    await expect(coordinator.requestClose()).resolves.toBe('already_closing');
    finishPersistence?.(true);
    await expect(first).resolves.toBe('closed');
    expect(destroyNativeWindow).toHaveBeenCalledOnce();
  });

  it('allows a retry when native close rejects', async () => {
    const destroyNativeWindow = vi.fn()
      .mockRejectedValueOnce(new Error('native close failed'))
      .mockResolvedValueOnce(undefined);
    const coordinator = createNotesWindowCloseCoordinator({
      persist: async () => true,
      beginExitAnimation: vi.fn(),
      waitForExitAnimation: async () => undefined,
      destroyNativeWindow,
    });

    await expect(coordinator.requestClose()).rejects.toThrow('native close failed');
    expect(coordinator.nativeCloseAllowed()).toBe(false);
    await expect(coordinator.requestClose()).resolves.toBe('closed');
  });
});
