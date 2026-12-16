import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { isBlockedByOpenMenu, subscribeOpenMenus } from './menuPresence';

// Kimi 2.2.0 i3e: a single viewport subscription, only while tips are visible.
const visibleTips = new Set<(event: Event) => void>();
const closeVisibleTips = (event: Event) => visibleTips.forEach(close => close(event));
function observeVisibleTip(close: (event: Event) => void) {
  if (visibleTips.size === 0) {
    window.addEventListener('scroll', closeVisibleTips, true);
    window.addEventListener('resize', closeVisibleTips);
  }
  visibleTips.add(close);
  return () => {
    visibleTips.delete(close);
    if (visibleTips.size === 0) {
      window.removeEventListener('scroll', closeVisibleTips, true);
      window.removeEventListener('resize', closeVisibleTips);
    }
  };
}

// Same stationary-pointer rule as the released tooltip: layout appearing under
// an unmoved pointer is not hover intent. Share the capture listener.
let pointerUsers = 0;
let pointerX = -1, pointerY = -1, previousX = -1, previousY = -1, pointerMoved = false;
function resetPointer() { pointerX = pointerY = previousX = previousY = -1; pointerMoved = false; }
function trackPointer(event: PointerEvent) {
  const known = pointerX >= 0;
  previousX = pointerX; previousY = pointerY;
  pointerX = event.clientX; pointerY = event.clientY;
  if (known && (pointerX !== previousX || pointerY !== previousY)) pointerMoved = true;
}
function observePointer() {
  if (pointerUsers++ === 0) {
    document.addEventListener('pointermove', trackPointer, { capture: true, passive: true });
    window.addEventListener('blur', resetPointer);
    document.documentElement.addEventListener('pointerleave', resetPointer);
  }
  return () => {
    if (--pointerUsers === 0) {
      document.removeEventListener('pointermove', trackPointer, true);
      window.removeEventListener('blur', resetPointer);
      document.documentElement.removeEventListener('pointerleave', resetPointer);
      resetPointer();
    }
  };
}

export type G2TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

interface G2TooltipRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
}

interface G2TooltipSize {
  width: number;
  height: number;
}

interface G2TooltipViewport {
  width: number;
  height: number;
}

export interface G2TooltipPositionInput {
  placement: G2TooltipPlacement;
  trigger: G2TooltipRect;
  bubble: G2TooltipSize;
  viewport: G2TooltipViewport;
  viewportMargin?: number;
}

export interface G2TooltipPosition {
  placement: G2TooltipPlacement;
  top: number;
  left: number;
}

const G2_TOOLTIP_GAP = 6;
const G2_TOOLTIP_VIEWPORT_MARGIN = 8;
const G2_TOOLTIP_SHOW_DELAY = 150;

