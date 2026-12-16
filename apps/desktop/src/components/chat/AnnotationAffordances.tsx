import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';

import { Button } from '../ui/Button';
import { createPortal } from 'react-dom';
import { G2Menu, G2MenuItem } from '../ui/G2Menu';
import { Banner } from '../ui/Banner';
import { isImeEnter, shouldSubmitChatOnEnter } from '../chatInputKeyboard';
import { YunbaoIcon } from '../ui/YunbaoIcon';

export function G2AnnotationMarker({
  count,
  x,
  y,
  onActivate,
}: {
  count: number;
  x: number;
  y: number;
  onActivate?: () => void;
}) {
  const shared = {
    className: 'g2-annotation-marker',
    style: {
      '--g2-annotation-left': `${x}px`,
      '--g2-annotation-top': `${y}px`,
    } as CSSProperties,
    'data-surface-contract': 'annotation',
    'data-annotation-surface': 'selection-marker',
    'data-text-role': 'meta',
  } as const;

  if (!onActivate) return <span {...shared} aria-hidden>{count}</span>;
  return (
    <button
      {...shared}
      type="button"
      onClick={onActivate}
      aria-label={`${count} 条文字评论`}
    >
      {count}
    </button>
  );
}

type SelectionBubblePosition = CSSProperties & {
  visibility?: 'hidden' | 'visible';
};

function rootPixelValue(name: string, fallback: number): number {
  const value = Number.parseFloat(
    window.getComputedStyle(document.documentElement).getPropertyValue(name).trim(),
  );
  return Number.isFinite(value) ? value : fallback;
}

function clampSelectionBubble(
  value: number,
  size: number,
  viewportSize: number,
  margin: number,
  offset = 0,
): number {
  return Math.min(
    Math.max(value, offset + margin),
    Math.max(offset + margin, offset + viewportSize - size - margin),
  );
}

/** Direct React translation of the current dist-web SelectionActionBubble.
 * Yunbao supplies comment persistence, side-chat and composer-quote intents;
 * positioning, focus, viewport collision and the transient surface stay here.
 */
type AnnotationBubbleAnchor = {
  active?: boolean;
  x: number;
  y: number;
  bottom: number;
  px?: number;
  py?: number;
  quote: string;
  focusOnOpen?: boolean;
  focusReturnEl?: HTMLElement | null;
  busy?: boolean;
  notice?: string | null;
  onClose: () => void;
};

export function SelectionActionBubble({
  onAddComment,
  onAskInSideChat,
  onAddToConversation,
  error,
  portal = false,
  value,
  onChange,
  ...anchor
}: AnnotationBubbleAnchor & {
  onAddComment: (comment: string) => void | Promise<boolean>;
  onAskInSideChat?: () => void;
  onAddToConversation?: () => void;
  error?: string | null;
  portal?: boolean;
  value?: string;
  onChange?: (value: string) => void;
}) {
  const [comment, setComment] = useState('');
  const bubble = <AnnotationBubble {...anchor} error={error} comment={value ?? comment} onCommentChange={onChange ?? setComment}
    onSubmit={onAddComment} actions={{ onAskInSideChat, onAddToConversation }} />;
  return portal ? createPortal(bubble, document.body) : bubble;
}

/** Both entry points share one form and viewport/focus mechanism. Draft and
 * persistence remain controlled by the existing caller, not a second store. */
