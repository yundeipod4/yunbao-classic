import { useEffect, useRef, type ReactNode } from 'react';

interface UndoToastProps {
  children: ReactNode;
  duration?: number;
  onDismiss: () => void;
}

/** Exact React translation of fixed G2 ChatPane's transient undo notice. */
export function UndoToast({ children, duration = 3_000, onDismiss }: UndoToastProps) {
  const dismissRef = useRef(onDismiss);

  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    const dismissTimer = window.setTimeout(() => dismissRef.current(), duration);
    return () => window.clearTimeout(dismissTimer);
  }, [duration]);

  return (
    <div
      className="undo-toast"
      data-surface-owner="g2-undo-toast"
      role="status"
      aria-live="polite"
    >
      <span className="undo-toast-text">{children}</span>
    </div>
  );
}
