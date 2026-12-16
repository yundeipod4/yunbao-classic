import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { G2Menu, positionG2AnchoredMenu } from './ui/G2Menu';

/** The caller owns the target and layer; this adapter positions/focuses its menu.
 * Leave coordinates unset until measurement: zero placeholders become a visible
 * first-frame transition under the global reduced-motion duration rule.
 */
export function NotesActionMenu({
  anchor, point, focusKey, layer = 'dropdown', onClose, children,
}: {
  anchor: HTMLElement;
  point?: { x: number; y: number };
  focusKey?: boolean;
  layer?: 'dropdown' | 'modal-dropdown';
  onClose: () => void;
  children: ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = menuRef.current!;
    const measure = () => {
      const viewport = window.visualViewport;
      const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      menu.style.maxHeight = `${Math.max(0, height - 16)}px`;
      menu.style.maxWidth = `${Math.max(0, width - 16)}px`;
      const rect = anchor.getBoundingClientRect();
      const target = point
        ? { left: point.x - x, right: point.x - x, top: point.y - y, bottom: point.y - y }
        : { left: rect.right - menu.offsetWidth - x, right: rect.right - x, top: rect.top - y, bottom: rect.bottom - y };
      const position = positionG2AnchoredMenu(target,
        { width: menu.offsetWidth, height: menu.offsetHeight }, { width, height });
      menu.style.setProperty('--g2-notes-popover-top', `${position.top + y}px`);
      menu.style.setProperty('--g2-notes-popover-left', `${position.left + x}px`);
      const flipped = position.top < target.bottom;
      menu.style.setProperty('--menu-pop-shift', flipped ? '2px' : '-2px');
      menu.style.transformOrigin = `${flipped ? 'bottom' : 'top'} right`;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(menu);
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.contains(target) && !anchor.contains(target)) onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault(); event.stopPropagation();
      onClose(); anchor.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    window.visualViewport?.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('scroll', measure);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
      window.visualViewport?.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('scroll', measure);
    };
  }, [anchor, point?.x, point?.y, onClose]);

  useLayoutEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('.ui-menu-item:not(:disabled)')?.focus({ preventScroll: true });
  }, [anchor, focusKey]);

  return createPortal(
    <G2Menu ref={menuRef}
      className={`g2-notes-menu g2-popover-in-down-right${layer === 'modal-dropdown' ? ' is-modal-dropdown' : ''}`}
      onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
      onBlur={event => {
        const next = event.relatedTarget as Node | null;
        if (next && (menuRef.current?.contains(next) || anchor.contains(next))) return;
        onClose();
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const items = Array.from(menuRef.current!.querySelectorAll<HTMLButtonElement>('.ui-menu-item:not(:disabled)'));
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        items[next]?.focus();
      }}
    >{children}</G2Menu>, document.body,
  );
}