function AnnotationBubble({
  active = true,
  x,
  y,
  bottom,
  px,
  py,
  quote,
  focusOnOpen = false,
  focusReturnEl = null,
  busy = false,
  notice,
  comment,
  onCommentChange,
  onSubmit,
  error,
  actions,
  onClose,
}: AnnotationBubbleAnchor & {
  comment: string;
  onCommentChange: (value: string) => void;
  onSubmit: (value: string) => void | Promise<boolean>;
  error?: string | null;
  actions: { onAskInSideChat?: () => void; onAddToConversation?: () => void } | null;
}) {
  const touch = typeof window !== 'undefined'
    && window.matchMedia('(hover: none)').matches;
  const [mode, setMode] = useState<'menu' | 'comment'>(actions ? 'menu' : 'comment');
  const [position, setPosition] = useState<SelectionBubblePosition>({ visibility: 'hidden' });
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const positionFrameRef = useRef<number | null>(null);
  const commentRowRef = useRef<HTMLDivElement>(null);
  const compositionRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const returnFocusRef = useRef<HTMLElement | null>(
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );

  const restoreFocus = useCallback(() => {
    const target = returnFocusRef.current?.isConnected
      ? returnFocusRef.current
      : focusReturnEl;
    returnFocusRef.current = null;
    if (target?.isConnected) target.focus();
  }, [focusReturnEl]);

  const close = useCallback(() => {
    restoreFocus();
    onClose();
  }, [onClose, restoreFocus]);

  const positionBubble = useCallback((hideFirst = false) => {
    if (hideFirst) setPosition({ visibility: 'hidden' });
    if (positionFrameRef.current !== null) window.cancelAnimationFrame(positionFrameRef.current);
    positionFrameRef.current = window.requestAnimationFrame(() => {
      positionFrameRef.current = null;
      const menu = menuRef.current;
      if (!menu) return;
      const gap = rootPixelValue('--space-1-5', 6);
      const margin = rootPixelValue('--p-mention-tip-vmargin', 12);
      const viewport = window.visualViewport;
      const viewportWidth = viewport?.width ?? window.innerWidth;
      const viewportHeight = viewport?.height ?? window.innerHeight;
      const offsetLeft = viewport?.offsetLeft ?? 0;
      const offsetTop = viewport?.offsetTop ?? 0;
      const maxWidth = `${Math.round(viewportWidth - 2 * margin)}px`;
      const maxHeight = `${Math.round(viewportHeight - 2 * margin)}px`;
      menu.style.maxWidth = maxWidth;
      menu.style.maxHeight = maxHeight;
      const menuWidth = menu.offsetWidth;
      const menuHeight = menu.offsetHeight;
      const reservedHeight = mode === 'comment'
        ? Math.max(menuHeight, menuHeight - (inputRef.current?.getBoundingClientRect().height ?? 0)
          + rootPixelValue('--p-selection-comment-max-h', 160))
        : menuHeight;

      let left: number;
      let anchor: number;
      let above: boolean;
      if (px !== undefined && py !== undefined) {
        left = clampSelectionBubble(px, menuWidth, viewportWidth, margin, offsetLeft);
        const selectedBelow = py >= (y + bottom) / 2;
        const after = py + gap;
        const beforeFits = py - gap - reservedHeight >= offsetTop + margin;
        const afterFits = after + reservedHeight <= offsetTop + viewportHeight - margin;
        above = selectedBelow ? !afterFits && beforeFits : beforeFits || !afterFits;
        anchor = above ? py - gap : after;
      } else {
        left = clampSelectionBubble(
          x - menuWidth / 2,
          menuWidth,
          viewportWidth,
          margin,
          offsetLeft,
        );
        const after = bottom + gap;
        const beforeFits = y - reservedHeight - gap >= offsetTop + margin;
        above = after + reservedHeight > offsetTop + viewportHeight - margin && beforeFits;
        anchor = above ? y - gap : after;
      }
      if (above) {
        const edge = clampSelectionBubble(anchor - menuHeight, menuHeight, viewportHeight, margin, offsetTop) + menuHeight;
        setPosition({
          left: `${Math.round(left)}px`, bottom: `${Math.round(window.innerHeight - edge)}px`,
          maxWidth, maxHeight: `${Math.round(edge - offsetTop - margin)}px`, visibility: 'visible',
        });
        return;
      }
      const top = clampSelectionBubble(anchor, menuHeight, viewportHeight, margin, offsetTop);
      setPosition({
        top: `${Math.round(top)}px`,
        left: `${Math.round(left)}px`,
        maxWidth,
        maxHeight: `${Math.round(offsetTop + viewportHeight - margin - top)}px`,
        visibility: 'visible',
      });
    });
  }, [bottom, mode, px, py, x, y]);

  useLayoutEffect(() => {
    if (active) positionBubble(true);
    return () => {
      if (positionFrameRef.current !== null) window.cancelAnimationFrame(positionFrameRef.current);
    };
  }, [active, mode, positionBubble]);

  // Server failure adds a diagnostic inside the same bounded surface.
  useLayoutEffect(() => {
    if (error) positionBubble();
  }, [error, positionBubble]);

  useEffect(() => {
    if (!active) return;
    const inside = (target: EventTarget | null) => (
      target instanceof Node && Boolean(menuRef.current?.contains(target))
    );
    const handlePointerDown = (event: MouseEvent) => {
      if (!inside(event.target)) close();
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing || event.keyCode === 229) return;
      event.stopPropagation();
      close();
    };
    const handleResize = () => {
      if (mode === 'comment') positionBubble();
      else close();
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleResize);
    window.visualViewport?.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleResize);
      window.visualViewport?.removeEventListener('resize', handleResize);
    };
  }, [active, close, mode, positionBubble]);

  useEffect(() => {
    if (!active || position.visibility !== 'visible') return;
    if (mode === 'comment') inputRef.current?.focus();
    else if (focusOnOpen) {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    }
  }, [active, focusOnOpen, mode, position.visibility]);

  const openComment = () => {
    setMode('comment');
  };
  const submitComment = () => {
    const value = comment.trim();
    if (!value || busy) {
      inputRef.current?.focus();
      return;
    }
    const result = onSubmit(value);
    if (result) void result.then(saved => { if (saved && mounted.current) close(); });
    else if (actions) close();
  };
  const activateSideChat = () => {
    close();
    actions?.onAskInSideChat?.();
  };
  const addToConversation = () => {
    close();
    actions?.onAddToConversation?.();
  };
  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (mode === 'comment') {
      if (event.key !== 'Tab') return;
      event.preventDefault();
      const actions = Array.from(commentRowRef.current?.querySelectorAll<HTMLElement>('.sab-actions button:not(:disabled)') ?? []);
      const targets = inputRef.current ? [inputRef.current, ...actions] : actions;
      const current = targets.findIndex(target => target === document.activeElement);
      targets[(current + (event.shiftKey ? -1 : 1) + targets.length) % targets.length]?.focus();
      return;
    }
  };

  return (
    <G2Menu
      ref={menuRef}
      open={active}
      data-selection-action
      data-selection-in-dialog={Boolean(focusReturnEl?.closest('[data-surface-owner="ui-dialog"]'))}
      data-surface-contract="annotation"
      data-annotation-surface="selection-action-bubble"
      className="sab"
      style={active ? position : { ...position, display: 'none' }}
      inert={!active}
      role={mode === 'menu' ? 'menu' : 'dialog'}
      aria-label={mode === 'comment' ? '评论所选内容' : undefined}
      data-no-window-drag
      title={quote}
      onKeyDown={handleMenuKeyDown}
    >
      {mode === 'menu' ? (
        <>
          <G2MenuItem size={touch ? 'lg' : 'md'} onClick={openComment}>
            <YunbaoIcon name="message" role="control" />
            评论
          </G2MenuItem>
          {actions?.onAskInSideChat ? <G2MenuItem size={touch ? 'lg' : 'md'} onClick={activateSideChat}>
            <YunbaoIcon name="side_panel" role="control" />
            在侧聊中提问
          </G2MenuItem> : null}
          {actions?.onAddToConversation ? <G2MenuItem size={touch ? 'lg' : 'md'} onClick={addToConversation}>
            <YunbaoIcon name="add" role="control" />
            添加到对话
          </G2MenuItem> : null}
        </>
      ) : (
        <div ref={commentRowRef} className="sab-comment">
          <textarea
            data-textarea-owner="g2-selection-comment"
            ref={inputRef}
            className="sab-input"
            rows={1}
            value={comment}
            placeholder="添加评论…"
            onChange={(event) => {
              const input = event.currentTarget;
              onCommentChange(input.value);
              const limit = rootPixelValue('--p-selection-comment-max-h', 160);
              input.style.height = 'auto';
              const height = input.scrollHeight;
              input.style.height = `${Math.min(height, limit)}px`;
              input.style.overflowY = height > limit ? 'auto' : 'hidden';
            }}
            onCompositionStart={() => { compositionRef.current = true; }}
            onCompositionEnd={() => { compositionRef.current = false; }}
            onKeyDown={(event) => {
              if (
                shouldSubmitChatOnEnter(event.nativeEvent, compositionRef.current || isImeEnter(event.nativeEvent))
              ) {
                event.preventDefault();
                submitComment();
              }
            }}
          />
          <div className="sab-actions">
            <Button size={touch ? 'lg' : 'sm'} variant="secondary" onClick={close}>取消</Button>
            <Button size={touch ? 'lg' : 'sm'} variant="inverted" disabled={!comment.trim() || busy} onClick={submitComment}>
              保存<span className="sab-enter" aria-hidden>↵</span>
            </Button>
          </div>
          {error ? <Banner variant="danger">{error}</Banner> : null}
          {notice ? <p role="status" data-text-role="meta">{notice}</p> : null}
        </div>
      )}
    </G2Menu>
  );
}

export function AnnotationQuickEditor({
  x,
  y,
  quote,
  value,
  busy,
  error,
  onChange,
  onCancel,
  onSubmit,
}: {
  x: number;
  y: number;
  quote: string;
  value: string;
  busy: boolean;
  error: string | null;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <AnnotationBubble x={x} y={y} bottom={y} px={x} py={y} quote={quote}
      comment={value} onCommentChange={onChange} onSubmit={onSubmit}
      busy={busy} error={error} actions={null} onClose={onCancel} />
  );
}
