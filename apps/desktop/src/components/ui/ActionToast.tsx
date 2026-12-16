import {
  useCallback,
  useEffect,
  useRef,
  type HTMLAttributes,
  type ReactNode,
} from 'react';

import { IconButton } from './IconButton';
import { YunbaoIcon } from './YunbaoIcon';

export interface ActionToastProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children: ReactNode;
  duration?: number;
  dismissLabel?: string;
  onDismiss: () => void;
}

/** Exact React owner for fixed G2 ui/ActionToast.vue. */
export function ActionToast({
  children,
  duration = 8_000,
  dismissLabel = 'Dismiss',
  onDismiss,
  className = '',
  ...props
}: ActionToastProps) {
  const timerRef = useRef<number | null>(null);
  const remainingRef = useRef(duration);
  const deadlineRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startTimer = useCallback((delay: number) => {
    clearTimer();
    remainingRef.current = Math.max(0, delay);
    deadlineRef.current = Date.now() + remainingRef.current;
    timerRef.current = window.setTimeout(onDismiss, remainingRef.current);
  }, [clearTimer, onDismiss]);

  useEffect(() => {
    startTimer(duration);
    return clearTimer;
  }, [clearTimer, duration, startTimer]);

  const pause = () => {
    if (timerRef.current === null) return;
    remainingRef.current = Math.max(0, deadlineRef.current - Date.now());
    clearTimer();
  };

  const resume = () => {
    if (timerRef.current === null) startTimer(remainingRef.current);
  };

  return (
    <div className={`g2-action-toast-host${className ? ` ${className}` : ''}`}>
      <div
        {...props}
        role="status"
        data-surface-owner="g2-action-toast"
        className="g2-action-toast"
        onPointerEnter={pause}
        onPointerLeave={resume}
      >
        <span className="g2-action-toast__body">{children}</span>
        <IconButton
          size="sm"
          label={dismissLabel}
          className="g2-action-toast__close"
          onClick={onDismiss}
        >
          <YunbaoIcon name="close" role="control" />
        </IconButton>
      </div>
    </div>
  );
}
