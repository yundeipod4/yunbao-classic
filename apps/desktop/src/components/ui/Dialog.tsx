import {
  createContext,
  useContext,
  useLayoutEffect,
  useSyncExternalStore,
  useId,
  useRef,
  type ReactNode,
  type CSSProperties,
  type KeyboardEventHandler,
} from 'react';
import { createPortal } from 'react-dom';

import { IconButton } from './IconButton';
import { YunbaoIcon } from './YunbaoIcon';

type OpenDialog = { id: string; ancestors: readonly string[]; panel: HTMLElement };
let openDialogs: readonly OpenDialog[] = [];
const dialogSubscribers = new Set<() => void>();
const DialogAncestors = createContext<readonly string[]>([]);
const subscribeDialogs = (listener: () => void) => {
  dialogSubscribers.add(listener);
  return () => { dialogSubscribers.delete(listener); };
};
const dialogSnapshot = () => openDialogs;
const serverDialogs: readonly OpenDialog[] = [];
const topDialog = () => openDialogs.at(-1);
/** Background decision cards must not consume a dialog's keyboard gestures. */
export const hasOpenDialog = () => openDialogs.length > 0;
function registerDialog(dialog: OpenDialog) {
  // React commits child effects first. An initially nested parent belongs below
  // its descendants; later openings append just as Kimi's H3e/QD stack does.
  const child = openDialogs.findIndex(entry => entry.ancestors.includes(dialog.id));
  const index = child < 0 ? openDialogs.length : child;
  openDialogs = [...openDialogs.slice(0, index), dialog, ...openDialogs.slice(index)];
  dialogSubscribers.forEach(listener => listener());
  return () => {
    openDialogs = openDialogs.filter(entry => entry.id !== dialog.id);
    dialogSubscribers.forEach(listener => listener());
  };
}

export const DIALOG_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export type DialogSize = 'md' | 'lg' | 'xl';
export type DialogHeight = 'auto' | 'fixed';

export interface DialogProps {
  title?: ReactNode;
  description?: ReactNode;
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  closeLabel?: string;
  closeDisabled?: boolean;
  closeOnOverlay?: boolean;
  closeOnEsc?: boolean;
  size?: DialogSize;
  height?: DialogHeight;
  padded?: boolean;
  ariaLabel?: string;
  panelClassName?: string;
  bodyClassName?: string;
  purpose?: string;
  initialFocus?: string | (() => HTMLElement | null);
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
}

/**
 * Direct React translation of the Dialog primitive loaded by dist-web.
 *
 * The primitive is the sole owner of overlay, frame, title type, close button,
 * focus entry/trap/restore and Escape behavior. Feature dialogs only provide
 * content, optional head/foot slots and a size variant.
 */
