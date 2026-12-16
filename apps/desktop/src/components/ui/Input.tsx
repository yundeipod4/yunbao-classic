import {
  forwardRef,
  type InputHTMLAttributes,
} from 'react';

export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & {
  size?: 'sm' | 'md';
  error?: boolean;
};

/** Direct React translation of the Input primitive loaded by dist-web. */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({
  size = 'md',
  error = false,
  className = '',
  type = 'text',
  ...inputProps
}, ref) {
  return (
    <input
      {...inputProps}
      ref={ref}
      type={type}
      aria-invalid={error || undefined}
      className={`ui-input ui-input--${size}${error ? ' has-error' : ''} ${className}`.trim()}
    />
  );
});
