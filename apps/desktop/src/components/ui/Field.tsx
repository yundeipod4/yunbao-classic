import type { HTMLAttributes, ReactNode } from 'react';

export interface FieldProps extends HTMLAttributes<HTMLDivElement> {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
}

/** Exact React translation of fixed G2 ui/Field.vue. */
export function Field({
  label,
  hint,
  error,
  children,
  className = '',
  ...props
}: FieldProps) {
  return (
    <div
      {...props}
      className={`g2-field${error ? ' has-error' : ''} ${className}`.trim()}
      data-ui-owner="g2-field"
    >
      {label ? <label className="g2-field__label">{label}</label> : null}
      {children}
      {error ? <span className="g2-field__error">{error}</span> : null}
      {!error && hint ? <span className="g2-field__hint">{hint}</span> : null}
    </div>
  );
}
