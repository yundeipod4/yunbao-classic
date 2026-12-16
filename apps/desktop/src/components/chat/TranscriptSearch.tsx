import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';

import { useLanguage } from '../LanguageContext';
import { Button } from '../ui/Button';
import { G2IconGlyph } from '../ui/G2IconGlyph';
import { G2Spinner } from '../ui/G2Spinner';
import { IconButton } from '../ui/IconButton';

export const TRANSCRIPT_SEARCH_HIGHLIGHT = 'kimi-transcript-search';
export const TRANSCRIPT_SEARCH_CURRENT_HIGHLIGHT = 'kimi-transcript-search-current';

const INPUT_DEBOUNCE_MS = 800;
const MUTATION_THROTTLE_MS = 400;
const MUTATION_MAX_STALE_MS = 1_500;
const RING_REMEASURE_MS = 120;
const SEARCH_RESULT_LIMIT = 1_000;

const EXCLUDED_TRANSCRIPT_SELECTOR =
  'script, style, noscript, template, [inert], .top-sentinel';

const FOLD_REPLACEMENTS: Record<string, string> = {
  'ς': 'σ',
  'ß': 'ss',
  'ſ': 's',
  'ﬀ': 'ff',
  'ﬁ': 'fi',
  'ﬂ': 'fl',
  'ﬃ': 'ffi',
  'ﬄ': 'ffl',
  'ﬅ': 'st',
  'ﬆ': 'st',
  'ŉ': 'ʼn',
  'µ': 'μ',
  'K': 'k',
  'Å': 'å',
  'Ω': 'ω',
};

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'DD', 'DIV', 'DL', 'DT',
  'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4',
  'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION',
  'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);

const INLINE_DISPLAYS = new Set([
  'inline', 'inline-block', 'inline-flex', 'inline-grid', 'inline-table',
  'contents', 'ruby',
]);

type WhitespaceMode = 'preserve' | 'pre-line' | 'collapse';

type TranscriptTextSegment = {
  text: string;
  gapBefore: boolean;
  node: Text;
  block: Element;
  whitespaceMap: number[];
};

type FoldedCharacter = {
  start: number;
  length: number;
};

type FoldedText = {
  folded: string;
  map: FoldedCharacter[];
};

type SegmentMatch = {
  startSegment: number;
  startOffset: number;
  endSegment: number;
  endOffset: number;
};

type HighlightLike = {
  add(range: Range): void;
};

type HighlightRegistryLike = {
  set(name: string, highlight: HighlightLike): void;
  delete(name: string): void;
};

type HighlightConstructorLike = new () => HighlightLike;

export type TranscriptSearchResult = {
  ranges: Range[];
  truncated: boolean;
};

export type TranscriptSearchHandle = {
  focusInput(): void;
};

export type TranscriptSearchProps = {
  pane: HTMLElement | null;
  reveal: (range: Range) => void;
  mobile?: boolean;
  onClose: () => void;
  readEarlier?: () => void;
  loadingEarlier?: boolean;
  earlierError?: string | null;
};

function whitespaceMode(whiteSpace: string): WhitespaceMode {
  if (whiteSpace === 'pre' || whiteSpace === 'pre-wrap' || whiteSpace === 'break-spaces') {
    return 'preserve';
  }
  return whiteSpace === 'pre-line' ? 'pre-line' : 'collapse';
}

function normalizeWhitespace(
  text: string,
  mode: WhitespaceMode,
): { text: string; map: number[] } {
  if (mode === 'preserve') {
    return {
      text,
      map: Array.from({ length: text.length }, (_, index) => index),
    };
  }

  const collapsible = mode === 'collapse' ? /[\t\n\f\r ]/u : /[\t ]/u;
  let normalized = '';
  const map: number[] = [];
  let previousWasSpace = false;
  for (let index = 0; index < text.length; index += 1) {
    if (collapsible.test(text[index])) {
      if (!previousWasSpace) {
        normalized += ' ';
        map.push(index);
        previousWasSpace = true;
      }
    } else {
      normalized += text[index];
      map.push(index);
      previousWasSpace = false;
    }
  }
  return { text: normalized, map };
}

