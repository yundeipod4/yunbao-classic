import type { HTMLAttributes } from 'react';

export interface DividerProps extends HTMLAttributes<HTMLElement> {
  vertical?: boolean;
}

/** Exact React translation of fixed G2 ui/Divider.vue. */
export function Divider({ vertical = false, className = '', ...props }: DividerProps) {
  if (vertical) {
    return (
      <span
        {...props}
        className={`g2-divider-v ${className}`.trim()}
        aria-hidden="true"
        data-ui-owner="g2-divider"
      />
    );
  }

  return (
    <hr
      {...props}
      className={`g2-divider ${className}`.trim()}
      data-ui-owner="g2-divider"
    />
  );
}
