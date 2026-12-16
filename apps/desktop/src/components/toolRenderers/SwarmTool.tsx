import { useState, type CSSProperties } from 'react';

import type { ToolStep } from '../../types';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import type { Translate } from './ToolRendererPrimitives';
import { ToolLine } from './ToolLine';
import type { ToolStepMetadata } from './toolRegistry';
import type {
  SwarmCardRow,
  SwarmToolProjection,
  SwarmPhase,
} from './toolSwarmProjection';

const PHASE_LABEL: Record<SwarmPhase, string> = {
  completed: 'Completed', working: 'Working', suspended: 'Waiting', queued: 'Queued',
  failed: 'Failed', stopped: 'Stopped', cancelled: 'Cancelled',
};

function SwarmResultMember({ row, t }: { row: SwarmCardRow; t: Translate }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className={`g2-tool-swarm-member phase-${row.phase}${open ? ' open' : ''}`}
      data-swarm-phase={row.phase}
    >
      <button
        type="button"
        className="g2-tool-swarm-member-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="g2-tool-swarm-member-dot" aria-hidden />
        <span className="g2-tool-swarm-member-name">{row.name}</span>
        {row.activity ? (
          <span className="g2-tool-swarm-member-activity">{row.activity}</span>
        ) : null}
        <span className="g2-tool-swarm-member-phase">{t(PHASE_LABEL[row.phase])}</span>
        <YunbaoIcon name="chevron_right" role="metadata" className="g2-tool-swarm-member-car" />
      </button>
      <div className={`g2-tool-swarm-member-body${open ? ' open' : ''}`}>{row.body}</div>
    </div>
  );
}

/** 2.1.1 disclosure with Yunbao's existing per-member result projection. */
export function SwarmTool({
  step,
  metadata,
  projection,
  t,
  open,
  onToggle,
  sourceBlockId,
}: {
  step: ToolStep;
  metadata: ToolStepMetadata;
  projection: SwarmToolProjection;
  t: Translate;
  open: boolean;
  onToggle: () => void;
  sourceBlockId?: string;
}) {
  const completedShare = projection.total ? projection.completed / projection.total : 0;
  const workingShare = projection.total ? projection.inProgress / projection.total : 0;
  const failedShare = projection.total ? projection.failed / projection.total : 0;
  const stoppedShare = projection.total ? (projection.stopped + projection.cancelled) / projection.total : 0;
  const active = projection.inProgress > 0
    || (!projection.rows.length && !projection.hasResult && (step.status === 'running' || step.status === 'awaiting'));
  const displayStatus = step.status === 'failed' || projection.failed > 0
    ? 'failed'
    : step.status;

  return (
    <ToolLine step={{ ...step, status: displayStatus }} metadata={metadata} t={t}
      sourceBlockId={sourceBlockId} summary={metadata.summary} open={open} expandable onToggle={onToggle}
      trailing={projection.total > 0 ? <span className="g2-tool-chip" data-testid="tool-swarm-progress-chip">
        {projection.done} / {projection.total}</span> : null}>
      <div className="g2-swarm-card">
        <div className="g2-tool-swarm" data-testid="swarm-tool-body">
          {projection.total ? (
            <div
              className="g2-tool-swarm-overview"
              data-swarm-progress={`${projection.done}/${projection.total}`}
            >
              <div className="g2-tool-swarm-overview-line">
                <span className="g2-tool-swarm-count">
                  {projection.done} / {projection.total}
                </span>
                <span className="g2-tool-swarm-label">
                  {active ? t('Agent tasks running') : t('Agent tasks ended')}
                </span>
              </div>
              <div className="g2-tool-swarm-segments" aria-hidden>
                {completedShare ? <span className="s-completed" style={{ '--g2-swarm-share': completedShare } as CSSProperties} /> : null}
                {workingShare ? <span className="s-working" style={{ '--g2-swarm-share': workingShare } as CSSProperties} /> : null}
                {failedShare ? <span className="s-failed" style={{ '--g2-swarm-share': failedShare } as CSSProperties} /> : null}
                {stoppedShare ? <span className="s-stopped" style={{ '--g2-swarm-share': stoppedShare } as CSSProperties} /> : null}
              </div>
            </div>
          ) : null}
          {projection.rows.length ? (
            <div className="g2-tool-swarm-members">
              {projection.rows.map((row) => <SwarmResultMember key={row.id} row={row} t={t} />)}
            </div>
          ) : projection.fallbackOutput ? (
            <div className="g2-tool-swarm-fallback">{projection.fallbackOutput}</div>
          ) : (
            <div className="g2-tool-swarm-waiting">{t('Waiting for agent tasks…')}</div>
          )}
        </div>
      </div>
    </ToolLine>
  );
}
