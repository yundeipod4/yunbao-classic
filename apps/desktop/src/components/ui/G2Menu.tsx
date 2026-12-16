import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
} from 'react';
import { forwardRef, useImperativeHandle } from 'react';
import { useOpenMenuRef } from './menuPresence';

function classes(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

export type G2MenuAnchorRect = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export type G2MenuMeasuredSize = {
  width: number;
  height: number;
};

export type G2MenuViewport = {
  width: number;
  height: number;
};

export function positionG2AnchoredMenu(
  anchor: G2MenuAnchorRect,
  menu: G2MenuMeasuredSize,
  viewport: G2MenuViewport,
): { top: number; left: number } {
  const gap = 4;
  const margin = 8;
  let top = anchor.bottom + gap;
  if (top + menu.height > viewport.height - margin) {
    top = Math.max(margin, anchor.top - menu.height - gap);
  }
  let left = anchor.left;
  if (left + menu.width > viewport.width - margin) {
    left = Math.max(margin, anchor.right - menu.width);
  }
  left = Math.max(margin, Math.min(left, viewport.width - menu.width - margin));
  top = Math.max(margin, Math.min(top, viewport.height - menu.height - margin));
  return {
    top: Math.round(top),
    left: Math.round(left),
  };
}

export type G2MenuProps = HTMLAttributes<HTMLDivElement> & {
  /** For retained DOM (e.g. selection bubbles); conditional menus default open. */
  open?: boolean;
};

export const G2Menu = forwardRef<HTMLDivElement, G2MenuProps>(function G2Menu({
  className,
  role = 'menu',
  open = true,
  onKeyDown,
  ...props
}, ref) {
  const [root, attach] = useOpenMenuRef<HTMLDivElement>(open);
  useImperativeHandle(ref, () => root.current!, [root]);
  return (
    <div
      {...props}
      ref={attach}
      role={role}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || role !== 'menu' || event.nativeEvent.isComposing
          || event.nativeEvent.keyCode === 229
          || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          '[role="menuitem"]:not(:disabled):not([aria-disabled="true"]), [role="menuitemradio"]:not(:disabled):not([aria-disabled="true"])',
        )).filter(item => item.closest('[role="menu"]') === event.currentTarget
          && !item.closest('[hidden], [inert]') && item.getClientRects().length > 0);
        if (!items.length) return;
        event.preventDefault();
        const current = items.findIndex(item => item === document.activeElement || item.contains(document.activeElement));
        const direction = event.key === 'ArrowUp' ? -1 : 1;
        const next = event.key === 'Home' || (current < 0 && direction > 0) ? 0
          : event.key === 'End' || current < 0 ? items.length - 1
            : (current + direction + items.length) % items.length;
        items[next].focus();
      }}
      data-surface-owner="ui-menu"
      className={classes('ui-menu', className)}
    />
  );
});

export type G2MenuItemProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  active?: boolean;
  danger?: boolean;
  size?: 'md' | 'lg';
};

export const G2MenuItem = forwardRef<HTMLButtonElement, G2MenuItemProps>(function G2MenuItem({
  active = false,
  danger = false,
  size = 'md',
  className,
  type = 'button',
  role = 'menuitem',
  ...props
}, ref) {
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      role={role}
      className={classes(
        'ui-menu-item',
        `ui-menu-item--${size}`,
        active && 'is-active',
        danger && 'is-danger',
        className,
      )}
    />
  );
});

export function G2MenuSeparator({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      role="separator"
      className={classes('ui-menu-sep', className)}
    />
  );
}
