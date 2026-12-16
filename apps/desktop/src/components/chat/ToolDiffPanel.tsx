import { useEffect, useState } from 'react';
import { PanelHeader } from '../ui/PanelHeader';
import { DiffLines } from './DiffLines';
import type { EditToolDiffDetailTarget, ToolDiffLine } from './toolDiffDetail';

type DiffResult = { lines: ToolDiffLine[] | null; unavailable?: { reason: string } };
const MAX_DIFF_TEXT = 256 * 1024;

/** Exact fixed-G2 right-side Edit/Write detail panel. */
export function ToolDiffPanel({
  target,
  t,
}: {
  target: EditToolDiffDetailTarget;
  t: (key: string) => string;
}) {
  const before = target.input?.before, after = target.input?.after;
  const [computed, setComputed] = useState<{
    id: string; before: string; after: string; result: DiffResult;
  } | null>(null);
  useEffect(() => {
    if (before === undefined || after === undefined || target.lines) return;
    let active = true;
    let worker: Worker | undefined;
    const finish = (result: DiffResult) => {
      worker?.terminate();
      if (active) setComputed({ id: target.id, before, after, result });
    };
    if (before.length > MAX_DIFF_TEXT || after.length > MAX_DIFF_TEXT) {
      finish({ lines: null, unavailable: { reason: 'character_limit' } });
    } else {
      try {
        worker = new Worker(new URL('./turnDiff.worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = (event: MessageEvent<DiffResult>) => finish(event.data);
        worker.onerror = () => finish({ lines: null, unavailable: { reason: 'worker_error' } });
        worker.onmessageerror = () => finish({ lines: null, unavailable: { reason: 'worker_error' } });
        worker.postMessage({ before, after });
      } catch {
        finish({ lines: null, unavailable: { reason: 'worker_error' } });
      }
    }
    return () => { active = false; worker?.terminate(); };
  }, [target.id, target.lines, before, after]);
  const result = computed?.id === target.id && computed.before === before && computed.after === after
    ? computed.result : null;
  const lines = target.lines ?? result?.lines;
  const calculating = Boolean(target.input && !target.lines && !result);
  const unavailable = result?.unavailable?.reason;
  return (
    <div className="tdp">
      <PanelHeader
        title={t(target.title)}
        subtitle={target.path}
        closable={false}
      />
      <div className="tdp-body">
        {target.input && <div className="tdp-output">{t('Replacement fragment, not a full file snapshot')}</div>}
        {calculating ? <div className="tdp-empty" role="status">{t('Calculating diff…')}</div> : lines && lines.length > 0 ? (
          <DiffLines lines={lines} />
        ) : unavailable ? (
          <div className="tdp-empty" role="status">{t(unavailable === 'worker_error'
            ? 'Diff calculation failed; reopen to retry'
            : 'Diff exceeds the calculation limit; original receipt remains available')}</div>
        ) : target.output.length > 0 ? (
          <div className="tdp-output">
            {target.output.map((line, index) => <div key={index}>{line}</div>)}
          </div>
        ) : (
          <div className="tdp-empty">{t('No diff available')}</div>
        )}
      </div>
    </div>
  );
}
