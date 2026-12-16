import {
  forwardRef,
  type ButtonHTMLAttributes,
  type MouseEvent,
} from 'react';

export type SwitchProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'aria-checked' | 'onChange' | 'role'
> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
};

/** Fixed G2 Switch primitive: 36×20 track with a 16px translating thumb. */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch({
  checked,
  onCheckedChange,
  label,
  className = '',
  disabled = false,
  onClick,
  type = 'button',
  ...buttonProps
}, ref) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (!event.defaultPrevented) onCheckedChange(!checked);
  };

  return (
    <button
      {...buttonProps}
      ref={ref}
      type={type}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={handleClick}
      className={`g2-switch${checked ? ' is-on' : ''} ${className}`.trim()}
    >
      <span className="g2-switch__thumb" />
    </button>
  );
});
