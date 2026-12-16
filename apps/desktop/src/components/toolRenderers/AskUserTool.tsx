import type { QuestionCard } from '../../types';
import { QuestionCardView } from '../QuestionCardView';
import type { Translate } from './ToolRendererPrimitives';

/** Clutch AskUser output adapter into the one exact G2 Question/receipt owner. */
export function AskUserTool({
  card,
  t,
}: {
  card: QuestionCard;
  t: Translate;
}) {
  return <QuestionCardView card={card} t={t} />;
}
