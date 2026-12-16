import {
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';

import { YunbaoIcon } from './YunbaoIcon';

export type CheckboxProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'checked' | 'children' | 'className' | 'onChange' | 'type'
> & {
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
  children?: ReactNode;
  className?: string;
};

/** Fixed G2 Checkbox primitive: 17px box, accent fill and the shared check icon. */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox({
  checked,
  onCheckedChange,
  children,
  className = '',
  disabled = false,
  readOnly = false,
  ...inputProps
}, ref) {
  return (
    <label
      className={`g2-checkbox${checked ? ' is-on' : ''}${disabled ? ' is-disabled' : ''} ${className}`.trim()}
    >
      <input
        {...inputProps}
        ref={ref}
        className="g2-checkbox__input"
        type="checkbox"
        checked={checked}
        disabled={disabled}
        readOnly={readOnly}
        onChange={(event) => {
          if (!readOnly) onCheckedChange?.(event.target.checked);
        }}
      />
      <span className="g2-checkbox__box" aria-hidden="true">
        {checked ? <YunbaoIcon name="check" role="metadata" /> : null}
      </span>
      {children ? <span className="g2-checkbox__label">{children}</span> : null}
    </label>
  );
});
