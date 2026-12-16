import {
  createContext,
  useContext,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { useOpenMenuRef } from '../ui/menuPresence';

function classes(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

type ComposerPickerVariant = 'mention' | 'slash';

const ComposerPickerVariantContext = createContext<ComposerPickerVariant>('mention');

type ComposerPickerMenuProps = Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  title: ReactNode;
  hint?: ReactNode;
  headerExtra?: ReactNode;
  variant?: ComposerPickerVariant;
  activeIndex?: number;
  listboxId?: string;
};

/** Direct React projection of dist-web's SlashMenu / MentionMenu owners. */
export function ComposerPickerMenu({
  title,
  hint,
  headerExtra,
  variant = 'mention',
  activeIndex,
  listboxId,
  children,
  className,
  role,
  ...props
}: ComposerPickerMenuProps) {
  const [menuRef, attachMenu] = useOpenMenuRef<HTMLDivElement>();
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const extensionRef = useRef<HTMLDivElement>(null);
  const stopDragRef = useRef<(() => void) | null>(null);
  const [maxHeight, setMaxHeight] = useState<number>();
  const [maskImage, setMaskImage] = useState<string>();
  const [thumb, setThumb] = useState<{top: number; height: number} | null>(null);

  const updateScroll = useCallback(() => {
    const element = scrollRef.current!;
    const {scrollTop, scrollHeight, clientHeight} = element;
    const top = scrollTop > 0;
    const bottom = scrollTop + clientHeight < scrollHeight - 1;
    const fade = 'var(--menu-scroll-fade)';
    setMaskImage(top && bottom
      ? `linear-gradient(to bottom, transparent 0, black ${fade}, black calc(100% - ${fade}), transparent 100%)`
      : top ? `linear-gradient(to bottom, transparent, black ${fade})`
        : bottom ? `linear-gradient(to top, transparent, black ${fade})` : undefined);
    let next = null;
    if (scrollHeight > clientHeight + 1) {
      const css = getComputedStyle(element);
      const inset = parseFloat(css.getPropertyValue('--menu-scrollbar-track-inset')) || 0;
      const minimum = parseFloat(css.getPropertyValue('--menu-scrollbar-thumb-min')) || 24;
      const track = clientHeight - 2 * inset;
      const height = Math.max(minimum, clientHeight / scrollHeight * track);
      next = {height, top: element.offsetTop + inset + scrollTop / (scrollHeight - clientHeight) * (track - height)};
    }
    setThumb(current => current?.height === next?.height && current?.top === next?.top ? current : next);
  }, []);

  const revealActive = useCallback(() => {
    const scroll = scrollRef.current!;
    const option = scroll.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
    if (!option) return;
    const top = option.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
    const bottom = top + option.getBoundingClientRect().height;
    if (top < scroll.scrollTop) scroll.scrollTop = top;
    else if (bottom > scroll.scrollTop + scroll.clientHeight) scroll.scrollTop = bottom - scroll.clientHeight;
  }, []);

  useLayoutEffect(() => {
    const menu = menuRef.current!;
    const scroll = scrollRef.current!;
    const anchor = menu.offsetParent as HTMLElement;
    const availableHeight = () => {
      const css = getComputedStyle(menu);
      const gap = parseFloat(css.getPropertyValue('--space-2')) || 8;
      const padding = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
      const cap = parseFloat(css.getPropertyValue(variant === 'slash' ? '--p-slash-menu-h' : '--p-mention-menu-h'));
      // Yunbao's search/header are product extensions, outside the reference's
      // scroll body. Subtract their actual occupied height, not a fixed offset.
      const header = scroll.getBoundingClientRect().top - menu.getBoundingClientRect().top - menu.clientTop - parseFloat(css.paddingTop);
      const available = anchor.getBoundingClientRect().top - (window.visualViewport?.offsetTop ?? 0) - 2 * gap - padding - header;
      setMaxHeight(Math.max(0, Math.floor(Math.min(cap, available))));
    };
    availableHeight(); updateScroll();
    const resize = new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target === scroll) { updateScroll(); revealActive(); }
        else availableHeight();
      }
    });
    for (const element of [scroll, anchor, headerRef.current, extensionRef.current]) {
      if (element) resize.observe(element);
    }
    const mutation = new MutationObserver(updateScroll);
    mutation.observe(scroll, {childList:true, subtree:true, characterData:true});
    window.addEventListener('resize', availableHeight);
    window.visualViewport?.addEventListener('resize', availableHeight);
    window.visualViewport?.addEventListener('scroll', availableHeight);
    return () => {
      resize.disconnect(); mutation.disconnect(); stopDragRef.current?.();
      window.removeEventListener('resize', availableHeight);
      window.visualViewport?.removeEventListener('resize', availableHeight);
      window.visualViewport?.removeEventListener('scroll', availableHeight);
    };
  }, [variant, updateScroll, revealActive]);

  useLayoutEffect(revealActive, [activeIndex, revealActive]);

  const startThumbDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!thumb) return;
    event.preventDefault(); stopDragRef.current?.();
    const scroll = scrollRef.current!;
    const pointerId = event.pointerId;
    event.currentTarget.setPointerCapture(pointerId);
    const inset = parseFloat(getComputedStyle(scroll).getPropertyValue('--menu-scrollbar-track-inset')) || 0;
    const trackRange = scroll.clientHeight - 2 * inset - thumb.height;
    const scrollRange = scroll.scrollHeight - scroll.clientHeight;
    const startY = event.clientY, startScroll = scroll.scrollTop;
    const move = (next: PointerEvent) => {
      if (next.pointerId === pointerId && trackRange > 0) scroll.scrollTop = startScroll + (next.clientY - startY) / trackRange * scrollRange;
    };
    const finish = (next: PointerEvent) => { if (next.pointerId === pointerId) cleanup(); };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      stopDragRef.current = null;
    };
    stopDragRef.current = cleanup;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  return (
    <ComposerPickerVariantContext.Provider value={variant}>
      <div
        {...props}
        ref={attachMenu}
        role={role}
        data-menu-frame
        data-surface-owner={variant === 'slash' ? 'slash-menu' : 'mention-menu'}
        className={classes(
          variant === 'slash' ? 'slash-menu' : 'mention-menu',
          className,
        )}
      >
        <div className="sheet-header" ref={headerRef}>
          <span className="sheet-title">{title}</span>
          {hint ? <span className="sheet-search">{hint}</span> : null}
        </div>
        {headerExtra ? <div className="composer-picker-extension" ref={extensionRef}>{headerExtra}</div> : null}
        <div
          className={variant === 'slash' ? 'slash-scroll' : 'mention-scroll'}
          role="listbox"
          id={listboxId}
          ref={scrollRef}
          style={{
            '--g2-picker-mask': maskImage,
            '--g2-picker-scroll-max-height': maxHeight === undefined ? undefined : `${maxHeight}px`,
          } as CSSProperties}
          onScroll={updateScroll}
        >
          {children}
        </div>
        {thumb ? <div className="scroll-thumb" style={{
          '--g2-picker-thumb-top': `${thumb.top}px`,
          '--g2-picker-thumb-height': `${thumb.height}px`,
        } as CSSProperties} onPointerDown={startThumbDrag} aria-hidden /> : null}
      </div>
    </ComposerPickerVariantContext.Provider>
  );
}

