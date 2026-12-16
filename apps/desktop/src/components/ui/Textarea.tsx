import {
  forwardRef,
  type TextareaHTMLAttributes,
} from 'react';

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  error?: boolean;
};

/** Fixed G2 Textarea primitive: 84px minimum with the shared input surface. */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({
  error = false,
  className = '',
  rows = 3,
  ...textareaProps
}, ref) {
  return (
    <textarea
      {...textareaProps}
      ref={ref}
      rows={rows}
      aria-invalid={error || undefined}
      className={`yunbao-g2-textarea${error ? ' has-error' : ''} ${className}`.trim()}
    />
  );
});
