import type { ReactNode } from 'react';

export type LinkVariant = 'default' | 'muted';

export type LinkProps = {
  href?: string;
  variant?: LinkVariant;
  external?: boolean;
  children: ReactNode;
  className?: string;
  title?: string;
};

/** Exact React owner for fixed G2 ui/Link.vue. */
export function Link({
  href,
  variant = 'default',
  external = false,
  children,
  className = '',
  title,
}: LinkProps) {
  const classes = `g2-link g2-link--${variant} ${className}`.trim();
  if (!href) {
    return (
      <span className={classes} data-ui-owner="g2-link" title={title}>
        {children}
      </span>
    );
  }
  return (
    <a
      className={classes}
      data-ui-owner="g2-link"
      href={href}
      target={external ? '_blank' : undefined}
      rel={external ? 'noopener noreferrer' : undefined}
      title={title}
    >
      {children}
    </a>
  );
}