export type ComposerPickerItemProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  active?: boolean;
};

export function ComposerPickerItem({
  active = false,
  className,
  type = 'button',
  ...props
}: ComposerPickerItemProps) {
  const variant = useContext(ComposerPickerVariantContext);

  return (
    <button
      {...props}
      type={type}
      role="option"
      aria-selected={active}
      className={classes(
        variant === 'slash' ? 'slash-item' : 'mention-item',
        active && 'active',
        className,
      )}
    />
  );
}

export function ComposerPickerState({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  const variant = useContext(ComposerPickerVariantContext);
  return (
    <p
      {...props}
      className={classes(
        variant === 'slash' ? 'sheet-empty' : 'mention-state dim',
        className,
      )}
    />
  );
}

export function ComposerPickerName({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  const variant = useContext(ComposerPickerVariantContext);
  return (
    <span
      {...props}
      className={classes(variant === 'slash' ? 'slash-name' : 'mention-name', className)}
    />
  );
}

export function ComposerPickerDescription({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  const variant = useContext(ComposerPickerVariantContext);
  return (
    <span
      {...props}
      className={classes(variant === 'slash' ? 'slash-desc' : 'mention-meta', className)}
    />
  );
}

export function ComposerPickerIcon({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span {...props} className={classes('mention-icon', className)} />;
}