/** Exact fixed-G2 flip and viewport-clamp calculation from ui/Tooltip.vue. */
export function resolveG2TooltipPosition({
  placement,
  trigger,
  bubble,
  viewport,
  viewportMargin = G2_TOOLTIP_VIEWPORT_MARGIN,
}: G2TooltipPositionInput): G2TooltipPosition {
  let resolvedPlacement = placement;
  if (
    resolvedPlacement === 'top'
    && trigger.top - G2_TOOLTIP_GAP - bubble.height < viewportMargin
  ) {
    resolvedPlacement = 'bottom';
  } else if (
    resolvedPlacement === 'bottom'
    && trigger.bottom + G2_TOOLTIP_GAP + bubble.height
      > viewport.height - viewportMargin
  ) {
    resolvedPlacement = 'top';
  } else if (
    resolvedPlacement === 'left'
    && trigger.left - G2_TOOLTIP_GAP - bubble.width < viewportMargin
  ) {
    resolvedPlacement = 'right';
  } else if (
    resolvedPlacement === 'right'
    && trigger.right + G2_TOOLTIP_GAP + bubble.width
      > viewport.width - viewportMargin
  ) {
    resolvedPlacement = 'left';
  }

  let top = 0;
  let left = 0;
  if (resolvedPlacement === 'top') {
    top = trigger.top - G2_TOOLTIP_GAP - bubble.height;
    left = trigger.left + trigger.width / 2 - bubble.width / 2;
  } else if (resolvedPlacement === 'bottom') {
    top = trigger.bottom + G2_TOOLTIP_GAP;
    left = trigger.left + trigger.width / 2 - bubble.width / 2;
  } else if (resolvedPlacement === 'left') {
    top = trigger.top + trigger.height / 2 - bubble.height / 2;
    left = trigger.left - G2_TOOLTIP_GAP - bubble.width;
  } else {
    top = trigger.top + trigger.height / 2 - bubble.height / 2;
    left = trigger.right + G2_TOOLTIP_GAP;
  }

  left = Math.min(
    Math.max(left, viewportMargin),
    Math.max(viewportMargin, viewport.width - viewportMargin - bubble.width),
  );
  top = Math.min(
    Math.max(top, viewportMargin),
    Math.max(viewportMargin, viewport.height - viewportMargin - bubble.height),
  );

  return {
    placement: resolvedPlacement,
    top: Math.round(top),
    left: Math.round(left),
  };
}

export interface G2TooltipProps {
  children: ReactNode;
  content: ReactNode | ((target: HTMLElement) => ReactNode);
  placement?: G2TooltipPlacement;
  maxWidth?: number;
  maxLines?: number;
  className?: string;
  variant?: 'tooltip' | 'mention';
  /** One delegated preview host for a dynamic group of attachment triggers. */
  triggerSelector?: string;
}

/**
 * React translation of fixed G2 ui/Tooltip.vue: layout-neutral trigger,
 * delayed hover/focus reveal, body portal, flip/clamp and stale-target cleanup.
 */
