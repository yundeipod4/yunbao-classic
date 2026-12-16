export interface ScrollPinTarget {
  readonly scrollHeight: number;
  readonly clientHeight: number;
  scrollTop: number;
}

export interface ScrollPinScheduler {
  now: () => number;
  requestFrame: (callback: FrameRequestCallback) => number;
  cancelFrame: (frameId: number) => void;
}

const browserScrollPinScheduler: ScrollPinScheduler = {
  now: () => performance.now(),
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (frameId) => cancelAnimationFrame(frameId),
};

/**
 * Keeps exactly one writer responsible for pinning a following transcript.
 * Repeated ResizeObserver notifications extend the current pin window instead
 * of starting competing animation-frame loops.
 */
export function createLatestScrollPinController(
  scheduler: ScrollPinScheduler = browserScrollPinScheduler,
) {
  let target: ScrollPinTarget | null = null;
  let frameId: number | null = null;
  let deadline = 0;
  let previousDestination: number | null = null;
  let stableFrames = 0;

  const clearState = () => {
    target = null;
    frameId = null;
    deadline = 0;
    previousDestination = null;
    stableFrames = 0;
  };

  const cancel = () => {
    if (frameId !== null) scheduler.cancelFrame(frameId);
    clearState();
  };

  const writeLatest = () => {
    frameId = null;
    if (!target) return;

    const destination = Math.max(0, target.scrollHeight - target.clientHeight);
    target.scrollTop = destination;
    stableFrames = previousDestination !== null
      && Math.abs(destination - previousDestination) <= 1
      ? stableFrames + 1
      : 0;
    previousDestination = destination;

    if (stableFrames < 3 && scheduler.now() < deadline) {
      frameId = scheduler.requestFrame(writeLatest);
      return;
    }
    clearState();
  };

  return {
    pin(nextTarget: ScrollPinTarget, durationMs = 520) {
      if (target && target !== nextTarget) cancel();
      target = nextTarget;
      deadline = Math.max(deadline, scheduler.now() + durationMs);
      stableFrames = 0;
      if (frameId !== null) return;
      writeLatest();
    },
    cancel,
    active: () => target !== null || frameId !== null,
  };
}
