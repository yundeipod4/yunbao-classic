import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import {
  parseMarkdownBlocks,
  parseMarkdownListLine,
  type MarkdownListLine,
  extractPreviewFrontmatter,
  type MarkdownBlock,
  type TableAlign,
  type MarkdownSourceRange,
} from '../services/markdownBlocks';
import { parseChatTextForDisplay } from '../services/chatMediaContent';
import { ChatReadingBranch, useChatReadingScroll, useChatReadingState } from './chat/chatReadingState';
import {
  markdownRenderPlan,
  type MarkdownCodeRenderer,
} from '../services/markdownRenderPlan';
import {
  highlightCodeInWorker,
  shikiThemeSnapshot,
  subscribeShikiTheme,
  type HighlightedCode,
  type HighlightedCodeToken,
  type ShikiThemeName,
} from '../services/shikiHighlighter';
import {
  AT_PATH_RE,
  FILE_MARKER_RE,
  importedDocumentName,
  findPathCandidates,
  markdownLocalPath,
  markdownDestination,
  parseMessageFileTarget,
  resolveMessagePath,
  type MessagePathResolution,
  type MessagePathEvidence,
  type ResolveMessagePath,
} from '../services/workspacePathLinks';
import { resolveWorkspaceMediaUrl } from '../services/workspaceApi';
import {
  resolveStreamingTextState,
  type StreamingTextState,
} from '../services/streamingPresentation';
import { copySessionText } from '../services/sessionMarkdown';
import { parseFrontmatter } from '../services/markdownFrontmatter';
import { createInlineMathMatcher } from '../services/markdownMath';
import { MarkdownMath } from './chat/MarkdownMath';
import { MarkdownMermaid } from './chat/MarkdownMermaid';
import { useOptionalLanguage } from './LanguageContext';
import { G2IconGlyph } from './ui/G2IconGlyph';
import { IconButton } from './ui/IconButton';
import { Card, CardBody } from './ui/Card';
import { Badge } from './ui/Badge';
import { markdownCodeHeader } from './ui/markdownCodeIcons';
import { YunbaoIcon, type YunbaoIconName } from './ui/YunbaoIcon';

export type ChatRenderHandlers = {
  onOpenPath?: (path: string, line?: number) => void;
  /** Protocol paths are exact targets, not prose filename candidates. */
  onOpenExplicitPath?: (path: string, line?: number) => void;
  resolvePath?: ResolveMessagePath;
  /** Optional product navigation; true means the original link was handled. */
  onOpenLink?: (href: string) => boolean;
  resolveImageSrc?: (path: string) => Promise<string>;
  onOpenImage?: (url: string, alt: string) => void;
  imageScope?: string;
};

const MarkdownHandlersContext = createContext<ChatRenderHandlers | undefined>(undefined);
export const MessageRenderScope = MarkdownHandlersContext.Provider;

export type {MessagePathResolution} from '../services/workspacePathLinks';
export type OpenMessageFile = (path: string, runId?: string, line?: number, resolution?: MessagePathResolution) => void;

export function createMessageRenderHandlers(runId: string, cwd: string, facts: readonly MessagePathEvidence[], onOpenFile?: OpenMessageFile, onResolveMedia = resolveWorkspaceMediaUrl): ChatRenderHandlers {
  const resolvePath = (target: string) => resolveMessagePath(target, cwd, facts);
  return {
    resolvePath,
    onOpenPath: onOpenFile ? (path, line) => onOpenFile(path, runId, line, resolvePath(path)) : undefined,
    onOpenExplicitPath: onOpenFile ? (path, line) => {
      const target = !cwd || /^(?:[\\/]|~[\\/]|[a-z][a-z\d+.-]*:)/i.test(path)
        ? path : `${cwd.replace(/[\\/]$/, '')}/${path}`;
      onOpenFile(path, runId, line, {kind:'cwd-assumed', path:target});
    } : undefined,
    imageScope: `${runId}\n${cwd}`,
    resolveImageSrc: async path => {
      if (/^(?:https?:|data:|blob:)/i.test(path)) return path;
      const resolution = resolvePath(path);
      if (resolution.kind === 'ambiguous') throw new Error(`图片有多个候选：${resolution.candidates.join('、')}`);
      return onResolveMedia(resolution.path, runId);
    },
  };
}

/** Same Markdown context for one execution's prose and plain-text receipts.
 * Stable path facts keep historical Markdown memo boundaries effective. */
export function MessagePathScope({runId, cwd, evidence, onOpenFile, onResolveMedia, children}: {
  runId: string; cwd: string; evidence: readonly MessagePathEvidence[];
  onOpenFile?: OpenMessageFile;
  onResolveMedia?: (path: string, runId: string) => Promise<string>;
  children: (handlers: ChatRenderHandlers) => React.ReactNode;
}) {
  const stableEvidence = useRef(evidence);
  // These are bounded source descriptors, never document bodies. A path and
  // tool ID may recur with a different saved turn or attachment precedence.
  if (evidence.length !== stableEvidence.current.length || evidence.some((item, index) =>
    item !== stableEvidence.current[index] && JSON.stringify(item) !== JSON.stringify(stableEvidence.current[index]))) {
    stableEvidence.current = evidence;
  }
  const facts = stableEvidence.current;
  const handlers = useMemo(() => createMessageRenderHandlers(runId, cwd, facts, onOpenFile, onResolveMedia), [runId, cwd, facts, onOpenFile, onResolveMedia]);
  return <MarkdownHandlersContext.Provider value={handlers}>{children(handlers)}</MarkdownHandlersContext.Provider>;
}

/** Link paths only; keep the parent's plain-text whitespace and copy payload. */
export function PlainPathText({text}: {text: string}) {
  const handlers = useContext(MarkdownHandlersContext);
  return <>{handlers?.onOpenPath ? linkifyPlainLine(text, 'plain-path', handlers, false, true) : text}</>;
}

export function useMessageRenderHandlers() { return useContext(MarkdownHandlersContext); }

/** Explicit navigation ends a reading selection before finding a new anchor.
 * Native selectionchange is queued; settle the original renderer synchronously
 * so a locator cannot select and lock the stale DOM again. */
export function releaseMarkdownSelection() {
  flushSync(() => {
    document.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));
  });
}

export type ChatRenderOptions = {
  renderCodeBlock?: (
    block: Extract<MarkdownBlock, { type: 'code' }>,
  ) => React.ReactNode | undefined;
  renderNoteBlock?: (
    block: Extract<MarkdownBlock, { type: 'note' }>,
  ) => React.ReactNode | undefined;
  streaming?: boolean;
};

type StreamingTextViewState = StreamingTextState & {
  animationVersion: number;
};

function intersectsSelection(node: HTMLElement | null): boolean {
  const selection = node?.ownerDocument.getSelection();
  if (!node || !selection || selection.isCollapsed) return false;
  for (let index = 0; index < selection.rangeCount; index += 1) {
    if (selection.getRangeAt(index).intersectsNode(node)) return true;
  }
  return false;
}

/**
 * React port of the reference Markstream TextNode lifecycle. The existing
 * text stays mounted while only the cumulative suffix receives the fade.
 */