export function G2Tooltip({
  children,
  content,
  placement = 'top',
  maxWidth = 280,
  maxLines = 6,
  className = '',
  variant = 'tooltip',
  triggerSelector,
}: G2TooltipProps) {
  const id = useId();
  const triggerRootRef = useRef<HTMLSpanElement>(null);
  const targetRef = useRef<HTMLElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const showTimerRef = useRef<number | undefined>(undefined);
  const hideTimerRef = useRef<number | undefined>(undefined);
  const pointerEnteredRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [activeTarget, setActiveTarget] = useState<HTMLElement | null>(null);
  const [positioned, setPositioned] = useState(false);
  const [side, setSide] = useState<G2TooltipPlacement>(placement);
  const [bubblePosition, setBubblePosition] = useState<CSSProperties>({
    maxWidth,
  });

  const hide = useCallback(() => {
    if (typeof window !== 'undefined') window.clearTimeout(showTimerRef.current);
    if (typeof window !== 'undefined') window.clearTimeout(hideTimerRef.current);
    pointerEnteredRef.current = false;
    setOpen(false);
    setPositioned(false);
  }, []);

  const show = useCallback((event?: Event) => {
    if (content === null || content === undefined || content === false || typeof window === 'undefined') {
      return;
    }
    if (variant === 'tooltip' && event?.type === 'focusin'
      && (!(event.target instanceof Element) || !event.target.matches(':focus-visible'))) return;
    let changedTarget = false;
    if (triggerSelector) {
      const target = event?.target instanceof Element ? event.target.closest<HTMLElement>(triggerSelector) : null;
      if (!target || !triggerRootRef.current?.contains(target)) return;
      const relatedTarget = (event as FocusEvent).relatedTarget;
      if (relatedTarget instanceof Node && target.contains(relatedTarget)) return;
      changedTarget = target !== targetRef.current;
      if (changedTarget) {
        targetRef.current?.removeAttribute('aria-describedby');
        targetRef.current = target;
        setActiveTarget(target);
      }
    }
    if (isBlockedByOpenMenu(targetRef.current)) return;
    window.clearTimeout(showTimerRef.current);
    window.clearTimeout(hideTimerRef.current);
    if (open) {
      if (changedTarget) setPositioned(false);
      return;
    }
    showTimerRef.current = window.setTimeout(() => {
      const target = targetRef.current;
      if (!target?.isConnected || isBlockedByOpenMenu(target)) return;
      // The trigger already exposes the menu owner's state. Do not cover an
      // open menu with its own label, including a delayed/re-entered tooltip.
      if (target?.getAttribute('aria-haspopup') === 'menu'
        && target.getAttribute('aria-expanded') === 'true') return;
      setOpen(true);
      setPositioned(false);
    }, G2_TOOLTIP_SHOW_DELAY);
  }, [content, open, triggerSelector, variant]);

  const leave = useCallback((event: Event) => {
    const target = (event as FocusEvent).relatedTarget;
    if (target instanceof Node && (bubbleRef.current?.contains(target) || targetRef.current?.contains(target))) return;
    if (variant !== 'mention') { hide(); return; }
    window.clearTimeout(showTimerRef.current);
    window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(hide, 120);
  }, [hide, variant]);

  const handleKeyDown = (event: KeyboardEvent) => {
    if (!open || variant !== 'mention' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      targetRef.current?.focus(); hide();
    } else if (event.key === 'Tab') {
      const buttons = [...(bubbleRef.current?.querySelectorAll('button') ?? [])];
      const inTip = bubbleRef.current?.contains(event.target as Node);
      if (inTip && ((!event.shiftKey && event.target === buttons.at(-1)) || (event.shiftKey && event.target === buttons[0]))) {
        event.preventDefault(); targetRef.current?.focus(); hide();
      } else if (!inTip && !event.shiftKey && buttons[0]) {
        event.preventDefault(); buttons[0].focus();
      }
    }
  };

  useEffect(() => variant === 'tooltip' ? observePointer() : undefined, [variant]);

  useEffect(() => {
    const root = triggerRootRef.current;
    if (!root || typeof window === 'undefined') return undefined;
    const pointerMove = (event: PointerEvent) => {
      if (pointerEnteredRef.current || !pointerMoved
        || (event.clientX === previousX && event.clientY === previousY)) return;
      pointerEnteredRef.current = true;
      show(event);
    };
    const releaseMenus = subscribeOpenMenus(() => {
      if (isBlockedByOpenMenu(targetRef.current)) hide();
    });

    const setTarget = (nextTarget: HTMLElement | null) => {
      const currentTarget = targetRef.current;
      if (currentTarget === nextTarget) return;
      if (currentTarget) {
        currentTarget.removeEventListener('mouseenter', show);
        currentTarget.removeEventListener('pointermove', pointerMove);
        currentTarget.removeEventListener('mouseleave', leave);
        currentTarget.removeEventListener('focusin', show);
        currentTarget.removeEventListener('focusout', leave);
      }
      targetRef.current = nextTarget;
      if (nextTarget) {
        if (variant === 'mention') nextTarget.addEventListener('mouseenter', show);
        else nextTarget.addEventListener('pointermove', pointerMove, { passive: true });
        nextTarget.addEventListener('mouseleave', leave);
        nextTarget.addEventListener('focusin', show);
        nextTarget.addEventListener('focusout', leave);
      }
    };

    if (triggerSelector) {
      if (variant === 'mention') root.addEventListener('mouseover', show);
      else root.addEventListener('pointermove', pointerMove, { passive: true });
      root.addEventListener('mouseout', leave);
      root.addEventListener('focusin', show);
      root.addEventListener('focusout', leave);
    } else setTarget((root.firstElementChild as HTMLElement | null) ?? root);
    const observer = new MutationObserver(() => {
      if (triggerSelector) {
        if (targetRef.current && !root.contains(targetRef.current)) hide();
        return;
      }
      const nextTarget = (root.firstElementChild as HTMLElement | null) ?? root;
      if (nextTarget !== targetRef.current) {
        hide();
        setTarget(nextTarget);
      }
    });
    observer.observe(root, { childList: true });

    return () => {
      window.clearTimeout(showTimerRef.current);
      window.clearTimeout(hideTimerRef.current);
      observer.disconnect();
      releaseMenus();
      if (triggerSelector) {
        root.removeEventListener('mouseover', show);
        root.removeEventListener('pointermove', pointerMove);
        root.removeEventListener('mouseout', leave);
        root.removeEventListener('focusin', show);
        root.removeEventListener('focusout', leave);
      } else setTarget(null);
    };
  }, [hide, show, leave, triggerSelector, variant]);

  useEffect(() => {
    if (!open) return;
    return observeVisibleTip(event => {
      // Yunbao's interactive quote previews retain their own internal scrolling.
      if (!(variant === 'mention' && event.target instanceof Node && bubbleRef.current?.contains(event.target))) hide();
    });
  }, [open, hide, variant]);

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const target = targetRef.current;
    const bubble = bubbleRef.current;
    if (!target || !bubble) return;

    const update = () => {
      const trigger = target.getBoundingClientRect();
      const position = resolveG2TooltipPosition({
        placement,
        trigger,
        bubble: { width: bubble.offsetWidth, height: bubble.offsetHeight },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        viewportMargin: variant === 'mention' ? 12 : G2_TOOLTIP_VIEWPORT_MARGIN,
      });
      const caretX = Math.min(
        Math.max(trigger.left + trigger.width / 2 - position.left, 10),
        bubble.offsetWidth - 10,
      );
      setBubblePosition({
        maxWidth: variant === 'mention' ? `min(${maxWidth}px, calc(100vw - 24px))` : maxWidth,
        top: position.top,
        left: position.left,
        ...(variant === 'mention' ? { '--tip-caret-x': `${Math.round(caretX)}px` } : {}),
      } as CSSProperties);
      setSide(position.placement);
      setPositioned(true);
    };
    update();
    target.setAttribute('aria-describedby', id);
    const observer = new ResizeObserver(update);
    observer.observe(bubble);
    return () => { observer.disconnect(); target.removeAttribute('aria-describedby'); };
  }, [maxWidth, open, placement, variant, id, activeTarget]);

  const preview = typeof content === 'function' ? (activeTarget ? content(activeTarget) : null) : content;

  const bubbleStyle = {
    ...bubblePosition,
    '--g2-tooltip-lines': maxLines,
  } as CSSProperties;

  return (
    <>
      <span
        ref={triggerRootRef}
        className="g2-tooltip-trigger"
        data-surface-owner="g2-tooltip-trigger"
        onKeyDown={handleKeyDown}
        onClickCapture={hide}
      >
        {children}
      </span>
      {open && typeof document !== 'undefined'
        ? createPortal(
          <div
            ref={bubbleRef}
            id={id}
            className={variant === 'mention' ? `mention-tip${positioned ? ' positioned' : ''} ${className}`.trim() : `g2-tooltip-bubble g2-tooltip-bubble--fixed${positioned ? ' is-positioned' : ''} ${className}`.trim()}
            data-surface-owner="g2-tooltip"
            data-side={variant === 'mention' ? side : undefined}
            role="tooltip"
            style={bubbleStyle}
            onMouseEnter={() => window.clearTimeout(hideTimerRef.current)}
            onMouseLeave={event => leave(event.nativeEvent)}
            onFocus={() => window.clearTimeout(hideTimerRef.current)}
            onBlur={event => leave(event.nativeEvent)}
            onKeyDown={handleKeyDown}
          >
            {variant === 'mention' ? <>{preview}<span className="mention-tip-caret" aria-hidden /></> : <div className="g2-tooltip-bubble__content">{preview}</div>}
          </div>,
          document.body,
        )
        : null}
    </>
  );
}
