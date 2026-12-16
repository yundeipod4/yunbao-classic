export interface EventBatcherScheduler {
  requestFrame(callback: () => void): number | null;
  cancelFrame(handle: number): void;
  requestTask(callback: () => void): number;
  cancelTask(handle: number): void;
}

export type FrameEventBatcher<T> = {
  (item: T): void;
  flush(): void;
  discard(predicate: (item: T) => boolean): void;
  dispose(): void;
};

export type FrameEventBatcherOptions = {
  scheduler?: EventBatcherScheduler;
  maxItemsPerFrame?: number;
};

const FALLBACK_TASK_DELAY_MS = 50;
const DEFAULT_MAX_ITEMS_PER_FRAME = 100;

const defaultScheduler: EventBatcherScheduler = {
  requestFrame(callback) {
    return typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(callback)
      : null;
  },
  cancelFrame(handle) {
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(handle);
    }
  },
  requestTask(callback) {
    return setTimeout(callback, FALLBACK_TASK_DELAY_MS) as unknown as number;
  },
  cancelTask(handle) {
    clearTimeout(handle);
  },
};

/**
 * Batch high-frequency render events until the next visual frame. A control
 * event is an ordering barrier: it advances one bounded slice synchronously,
 * then leaves any ordered remainder to the next scheduled slice.
 *
 * This queue deliberately does not coalesce payloads. Yunbao's current
 * `state_patch` transport carries authoritative fields/snapshots without a
 * stream content index and offset, so concatenating them would be lossy.
 */
export function createFrameEventBatcher<T>(
  processBatch: (items: T[]) => void,
  isBatchable: (item: T) => boolean,
  options: FrameEventBatcherOptions = {},
): FrameEventBatcher<T> {
  const scheduler = options.scheduler ?? defaultScheduler;
  const maxItemsPerFrame = Math.max(
    1,
    Math.floor(options.maxItemsPerFrame ?? DEFAULT_MAX_ITEMS_PER_FRAME),
  );
  let pending: T[] = [];
  let head = 0;
  let frameHandle: number | null = null;
  let taskHandle: number | null = null;
  let scheduleVersion = 0;
  let disposed = false;

  const cancelScheduled = (): void => {
    scheduleVersion += 1;
    if (frameHandle !== null) {
      scheduler.cancelFrame(frameHandle);
      frameHandle = null;
    }
    if (taskHandle !== null) {
      scheduler.cancelTask(taskHandle);
      taskHandle = null;
    }
  };

  const pendingCount = (): number => pending.length - head;

  const compactConsumed = (): void => {
    if (head === 0) return;
    if (head >= pending.length) {
      pending = [];
      head = 0;
      return;
    }
    if (head >= 1024 && head * 2 >= pending.length) {
      pending = pending.slice(head);
      head = 0;
    }
  };

  const drain = (all = false): void => {
    cancelScheduled();
    const remaining = pendingCount();
    if (disposed || remaining === 0) return;
    const count = all ? remaining : Math.min(maxItemsPerFrame, remaining);
    const items = pending.slice(head, head + count);
    head += count;
    compactConsumed();
    processBatch(items);
    if (pendingCount() > 0) scheduleDrain();
  };

  const scheduleDrain = (): void => {
    if (disposed || pendingCount() === 0 || frameHandle !== null || taskHandle !== null) {
      return;
    }
    const version = ++scheduleVersion;
    const run = (): void => {
      if (version !== scheduleVersion) return;
      drain();
    };
    frameHandle = scheduler.requestFrame(run);
    taskHandle = scheduler.requestTask(run);
  };

  const enqueue = ((item: T) => {
    if (disposed) return;
    pending.push(item);
    if (isBatchable(item)) {
      scheduleDrain();
      return;
    }
    drain();
  }) as FrameEventBatcher<T>;

  enqueue.flush = (): void => {
    if (!disposed) drain(true);
  };
  enqueue.discard = (predicate): void => {
    if (disposed || pendingCount() === 0) return;
    pending = pending.slice(head).filter((item) => !predicate(item));
    head = 0;
    if (pending.length === 0) cancelScheduled();
  };
  enqueue.dispose = (): void => {
    if (disposed) return;
    disposed = true;
    cancelScheduled();
    pending = [];
    head = 0;
  };

  return enqueue;
}