function StreamingTextNode({ content }: { content: string }) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const pendingSettlement = useRef<(() => void) | null>(null);
  const previousContentRef = useRef(content);
  const [view, setView] = useState<StreamingTextViewState>({
    settledContent: content,
    streamedDelta: '',
    animationVersion: 0,
  });

  useLayoutEffect(() => {
    const persistedContent = previousContentRef.current;
    previousContentRef.current = content;
    setView((current) => {
      const transition = resolveStreamingTextState({
        nextContent: content,
        persistedContent,
        currentState: current,
        streamingEnabled: true,
      });
      return {
        settledContent: transition.settledContent,
        streamedDelta: transition.streamedDelta,
        animationVersion: current.animationVersion + (transition.appended ? 1 : 0),
      };
    });
  }, [content]);

  useEffect(() => () => pendingSettlement.current?.(), []);

  const settleDelta = () => {
    if (intersectsSelection(rootRef.current)) {
      if (!pendingSettlement.current) {
        const onSelectionChange = () => {
          if (intersectsSelection(rootRef.current)) return;
          pendingSettlement.current?.();
          pendingSettlement.current = null;
          settleDelta();
        };
        document.addEventListener('selectionchange', onSelectionChange);
        pendingSettlement.current = () => document.removeEventListener('selectionchange', onSelectionChange);
      }
      return;
    }
    setView((current) => current.streamedDelta
      ? {
        settledContent: `${current.settledContent}${current.streamedDelta}`,
        streamedDelta: '',
        animationVersion: current.animationVersion,
      }
      : current);
  };

  return (
    <span ref={rootRef} className="yunbao-stream-text-node" data-stream-text-node="true">
      {view.settledContent ? <span>{view.settledContent}</span> : null}
      {view.streamedDelta ? (
        <span
          className={`yunbao-stream-text-delta yunbao-stream-text-delta--${view.animationVersion % 2 === 0 ? 'a' : 'b'}`}
          onAnimationEnd={settleDelta}
        >
          {view.streamedDelta}
        </span>
      ) : null}
    </span>
  );
}

function renderedText(content: string, key: string, streaming: boolean): React.ReactNode {
  return streaming
    ? <StreamingTextNode key={key} content={content} />
    : content;
}

function ChatMarkdownImage({ src: rawSource, alt, handlers: fallback }: { src: string; alt: string; handlers: ChatRenderHandlers }) {
  const source = markdownDestination(rawSource);
  const handlers = useContext(MarkdownHandlersContext) ?? fallback;
  const language = useOptionalLanguage()?.language ?? 'zh';
  const external = /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(source);
  const src = external ? source : markdownLocalPath(source);
  const resolver = external ? undefined : handlers.resolveImageSrc;
  const candidate = resolver ? handlers.resolvePath?.(src) : undefined;
  // New execution evidence can change a relative image's target inside the
  // same run. It is a different resource, not a refresh of the previous image.
  const scope = candidate ? `${handlers.imageScope ?? ''}\n${candidate.kind === 'ambiguous' ? 'ambiguous' : candidate.path}` : handlers.imageScope;
  const [resolved, setResolved] = useState<{
    src: string; scope?: string; url?: string; resolver: typeof resolver; failed?: boolean;
  }>();
  const [imageState, setImageState] = useState<{ url: string; state: 'loaded' | 'failed' }>();

  useEffect(() => {
    if (!resolver) return;
    let active = true;
    resolver(src).then(url => {
      if (active) setResolved({ src, scope, url, resolver });
    }, () => {
      if (active) setResolved(previous => ({
        src, scope, resolver, failed: true,
        url: previous?.src === src && previous.scope === scope ? previous.url : undefined,
      }));
    });
    return () => { active = false; };
  }, [src, scope, resolver]);

  // Keep an already displayed image during same-document refresh, but never
  // reuse it across document/run changes or accept an obsolete async result.
  const current = resolved?.src === src && resolved.scope === scope ? resolved : undefined;
  const url = resolver ? current?.url : src;
  const failed = Boolean(resolver && current?.resolver === resolver && current.failed)
    || Boolean(url && imageState?.url === url && imageState.state === 'failed');
  const loaded = Boolean(url && imageState?.url === url && imageState.state === 'loaded');
  const state = failed ? 'failed' : loaded ? 'loaded' : 'loading';

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="yunbao-chat-image-container"
      data-chat-image-state={state}
      onClick={handlers.onOpenImage ? event => {
        event.preventDefault();
        if (url && loaded) handlers.onOpenImage?.(url, alt);
      } : undefined}
    >
      {!loaded && !failed ? (
        <span className="yunbao-chat-image-shimmer" aria-hidden />
      ) : null}
      <img
        src={url}
        alt={alt || 'generated image'}
        className={`yunbao-chat-image ${loaded ? 'is-loaded' : failed ? 'is-failed' : 'is-loading'}`}
        onLoad={() => { if (url) setImageState({ url, state: 'loaded' }); }}
        onError={() => { if (url) setImageState({ url, state: 'failed' }); }}
      />
      {failed ? <span className="yunbao-chat-image-error" role="status">
        {language === 'zh' ? '图片无法加载' : 'Image could not be loaded'}
      </span> : null}
    </a>
  );
}

function PathLink({
  path,
  line,
  onOpenPath,
  children,
}: {
  path: string;
  line?: number;
  onOpenPath?: (path: string, line?: number) => void;
  children?: React.ReactNode;
}) {
  const handlers = useContext(MarkdownHandlersContext);
  const resolution = handlers?.resolvePath?.(path);
  const title = resolution?.kind === 'ambiguous'
    ? `多个候选，未选择：\n${resolution.candidates.join('\n')}`
    : resolution?.kind === 'attachment' ? `${resolution.path}\n原任务已接收的附件`
    : resolution ? `${resolution.path}\n${resolution.kind === 'skill-source' ? '此前实际读取的 Skill 原修订' : resolution.kind === 'skill-result' ? '已保存的 Skill 工具返回' : resolution.kind === 'tool-evidence' ? '当前执行轮工具路径' : '按工作区推导，未核验存在'}` : path;
  return (
    <button
      type="button"
      className="g2-markdown-file-link"
      title={line ? `${title}\n第 ${line} 行` : title}
      data-line={line}
      data-path-source={resolution?.kind}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        (handlers ? handlers.onOpenPath : onOpenPath)?.(path, line);
      }}
    >
      {children ?? path}
    </button>
  );
}

function MarkdownLink({href, handlers: fallback, children}: {
  href: string; handlers: ChatRenderHandlers; children: React.ReactNode;
}) {
  const handlers = useContext(MarkdownHandlersContext) ?? fallback;
  return <a href={href} target="_blank" rel="noopener noreferrer" className="g2-markdown-link"
    onClick={event => { if (handlers.onOpenLink?.(href)) { event.preventDefault(); event.stopPropagation(); } }}>
    {children}
  </a>;
}

type PathHit = {
  start: number;
  end: number;
  path: string;
  kind: 'file' | 'at' | 'path';
};

