import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';

type ResizablePanelOptions = {
  storageKey: string;
  defaultWidth: number;
  min: number;
  max: number;
  width: number;
  reverse?: boolean;
  onWidthChange: (width: number) => void;
};

type ActiveDrag = {
  element: HTMLElement;
  pointerId: number;
  previousCursor: string;
  previousUserSelect: string;
  onMove: (event: PointerEvent) => void;
  onEnd: () => void;
};

export function readResizablePanelWidth(storageKey: string): number | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null) return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function writeResizablePanelWidth(storageKey: string, width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(storageKey, String(width));
  } catch {
    // Storage can be unavailable in a private WebView. Resizing still works in-memory.
  }
}

export function clampResizablePanelWidth(
  width: number,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  const value = Number.isFinite(width) ? width : fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

/** React port of fixed-G2 useResizable: one drag, clamp and persistence owner. */
export function useResizablePanel(options: ResizablePanelOptions): {
  dragging: boolean;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
} {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const activeDragRef = useRef<ActiveDrag | null>(null);
  const [dragging, setDragging] = useState(false);

  const finishDrag = useCallback(() => {
    const active = activeDragRef.current;
    if (!active) return;
    activeDragRef.current = null;
    active.element.removeEventListener('pointermove', active.onMove);
    active.element.removeEventListener('pointerup', active.onEnd);
    active.element.removeEventListener('pointercancel', active.onEnd);
    try {
      active.element.releasePointerCapture(active.pointerId);
    } catch {
      // Pointer capture can already be released by the WebView.
    }
    if (typeof document !== 'undefined') {
      document.body.style.cursor = active.previousCursor;
      document.body.style.userSelect = active.previousUserSelect;
    }
    setDragging(false);
  }, []);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    finishDrag();

    const startX = event.clientX;
    const initial = optionsRef.current;
    const startWidth = clampResizablePanelWidth(
      initial.width,
      initial.min,
      initial.max,
      initial.defaultWidth,
    );
    const element = event.currentTarget;
    const pointerId = event.pointerId;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;

    const onMove = (moveEvent: PointerEvent) => {
      const current = optionsRef.current;
      const delta = moveEvent.clientX - startX;
      const next = clampResizablePanelWidth(
        startWidth + (current.reverse ? -delta : delta),
        current.min,
        current.max,
        current.defaultWidth,
      );
      current.onWidthChange(next);
      writeResizablePanelWidth(current.storageKey, next);
    };
    const onEnd = () => finishDrag();

    activeDragRef.current = {
      element,
      pointerId,
      previousCursor,
      previousUserSelect,
      onMove,
      onEnd,
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    try {
      element.setPointerCapture(pointerId);
    } catch {
      // setPointerCapture is absent in a few WebView/test environments.
    }
    element.addEventListener('pointermove', onMove);
    element.addEventListener('pointerup', onEnd);
    element.addEventListener('pointercancel', onEnd);
    setDragging(true);
  }, [finishDrag]);

  useEffect(() => finishDrag, [finishDrag]);

  return { dragging, onPointerDown };
}
