import type { HTMLAttributes, ReactNode } from 'react';

export type BadgeVariant = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'solid' | 'soft';
export type BadgeSize = 'sm' | 'md' | 'lg';

export interface BadgeProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  variant?: BadgeVariant;
  size?: BadgeSize;
  dot?: boolean;
  children: ReactNode;
}

/** Direct React translation of the Badge primitive loaded by dist-web. */
export function Badge({
  variant = 'neutral',
  size = 'md',
  dot = false,
  className = '',
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      {...props}
      className={`ui-badge ui-badge--${variant} ui-badge--${size} ${className}`.trim()}
      data-badge-variant={variant}
      data-badge-size={size}
    >
      {dot ? <span className="ui-badge__dot" aria-hidden /> : null}
      {children}
    </span>
  );
}