function linkifyPlainLine(
  line: string,
  keyPrefix: string,
  handlers: ChatRenderHandlers,
  streaming = false,
  preserveLabels = false,
): React.ReactNode {
  const hits: PathHit[] = [];
  let match: RegExpExecArray | null;
  const markerRe = new RegExp(FILE_MARKER_RE.source, 'gi');
  while ((match = markerRe.exec(line)) !== null) {
    hits.push({
      start: match.index,
      end: match.index + match[0].length,
      path: match[1].trim(),
      kind: 'file',
    });
  }
  const atRe = new RegExp(AT_PATH_RE.source, 'g');
  while ((match = atRe.exec(line)) !== null) {
    hits.push({
      start: match.index,
      end: match.index + match[0].length,
      path: match[1],
      kind: 'at',
    });
  }
  for (const candidate of findPathCandidates(line)) {
    // Kimi's plain-prose links require a filename boundary. A bare mixed
    // Chinese/ASCII token may be prose ("依方法workflows.md") or a different
    // filename ("公司workflows.md"). Without evidence for the whole spelling,
    // leave it as text; never strip a prefix and borrow another file's receipt.
    // Explicit Markdown, tool receipts and rooted paths keep their own target.
    if (!preserveLabels && /^[\p{Script=Han}]+[A-Za-z0-9_]/u.test(candidate.raw)
      && !/[\\/]/.test(candidate.raw)) {
      const resolution = handlers.resolvePath?.(parseMessageFileTarget(candidate.raw)?.path ?? candidate.raw);
      if (!resolution || resolution.kind === 'cwd-assumed') continue;
    }
    const overlaps = hits.some(
      (hit) => !(candidate.end <= hit.start || candidate.start >= hit.end),
    );
    if (!overlaps) {
      hits.push({ ...candidate, path: candidate.raw, kind: 'path' });
    }
  }
  hits.sort((left, right) => left.start - right.start);
  if (!hits.length) return renderedText(line, `${keyPrefix}-text`, streaming);

  const rendered: React.ReactNode[] = [];
  let cursor = 0;
  hits.forEach((hit, index) => {
    if (hit.start < cursor) return;
    if (hit.start > cursor) {
      rendered.push(renderedText(
        line.slice(cursor, hit.start),
        `${keyPrefix}-text-${index}`,
        streaming,
      ));
    }
    const target = hit.kind === 'file' ? {path: hit.path.trim()} : parseMessageFileTarget(hit.path);
    const cleaned = target?.path ?? hit.path;
    const label = hit.kind === 'file'
      ? importedDocumentName(cleaned) ?? `[file: ${cleaned}]`
      : hit.kind === 'at'
        ? `@${hit.path}`
        : hit.path;
    rendered.push(
      <PathLink
        key={`${keyPrefix}-path-${index}`}
        path={cleaned}
        line={target?.line}
        onOpenPath={handlers.onOpenPath}
      >
        {preserveLabels ? line.slice(hit.start, hit.end) : label}
      </PathLink>,
    );
    cursor = hit.end;
  });
  if (cursor < line.length) {
    rendered.push(renderedText(line.slice(cursor), `${keyPrefix}-text-end`, streaming));
  }
  return <>{rendered}</>;
}

/** Keep the existing inline grammar, without rescanning an unclosed link at
 * every '['. Closing positions only move forward, including a missing ')'. */
function* inlineTokens(value: string): Generator<{ index: number; token: string; math?: string }> {
  const simple = /\\[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]|\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|(?<![*\w])\*[^*\n]+\*(?![*\w])/y;
  const math = value.includes('$') ? createInlineMathMatcher(value) : null;
  let lastMathEnd = -1;
  let bracketEnd = -1;
  let parentheses: Map<number, number> | undefined;
  for (let index = 0; index < value.length;) {
    const formula = value[index] === '$' ? math?.(index, lastMathEnd) : null;
    if (formula) {
      yield { index, token: value.slice(index, formula.end), math: formula.content };
      index = lastMathEnd = formula.end;
      continue;
    }
    const image = value[index] === '!' && value[index + 1] === '[';
    const labelStart = index + (image ? 2 : 1);
    let end = -1;
    if (image || value[index] === '[') {
      if (bracketEnd < labelStart) {
        const found = value.indexOf(']', labelStart);
        bracketEnd = found < 0 ? value.length : found;
      }
      if (bracketEnd < value.length && (image || bracketEnd > labelStart) && value[bracketEnd + 1] === '(') {
        const destinationStart = bracketEnd + 2;
        {
          // Pair once: balanced filenames such as report(1).pdf must survive,
          // while repeated unclosed links must not restart a quadratic scan.
          if (!parentheses) {
            parentheses = new Map();
            const opens: number[] = [];
            let angleEnd = -1;
            for (let at = 0; at < value.length; at++) {
              if (value[at] === '\\') { at++; continue; }
              if (value[at] === '(' && value[at + 1] === '<') {
                if (angleEnd < at + 2) {
                  const found = value.indexOf('>', at + 2);
                  angleEnd = found < 0 ? value.length : found;
                }
                if (value[angleEnd + 1] === ')') {
                  parentheses.set(at, angleEnd + 1);
                  at = angleEnd + 1;
                  continue;
                }
              }
              if (value[at] === '(') opens.push(at);
              else if (value[at] === ')' && opens.length) parentheses.set(opens.pop()!, at);
            }
          }
          const destinationEnd = parentheses.get(destinationStart - 1) ?? value.length;
          if (destinationEnd < value.length && destinationEnd > destinationStart) end = destinationEnd + 1;
        }
      }
    } else if ('\\*~`'.includes(value[index])) {
      simple.lastIndex = index;
      const match = simple.exec(value);
      if (match) end = index + match[0].length;
    }
    if (end > index) {
      yield { index, token: value.slice(index, end) };
      index = end;
    } else {
      index += 1;
    }
  }
}

function formatInline(
  value: string,
  handlers: ChatRenderHandlers,
  keyPrefix: string,
  streaming = false,
): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let index = 0;
  for (const match of inlineTokens(value)) {
    if (match.index > cursor) {
      parts.push(
        <React.Fragment key={`${keyPrefix}-plain-${index}`}>
          {linkifyPlainLine(
            value.slice(cursor, match.index),
            `${keyPrefix}-plain-${index}`,
            handlers,
            streaming,
          )}
        </React.Fragment>,
      );
    }
    const token = match.token;
    if (match.math !== undefined) {
      parts.push(<MarkdownMath key={`${keyPrefix}-math-${index}`} content={match.math} source={token} />);
    } else if (token.startsWith('\\')) {
      parts.push(renderedText(token.slice(1), `${keyPrefix}-escape-${index}`, streaming));
    } else if (token.startsWith('![')) {
      const image = token.match(/^!\[([^\]]*)\]\(([\s\S]+)\)$/);
      parts.push(
        <ChatMarkdownImage
          key={`${keyPrefix}-image-${index}`}
          src={image?.[2] ?? ''}
          alt={image?.[1] ?? ''}
          handlers={handlers}
        />,
      );
    } else if (token.startsWith('**')) {
      parts.push(
        <strong key={`${keyPrefix}-bold-${index}`} className="g2-markdown-strong">
          {formatInline(token.slice(2, -2), handlers, `${keyPrefix}-bold-text-${index}`, streaming)}
        </strong>,
      );
    } else if (token.startsWith('~~')) {
      parts.push(
        <del key={`${keyPrefix}-del-${index}`} className="g2-markdown-deletion">
          {formatInline(token.slice(2, -2), handlers, `${keyPrefix}-del-text-${index}`, streaming)}
        </del>,
      );
    } else if (token.startsWith('`')) {
      parts.push(
        <code
          key={`${keyPrefix}-code-${index}`}
          className="g2-inline-code"
        >
          {renderedText(token.slice(1, -1), `${keyPrefix}-code-text-${index}`, streaming)}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const link = token.match(/^\[([^\]]+)\]\(([\s\S]+)\)$/);
      const href = link?.[2] ?? '';
      const target = handlers.onOpenPath ? parseMessageFileTarget(href, true) : null;
      parts.push(
        target ? (
          <PathLink key={`${keyPrefix}-link-${index}`} path={target.path} line={target.line} onOpenPath={handlers.onOpenPath}>
            {renderedText(link?.[1] ?? token, `${keyPrefix}-link-text-${index}`, streaming)}
          </PathLink>
        ) : (
        <MarkdownLink
          key={`${keyPrefix}-link-${index}`}
          href={href}
          handlers={handlers}
        >
          {renderedText(link?.[1] ?? token, `${keyPrefix}-link-text-${index}`, streaming)}
        </MarkdownLink>
        ),
      );
    } else {
      parts.push(
        <em key={`${keyPrefix}-em-${index}`} className="g2-markdown-emphasis">
          {formatInline(token.slice(1, -1), handlers, `${keyPrefix}-em-text-${index}`, streaming)}
        </em>,
      );
    }
    cursor = match.index + token.length;
    index += 1;
  }
  if (cursor < value.length) {
    parts.push(
      <React.Fragment key={`${keyPrefix}-plain-end`}>
        {linkifyPlainLine(value.slice(cursor), `${keyPrefix}-plain-end`, handlers, streaming)}
      </React.Fragment>,
    );
  }
  return parts.length ? <>{parts}</> : linkifyPlainLine(value, keyPrefix, handlers, streaming);
}

