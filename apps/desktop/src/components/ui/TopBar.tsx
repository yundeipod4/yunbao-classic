import type { HTMLAttributes, ReactNode } from 'react';

export interface TopBarProps extends HTMLAttributes<HTMLElement> {
  actions?: ReactNode;
}

/** Exact React owner for the fixed G2 application topbar. */
export function TopBar({
  actions,
  children,
  className = '',
  ...props
}: TopBarProps) {
  return (
    <header
      {...props}
      className={`g2-topbar${className ? ` ${className}` : ''}`}
      data-surface-owner="g2-topbar"
    >
      <div className="g2-topbar__title">{children}</div>
      <div className="g2-topbar__actions">{actions}</div>
    </header>
  );
}
