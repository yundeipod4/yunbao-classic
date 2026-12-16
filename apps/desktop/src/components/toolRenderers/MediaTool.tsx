import { useEffect, useState } from 'react';

import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import {
  immediateChatMediaSource,
  resolveChatMediaSource,
} from '../../services/chatMediaContent';
import type { ToolStep } from '../../types';
import { G2Tooltip } from '../ui/G2Tooltip';
import {
  ToolArtifactActions,
  ToolOutput,
  type Translate,
} from './ToolRendererPrimitives';
import type { ToolMediaTarget, ToolStepMetadata } from './toolRegistry';

function basename(path: string): string {
  return path.split(/[\\/]+/u).pop() || path;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function mediaTitle(step: ToolStep, media: ToolMediaTarget): string {
  const parts = [media.path ? basename(media.path) : step.tool];
  if (media.mimeType) parts.push(media.mimeType);
  if (media.bytes !== null) parts.push(formatBytes(media.bytes));
  if (media.dimensions) parts.push(media.dimensions);
  return parts.join(' · ');
}

function initialMediaSource(media: ToolMediaTarget | null): string | null {
  return immediateChatMediaSource(media?.url);
}

/** Resolve auth-bearing media URLs outside the registry's pure projection. */
function useToolMediaSource(media: ToolMediaTarget | null, workspaceRunId?: string) {
  const [src, setSrc] = useState<string | null>(() => initialMediaSource(media));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    const direct = initialMediaSource(media);
    if (direct) {
      setSrc(direct);
      return () => {
        cancelled = true;
      };
    }
    setSrc(null);
    const request = resolveChatMediaSource(media?.path, media?.url, workspaceRunId);
    if (!request) return undefined;
    void request.then((url) => {
      if (!cancelled) setSrc(url);
    }).catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [media, workspaceRunId]);

  return { src, failed, setFailed };
}

export function MediaTool({
  step,
  parsed,
  metadata,
  t,
  workspaceRunId,
  onOpenFile,
  onRevealFile,
}: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
  workspaceRunId?: string;
  onOpenFile?: (path: string) => void;
  onRevealFile?: (path: string) => void;
}) {
  const media = metadata.media;
  const { src, failed, setFailed } = useToolMediaSource(media, workspaceRunId);

  if (!media || failed) {
    return (
      <div className="g2-tool-body-stack" data-testid="media-tool-body">
        <ToolArtifactActions
          artifact={metadata.artifact}
          t={t}
          onOpenFile={onOpenFile}
          onRevealFile={onRevealFile}
        />
        <ToolOutput parsed={parsed} step={step} metadata={metadata} t={t} />
      </div>
    );
  }

  const title = mediaTitle(step, media);
  const tooltip = media.path || title;
  const openPreview = () => {
    if (media.path) onOpenFile?.(media.path);
  };

  return (
    <div
      className="g2-media-tool"
      data-testid="media-tool-preview"
      data-media-kind={media.kind}
      data-media-path={media.path ?? undefined}
    >
      <G2Tooltip content={tooltip}>
        <div className="g2-media-tool-title">{title}</div>
      </G2Tooltip>
      {media.kind === 'image' ? (
        <G2Tooltip content={tooltip}>
          <button
            type="button"
            className="g2-media-tool-image-button"
            disabled={!media.path || !onOpenFile}
            onClick={openPreview}
          >
            {src ? (
              <img
                className="g2-media-tool-image"
                data-testid="media-tool-image"
                src={src}
                alt={media.path ? basename(media.path) : title}
                loading="lazy"
                onError={() => setFailed(true)}
              />
            ) : (
              <span className="g2-media-tool-skeleton" aria-label={t('Loading media')} />
            )}
          </button>
        </G2Tooltip>
      ) : media.kind === 'video' ? (
        src ? (
          <video
            className="g2-media-tool-video"
            data-testid="media-tool-video"
            src={src}
            controls
            preload="metadata"
            onError={() => setFailed(true)}
          />
        ) : <span className="g2-media-tool-skeleton" aria-label={t('Loading media')} />
      ) : src ? (
        <audio
          className="g2-media-tool-audio"
          data-testid="media-tool-audio"
          src={src}
          controls
          onError={() => setFailed(true)}
        />
      ) : <span className="g2-media-tool-skeleton" aria-label={t('Loading media')} />}
    </div>
  );
}