function foldUnicode(text: string): FoldedText {
  let folded = '';
  const map: FoldedCharacter[] = [];
  let sourceOffset = 0;
  for (const character of text) {
    const lower = character.toLowerCase();
    const replacement = FOLD_REPLACEMENTS[lower] ?? lower;
    folded += replacement;
    for (let index = 0; index < replacement.length; index += 1) {
      map.push({ start: sourceOffset, length: character.length });
    }
    sourceOffset += character.length;
  }
  return { folded, map };
}

const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/gu;

function queryPattern(query: string): string | null {
  const tokens: string[] = [];
  let offset = 0;
  while (offset < query.length) {
    const whitespace = /^\s+/u.exec(query.slice(offset));
    if (whitespace) {
      tokens.push('\\s+');
      offset += whitespace[0].length;
      continue;
    }
    const word = /^[^\s]+/u.exec(query.slice(offset));
    if (!word) break;
    tokens.push(word[0].replace(REGEXP_SPECIAL, '\\$&'));
    offset += word[0].length;
  }
  return tokens.length > 0 ? tokens.join('') : null;
}

function* findSegmentMatches(
  segments: TranscriptTextSegment[],
  query: string,
): Generator<SegmentMatch> {
  if (query.length === 0 || segments.length === 0) return;

  const foldedSegments = segments.map((segment) => foldUnicode(segment.text));
  const segmentStarts: number[] = [];
  let transcript = '';
  for (let index = 0; index < segments.length; index += 1) {
    if (index > 0 && segments[index].gapBefore) transcript += '\0';
    segmentStarts[index] = transcript.length;
    transcript += foldedSegments[index].folded;
  }

  const pattern = queryPattern(foldUnicode(query).folded);
  if (!pattern) return;
  const matcher = new RegExp(pattern, 'gu');

  const segmentIndexAt = (offset: number): number => {
    let low = 0;
    let high = segmentStarts.length - 1;
    let result = 0;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (segmentStarts[middle] <= offset) {
        result = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return result;
  };

  let previous: SegmentMatch | undefined;
  for (;;) {
    const match = matcher.exec(transcript);
    if (!match) return;
    const start = match.index;
    const end = start + match[0].length - 1;
    const startSegment = segmentIndexAt(start);
    const endSegment = segmentIndexAt(end);
    const startCharacter = foldedSegments[startSegment].map[start - segmentStarts[startSegment]];
    const endCharacter = foldedSegments[endSegment].map[end - segmentStarts[endSegment]];
    if (!startCharacter || !endCharacter) continue;
    const next: SegmentMatch = {
      startSegment,
      startOffset: startCharacter.start,
      endSegment,
      endOffset: endCharacter.start + endCharacter.length,
    };
    if (
      previous
      && previous.startSegment === next.startSegment
      && previous.startOffset === next.startOffset
      && previous.endSegment === next.endSegment
      && previous.endOffset === next.endOffset
    ) continue;
    previous = next;
    yield next;
  }
}

function isBlockElement(element: Element, cache: WeakMap<Element, boolean>): boolean {
  const cached = cache.get(element);
  if (cached !== undefined) return cached;
  const block = BLOCK_TAGS.has(element.tagName)
    || !INLINE_DISPLAYS.has(getComputedStyle(element).display);
  cache.set(element, block);
  return block;
}

function closestBlock(
  text: Text,
  root: HTMLElement,
  cache: WeakMap<Element, boolean>,
): Element {
  let element = text.parentElement;
  while (element && element !== root && !isBlockElement(element, cache)) {
    element = element.parentElement;
  }
  return element ?? root;
}

export function findTranscriptRanges(root: HTMLElement, query: string): TranscriptSearchResult {
  if (query.length === 0) return { ranges: [], truncated: false };

  const document = root.ownerDocument;
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const element = node as Element;
          if (element.matches(EXCLUDED_TRANSCRIPT_SELECTOR)) return NodeFilter.FILTER_REJECT;
          if (
            element.matches('br, hr, wbr')
            && !element.closest(EXCLUDED_TRANSCRIPT_SELECTOR)
          ) return NodeFilter.FILTER_ACCEPT;
          return NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );

  const blockCache = new WeakMap<Element, boolean>();
  const whitespaceCache = new WeakMap<Element, WhitespaceMode>();
  const segments: TranscriptTextSegment[] = [];
  let forcedGap = false;

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      forcedGap = true;
      continue;
    }
    const textNode = node as Text;
    const source = textNode.nodeValue ?? '';
    if (source.length === 0 || !textNode.parentElement) continue;

    let mode = whitespaceCache.get(textNode.parentElement);
    if (!mode) {
      mode = whitespaceMode(getComputedStyle(textNode.parentElement).whiteSpace);
      whitespaceCache.set(textNode.parentElement, mode);
    }
    let normalized = normalizeWhitespace(source, mode);
    if (normalized.text.length === 0) continue;

    const block = closestBlock(textNode, root, blockCache);
    const previous = segments.at(-1);
    const gapBefore = forcedGap || !previous || previous.block !== block;
    if (
      !gapBefore
      && previous.text.endsWith(' ')
      && normalized.text.startsWith(' ')
    ) {
      normalized = {
        text: normalized.text.slice(1),
        map: normalized.map.slice(1),
      };
      if (normalized.text.length === 0) continue;
    }
    segments.push({
      text: normalized.text,
      gapBefore,
      node: textNode,
      block,
      whitespaceMap: normalized.map,
    });
    forcedGap = false;
  }

  const ranges: Range[] = [];
  for (const match of findSegmentMatches(segments, query)) {
    const start = segments[match.startSegment];
    const end = segments[match.endSegment];
    const range = document.createRange();
    range.setStart(start.node, start.whitespaceMap[match.startOffset]);
    range.setEnd(end.node, end.whitespaceMap[match.endOffset - 1] + 1);
    if (range.getClientRects().length === 0) continue;
    if (ranges.length >= SEARCH_RESULT_LIMIT) return { ranges, truncated: true };
    ranges.push(range);
  }
  return { ranges, truncated: false };
}

