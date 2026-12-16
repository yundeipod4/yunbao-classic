import { useRef, useState, type ReactNode } from 'react';
import { Badge } from '../ui/Badge';
import { YunbaoIcon, type YunbaoIconName } from '../ui/YunbaoIcon';
import { StatusGlyph, type StatusGlyphState } from './StatusGlyph';
import type { BackgroundJob } from '../../types';
import { parseChatTextForDisplay } from '../../services/chatMediaContent';

export type WorkState = 'queued' | 'running' | 'awaiting' | 'failed' | 'completed' | 'cancelled' | 'lost';

export type WorkTaskRow = {
  id: string;
  title: string;
  detail?: string;
  output?: string;
  outputTruncated?: boolean;
  state: WorkState;
  failure?: string;
  icon?: YunbaoIconName;
  kind?: string;
  trailing?: ReactNode;
  canStop?: boolean;
  startedAt?: number;
  finishedAt?: number;
};

export function backgroundJobRow(job: BackgroundJob, t: (key: string) => string, commandsAvailable = false): WorkTaskRow {
  const output = parseChatTextForDisplay(job.output?.trim() ?? '').text;
  const diagnostic = job.failure_diagnostic;
  const failure = diagnostic && !output.includes(diagnostic)
    ? [diagnostic, output].filter(Boolean).join('\n\n')
    : output || t('Failed');
  return {
    id: job.id, title: job.title || job.command, detail: job.command, output,
    state: job.status === 'done' ? 'completed' : job.status === 'killed' ? 'cancelled' : job.status,
    failure: job.status === 'failed' ? failure : undefined,
    ...(job.output_offset ? { outputTruncated: true } : {}),
    icon: 'terminal', kind: 'bash', canStop: job.status === 'running' && commandsAvailable,
    startedAt: job.started_at, finishedAt: job.finished_at ?? undefined,
  };
}

export function formatWorkElapsed(
  startedAt?: number,
  finishedAt?: number,
  now = Date.now() / 1000,
): string | null {
  if (!Number.isFinite(startedAt) || !startedAt) return null;
  const end = Number.isFinite(finishedAt) && finishedAt ? finishedAt : now;
  const seconds = Math.max(0, Math.floor(end - startedAt));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

export function visibleTaskDetail(row: WorkTaskRow): string | null {
  const detail = row.detail?.trim();
  return detail && detail !== row.title.trim() ? detail : null;
}

function glyphState(state: WorkState): StatusGlyphState {
  if (state === 'running') return 'run';
  if (state === 'completed') return 'done';
  if (state === 'failed') return 'fail';
  if (state === 'cancelled') return 'cancelled';
  return 'pending';
}

function StopTaskAction({id, onStop, t}: {id:string;onStop:(id:string)=>void|Promise<void>;t:(key:string)=>string}) {
  const [busy,setBusy]=useState(false);
  const inFlight=useRef(false);
  const [error,setError]=useState<string|null>(null);
  return <>
    <button type="button" aria-label={t('Stop')} title={t('Stop')} className="g2-task-stop"
      disabled={busy} aria-busy={busy}
      onClick={async()=>{
        if(inFlight.current) return;
        inFlight.current=true;
        setBusy(true);setError(null);
        try { await onStop(id); }
        catch(failure) { setError(failure instanceof Error?failure.message:String(failure)); }
        finally { inFlight.current=false;setBusy(false); }
      }}>{t('Stop')}</button>
    {error?<span role="alert" className="g2-task-action-error">{error}</span>:null}
  </>;
}

export function TasksPane({
  rows,
  t,
  selectedId,
  onSelect,
  onStop,
  empty,
  historical = false,
}: {
  rows: readonly WorkTaskRow[];
  t: (key: string) => string;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onStop?: (id: string) => void | Promise<void>;
  empty?: ReactNode;
  historical?: boolean;
}) {
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  const failed = rows.filter((row) => row.state === 'failed').length;
  if (rows.length === 0) return empty ? <>{empty}</> : null;

  return (
    <div
      data-testid="tasks-pane"
      data-task-layout="flat"
      data-total={rows.length}
      data-failed={failed}
      className="g2-tasks-pane"
      data-historical={historical || undefined}
    >
      {rows.map((row) => {
        const resolvedSelectedId = onSelect ? selectedId : localSelectedId;
        const selected = resolvedSelectedId === row.id;
        const detail = visibleTaskDetail(row);
        const frozen = historical || row.state === 'completed' || row.state === 'failed' || row.state === 'cancelled' || row.state === 'lost';
        const elapsed = frozen && (!Number.isFinite(row.finishedAt) || !row.finishedAt || row.finishedAt < (row.startedAt ?? 0))
          ? null : formatWorkElapsed(row.startedAt, row.finishedAt);
        const kind = row.kind ?? (row.icon === 'terminal' ? 'bash' : undefined);
        const hasDetail = Boolean(detail || row.output || row.failure);
        const selectable = Boolean(onSelect || hasDetail);
        const select = () => {
          if (onSelect) {
            onSelect(row.id);
            return;
          }
          setLocalSelectedId((current) => current === row.id ? null : row.id);
        };
        const content = (
          <>
            <StatusGlyph status={glyphState(row.state)} />
            <span className="g2-task-title">{row.title}</span>
            {kind ? (
              <Badge variant="neutral" size="sm" className="g2-task-kind">
                {kind}
              </Badge>
            ) : null}
            {elapsed ? (
              <span className="g2-task-time">{elapsed}</span>
            ) : null}
            {row.state === 'lost' && <span className="g2-task-time">{t('Tracking lost · outcome unknown')}</span>}
            {row.trailing}
            {selectable ? (
              <YunbaoIcon
                name="chevron_right"
                role="metadata"
                className={`g2-task-chevron${selected ? ' is-open' : ''}`}
              />
            ) : null}
          </>
        );
        return (
          <div
            key={row.id}
            data-testid={`task-row-${row.id}`}
            data-work-state={row.state}
            data-selected={selected ? 'true' : 'false'}
            data-sealed-work-id={row.state === 'completed' ? row.id : undefined}
            className={`g2-task-row${selectable ? ' is-selectable' : ''}${row.state === 'completed' ? ' is-completed' : ''}${row.state === 'failed' ? ' is-failed' : ''}`}
          >
            <div className="g2-task-row-shell">
              {selectable ? (
                <button
                  type="button"
                  className="g2-task-main"
                  aria-pressed={selected}
                  onClick={select}
                >
                  {content}
                </button>
              ) : (
                <div className="g2-task-main">{content}</div>
              )}
              {!historical && row.canStop && onStop ? (
                <StopTaskAction id={row.id} onStop={onStop} t={t} />
              ) : null}
            </div>
            {selected && hasDetail ? (
              <div className="g2-task-detail">
                {detail ? (
                  <pre className="g2-task-output is-command">{detail}</pre>
                ) : null}
                {row.outputTruncated ? (
                  <p className="g2-task-output">{t('Earlier output was truncated. Showing the retained tail.')}</p>
                ) : null}
                {row.output || row.failure ? (
                  <pre className="g2-task-output">{row.failure || row.output}</pre>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