export function Dialog({
  title,
  description,
  header,
  footer,
  children,
  onClose,
  closeLabel = '关闭',
  closeDisabled = false,
  closeOnOverlay = true,
  closeOnEsc = true,
  size = 'md',
  height = 'auto',
  padded = true,
  ariaLabel,
  panelClassName = '',
  bodyClassName = '',
  purpose,
  initialFocus,
  onKeyDown,
}: DialogProps) {
  const panelRef = useRef<HTMLElement>(null);
  const ancestors = useContext(DialogAncestors);
  const dialogId = useId();
  const dialogs = useSyncExternalStore(subscribeDialogs, dialogSnapshot, () => serverDialogs);
  const isTopDialog = dialogs.at(-1)?.id === dialogId;
  // Capture during render, before a child autoFocus runs in the commit phase.
  const previouslyFocusedRef = useRef<HTMLElement | null>(
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement : null,
  );
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  const closeOnEscRef = useRef(closeOnEsc);
  const closeDisabledRef = useRef(closeDisabled);
  const initialFocusRef = useRef(initialFocus);
  onCloseRef.current = onClose;
  closeOnEscRef.current = closeOnEsc;
  closeDisabledRef.current = closeDisabled;

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;
    const unregister = registerDialog({ id: dialogId, ancestors, panel });

    queueMicrotask(() => {
      if (!panel.isConnected || topDialog()?.id !== dialogId) return;
      const requested = initialFocusRef.current;
      const initial = (typeof requested === 'function' ? requested() : requested
        ? panel.querySelector<HTMLElement>(requested) : null)
        ?? panel.querySelector<HTMLElement>('[autofocus]')
        ?? panel.querySelector<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR);
      (initial ?? panel).focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229
        || topDialog()?.id !== dialogId) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!event.repeat && closeOnEscRef.current && !closeDisabledRef.current) onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR),
      ).filter(element => !element.closest('[hidden], [inert]')
        && element.getClientRects().length > 0
        && getComputedStyle(element).display !== 'none'
        && getComputedStyle(element).visibility !== 'hidden');
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        event.preventDefault();
        panelRef.current?.focus();
        return;
      }
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      const wasTop = topDialog()?.id === dialogId;
      unregister();
      const remainingAfterClose = topDialog();
      const previouslyFocused = previouslyFocusedRef.current;
      // Restore after the underlying panel has left inert, never while closing
      // a lower dialog or after another owner has opened a new modal.
      queueMicrotask(() => {
        if (!wasTop || panel.isConnected || topDialog()?.id !== remainingAfterClose?.id) return;
        const remaining = remainingAfterClose?.panel;
        if (previouslyFocused?.isConnected && (!remaining || remaining.contains(previouslyFocused))) {
          previouslyFocused.focus();
        } else if (remaining && !remaining.contains(document.activeElement)) {
          // Initially nested dialogs have no earlier trigger inside the parent.
          (remaining.querySelector<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR) ?? remaining).focus();
        }
      });
    };
  }, []);

  const classes = [
    'ui-dialog',
    `ui-dialog--${size}`,
    padded ? '' : 'ui-dialog--flush',
    height === 'fixed' ? 'ui-dialog--fixed-height' : '',
    panelClassName,
  ].filter(Boolean).join(' ');

  const frame = (
    <section
      ref={panelRef}
      className={classes}
      data-surface-owner="ui-dialog"
      data-dialog-purpose={purpose}
      role="dialog"
      aria-modal={isTopDialog}
      inert={!isTopDialog}
      aria-label={header || !title ? ariaLabel : undefined}
      aria-labelledby={title && !header ? titleId : undefined}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      {title || header ? (
        <div className="ui-dialog__head">
          {header ?? (
            <div className="ui-dialog__titles">
              <h3 id={titleId} className="ui-dialog__title">{title}</h3>
              {description ? <p className="ui-dialog__desc">{description}</p> : null}
            </div>
          )}
          <IconButton
            className="ui-dialog__close"
            size="sm"
            label={closeLabel}
            title={closeLabel}
            disabled={closeDisabled}
            onClick={onClose}
          >
            <YunbaoIcon name="close" role="control" />
          </IconButton>
        </div>
      ) : null}
      <div className={`ui-dialog__body ${bodyClassName}`.trim()}>{children}</div>
      {footer ? <div className="ui-dialog__foot">{footer}</div> : null}
    </section>
  );

  if (typeof document === 'undefined') return frame;
  return createPortal(
    <div
      className="ui-dialog__overlay"
      style={{ '--dialog-depth': Math.max(0, dialogs.findIndex(entry => entry.id === dialogId)) } as CSSProperties}
      data-testid="fullscreen-modal-overlay"
      onMouseDown={(event) => {
        if (isTopDialog && closeOnOverlay && !closeDisabled && event.target === event.currentTarget) onClose();
      }}
    >
      <DialogAncestors.Provider value={[...ancestors, dialogId]}>{frame}</DialogAncestors.Provider>
    </div>,
    document.body,
  );
}
