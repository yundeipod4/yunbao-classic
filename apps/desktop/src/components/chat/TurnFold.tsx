import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { YunbaoIcon } from '../ui/YunbaoIcon';
import { useChatReadingState } from './chatReadingState';

const FOLD_CLOSE_MS = 200;

export function TurnFold({
  unitCount,
  live = false,
  preserveOpenOnSeal = false,
  t,
  children,
  revealRequest,
  onRevealReady,
}: {
  unitCount: number;
  live?: boolean;
  preserveOpenOnSeal?: boolean;
  t: (key: string) => string;
  children: ReactNode;
  revealRequest?: object;
  onRevealReady?: () => void;
}) {
  // Remember the user's intent immediately, not the delayed animation frame.
  const [expanded, setExpanded] = useChatReadingState('open', live);
  const [open, setOpen] = useState(live || expanded);
  const [mounted, setMounted] = useState(live || expanded);
  const openFrameRef = useRef<number | null>(null);
  const settleFrameRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  // A saved closed historical fold must not hide a resumed streaming tail.
  const previousLiveRef = useRef(live && expanded);

  const clearLifecycle = () => {
    if (openFrameRef.current !== null) window.cancelAnimationFrame(openFrameRef.current);
    if (settleFrameRef.current !== null) window.cancelAnimationFrame(settleFrameRef.current);
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    openFrameRef.current = null;
    settleFrameRef.current = null;
    closeTimerRef.current = null;
  };

  const mountAndOpen = () => {
    clearLifecycle();
    setExpanded(true);
    setMounted(true);
    openFrameRef.current = window.requestAnimationFrame(() => {
      settleFrameRef.current = window.requestAnimationFrame(() => {
        setOpen(true);
        openFrameRef.current = null;
        settleFrameRef.current = null;
      });
    });
  };

  const closeAndDelayRemoval = () => {
    setExpanded(false);
    setOpen(false);
    clearLifecycle();
    closeTimerRef.current = window.setTimeout(() => {
      setMounted(false);
      closeTimerRef.current = null;
    }, FOLD_CLOSE_MS);
  };

  useEffect(() => {
    const wasLive = previousLiveRef.current;
    if (live && !wasLive) mountAndOpen();
    else if (!live && wasLive && !preserveOpenOnSeal) closeAndDelayRemoval();
    previousLiveRef.current = live;
  }, [live, preserveOpenOnSeal]);

  useEffect(() => clearLifecycle, []);

  useEffect(() => {
    if (revealRequest) mountAndOpen();
  }, [revealRequest]);
  useLayoutEffect(() => {
    if (revealRequest && mounted && open) onRevealReady?.();
  }, [revealRequest, mounted, open, onRevealReady]);

  if (unitCount < 1) return null;
  const toggle = () => {
    if (live) return;
    if (expanded) closeAndDelayRemoval();
    else mountAndOpen();
  };

  return (
    <div
      data-testid="turn-fold"
      data-fold-mounted={mounted ? 'true' : 'false'}
      className={`turn-fold${open ? ' open' : ''}${live ? ' streaming' : ''}`}
    >
      {live ? null : (
        <button
          type="button"
          aria-expanded={expanded}
          className="tf-head"
          onClick={toggle}
        >
          <span className="tf-sum" title={t('Work details')}>
            {t('Work details')}
          </span>
          <YunbaoIcon
            name="chevron_right"
            role="metadata"
            className="tf-car"
          />
        </button>
      )}
      {mounted ? (
        <div
          className={`tf-body${open ? ' open' : ''}`}
          inert={!open}
        >
          <div className="tf-body-inner" data-testid="turn-fold-content">
            {children}
          </div>
        </div>
      ) : null}
    </div>
  );
}
