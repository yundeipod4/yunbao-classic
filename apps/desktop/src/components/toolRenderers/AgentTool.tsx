import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import { isToolOutputOpenable } from '../../services/chatOutputTarget';
import type { ToolStep } from '../../types';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import {
  ToolOutput,
  ToolStatusIcon,
  type Translate,
} from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';
import { ToolLine } from './ToolLine';

function agentStatusClass(status: ToolStep['status']): string {
  if (status === 'completed') return 'ok';
  if (status === 'failed') return 'error';
  if (status === 'awaiting') return 'suspended';
  if (status === 'cancelled') return '';
  return 'running';
}

/** 2.1.1 disclosure/panel presentation, preserving Yunbao's resolved-agent and saved-result actions. */
export function AgentTool({
  step,
  parsed,
  metadata,
  t,
  open,
  onToggle,
  onOpenAgent,
  onOpenOutput,
  sourceBlockId,
}: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
  open: boolean;
  onToggle: () => void;
  onOpenAgent?: () => void;
  onOpenOutput?: (step: ToolStep) => void;
  sourceBlockId?: string;
}) {
  const canOpenOutput = Boolean(onOpenOutput) && isToolOutputOpenable(step);
  const hasOutput = Boolean(parsed.body) || canOpenOutput;
  const canActivate = Boolean(onOpenAgent);
  const task = metadata.agent?.goal || metadata.summary || t(metadata.labelKey);
  const type = [
    metadata.agent?.runInBackground === true
      ? t('Background')
      : metadata.agent?.runInBackground === false
        ? t('Foreground')
        : null,
    metadata.agent?.type,
  ].filter(Boolean).join(' · ');
  const statusClass = agentStatusClass(step.status);
  const activate = () => {
    if (onOpenAgent) onOpenAgent();
  };

  return (
    <ToolLine step={step} metadata={metadata} t={t} summary={task} sourceBlockId={sourceBlockId}
      open={open} expandable onToggle={onToggle}>
    <div
      className={`agent-card${step.status === 'failed' ? ' err' : ''}`}
      data-testid="agent-card"
    >
      <div className="head-row">
        <button
          type="button"
          className="head"
          data-testid={onOpenAgent ? 'tool-agent-open-detail' : undefined}
          disabled={!canActivate}
            aria-label={onOpenAgent ? t('Open detail') : undefined}
          onClick={activate}
        >
          <span className="lead" aria-hidden="true">
            <YunbaoIcon name="smart_toy" role="metadata" />
          </span>
          <span className="main">
            <span className="task">{task}</span>
            {type ? <span className="type">{type}</span> : null}
          </span>
          <span className="tail">
            <span className={`st ${statusClass}`} role="status" aria-label={step.status}>
              <ToolStatusIcon status={step.status} />
            </span>
          </span>
        </button>
        {canActivate ? (
          <span className="go-slot" aria-hidden="true" onClick={activate}>
            <YunbaoIcon
              name="arrow_forward"
              role="metadata"
              className="go"
            />
          </span>
        ) : null}
      </div>
      {hasOutput && open ? (
        <div className="result">
          <ToolOutput
            parsed={parsed}
            step={step}
            metadata={metadata}
            t={t}
            onOpenOutput={onOpenOutput}
          />
        </div>
      ) : null}
    </div>
    </ToolLine>
  );
}
