import type { HTMLAttributes, ReactNode } from 'react';

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  icon?: ReactNode;
  title?: ReactNode;
  hint?: ReactNode;
}

/** Exact React owner for fixed G2 ui/EmptyState.vue. */
export function EmptyState({
  icon,
  title,
  hint,
  children,
  className = '',
  ...props
}: EmptyStateProps) {
  return (
    <div
      {...props}
      className={`g2-empty-state ${className}`.trim()}
      data-ui-owner="g2-empty-state"
    >
      {icon ? <span className="g2-empty-state__icon" aria-hidden="true">{icon}</span> : null}
      {title ? <div className="g2-empty-state__title">{title}</div> : null}
      {hint ? <div className="g2-empty-state__hint">{hint}</div> : null}
      {children}
    </div>
  );
}