function highlightRegistry(): HighlightRegistryLike | null {
  if (typeof CSS === 'undefined') return null;
  // CSS.highlights is still missing from some TypeScript DOM declarations.
  return (CSS as typeof CSS & { highlights?: HighlightRegistryLike }).highlights ?? null;
}

function applyTranscriptHighlights(ranges: Range[], currentIndex: number): void {
  const registry = highlightRegistry();
  const HighlightConstructor = globalThis.Highlight as unknown as
    | HighlightConstructorLike
    | undefined;
  if (!registry || typeof HighlightConstructor !== 'function') return;
  if (ranges.length === 0) {
    clearTranscriptHighlights();
    return;
  }
  const all = new HighlightConstructor();
  for (const range of ranges) all.add(range);
  registry.set(TRANSCRIPT_SEARCH_HIGHLIGHT, all);
  const currentRange = ranges[currentIndex];
  if (currentRange) {
    const current = new HighlightConstructor();
    current.add(currentRange);
    registry.set(TRANSCRIPT_SEARCH_CURRENT_HIGHLIGHT, current);
  } else {
    registry.delete(TRANSCRIPT_SEARCH_CURRENT_HIGHLIGHT);
  }
}

export function clearTranscriptHighlights(): void {
  const registry = highlightRegistry();
  registry?.delete(TRANSCRIPT_SEARCH_HIGHLIGHT);
  registry?.delete(TRANSCRIPT_SEARCH_CURRENT_HIGHLIGHT);
}

function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (/Mac|iPod|iPhone|iPad/u.test(navigator.platform)) return true;
  const navigatorWithUserAgentData = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const platform = navigatorWithUserAgentData.userAgentData?.platform;
  return platform === 'macOS' || platform === 'iOS';
}

export function isTranscriptSearchShortcut(
  event: KeyboardEvent,
  applePlatform = isApplePlatform(),
): boolean {
  const modifier = applePlatform
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  return modifier
    && !event.altKey
    && !event.shiftKey
    && (event.code === 'KeyF' || event.key.toLowerCase() === 'f')
    && !event.defaultPrevented;
}

function isSearchRingNode(node: Node): boolean {
  return node instanceof Element
    && (
      node.classList.contains('tsearch-rings')
      || node.closest('.tsearch-rings') !== null
    );
}

