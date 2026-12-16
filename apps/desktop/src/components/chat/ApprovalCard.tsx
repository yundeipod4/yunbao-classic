import type { PlanCard as PlanCardData } from '../../types';
import { PlanCardView } from '../PlanCardView';

export function ApprovalCard({
  card,
  t,
  busy = false,
  error,
  stepComments,
  onStepCommentChange,
  onOpenFile,
  onApprove,
  onReject,
  onFeedback,
}: {
  card: PlanCardData;
  t: (key: string) => string;
  busy?: boolean;
  error?: string;
  stepComments?: string[];
  onStepCommentChange?: (index: number, value: string) => void;
  onOpenFile?: (path: string) => void;
  onApprove: (scope: 'once' | 'session') => void;
  onReject: () => void;
  onFeedback?: (feedback: string) => void;
}) {
  return (
    <div data-testid="chat-dock-interaction-approval">
      <PlanCardView
        card={card}
        t={t}
        stepComments={stepComments}
        onStepCommentChange={onStepCommentChange}
        onOpenFile={onOpenFile}
        interactive
        busy={busy}
        error={error}
        onApprove={onApprove}
        onReject={onReject}
        onFeedback={onFeedback}
      />
    </div>
  );
}
