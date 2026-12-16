import type { DiffSummary, ToolStep } from '../types';
import { ToolLine } from './toolRenderers/ToolLine';
import { toolRegistryEntryForStep } from './toolRenderers/toolRegistry';

/** Legacy message-level DiffSummary adapter into the one fixed-G2 ToolDisclosure owner. */
export function DiffSummaryCardView({
  summary,
  t,
  onOpenDetail,
}: {
  summary: DiffSummary;
  t: (key: string) => string;
  onOpenDetail?: () => void;
}) {
  const step: ToolStep = {
    id: `diff-summary:${summary.title}`,
    kind: 'other',
    tool: 'submit_diff_summary',
    status: 'completed',
    title: summary.title,
    diffSummary: summary,
  };
  const metadata = toolRegistryEntryForStep(step);

  return (
    <div
      data-testid="diff-summary-card"
      data-file-count={summary.files.length}
    >
      <ToolLine
        step={step}
        metadata={metadata}
        t={t}
        summary={metadata.summary}
        open={false}
        expandable={Boolean(onOpenDetail)}
        onToggle={() => onOpenDetail?.()}
      />
    </div>
  );
}
