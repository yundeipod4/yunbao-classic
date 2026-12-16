import { useEffect, useState } from 'react';

import { Button } from '../ui/Button';
import { PanelHeader } from '../ui/PanelHeader';
import { DiffLines } from './DiffLines';
import type {
  DiffSummaryDetailFile,
  DiffSummaryDetailTarget,
} from './toolDiffDetail';

const STATUS_CLASS: Record<DiffSummaryDetailFile['status'], string> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
};

function truncateLeft(path: string, maxLength = 50): string {
  return path.length <= maxLength ? path : `…${path.slice(path.length - maxLength + 1)}`;
}

/** Fixed-G2 DiffView anatomy for backend-projected message and tool summaries. */
export function DiffSummaryDetailPanel({
  target,
  t,
  onOpenFile,
}: {
  target: DiffSummaryDetailTarget;
  t: (key: string) => string;
  onOpenFile?: (path: string) => void;
}) {
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  useEffect(() => {
    setSelectedPath(null);
  }, [target.id]);

  const selectedFile = selectedPath
    ? target.files.find((file) => file.path === selectedPath) ?? null
    : null;

  if (selectedFile) {
    return (
      <div className="changes-pane">
        <PanelHeader
          title={target.title}
          subtitle={truncateLeft(selectedFile.path)}
          closable={false}
        />
        <div className="diff-head">
          <Button variant="ghost" size="sm" onClick={() => setSelectedPath(null)}>
            <span aria-hidden>←</span>
            <span className="back-label">{t('Back')}</span>
          </Button>
          {onOpenFile ? (
            <Button variant="ghost" size="sm" onClick={() => onOpenFile(selectedFile.path)}>
              {t('Open file')}
            </Button>
          ) : null}
        </div>
        {selectedFile.summary ? (
          <p className="dv-file-summary">{selectedFile.summary}</p>
        ) : null}
        {selectedFile.lines && selectedFile.lines.length > 0 ? (
          <div className="dv-lines-wrap"><DiffLines lines={selectedFile.lines} /></div>
        ) : (
          <div className="empty-state">{t('No diff available')}</div>
        )}
      </div>
    );
  }

  return (
    <div className="changes-pane">
      <PanelHeader title={target.title} closable={false}>
        <span className="dv-change-count">
          {t('{n} changes').replace('{n}', String(target.files.length))}
        </span>
      </PanelHeader>
      {target.summary ? <p className="dv-summary">{target.summary}</p> : null}
      {target.files.length > 0 ? (
        <div className="ch-list">
          {target.files.map((file) => (
            <button
              key={file.path}
              type="button"
              className="ch-row"
              title={file.path}
              onClick={() => setSelectedPath(file.path)}
            >
              <span className={`badge ${STATUS_CLASS[file.status]}`}>{file.status}</span>
              <span className="fpath">{file.path}</span>
              <span aria-hidden>→</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="empty-state">{t('No diff available')}</div>
      )}
    </div>
  );
}
