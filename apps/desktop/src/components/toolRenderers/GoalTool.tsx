import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import type { ToolStep } from '../../types';
import { PlainPathText } from '../chatContentRender';
import { ToolOutput, type Translate } from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';

export function GoalTool({ step, parsed, metadata, t }: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
}) {
  const goal = metadata.goal;
  return (
    <div className="g2-tool-body-stack" data-testid="goal-tool-body">
      {goal?.objective ? (
        <div className="g2-tool-goal-block">
          <div className="g2-tool-goal-text"><PlainPathText text={goal.objective} /></div>
          {goal.criterion ? (
            <div className="g2-tool-goal-criterion"><PlainPathText text={goal.criterion} /></div>
          ) : null}
        </div>
      ) : null}
      <ToolOutput
        parsed={parsed}
        step={step}
        metadata={metadata}
        t={t}
        showEmptyState
      />
    </div>
  );
}
