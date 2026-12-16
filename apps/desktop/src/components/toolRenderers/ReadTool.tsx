import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import type { ToolStep } from '../../types';
import {
  ToolArtifactActions,
  ToolOutput,
  type Translate,
} from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';

export function ReadTool({
  step,
  parsed,
  metadata,
  t,
  onOpenFile,
  onRevealFile,
  onOpenOutput,
}: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
  onOpenFile?: (path: string) => void;
  onRevealFile?: (path: string) => void;
  onOpenOutput?: (step: ToolStep) => void;
}) {
  return (
    <div className="g2-tool-body-stack" data-testid="read-tool-body">
      <ToolArtifactActions
        artifact={metadata.artifact}
        t={t}
        onOpenFile={onOpenFile}
        onRevealFile={onRevealFile}
      />
      <ToolOutput
        parsed={parsed}
        step={step}
        metadata={metadata}
        t={t}
        showEmptyState
        onOpenOutput={onOpenOutput}
      />
    </div>
  );
}
