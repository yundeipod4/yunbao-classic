import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';

const NOTE_MAP_MAX_ENTRIES = 42;
const NOTE_MAP_RESTING_STROKE_PX = 6;
const NOTE_MAP_TRACK_WIDTH_PX = 28;

export interface NoteMapEntry {
  offset: number;
  preview: string;
  width: number;
}

interface SourceLine {
  offset: number;
  text: string;
}

function cleanMapPreview(value: string): string {
  return value
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/[`*_>[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Convert the current document into a compact, stable map. Long documents are
 * sampled in contiguous groups so the rail never turns into a second scrollbar.
 */
export function buildNoteMapEntries(
  content: string,
  maxEntries = NOTE_MAP_MAX_ENTRIES,
): NoteMapEntry[] {
  // CodeMirror positions count one UTF-16 code unit per line break, even when
  // the persisted note uses CRLF. Keep map navigation in that same coordinate space.
  content = content.replace(/\r\n?/g, '\n');
  let offset = 0;
  const lines: SourceLine[] = content.split('\n').map((text) => {
    const line = { offset, text };
    offset += text.length + 1;
    return line;
  }).filter((line) => line.text.trim().length > 0);

  if (lines.length === 0) return [];

  const groupSize = Math.max(1, Math.ceil(lines.length / Math.max(1, maxEntries)));
  const entries: NoteMapEntry[] = [];
  for (let index = 0; index < lines.length; index += groupSize) {
    const group = lines.slice(index, index + groupSize);
    const preview = cleanMapPreview(group.map((line) => line.text).join(' '));
    entries.push({
      offset: group[0].offset,
      preview: preview || '空白段落',
      width: NOTE_MAP_RESTING_STROKE_PX,
    });
  }
  return entries;
}

export function noteMapPreviewAtOffset(content: string, activeOffset: number): string {
  content = content.replace(/\r\n?/g, '\n');
  let offset = 0;
  const lines = content.split('\n').map((text) => {
    const line = {
      from: offset,
      to: offset + text.length,
      text,
    };
    offset += text.length + 1;
    return line;
  });
  if (lines.length === 0) return '';

  const safeOffset = Math.max(0, Math.min(activeOffset, content.length));
  let startIndex = lines.findIndex(
    (line) => line.to >= safeOffset && line.text.trim().length > 0,
  );
  if (startIndex < 0) {
    startIndex = lines.findIndex(
      (line) => line.from >= safeOffset && line.text.trim().length > 0,
    );
  }
  if (startIndex < 0) {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (lines[index].text.trim().length > 0) {
        startIndex = index;
        break;
      }
    }
    startIndex = Math.max(0, startIndex);
  }

  return cleanMapPreview(
    lines
      .slice(startIndex)
      .filter((line) => line.text.trim().length > 0)
      .slice(0, 3)
      .map((line) => line.text)
      .join(' '),
  );
}

export function noteMapActiveIndex(
  entries: NoteMapEntry[],
  activeOffset: number,
): number {
  if (entries.length <= 1) return 0;
  for (let index = 0; index < entries.length - 1; index += 1) {
    const midpoint = entries[index].offset
      + ((entries[index + 1].offset - entries[index].offset) / 2);
    if (activeOffset < midpoint) return index;
  }
  return entries.length - 1;
}

function cosineSignal(distance: number, radius: number): number {
  if (distance >= radius) return 0;
  return (Math.cos((distance / radius) * Math.PI) + 1) / 2;
}

export function splitNoteMapPreview(value: string): { lead: string; detail: string } {
  const normalized = value.trim();
  if (normalized.length <= 28) return { lead: normalized, detail: '' };
  return {
    lead: `${normalized.slice(0, 28).trimEnd()}…`,
    detail: normalized.slice(28).trimStart(),
  };
}

/**
 * Keep the rail calm at rest, with a small current-position signal. Pointer
 * movement adds a wider local wave whose amplitude fades continuously through
 * neighbouring segments; the fixed track width means this never affects layout.
 */
export function noteMapSignalWidth(
  baseWidth: number,
  index: number,
  _activeIndex: number,
  pointerCenter: number | null,
): number {
  const pointerSignal = pointerCenter === null
    ? 0
    : 11 * cosineSignal(Math.abs(index - pointerCenter), 3.7);
  const width = baseWidth + pointerSignal;
  return Math.min(
    NOTE_MAP_TRACK_WIDTH_PX,
    Math.max(NOTE_MAP_RESTING_STROKE_PX, width),
  );
}

/**
 * Current-document map placed in the editor's blank gutter. It reserves no
 * layout width: hover previews a nearby excerpt and click scrolls to it.
 */
export function CollapsedNoteRail({
  content,
  activeOffset,
  onNavigate,
}: {
  content: string;
  activeOffset: number;
  onNavigate: (offset: number) => void;
}) {
  const entries = useMemo(() => buildNoteMapEntries(content), [content]);
  const activeIndex = noteMapActiveIndex(entries, activeOffset);
  const activePreview = useMemo(
    () => noteMapPreviewAtOffset(content, activeOffset),
    [activeOffset, content],
  );
  const [preview, setPreview] = useState<{ text: string; top: number; left: number } | null>(null);
  const [pointerCenter, setPointerCenter] = useState<number | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const pointerFrameRef = useRef<number | null>(null);
  const pendingPointerCenterRef = useRef<number | null>(null);
  const mapRef = useRef<HTMLDivElement>(null);

  const cancelPreview = () => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (pointerFrameRef.current !== null) {
      window.cancelAnimationFrame(pointerFrameRef.current);
      pointerFrameRef.current = null;
    }
    pendingPointerCenterRef.current = null;
    setPreview(null);
    setPointerCenter(null);
  };

  const schedulePreview = (text: string, element: HTMLElement) => {
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    const rect = element.getBoundingClientRect();
    previewTimerRef.current = window.setTimeout(() => {
      setPreview({
        text,
        top: Math.max(72, Math.min(rect.top - 18, window.innerHeight - 132)),
        left: Math.min(rect.right + 12, window.innerWidth - 336),
      });
      previewTimerRef.current = null;
    }, 240);
  };

  const updatePointerSignal = (event: PointerEvent<HTMLElement>) => {
    const rect = mapRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0) return;
    const relativeY = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    pendingPointerCenterRef.current = (
      (relativeY / rect.height) * Math.max(0, entries.length - 1)
    );
    if (pointerFrameRef.current !== null) return;
    pointerFrameRef.current = window.requestAnimationFrame(() => {
      setPointerCenter(pendingPointerCenterRef.current);
      pointerFrameRef.current = null;
    });
  };

  useEffect(() => () => {
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    if (pointerFrameRef.current !== null) window.cancelAnimationFrame(pointerFrameRef.current);
  }, []);

  if (entries.length === 0) return null;

  return (
    <>
      <nav
        aria-label="当前笔记文档地图"
        className="notes-document-map"
        onPointerMove={updatePointerSignal}
        onMouseLeave={cancelPreview}
      >
        <div
          ref={mapRef}
          className="notes-document-map__list"
        >
          {entries.map((entry, index) => {
            const active = index === activeIndex;
            const signalWidth = noteMapSignalWidth(
              entry.width,
              index,
              activeIndex,
              pointerCenter,
            );
            const signalStyle = {
              '--note-map-stroke-scale': signalWidth / NOTE_MAP_TRACK_WIDTH_PX,
            } as CSSProperties;
            return (
              <button
                key={`${entry.offset}-${index}`}
                type="button"
                aria-label={`跳到：${entry.preview}`}
                aria-current={active ? 'location' : undefined}
                onClick={() => {
                  cancelPreview();
                  onNavigate(entry.offset);
                }}
                onMouseEnter={(event) => {
                  schedulePreview(
                    active && activePreview ? activePreview : entry.preview,
                    event.currentTarget,
                  );
                }}
                onFocus={(event) => {
                  setPointerCenter(index);
                  schedulePreview(
                    active && activePreview ? activePreview : entry.preview,
                    event.currentTarget,
                  );
                }}
                onBlur={cancelPreview}
                className="notes-document-map__entry"
              >
                <span aria-hidden="true" className="notes-document-map__track">
                  <span
                    style={signalStyle}
                    className={`notes-document-map__stroke ${
                      active ? 'is-active' : 'is-idle'
                    }`}
                  />
                  {active ? (
                    <span
                      style={{
                        '--g2-note-map-node-x': `${Math.min(
                          signalWidth - 2,
                          NOTE_MAP_TRACK_WIDTH_PX - 4,
                        )}px`,
                      } as CSSProperties}
                      className="notes-document-map__node"
                    >
                      <span className="notes-document-map__node-core" />
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
      {preview && (() => {
        const excerpt = splitNoteMapPreview(preview.text);
        return (
          <div
            style={{
              '--g2-notes-popover-top': `${preview.top}px`,
              '--g2-notes-popover-left': `${preview.left}px`,
            } as CSSProperties}
            className="notes-document-map__preview yunbao-g2-popover"
          >
            <div className="notes-document-map__preview-lead">
              {excerpt.lead}
            </div>
            {excerpt.detail ? (
              <div className="notes-document-map__preview-detail">
                {excerpt.detail}
              </div>
            ) : null}
          </div>
        );
      })()}
    </>
  );
}