function isSearchOwnedMutation(record: MutationRecord, pane: HTMLElement): boolean {
  if (record.type === 'attributes' && record.target === pane) return true;
  if (isSearchRingNode(record.target)) return true;
  if (record.type === 'childList') {
    const nodes = [...record.addedNodes, ...record.removedNodes];
    if (nodes.length > 0 && nodes.every(isSearchRingNode)) return true;
  }
  return false;
}

export const TranscriptSearch = forwardRef<TranscriptSearchHandle, TranscriptSearchProps>(
  function TranscriptSearch({ pane, reveal, mobile = false, onClose, readEarlier, loadingEarlier, earlierError }, ref) {
    const { language } = useLanguage();
    const [query, setQuery] = useState('');
    const [searching, setSearching] = useState(false);
    const [ranges, setRanges] = useState<Range[]>([]);
    const [currentIndex, setCurrentIndex] = useState(0);
    const [truncated, setTruncated] = useState(false);
    const [ringStyles, setRingStyles] = useState<CSSProperties[]>([]);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const composingRef = useRef(false);
    const rangesRef = useRef<Range[]>([]);
    const currentIndexRef = useRef(0);
    const queryRef = useRef('');
    const searchTimerRef = useRef<number | null>(null);
    const mutationTimerRef = useRef<number | null>(null);
    const ringTimerRef = useRef<number | null>(null);
    const lastMutationSearchAtRef = useRef(0);

    rangesRef.current = ranges;
    currentIndexRef.current = currentIndex;

    const resultCount = ranges.length;
    const footerOpen = query.trim() !== '' && !searching;
    const resultLabel = useMemo(() => {
      if (resultCount === 0) {
        if (readEarlier) return language === 'zh' ? '已加载的消息中无结果' : 'No matches in loaded messages';
        return language === 'zh' ? '无结果' : 'No results';
      }
      const count = `${currentIndex + 1}/${resultCount}`;
      if (truncated) return language === 'zh' ? `${count} · 仅显示前 1000 项` : `${count} · first 1000`;
      return readEarlier ? `${count} · ${language === 'zh' ? '已加载的消息' : 'loaded messages'}` : count;
    }, [currentIndex, language, readEarlier, resultCount, truncated]);

    const measureCurrentRings = useCallback(() => {
      const currentRange = rangesRef.current[currentIndexRef.current];
      if (!pane || !currentRange) {
        setRingStyles([]);
        return;
      }
      const paneRect = pane.getBoundingClientRect();
      const next: CSSProperties[] = [];
      for (const rect of currentRange.getClientRects()) {
        next.push({
          top: `${rect.top - paneRect.top + pane.scrollTop}px`,
          left: `${rect.left - paneRect.left}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
        });
      }
      setRingStyles(next);
    }, [pane]);

    const scheduleRingMeasure = useCallback(() => {
      if (rangesRef.current.length === 0) return;
      if (ringTimerRef.current !== null) window.clearTimeout(ringTimerRef.current);
      ringTimerRef.current = window.setTimeout(() => {
        ringTimerRef.current = null;
        measureCurrentRings();
      }, RING_REMEASURE_MS);
    }, [measureCurrentRings]);

    const selectCurrentRange = useCallback((nextIndex: number, nextRanges = rangesRef.current) => {
      if (nextRanges.length === 0) return;
      const normalizedIndex = (nextIndex + nextRanges.length) % nextRanges.length;
      currentIndexRef.current = normalizedIndex;
      setCurrentIndex(normalizedIndex);
      applyTranscriptHighlights(nextRanges, normalizedIndex);
      const range = nextRanges[normalizedIndex];
      if (range) reveal(range);
      window.requestAnimationFrame(measureCurrentRings);
    }, [measureCurrentRings, reveal]);

    const firstVisibleIndex = useCallback((nextRanges: Range[]): number => {
      const paneTop = pane?.getBoundingClientRect().top ?? 0;
      const index = nextRanges.findIndex((range) => {
        const rects = range.getClientRects();
        const lastRect = rects[rects.length - 1];
        return lastRect !== undefined && lastRect.bottom >= paneTop;
      });
      return index === -1 ? 0 : index;
    }, [pane]);

    const runSearch = useCallback((mode: 'first' | 'backward' | false = 'first') => {
      if (searchTimerRef.current !== null) {
        window.clearTimeout(searchTimerRef.current);
        searchTimerRef.current = null;
      }
      setSearching(false);
      const root = pane?.querySelector<HTMLElement>('.chat') ?? null;
      const trimmed = queryRef.current.trim();
      if (!trimmed || !root) {
        rangesRef.current = [];
        setRanges([]);
        setTruncated(false);
        currentIndexRef.current = 0;
        setCurrentIndex(0);
        clearTranscriptHighlights();
        setRingStyles([]);
        return;
      }

      const previousRange = rangesRef.current[currentIndexRef.current];
      const previousContainer = previousRange?.startContainer ?? null;
      const previousOffset = previousRange?.startOffset ?? 0;
      const result = findTranscriptRanges(root, trimmed);
      rangesRef.current = result.ranges;
      setRanges(result.ranges);
      setTruncated(result.truncated);

      if (result.ranges.length === 0) {
        currentIndexRef.current = 0;
        setCurrentIndex(0);
        applyTranscriptHighlights([], 0);
        setRingStyles([]);
        return;
      }

      if (mode !== false) {
        const visibleIndex = firstVisibleIndex(result.ranges);
        const nextIndex = mode === 'backward'
          ? (visibleIndex - 1 + result.ranges.length) % result.ranges.length
          : visibleIndex;
        selectCurrentRange(nextIndex, result.ranges);
        return;
      }

      const preservedIndex = previousContainer
        ? result.ranges.findIndex((range) => (
          range.startContainer === previousContainer && range.startOffset === previousOffset
        ))
        : -1;
      const nextIndex = preservedIndex >= 0 ? preservedIndex : firstVisibleIndex(result.ranges);
      currentIndexRef.current = nextIndex;
      setCurrentIndex(nextIndex);
      applyTranscriptHighlights(result.ranges, nextIndex);
      window.requestAnimationFrame(measureCurrentRings);
    }, [firstVisibleIndex, measureCurrentRings, pane, selectCurrentRange]);

    const scheduleSearch = useCallback((value: string) => {
      queryRef.current = value;
      setQuery(value);
      if (searchTimerRef.current !== null) {
        window.clearTimeout(searchTimerRef.current);
        searchTimerRef.current = null;
      }
      if (!value.trim()) {
        setSearching(false);
        runSearch();
        return;
      }
      setSearching(true);
      searchTimerRef.current = window.setTimeout(() => runSearch(), INPUT_DEBOUNCE_MS);
    }, [runSearch]);

    const move = useCallback((delta: number) => {
      if (rangesRef.current.length === 0) return;
      selectCurrentRange(currentIndexRef.current + delta);
    }, [selectCurrentRange]);

    const handleInputKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
      const composing = composingRef.current || event.nativeEvent.isComposing;
      if (event.key === 'Enter' && !composing) {
        event.preventDefault();
        if (searchTimerRef.current !== null) {
          runSearch(event.shiftKey ? 'backward' : 'first');
          return;
        }
        move(event.shiftKey ? -1 : 1);
      }
    }, [move, runSearch]);

    useImperativeHandle(ref, () => ({
      focusInput() {
        inputRef.current?.focus();
        inputRef.current?.select();
      },
    }), []);

    useEffect(() => {
      window.requestAnimationFrame(() => inputRef.current?.focus());
      if (!pane) return undefined;

      const mutationObserver = typeof MutationObserver === 'function'
        ? new MutationObserver((records) => {
          if (
            !queryRef.current.trim()
            || records.every((record) => isSearchOwnedMutation(record, pane))
            || searchTimerRef.current !== null
          ) return;

          if (Date.now() - lastMutationSearchAtRef.current >= MUTATION_MAX_STALE_MS) {
            lastMutationSearchAtRef.current = Date.now();
            if (mutationTimerRef.current !== null) {
              window.clearTimeout(mutationTimerRef.current);
              mutationTimerRef.current = null;
            }
            runSearch(false);
            return;
          }

          if (mutationTimerRef.current !== null) {
            window.clearTimeout(mutationTimerRef.current);
          }
          mutationTimerRef.current = window.setTimeout(() => {
            mutationTimerRef.current = null;
            if (searchTimerRef.current === null) {
              lastMutationSearchAtRef.current = Date.now();
              runSearch(false);
            }
          }, MUTATION_THROTTLE_MS);
        })
        : null;
      mutationObserver?.observe(pane, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['inert', 'style', 'class'],
      });

      pane.addEventListener('scroll', scheduleRingMeasure, { passive: true });
      const resizeTargets = [pane, pane.querySelector('.content-wrap')].filter(
        (target): target is Element => Boolean(target),
      );
      const resizeObserver = typeof ResizeObserver === 'function'
        ? new ResizeObserver(measureCurrentRings)
        : null;
      for (const target of resizeTargets) resizeObserver?.observe(target);

      return () => {
        mutationObserver?.disconnect();
        resizeObserver?.disconnect();
        pane.removeEventListener('scroll', scheduleRingMeasure);
      };
    }, [measureCurrentRings, pane, runSearch, scheduleRingMeasure]);

    useEffect(() => () => {
      if (searchTimerRef.current !== null) window.clearTimeout(searchTimerRef.current);
      if (mutationTimerRef.current !== null) window.clearTimeout(mutationTimerRef.current);
      if (ringTimerRef.current !== null) window.clearTimeout(ringTimerRef.current);
      clearTranscriptHighlights();
    }, []);

    const placeholder = language === 'zh' ? '搜索当前对话…' : 'Search conversation…';
    const closeLabel = language === 'zh' ? '关闭搜索' : 'Close search';
    const previousLabel = language === 'zh' ? '上一个结果' : 'Previous result';
    const nextLabel = language === 'zh' ? '下一个结果' : 'Next result';

    return (
      <div
        className={`tsearch${mobile ? ' mobile' : ''}`}
         role="search"
         onKeyDown={(event) => {
           if (
             event.key === 'Escape'
             && !composingRef.current
             && !event.nativeEvent.isComposing
           ) {
             event.preventDefault();
             event.stopPropagation();
             onClose();
           }
         }}
      >
        <div className="tsearch-main">
          <G2IconGlyph className="tsearch-icon" name="search" size={16} aria-hidden="true" />
          <input
            data-input-owner="g2-transcript-search"
            ref={inputRef}
            type="text"
            className="tsearch-input"
            value={query}
            placeholder={placeholder}
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => scheduleSearch(event.target.value)}
            onKeyDown={handleInputKeyDown}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
          />
          {searching ? (
            <span className="tsearch-spin">
              <G2Spinner
                size="sm"
                label={language === 'zh' ? '搜索中' : 'Searching'}
              />
            </span>
          ) : null}
          <span className="tsearch-sep" aria-hidden="true" />
          <IconButton
            className="tsearch-close"
            size="sm"
            label={closeLabel}
            onClick={onClose}
          >
            <G2IconGlyph name="close" size={16} />
          </IconButton>
        </div>

        <div className={`tsearch-foot-wrap${footerOpen ? ' open' : ''}`} inert={!footerOpen}>
          <div className={readEarlier ? 'tsearch-foot has-earlier' : 'tsearch-foot'}>
            <IconButton
              size="sm"
              label={previousLabel}
              disabled={resultCount === 0}
              onClick={() => move(-1)}
            >
              <G2IconGlyph name="arrow-up" size={16} />
            </IconButton>
            <IconButton
              size="sm"
              label={nextLabel}
              disabled={resultCount === 0}
              onClick={() => move(1)}
            >
              <G2IconGlyph name="arrow-down" size={16} />
            </IconButton>
            <span className="tsearch-count" role="status">{resultLabel}</span>
            {readEarlier ? <Button type="button" variant="ghost" size="sm"
              disabled={loadingEarlier} onClick={readEarlier}>
              {loadingEarlier ? (language === 'zh' ? '读取中…' : 'Loading…')
                : (language === 'zh' ? '搜索更早消息' : 'Search earlier messages')}
            </Button> : null}
          </div>
          {earlierError ? <div className="tsearch-foot" role="alert">{earlierError}</div> : null}
        </div>

        {pane ? createPortal(
          <div className="tsearch-rings" aria-hidden="true">
            {ringStyles.map((style, index) => (
              <div key={index} className="tsearch-ring" style={style} />
            ))}
          </div>,
          pane,
        ) : null}
      </div>
    );
  },
);
