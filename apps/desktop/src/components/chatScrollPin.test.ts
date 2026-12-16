import { describe, expect, it, vi } from 'vitest';

import { createLatestScrollPinController } from './chatScrollPin';

describe('latest scroll pin controller', () => {
  it('coalesces repeated resize requests into one frame writer', () => {
    let now = 0;
    let nextFrameId = 1;
    const frames = new Map<number, FrameRequestCallback>();
    const requestFrame = vi.fn((callback: FrameRequestCallback) => {
      const id = nextFrameId;
      nextFrameId += 1;
      frames.set(id, callback);
      return id;
    });
    const cancelFrame = vi.fn((id: number) => frames.delete(id));
    const controller = createLatestScrollPinController({
      now: () => now,
      requestFrame,
      cancelFrame,
    });
    const target = { scrollHeight: 1000, clientHeight: 300, scrollTop: 0 };

    controller.pin(target);
    expect(target.scrollTop).toBe(700);
    expect(frames).toHaveLength(1);

    target.scrollHeight = 1100;
    controller.pin(target);
    expect(frames).toHaveLength(1);
    expect(requestFrame).toHaveBeenCalledTimes(1);

    const [frameId, callback] = [...frames.entries()][0]!;
    frames.delete(frameId);
    now = 16;
    callback(now);
    expect(target.scrollTop).toBe(800);
    expect(frames).toHaveLength(1);
  });

  it('cancels the only pending writer when the reader takes control', () => {
    const frames = new Map<number, FrameRequestCallback>();
    const cancelFrame = vi.fn((id: number) => frames.delete(id));
    const controller = createLatestScrollPinController({
      now: () => 0,
      requestFrame: (callback) => {
        frames.set(1, callback);
        return 1;
      },
      cancelFrame,
    });

    controller.pin({ scrollHeight: 900, clientHeight: 300, scrollTop: 0 });
    controller.cancel();

    expect(cancelFrame).toHaveBeenCalledWith(1);
    expect(frames).toHaveLength(0);
    expect(controller.active()).toBe(false);
  });
});
