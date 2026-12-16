import type { HTMLAttributes, ReactNode } from 'react';

import { IconButton } from './IconButton';
import { YunbaoIcon, type YunbaoIconName } from './YunbaoIcon';

export type G2ToastVariant = 'info' | 'success' | 'warning' | 'danger';

const VARIANT_ICON: Readonly<Record<G2ToastVariant, YunbaoIconName>> = Object.freeze({
  info: 'info',
  success: 'check',
  warning: 'alert-triangle',
  danger: 'close',
});

export interface G2ToastProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'title'> {
  variant?: G2ToastVariant;
  title: ReactNode;
  message?: ReactNode;
  children?: ReactNode;
  dismissLabel?: string;
  onDismiss: () => void;
  className?: string;
}

/** Byte-for-byte DOM translation of fixed G2 ui/Toast.vue. */
export function G2Toast({
  variant = 'info',
  title,
  message,
  children,
  dismissLabel = 'Dismiss',
  onDismiss,
  className = '',
  ...surfaceProps
}: G2ToastProps) {
  return (
    <div
      {...surfaceProps}
      className={`g2-toast g2-toast--${variant} ${className}`.trim()}
      data-surface-owner="g2-toast"
      data-toast-variant={variant}
      role={variant === 'danger' ? 'alert' : 'status'}
    >
      <span className="g2-toast__icon" aria-hidden>
        <YunbaoIcon name={VARIANT_ICON[variant]} role="control" />
      </span>
      <div className="g2-toast__body">
        <div className="g2-toast__title">{title}</div>
        {message ? <div className="g2-toast__message">{message}</div> : null}
        {children}
      </div>
      <IconButton
        className="g2-toast__close"
        size="sm"
        label={dismissLabel}
        onClick={onDismiss}
      >
        <YunbaoIcon name="close" role="control" />
      </IconButton>
    </div>
  );
}

export interface G2TooltipBubbleProps {
  children: ReactNode;
  className?: string;
}

/** Fixed G2 Tooltip bubble surface for non-triggered status hints. */
export function G2TooltipBubble({ children, className = '' }: G2TooltipBubbleProps) {
  return (
    <div
      className={`g2-tooltip-bubble ${className}`.trim()}
      data-surface-owner="g2-tooltip"
      role="tooltip"
    >
      {children}
    </div>
  );
}
