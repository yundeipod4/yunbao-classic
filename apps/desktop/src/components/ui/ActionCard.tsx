import type { ButtonHTMLAttributes, ReactNode } from 'react';

import { YunbaoIcon } from './YunbaoIcon';

export interface ActionCardProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  leading?: ReactNode;
  badge?: ReactNode;
  hint?: ReactNode;
  selected?: boolean;
  children: ReactNode;
}

/** Exact React owner for fixed G2 ui/ActionCard.vue. */
export function ActionCard({
  leading,
  badge,
  hint,
  selected = false,
  children,
  className = '',
  type = 'button',
  ...props
}: ActionCardProps) {
  return (
    <button
      {...props}
      type={type}
      className={`g2-action-card${selected ? ' is-selected' : ''}${className ? ` ${className}` : ''}`}
      data-surface-owner="g2-action-card"
      aria-pressed={selected}
    >
      {leading ? <span className="g2-action-card__leading">{leading}</span> : null}
      <span className="g2-action-card__text">
        <span className="g2-action-card__title">
          {children}
          {badge}
        </span>
        {hint ? <span className="g2-action-card__hint">{hint}</span> : null}
      </span>
      <YunbaoIcon name="chevron_right" role="navigation" className="g2-action-card__chevron" />
    </button>
  );
}
