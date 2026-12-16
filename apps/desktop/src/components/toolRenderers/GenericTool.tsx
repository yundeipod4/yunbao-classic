import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import { pragmaMemberReason } from '../../services/pragmaOutputFailure';
import { toolResultRecordForStep } from '../../services/toolSemantics';
import type { ToolStep } from '../../types';
import { ToolOutput, ToolPanel, type Translate } from './ToolRendererPrimitives';
import { genericToolSummary, requestedExpertIds, teamToolForStep, type ToolStepMetadata } from './toolRegistry';

const memberStatus: Record<string, string> = {
  succeeded: 'Completed', failed: 'Failed', interrupted: 'Stopped', cancelled: 'Cancelled',
  queued: 'Queued', waiting: 'Waiting', running: 'Running',
};

/** Snapshot at the time of this call. Never borrow today's member status or
 * another wait in the same team. Unknown shapes stay in the plain reader. */
function teamReceipt(step: ToolStep, args: ToolStepMetadata['arguments']) {
  const tool = teamToolForStep(step);
  if (step.status !== 'completed' || step.result?.storage !== 'inline' || step.result.status !== 'complete'
    || (tool !== 'wait_experts' && tool !== 'spawn_expert' && tool !== 'continue_expert')) return;
  const result = toolResultRecordForStep(step, Infinity);
  if (tool !== 'wait_experts') {
    const key = tool === 'spawn_expert' ? 'expertId' : 'contextId';
    if (result.status !== 'queued' || typeof result.invocationId !== 'string'
      || typeof args[key] !== 'string' || result[key] !== args[key]) return;
    return { title: tool === 'spawn_expert' ? 'Delegation receipt' : 'Follow-up receipt', timedOut: false,
      rows: [{ id: result.invocationId, label: 'Queued', text: '' }] };
  }
  const ids = requestedExpertIds(args);
  if (!ids || !Array.isArray(result.completed) || !Array.isArray(result.pending)
    || typeof result.timedOut !== 'boolean') return;
  const remaining = new Set(ids);
  const rows: { id: string; label: string; text: string }[] = [];
  for (const item of [...result.completed, ...result.pending]) {
    if (!item || typeof item.invocationId !== 'string' || !remaining.delete(item.invocationId)
      || typeof item.status !== 'string' || !Object.hasOwn(memberStatus, item.status)) return;
    const text = item.status === 'succeeded' ? item.output : pragmaMemberReason(item.status, item.error);
    if (text != null && typeof text !== 'string') return;
    rows.push({ id: item.invocationId, label: memberStatus[item.status], text: text ?? '' });
  }
  if (remaining.size) return;
  return { title: 'Member results', timedOut: result.timedOut, rows };
}

/** Unknown tools must remain inspectable without acquiring a second card shell. */
export function GenericTool({
  step,
  parsed,
  metadata,
  t,
  onOpenOutput,
}: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
  onOpenOutput?: (step: ToolStep) => void;
}) {
  const args = genericToolSummary(metadata.arguments, true);
  const receipt = parsed.body && teamReceipt(step, metadata.arguments);
  if (receipt) {
    return (
      <ToolPanel testId="generic-tool-body" title={t(receipt.title)} t={t}
        meta={receipt.timedOut ? t('Wait timed out') : undefined}
        copyText={parsed.body ?? undefined} copyLabel={t('Copy raw receipt')}>
        {receipt.rows.map(row => (
          <div className="g2-member-receipt" key={row.id}>
            <div className="g2-member-receipt-meta">
              {step.memberNames && Object.hasOwn(step.memberNames, row.id)
                ? <strong title={row.id}>{step.memberNames[row.id]}</strong>
                : null}
              <span>{t(row.label)}</span>
            </div>
            {row.text ? <div className="g2-member-receipt-text">{row.text}</div> : null}
          </div>
        ))}
        <details className="g2-member-receipt-raw">
          <summary>{t('Raw receipt')}</summary>
          <div className="g2-tool-generic-arguments">{args}</div>
          <pre tabIndex={0} data-testid="agent-tool-step-detail" className="g2-tool-output-content">{parsed.body}</pre>
        </details>
      </ToolPanel>
    );
  }
  return (
    <ToolPanel testId="generic-tool-body" readingSource={parsed.body ?? ''}>
      {args && args !== metadata.summary ? (
        <div className="g2-tool-generic-arguments" data-testid="generic-tool-arguments">
          {args}
        </div>
      ) : null}
      <ToolOutput
        parsed={parsed}
        step={step}
        metadata={metadata}
        t={t}
        showEmptyState
        onOpenOutput={onOpenOutput}
      />
    </ToolPanel>
  );
}
