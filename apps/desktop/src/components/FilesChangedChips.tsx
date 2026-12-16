/**
 * D47 — clickable chips for assistant-turn filesChanged (DECISIONS D42 preview).
 */
import React, { useEffect, useState } from 'react';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { YunbaoIcon } from './ui/YunbaoIcon';
import {
  isBinaryWorkspacePath,
  isImageWorkspacePath,
  visibleWorkspaceOutputPaths,
  workspaceOutputMediaUrl,
} from '../services/workspacePathLinks';

function basename(path: string): string {
  const cleaned = path.replace(/\\/g, '/');
  const parts = cleaned.split('/').filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

function filePathParts(path: string): { directory: string; base: string } {
  const cleaned = path.replace(/\\/g, '/');
  const separator = cleaned.lastIndexOf('/');
  if (separator < 0) return { directory: '', base: cleaned };
  return {
    directory: cleaned.slice(0, separator + 1),
    base: cleaned.slice(separator + 1),
  };
}

function ImageChipThumb({ path, runId }: { path: string; runId?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void workspaceOutputMediaUrl(path, runId).then((url) => {
      if (!cancelled) setSrc(url);
    });
    return () => {
      cancelled = true;
    };
  }, [path, runId]);
  if (!src) {
    return <YunbaoIcon name="image" className="g2-output-icon" />;
  }
  return (
    <img
      src={src}
      alt=""
      className="g2-output-thumb"
    />
  );
}

export function FilesChangedChips({
  paths,
  onOpen,
  onReveal,
  label,
  changeTime,
  revealLabel = 'Show in Finder',
  runId,
  surface = 'message',
  disabled = false,
  t = (key) => key,
}: {
  paths: string[];
  onOpen?: (path: string, runId?: string) => void;
  onReveal?: (path: string, runId?: string) => void;
  label: string;
  changeTime?: string;
  revealLabel?: string;
  runId?: string;
  /** The dock panel already owns its section label and outer spacing. */
  surface?: 'message' | 'dock';
  /** Runtime capability gaps preserve evidence while preventing false actions. */
  disabled?: boolean;
  t?: (key: string) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  const unique = visibleWorkspaceOutputPaths(paths);
  if (unique.length === 0) return null;

  const dockRows = surface === 'dock' ? (
    <div
      className="g2-output-list"
      data-output-layout="evidence-list"
      data-output-actions={disabled ? 'unavailable' : 'available'}
    >
      {unique.map((path) => {
        const name = basename(path);
        const isImage = isImageWorkspacePath(path);
        const isBinary = isBinaryWorkspacePath(path);
        return (
          <div
            key={path}
            title={`${path} · ${label}`}
            data-testid="workspace-output-row"
            data-workspace-path={path}
            data-workspace-run-id={runId || undefined}
            data-output-kind={isImage ? 'image' : isBinary ? 'native' : 'text'}
            className="g2-output-row"
          >
            <button
              type="button"
              data-testid="workspace-output-open"
              data-output-action={isBinary ? 'open-system' : 'open-preview'}
              disabled={disabled}
              onClick={() => {
                if (!disabled) onOpen?.(path, runId);
              }}
              className="g2-output-open"
            >
              {isImage ? (
                <ImageChipThumb path={path} runId={runId} />
              ) : (
                <YunbaoIcon name="description" className="g2-output-icon" />
              )}
              <span className="g2-output-name">{name}</span>
              <YunbaoIcon
                name="open_in_new"
                className="g2-output-open-icon"
              />
            </button>
            {onReveal ? (
              <IconButton
                size="md"
                label={`${revealLabel}: ${name}`}
                title={revealLabel}
                data-testid="workspace-output-reveal"
                data-output-action="reveal-system"
                disabled={disabled}
                onClick={() => {
                  if (!disabled) onReveal(path, runId);
                }}
                className="g2-output-reveal"
              >
                <YunbaoIcon name="folder_open" />
              </IconButton>
            ) : null}
          </div>
        );
      })}
    </div>
  ) : null;

  if (surface === 'dock') {
    return (
      <div
        data-testid="files-changed-chips"
        data-output-surface="dock"
        data-surface-contract="output-files"
      >
        {dockRows}
      </div>
    );
  }

  return (
    <section
      className="turn-files"
      data-testid="files-changed-chips"
      data-output-surface="message"
      data-surface-contract="output-files"
      data-reference-component="turn-files-summary"
    >
      <div className="ui-card turn-files-card">
        <div className="ui-card__head tf-card-head">
          <span className="tf-ic" aria-hidden="true">
            <YunbaoIcon name="file-pen-line" role="metadata" />
          </span>
          <span className="tf-title">{label}</span>
          {changeTime ? <span className="tf-change-time">{changeTime}</span> : null}
        </div>
        <div className="ui-card__body">
          <ul className={`tf-list${expanded ? ' is-expanded' : ''}`} data-output-layout="evidence-list">
            {(expanded ? unique : unique.slice(0, 8)).map((path) => {
              const parts = filePathParts(path);
              const isImage = isImageWorkspacePath(path);
              const isBinary = isBinaryWorkspacePath(path);
              return (
                <li
                  key={path}
                  className="tf-row"
                  title={`${path} · ${label}`}
                  data-testid="workspace-output-row"
                  data-workspace-path={path}
                  data-workspace-run-id={runId || undefined}
                  data-output-kind={isImage ? 'image' : isBinary ? 'native' : 'text'}
                >
                  <button
                    type="button"
                    className="tf-file"
                    data-testid="workspace-output-open"
                    data-output-action={isBinary ? 'open-system' : 'open-preview'}
                    disabled={disabled}
                    onClick={() => {
                      if (!disabled) onOpen?.(path, runId);
                    }}
                  >
                    {parts.directory ? <span className="tf-dir">{parts.directory}</span> : null}
                    <span className="tf-base">{parts.base}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {unique.length > 8 ? (
            <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
              {expanded ? t('Collapse') : t('Show all {n} files').replace('{n}', String(unique.length))}
              <YunbaoIcon name={expanded ? 'expand_less' : 'expand_more'} role="control" />
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