/** 2.1.1 overlay scrollbars. They never clone or change the reading content. */
function MarkdownScrollbars({viewportRef}: {viewportRef: React.RefObject<HTMLElement | null>}) {
  type Track = {axis: 'horizontal' | 'vertical'; size: number; offset: number; range: number; travel: number};
  const [tracks, setTracks] = useState<Track[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const drag = useRef<{pointerId: number; axis: Track['axis']; pointer: number; scroll: number; range: number; travel: number} | null>(null);
  useLayoutEffect(() => {
    const viewport = viewportRef.current!;
    const measure = () => {
      const next: Track[] = [];
      for (const axis of ['horizontal', 'vertical'] as const) {
        const visible = axis === 'horizontal' ? viewport.clientWidth : viewport.clientHeight;
        const full = axis === 'horizontal' ? viewport.scrollWidth : viewport.scrollHeight;
        const scroll = axis === 'horizontal' ? viewport.scrollLeft : viewport.scrollTop;
        const length = Math.max(0, visible - 8), range = full - visible;
        if (range <= 1 || length <= 0) continue;
        const size = Math.min(length, Math.max(24, visible / full * length));
        const travel = length - size;
        next.push({axis, size, travel, range, offset: Math.max(0, Math.min(range, scroll)) / range * travel});
      }
      setTracks(previous => previous.length === next.length && previous.every((track, i) =>
        Object.keys(track).every(key => track[key as keyof Track] === next[i][key as keyof Track])) ? previous : next);
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(viewport);
    if (viewport.firstElementChild) resize.observe(viewport.firstElementChild);
    const mutation = new MutationObserver(measure);
    mutation.observe(viewport, {childList: true, subtree: true, characterData: true, attributes: true});
    viewport.addEventListener('scroll', measure, {passive: true});
    return () => { resize.disconnect(); mutation.disconnect(); viewport.removeEventListener('scroll', measure); };
  }, [viewportRef]);
  return <>{tracks.map(track => <div
    key={track.axis}
    ref={node => {
      if (!node) return;
      const wheel = (event: WheelEvent) => {
        const viewport = viewportRef.current!, horizontal = track.axis === 'horizontal';
        const before = horizontal ? viewport.scrollLeft : viewport.scrollTop;
        const delta = horizontal ? event.deltaX || (event.shiftKey ? event.deltaY : 0) : event.deltaY;
        const scale = event.deltaMode === 1 ? 22 : event.deltaMode === 2 ? viewport.clientHeight : 1;
        if (horizontal) viewport.scrollLeft += delta * scale; else viewport.scrollTop += delta * scale;
        if (before !== (horizontal ? viewport.scrollLeft : viewport.scrollTop)) {
          event.preventDefault(); event.stopPropagation();
        }
      };
      node.addEventListener('wheel', wheel, {passive: false});
      return () => node.removeEventListener('wheel', wheel);
    }}
    aria-hidden="true"
    className={`g2-markdown-scrollbar ${track.axis === 'horizontal' ? 'g2-markdown-scrollbar--horizontal' : 'g2-markdown-scrollbar--vertical'}${dragging === track.axis ? ' is-dragging' : ''}`}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopPropagation();
      const viewport = viewportRef.current!, horizontal = track.axis === 'horizontal';
      const coordinate = horizontal ? event.clientX : event.clientY;
      if (event.target === event.currentTarget) {
        const rect = event.currentTarget.getBoundingClientRect();
        const scroll = (coordinate - (horizontal ? rect.left : rect.top) - track.size / 2) / Math.max(1, track.travel) * track.range;
        if (horizontal) viewport.scrollLeft = scroll; else viewport.scrollTop = scroll;
      }
      drag.current = {pointerId: event.pointerId, axis: track.axis, pointer: coordinate,
        scroll: horizontal ? viewport.scrollLeft : viewport.scrollTop, range: track.range, travel: track.travel};
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(track.axis);
    }}
    onPointerMove={event => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      const viewport = viewportRef.current!, horizontal = current.axis === 'horizontal';
      const scroll = current.scroll + ((horizontal ? event.clientX : event.clientY) - current.pointer) / Math.max(1, current.travel) * current.range;
      if (horizontal) viewport.scrollLeft = scroll; else viewport.scrollTop = scroll;
    }}
    onPointerUp={() => {drag.current = null; setDragging(null);}}
    onPointerCancel={() => {drag.current = null; setDragging(null);}}
    onLostPointerCapture={() => {drag.current = null; setDragging(null);}}
  ><span className="g2-markdown-scrollbar-thumb" style={track.axis === 'horizontal'
    ? {width: track.size, transform: `translateX(${track.offset}px)`}
    : {height: track.size, transform: `translateY(${track.offset}px)`}} /></div>)}</>;
}

