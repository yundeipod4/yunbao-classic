import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import type { ToolStep } from '../../types';
import { ToolOutput, type Translate } from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';

export function WaitForTool({ step, parsed, metadata, t }: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
}) {
  const waitFor = metadata.waitFor;
  return (
    <div className="g2-tool-body-stack" data-testid="wait-for-tool-body">
      {waitFor?.status ? (
        <div className="g2-tool-wait-glance" data-testid="wait-for-glance">
          <div className="g2-tool-wait-row">Status: {waitFor.status}</div>
          {waitFor.taskId ? (
            <div className="g2-tool-wait-row">Task: {waitFor.taskId}</div>
          ) : null}
          {waitFor.finishedDescription ? (
            <div className="g2-tool-wait-row">{waitFor.finishedDescription}</div>
          ) : null}
        </div>
      ) : null}
      <ToolOutput
        parsed={parsed}
        step={step}
        metadata={metadata}
        t={t}
        showEmptyState={!waitFor?.status}
      />
    </div>
  );
}
