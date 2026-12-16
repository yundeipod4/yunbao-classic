import { useEffect, useRef, useState } from 'react';

import { useOptionalLanguage } from '../LanguageContext';
import { G2IconGlyph } from '../ui/G2IconGlyph';
import { useChatReadingState } from './chatReadingState';
import { PlainPathText } from '../chatContentRender';

export type ThinkingBlockProps = {
  text: string;
  mobile?: boolean;
  streaming?: boolean;
  startedAt?: string;
  durationMs?: number;
  instantReveal?: boolean;
};

export function formatCompactDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1_000));
  if (seconds < 60) return seconds === 0 ? '' : `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = seconds % 60;
    return rest === 0 ? `${minutes}m` : `${minutes}m${rest}s`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h${rest}m`;
}

/** React adaptation of the 2.1.1 ThinkingBlock; run state stays with its caller. */
export function ThinkingBlock({
  text,
  mobile = false,
  streaming = false,
  startedAt,
  durationMs,
  instantReveal = false,
}: ThinkingBlockProps) {
  const language = useOptionalLanguage();
  const t = language?.t ?? ((key: string) => key);
  const [open, setOpen] = useChatReadingState('thinking-open', false, streaming ? undefined : text);
  const [instant, setInstant] = useState(false);
  const [now, setNow] = useState(Date.now);
  const bodyInnerRef = useRef<HTMLDivElement | null>(null);
  const wasStreamingRef = useRef(streaming);

  useEffect(() => {
    if (wasStreamingRef.current && !streaming) setOpen(false);
    wasStreamingRef.current = streaming;
  }, [streaming]);

  useEffect(() => {
    if (!streaming || !startedAt) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt, streaming]);

  let duration = '';
  if (streaming && startedAt) {
    const startedAtMs = Date.parse(startedAt);
    if (Number.isFinite(startedAtMs)) duration = formatCompactDuration(now - startedAtMs);
  } else if (durationMs !== undefined) {
    const value = formatCompactDuration(durationMs);
    duration = value ? `· ${value}` : '';
  }

  const toggle = () => {
    if (!open) {
      const tallerThanViewport = (bodyInnerRef.current?.scrollHeight ?? 0)
        > (typeof window === 'undefined' ? 0 : window.innerHeight);
      setInstant(instantReveal || (streaming && tallerThanViewport));
    }
    setOpen((value) => !value);
  };

  return (
    <div
      className={`think${mobile ? ' mob' : ''}${open ? ' open' : ''}${streaming ? ' streaming' : ''}`}
      data-testid="activity-thinking-row"
    >
      <button
        className="think-head"
        type="button"
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="think-ic" aria-hidden><G2IconGlyph name="thinking" size={18} /></span>
        <span className="think-title">{streaming ? t('Thinking…') : t('Thinking')}</span>
        {duration ? <span className="think-time">{duration}</span> : null}
        <G2IconGlyph className="think-car" name="chevron-right" size={12} aria-hidden />
      </button>
      <div className={`think-body${open ? ' open' : ''}${instant ? ' instant' : ''}`} inert={!open}>
        <div ref={bodyInnerRef} className="think-body-inner">
          <pre className="think-text"><PlainPathText text={text} /></pre>
        </div>
      </div>
    </div>
  );
}
