import type { HTMLAttributes, ReactNode } from 'react';

import { YunbaoIcon } from './YunbaoIcon';

export type BannerVariant = 'info' | 'warning' | 'danger';

export interface BannerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  variant?: BannerVariant;
  icon?: ReactNode;
  children: ReactNode;
}

/** Exact React owner for fixed G2 ui/Banner.vue. */
export function Banner({
  variant = 'info',
  icon,
  children,
  className = '',
  ...props
}: BannerProps) {
  return (
    <div
      {...props}
      className={`g2-banner g2-banner-${variant} ${className}`.trim()}
      data-surface-owner="g2-banner"
      role="status"
    >
      <span className="g2-banner__icon" aria-hidden="true">
        {icon ?? (
          <YunbaoIcon
            name={variant === 'info' ? 'info' : 'alert-triangle'}
            role="control"
          />
        )}
      </span>
      <span className="g2-banner__text">{children}</span>
    </div>
  );
}