export function ChatCodeBlock({
  lang,
  code,
  codeRenderer = 'shiki',
  streaming = false,
  headerControls,
  headerActions,
  preview,
  notice,
  framed = true,
  wrap,
  readingKey = 'code',
}: {
  lang: string;
  code: string;
  codeRenderer?: MarkdownCodeRenderer;
  streaming?: boolean;
  headerControls?: React.ReactNode;
  headerActions?: React.ReactNode;
  preview?: React.ReactNode;
  notice?: React.ReactNode;
  framed?: boolean;
  wrap?: boolean;
  readingKey?: string;
}) {
  const language = useOptionalLanguage();
  const t = (key: string) => language?.t(key) ?? key;
  const [showLineNumbers, setShowLineNumbers] = useChatReadingState(`${readingKey}:line-numbers`, false, code);
  const [wrapCode, setWrapCode] = useChatReadingState(`${readingKey}:wrap`, false, code);
  const [copied, setCopied] = useState(false);
  const codeViewportRef = useRef<HTMLElement>(null);
  useChatReadingScroll(codeViewportRef, `${readingKey}:scroll`, code);
  // Published Markdown enhances a settled code block once. Resuming text
  // updates must not remove its controls or discard the user's choices.
  const [controlsReady, setControlsReady] = useState(!streaming);
  useEffect(() => {
    if (!streaming) setControlsReady(true);
  }, [streaming]);
  const copiedTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
  }, []);
  const theme = useSyncExternalStore(
    subscribeShikiTheme,
    shikiThemeSnapshot,
    (): ShikiThemeName => 'github-light',
  );
  const [highlighted, setHighlighted] = useState<{
    result: HighlightedCode;
    sourceLines: string[];
    language: string;
  } | null>(null);
  const activeHighlight = codeRenderer === 'shiki' && highlighted?.language === lang
    ? highlighted
    : null;
  // CodeBlockNode strips one terminal line ending for display only. Keep the
  // parser's complete payload for copy and Yunbao renderer extensions.
  const displayCode = code.replace(/\r\n$|\n$|\r$/, '');
  const lines = displayCode.split('\n');
  const header = markdownCodeHeader(lang);
  const enhancedCode = codeRenderer === 'shiki';
  const controlsVisible = !enhancedCode || controlsReady;
  const codeBodyStyle = {
    ...(enhancedCode && showLineNumbers
      ? { '--md-nums-gutter': `${Math.max(String(lines.length).length + 1, 4)}ch` }
      : {}),
  } as React.CSSProperties;

  useEffect(() => {
    let stale = false;
    if (codeRenderer !== 'shiki') return () => { stale = true; };
    const requestTimer = window.setTimeout(() => {
      void highlightCodeInWorker(displayCode, lang, theme).then((result) => {
        if (!stale) {
          setHighlighted(result ? { result, sourceLines: displayCode.split('\n'), language: lang } : null);
        }
      });
    }, 32);
    return () => {
      stale = true;
      window.clearTimeout(requestTimer);
    };
  }, [displayCode, codeRenderer, lang, theme]);

  const tokenStyle = (token: HighlightedCodeToken): React.CSSProperties => ({
    backgroundColor: token.bgColor,
    color: token.color,
    fontStyle: token.fontStyle && (token.fontStyle & 1) ? 'italic' : undefined,
    fontWeight: token.fontStyle && (token.fontStyle & 2) ? 700 : undefined,
    textDecoration: token.fontStyle && (token.fontStyle & 4) ? 'underline' : undefined,
  });

  return (
    <div
      data-code-renderer={codeRenderer}
      className={`g2-markdown-code-block${framed ? '' : ' is-unframed'}`}
    >
      <div className="g2-markdown-code-block__header" hidden={!framed}>
        <div className="g2-markdown-code-block__header-main">
          <G2IconGlyph
            name={header.icon}
            size={16}
            className="g2-markdown-code-block__language-icon"
            aria-hidden="true"
          />
          <span className="g2-markdown-code-block__language">
            {header.label}
          </span>
        </div>
        {headerControls}
        <div className="g2-markdown-code-block__actions">
          {headerActions}
          {!preview && enhancedCode && controlsVisible ? (
            <IconButton
              size="sm"
              label={showLineNumbers ? t('Hide line numbers') : t('Show line numbers')}
              aria-pressed={showLineNumbers}
              className="g2-markdown-code-action g2-markdown-code-action--toggle"
              onClick={() => setShowLineNumbers((visible) => !visible)}
            >
              <G2IconGlyph name="list-numbers" size={14} aria-hidden="true" />
            </IconButton>
          ) : null}
          {!preview && controlsVisible ? (
            <IconButton
              size="sm"
              label={wrapCode ? t('Disable word wrap') : t('Enable word wrap')}
              aria-pressed={wrapCode}
              className="g2-markdown-code-action g2-markdown-code-action--toggle"
              onClick={() => setWrapCode((enabled) => !enabled)}
            >
              <G2IconGlyph
                name={wrapCode ? 'text-wrap-disabled' : 'text-wrap'}
                size={14}
                aria-hidden="true"
              />
            </IconButton>
          ) : null}
          <IconButton
            size="sm"
            label={copied ? t('Copied') : t('Copy')}
            title={copied ? t('Copied') : t('Copy code')}
            className="g2-markdown-code-action"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(code);
                setCopied(true);
                if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
                copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1000);
              } catch (error) {
                // Match the published control: a denied clipboard write must
                // never display success, and the failure remains diagnosable.
                console.error('复制失败:', error);
              }
            }}
          >
            <G2IconGlyph name={copied ? 'code-copied' : 'code-copy'} size={14} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      {notice}
      {preview}
      <div className="g2-markdown-scroll-host" hidden={Boolean(preview)}>
      <pre
        className="g2-markdown-code-block__body"
        data-md-nums={enhancedCode ? (showLineNumbers ? 'on' : 'off') : undefined}
        data-overflow={(wrap ?? wrapCode) ? 'wrap' : 'scroll'}
        style={codeBodyStyle}
      >
        <code ref={codeViewportRef} tabIndex={0}>
          {lines.map((line, lineIndex) => {
            const sourceLine = activeHighlight?.sourceLines[lineIndex];
            // Keep the existing token prefix during cumulative code updates.
            // A replaced/shortened line must show current source immediately,
            // never stale tokens while its worker result is pending.
            const tokens = sourceLine !== undefined && line.startsWith(sourceLine)
              ? activeHighlight?.result.lines[lineIndex]
              : undefined;
            return (
              <span
                key={`line-${lineIndex}`}
                className="g2-markdown-code-block__line"
                data-line=""
              >
                {tokens?.map((token, tokenIndex) => (
                  <span key={`token-${lineIndex}-${tokenIndex}`} style={tokenStyle(token)}>
                    {token.content}
                  </span>
                ))}
                {tokens ? line.slice(sourceLine!.length) : line}
              </span>
            );
          })}
        </code>
      </pre>
      <MarkdownScrollbars viewportRef={codeViewportRef} />
      </div>
    </div>
  );
}

function sanitizeRenderedText(text: string): {
  text: string;
  hasBinaryPayload: boolean;
  binaryHint?: string;
} {
  return parseChatTextForDisplay(text);
}

