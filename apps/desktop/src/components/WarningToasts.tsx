import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import type { RuntimeNotice } from '../types';
import { useLanguage } from './LanguageContext';
import { G2Toast } from './ui/G2Toast';

interface WarningToastsProps {
  notices: readonly RuntimeNotice[];
  onDismiss: (noticeId: string) => void;
}

function formatNoticeForCopy(notice: RuntimeNotice, diagnosticsLabel: string): string {
  const lines = [notice.title];
  if (notice.message) lines.push(notice.message);
  if (notice.details?.length) {
    lines.push('', `${diagnosticsLabel}:`);
    for (const detail of notice.details) lines.push(`${detail.label}: ${detail.value}`);
  }
  return lines.join('\n');
}

function WarningToastItem({
  notice,
  onDismiss,
}: {
  notice: RuntimeNotice;
  onDismiss: (noticeId: string) => void;
}) {
  const { t } = useLanguage();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const remainingRef = useRef(notice.severity === 'error' ? 12_000 : 6_000);
  const deadlineRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const dismiss = useCallback(() => onDismiss(notice.id), [notice.id, onDismiss]);

  const startTimer = useCallback((duration: number) => {
    clearTimer();
    const touchExtra = window.matchMedia?.('(hover: none)').matches ? 5_000 : 0;
    const delay = Math.max(0, duration + touchExtra);
    remainingRef.current = delay;
    deadlineRef.current = Date.now() + delay;
    timerRef.current = window.setTimeout(dismiss, delay);
  }, [clearTimer, dismiss]);

  const pauseTimer = useCallback(() => {
    if (timerRef.current === null) return;
    remainingRef.current = Math.max(0, deadlineRef.current - Date.now());
    clearTimer();
  }, [clearTimer]);

  const resumeTimer = useCallback(() => {
    if (detailsOpen || timerRef.current !== null) return;
    startTimer(remainingRef.current);
  }, [detailsOpen, startTimer]);

  useEffect(() => {
    startTimer(notice.severity === 'error' ? 12_000 : 6_000);
    return () => {
      clearTimer();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, [clearTimer, notice.severity, startTimer]);

  useEffect(() => {
    if (detailsOpen) pauseTimer();
    else resumeTimer();
  }, [detailsOpen, pauseTimer, resumeTimer]);

  const copyDetails = async () => {
    if (!navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(formatNoticeForCopy(notice, t('Diagnostics')));
    } catch {
      return;
    }
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1_400);
  };

  return (
    <G2Toast
      variant={notice.severity === 'error' ? 'danger' : 'warning'}
      title={t(notice.title)}
      message={notice.message}
      dismissLabel={t('Dismiss')}
      onDismiss={dismiss}
      onPointerEnter={pauseTimer}
      onPointerLeave={resumeTimer}
    >
      {notice.details?.length ? (
        <>
          <div className="g2-warning-toast__actions">
            <button type="button" onClick={() => setDetailsOpen((current) => !current)}>
              {detailsOpen ? t('Hide details') : t('Show details')}
            </button>
            <button type="button" onClick={() => { void copyDetails(); }}>
              {copied ? t('Copied') : t('Copy details')}
            </button>
          </div>
          {detailsOpen ? (
            <dl className="g2-warning-toast__details">
              {notice.details.map((detail) => (
                <div
                  key={`${detail.label}:${detail.value}`}
                  className="g2-warning-toast__detail-row"
                >
                  <dt>{detail.label}</dt>
                  <dd>{detail.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </>
      ) : null}
    </G2Toast>
  );
}

/** Exact fixed-G2 WarningToasts stack; runtime failures never become chat messages. */
export function WarningToasts({ notices, onDismiss }: WarningToastsProps) {
  return (
    <div
      className="g2-warning-toasts"
      data-surface-owner="g2-warning-toasts"
      role="status"
      aria-live="polite"
    >
      {notices.map((notice) => (
        <WarningToastItem key={notice.id} notice={notice} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
