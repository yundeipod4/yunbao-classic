import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import type { ToolStep } from '../../types';
import { ToolOutput, type Translate } from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';

export function WebFetchTool({ step, parsed, metadata, t }: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
}) {
  const url = metadata.webFetch?.url ?? '';
  return (
    <div data-testid="web-fetch-tool-body">
      {url ? (
        <div className="g2-tool-fetch-url" data-testid="tool-fetch-url">
          {url}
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
