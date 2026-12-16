import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react';

import { parseChatTextForDisplay } from '../services/chatMediaContent';
import { preferredScrollBehavior } from '../hooks/useVisibleMotion';

export interface ChatRailMessage {
  id: string;
  text: string;
  agent: string;
}

interface RailGeometry {
  left: number;
  fits: boolean;
  occluded: boolean;
}

const EMPTY_GEOMETRY: RailGeometry = {
  left: 0,
  fits: false,
  occluded: false,
};

const CHAT_RAIL_FRAME_GAP_PX = 14;
const CHAT_RAIL_EXPANDED_WIDTH_PX = 240;
const CHAT_RAIL_BOTTOM_THRESHOLD_PX = 80;
const CHAT_RAIL_BAR_WIDTH_PX = 3;
const CHAT_RAIL_ROW_HEIGHT_PX = 18;
const CHAT_RAIL_ROW_GAP_PX = 7;
const CHAT_RAIL_SCROLL_PADDING_PX = 16;

interface RectEdges {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Fixed G2 hides the outline only while a wide table covers its bar. */
export function chatRailOccludedByWideContent(
  rail: RectEdges,
  contentRects: readonly RectEdges[],
): boolean {
  const railX = rail.left + (rail.right - rail.left) / 2;
  return contentRects.some((rect) => (
    rect.left <= railX
      && railX <= rect.right
      && rect.top < rail.bottom
      && rect.bottom > rail.top
  ));
}

export function cleanChatRailPreview(value: string): string {
  const sanitized = parseChatTextForDisplay(value).text;
  return sanitized
    .replace(/<!--[\s\S]*?-->/gu, ' ')
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/\[file:\s*[^\]]+\]/giu, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/^#{1,6}\s+/gmu, '')
    .replace(/^(?:[-*+]|\d+\.)\s+/gmu, '')
    .replace(/[`*_>|]/gu, ' ')
    .replace(/[\[\]]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Fixed G2 ConversationToc: the rail starts 14px after the reading column. */
export function chatRailFrameGutterGeometry({
  canvasRight,
  frameRight,
  frameGap = CHAT_RAIL_FRAME_GAP_PX,
  expandedWidth = CHAT_RAIL_EXPANDED_WIDTH_PX,
}: {
  canvasRight: number;
  frameRight: number;
  frameGap?: number;
  expandedWidth?: number;
}): { railLeft: number; fits: boolean } {
  const railLeft = frameRight + frameGap;
  return {
    railLeft,
    fits: canvasRight - railLeft >= expandedWidth,
  };
}

/** Fixed G2 chooses the last user query at or above the viewport middle. */
export function chatRailActiveIndexFromAnchors({
  scrollTop,
  scrollHeight,
  clientHeight,
  anchorOffsets,
}: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  anchorOffsets: readonly number[];
}): number {
  if (anchorOffsets.length <= 1) return 0;
  const distanceFromBottom = Math.max(
    0,
    scrollHeight - clientHeight - scrollTop,
  );
  if (distanceFromBottom <= CHAT_RAIL_BOTTOM_THRESHOLD_PX) {
    return anchorOffsets.length - 1;
  }
  const viewportMiddle = scrollTop + clientHeight / 2;
  let activeIndex = 0;
  anchorOffsets.forEach((offset, index) => {
    if (offset <= viewportMiddle) activeIndex = index;
  });
  return activeIndex;
}

export function isChatRailScrollbarPointer({
  clientX,
  containerLeft,
  containerRight,
  clientWidth,
  offsetWidth,
}: {
  clientX: number;
  containerLeft: number;
  containerRight: number;
  clientWidth: number;
  offsetWidth: number;
}): boolean {
  const scrollbarWidth = Math.max(0, offsetWidth - clientWidth);
  if (scrollbarWidth <= 0) return false;
  return clientX >= containerRight - scrollbarWidth
    && clientX <= containerRight
    && clientX >= containerLeft;
}

/**
 * Fixed G2 ConversationToc adapted to the canonical Yunbao timeline. The
 * caller passes user turns only; this component never interprets runtime
 * events or manufactures a second message projection.
 */
export const ChatMessageRail = memo(function ChatMessageRail({
  runId,
  messages,
  scrollContainerRef,
  readingFrameRef,
  onNavigateHistory,
}: {
  runId: string;
  messages: ChatRailMessage[];
  scrollContainerRef: RefObject<HTMLElement | null>;
  readingFrameRef: RefObject<HTMLElement | null>;
  onNavigateHistory?: () => void;
}) {
  const entries = useMemo(
    () => messages.map((message) => ({
      ...message,
      preview: cleanChatRailPreview(message.text) || 'user',
    })),
    [messages],
  );
  const [geometry, setGeometry] = useState<RailGeometry>(EMPTY_GEOMETRY);
  const [activeIndex, setActiveIndex] = useState(0);
  const frameRef = useRef<number | null>(null);

  const collectAnchors = useCallback(() => {
    const container = scrollContainerRef.current;
    const anchors = new Map<string, HTMLElement>();
    container?.querySelectorAll<HTMLElement>('[data-message-anchor]').forEach((node) => {
      const id = node.dataset.messageAnchor;
      if (id) anchors.set(id, node);
    });
    return anchors;
  }, [scrollContainerRef]);

  const measure = useCallback(() => {
    const container = scrollContainerRef.current;
    const readingFrame = readingFrameRef.current;
    if (!container || !readingFrame || entries.length < 2) {
      setGeometry(EMPTY_GEOMETRY);
      return;
    }
    const railHost = readingFrame.closest<HTMLElement>('.g2-chat-feed-host');
    if (!railHost) {
      setGeometry(EMPTY_GEOMETRY);
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const readingFrameRect = readingFrame.getBoundingClientRect();
    const hostRect = railHost.getBoundingClientRect();
    const gutter = chatRailFrameGutterGeometry({
      canvasRight: containerRect.right,
      frameRight: readingFrameRect.right,
    });
    const railCenterY = hostRect.top + hostRect.height / 2;
    const railMaxHeight = Math.max(0, window.innerHeight - 200);
    const renderedHeight = Math.min(
      railMaxHeight,
      (entries.length * CHAT_RAIL_ROW_HEIGHT_PX)
        + (Math.max(0, entries.length - 1) * CHAT_RAIL_ROW_GAP_PX)
        + CHAT_RAIL_SCROLL_PADDING_PX,
    );
    const railRect: RectEdges = {
      left: gutter.railLeft,
      right: gutter.railLeft + CHAT_RAIL_BAR_WIDTH_PX,
      top: railCenterY - renderedHeight / 2,
      bottom: railCenterY + renderedHeight / 2,
    };
    const next = {
      left: gutter.railLeft - hostRect.left,
      fits: gutter.fits,
      occluded: gutter.fits && (container.querySelector('.table-node-wrapper.md-table-wide') !== null
        || chatRailOccludedByWideContent(railRect, Array.from(
          container.querySelectorAll<HTMLElement>('.table-node-wrapper'),
          (node) => node.getBoundingClientRect(),
        ))),
    };
    setGeometry(current => current.left === next.left && current.fits === next.fits && current.occluded === next.occluded
      ? current : next);

    if (!gutter.fits) return;
    const { scrollHeight, scrollTop, clientHeight } = container;
    if (scrollHeight - clientHeight - scrollTop <= CHAT_RAIL_BOTTOM_THRESHOLD_PX) {
      setActiveIndex(entries.length - 1);
      return;
    }
    const anchors = collectAnchors();
    const anchorOffsets = entries.map((entry) => {
      const anchor = anchors.get(entry.id);
      return anchor
        ? anchor.getBoundingClientRect().top - containerRect.top + scrollTop
        : Number.POSITIVE_INFINITY;
    });
    setActiveIndex(chatRailActiveIndexFromAnchors({
      scrollTop, scrollHeight, clientHeight,
      anchorOffsets,
    }));
  }, [collectAnchors, entries, readingFrameRef, scrollContainerRef]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    const readingFrame = readingFrameRef.current;
    if (!container || !readingFrame || entries.length < 2) return undefined;
    const railHost = readingFrame.closest<HTMLElement>('.g2-chat-feed-host');
    if (!railHost) return undefined;
    const scheduleMeasure = () => {
      if (frameRef.current !== null) return;
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null;
        measure();
      });
    };
    const observer = new ResizeObserver(scheduleMeasure);
    const mutationObserver = typeof MutationObserver === 'function'
      ? new MutationObserver(scheduleMeasure)
      : null;
    observer.observe(container);
    observer.observe(readingFrame);
    observer.observe(railHost);
    collectAnchors().forEach((anchor) => observer.observe(anchor));
    container.querySelectorAll<HTMLElement>('.table-node-wrapper').forEach((node) => {
      observer.observe(node);
    });
    mutationObserver?.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    scheduleMeasure();
    container.addEventListener('scroll', scheduleMeasure, { passive: true });
    container.addEventListener('kimi-table-layout', scheduleMeasure);
    window.addEventListener('resize', scheduleMeasure);
    return () => {
      observer.disconnect();
      mutationObserver?.disconnect();
      container.removeEventListener('scroll', scheduleMeasure);
      container.removeEventListener('kimi-table-layout', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [collectAnchors, entries.length, measure, readingFrameRef, runId, scrollContainerRef]);

  if (entries.length < 2) return null;

  const navigate = (entry: (typeof entries)[number], index: number) => {
    const anchor = collectAnchors().get(entry.id);
    if (!anchor) return;
    setActiveIndex(index);
    onNavigateHistory?.();
    anchor.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'center' });
  };

  return (
    <nav
      aria-label="当前对话内容导航"
      aria-hidden={geometry.occluded || !geometry.fits || undefined}
      className={`chat-message-rail ${
        geometry.occluded || !geometry.fits ? 'is-clipped' : ''
      }`}
      style={{
        '--g2-chat-message-rail-left': `${geometry.left}px`,
      } as CSSProperties}
    >
      <div className="chat-message-rail__scroll">
        {entries.map((entry, index) => (
          <button
            key={entry.id}
            type="button"
            aria-current={index === activeIndex ? 'location' : undefined}
            aria-label={`跳到用户消息：${entry.preview}`}
            className={`chat-message-rail__row ${index === activeIndex ? 'is-active' : ''}`}
            onClick={() => navigate(entry, index)}
          >
            <span className="chat-message-rail__bar" />
            <span className="chat-message-rail__label">{entry.preview}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}, (before, after) => before.runId === after.runId && before.scrollContainerRef === after.scrollContainerRef
  && before.readingFrameRef === after.readingFrameRef && before.onNavigateHistory === after.onNavigateHistory
  && before.messages.length === after.messages.length && before.messages.every((message, index) => {
    const next = after.messages[index];
    return message.id === next.id && message.text === next.text && message.agent === next.agent;
  }));
