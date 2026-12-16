import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';

export interface PillProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  clickable?: boolean;
  active?: boolean;
  ariaPressed?: boolean;
  children: ReactNode;
}

/** Exact React translation of fixed G2 ui/Pill.vue. */
export const Pill = forwardRef<HTMLButtonElement, PillProps>(function Pill({
  clickable = true,
  active = false,
  disabled = false,
  ariaPressed,
  className = '',
  children,
  onClick,
  ...props
}: PillProps, ref) {
  const classes = `g2-pill${active ? ' is-active' : ''} ${className}`.trim();

  if (!clickable) {
    return (
      <span className={classes} data-ui-owner="g2-pill">
        {children}
      </span>
    );
  }

  return (
    <button
      {...props}
      ref={ref}
      type="button"
      className={classes}
      disabled={disabled}
      aria-pressed={ariaPressed}
      data-ui-owner="g2-pill"
      onClick={onClick}
    >
      {children}
    </button>
  );
});
