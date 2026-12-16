import { forwardRef, type HTMLAttributes } from 'react';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  elevated?: boolean;
  size?: 'sm' | 'md';
}

/** Exact React owner for fixed G2 ui/Card.vue. */
export const Card = forwardRef<HTMLDivElement, CardProps>(function Card(
  { elevated = false, size = 'md', className = '', ...props },
  ref,
) {
  return (
    <div
      {...props}
      ref={ref}
      className={`ui-card ui-card--${size}${elevated ? ' is-elevated' : ''} ${className}`.trim()}
      data-surface-owner="ui-card"
    />
  );
});

export function CardHead({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={`${className} ui-card__head`.trim()} />;
}

export const CardBody = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function CardBody({ className = '', ...props }, ref) {
    return <div {...props} ref={ref} className={`${className} ui-card__body`.trim()} />;
  },
);

export function CardFoot({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={`${className} ui-card__foot`.trim()} />;
}
