import type { QuestionCard as QuestionCardData, QuestionResponse } from '../../types';
import { QuestionCardView } from '../QuestionCardView';

export function QuestionCard({
  card,
  t,
  busy = false,
  onAnswer,
}: {
  card: QuestionCardData;
  t: (key: string) => string;
  busy?: boolean;
  onAnswer: (response: QuestionResponse) => void;
}) {
  return (
    <div data-testid="chat-dock-interaction-question">
      <QuestionCardView
        card={card}
        t={t}
        interactive
        busy={busy}
        onAnswer={onAnswer}
      />
    </div>
  );
}