export function ChatMarkdownTable({
  source,
  headers,
  aligns,
  rows,
  handlers = {},
  streaming = false,
  readingKey = 'table',
}: {
  source: string;
  headers: string[];
  aligns: TableAlign[];
  rows: string[][];
  handlers?: ChatRenderHandlers;
  streaming?: boolean;
  readingKey?: string;
}) {
  const language = useOptionalLanguage();
  const t = language?.t ?? ((key: string) => key);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');
  const [wide, setWide] = useChatReadingState(`${readingKey}:wide`, false, source);
  const [columnWidths, setColumnWidths] = useState<number[]>([]);
  const tableRef = useRef<HTMLTableElement>(null);
  const tableViewportRef = useRef<HTMLDivElement>(null);
  useChatReadingScroll(tableViewportRef, `${readingKey}:scroll`, source);
  const blockRef = useRef<HTMLDivElement>(null);
  const stopResizeRef = useRef<(() => void) | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const copySourceRef = useRef(source);
  copySourceRef.current = source;
  useEffect(() => {
    setCopied(false);
    setCopyError('');
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, [source]);
  useEffect(() => {
    stopResizeRef.current?.();
    setColumnWidths([]);
    return () => stopResizeRef.current?.();
  }, [headers.length]);
  useLayoutEffect(() => {
    blockRef.current?.dispatchEvent(new CustomEvent('kimi-table-layout', { bubbles: true }));
  }, [wide]);
  const startColumnResize = (index: number, event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    const widths = Array.from(tableRef.current!.querySelectorAll('thead th'),
      cell => Math.round(cell.getBoundingClientRect().width));
    const total = widths[index] + widths[index + 1];
    const startX = event.clientX;
    const minimum = Math.min(48, Math.floor(total / 2));
    event.preventDefault();
    stopResizeRef.current?.();
    setColumnWidths(widths);
    const move = (pointer: PointerEvent) => {
      pointer.preventDefault();
      const left = Math.max(minimum, Math.min(total - minimum,
        Math.round(widths[index] + pointer.clientX - startX)));
      const next = [...widths];
      next[index] = left;
      next[index + 1] = total - left;
      setColumnWidths(next);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      stopResizeRef.current = null;
    };
    stopResizeRef.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };
  const alignment = (value?: TableAlign) => (
    value === 'center'
      ? 'g2-markdown-table-cell--center'
      : value === 'right'
        ? 'g2-markdown-table-cell--right'
        : 'g2-markdown-table-cell--left'
  );
  return (
    <div
      ref={blockRef}
      data-testid="chat-markdown-table"
      className={`g2-markdown-table-block${wide ? ' is-wide' : ''}`}
    >
      {!streaming ? (
        <div className="g2-markdown-table-actions">
        <IconButton
          size="sm"
          label={t(wide ? 'Restore table width' : 'Widen table')}
          className="g2-markdown-table-toggle"
          aria-expanded={wide}
          onClick={() => setWide(value => !value)}
        >
          <G2IconGlyph name={wide ? 'table-restore' : 'table-widen'} size={14} aria-hidden="true" />
        </IconButton>
        <IconButton
          size="sm"
          label={copied ? t('Copied') : t('Copy table')}
          className="g2-markdown-table-copy"
          onClick={async () => {
            setCopyError('');
            try {
              await copySessionText(source);
              if (copySourceRef.current !== source) return;
              setCopied(true);
              if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
              copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1400);
            } catch (error) {
              if (copySourceRef.current !== source) return;
              setCopied(false);
              setCopyError(error instanceof Error ? error.message : String(error));
            }
          }}
        >
          <G2IconGlyph name={copied ? 'check' : 'copy'} size={14} aria-hidden="true" />
        </IconButton>
        </div>
      ) : null}
      {copyError ? <div role="alert" className="g2-markdown-table-error">{copyError}</div> : null}
      <div className="g2-markdown-scroll-host g2-markdown-scroll-host--table">
      <div ref={tableViewportRef} className={`table-node-wrapper${wide ? ' md-table-wide' : ''}`} tabIndex={0} role="region" aria-label={t('Table')}>
        <table ref={tableRef} className={`table-node g2-chat-markdown-table${columnWidths.length ? ' is-resized' : ''}`}
          style={columnWidths.length ? {'--md-table-width': `${columnWidths.reduce((total, width) => total + width, 0)}px`} as React.CSSProperties : undefined}>
          {columnWidths.length ? <colgroup>{columnWidths.map((width, index) => <col key={index}
            style={{'--md-column-width': `${width}px`} as React.CSSProperties} />)}</colgroup> : null}
          <thead>
            <tr>
              {headers.map((header, index) => (
                <th
                  key={`${header}-${index}`}
                  className={`g2-markdown-table-cell g2-markdown-table-header ${alignment(aligns[index])}`}
                >
                  {formatInline(header, handlers, `table-head-${index}`, streaming)}
                  {index < headers.length - 1 ? <button
                    type="button"
                    className="table-node__resize-handle"
                    aria-label={`Resize columns ${index + 1} and ${index + 2}`}
                    onPointerDown={event => startColumnResize(index, event)}
                  /> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={`table-row-${rowIndex}`}>
                {headers.map((_, cellIndex) => (
                  <td
                    key={`table-cell-${rowIndex}-${cellIndex}`}
                    className={`g2-markdown-table-cell ${alignment(aligns[cellIndex])}`}
                  >
                    {formatInline(
                      row[cellIndex] ?? '',
                      handlers,
                      `table-cell-${rowIndex}-${cellIndex}`,
                      streaming,
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <MarkdownScrollbars viewportRef={tableViewportRef} />
      </div>
    </div>
  );
}

function alertTone(type: string): {
  modifier: string;
  icon: YunbaoIconName;
} {
  if (type === 'WARNING') {
    return {
      modifier: 'yunbao-chat-callout--warning',
      icon: 'warning',
    };
  }
  if (type === 'TIP') {
    return {
      modifier: 'yunbao-chat-callout--tip',
      icon: 'lightbulb',
    };
  }
  if (type === 'IMPORTANT') {
    return {
      modifier: 'yunbao-chat-callout--important',
      icon: 'label_important',
    };
  }
  return {
    modifier: 'yunbao-chat-callout--note',
    icon: 'info',
  };
}

function isMarkdownBlockStart(value: string): boolean {
  return !value
    || value.startsWith('>')
    || /^(?:#{1,6})\s+/.test(value)
    || Boolean(parseMarkdownListLine(value))
    || /^!\[[^\]]*\]\([^)]+\)$/.test(value);
}

type MarkdownSlotProps = {
  children: React.ReactNode;
  identityHint: string;
  sourceRange: MarkdownSourceRange;
  source: string;
  preserveSelection: boolean;
  nodeRef?: (node: HTMLDivElement | null) => void;
};
type MarkdownSlot = React.ReactElement<MarkdownSlotProps>;

function MarkdownNodeSlot({ children, nodeRef }: MarkdownSlotProps) {
  return <div ref={nodeRef} className="g2-markdown-node-slot">{children}</div>;
}

/** Preserve selected source ranges when a paragraph upgrades or splits into
 * blocks. Overlapping new blocks wait; unrelated ranges continue streaming. */
function MarkdownBlockList({ nodes, source }: { nodes: MarkdownSlot[]; source: string }) {
  const roots = useRef(new Map<React.Key, HTMLDivElement>());
  const [view, setView] = useState(() => nodes.map((node, index) => React.cloneElement(node, {key: index})));
  const nextIdentity = useRef(nodes.length);
  const incoming = useRef({input: nodes, resolved: view});
  const [, selectionChanged] = useState(0);
  // Reconcile before children commit: a layout-effect update would briefly
  // render old image paths with new workspace handlers and issue stale reads.
  {
    if (incoming.current.input !== nodes) {
      const available = new Set(incoming.current.resolved);
      const sourceSlice = (slot: MarkdownSlot) => slot.props.source.slice(
        slot.props.sourceRange.start, slot.props.sourceRange.end).replace(/[\r\n]+$/, '');
      const products = nodes.filter(node => !node.props.preserveSelection);
      const unchanged = new Map<MarkdownSlot, MarkdownSlot>();
      for (const node of products) {
        const source = sourceSlice(node);
        const matches = [...available].filter(old => !old.props.preserveSelection && sourceSlice(old) === source
          // Identical text appended later is a new occurrence, not a move of
          // the old card which now belongs to a newly completed AST block.
          && (old.props.sourceRange.start === node.props.sourceRange.start
            || node.props.source.slice(0, old.props.sourceRange.end) !== old.props.source.slice(0, old.props.sourceRange.end)));
        if (matches.length === 1 && products.filter(next => sourceSlice(next) === source).length === 1) {
          unchanged.set(node, matches[0]); available.delete(matches[0]);
        }
      }
      // Source offsets identify unchanged regions, not mounted instances. A
      // newly closed frontmatter can consume an old card while another card
      // takes its ordinal. Keep instance IDs unique even while both coexist.
      const resolved = nodes.map(node => {
        const start = node.props.sourceRange.start;
        const samePrefix = (old: MarkdownSlot, offset: number) =>
          source.slice(0, offset) === old.props.source.slice(0, offset);
        const match = unchanged.get(node)
          ?? [...available].find(old => old.props.sourceRange.start === start && samePrefix(old, start))
          ?? (!node.props.preserveSelection ? [...available].find(old =>
            old.props.identityHint === node.props.identityHint
              && !samePrefix(old, old.props.sourceRange.start)) : undefined);
        if (match) available.delete(match);
        return React.cloneElement(node, {key: match?.key ?? nextIdentity.current++});
      });
      incoming.current = {input: nodes, resolved};
    }
    const currentNodes = incoming.current.resolved;
    const settle = () => {
      if (view === currentNodes) return;
      const selected = view.filter(node => node.props.preserveSelection && intersectsSelection(roots.current.get(node.key!) ?? null));
      if (!selected.length) { setView(currentNodes); return; }
      // Appends inside a selected paragraph may also change later paragraphs.
      // Map its old range only while its preceding source and existing text
      // remain intact; an edit before it invalidates those offsets.
      const rangeStillMapped = (node: MarkdownSlot) => {
        const {start, end} = node.props.sourceRange;
        return source.slice(0, start) === node.props.source.slice(0, start)
          && source.slice(start).startsWith(node.props.source.slice(start, end).replace(/[\r\n]+$/, ''));
      };
      if (!selected.every(rangeStillMapped)) return;
      const overlap = (first: MarkdownSlot, second: MarkdownSlot) =>
        first.props.sourceRange.start < second.props.sourceRange.end
          && second.props.sourceRange.start < first.props.sourceRange.end;
      // A new table/math/frontmatter block can consume several old paragraphs.
      // Retain that whole overlapping region until release, not just the
      // directly selected paragraph (which would temporarily drop its peers).
      const retained = new Set(selected);
      const blocked = new Set<MarkdownSlot>();
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const node of currentNodes) {
          if (blocked.has(node) || ![...retained].some(old => overlap(old, node))) continue;
          blocked.add(node);
          for (const old of view) {
            // Only unchanged source prefixes share offsets. A rewritten later
            // paragraph may have moved; do not absorb it by its old offset.
            if (!retained.has(old) && rangeStillMapped(old) && overlap(old, node)) {
              retained.add(old); expanded = true;
            }
          }
        }
      }
      const next = [...currentNodes.filter(node => !blocked.has(node)), ...retained]
        .sort((a, b) => a.props.sourceRange.start - b.props.sourceRange.start);
      if (next.length !== view.length || next.some((node, i) => node !== view[i])) {
        setView(next);
      }
    };
    settle();
  }
  useEffect(() => {
    if (view === incoming.current.resolved) return;
    const settle = () => selectionChanged(value => value + 1);
    document.addEventListener('selectionchange', settle);
    return () => document.removeEventListener('selectionchange', settle);
  }, [nodes, view]);
  return <>{view.map(node => React.cloneElement(node, {nodeRef: element => {
    if (element) roots.current.set(node.key!, element); else roots.current.delete(node.key!);
  }}))}</>;
}

function markdownNodeSlot(key: string, content: React.ReactNode, sourceRange: MarkdownSourceRange, source: string, preserveSelection = true): MarkdownSlot {
  return <MarkdownNodeSlot key={key} identityHint={key} sourceRange={sourceRange} source={source} preserveSelection={preserveSelection}>{content}</MarkdownNodeSlot>;
}

function markdownHeadingClass(level: number): string | undefined {
  if (level === 1) return 'g2-markdown-heading g2-markdown-heading--1';
  if (level === 2) return 'g2-markdown-heading g2-markdown-heading--2';
  if (level === 3) return 'g2-markdown-heading g2-markdown-heading--3';
  if (level === 4) return 'g2-markdown-heading g2-markdown-heading--4';
  if (level === 5) return 'g2-markdown-heading g2-markdown-heading--5';
  if (level === 6) return 'g2-markdown-heading g2-markdown-heading--6';
  return undefined;
}

function markdownListClass(kind: MarkdownListLine['kind']): string {
  if (kind === 'ordered') return 'g2-markdown-list g2-markdown-list--ordered';
  if (kind === 'unordered') return 'g2-markdown-list g2-markdown-list--unordered';
  return 'g2-markdown-list g2-markdown-task-list';
}

function renderTextLines(
  text: string,
  handlers: ChatRenderHandlers,
  keyPrefix: string,
  streaming = false,
  quoteDepth = 0,
  sourceOffset = 0,
  source = text,
): MarkdownSlot[] {
  const lines = text.split('\n');
  let offset = sourceOffset;
  const offsets = lines.map(line => {const start = offset; offset += line.length + 1; return start;});
  const range = (start: number, end: number) => ({start: offsets[start], end: offsets[end] ?? sourceOffset + text.length});
  const elements: MarkdownSlot[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();
    // The published parser also bounds nesting at 100. Retain deeper input
    // literally instead of letting untrusted message text exhaust the stack.
    if (trimmed.startsWith('>') && quoteDepth < 100) {
      const quoteStart = index;
      const quoteLines: string[] = [];
      let alertType = '';
      while (index < lines.length && lines[index].trim().startsWith('>')) {
        const quoteLine = lines[index];
        let content = quoteLine.slice(quoteLine.indexOf('>') + 1).replace(/^ /, '');
        const alert = index === quoteStart ? content.match(/^\[!(IMPORTANT|WARNING|NOTE|TIP)\]/i) : null;
        if (alert) {
          alertType = alert[1].toUpperCase();
          content = content.slice(alert[0].length).trimStart();
        }
        if (!alert || content) quoteLines.push(content);
        index += 1;
      }
      const content = quoteLines.join('\n');
      if (alertType) {
        const tone = alertTone(alertType);
        elements.push(markdownNodeSlot(
          `${keyPrefix}-${offsets[quoteStart]}`,
          <div className={`yunbao-chat-callout ${tone.modifier}`}>
            <YunbaoIcon name={tone.icon} role="control" className="yunbao-chat-callout__icon" />
            <div className="yunbao-chat-callout__content">
              <div className="yunbao-chat-callout__title">{alertType}</div>
              <div className="g2-chat-type-reading">
                {renderMarkdownBody(content, handlers, { streaming }, `${keyPrefix}-alert-${quoteStart}`, quoteDepth + 1)}
              </div>
            </div>
          </div>, range(quoteStart, index), source,
        ));
      } else {
        elements.push(markdownNodeSlot(
          `${keyPrefix}-${offsets[quoteStart]}`,
          <blockquote className="yunbao-chat-quote">
            {renderMarkdownBody(content, handlers, { streaming }, `${keyPrefix}-quote-${quoteStart}`, quoteDepth + 1)}
          </blockquote>, range(quoteStart, index), source,
        ));
      }
      continue;
    }

    if (!trimmed) {
      index += 1;
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const Tag = `h${level}` as keyof React.JSX.IntrinsicElements;
      elements.push(markdownNodeSlot(
        `${keyPrefix}-${offsets[index]}`,
        <Tag className={markdownHeadingClass(level)}>
          {formatInline(heading[2], handlers, `${keyPrefix}-heading-${index}`, streaming)}
        </Tag>, range(index, index + 1), source,
      ));
      index += 1;
      continue;
    }

    const image = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (image) {
      elements.push(markdownNodeSlot(
        `${keyPrefix}-${offsets[index]}`,
        <ChatMarkdownImage
          src={image[2]}
          alt={image[1]}
          handlers={handlers}
        />, range(index, index + 1), source,
      ));
      index += 1;
      continue;
    }

    const paragraphStart = index;
    const paragraphLines = [line];
    index += 1;
    while (index < lines.length && !isMarkdownBlockStart(lines[index].trim())) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    elements.push(markdownNodeSlot(
      `${keyPrefix}-${offsets[paragraphStart]}`,
      <p className="g2-markdown-paragraph">
        {formatInline(
          paragraphLines.join('\n'),
          handlers,
          `${keyPrefix}-paragraph-${paragraphStart}`,
          streaming,
        )}
      </p>, range(paragraphStart, index), source,
    ));
  }
  return elements;
}

/** Shared renderer for main chat, Notes companion, side chat and restored history. */
function MarkdownFrontmatter({source}: {source: string}) {
  const language = useOptionalLanguage();
  const title = language?.language === 'zh' ? '元数据' : 'Metadata';
  const fields = parseFrontmatter(source);
  return <Card size="sm" className="md-frontmatter" role="region" aria-label={title}>
    <CardBody><div className="metadata-title">{title}</div>
      {fields ? <dl className="metadata-fields">{fields.map(field => <React.Fragment key={field.key}>
        <dt>{field.key}</dt><dd>{field.tags
          ? <div className="metadata-tags">{field.tags.map((tag, index) => <span key={index} className="metadata-tag"><Badge variant="soft" size="lg">{tag}</Badge></span>)}</div>
          : <span className="metadata-value">{field.value}</span>}</dd>
      </React.Fragment>)}</dl> : <pre className="metadata-source">{source}</pre>}
    </CardBody>
  </Card>;
}

export function renderChatMarkdown(
  text: string | null | undefined,
  handlers: ChatRenderHandlers = {},
  options: ChatRenderOptions = {},
): React.ReactNode {
  if (!text) return null;
  const parsed = sanitizeRenderedText(text);
  const content = (
    <div
      data-testid="chat-reading-content"
      data-streaming-markdown={options.streaming ? 'true' : undefined}
      className="msg chat-reading-content g2-chat-type-reading stable-layout"
    >
      {parsed.hasBinaryPayload ? (
        <div className="g2-markdown-node-slot">
          <p className="yunbao-chat-binary-notice g2-chat-type-meta">
            {parsed.binaryHint ?? '检测到二进制内容，已阻止直接渲染。请在附件/文件面板确认后打开。'}
          </p>
        </div>
      ) : null}
      {renderMarkdownBody(parsed.text, handlers, options, 'chat-block')}
    </div>
  );
  return <MarkdownHandlersContext.Provider value={handlers}>{content}</MarkdownHandlersContext.Provider>;
}

/** Quotes reuse the same block renderer, but never activate note/docs product actions. */
function renderMarkdownBody(
  body: string,
  handlers: ChatRenderHandlers,
  options: ChatRenderOptions,
  keyPrefix: string,
  quoteDepth = 0,
  listDepth = 0,
): React.ReactNode {
  const frontmatter = !quoteDepth && !listDepth ? extractPreviewFrontmatter(body) : null;
  const markdown = frontmatter?.body ?? body;
  const sourceOffset = body.length - markdown.length;
  const renderPlan = markdownRenderPlan(markdown, options);
  const blocks = parseMarkdownBlocks(markdown, { noteBlocks: quoteDepth === 0, sourceRanges: true });
  let productIndex = 0;
  const productOccurrences = new Map<string, number>();
  let codeIndex = 0;
  let tableIndex = 0;
  const nodes: MarkdownSlot[] = blocks.flatMap(block => {
    const range = {start: block.sourceRange!.start + sourceOffset, end: block.sourceRange!.end + sourceOffset};
    const key = `${keyPrefix}-${range.start}`;
    const slot = (content: React.ReactNode) => markdownNodeSlot(key, content, range, body);
    // Product card identity follows its child position, not the byte offset of
    // preceding prose. Its live props can update without replacing the card.
    const productSlot = (content: React.ReactNode, name: string, ownerSource: string) => {
      const identity = `${keyPrefix}-product-${productIndex++}`;
      const occurrence = productOccurrences.get(name) ?? 0;
      productOccurrences.set(name, occurrence + 1);
      const readingBranch = JSON.stringify([keyPrefix, name, occurrence]);
      return markdownNodeSlot(identity, <ChatReadingBranch name={readingBranch} source={ownerSource}>{content}</ChatReadingBranch>, range, body, false);
    };
    if (block.type === 'text') {
      return renderTextLines(block.text, handlers, keyPrefix, Boolean(options.streaming), quoteDepth, range.start, body);
    }
    if (block.type === 'list') {
      if (listDepth >= 100) return slot(
        <p className="g2-markdown-paragraph">{block.source}</p>);
      const ListTag = block.kind === 'ordered' ? 'ol' : 'ul';
      return slot(<ListTag className={markdownListClass(block.kind)}
        start={block.kind === 'ordered' ? block.items[0]?.ordinal : undefined}>
        {block.items.map((item, itemIndex) => <li key={itemIndex}
          className={item.kind === 'task' ? 'g2-markdown-list-item g2-markdown-task-item' : 'g2-markdown-list-item'}>
          {item.kind === 'task' ? <span aria-hidden className="g2-markdown-task-mark">{item.checked ? '☑' : '☐'}</span> : null}
          <span className={item.kind === 'task' ? `g2-markdown-task-copy${item.checked ? ' is-checked' : ''}` : undefined}>
            {formatInline(item.content, handlers, `${key}-item-${itemIndex}`, Boolean(options.streaming))}
          </span>
          {item.children ? renderMarkdownBody(item.children, handlers, options, `${key}-child-${itemIndex}`, quoteDepth, listDepth + 1) : null}
        </li>)}
      </ListTag>);
    }
    if (block.type === 'code') {
      const readingKey = `${keyPrefix}:code:${codeIndex++}`;
      const extension = options.renderCodeBlock?.(block);
      // Product cards own apply/save callbacks. Never freeze their actions;
      // nested Markdown fallbacks protect only their own reading text.
      if (extension !== undefined) return productSlot(extension, `code:${block.lang}`, block.code);
      if (block.lang.trim().toLowerCase() === 'mermaid') {
        return slot(<MarkdownMermaid code={block.code} closed={block.closed}>
          {parts => <ChatCodeBlock readingKey={readingKey} lang={block.lang} code={block.code} streaming={options.streaming} {...parts} />}
        </MarkdownMermaid>);
      }
      return slot(
        <ChatCodeBlock
          readingKey={readingKey}
          lang={block.lang}
          code={block.code}
          codeRenderer={renderPlan.codeRenderer}
          streaming={options.streaming}
        />,
      );
    }
    if (block.type === 'math') {
      return slot(<MarkdownMath content={block.content} source={block.source} display />);
    }
    if (block.type === 'table') {
      return slot(
        <ChatMarkdownTable
          readingKey={`${keyPrefix}:table:${tableIndex++}`}
          source={block.source}
          headers={block.headers}
          aligns={block.aligns}
          rows={block.rows}
          handlers={handlers}
          streaming={Boolean(options.streaming)}
        />,
      );
    }
    if (block.type === 'divider') {
      return slot(<hr className="g2-markdown-divider" />);
    }
    if (block.type === 'note') {
      const extension = options.renderNoteBlock?.(block);
      if (extension !== undefined) return productSlot(extension, `note:${block.filename}`, block.content);
      const noteContent = sanitizeRenderedText(block.content);
      return slot(
        <pre className="g2-markdown-note g2-chat-type-code">
          {renderedText(noteContent.text, `${key}-note-text`, Boolean(options.streaming))}
        </pre>,
      );
    }
  });
  if (frontmatter) nodes.unshift(markdownNodeSlot(`${keyPrefix}-0`, <MarkdownFrontmatter source={frontmatter.source} />, {start: 0, end: sourceOffset}, body));
  // A selected quote/list is already protected by its outer source range;
  // nested bodies do not need another selection owner or another listener.
  return quoteDepth || listDepth ? <>{nodes}</> : <MarkdownBlockList nodes={nodes} source={body} />;
}
