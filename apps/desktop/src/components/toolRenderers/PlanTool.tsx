import type { ToolStep } from '../../types';
import { PlainPathText } from '../chatContentRender';
import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import { ToolOutput, type Translate } from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';

export function PlanTool({
  step,
  parsed,
  metadata,
  t,
  onOpenFile,
  onOpenOutput,
}: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenOutput?: (step: ToolStep) => void;
}) {
  const plan = metadata.plan;

  return (
    <div data-testid="tool-plan-body" className="tool-plan-body">
      {plan?.path ? (
        <button
          type="button"
          data-testid="tool-plan-path"
          className="tool-plan-path"
          title={plan.path}
          onClick={() => onOpenFile?.(plan.path as string)}
        >
          {plan.path}
        </button>
      ) : null}
      {plan?.text ? <pre className="tool-plan-text"><PlainPathText text={plan.text} /></pre> : null}
      {!plan?.text ? (
        <ToolOutput
          parsed={parsed}
          step={step}
          metadata={metadata}
          t={t}
          showEmptyState
          onOpenOutput={onOpenOutput}
        />
      ) : null}
    </div>
  );
}
