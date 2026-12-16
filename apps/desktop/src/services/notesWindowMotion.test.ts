import { describe, expect, it, vi } from 'vitest';

import { waitForNotesExitAnimation } from './notesWindowMotion';

describe('Notes window exit motion', () => {
  it('waits 150ms before allowing the native window to be destroyed', async () => {
    let complete: (() => void) | undefined;
    const schedule = vi.fn((callback: () => void, delayMs: number) => {
      complete = callback;
      expect(delayMs).toBe(150);
    });

    const waiting = waitForNotesExitAnimation(false, schedule);
    let finished = false;
    void waiting.then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);

    complete?.();
    await expect(waiting).resolves.toBeUndefined();
  });

  it('does not schedule an animation for reduced motion', async () => {
    const schedule = vi.fn();

    await expect(
      waitForNotesExitAnimation(true, schedule),
    ).resolves.toBeUndefined();
    expect(schedule).not.toHaveBeenCalled();
  });
});
