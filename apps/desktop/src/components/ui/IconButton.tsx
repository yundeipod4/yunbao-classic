import {
  forwardRef,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import { G2Tooltip } from './G2Tooltip';

export type IconButtonSize = 'sm' | 'md' | 'lg';

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  size?: IconButtonSize;
  label: string;
  children: ReactNode;
};

/** Direct React translation of the IconButton primitive loaded by dist-web. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({
  size = 'md',
  label,
  children,
  className = '',
  style,
  title,
  type = 'button',
  ...buttonProps
}, ref) {
  return (
    <G2Tooltip content={title ?? label}>
      <button
        {...buttonProps}
        ref={ref}
        type={type}
        aria-label={label}
        data-icon-button-size={size}
        className={`ui-icon-button ui-icon-button--${size} ${className}`.trim()}
        style={style}
      >
        {children}
      </button>
    </G2Tooltip>
  );
});
