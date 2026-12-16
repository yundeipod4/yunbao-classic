import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from './LanguageContext';
import {
  fetchChatVideoBlob,
  resolveChatVideoPlaybackSrc,
} from '../services/chatMediaContent';
import { Button } from './ui/Button';
import { YunbaoIcon } from './ui/YunbaoIcon';

type ChatBubbleVideoProps = {
  src: string;
  title?: string;
};

function filenameFromUrl(url: string): string {
  try {
    const name = new URL(url, 'http://localhost').pathname.split('/').pop();
    if (name && name.includes('.')) return name;
  } catch {
    /* ignore */
  }
  return 'yunbao-video.mp4';
}

async function downloadVideo(src: string, filename: string): Promise<void> {
  const blob = await fetchChatVideoBlob(src);
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(blobUrl);
}

export function ChatBubbleVideo({ src, title }: ChatBubbleVideoProps) {
  const { t } = useLanguage();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playbackSrc, setPlaybackSrc] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [frameReady, setFrameReady] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPlaybackSrc(null);
    setError(null);
    setFrameReady(false);
    void resolveChatVideoPlaybackSrc(src)
      .then((resolved) => {
        if (!cancelled) setPlaybackSrc(resolved);
      })
      .catch(() => {
        if (!cancelled) setError(t('Could not load video.'));
      });
    return () => {
      cancelled = true;
    };
  }, [src, t]);

  const togglePlayback = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => setError(t('Could not play video.')));
    } else {
      el.pause();
    }
  }, [t]);

  const primeFirstFrame = useCallback(() => {
    const el = videoRef.current;
    if (!el || frameReady) return;
    try {
      if (el.readyState >= 1 && el.duration > 0) {
        el.currentTime = Math.min(0.05, el.duration / 100);
      }
      setFrameReady(true);
    } catch {
      setFrameReady(true);
    }
  }, [frameReady]);

  const handleDownload = useCallback(async () => {
    setDownloading(true);
    setError(null);
    try {
      await downloadVideo(src, filenameFromUrl(src));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Download failed.'));
    } finally {
      setDownloading(false);
    }
  }, [src, t]);

  const loading = !playbackSrc && !error;

  return (
    <div className="g2-chat-video">
      <div className="g2-chat-video__frame">
        {loading ? (
          <div className="g2-chat-video__state">
            {t('Loading...')}
          </div>
        ) : null}
        {playbackSrc ? (
          <video
            ref={videoRef}
            src={playbackSrc}
            className={`g2-chat-video__media${error ? ' is-hidden' : ''}`}
            playsInline
            preload="auto"
            onLoadedMetadata={primeFirstFrame}
            onLoadedData={primeFirstFrame}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onClick={togglePlayback}
            onError={() => setError(t('Could not load video.'))}
          />
        ) : null}
        {error ? (
          <div
            className="g2-chat-video__state is-error"
            role="alert"
          >
            <p>{error}</p>
          </div>
        ) : null}
        {!playing && !error && playbackSrc ? (
          <button
            type="button"
            className="g2-chat-video__play"
            onClick={togglePlayback}
            aria-label={t('Play')}
          >
            <span className="g2-chat-video__play-glyph">
              <YunbaoIcon name="play_arrow" role="navigation" />
            </span>
          </button>
        ) : null}
      </div>
      <div className="g2-chat-video__controls">
        <Button
          variant="secondary"
          size="sm"
          className="g2-chat-video__download"
          onClick={() => void handleDownload()}
          disabled={downloading || !playbackSrc}
          aria-label={t('Download video')}
        >
          <YunbaoIcon name="download" role="metadata" />
          {downloading ? t('Downloading…') : t('Download')}
        </Button>
        {title ? (
          <span className="g2-chat-video__title">{title}</span>
        ) : null}
      </div>
      {error && playbackSrc ? (
        <a
          href={playbackSrc}
          target="_blank"
          rel="noopener noreferrer"
          className="g2-chat-video__external"
        >
          {t('Open video in browser')}
        </a>
      ) : null}
    </div>
  );
}
