import {
  forwardRef,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';

import {
  BTN_BASE,
  BTN_VARIANT_DANGER,
  BTN_VARIANT_DANGER_SOFT,
  BTN_VARIANT_GHOST,
  BTN_VARIANT_INVERTED,
  BTN_VARIANT_PRIMARY,
  BTN_VARIANT_SECONDARY,
} from './buttonStyles';
import { G2Spinner } from './G2Spinner';
import { YunbaoIcon, type YunbaoIconName } from './YunbaoIcon';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-soft' | 'inverted';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANT_CLASS: Readonly<Record<ButtonVariant, string>> = Object.freeze({
  primary: BTN_VARIANT_PRIMARY,
  secondary: BTN_VARIANT_SECONDARY,
  ghost: BTN_VARIANT_GHOST,
  inverted: BTN_VARIANT_INVERTED,
  danger: BTN_VARIANT_DANGER,
  'danger-soft': BTN_VARIANT_DANGER_SOFT,
});

const CAPSULE_CLASS: Readonly<Record<ButtonVariant, string>> = Object.freeze({
  primary: 'cbtn--primary', secondary: 'cbtn--default', ghost: 'cbtn--default',
  inverted: 'cbtn--primary', danger: 'cbtn--danger-soft', 'danger-soft': 'cbtn--danger-soft',
});

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  capsule?: boolean;
  shortcut?: ReactNode;
  shortcutIcons?: readonly YunbaoIconName[];
  children: ReactNode;
};

/** Direct React translation of the Button primitive loaded by dist-web. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  capsule = false,
  shortcut,
  shortcutIcons,
  disabled = false,
  className = '',
  type = 'button',
  children,
  ...buttonProps
}, ref) {
  return (
    <button
      {...buttonProps}
      ref={ref}
      type={type}
      disabled={disabled || loading}
      data-button-variant={variant}
      data-button-size={size}
      data-button-loading={loading || undefined}
      aria-busy={loading || undefined}
      className={`${capsule
        ? `cbtn ${CAPSULE_CLASS[variant]}`
        : `${BTN_BASE} ${VARIANT_CLASS[variant]} ui-button--${size}`}${loading ? ' is-loading' : ''} ${className}`.trim()}
    >
      {loading ? (
        <G2Spinner size="sm" className="ui-button__spinner" aria-hidden />
      ) : null}
      <span className={capsule ? 'cbtn-label' : 'ui-button__content'}>{children}</span>
      {capsule && (shortcut || shortcutIcons?.length) ? (
        <span className={`cbtn-cap${(shortcutIcons?.length ?? 0) > 1 ? ' cbtn-cap--combo' : ''}`}>
          {shortcut ? <span className="cbtn-cap-text">{shortcut}</span> : null}
          {shortcutIcons?.map(name => <span className="cbtn-cap-key" key={name}><YunbaoIcon name={name} role="metadata" /></span>)}
        </span>
      ) : null}
    </button>
  );
});
